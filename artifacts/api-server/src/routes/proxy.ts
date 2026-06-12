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

// Injected into gogoanimes.cv pages to strip the website chrome and show only the video
const GOGO_VIDEO_ONLY = `<style>
html,body{margin:0!important;padding:0!important;background:#000!important;overflow:hidden!important}
/* Hide all page content by default */
body *{visibility:hidden!important;pointer-events:none!important}
/* Bring iframes and video elements back fullscreen */
iframe,video{
  visibility:visible!important;pointer-events:all!important;
  display:block!important;position:fixed!important;
  top:0!important;left:0!important;
  width:100vw!important;height:100vh!important;
  z-index:2147483647!important;border:0!important;
}
/* Keep buttons clickable for the auto-click script */
a,button,[onclick]{pointer-events:all!important}
</style>
<script>
(function(){
  var clicked=false;
  function tryClick(){
    if(clicked)return;
    // Try common server/play button selectors for gogoanimes.cv
    var sel=[
      '.anime_video_body_episodes_item.active a',
      '.anime_video_body_episodes_item:first-child a',
      '.servers-list li:first-child a',
      '.server-item:first-child a',
      'li.active a',
      '.choose-this-server',
      'a[class*="choose"]',
      'a[class*="server"]',
    ];
    for(var i=0;i<sel.length;i++){
      var el=document.querySelector(sel[i]);
      if(el){el.click();clicked=true;return;}
    }
    // Fallback: click any link/button whose text contains "sub" or "choose"
    var els=document.querySelectorAll('a,button');
    for(var i=0;i<els.length;i++){
      var t=(els[i].textContent||'').trim().toLowerCase();
      if(t==='sub'||t.includes('choose this')||t.includes('play sub')){
        els[i].click();clicked=true;return;
      }
    }
  }
  // Try immediately, then retry with delays to handle lazy-rendered buttons
  [100,400,800,1500,3000].forEach(function(d){setTimeout(tryClick,d);});
  document.addEventListener('DOMContentLoaded',function(){[0,300,800].forEach(function(d){setTimeout(tryClick,d);});});
})();
</script>`;

// Injected when proxy is called with &hideChrome=1 — strips all page UI and makes the
// <video> element fill the entire viewport. Used for CDN player pages (e.g. streaming.php).
// CSS alone is not enough: JW Player sets inline styles and transform on ancestors (which
// breaks position:fixed), so JS uses setProperty(...,'important') — the only way to beat
// both high-specificity stylesheets AND inline styles set by the player.
// Injected when proxy is called with &hideChrome=1.
// CSS-only: hides site navigation/header/footer without touching the video player.
// The streaming.php page renders the player via player2.js (JavaScript-driven),
// so any JS that tries to find and fullscreen <video> runs before the player exists
// and breaks things. We hide only the known GoGo site-chrome CSS selectors and let
// the player render naturally inside our <iframe> which already fills the player area.
const CDN_VIDEO_FULLSCREEN = `<style>
html,body{margin:0!important;padding:0!important;background:#000!important;}
/* Hide GoGoAnime site navigation, header, footer — but leave the player alone */
header,footer,nav,.header,.footer,.nav,.menu,.preheader,.topbar,
[id="header"],[id="footer"],[id="nav"],[id="navigation"],
[id="menu"],[id="top-bar"],[id="preheader"],
[class*="-header"],[class*="-footer"],[class*="-nav"],
[class*="header-"],[class*="footer-"],[class*="nav-"],
.site-header,.site-footer,.site-nav,.top-bar,.navigation,
.anime_info,.anime_info_body,.recent-release,
.right-side,.left-side,aside{
  display:none!important;
}
/* Let the player container fill available space */
#player,#main-wrapper,#content,.content-wrapper,.player-wrap,.play-video{
  width:100vw!important;height:100vh!important;
  max-width:none!important;max-height:none!important;
  margin:0!important;padding:0!important;
}
/* Make the player iframe/video fill its container */
#player iframe,#player video,#content iframe,#content video,
.player-wrap iframe,.player-wrap video{
  width:100%!important;height:100%!important;
  display:block!important;
}
</style>`;

// Injected into ALL proxied HTML pages — bridges <video> events/commands via postMessage
// so our custom player controls can drive any CDN video player we proxy.
const VIDEO_CONTROL_BRIDGE = `<script>
(function(){
  var _b=false;
  function init(){
    if(_b)return;
    var v=document.querySelector('video');
    if(!v){return;}
    _b=true;
    function send(){
      try{window.parent.postMessage({
        type:'na_video_state',
        paused:v.paused,
        ended:v.ended,
        time:v.currentTime||0,
        duration:v.duration||0,
        volume:v.volume,
        buffered:v.buffered.length?v.buffered.end(v.buffered.length-1):0
      },'*');}catch(e){}
    }
    ['play','pause','ended','timeupdate','loadedmetadata','volumechange','seeking'].forEach(function(n){
      v.addEventListener(n,send);
    });
    window.addEventListener('message',function(e){
      if(!e.data||!e.data.na_cmd)return;
      var c=e.data;
      switch(c.na_cmd){
        case'play':try{v.play();}catch(e){}break;
        case'pause':v.pause();break;
        case'toggle':if(v.paused){try{v.play();}catch(e){}}else{v.pause();}break;
        case'seek':if(isFinite(c.time))v.currentTime=c.time;break;
        case'skip':if(isFinite(c.delta))v.currentTime=Math.max(0,v.currentTime+c.delta);break;
        case'volume':if(isFinite(c.vol))v.volume=Math.max(0,Math.min(1,c.vol));break;
        case'query':send();break;
      }
    });
    send();
  }
  [0,300,800,1500,3000,5000].forEach(function(d){setTimeout(init,d);});
  document.addEventListener('DOMContentLoaded',function(){[0,300,800].forEach(function(d){setTimeout(init,d);});});
})();
</script>`;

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

      // Inject <base> before </head> so we never break <head> attributes like profile="..."
      const baseTag = `<base href="${base}">`;
      if (/<\/head>/i.test(html)) {
        html = html.replace(/<\/head>/i, `${baseTag}</head>`);
      } else {
        html = baseTag + html;
      }

      // For gogoanimes.cv — strip website chrome, show video only
      if (targetUrl.hostname.includes("gogoanimes")) {
        if (/<\/head>/i.test(html)) {
          html = html.replace(/<\/head>/i, `${GOGO_VIDEO_ONLY}</head>`);
        } else {
          html = GOGO_VIDEO_ONLY + html;
        }
      }

      // hideChrome=1 — strip CDN player page chrome and make <video> fill the viewport
      if (req.query.hideChrome === "1") {
        if (/<\/head>/i.test(html)) {
          html = html.replace(/<\/head>/i, `${CDN_VIDEO_FULLSCREEN}</head>`);
        } else {
          html = CDN_VIDEO_FULLSCREEN + html;
        }
      }

      // Inject control bridge into ALL proxied HTML pages so our play/pause/seek
      // controls can drive whatever <video> element the CDN player renders.
      if (/<\/head>/i.test(html)) {
        html = html.replace(/<\/head>/i, `${VIDEO_CONTROL_BRIDGE}</head>`);
      } else {
        html = VIDEO_CONTROL_BRIDGE + html;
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
