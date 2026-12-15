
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

function allowedHost(host, env) {
  const hosts = (env.ALLOWED_HOSTS || env.ORIGIN_HOST)
    .split(",")
    .map(x => x.trim().toLowerCase())
    .filter(Boolean);

  return hosts.includes(host.toLowerCase());
}

export default {
  async fetch(request, env) {
    const incoming = new URL(request.url);

    if (incoming.pathname === "/health") {
      return json({
        status: "online",
        colo: request.cf?.colo || "unknown",
        origin: env.ORIGIN_HOST
      });
    }

    if (!["GET", "HEAD"].includes(request.method)) {
      return json({ error: "Only GET and HEAD are supported" }, 405);
    }

    if (!env.RELAY_TOKEN) {
      return json({ error: "Relay token is not configured" }, 500);
    }

    const authorization = request.headers.get("Authorization");

    if (authorization !== `Bearer ${env.RELAY_TOKEN}`) {
      return json({ error: "Unauthorized" }, 401);
    }

    if (!incoming.pathname.startsWith("/download/")) {
      return json({
        error: "Use /download/<filename-or-path>"
      }, 404);
    }

    const originHost = env.ORIGIN_HOST.toLowerCase();

    let target = new URL(
      incoming.pathname.slice("/download".length) +
      incoming.search,
      `https://${originHost}`
    );

    if (!allowedHost(target.hostname, env)) {
      return json({ error: "Invalid origin hostname" }, 403);
    }

    const headers = new Headers();

    // Preserve download and partial-content semantics.
    for (const name of [
      "range",
      "if-range",
      "if-none-match",
      "if-modified-since"
    ]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }

    headers.set("Accept", request.headers.get("Accept") || "*/*");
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
          redirect: "manual"
        });

        const isRedirect = [301, 302, 303, 307, 308]
          .includes(upstream.status);

        if (!isRedirect) break;

        const location = upstream.headers.get("Location");

        if (!location) break;

        if (i === maxRedirects) {
          return json({ error: "Too many redirects" }, 502);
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
            message: "Add the verified media hostname to ALLOWED_HOSTS if appropriate."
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
        "etag",
        "cache-control"
      ];

      for (const name of passHeaders) {
        const value = upstream.headers.get(name);
        if (value !== null) {
          outputHeaders.set(name, value);
        }
      }

      outputHeaders.set("cache-control", "no-store");
      outputHeaders.set("x-relay-colo", request.cf?.colo || "unknown");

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
        detail: String(error)
      }, 502);
    }
  }
};
