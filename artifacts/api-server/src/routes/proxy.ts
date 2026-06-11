import { Router } from "express";

const router = Router();

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.5",
  "Accept-Encoding": "identity",
  "Cache-Control": "no-cache",
  Pragma: "no-cache",
};

const BLOCKED_RESPONSE_HEADERS = new Set([
  "x-frame-options",
  "content-security-policy",
  "content-security-policy-report-only",
  "x-content-type-options",
]);

// Script injected when upstream returns an error page — lets parent know immediately
const ERROR_NOTIFY_SCRIPT = `<script>
(function(){
  try {
    window.parent.postMessage({type:'proxy_error',status:STATUS_CODE},'*');
  } catch(e){}
  // Also fire after a short delay in case parent isn't listening yet
  setTimeout(function(){
    try { window.parent.postMessage({type:'proxy_error',status:STATUS_CODE},'*'); } catch(e){}
  }, 500);
})();
</script>`;

router.get("/proxy", async (req, res) => {
  const rawUrl = req.query.url as string | undefined;
  if (!rawUrl) {
    return res.status(400).json({ error: "url query param required" });
  }

  let targetUrl: URL;
  try {
    targetUrl = new URL(rawUrl);
    if (targetUrl.protocol !== "http:" && targetUrl.protocol !== "https:") {
      throw new Error("Only http/https allowed");
    }
  } catch {
    return res.status(400).json({ error: "Invalid URL" });
  }

  try {
    const upstream = await fetch(targetUrl.href, {
      headers: {
        ...BROWSER_HEADERS,
        Referer: targetUrl.origin + "/",
        Host: targetUrl.hostname,
      },
      redirect: "follow",
    });

    const contentType = upstream.headers.get("content-type") ?? "text/html; charset=utf-8";
    const isError = upstream.status >= 400;

    for (const [key, value] of upstream.headers.entries()) {
      if (!BLOCKED_RESPONSE_HEADERS.has(key.toLowerCase())) {
        try { res.setHeader(key, value); } catch { /* skip invalid headers */ }
      }
    }

    if (contentType.includes("text/html")) {
      let html = await upstream.text();

      const base = `${targetUrl.origin}/`;

      if (/<head[\s>]/i.test(html)) {
        html = html.replace(/<head([\s>])/i, `<head$1<base href="${base}">`);
      } else {
        html = `<base href="${base}">` + html;
      }

      // Neutralise frame-busting JS
      html = html.replace(
        /<script([^>]*?)>([\s\S]*?)<\/script>/gi,
        (match, attrs, body) => {
          const cleaned = body
            .replace(/window\.location\s*=\s*[^;]+;?/g, "")
            .replace(/window\.top\s*[!=]/g, "window.self !=")
            .replace(/window\.parent\s*[!=]/g, "window.self !=")
            .replace(/top\s*!==?\s*self/g, "false")
            .replace(/parent\s*!==?\s*self/g, "false")
            .replace(/top\s*===?\s*self/g, "true")
            .replace(/self\s*!==?\s*top/g, "false");
          return `<script${attrs}>${cleaned}</script>`;
        }
      );

      // If upstream returned an error, inject a postMessage so the parent can
      // immediately advance to the next fallback server without waiting.
      if (isError) {
        const notifyScript = ERROR_NOTIFY_SCRIPT.replace(/STATUS_CODE/g, String(upstream.status));
        if (/<\/head>/i.test(html)) {
          html = html.replace(/<\/head>/i, `${notifyScript}</head>`);
        } else {
          html = notifyScript + html;
        }
      }

      res.setHeader("Content-Type", contentType);
      return res.send(html);
    }

    const buffer = Buffer.from(await upstream.arrayBuffer());
    return res.send(buffer);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    const errHtml = ERROR_NOTIFY_SCRIPT.replace(/STATUS_CODE/g, "502") +
      `<html><body style="background:#111;color:#888;font-family:monospace;padding:2rem">
        <p>Proxy error (502): ${msg.replace(/</g, "&lt;")}</p>
      </body></html>`;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(200).send(errHtml);
  }
});

export default router;
