import { connect } from "cloudflare:sockets";

const DEFAULT_PROXY = "103.149.75.82:1080";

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

function normalizeTargetUrl(raw) {
  const s = (raw || "").trim();
  if (!s) return null;
  const withProto = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  try {
    return new URL(withProto).toString();
  } catch {
    return null;
  }
}

function parseProxy(raw) {
  const cleaned = (raw || DEFAULT_PROXY).trim().replace(/^socks4a?:\/\//i, "");
  const [host, portStr] = cleaned.split(":");
  const port = Number(portStr || 1080);
  if (!host || Number.isNaN(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid proxy format: ${raw}`);
  }
  return { proxyHost: host, proxyPort: port };
}

async function extractParams(request, url) {
  const out = {
    url: url.searchParams.get("url") || url.searchParams.get("target") || "",
    proxy: url.searchParams.get("proxy") || "",
    dest: url.searchParams.get("dest") || "",
    uploadUrl: url.searchParams.get("upload_url") || "",
    token: url.searchParams.get("token") || "",
    totalBytes: url.searchParams.get("total_bytes"),
    sourceStart: url.searchParams.get("source_start"),
    driveStart: url.searchParams.get("drive_start"),
    driveTotal: url.searchParams.get("drive_total"),
    chunkMb: url.searchParams.get("chunk_mb"),
    maxChunks: url.searchParams.get("max_chunks"),
    maxMs: url.searchParams.get("max_ms"),
    pipeline: url.searchParams.get("pipeline"),
    contentType: url.searchParams.get("content_type") || "",
    tcpHost: url.searchParams.get("tcp_host") || "",
    tcpPort: url.searchParams.get("tcp_port") || "",
    streamId: url.searchParams.get("stream_id") || "1",
    connId: url.searchParams.get("conn_id") || "",
    start: url.searchParams.get("start"),
    end: url.searchParams.get("end"),
    secret: url.searchParams.get("secret") || "",
    mb: url.searchParams.get("mb"),
    streams: url.searchParams.get("streams"),
    checkpointMb: url.searchParams.get("checkpoint_mb"),
  };

  if (request.method === "POST") {
    try {
      const body = await request.json();
      if (!out.url && (body?.url || body?.target)) out.url = String(body.url || body.target);
      if (!out.proxy && body?.proxy) out.proxy = String(body.proxy);
      if (!out.dest && body?.dest) out.dest = String(body.dest);
      if (!out.uploadUrl && body?.upload_url) out.uploadUrl = String(body.upload_url);
      if (!out.token && body?.token) out.token = String(body.token);
      if (out.totalBytes == null && body?.total_bytes != null) out.totalBytes = body.total_bytes;
      if (out.sourceStart == null && body?.source_start != null) out.sourceStart = body.source_start;
      if (out.driveStart == null && body?.drive_start != null) out.driveStart = body.drive_start;
      if (out.driveTotal == null && body?.drive_total != null) out.driveTotal = body.drive_total;
      if (out.chunkMb == null && body?.chunk_mb != null) out.chunkMb = body.chunk_mb;
      if (out.maxChunks == null && body?.max_chunks != null) out.maxChunks = body.max_chunks;
      if (out.maxMs == null && body?.max_ms != null) out.maxMs = body.max_ms;
      if (out.pipeline == null && body?.pipeline != null) out.pipeline = body.pipeline;
      if (!out.contentType && body?.content_type) out.contentType = String(body.content_type);
      if (!out.tcpHost && body?.tcp_host) out.tcpHost = String(body.tcp_host);
      if (!out.tcpPort && body?.tcp_port != null) out.tcpPort = String(body.tcp_port);
      if (body?.stream_id != null) out.streamId = String(body.stream_id);
      if (!out.connId && body?.conn_id) out.connId = String(body.conn_id);
      if (out.start == null && body?.start != null) out.start = body.start;
      if (out.end == null && body?.end != null) out.end = body.end;
      if (!out.secret && body?.secret) out.secret = String(body.secret);
      if (out.mb == null && body?.mb != null) out.mb = body.mb;
      if (out.streams == null && body?.streams != null) out.streams = body.streams;
      if (out.checkpointMb == null && body?.checkpoint_mb != null) out.checkpointMb = body.checkpoint_mb;
    } catch {}
  }

  return {
    targetUrl: normalizeTargetUrl(out.url),
    destUrl: normalizeTargetUrl(out.dest),
    uploadUrl: normalizeTargetUrl(out.uploadUrl),
    token: String(out.token || "").trim(),
    totalBytes: out.totalBytes != null && out.totalBytes !== "" ? Number(out.totalBytes) : null,
    sourceStart: out.sourceStart != null && out.sourceStart !== "" ? Number(out.sourceStart) : null,
    driveStart: out.driveStart != null && out.driveStart !== "" ? Number(out.driveStart) : null,
    driveTotal: out.driveTotal != null && out.driveTotal !== "" ? Number(out.driveTotal) : null,
    chunkMb: out.chunkMb != null && out.chunkMb !== "" ? Number(out.chunkMb) : null,
    maxChunks: out.maxChunks != null && out.maxChunks !== "" ? Number(out.maxChunks) : null,
    maxMs: out.maxMs != null && out.maxMs !== "" ? Number(out.maxMs) : null,
    pipeline: out.pipeline === false || out.pipeline === "false" || out.pipeline === "0" ? false : true,
    contentType: String(out.contentType || "application/octet-stream").trim(),
    proxyRaw: out.proxy || DEFAULT_PROXY,
    tcpHost: String(out.tcpHost || "").trim(),
    tcpPort: out.tcpPort !== "" ? Number(out.tcpPort) : null,
    streamId: Number(out.streamId || 1),
    connId: String(out.connId || ""),
    start: out.start != null && out.start !== "" ? Number(out.start) : null,
    end: out.end != null && out.end !== "" ? Number(out.end) : null,
    secret: out.secret,
    mb: out.mb != null && out.mb !== "" ? Number(out.mb) : null,
    streams: out.streams != null && out.streams !== "" ? Number(out.streams) : null,
    checkpointMb: out.checkpointMb != null && out.checkpointMb !== "" ? Number(out.checkpointMb) : null,
  };
}

function jsonResp(obj, status = 200) {
  const bodyBytes = new TextEncoder().encode(JSON.stringify(obj, null, 2));
  return new Response(bodyBytes, {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(bodyBytes.length),
      "Cache-Control": "no-store",
    },
  });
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
    if (socksBuf.length > 8) respChunks.push(socksBuf.slice(8));

    let totalBytes = respChunks.reduce((s, c) => s + c.length, 0);
    while (totalBytes < 512 * 1024) {
      const { value, done } = await withTimeout(reader.read(), 18000, "Waiting for /bd-exec response timed out");
      if (done) break;
      respChunks.push(value);
      totalBytes += value.length;
    }

    const rawText = decoder.decode(concatBytes(respChunks));
    const sepIdx = rawText.indexOf("\r\n\r\n");
    if (sepIdx === -1) return { statusLine: "INVALID_HTTP", parsedBody: rawText };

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

async function readExactChunk(upstream, expectedLen) {
  const upLenHeader = Number(upstream.headers.get("content-length") || "0");

  if (upstream.status === 206 && upLenHeader === expectedLen) {
    const buf = await upstream.arrayBuffer();
    if (buf.byteLength !== expectedLen) {
      throw new Error(`Short read: got ${buf.byteLength}, expected ${expectedLen}`);
    }
    return buf;
  }

  const out = new Uint8Array(expectedLen);
  const reader = upstream.body.getReader();
  let offset = 0;

  try {
    while (offset < expectedLen) {
      const { value, done } = await reader.read();
      if (done) throw new Error(`Upstream ended early at ${offset}/${expectedLen} bytes`);
      const take = Math.min(value.byteLength, expectedLen - offset);
      out.set(take === value.byteLength ? value : value.subarray(0, take), offset);
      offset += take;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {}
  }

  return out;
}

async function fetchSourceRange(targetUrl, srcStart, srcEnd) {
  const expectedLen = srcEnd - srcStart + 1;
  const t0 = Date.now();

  const upstream = await fetch(targetUrl, {
    method: "GET",
    headers: {
      Range: `bytes=${srcStart}-${srcEnd}`,
      "Accept-Encoding": "identity",
      "Cache-Control": "no-cache",
      "User-Agent": "Mozilla/5.0",
    },
    cf: { cacheTtl: -1, cacheEverything: false },
    redirect: "follow",
    signal: AbortSignal.timeout(45000),
  });

  if (!upstream.ok && upstream.status !== 206) {
    try {
      await upstream.body?.cancel();
    } catch {}
    throw new Error(`Upstream HTTP ${upstream.status}`);
  }

  if (upstream.status === 200 && srcStart > 0) {
    try {
      await upstream.body?.cancel();
    } catch {}
    throw new Error("Upstream ignored Range header (returned 200)");
  }

  const buf = await readExactChunk(upstream, expectedLen);
  return {
    buf,
    dlMs: Math.max(Date.now() - t0, 1),
    status: upstream.status,
  };
}

async function handleBdGdriveBatch(request, url) {
  const p = await extractParams(request, url);
  const { targetUrl, uploadUrl, token, contentType, pipeline } = p;

  const driveTotal = p.driveTotal ?? p.totalBytes;
  const driveStart = p.driveStart ?? p.start ?? 0;
  const sourceStart = p.sourceStart ?? p.start ?? driveStart;

  if (!targetUrl || !uploadUrl) {
    return jsonResp({ ok: false, error: "Missing 'url' or 'upload_url'" }, 400);
  }
  if (
    driveTotal == null ||
    Number.isNaN(driveTotal) ||
    driveTotal <= 0 ||
    Number.isNaN(driveStart) ||
    Number.isNaN(sourceStart) ||
    driveStart < 0 ||
    sourceStart < 0 ||
    driveStart >= driveTotal
  ) {
    return jsonResp({ ok: false, error: "Invalid offsets or 'drive_total'" }, 400);
  }

  const colo = request.cf?.colo || "unknown";
  const chunkMb = Math.min(Math.max(Math.floor(p.chunkMb || 32), 1), 64);
  const chunkBytes = chunkMb * 1024 * 1024;
  const maxChunks = Math.min(Math.max(Math.floor(p.maxChunks || 12), 1), 16);
  const maxMs = Math.min(Math.max(Math.floor(p.maxMs || 26000), 5000), 75000);
  const canPipeline = pipeline && chunkBytes <= 40 * 1024 * 1024;

  const tBatchStart = Date.now();
  let curDrive = driveStart;
  let curSource = sourceStart;
  let chunksDone = 0;
  let bytesUploaded = 0;
  let totalDlMs = 0;
  let totalUlMs = 0;
  let done = false;
  let finalFile = null;
  let stopReason = "budget_reached";
  let partialError = null;
  let stage = "upstream_fetch";

  let prefetched = null;

  const drainPrefetch = async () => {
    if (!prefetched) return;
    try {
      await prefetched;
    } catch {}
    prefetched = null;
  };

  try {
    while (curDrive < driveTotal && chunksDone < maxChunks) {
      if (chunksDone > 0 && Date.now() - tBatchStart >= maxMs) {
        stopReason = "time_budget";
        break;
      }

      const len = Math.min(chunkBytes, driveTotal - curDrive);
      const drvStart = curDrive;
      const drvEnd = curDrive + len - 1;
      const srcStart = curSource;
      const srcEnd = curSource + len - 1;

      stage = "upstream_read";
      let fetched;
      if (prefetched) {
        fetched = await prefetched;
        prefetched = null;
        if (fetched && fetched.__err) throw fetched.__err;
      } else {
        fetched = await fetchSourceRange(targetUrl, srcStart, srcEnd);
      }

      let chunkBuf = fetched.buf;
      totalDlMs += fetched.dlMs;

      const nextDrivePlan = drvEnd + 1;
      const nextSourcePlan = srcEnd + 1;
      const shouldPrefetch =
        canPipeline &&
        nextDrivePlan < driveTotal &&
        chunksDone + 1 < maxChunks &&
        Date.now() - tBatchStart < maxMs - 2500;

      if (shouldPrefetch) {
        const nextLen = Math.min(chunkBytes, driveTotal - nextDrivePlan);
        prefetched = fetchSourceRange(
          targetUrl,
          nextSourcePlan,
          nextSourcePlan + nextLen - 1
        ).catch((err) => ({ __err: err }));
      }

      stage = "gdrive_put";
      const tUl = Date.now();
      const putHeaders = new Headers({
        "Content-Type": contentType || "application/octet-stream",
        "Content-Length": String(len),
        "Content-Range": `bytes ${drvStart}-${drvEnd}/${driveTotal}`,
      });
      if (token) {
        putHeaders.set("Authorization", `Bearer ${token}`);
      }

      const destRes = await fetch(uploadUrl, {
        method: "PUT",
        headers: putHeaders,
        body: chunkBuf,
        redirect: "manual",
        signal: AbortSignal.timeout(75000),
      });

      chunkBuf = null;
      totalUlMs += Math.max(Date.now() - tUl, 1);

      const gdriveRange = destRes.headers.get("range") || null;
      const rawBody = await destRes.text();
      let parsedBody = null;
      if (rawBody) {
        try {
          parsedBody = JSON.parse(rawBody);
        } catch {
          parsedBody = rawBody.slice(0, 400);
        }
      }

      if (destRes.status === 200 || destRes.status === 201) {
        curDrive = driveTotal;
        curSource = sourceStart + (driveTotal - driveStart);
        bytesUploaded += len;
        chunksDone += 1;
        done = true;
        finalFile = parsedBody;
        stopReason = "completed";
        break;
      }

      if (destRes.status === 308) {
        let acceptedEnd = drvEnd;
        if (gdriveRange) {
          const m = gdriveRange.match(/bytes=0-(\d+)/);
          if (m) acceptedEnd = Number(m[1]);
        }

        const advanced = Math.max(0, acceptedEnd + 1 - curDrive);
        curDrive = acceptedEnd + 1;
        curSource += advanced;
        bytesUploaded += advanced;
        chunksDone += 1;

        if (curDrive !== nextDrivePlan) {
          stopReason = "range_resync";
          break;
        }
        continue;
      }

      throw new Error(
        typeof parsedBody === "string"
          ? `Google Drive HTTP ${destRes.status}: ${parsedBody}`
          : `Google Drive HTTP ${destRes.status}: ${JSON.stringify(parsedBody)}`
      );
    }

    if (!done && chunksDone >= maxChunks) {
      stopReason = "chunk_limit";
    }
  } catch (e) {
    partialError = `[${stage}] ${e.message}`;
    stopReason = "error";
  } finally {
    await drainPrefetch();
  }

  const totalMs = Math.max(Date.now() - tBatchStart, 1);
  const mbUploaded = bytesUploaded / (1024 * 1024);

  const respPayload = {
    ok: chunksDone > 0 || done,
    done,
    colo,
    pipelined: canPipeline,
    chunks_done: chunksDone,
    bytes_uploaded: bytesUploaded,
    next_drive_offset: curDrive,
    next_source_offset: curSource,
    stop_reason: stopReason,
    partial_error: partialError,
    dl_ms: totalDlMs,
    ul_ms: totalUlMs,
    time_ms: totalMs,
    dl_mb_s: totalDlMs > 0 ? Number((mbUploaded / (totalDlMs / 1000)).toFixed(2)) : 0,
    ul_mb_s: totalUlMs > 0 ? Number((mbUploaded / (totalUlMs / 1000)).toFixed(2)) : 0,
    speed_mb_s: Number((mbUploaded / (totalMs / 1000)).toFixed(2)),
    file: finalFile,
  };

  if (!respPayload.ok) {
    return jsonResp({ ...respPayload, error: partialError || "Batch failed" }, 502);
  }
  return jsonResp(respPayload, 200);
}

async function handleBdGdriveChunk(request, url) {
  const { targetUrl, uploadUrl, token, start, end, totalBytes, contentType } =
    await extractParams(request, url);

  if (!targetUrl || !uploadUrl) {
    return jsonResp({ ok: false, error: "Missing 'url' or 'upload_url'" }, 400);
  }
  if (
    start == null ||
    end == null ||
    totalBytes == null ||
    Number.isNaN(start) ||
    Number.isNaN(end) ||
    Number.isNaN(totalBytes) ||
    end < start ||
    end >= totalBytes
  ) {
    return jsonResp({ ok: false, error: "Invalid 'start', 'end', or 'total_bytes'" }, 400);
  }

  const colo = request.cf?.colo || "unknown";
  const expectedLen = end - start + 1;
  if (expectedLen > 64 * 1024 * 1024) {
    return jsonResp(
      { ok: false, colo, error: "Chunk size must be 64 MB or less for buffered Drive PUT" },
      400
    );
  }

  const t0 = Date.now();
  let stage = "upstream_fetch";
  let upstreamStatus = null;
  let upstream = null;

  try {
    upstream = await fetch(targetUrl, {
      method: "GET",
      headers: {
        Range: `bytes=${start}-${end}`,
        "Accept-Encoding": "identity",
        "Cache-Control": "no-cache",
        "User-Agent": "Mozilla/5.0",
      },
      cf: { cacheTtl: -1, cacheEverything: false },
      redirect: "follow",
      signal: AbortSignal.timeout(60000),
    });

    upstreamStatus = upstream.status;

    if (!upstream.ok && upstream.status !== 206) {
      try {
        await upstream.body?.cancel();
      } catch {}
      return jsonResp(
        { ok: false, colo, stage, upstream_status: upstreamStatus, error: `Upstream HTTP ${upstream.status}` },
        502
      );
    }

    if (upstream.status === 200 && start > 0) {
      try {
        await upstream.body?.cancel();
      } catch {}
      return jsonResp(
        { ok: false, colo, stage, upstream_status: 200, error: "Upstream ignored Range header (returned 200)" },
        502
      );
    }

    stage = "upstream_read";
    const chunkBuf = await readExactChunk(upstream, expectedLen);
    const dlMs = Math.max(Date.now() - t0, 1);

    stage = "gdrive_put";
    const tUl = Date.now();
    const putHeaders = new Headers({
      "Content-Type": contentType || "application/octet-stream",
      "Content-Length": String(expectedLen),
      "Content-Range": `bytes ${start}-${end}/${totalBytes}`,
    });
    if (token) {
      putHeaders.set("Authorization", `Bearer ${token}`);
    }

    const destRes = await fetch(uploadUrl, {
      method: "PUT",
      headers: putHeaders,
      body: chunkBuf,
      redirect: "manual",
      signal: AbortSignal.timeout(90000),
    });

    const ulMs = Math.max(Date.now() - tUl, 1);
    const totalMs = Math.max(Date.now() - t0, 1);
    const mb = expectedLen / (1024 * 1024);

    const gdriveRange = destRes.headers.get("range") || null;
    const rawBody = await destRes.text();

    let parsedBody = null;
    if (rawBody) {
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        parsedBody = rawBody.slice(0, 400);
      }
    }

    const metrics = {
      colo,
      upstream_status: upstreamStatus,
      gdrive_status: destRes.status,
      bytes_sent: expectedLen,
      dl_ms: dlMs,
      ul_ms: ulMs,
      time_ms: totalMs,
      dl_mb_s: Number((mb / (dlMs / 1000)).toFixed(2)),
      ul_mb_s: Number((mb / (ulMs / 1000)).toFixed(2)),
      speed_mb_s: Number((mb / (totalMs / 1000)).toFixed(2)),
    };

    if (destRes.status === 308) {
      return jsonResp({ ok: true, done: false, gdrive_range: gdriveRange, ...metrics });
    }

    if (destRes.status === 200 || destRes.status === 201) {
      return jsonResp({ ok: true, done: true, file: parsedBody, ...metrics });
    }

    return jsonResp(
      { ok: false, stage, gdrive_range: gdriveRange, error: parsedBody || `Google Drive HTTP ${destRes.status}`, ...metrics },
      502
    );
  } catch (e) {
    try {
      await upstream?.body?.cancel();
    } catch {}
    return jsonResp(
      {
        ok: false,
        colo,
        stage,
        upstream_status: upstreamStatus,
        error: e.message,
        time_ms: Date.now() - t0,
      },
      502
    );
  }
}

async function handleBdSpeed(request, url) {
  const { targetUrl, mb, streams, checkpointMb, start } = await extractParams(request, url);
  if (!targetUrl) return jsonResp({ ok: false, error: "Missing 'url'" }, 400);

  const colo = request.cf?.colo || "unknown";
  const streamCount = Math.min(Math.max(Math.floor(streams || 1), 1), 6);
  const totalMb = Math.min(Math.max(mb || 100, 5), 400);
  const cpMb = Math.min(Math.max(checkpointMb || 25, 5), totalMb);
  const baseStart = start != null && !Number.isNaN(start) && start >= 0 ? start : 0;

  const totalTargetBytes = Math.floor(totalMb * 1024 * 1024);
  const perStreamBytes = Math.floor(totalTargetBytes / streamCount);
  const cpStepBytes = Math.floor(cpMb * 1024 * 1024);

  let totalBytesRead = 0;
  let nextCpBytes = cpStepBytes;
  const checkpoints = [];

  const tGlobalStart = Date.now();
  let lastCpTime = tGlobalStart;
  let lastCpBytes = 0;

  const recordCheckpoints = () => {
    while (totalBytesRead >= nextCpBytes) {
      const now = Date.now();
      const intervalMs = Math.max(now - lastCpTime, 1);
      const elapsedMs = Math.max(now - tGlobalStart, 1);
      const deltaBytes = totalBytesRead - lastCpBytes;

      checkpoints.push({
        at_mb: Number((totalBytesRead / (1024 * 1024)).toFixed(1)),
        elapsed_s: Number((elapsedMs / 1000).toFixed(2)),
        interval_mb_s: Number(((deltaBytes / (1024 * 1024)) / (intervalMs / 1000)).toFixed(2)),
        avg_mb_s: Number(((totalBytesRead / (1024 * 1024)) / (elapsedMs / 1000)).toFixed(2)),
      });

      lastCpTime = now;
      lastCpBytes = totalBytesRead;
      nextCpBytes += cpStepBytes;
    }
  };

  const runOneStream = async (idx) => {
    const sStart = baseStart + idx * perStreamBytes;
    const sEnd = sStart + perStreamBytes - 1;
    const sT0 = Date.now();
    let reader = null;
    let streamBytes = 0;

    try {
      const res = await fetch(targetUrl, {
        method: "GET",
        headers: {
          Range: `bytes=${sStart}-${sEnd}`,
          "Accept-Encoding": "identity",
          "Cache-Control": "no-cache",
          "User-Agent": "Mozilla/5.0",
        },
        cf: { cacheTtl: -1, cacheEverything: false },
        redirect: "follow",
        signal: AbortSignal.timeout(90000),
      });

      const ttfbMs = Date.now() - sT0;
      if (!res.ok && res.status !== 206) {
        try {
          await res.body?.cancel();
        } catch {}
        return {
          stream: idx + 1,
          ok: false,
          status: res.status,
          ttfb_ms: ttfbMs,
          error: `Upstream HTTP ${res.status}`,
        };
      }

      const tReadStart = Date.now();
      reader = res.body.getReader();

      while (streamBytes < perStreamBytes) {
        const { value, done } = await reader.read();
        if (done) break;

        const take = Math.min(value.byteLength, perStreamBytes - streamBytes);
        streamBytes += take;
        totalBytesRead += take;
        recordCheckpoints();

        if (streamBytes >= perStreamBytes) {
          try {
            await reader.cancel();
          } catch {}
          break;
        }
      }

      const dlMs = Math.max(Date.now() - tReadStart, 1);
      const mbRead = streamBytes / (1024 * 1024);

      return {
        stream: idx + 1,
        ok: true,
        status: res.status,
        range_honored: res.status === 206,
        mb_read: Number(mbRead.toFixed(2)),
        ttfb_ms: ttfbMs,
        download_ms: dlMs,
        speed_mb_s: Number((mbRead / (dlMs / 1000)).toFixed(2)),
      };
    } catch (e) {
      try {
        await reader?.cancel();
      } catch {}
      return {
        stream: idx + 1,
        ok: false,
        mb_read: Number((streamBytes / (1024 * 1024)).toFixed(2)),
        error: e.message,
      };
    }
  };

  const perStream = await Promise.all(
    Array.from({ length: streamCount }, (_, i) => runOneStream(i))
  );

  const totalMs = Math.max(Date.now() - tGlobalStart, 1);
  const totalMbRead = totalBytesRead / (1024 * 1024);
  const avgMbS = totalMbRead / (totalMs / 1000);

  return jsonResp({
    ok: perStream.some((s) => s.ok),
    colo,
    streams: streamCount,
    requested_mb: totalMb,
    total_mb_read: Number(totalMbRead.toFixed(2)),
    total_time_s: Number((totalMs / 1000).toFixed(2)),
    avg_speed_mb_s: Number(avgMbS.toFixed(2)),
    avg_speed_mbps: Number((avgMbS * 8).toFixed(1)),
    checkpoints,
    per_stream: perStream,
  });
}

async function handleBdMeta(request, url) {
  const { targetUrl } = await extractParams(request, url);
  if (!targetUrl) return jsonResp({ ok: false, error: "Missing 'url'" }, 400);

  try {
    const t0 = Date.now();
    const res = await fetch(targetUrl, {
      method: "GET",
      headers: {
        Range: "bytes=0-0",
        "Accept-Encoding": "identity",
        "Cache-Control": "no-cache",
        "User-Agent": "Mozilla/5.0",
      },
      cf: { cacheTtl: -1, cacheEverything: false },
      redirect: "follow",
      signal: AbortSignal.timeout(15000),
    });

    const contentRange = res.headers.get("content-range") || "";
    const contentLength = res.headers.get("content-length") || "";
    const acceptRanges = res.headers.get("accept-ranges") || "";
    const contentType = res.headers.get("content-type") || "application/octet-stream";
    const finalUrl = res.url || targetUrl;

    try {
      await res.body?.cancel();
    } catch {}

    let totalBytes = null;
    let supportsRange = false;

    const rangeMatch = contentRange.match(/\/(\d+)$/);
    if (res.status === 206 && rangeMatch) {
      totalBytes = Number(rangeMatch[1]);
      supportsRange = true;
    } else if (contentLength && /^\d+$/.test(contentLength)) {
      totalBytes = Number(contentLength);
      supportsRange = acceptRanges.toLowerCase().includes("bytes");
    }

    return jsonResp({
      ok: res.ok || res.status === 206,
      colo: request.cf?.colo || "unknown",
      status: res.status,
      total_bytes: totalBytes,
      supports_range: supportsRange,
      content_type: contentType,
      final_url: finalUrl,
      time_ms: Date.now() - t0,
    });
  } catch (e) {
    return jsonResp(
      { ok: false, colo: request.cf?.colo || "unknown", error: e.message },
      502
    );
  }
}

async function handleBdTcpPush(request, url) {
  const { targetUrl, tcpHost, tcpPort, streamId, connId, start, end, secret } =
    await extractParams(request, url);

  if (!targetUrl || !tcpHost || !tcpPort || Number.isNaN(tcpPort)) {
    return jsonResp({ ok: false, error: "Missing 'url', 'tcp_host', or 'tcp_port'" }, 400);
  }

  const startByte = start != null && !Number.isNaN(start) ? start : 0;
  const endByte = end != null && !Number.isNaN(end) ? end : null;
  const colo = request.cf?.colo || "unknown";
  const t0 = Date.now();

  let socket = null;
  let upstream = null;

  try {
    const reqHeaders = {
      "Accept-Encoding": "identity",
      "Cache-Control": "no-cache",
      "User-Agent": "Mozilla/5.0",
    };

    if (endByte != null) {
      reqHeaders.Range = `bytes=${startByte}-${endByte}`;
    } else if (startByte > 0) {
      reqHeaders.Range = `bytes=${startByte}-`;
    }

    upstream = await fetch(targetUrl, {
      method: "GET",
      headers: reqHeaders,
      cf: { cacheTtl: -1, cacheEverything: false },
      redirect: "follow",
    });

    if (!upstream.ok && upstream.status !== 206) {
      try {
        await upstream.body?.cancel();
      } catch {}
      return jsonResp({ ok: false, colo, error: `Upstream HTTP ${upstream.status}` }, 502);
    }

    if (upstream.status === 200 && startByte > 0) {
      try {
        await upstream.body?.cancel();
      } catch {}
      return jsonResp(
        { ok: false, colo, error: "Upstream ignored Range header on resume (returned 200)" },
        502
      );
    }

    socket = connect({ hostname: tcpHost, port: tcpPort });
    await withTimeout(socket.opened, 12000, `TCP connect to ${tcpHost}:${tcpPort} timed out`);

    const writer = socket.writable.getWriter();
    const handshake = new TextEncoder().encode(
      JSON.stringify({
        secret: secret || "",
        stream_id: streamId,
        conn_id: connId,
        start: startByte,
        end: endByte,
      }) + "\n"
    );
    await writer.write(handshake);
    writer.releaseLock();

    await upstream.body.pipeTo(socket.writable);

    return jsonResp({
      ok: true,
      colo,
      stream_id: streamId,
      conn_id: connId,
      upstream_status: upstream.status,
      start_offset: startByte,
      end_offset: endByte,
      time_ms: Date.now() - t0,
    });
  } catch (e) {
    try {
      await upstream?.body?.cancel();
    } catch {}
    try {
      socket?.close();
    } catch {}
    return jsonResp(
      { ok: false, colo, stream_id: streamId, conn_id: connId, error: e.message, time_ms: Date.now() - t0 },
      502
    );
  }
}

async function handleBdPush(request, url) {
  const { targetUrl, destUrl, start, end, secret } = await extractParams(request, url);
  if (!targetUrl || !destUrl) {
    return jsonResp({ ok: false, error: "Missing 'url' or 'dest'" }, 400);
  }
  if (start == null || end == null || Number.isNaN(start) || Number.isNaN(end) || end < start) {
    return jsonResp({ ok: false, error: "Invalid 'start' / 'end' byte range" }, 400);
  }

  const colo = request.cf?.colo || "unknown";
  const t0 = Date.now();

  try {
    const upstream = await fetch(targetUrl, {
      method: "GET",
      headers: {
        Range: `bytes=${start}-${end}`,
        "Accept-Encoding": "identity",
        "Cache-Control": "no-cache",
        "User-Agent": "Mozilla/5.0",
      },
      cf: { cacheTtl: -1, cacheEverything: false },
      redirect: "follow",
      signal: AbortSignal.timeout(120000),
    });

    if (!upstream.ok && upstream.status !== 206) {
      try {
        await upstream.body?.cancel();
      } catch {}
      return jsonResp(
        { ok: false, colo, error: `Upstream HTTP ${upstream.status}` },
        502
      );
    }

    if (upstream.status === 200 && start > 0) {
      try {
        await upstream.body?.cancel();
      } catch {}
      return jsonResp(
        { ok: false, colo, error: "Upstream ignored Range header (returned 200)" },
        502
      );
    }

    const expectedLen = end - start + 1;
    const upstreamLen = upstream.headers.get("content-length") || String(expectedLen);

    const pushHeaders = new Headers({
      "Content-Type": "application/octet-stream",
      "Content-Length": upstreamLen,
      "X-Upload-Secret": secret || "",
      "X-Chunk-Start": String(start),
      "X-Chunk-End": String(end),
      "X-Expected-Bytes": upstreamLen,
    });

    const destRes = await fetch(destUrl, {
      method: "POST",
      headers: pushHeaders,
      body: upstream.body,
      signal: AbortSignal.timeout(120000),
    });

    let destBody = null;
    const rawDest = await destRes.text();
    try {
      destBody = JSON.parse(rawDest);
    } catch {
      destBody = rawDest.slice(0, 300);
    }

    return jsonResp(
      {
        ok: destRes.ok,
        colo,
        upstream_status: upstream.status,
        bytes_sent: Number(upstreamLen),
        dest_status: destRes.status,
        dest_body: destBody,
        time_ms: Date.now() - t0,
      },
      destRes.ok ? 200 : 502
    );
  } catch (e) {
    return jsonResp({ ok: false, colo, error: e.message, time_ms: Date.now() - t0 }, 502);
  }
}

async function handleBdExec(request, url) {
  const { targetUrl } = await extractParams(request, url);
  if (!targetUrl) {
    return jsonResp(
      { error: "Missing or invalid 'url' parameter. Example: /bd-exec?url=https://example.com" },
      400
    );
  }

  const result = {
    bd_exec_colo: request.cf?.colo || "unknown",
    requester_ip_seen: request.headers.get("cf-connecting-ip") || "unknown",
    requester_country: request.cf?.country || "unknown",
    worker_outbound_info: null,
    target_url: targetUrl,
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
    const targetRes = await fetch(targetUrl, {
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

  return jsonResp(result, 200);
}

async function handleTrigger(request, url) {
  const { targetUrl, proxyRaw } = await extractParams(request, url);
  if (!targetUrl) {
    return jsonResp(
      { error: "Missing or invalid 'url' parameter. Example: /trigger?url=https://example.com" },
      400
    );
  }

  let proxyHost, proxyPort;
  try {
    ({ proxyHost, proxyPort } = parseProxy(proxyRaw));
  } catch (e) {
    return jsonResp({ error: e.message }, 400);
  }

  const report = {
    trigger_colo: request.cf?.colo || "unknown",
    proxy_used: `${proxyHost}:${proxyPort}`,
    worker_host: url.hostname,
    worker_anycast_ip: null,
    target_url: targetUrl,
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
      destPath: `/bd-exec?url=${encodeURIComponent(targetUrl)}`,
    });

    report.bd_exec_http_status = resp.statusLine;
    report.bd_exec_response = resp.parsedBody;
  } catch (e) {
    report.error = e.message;
  }

  return jsonResp(report, 200);
}

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/bd-gdrive-batch") return handleBdGdriveBatch(request, url);
    if (url.pathname === "/bd-gdrive-chunk") return handleBdGdriveChunk(request, url);
    if (url.pathname === "/bd-speed") return handleBdSpeed(request, url);
    if (url.pathname === "/bd-meta") return handleBdMeta(request, url);
    if (url.pathname === "/bd-tcp-push") return handleBdTcpPush(request, url);
    if (url.pathname === "/bd-push") return handleBdPush(request, url);
    if (url.pathname === "/bd-exec") return handleBdExec(request, url);
    if (url.pathname === "/trigger") return handleTrigger(request, url);

    return jsonResp({
      endpoints: [
        "/bd-gdrive-batch",
        "/bd-gdrive-chunk",
        "/bd-speed",
        "/bd-meta",
        "/bd-tcp-push",
        "/bd-push",
        "/bd-exec",
        "/trigger",
      ],
    });
  },
};
