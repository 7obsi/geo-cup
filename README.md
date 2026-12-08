# Geo Cup

Real-time tournament planner for GeoGuessr evenings. Players join from their phones by QR code or link with just a name. The admin picks a style, adjusts the settings, starts, and enters results. Every screen updates live.

Styles: **groups → knockout**, **single elimination**, **double elimination**, **round robin**, **round robin → knockout** and **Swiss**.

## How it works

```
Phone / laptop ──HTTPS + WebSocket──▶ Cloudflare Pages (static app + /api/* Pages Function)
                                              │ service binding "API"
                                              ▼
                                       Worker "geo-cup-api"
                                              │ one Durable Object per tournament code
                                              ▼
                                       TournamentDO (state + live sockets)
```

- **Durable Object per tournament.** It stores the tournament, its players and its results, applies changes one at a time, and pushes a full snapshot to every open socket after each change. It uses hibernatable WebSockets, so idle lobbies cost nothing. A tournament is deleted after 30 days without changes.
- **The plan is never stored.** It is derived from style, settings, seeds, results and coin flips by a pure engine (`src/shared/engine.ts`). The Worker uses the same code to validate results that the browser uses to draw the plan.
- **No accounts.**
  - The admin gets a private link (`/admin/CODE#key=…`). The key stays in the URL fragment, so it never reaches server logs, and the server keeps only its SHA-256 hash.
  - Each player's phone gets a device token, also stored hashed, so they can rename themselves and paste challenge links.

| Path | What |
| --- | --- |
| `src/shared/` | Engine, seeding, pairing, settings, validation and their unit tests |
| `src/worker/` | API Worker, Durable Object, request handling (`service.ts`, unit-tested with an in-memory store) |
| `src/client/` | React app: home, player phone view, admin lobby, plan page |
| `functions/api/[[path]].ts` | Pages Function that forwards `/api/*` to the Worker |
| `wrangler.toml` | Pages project config (service binding) |
| `worker/wrangler.jsonc` | Worker config (Durable Object binding and migration) |
| `public/_headers` | Security headers (CSP etc.) and asset caching for Pages |

## Develop

Requires Node 22.12 or newer (Wrangler's minimum).

```sh
npm install
npm run dev:api   # terminal 1: Worker + Durable Object on :8787 (wrangler dev)
npm run dev       # terminal 2: Vite on :5173, proxies /api (incl. WebSockets) to :8787
```

Open http://localhost:5173 and create a tournament. To join from a phone on the same Wi-Fi, run Vite with `--host` and open the LAN address. The QR code always points at the address the admin page was opened with.

```sh
npm test            # unit tests (Vitest)
npm run typecheck   # app + worker
npm run build       # production build into dist/
npm run preview:pages   # serve dist/ the way Pages does (needs `npm run dev:api` running)
```

## Deploy to Cloudflare Pages

The Worker must exist before the Pages project can bind to it, so it is deployed first.

```sh
npx wrangler login
npx wrangler pages project create geo-cup --production-branch main   # once
npm run deploy      # = deploy:api (Worker) then deploy:pages (build + upload)
```

The app is then live at `https://geo-cup.pages.dev`. To use your own domain, go to Cloudflare dashboard → Workers & Pages → geo-cup → Custom domains. The Worker has no public URL (`workers_dev: false`); it is only reachable through the Pages project.

- **Updates:** `npm run deploy:pages` for front-end changes, `npm run deploy:api` for Worker changes. Run `npm run deploy` when shared engine code changed, so both sides stay on the same rules.
- **Git integration instead of CLI uploads:** connect the repo in the Pages dashboard with build command `npm run build` and output directory `dist`. The `wrangler.toml` binding is picked up automatically. The Worker is still deployed with `npm run deploy:api`.
- **Free plan:** SQLite-backed Durable Objects, which this project uses, are available on the Workers Free plan. A tournament evening is far below the free limits.
- **Headers:** `public/_headers` sets a strict Content-Security-Policy. If you enable Cloudflare Web Analytics with automatic injection, allow `static.cloudflareinsights.com` in `script-src` and `cloudflareinsights.com` in `connect-src`.

## Rules and defaults

These open points from the spec were decided as follows:

- **Match settings:** map defaults to "World", 5 rounds, moving allowed. The admin can change them in the lobby. They are shown on every player's next-match card.
- **Results:** only the admin enters results. Players in a match can paste the GeoGuessr challenge link so their opponent gets it. The admin can also set it in the result dialog.
- **Editing after start:**
  - Until the first result, the admin can still add or remove players, change style or settings, reshuffle seeds, or reopen the lobby.
  - After that, a result can be changed or cleared until a later match that depends on it has been played.
- **Tiebreaks:** wins, then head-to-head (re-applied within the tied players), then total GeoGuessr points, then a coin flip the admin triggers on the plan page.
- **Swiss:** the number of rounds is `ceil(log2 n)` (2–9) unless set. Pairings avoid rematches when any rematch-free pairing exists. The bye counts as a win. The optional top cut adds a 4-player playoff.
- **Double elimination:** the grand-final reset is played only if the losers-bracket winner wins the first grand final.
- **Round robin → knockout:**
  - Everyone plays everyone (once or twice), then the top 2–16 of the table (default 4) play a single-elimination bracket. There's an optional third-place match.
  - The bracket is seeded by finishing position, so 1st and 2nd can only meet in the final. If the number of qualifiers isn't a power of two, the top places get byes.
  - A coin flip is only asked for when a tie decides who qualifies or how they are seeded.
- **Join link:** built from the address the admin page was opened with, so it works on `pages.dev`, a custom domain or a LAN address.
