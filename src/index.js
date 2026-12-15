export default {
  async fetch(request) {
    const report = {
      ingress_colo: request.cf?.colo || "unknown",
      outbound_info: null,
      target_status: null,
    };

    try {
      const ipRes = await fetch("https://ipinfo.io/json");
      report.outbound_info = await ipRes.json();
    } catch (e) {
      report.outbound_info = e.message;
    }

    try {
      const targetRes = await fetch("https://media.ctgfun.com", {
        redirect: "manual",
        signal: AbortSignal.timeout(10000),
      });
      const text = await targetRes.text();
      report.target_status = `${targetRes.status} | ${text.slice(0, 120).replace(/\n/g, " ")}`;
    } catch (e) {
      report.target_status = `FAILED: ${e.message}`;
    }

    return new Response(JSON.stringify(report, null, 2), {
      headers: { "Content-Type": "application/json" },
    });
  },
};
