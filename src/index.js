
const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: JSON_HEADERS
  });
}

function getAllowedHosts(env) {
  return (env.ALLOWED_HOSTS || env.ORIGIN_HOST || "")
    .split(",")
    .map(host => host.trim().toLowerCase())
    .filter(Boolean);
}

function allowedHost(host, env) {
  return getAllowedHosts(env).includes(host.toLowerCase());
}

function workerInfo(request) {
  return {
    colo: request.cf?.colo || "unknown",
    country: request.cf?.country || "unknown",
    placement: request.headers.get("cf-placement") || "not-reported",
    ray: request.headers.get("cf-ray") || "unknown"
  };
}

async function checkOutboundIP() {
  const response = await fetch("https://ipinfo.io/json", {
    headers: {
      "Accept": "application/json"
    },
    redirect: "error"
  });

  if (!response.ok) {
    throw new Error(`IP lookup returned HTTP ${response.status}`);
  }

  const data = await response.json();

  return {
    ip: data.ip || null,
    city: data.city || null,
    region: data.region || null,
    country: data.country || null,
    org: data.org || null
  };
}

async function checkOrigin(host) {
  const started = Date.now();

  const response = await fetch(`https://${host}/`, {
    method: "HEAD",
    redirect: "manual",
    headers: {
      "User-Agent": "Mozilla/5.0",
      "Accept": "*/*"
    }
  });

  const result = {
    status: response.status,
    statusText: response.statusText,
    durationMs: Date.now() - started,
    location: response.headers.get("Location"),
    contentType: response.headers.get("Content-Type"),
    server: response.headers.get("Server"),
    acceptRanges: response.headers.get("Accept-Ranges")
  };

  await response.body?.cancel();

  return result;
}

export default {
  async fetch(request, env) {
    const incoming = new URL(request.url);
    const info = workerInfo(request);

    // Basic health check
    if (incoming.pathname === "/health") {
      return json({
        status: "online",
        worker: info,
        origin: env.ORIGIN_HOST || null,
        note: "colo identifies Worker execution location, not outbound IP location."
      });
    }

    // Outbound IP and origin connectivity diagnostics
    if (incoming.pathname === "/diagnostics") {
      if (!env.ORIGIN_HOST) {
        return json({
          error: "ORIGIN_HOST is not configured"
        }, 500);
      }

      const [ipResult, originResult] = await Promise.allSettled([
        checkOutboundIP(),
        checkOrigin(env.ORIGIN_HOST)
      ]);

      return json({
        status: "diagnostics_complete",

        workerExecution: info,

        outboundIP: ipResult.status === "fulfilled"
          ? {
              success: true,
              ...ipResult.value,
              note: "Location is based on external IP geolocation, not a guaranteed physical colo."
            }
          : {
              success: false,
              error: String(ipResult.reason)
            },

        originProbe: originResult.status === "fulfilled"
          ? {
              success: true,
              host: env.ORIGIN_HOST,
              ...originResult.value
            }
          : {
              success: false,
              host: env.ORIGIN_HOST,
              error: String(originResult.reason)
            },

        limitations: [
          "Worker code cannot select DAC directly.",
          "Outbound IP geolocation does not prove BDIX routing.",
          "The IP lookup destination may use a different route from the media origin."
        ]
      });
    }

    // Only GET and HEAD are supported
    if (!["GET", "HEAD"].includes(request.method)) {
      return json({
        error: "Only GET and HEAD are supported"
      }, 405);
    }

    if (!env.ORIGIN_HOST) {
      return json({
        error: "ORIGIN_HOST is not configured"
      }, 500);
    }

    if (!incoming.pathname.startsWith("/download/")) {
      return json({
        error: "Use /download/<filename-or-path>",
        availableEndpoints: [
          "/health",
          "/diagnostics",
          "/download/<filename-or-path>"
        ]
      }, 404);
    }

    const originHost = env.ORIGIN_HOST.toLowerCase();

    let target;

    try {
      target = new URL(
        incoming.pathname.slice("/download".length) +
        incoming.search,
        `https://${originHost}`
      );
    } catch {
      return json({
        error: "Invalid download URL"
      }, 400);
    }

    if (
      target.protocol !== "https:" ||
      !allowedHost(target.hostname, env)
    ) {
      return json({
        error: "Invalid origin hostname"
      }, 403);
    }

    const headers = new Headers();

    // Forward range and conditional request headers
    for (const name of [
      "range",
      "if-range",
      "if-none-match",
      "if-modified-since"
    ]) {
      const value = request.headers.get(name);

      if (value) {
        headers.set(name, value);
      }
    }

    headers.set(
      "Accept",
      request.headers.get("Accept") || "*/*"
    );

    headers.set("Accept-Encoding", "identity");
    headers.set("User-Agent", "Mozilla/5.0");
    headers.set("Referer", `https://${originHost}/`);

    const method = request.method;
    const maxRedirects = 5;

    try {
      let upstream;

      for (let i = 0; i <= maxRedirects; i++) {
        if (
          target.protocol !== "https:" ||
          !allowedHost(target.hostname, env)
        ) {
          return json({
            error: "Redirect destination is not allowlisted",
            hostname: target.hostname
          }, 502);
        }

        upstream = await fetch(target.toString(), {
          method,
          headers,
          redirect: "manual",
          signal: request.signal
        });

        const isRedirect = [
          301, 302, 303, 307, 308
        ].includes(upstream.status);

        if (!isRedirect) {
          break;
        }

        const location = upstream.headers.get("Location");

        if (!location) {
          break;
        }

        if (i === maxRedirects) {
          await upstream.body?.cancel();

          return json({
            error: "Too many redirects"
          }, 502);
        }

        const next = new URL(location, target);

        await upstream.body?.cancel();

        if (
          next.protocol !== "https:" ||
          !allowedHost(next.hostname, env)
        ) {
          return json({
            error: "Origin redirected to an unapproved hostname",
            hostname: next.hostname,
            message: "Add the verified media hostname to ALLOWED_HOSTS."
          }, 502);
        }

        target = next;
      }

      const outputHeaders = new Headers();

      const passHeaders = [
        "content-type",
        "content-length",
        "content-range",
        "accept-ranges",
        "content-disposition",
        "last-modified",
        "etag"
      ];

      for (const name of passHeaders) {
        const value = upstream.headers.get(name);

        if (value !== null) {
          outputHeaders.set(name, value);
        }
      }

      outputHeaders.set("cache-control", "no-store");

      outputHeaders.set(
        "x-worker-colo",
        info.colo
      );

      outputHeaders.set(
        "x-worker-placement",
        info.placement
      );

      return new Response(
        method === "HEAD" ? null : upstream.body,
        {
          status: upstream.status,
          headers: outputHeaders
        }
      );

    } catch (error) {
      return json({
        error: "Upstream connection failed",
        detail: String(error),
        worker: info
      }, 502);
    }
  }
};
