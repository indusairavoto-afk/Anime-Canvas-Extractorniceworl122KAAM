import { useState, useEffect, useRef } from "react";
import { Link, useParams, useLocation } from "wouter";
import {
  ArrowLeft, Search, Grid3X3, List, Play, Pause, SkipForward, SkipBack,
  RotateCcw, RotateCw, Scissors, Bookmark, BookmarkCheck, ChevronDown,
  MessageSquare, ThumbsUp, ThumbsDown, CornerDownRight, Eye,
} from "lucide-react";
import { useWatchlist } from "@/hooks/useWatchlist";
import { useWatchProgress } from "@/hooks/useWatchProgress";

interface StreamEpisode {
  title: string;
  thumbnail: string;
  url: string;
  site: string;
}

interface RelationNode {
  id: number;
  title: { romaji: string; english?: string | null };
  coverImage: { large?: string };
  format?: string | null;
  seasonYear?: number | null;
  relationType: string;
}

interface JikanEpisode {
  mal_id: number;
  title: string | null;
  title_romanji: string | null;
  aired: string | null;
  score: number | null;
  filler: boolean;
  recap: boolean;
}

interface AniMedia {
  id: number;
  idMal?: number | null;
  nextAiringEpisode?: { episode: number; airingAt: number } | null;
  title: { romaji: string; english?: string | null; native?: string | null };
  coverImage: { extraLarge?: string; large?: string };
  bannerImage?: string | null;
  episodes?: number | null;
  duration?: number | null;
  averageScore?: number | null;
  score?: number | null;
  status: string;
  seasonYear?: number | null;
  startDate?: { year?: number | null; month?: number | null; day?: number | null };
  countryOfOrigin?: string | null;
  format?: string | null;
  studios?: { nodes: { name: string }[] };
  streamingEpisodes: StreamEpisode[];
  relations?: {
    edges: {
      relationType: string;
      node: {
        id: number;
        title: { romaji: string; english?: string | null };
        coverImage: { large?: string };
        format?: string | null;
        seasonYear?: number | null;
      };
    }[];
  };
}

async function fetchAllJikanEpisodes(malId: number, totalEps: number): Promise<JikanEpisode[]> {
  const all: JikanEpisode[] = [];
  const maxPages = Math.ceil(Math.max(totalEps, 1) / 25) || 4;
  for (let page = 1; page <= Math.min(maxPages, 8); page++) {
    try {
      const r = await fetch(`https://api.jikan.moe/v4/anime/${malId}/episodes?page=${page}`);
      const json = await r.json();
      const batch: JikanEpisode[] = json?.data ?? [];
      all.push(...batch);
      if (!json?.pagination?.has_next_page) break;
      await new Promise((res) => setTimeout(res, 350));
    } catch { break; }
  }
  return all;
}

const STATUS_MAP: Record<string, string> = {
  FINISHED: "FINISHED",
  RELEASING: "RELEASING",
  NOT_YET_RELEASED: "UPCOMING",
  CANCELLED: "CANCELLED",
  HIATUS: "ON HIATUS",
};

const WATCH_QUERY = `
query ($id: Int!) {
  Media(id: $id, type: ANIME) {
    id
    idMal
    title { romaji english native }
    coverImage { extraLarge large }
    bannerImage
    episodes
    duration
    averageScore
    status
    seasonYear
    startDate { year month day }
    countryOfOrigin
    format
    studios(isMain: true) { nodes { name } }
    nextAiringEpisode { episode airingAt }
    streamingEpisodes { title thumbnail url site }
    relations {
      edges {
        relationType
        node {
          id
          title { romaji english }
          coverImage { large }
          format
          seasonYear
        }
      }
    }
  }
}`;

interface Comment {
  id: string;
  author: string;
  text: string;
  ts: number;
  likes: number;
}

function useLocalComments(key: string) {
  const [comments, setComments] = useState<Comment[]>(() => {
    try { return JSON.parse(localStorage.getItem(key) ?? "[]"); } catch { return []; }
  });
  const save = (next: Comment[]) => {
    setComments(next);
    localStorage.setItem(key, JSON.stringify(next));
  };
  return { comments, save };
}

export default function WatchAniList() {
  const params = useParams<{ animeId: string; episode: string }>();
  const animeId = parseInt(params.animeId ?? "0");
  const currentEp = parseInt(params.episode ?? "1");
  const [, navigate] = useLocation();

  const [anime, setAnime] = useState<AniMedia | null>(null);
  const [jikanEps, setJikanEps] = useState<JikanEpisode[]>([]);
  const [jikanLoading, setJikanLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [lang, setLang] = useState<"SUB" | "DUB">("SUB");
  const [server, setServer] = useState<"HD-1" | "HD-2" | "HD-3" | "GOGO" | "CUSTOM">("GOGO");
  const [customUrl, setCustomUrl] = useState("");
  const [urlTemplate, setUrlTemplate] = useState("");
  const [templateInput, setTemplateInput] = useState("");
  const [gogoSlug, setGogoSlug] = useState("");
  const [gogoSlugInput, setGogoSlugInput] = useState("");
  const [epSearch, setEpSearch] = useState("");
  const [epGridView, setEpGridView] = useState(false);
  const [commentText, setCommentText] = useState("");
  const [commentAuthor, setCommentAuthor] = useState(() => localStorage.getItem("na_username") ?? "");
  const [commentSort, setCommentSort] = useState<"Best" | "Newest" | "Oldest">("Newest");
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [autoRetry, setAutoRetry] = useState(0);
  const [allServersFailed, setAllServersFailed] = useState(false);
  const proxyErrRef = useRef(false); // guards onLoad flash when proxy_error fires
  const epListRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [cdnUrl, setCdnUrl] = useState<string | null>(null);
  const [cdnLoading, setCdnLoading] = useState(false);
  const [videoState, setVideoState] = useState({ paused: true, time: 0, duration: 0, buffered: 0 });

  const HD_SERVERS = ["vidsrc.to", "vidsrc.xyz", "vidsrc.icu"] as const;
  const totalHd = HD_SERVERS.length;

  const { toggle, isInList } = useWatchlist();
  const { markWatched, isWatched } = useWatchProgress();
  const saved = isInList(animeId);

  const { comments, save: saveComments } = useLocalComments(`na_comments_al_${animeId}`);

  useEffect(() => {
    if (!animeId) return;
    setLoading(true);
    setJikanEps([]);
    fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: WATCH_QUERY, variables: { id: animeId } }),
    })
      .then((r) => r.json())
      .then((json) => {
        const media: AniMedia | null = json?.data?.Media ?? null;
        if (media) {
          setAnime(media);
          if (media.idMal) {
            setJikanLoading(true);
            fetchAllJikanEpisodes(media.idMal, media.episodes ?? 0)
              .then(setJikanEps)
              .finally(() => setJikanLoading(false));
          }
        }
      })
      .finally(() => setLoading(false));
  }, [animeId]);

  useEffect(() => {
    if (anime && currentEp) markWatched(currentEp);
  }, [anime, currentEp, markWatched]);

  useEffect(() => {
    setIframeLoaded(false);
    setAutoRetry(0);
    setAllServersFailed(false);
    proxyErrRef.current = false;
    setVideoState({ paused: true, time: 0, duration: 0, buffered: 0 });
    // Reset CDN URL when anything changes so controls always match the current iframe
    setCdnUrl(null);
    setCdnLoading(false);
  }, [animeId, currentEp, lang, server]);

  // Load saved GogoAnimes slug from localStorage; derive suggestion from title if none saved
  useEffect(() => {
    if (!animeId) return;
    const saved = localStorage.getItem(`na_gogo_${animeId}`) ?? "";
    setGogoSlug(saved);
    setGogoSlugInput(saved);
  }, [animeId]);

  // Auto-advance to next HD server after 10 s if still loading
  useEffect(() => {
    if (iframeLoaded || server === "CUSTOM" || server === "GOGO") return;
    const timer = setTimeout(() => {
      if (autoRetry < totalHd - 1) {
        setAutoRetry((prev) => prev + 1);
        setIframeLoaded(false);
      }
    }, 10000);
    return () => clearTimeout(timer);
  }, [autoRetry, iframeLoaded, server, totalHd]);

  // Listen for proxy_error postMessages — instant fallback without waiting 10 s
  useEffect(() => {
    const handler = (evt: MessageEvent) => {
      if (evt.data?.type !== "proxy_error") return;
      if (server === "CUSTOM" || server === "GOGO") return;
      proxyErrRef.current = true;
      if (autoRetry < totalHd - 1) {
        setAutoRetry((prev) => prev + 1);
        setIframeLoaded(false);
        // Reset the guard after new iframe starts
        setTimeout(() => { proxyErrRef.current = false; }, 300);
      } else {
        // All HD servers exhausted
        setAllServersFailed(true);
      }
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, [autoRetry, server, totalHd]);

  // Load saved URL template from localStorage when anime changes
  useEffect(() => {
    if (!animeId) return;
    const saved = localStorage.getItem(`na_template_${animeId}`) ?? "";
    setUrlTemplate(saved);
    setTemplateInput(saved);
  }, [animeId]);

  // When template or episode changes, auto-fill customUrl
  useEffect(() => {
    if (urlTemplate && urlTemplate.includes("{ep}")) {
      const filled = urlTemplate.replace(/\{ep\}/g, String(currentEp));
      setCustomUrl(filled);
      if (server !== "CUSTOM") setServer("CUSTOM");
    }
  }, [urlTemplate, currentEp]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveTemplate = () => {
    const t = templateInput.trim();
    setUrlTemplate(t);
    localStorage.setItem(`na_template_${animeId}`, t);
    if (t && t.includes("{ep}")) {
      const filled = t.replace(/\{ep\}/g, String(currentEp));
      setCustomUrl(filled);
      setServer("CUSTOM");
      setIframeLoaded(false);
    }
  };

  const clearTemplate = () => {
    setUrlTemplate("");
    setTemplateInput("");
    setCustomUrl("");
    localStorage.removeItem(`na_template_${animeId}`);
  };

  function deriveGogoSlug(rawTitle: string): string {
    return rawTitle
      .toLowerCase()
      // Remove special chars WITHOUT inserting a space — so "Re:ZERO" → "rezero" not "re zero"
      .replace(/[^a-z0-9\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "");
  }

  const activateGogo = (slug?: string) => {
    const s = (slug ?? deriveGogoSlug(title)).trim();
    setGogoSlug(s);
    setGogoSlugInput(s);
    localStorage.setItem(`na_gogo_${animeId}`, s);
    setServer("GOGO");
    setAllServersFailed(false);
    setIframeLoaded(false);
  };

  useEffect(() => {
    if (epListRef.current) {
      const active = epListRef.current.querySelector("[data-active='true']");
      active?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [anime, currentEp]);

  const totalEps = anime?.episodes ?? 0;
  const title = anime?.title.english || anime?.title.romaji || "";

  // Once title is known, auto-activate GOGO with derived slug (or user-saved slug)
  useEffect(() => {
    if (!title || !animeId) return;
    const saved = localStorage.getItem(`na_gogo_${animeId}`) ?? "";
    const derived = deriveGogoSlug(title);
    // If saved slug matches what the OLD algorithm would have produced
    // (special chars → space → hyphen), replace it with the corrected derivation.
    const oldDerived = title
      .toLowerCase().replace(/[^a-z0-9\s]/g, " ").trim()
      .replace(/\s+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
    const slug = !saved || saved === oldDerived ? derived : saved;
    setGogoSlug(slug);
    setGogoSlugInput(slug);
    localStorage.setItem(`na_gogo_${animeId}`, slug);
  }, [title, animeId]); // eslint-disable-line react-hooks/exhaustive-deps

  // When GOGO server is selected, fetch the CDN player iframe URL from the gogoanimes.cv page
  // so we can embed only the CDN player (with our control bridge) instead of the full site.
  useEffect(() => {
    if (server !== "GOGO" || !gogoSlug) { setCdnUrl(null); setCdnLoading(false); return; }
    setCdnUrl(null);
    setCdnLoading(true);
    let cancelled = false;
    fetch(`/api/gogo/cdn-url?slug=${encodeURIComponent(gogoSlug)}&ep=${currentEp}`)
      .then((r) => r.json())
      .then((data: { cdnUrl?: string }) => { if (!cancelled && data.cdnUrl) setCdnUrl(data.cdnUrl); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setCdnLoading(false); });
    return () => { cancelled = true; };
  }, [server, gogoSlug, currentEp]);

  // Listen for video state updates from the proxied CDN player via postMessage bridge
  useEffect(() => {
    const handler = (evt: MessageEvent) => {
      if (evt.data?.type !== "na_video_state") return;
      setVideoState({
        paused: evt.data.paused ?? true,
        time: evt.data.time ?? 0,
        duration: evt.data.duration ?? 0,
        buffered: evt.data.buffered ?? 0,
      });
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, []);

  // Send a command to the CDN player iframe via postMessage
  const sendCmd = (cmd: Record<string, unknown>) => {
    iframeRef.current?.contentWindow?.postMessage(cmd, "*");
  };
  const togglePlay = () => sendCmd({ na_cmd: "toggle" });
  const skip10Back = () => sendCmd({ na_cmd: "skip", delta: -10 });
  const skip10Fwd = () => sendCmd({ na_cmd: "skip", delta: 10 });
  const seekTo = (time: number) => sendCmd({ na_cmd: "seek", time });

  const native = anime?.title.native ?? "";
  const cover = anime?.coverImage.extraLarge || anime?.coverImage.large || "";
  const banner = anime?.bannerImage || cover;
  const studio = anime?.studios?.nodes[0]?.name ?? "";
  const status = STATUS_MAP[anime?.status ?? ""] ?? anime?.status ?? "";

  const streamEps = anime?.streamingEpisodes ?? [];

  const jikanMap = new Map<number, JikanEpisode>();
  for (const ep of jikanEps) jikanMap.set(ep.mal_id, ep);

  // Cap to aired episodes only: for airing shows use nextAiringEpisode.episode-1, for finished use totalEps
  const airedCount = anime?.nextAiringEpisode
    ? anime.nextAiringEpisode.episode - 1
    : totalEps > 0
    ? totalEps
    : jikanEps.filter((e) => e.aired && new Date(e.aired) <= new Date()).length || currentEp;
  const epCount = Math.max(airedCount, currentEp);
  const episodeNumbers = Array.from({ length: epCount }, (_, i) => i + 1);

  const filteredEps = episodeNumbers.filter((n) => {
    if (!epSearch.trim()) return true;
    const q = epSearch.trim().toLowerCase();
    const jep = jikanMap.get(n);
    const titleMatch = (jep?.title ?? "").toLowerCase().includes(q)
      || (jep?.title_romanji ?? "").toLowerCase().includes(q);
    return String(n).includes(q) || titleMatch;
  });

  const getEpThumb = (n: number) => {
    const s = streamEps[n - 1];
    return s?.thumbnail || cover;
  };

  const getEpTitle = (n: number): string => {
    const jep = jikanMap.get(n);
    if (jep?.title) return jep.title;
    if (jep?.title_romanji) return jep.title_romanji;
    const s = streamEps[n - 1];
    if (s?.title && s.title !== `Episode ${n}`) return s.title;
    return `Episode ${n}`;
  };

  const getEpAired = (n: number): string | null => {
    const jep = jikanMap.get(n);
    if (!jep?.aired) return null;
    try {
      return new Date(jep.aired).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
    } catch { return null; }
  };

  const getEpScore = (n: number): number | null => jikanMap.get(n)?.score ?? null;
  const isEpFiller = (n: number): boolean => jikanMap.get(n)?.filler ?? false;
  const isEpRecap = (n: number): boolean => jikanMap.get(n)?.recap ?? false;

  const relatedAnime: RelationNode[] = (anime?.relations?.edges ?? [])
    .map((e) => ({ ...e.node, relationType: e.relationType }))
    .filter((n) => n.id !== animeId)
    .slice(0, 8);

  const startDateStr = anime?.startDate?.year
    ? [anime.startDate.year, anime.startDate.month, anime.startDate.day]
        .filter(Boolean).join(".")
    : null;

  const sortedComments = [...comments].sort((a, b) => {
    if (commentSort === "Best") return b.likes - a.likes;
    if (commentSort === "Oldest") return a.ts - b.ts;
    return b.ts - a.ts;
  });

  const submitComment = () => {
    if (!commentText.trim()) return;
    const author = commentAuthor.trim() || "Anonymous";
    localStorage.setItem("na_username", author);
    setCommentAuthor(author);
    saveComments([
      ...comments,
      { id: crypto.randomUUID(), author, text: commentText.trim(), ts: Date.now(), likes: 0 },
    ]);
    setCommentText("");
  };

  const likeComment = (id: string) => {
    saveComments(comments.map((c) => c.id === id ? { ...c, likes: c.likes + 1 } : c));
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#0d0d0d] flex items-center justify-center">
        <div className="w-8 h-8 border border-white/20 border-t-white rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0d0d0d] text-white">
      {/* Top breadcrumb */}
      <div className="flex items-center gap-2 px-4 py-2.5 border-b border-white/5 text-[11px] font-mono uppercase tracking-widest text-white/30">
        <Link href="/">
          <span className="hover:text-white transition-colors cursor-pointer">Home</span>
        </Link>
        <span>/</span>
        <Link href={`/anime/al/${animeId}`}>
          <span className="hover:text-white transition-colors cursor-pointer truncate max-w-[200px] inline-block align-bottom">{title}</span>
        </Link>
        <span>/</span>
        <span className="text-white/60">Episode {currentEp}</span>
      </div>

      {/* 3-column main layout */}
      <div className="flex flex-col xl:flex-row gap-0">

        {/* ── LEFT: Anime info panel ── */}
        <div className="hidden xl:flex flex-col w-56 shrink-0 border-r border-white/5 p-4 gap-4">
          <Link href={`/anime/al/${animeId}`}>
            <img
              src={cover}
              alt={title}
              className="w-full aspect-[3/4] object-cover hover:opacity-80 transition-opacity cursor-pointer"
            />
          </Link>
          <div>
            <h2 className="text-sm font-semibold text-white leading-snug line-clamp-2">{title}</h2>
            {native && <p className="text-[10px] text-white/30 mt-0.5 line-clamp-1">{native}</p>}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {totalEps > 0 && (
              <span className="text-[9px] font-mono border border-white/15 px-2 py-0.5 text-white/50 uppercase tracking-widest">
                {totalEps} EPS
              </span>
            )}
            {anime?.averageScore && (
              <span className="text-[9px] font-mono border border-white/15 px-2 py-0.5 text-white/50 uppercase tracking-widest">
                ★ {(anime.averageScore / 10).toFixed(1)}
              </span>
            )}
            {status && (
              <span className={`text-[9px] font-mono px-2 py-0.5 uppercase tracking-widest border ${
                status === "RELEASING" ? "border-green-500/40 text-green-400" : "border-white/15 text-white/50"
              }`}>
                {status}
              </span>
            )}
          </div>
          {(startDateStr || anime?.countryOfOrigin) && (
            <div className="text-[10px] text-white/30 space-y-1 font-mono">
              {startDateStr && <div><span className="text-white/20">Start:</span> {startDateStr}</div>}
              {anime?.countryOfOrigin && <div><span className="text-white/20">Country:</span> {anime.countryOfOrigin}</div>}
              {studio && <div><span className="text-white/20">Studio:</span> {studio}</div>}
            </div>
          )}
        </div>

        {/* ── CENTER: Player + controls ── */}
        <div className="flex-1 min-w-0 flex flex-col">
          {/* Player */}
          <div className="w-full aspect-video bg-black relative overflow-hidden">
            {anime ? (
              <>
                <iframe
                  ref={iframeRef}
                  key={`${animeId}-${anime.idMal ?? "al"}-${currentEp}-${lang}-${server}-${autoRetry}-${server === "CUSTOM" ? customUrl : ""}-${server === "GOGO" ? (cdnLoading ? "loading" : (cdnUrl ?? "fallback")) : ""}`}
                  src={(() => {
                    if (server === "CUSTOM") return customUrl ? `/api/proxy?url=${encodeURIComponent(customUrl)}` : "about:blank";
                    if (server === "GOGO") {
                      if (!gogoSlug) return "about:blank";
                      // While fetching CDN URL, show blank so the overlay stays up
                      if (cdnLoading) return "about:blank";
                      // CDN URL resolved — embed CDN player directly (with our control bridge injected)
                      if (cdnUrl) return `/api/proxy?url=${encodeURIComponent(cdnUrl)}&hideChrome=1`;
                      // Extraction failed — fall back to full gogoanimes.cv page
                      const gogoUrl = `https://gogoanimes.cv/${gogoSlug}-episode-${currentEp}/`;
                      return `/api/proxy?url=${encodeURIComponent(gogoUrl)}`;
                    }
                    const malId = anime.idMal ?? null;
                    const dub = lang === "DUB";
                    const idx = server === "HD-3" ? 2 : server === "HD-2" ? 1 : autoRetry;
                    // Use MAL-ID URLs when available; fall back to AniList-ID URLs so shows
                    // without a MAL link still play instead of showing a black screen.
                    let rawSrc: string;
                    if (idx === 0) {
                      rawSrc = malId
                        ? `https://vidsrc.to/embed/anime/mal/${malId}?e=${currentEp}${dub ? "&type=dub" : ""}`
                        : `https://vidsrc.xyz/embed/anime/anilist/${animeId}/${currentEp}${dub ? "?type=dub" : ""}`;
                    } else if (idx === 1) {
                      rawSrc = malId
                        ? `https://vidsrc.xyz/embed/anime/mal/${malId}/${currentEp}${dub ? "?type=dub" : ""}`
                        : `https://vidsrc.xyz/embed/anime/anilist/${animeId}/${currentEp}${dub ? "?type=dub" : ""}`;
                    } else {
                      rawSrc = malId
                        ? `https://vidsrc.icu/embed/anime/${malId}/${currentEp}`
                        : `https://vidsrc.icu/embed/anime/anilist/${animeId}/${currentEp}`;
                    }
                    return `/api/proxy?url=${encodeURIComponent(rawSrc)}`;
                  })()}
                  className="w-full h-full"
                  style={{ opacity: iframeLoaded ? 1 : 0, transition: "opacity 0.5s ease" }}
                  allowFullScreen
                  allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
                  sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-presentation"
                  referrerPolicy="no-referrer"
                  title={`${title} Episode ${currentEp}`}
                  onLoad={() => {
                    // Ignore about:blank that loads while GOGO fetches the CDN URL
                    if (server === "GOGO" && cdnLoading) return;
                    // 200 ms grace period — lets proxy_error postMessage fire first
                    setTimeout(() => {
                      if (!proxyErrRef.current) {
                        setIframeLoaded(true);
                        // Ask the CDN player for initial state so our controls reflect reality
                        if (server === "GOGO") {
                          setTimeout(() => sendCmd({ na_cmd: "query" }), 600);
                        }
                      }
                    }, 200);
                  }}
                />
                {(!iframeLoaded || allServersFailed) && (
                  <div
                    className="absolute inset-0 z-10 flex flex-col items-center justify-center"
                    style={{ background: "rgba(0,0,0,0.92)" }}
                  >
                    {banner && (
                      <img
                        src={banner}
                        alt=""
                        className="absolute inset-0 w-full h-full object-cover opacity-10 scale-110 blur-sm"
                      />
                    )}
                    <div className="relative z-10 flex flex-col items-center gap-4">
                      {allServersFailed ? (
                        <>
                          <div className="text-center space-y-2">
                            <p className="text-white/70 text-sm font-semibold tracking-wide">HD servers unavailable</p>
                            <p className="text-white/30 text-[11px] font-mono uppercase tracking-widest">
                              Episode not yet indexed on vidsrc
                            </p>
                          </div>
                          <button
                            onClick={() => activateGogo()}
                            className="mt-1 flex items-center gap-2 text-[12px] font-mono font-bold px-6 py-3 border border-orange-400 text-orange-400 hover:bg-orange-400 hover:text-black transition-all uppercase tracking-widest"
                          >
                            <Play className="w-3.5 h-3.5 fill-current" />
                            Stream via GogoAnimeS
                          </button>
                          <p className="text-[9px] font-mono text-white/20 max-w-[260px] text-center">
                            Slug: <span className="text-white/40">{deriveGogoSlug(title)}</span>
                            {" · "}edit below if wrong
                          </p>
                          <button
                            onClick={() => { setServer("CUSTOM"); setAllServersFailed(false); }}
                            className="text-[10px] font-mono px-4 py-1.5 border border-white/15 text-white/30 hover:border-white/40 hover:text-white/60 transition-colors uppercase tracking-widest"
                          >
                            Or paste URL directly
                          </button>
                        </>
                      ) : (
                        <>
                          <div className="relative w-14 h-14">
                            <div className="absolute inset-0 rounded-full border-2 border-white/10" />
                            <div className="absolute inset-0 rounded-full border-2 border-t-white border-r-transparent border-b-transparent border-l-transparent animate-spin" />
                            <div className="absolute inset-2 rounded-full border border-white/20 border-t-white/60 animate-spin" style={{ animationDuration: "0.6s", animationDirection: "reverse" }} />
                          </div>
                          <div className="text-center">
                            <p className="text-white text-sm font-semibold tracking-wide">
                              {server === "GOGO" && cdnLoading
                                ? "Fetching stream link…"
                                : server === "GOGO"
                                ? (cdnUrl ? "Loading stream…" : "Connecting to GogoAnimeS…")
                                : server === "HD-1" && autoRetry > 0
                                ? `Trying server ${autoRetry + 1} of ${totalHd}…`
                                : "Loading, please wait…"}
                            </p>
                            <p className="text-white/30 text-[11px] font-mono mt-1 uppercase tracking-widest">
                              Episode {currentEp} · {lang}
                              {server === "GOGO" && gogoSlug && ` · ${gogoSlug.toUpperCase()}`}
                              {server === "HD-1" && ` · ${HD_SERVERS[autoRetry]}`}
                            </p>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center gap-3 bg-zinc-950">
                <img src={banner} alt={title} className="absolute inset-0 w-full h-full object-cover opacity-20" />
                <div className="relative z-10 text-center">
                  <div className="w-8 h-8 border border-white/20 border-t-white rounded-full animate-spin mx-auto mb-3" />
                  <p className="text-white/40 text-xs font-mono">Loading stream...</p>
                </div>
              </div>
            )}
          </div>

          {/* Warning banner */}
          <div className="flex items-center gap-2 px-4 py-2 bg-white/[0.03] border-b border-white/5 text-[10px] text-white/30">
            <MessageSquare className="w-3 h-3 shrink-0" />
            If the episode is not working, please try a different server below.
          </div>

          {/* Seek bar — shown when GOGO has bridged video state */}
          {server === "GOGO" && videoState.duration > 0 && (
            <div
              className="relative h-1 bg-white/10 cursor-pointer group"
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                seekTo(((e.clientX - rect.left) / rect.width) * videoState.duration);
              }}
            >
              {/* Buffered */}
              <div
                className="absolute inset-y-0 left-0 bg-white/20"
                style={{ width: `${Math.min(100, (videoState.buffered / videoState.duration) * 100)}%` }}
              />
              {/* Played */}
              <div
                className="absolute inset-y-0 left-0 bg-orange-500"
                style={{ width: `${Math.min(100, (videoState.time / videoState.duration) * 100)}%` }}
              />
              {/* Scrub thumb */}
              <div
                className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3 h-3 rounded-full bg-orange-500 opacity-0 group-hover:opacity-100 transition-opacity shadow-lg"
                style={{ left: `${Math.min(100, (videoState.time / videoState.duration) * 100)}%` }}
              />
            </div>
          )}

          {/* Player control bar */}
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/5">
            <div className="flex items-center gap-1.5">
              {/* Prev episode */}
              {currentEp > 1 && (
                <Link href={`/watch/al/${animeId}/${currentEp - 1}`}>
                  <button className="p-1.5 hover:bg-white/10 rounded transition-colors" title="Previous episode">
                    <SkipBack className="w-4 h-4 text-white/50 hover:text-white" />
                  </button>
                </Link>
              )}

              {/* Rewind 10 s — only when our bridge is active */}
              {server === "GOGO" && cdnUrl && (
                <button
                  onClick={skip10Back}
                  className="p-1.5 hover:bg-white/10 rounded transition-colors flex items-center gap-0.5"
                  title="-10 seconds"
                >
                  <RotateCcw className="w-3.5 h-3.5 text-white/50 hover:text-white" />
                  <span className="text-[8px] font-mono text-white/30">10</span>
                </button>
              )}

              {/* Play / Pause */}
              {server === "GOGO" && cdnUrl ? (
                <button
                  onClick={togglePlay}
                  className="p-1.5 hover:bg-white/10 rounded transition-colors"
                  title={videoState.paused ? "Play" : "Pause"}
                >
                  {videoState.paused
                    ? <Play className="w-4 h-4 text-white fill-current" />
                    : <Pause className="w-4 h-4 text-white" />}
                </button>
              ) : (
                <Link href={`/watch/al/${animeId}/${currentEp}`}>
                  <button className="p-1.5 hover:bg-white/10 rounded transition-colors">
                    <Play className="w-4 h-4 text-white/50 hover:text-white fill-current" />
                  </button>
                </Link>
              )}

              {/* Forward 10 s — only when our bridge is active */}
              {server === "GOGO" && cdnUrl && (
                <button
                  onClick={skip10Fwd}
                  className="p-1.5 hover:bg-white/10 rounded transition-colors flex items-center gap-0.5"
                  title="+10 seconds"
                >
                  <RotateCw className="w-3.5 h-3.5 text-white/50 hover:text-white" />
                  <span className="text-[8px] font-mono text-white/30">10</span>
                </button>
              )}

              {/* Next episode */}
              {(totalEps === 0 || currentEp < totalEps) && (
                <Link href={`/watch/al/${animeId}/${currentEp + 1}`}>
                  <button className="p-1.5 hover:bg-white/10 rounded transition-colors" title="Next episode">
                    <SkipForward className="w-4 h-4 text-white/50 hover:text-white" />
                  </button>
                </Link>
              )}

              {/* Time display */}
              {server === "GOGO" && videoState.duration > 0 && (
                <span className="ml-1 text-[10px] font-mono text-white/30 tabular-nums">
                  {(() => {
                    const fmt = (s: number) => {
                      const m = Math.floor(s / 60);
                      const sec = Math.floor(s % 60);
                      return `${m}:${sec.toString().padStart(2, "0")}`;
                    };
                    return `${fmt(videoState.time)} / ${fmt(videoState.duration)}`;
                  })()}
                </span>
              )}

              <button className="p-1.5 hover:bg-white/10 rounded transition-colors ml-1">
                <Scissors className="w-4 h-4 text-white/30" />
              </button>
            </div>
            <button
              onClick={() => toggle({ id: animeId, title, coverImage: cover })}
              className="p-1.5 hover:bg-white/10 rounded transition-colors"
              title={saved ? "Remove from watchlist" : "Add to watchlist"}
            >
              {saved
                ? <BookmarkCheck className="w-4 h-4 text-white" />
                : <Bookmark className="w-4 h-4 text-white/40 hover:text-white" />}
            </button>
          </div>

          {/* "You are watching" + SUB/DUB + Quality */}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3 border-b border-white/5">
            <div>
              <p className="text-[10px] text-white/30 font-mono uppercase tracking-widest mb-0.5">You are watching</p>
              <p className="text-sm font-semibold text-white">
                Episode {currentEp}
                {epCount > 0 && <span className="text-white/30 font-normal"> / {epCount}</span>}
              </p>
              <p className="text-[10px] text-white/25 mt-0.5">
                If the current server doesn't work, try another server below.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 ml-auto">
              {/* Language */}
              <div className="flex items-center gap-1">
                <span className="text-[9px] font-mono text-white/30 uppercase tracking-widest mr-1 flex items-center gap-1">
                  <span className="text-[8px] border border-white/20 px-1 py-0.5">SUB</span>
                </span>
                {(["HD-1", "HD-2", "HD-3"] as const).map((q) => (
                  <button
                    key={q}
                    onClick={() => { setServer(q); setLang("SUB"); }}
                    className={`text-[10px] font-mono px-2.5 py-1 border transition-colors ${
                      lang === "SUB" && server === q
                        ? "border-white bg-white text-black"
                        : "border-white/20 text-white/40 hover:border-white/50 hover:text-white"
                    }`}
                  >
                    {q}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1">
                <span className="text-[9px] font-mono text-white/30 uppercase tracking-widest mr-1 flex items-center gap-1">
                  <span className="text-[8px] border border-white/20 px-1 py-0.5">DUB</span>
                </span>
                {(["HD-1", "HD-2", "HD-3"] as const).map((q) => (
                  <button
                    key={q}
                    onClick={() => { setServer(q); setLang("DUB"); }}
                    className={`text-[10px] font-mono px-2.5 py-1 border transition-colors ${
                      lang === "DUB" && server === q
                        ? "border-white bg-white text-black"
                        : "border-white/20 text-white/40 hover:border-white/50 hover:text-white"
                    }`}
                  >
                    {q}
                  </button>
                ))}
              </div>
              {/* GogoAnimes server */}
              <button
                onClick={() => setServer("GOGO")}
                className={`text-[10px] font-mono px-2.5 py-1 border transition-colors ${
                  server === "GOGO"
                    ? "border-orange-400 bg-orange-400 text-black"
                    : "border-orange-400/30 text-orange-400/60 hover:border-orange-400/70 hover:text-orange-400"
                }`}
              >
                GOGO
              </button>
              {/* Custom URL server */}
              <button
                onClick={() => setServer("CUSTOM")}
                className={`text-[10px] font-mono px-2.5 py-1 border transition-colors ${
                  server === "CUSTOM"
                    ? "border-white bg-white text-black"
                    : "border-white/20 text-white/40 hover:border-white/50 hover:text-white"
                }`}
              >
                DIRECT
              </button>
            </div>
          </div>

          {/* GOGO panel */}
          {server === "GOGO" && (
            <div className="border-b border-white/5 bg-orange-400/[0.03] px-4 py-3 space-y-2">
              <div className="flex items-center gap-2">
                <span className="text-[9px] font-mono text-orange-400/60 uppercase tracking-widest shrink-0 w-16">Slug</span>
                <input
                  value={gogoSlugInput}
                  onChange={(e) => setGogoSlugInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      const s = gogoSlugInput.trim();
                      setGogoSlug(s);
                      localStorage.setItem(`na_gogo_${animeId}`, s);
                      setIframeLoaded(false);
                    }
                  }}
                  placeholder="e.g. rezero-starting-life-in-another-world-season-4"
                  className="flex-1 bg-white/5 border border-orange-400/20 px-3 py-1.5 text-xs text-white placeholder-white/15 focus:outline-none focus:border-orange-400/50 font-mono"
                />
                <button
                  onClick={() => {
                    const s = gogoSlugInput.trim();
                    setGogoSlug(s);
                    localStorage.setItem(`na_gogo_${animeId}`, s);
                    setIframeLoaded(false);
                  }}
                  className="text-[10px] font-mono px-2.5 py-1.5 border border-orange-400/30 text-orange-400/60 hover:border-orange-400 hover:text-orange-400 transition-colors shrink-0"
                >
                  Load
                </button>
              </div>
              {gogoSlug ? (
                <p className="text-[10px] font-mono text-orange-400/40 pl-[72px]">
                  → gogoanimes.cv/{gogoSlug}-episode-{currentEp}/
                </p>
              ) : (
                <p className="text-[10px] font-mono text-white/20 pl-[72px]">
                  Enter the show slug from the gogoanimes.cv URL and press Load.
                </p>
              )}
            </div>
          )}

          {/* DIRECT panel */}
          {server === "CUSTOM" && (
            <div className="border-b border-white/5 bg-white/[0.02] px-4 py-3 space-y-2.5">
              {/* URL Template row */}
              <div className="flex items-center gap-2">
                <span className="text-[9px] font-mono text-white/30 uppercase tracking-widest shrink-0 w-16">Template</span>
                <input
                  value={templateInput}
                  onChange={(e) => setTemplateInput(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && saveTemplate()}
                  placeholder="https://site.com/anime/episode-{ep}  (use {ep} for episode number)"
                  className="flex-1 bg-white/5 border border-white/10 px-3 py-1.5 text-xs text-white placeholder-white/15 focus:outline-none focus:border-white/30 font-mono"
                />
                <button
                  onClick={saveTemplate}
                  className="text-[10px] font-mono px-2.5 py-1.5 border border-white/20 text-white/50 hover:border-white hover:text-white transition-colors shrink-0"
                >
                  Save
                </button>
                {urlTemplate && (
                  <button
                    onClick={clearTemplate}
                    className="text-[10px] font-mono px-2.5 py-1.5 border border-white/10 text-white/30 hover:border-red-500/50 hover:text-red-400 transition-colors shrink-0"
                  >
                    Clear
                  </button>
                )}
              </div>
              {/* Direct URL row */}
              <div className="flex items-center gap-2">
                <span className="text-[9px] font-mono text-white/30 uppercase tracking-widest shrink-0 w-16">
                  {urlTemplate ? `EP ${currentEp}` : "URL"}
                </span>
                <input
                  value={customUrl}
                  onChange={(e) => setCustomUrl(e.target.value)}
                  placeholder="Or paste a one-time URL directly..."
                  className="flex-1 bg-white/5 border border-white/10 px-3 py-1.5 text-xs text-white placeholder-white/15 focus:outline-none focus:border-white/30 font-mono"
                />
                <button
                  onClick={() => setIframeLoaded(false)}
                  className="text-[10px] font-mono px-2.5 py-1.5 border border-white/20 text-white/50 hover:border-white hover:text-white transition-colors shrink-0"
                >
                  Load
                </button>
              </div>
              {urlTemplate && (
                <p className="text-[10px] font-mono text-white/25 pl-[72px]">
                  Template active — episodes auto-fill as you navigate.
                </p>
              )}
            </div>
          )}

          {/* ── BELOW PLAYER: Comments + Related ── */}
          <div className="flex flex-col lg:flex-row gap-0">
            {/* Comments */}
            <div className="flex-1 min-w-0 px-4 sm:px-6 py-6 border-r border-white/5">
              <div className="flex items-center gap-2 mb-5">
                <h3 className="text-base font-semibold text-white uppercase tracking-wide">Comments</h3>
                <span className="text-[10px] font-mono bg-white/10 text-white/60 px-2 py-0.5">{comments.length}</span>
                <div className="ml-auto flex gap-1">
                  {(["Best", "Newest", "Oldest"] as const).map((s) => (
                    <button
                      key={s}
                      onClick={() => setCommentSort(s)}
                      className={`text-[10px] font-mono px-3 py-1 border transition-colors ${
                        commentSort === s
                          ? "border-white bg-white text-black"
                          : "border-white/10 text-white/40 hover:text-white hover:border-white/30"
                      }`}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>

              {/* Write comment */}
              <div className="mb-6 space-y-2">
                <input
                  value={commentAuthor}
                  onChange={(e) => setCommentAuthor(e.target.value)}
                  placeholder="Your name (optional)"
                  className="w-full bg-white/5 border border-white/10 px-3 py-2 text-xs text-white placeholder-white/20 focus:outline-none focus:border-white/30"
                />
                <textarea
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  onKeyDown={(e) => { if (e.ctrlKey && e.key === "Enter") submitComment(); }}
                  placeholder="Write your comment..."
                  rows={3}
                  className="w-full bg-white/5 border border-white/10 px-3 py-2 text-xs text-white placeholder-white/20 focus:outline-none focus:border-white/30 resize-none"
                />
                <button
                  onClick={submitComment}
                  className="px-5 py-2 bg-white text-black text-xs font-mono uppercase tracking-widest hover:bg-white/90 transition-colors"
                >
                  Post
                </button>
              </div>

              {/* Comment list */}
              <div className="space-y-5">
                {sortedComments.length === 0 && (
                  <p className="text-white/20 text-xs font-mono">No comments yet. Be the first!</p>
                )}
                {sortedComments.map((c) => (
                  <div key={c.id} className="flex gap-3">
                    <div className="w-7 h-7 rounded-full bg-white/10 flex items-center justify-center shrink-0 text-[10px] font-mono text-white/50 uppercase">
                      {c.author[0]}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-xs font-semibold text-white">{c.author}</span>
                        <span className="text-[9px] font-mono text-white/25">
                          {new Date(c.ts).toLocaleDateString()}
                        </span>
                      </div>
                      <p className="text-xs text-white/70 leading-relaxed">{c.text}</p>
                      <div className="flex items-center gap-3 mt-2">
                        <button
                          onClick={() => likeComment(c.id)}
                          className="flex items-center gap-1 text-[10px] text-white/30 hover:text-white transition-colors"
                        >
                          <ThumbsUp className="w-3 h-3" />
                          {c.likes > 0 && <span>{c.likes}</span>}
                        </button>
                        <button className="flex items-center gap-1 text-[10px] text-white/30 hover:text-white transition-colors">
                          <CornerDownRight className="w-3 h-3" />
                          Reply
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Related anime */}
            {relatedAnime.length > 0 && (
              <div className="lg:w-72 xl:w-80 px-4 py-6 shrink-0">
                <h3 className="text-sm font-semibold text-white uppercase tracking-widest mb-4 flex items-center gap-2">
                  <span className="w-1 h-4 bg-white inline-block" />
                  Related Anime
                </h3>
                <div className="space-y-3">
                  {relatedAnime.map((r) => (
                    <Link key={r.id} href={`/anime/al/${r.id}`}>
                      <div className="flex items-center gap-3 cursor-pointer group hover:bg-white/5 -mx-2 px-2 py-1.5 transition-colors">
                        <img
                          src={r.coverImage?.large || ""}
                          alt={r.title.english || r.title.romaji}
                          className="w-12 h-16 object-cover shrink-0"
                        />
                        <div className="flex-1 min-w-0">
                          <p className="text-xs text-white group-hover:text-white/80 transition-colors line-clamp-2 font-medium">
                            {r.title.english || r.title.romaji}
                          </p>
                          <p className="text-[10px] text-white/30 font-mono mt-0.5 uppercase">
                            {r.relationType.replace(/_/g, " ")}
                            {r.format ? ` · ${r.format}` : ""}
                            {r.seasonYear ? ` · ${r.seasonYear}` : ""}
                          </p>
                        </div>
                      </div>
                    </Link>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* ── RIGHT: Episode list ── */}
        <div className="xl:w-80 shrink-0 border-l border-white/5 flex flex-col">
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-white/5">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-white">Episodes</h3>
              <span className="text-[10px] font-mono text-white/30">{epCount > 0 ? epCount : "?"}</span>
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setEpGridView(false)}
                className={`p-1.5 rounded transition-colors ${!epGridView ? "text-white" : "text-white/30 hover:text-white"}`}
              >
                <List className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setEpGridView(true)}
                className={`p-1.5 rounded transition-colors ${epGridView ? "text-white" : "text-white/30 hover:text-white"}`}
              >
                <Grid3X3 className="w-3.5 h-3.5" />
              </button>
              <button className="p-1.5 rounded text-white/30 hover:text-white transition-colors ml-1">
                <Eye className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Search episodes */}
          <div className="px-3 py-2.5 border-b border-white/5">
            <div className="flex items-center gap-2 bg-white/5 border border-white/10 px-3 py-1.5">
              <Search className="w-3 h-3 text-white/25 shrink-0" />
              <input
                value={epSearch}
                onChange={(e) => setEpSearch(e.target.value)}
                placeholder="Search episodes..."
                className="flex-1 bg-transparent text-xs text-white placeholder-white/25 focus:outline-none"
              />
            </div>
          </div>

          {/* Episodes scroll */}
          <div ref={epListRef} className="overflow-y-auto flex-1 max-h-[600px] xl:max-h-[calc(100vh-200px)]">
            {/* Jikan loading indicator */}
            {jikanLoading && (
              <div className="flex items-center gap-2 px-4 py-2 text-[10px] font-mono text-white/25 border-b border-white/5">
                <div className="w-2.5 h-2.5 border border-white/20 border-t-white/60 rounded-full animate-spin" />
                Loading episode data...
              </div>
            )}
            {epGridView ? (
              <div className="grid grid-cols-4 gap-1 p-2">
                {filteredEps.map((ep) => {
                  const active = ep === currentEp;
                  const watched = isWatched(ep);
                  const filler = isEpFiller(ep);
                  return (
                    <Link key={ep} href={`/watch/al/${animeId}/${ep}`}>
                      <div
                        data-active={active}
                        title={getEpTitle(ep)}
                        className={`aspect-square flex items-center justify-center text-xs font-mono cursor-pointer transition-colors border relative ${
                          active
                            ? "bg-white text-black border-white font-bold"
                            : filler
                            ? "border-white/10 text-white/25 bg-white/[0.03] italic"
                            : watched
                            ? "border-white/10 text-white/30 bg-white/5"
                            : "border-white/10 text-white/50 hover:bg-white/10 hover:text-white"
                        }`}
                      >
                        {ep}
                        {filler && !active && (
                          <span className="absolute top-0.5 right-0.5 text-[6px] text-yellow-500/60">F</span>
                        )}
                      </div>
                    </Link>
                  );
                })}
              </div>
            ) : (
              <div className="divide-y divide-white/[0.04]">
                {filteredEps.map((ep) => {
                  const active = ep === currentEp;
                  const watched = isWatched(ep);
                  const thumb = getEpThumb(ep);
                  const epTitle = getEpTitle(ep);
                  const aired = getEpAired(ep);
                  const score = getEpScore(ep);
                  const filler = isEpFiller(ep);
                  const recap = isEpRecap(ep);
                  return (
                    <Link key={ep} href={`/watch/al/${animeId}/${ep}`}>
                      <div
                        data-active={active}
                        className={`flex items-start gap-2.5 px-3 py-2 cursor-pointer transition-colors ${
                          active ? "bg-white/10" : "hover:bg-white/5"
                        }`}
                      >
                        {/* Thumbnail */}
                        <div className="relative w-24 h-14 shrink-0 overflow-hidden bg-zinc-900">
                          <img
                            src={thumb}
                            alt={`EP ${ep}`}
                            className="w-full h-full object-cover"
                          />
                          {active && (
                            <div className="absolute inset-0 flex items-center justify-center bg-black/50">
                              <Play className="w-5 h-5 text-white fill-white" />
                            </div>
                          )}
                          {watched && !active && (
                            <div className="absolute bottom-0.5 right-0.5">
                              <span className="text-[8px] font-mono bg-black/70 text-white/60 px-1">✓</span>
                            </div>
                          )}
                          <div className="absolute bottom-0 left-0 right-0 bg-black/50 px-1 py-0.5 flex items-center justify-between">
                            <span className="text-[8px] font-mono text-white/60">{ep}</span>
                            {score && (
                              <span className="text-[8px] font-mono text-white/50">★{score.toFixed(1)}</span>
                            )}
                          </div>
                        </div>
                        {/* Info */}
                        <div className="flex-1 min-w-0 pt-0.5">
                          <div className="flex items-start gap-1.5 flex-wrap mb-0.5">
                            {filler && (
                              <span className="text-[8px] font-mono bg-yellow-500/20 text-yellow-400/80 px-1 py-0.5 shrink-0">FILLER</span>
                            )}
                            {recap && (
                              <span className="text-[8px] font-mono bg-white/10 text-white/40 px-1 py-0.5 shrink-0">RECAP</span>
                            )}
                          </div>
                          <p className={`text-[11px] font-medium line-clamp-2 leading-snug ${
                            active ? "text-white" : watched ? "text-white/40" : "text-white/80"
                          }`}>
                            {ep}. {epTitle}
                          </p>
                          {aired && (
                            <p className="text-[9px] font-mono text-white/25 mt-0.5">Aired: {aired}</p>
                          )}
                        </div>
                      </div>
                    </Link>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
