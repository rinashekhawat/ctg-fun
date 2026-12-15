import { connect } from "cloudflare:sockets";

const DEFAULT_PROXY = "103.149.75.82:1080";
const DEFAULT_TARGET = "https://media.ctgfun.com";

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} (${ms}ms)`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function concatBytes(arrays) {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function decodeChunked(body) {
  let out = "";
  let i = 0;
  while (i < body.length) {
    const crlf = body.indexOf("\r\n", i);
    if (crlf === -1) break;
    const size = parseInt(body.slice(i, crlf).trim().split(";")[0], 16);
    if (Number.isNaN(size) || size === 0) break;
    const start = crlf + 2;
    out += body.slice(start, start + size);
    i = start + size + 2;
  }
  return out || body;
}

async function resolveIPv4(hostname) {
  const res = await fetch(
    `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=A`,
    {
      headers: { Accept: "application/dns-json" },
      signal: AbortSignal.timeout(6000),
    }
  );
  const data = await res.json();
  const ans = (data.Answer || []).find((a) => a.type === 1 && a.data);
  if (!ans) throw new Error(`A record not found for ${hostname}`);
  return ans.data;
}

async function httpGetViaSocks4({ proxyHost, proxyPort, destIp, destHost, destPath }) {
  const ipParts = destIp.split(".").map(Number);
  if (ipParts.length !== 4 || ipParts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    throw new Error(`Invalid destination IPv4: ${destIp}`);
  }

  const socket = connect({ hostname: proxyHost, port: proxyPort });
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  try {
    await withTimeout(socket.opened, 8000, "Stage 1 TCP connect to SOCKS4 proxy timed out");

    const writer = socket.writable.getWriter();
    const reader = socket.readable.getReader();

    // SOCKS4 CONNECT packet: VN=0x04, CD=0x01, PORT=80 (0x00, 0x50), IP=4 bytes, USERID=null (0x00)
    const handshake = new Uint8Array([0x04, 0x01, 0x00, 0x50, ...ipParts, 0x00]);
    await writer.write(handshake);

    let socksBuf = new Uint8Array(0);
    while (socksBuf.length < 8) {
      const { value, done } = await withTimeout(reader.read(), 10000, "SOCKS4 handshake reply timed out");
      if (done) throw new Error("SOCKS4 proxy closed connection before 8-byte reply");
      socksBuf = concatBytes([socksBuf, value]);
    }

    if (socksBuf[1] !== 0x5a) {
      throw new Error(`SOCKS4 request rejected by proxy (reply code: 0x${socksBuf[1].toString(16)})`);
    }

    const rawHttpReq =
      `GET ${destPath} HTTP/1.1\r\n` +
      `Host: ${destHost}\r\n` +
      `User-Agent: CF-SOCKS4-Trigger/1.0\r\n` +
      `Accept: application/json\r\n` +
      `Connection: close\r\n\r\n`;

    await writer.write(encoder.encode(rawHttpReq));

    const respChunks = [];
    if (socksBuf.length > 8) {
      respChunks.push(socksBuf.slice(8));
    }

    let totalBytes = respChunks.reduce((s, c) => s + c.length, 0);
    while (totalBytes < 512 * 1024) {
      const { value, done } = await withTimeout(reader.read(), 18000, "Waiting for /bd-exec response timed out");
      if (done) break;
      respChunks.push(value);
      totalBytes += value.length;
    }

    const rawText = decoder.decode(concatBytes(respChunks));
    const sepIdx = rawText.indexOf("\r\n\r\n");
    if (sepIdx === -1) {
      return { statusLine: "INVALID_HTTP", headersRaw: "", body: rawText };
    }

    const headersRaw = rawText.slice(0, sepIdx);
    let body = rawText.slice(sepIdx + 4);
    const statusLine = headersRaw.split("\r\n")[0];

    if (/transfer-encoding:\s*chunked/i.test(headersRaw)) {
      body = decodeChunked(body);
    }

    let parsedBody = body;
    try {
      parsedBody = JSON.parse(body);
    } catch {}

    return { statusLine, parsedBody };
  } finally {
    try {
      socket.close();
    } catch {}
  }
}

async function handleBdExec(request, url) {
  const target = url.searchParams.get("target") || DEFAULT_TARGET;

  const result = {
    bd_exec_colo: request.cf?.colo || "unknown",
    requester_ip_seen: request.headers.get("cf-connecting-ip") || "unknown",
    requester_country: request.cf?.country || "unknown",
    worker_outbound_info: null,
    target_url: target,
    direct_fetch_result: null,
  };

  try {
    const ipRes = await fetch("https://api.country.is/", {
      signal: AbortSignal.timeout(5000),
    });
    result.worker_outbound_info = await ipRes.json();
  } catch (e) {
    result.worker_outbound_info = `FAILED: ${e.message}`;
  }

  try {
    const t0 = Date.now();
    const targetRes = await fetch(target, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(12000),
    });
    const text = await targetRes.text();
    result.direct_fetch_result = {
      status: targetRes.status,
      time_ms: Date.now() - t0,
      location: targetRes.headers.get("location") || null,
      snippet: text.trim().slice(0, 200).replace(/\s+/g, " "),
    };
  } catch (e) {
    result.direct_fetch_result = `FAILED: ${e.message}`;
  }

  const bodyStr = JSON.stringify(result, null, 2);
  const bodyBytes = new TextEncoder().encode(bodyStr);

  return new Response(bodyBytes, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(bodyBytes.length),
      "Cache-Control": "no-store",
    },
  });
}

async function handleTrigger(request, url) {
  const proxyParam = (url.searchParams.get("proxy") || DEFAULT_PROXY).trim();
  const target = (url.searchParams.get("target") || DEFAULT_TARGET).trim();
  const [proxyHost, portStr] = proxyParam.split(":");
  const proxyPort = Number(portStr || 1080);

  const report = {
    trigger_colo: request.cf?.colo || "unknown",
    proxy_used: `${proxyHost}:${proxyPort}`,
    worker_host: url.hostname,
    worker_anycast_ip: null,
    target_url: target,
    bd_exec_http_status: null,
    bd_exec_response: null,
    error: null,
  };

  try {
    const workerIp = await resolveIPv4(url.hostname);
    report.worker_anycast_ip = workerIp;

    const resp = await httpGetViaSocks4({
      proxyHost,
      proxyPort,
      destIp: workerIp,
      destHost: url.hostname,
      destPath: `/bd-exec?target=${encodeURIComponent(target)}`,
    });

    report.bd_exec_http_status = resp.statusLine;
    report.bd_exec_response = resp.parsedBody;
  } catch (e) {
    report.error = e.message;
  }

  return new Response(JSON.stringify(report, null, 2), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/bd-exec") {
      return handleBdExec(request, url);
    }

    if (url.pathname === "/trigger") {
      return handleTrigger(request, url);
    }

    return new Response(
      JSON.stringify(
        {
          usage: {
            trigger_via_bd_proxy: `${url.origin}/trigger`,
            custom_target: `${url.origin}/trigger?target=http://media.ctgfun.com`,
            custom_proxy: `${url.origin}/trigger?proxy=103.149.75.82:1080&target=https://media.ctgfun.com`,
            direct_bd_exec: `${url.origin}/bd-exec`,
          },
        },
        null,
        2
      ),
      {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      }
    );
  },
};
