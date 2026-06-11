# Anime Canvas — Replit Setup & Clone Guide

Everything a new Replit workspace needs to run this project from a fresh clone.

---

## 1 — Prerequisites

| Tool | Version |
|------|---------|
| Node.js | 24 (set in `.replit` / Nix) |
| pnpm | 9+ |
| PostgreSQL | Any (Replit built-in DB is fine) |

---

## 2 — Clone the repo into a new Replit

1. Open [replit.com](https://replit.com) → **Create Repl** → **Import from GitHub**
2. Paste the repo URL and confirm.
3. Replit will detect the workspace and install tooling automatically.

---

## 3 — Environment secrets

Go to **Secrets** (🔒 padlock in the sidebar) and add:

| Secret key | What it holds |
|------------|--------------|
| `DATABASE_URL` | PostgreSQL connection string (Replit DB provides this automatically — copy from the **Database** tab) |
| `SESSION_SECRET` | Any long random string, e.g. `openssl rand -hex 32` |

> If you use Replit's built-in PostgreSQL, `DATABASE_URL` is already wired up — just copy it from the **Database** tab into Secrets.

---

## 4 — Install dependencies

Open the Shell and run:

```bash
pnpm install
```

---

## 5 — Push the database schema

```bash
pnpm --filter @workspace/db run push
```

This creates all tables (anime, episode, comment, community_post) via Drizzle ORM.

---

## 6 — (Optional) Regenerate API code

Only needed if you changed the OpenAPI spec (`lib/api-spec/openapi.yaml`):

```bash
pnpm --filter @workspace/api-spec run codegen
```

---

## 7 — Start the workflows

Replit starts workflows automatically. If they aren't running, open the **Workflows** panel and start:

| Workflow name | What it does |
|--------------|-------------|
| `artifacts/api-server: API Server` | Express 5 backend on port 8080, path `/api` |
| `artifacts/anime-site: web` | React + Vite frontend |

Both must be **Running** (green dot) before the preview works.

---

## 8 — Open the preview

Click the **Preview** tab. Select **Anime Canvas** from the artifact dropdown if it isn't already selected. The site opens at `/`.

---

## Architecture at a glance

```
artifacts/
  anime-site/      React + Vite frontend  (port assigned by Replit, path /)
  api-server/      Express 5 API          (port 8080, path /api)
lib/
  api-spec/        OpenAPI spec + Orval codegen → React Query hooks + Zod schemas
  db/              Drizzle ORM schema + migrations
```

### Key paths

| What | Where |
|------|-------|
| DB schema | `lib/db/src/schema/` |
| OpenAPI spec | `lib/api-spec/openapi.yaml` |
| API routes | `artifacts/api-server/src/routes/` |
| Frontend pages | `artifacts/anime-site/src/pages/` |
| Proxy (video embed) | `artifacts/api-server/src/routes/proxy.ts` |

---

## Common commands

```bash
# Full typecheck
pnpm run typecheck

# Build everything
pnpm run build

# Push DB schema changes (dev only)
pnpm --filter @workspace/db run push

# Regenerate API hooks from OpenAPI
pnpm --filter @workspace/api-spec run codegen
```

---

## GogoAnimeS integration note

When the HD vidsrc servers are unavailable for an episode the player shows a
**"Stream via GogoAnimeS"** button. The slug (e.g. `rezero-starting-life-in-another-world-season-4`)
is auto-derived from the anime title and stored in `localStorage`.
The proxy at `/api/proxy?url=<encoded-url>` fetches gogoanimes.cv, strips all
website chrome, and returns a video-only iframe — no ads, no navigation.

If the auto-derived slug is wrong, click the **GOGO** server button and edit the
slug in the input field that appears, then press **Load**.
