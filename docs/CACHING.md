# Caching

Rule: fresh by default. User data is never cached except the allow-list (saved templates, 20 min, invalidated on write).

| What | Where | TTL | Why |
|---|---|---|---|
| Pages and server-rendered data | every `(app)` route, dynamic per request (cookies) | none | Every change shows on the next navigation. |
| Browser Router Cache | `experimental.staleTimes` `{ dynamic: 0, static: 30 }` in `next.config.ts` | dynamic 0 s; static 30 s (Next's minimum: loading shells and `prefetch={true}` only) | Next's default keeps prefetched/static segments 5 min; that hid changes made in another tab. |
| Saved templates: page templates, table templates, saved components ("paragraphs": reusable blocks) | `src/server/template-cache.ts` (in-memory, per workspace, `src/lib/ttl-cache.ts`) | 20 min, dropped on every create / rename / edit / delete | Gallery list and template bodies are read often and change rarely. Built-in templates are code, not cached. |
| Page bodies, synced blocks, row templates, tables, comments | not cached | n/a | Live (Yjs collaboration) or cheap and per-person; never cache. |
| `/_next/static/*` | Next (content-hashed) | 1 year, immutable | Safe: the URL changes with the content. |
| Fonts | `next/font`, self-hosted under `/_next/static/media` | 1 year, immutable | Same. |
| Manifest, icon | `src/app/manifest.ts`, `icon.svg` | revalidate every request (Next default) | Tiny; changes show at once. |
| `GET /api/files/[id]` | route handler | `private, max-age=3600` | A file id is one upload and never changes (a replacement is a new id), so a changed file is a new URL. Private: per-person access. |
| `GET /s/[token]/f/[id]`, recordings audio | route handlers | `private, no-store` | Access can be revoked. |
| `GET /api/thumb` | route handler | `public, max-age=86400` (errors 300 s) | Third-party video posters only; no user data. |
| `GET /api/unfurl`, `/api/oembed` | route handlers | `private, max-age=3600` | Link previews; 1 h is fine. |
| `GET /api/version` | route handler | `no-store` | Open tabs poll it to spot a new build. |
| Reckon progress | `unstable_cache` in `src/server/reckon.ts`, key `reckon-project-v1` | 60 s | Read-only integration against another app's database; protects it from a query per render. |
| Static generation / ISR | none (`force-static`, `revalidate` unused) | n/a | Everything is per-person. |

## New builds

An open tab keeps the JavaScript it loaded. `BuildWatcher` (root layout) knows the build id the page loaded with (`src/server/build-id.ts`: `NEXT_DEPLOYMENT_ID` if set, else one id per server run). It asks `/api/version` when the tab regains focus; if the id differs, the next navigation is a full page load. A server action from an old build ("Failed to find Server Action") reloads the tab (at most once a minute). Logic: `src/lib/version-skew.ts`.
