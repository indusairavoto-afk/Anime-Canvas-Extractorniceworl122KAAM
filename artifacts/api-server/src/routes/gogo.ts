import { Router } from "express";

const router = Router();

const BROWSER_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.5",
  "Accept-Encoding": "identity",
  "Cache-Control": "no-cache",
};

/** Ensure a URL is absolute with https scheme. Handles protocol-relative URLs. */
function normalizeUrl(url: string): string {
  url = url.trim();
  if (url.startsWith("//")) return "https:" + url;
  if (!url.startsWith("http://") && !url.startsWith("https://")) return "https://" + url;
  return url;
}

/**
 * GET /api/gogo/cdn-url?slug=...&ep=...
 * Fetches the gogoanimes.cv episode page and extracts the CDN player iframe URL
 * (usually gogoanime.com.by/streaming.php).  We embed this URL directly through
 * our proxy so CDN_VIDEO_FULLSCREEN can inject into it and make the video fullscreen.
 *
 * Note: a two-step extraction (streaming.php → inner player URL) was tried but
 * returned unreliable episode IDs from static HTML — the inner player URL is set
 * dynamically by player JS, so the static scrape grabbed the wrong ID and caused
 * 404 errors.  Sticking to step-1 (streaming.php) is the safe approach.
 */
router.get("/gogo/cdn-url", async (req, res) => {
  const slug = req.query.slug as string | undefined;
  const ep = req.query.ep as string | undefined;

  if (!slug || !ep) {
    return res.status(400).json({ error: "slug and ep query params are required" });
  }

  const pageUrl = `https://gogoanimes.cv/${slug}-episode-${ep}/`;

  try {
    const upstream = await fetch(pageUrl, {
      headers: {
        ...BROWSER_HEADERS,
        Referer: "https://gogoanimes.cv/",
        Host: "gogoanimes.cv",
      },
    });

    if (!upstream.ok) {
      return res.status(upstream.status).json({ error: `gogoanimes.cv returned ${upstream.status}` });
    }

    const html = await upstream.text();

    // Pattern 1: data-video="..." attribute — may be a direct URL or an HTML-entity-encoded
    // <iframe src="..."> string (both variants seen in the wild).
    const m1 = html.match(/data-video=["']([^"']+)["']/);
    if (m1?.[1]) {
      const raw = m1[1];
      if (raw.startsWith("http") || raw.startsWith("//")) {
        return res.json({ cdnUrl: normalizeUrl(raw), via: "data-video-url" });
      }
      const decoded = raw
        .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'");
      const srcM = decoded.match(/src=["']([^"']+)["']/);
      if (srcM?.[1]) return res.json({ cdnUrl: normalizeUrl(srcM[1]), via: "data-video-src" });
    }

    // Pattern 2: script variable like var link = "...streaming..."
    const m2 = html.match(/(?:var\s+link|link\s*=)\s*["']([^"']*streaming[^"']*)["']/i);
    if (m2?.[1]) return res.json({ cdnUrl: normalizeUrl(m2[1]), via: "script-var" });

    // Pattern 3: <iframe src="..."> pointing to known CDN keywords
    const m3 = html.match(
      /<iframe[^>]+src=["']([^"']*(?:streaming|embed|gogoplay|embtaku|vidstreaming|gogo-stream)[^"']*)["'][^>]*>/i,
    );
    if (m3?.[1]) return res.json({ cdnUrl: normalizeUrl(m3[1]), via: "iframe-cdn" });

    // Pattern 4: any external iframe (not gogoanimes.cv itself)
    const m4 = html.match(
      /<iframe[^>]+src=["']((?:https?:)?\/\/(?!(?:www\.)?gogoanimes)[^"']+)["'][^>]*>/i,
    );
    if (m4?.[1]) return res.json({ cdnUrl: normalizeUrl(m4[1]), via: "iframe-external" });

    return res.status(404).json({ error: "No CDN player URL found", pageUrl });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return res.status(502).json({ error: msg });
  }
});

export default router;
