# Family Hub

An open-source, modular **smart-mirror / family dashboard** for a wall-mounted display
(target: Raspberry Pi + SSD, but develops on any machine). Each panel — clock, weather,
calendar, to-dos, AI assistant — is a self-contained **module** loaded dynamically by a
small core. The visual style is warm and "hearth"-like (copper on dark brown, serif
accents), not a typical dark-mode dashboard. Design north star: `SAMPLE_UI.jsx` (a
single-file React mock kept for reference only — **not** wired into the app).

See `PROJECT_PLAN.md` for the original intent.

## Stack (and non-negotiables)

- **pnpm workspaces** monorepo. Node for dev; **Bun** is the intended Pi production runtime.
- Backend: **Fastify** + **`node:sqlite`** (Node's built-in SQLite — no native deps; `bun:sqlite`
  is the prod seam) + WebSockets. **Not Next.js.**
- Frontend: **React 19** + **Vite** + **Tailwind v4** (CSS-first `@source`, no JS config) +
  **daisyUI v5**. Self-hosted fonts via `@fontsource` (offline Pi).
- TypeScript everywhere, strict, including `exactOptionalPropertyTypes` and
  `noUncheckedIndexedAccess` — see Gotchas.

## Layout

```
packages/
  sdk/      @hub/sdk   — contracts only (manifest, context, capability, http helpers).
                         Consumed as BUILT dist (package.json main=./dist) → rebuild after edits.
  core/     @hub/core  — Fastify server, module loader, capability registry, event bus,
                         sqlite KV stores, env loader, /api + /ws.
  ui/       @hub/ui    — React shell: fetches manifests/layout, places panels, owns chrome
                         (Header, DashboardGrid, SettingsModal, ChatModal, AssistantOrb),
                         theme application (lib/useTheme + lib/themes discovery).
  components/ @hub/components — shared UI primitives used by shell AND modules: Card, Title,
                         ScrollView, Modal, IconButton, icons, LoadingState/EmptyState/ErrorState,
                         form kit (Field, TextInput/TextArea/Select, ToggleRow, Segmented,
                         FormFooter), useModuleConfig/useConfigDraft, hotkeys. Consumed as
                         BUILT dist → rebuild after edits (pnpm --filter @hub/components build).
  google/   @hub/google — shared Google OAuth chrome (GoogleConnect, GoogleAccountCard,
                         openGoogleOAuth) + backend auth/route helpers. Also built dist.
  tooling/  @hub/tooling — seed.mjs (template→local config seeder), gen-modules.mjs
                         (scans modules/ → writes ui/src/modules.generated.ts).
modules/    clock, weather, calendar-google, todo-google, notes, photos-drive, recipes, assistant, …
            — each a mini-package with manifest.ts (+ backend.ts and/or frontend.tsx,
            config.template.json). Large modules split their UI into modules/<name>/frontend/
            (Panel, Settings, views…); frontend.tsx at the root stays as the thin entry that
            gen-modules.mjs discovers.
config/     *.template.* (committed defaults) + *.local.* (gitignored, seeded on first run).
data/       hub.sqlite (runtime DB; gitignored).
```

## Commands

```bash
pnpm dev          # runs core (tsx watch :4000) + ui (vite :5173) together
pnpm build        # builds every package
pnpm typecheck    # tsc --noEmit across the workspace
pnpm seed         # copy any missing config/*.template.* → *.local.*

# single targets:
pnpm --filter @hub/sdk build         # REQUIRED after editing the SDK (consumers use dist)
pnpm --filter @hub/ui build
pnpm exec tsc -p modules/<name>/tsconfig.json   # typecheck one module
```

- **Dev URLs:** UI at `http://localhost:5173`; it **proxies `/api` and `/ws` to core `:4000`**
  (`packages/ui/vite.config.ts`). Hit core directly for backend checks (e.g.
  `curl localhost:4000/api/health`).
- `pnpm --filter @hub/ui dev` has a `predev` that runs `seed.mjs` + `gen-modules.mjs`, so
  module panels are auto-registered. If you add a module and the panel doesn't appear,
  re-run `node packages/tooling/gen-modules.mjs` (or restart the ui dev server).
- **`.env` is read only at core boot.** `tsx watch` does NOT watch `.env` (it isn't imported),
  so after editing `.env` you must **restart core** for new secrets to take effect.

## The module system

A module is a folder under `modules/` with a `manifest.ts` and optionally a backend and/or
frontend. The loader (`packages/core/src/loader.ts`) discovers them at boot.

- **manifest.ts** (`ModuleManifest`): `name` (url-safe id, also route prefix + layout key),
  `title`, `version`, `defaultSize`, `hasBackend`, `hasFrontend`, `surface` ("panel" frosted
  card default | "bare"), `requires?.{secrets,config}` (boot warns, never throws),
  `secretEnv?` (secret-key → shared env-var alias).
- **backend.ts**: `export default defineBackend((ctx) => { … })`. Runs once at mount. Register
  routes (`ctx.route`), capabilities (`ctx.capabilities.register`), bus subscriptions. Mounted
  under `/api/m/<name>`. `ctx` gives `{ name, log, config, secrets, store, bus, capabilities, route }`.
- **frontend.tsx**: `export default defineModule({ manifest, Panel, Settings? })`. `Panel` is the
  card body (the grid provides the frosted shell unless `surface:"bare"`). `Settings?` (optional)
  is a custom settings component — the shell renders a **cog** on the card (visible only on
  hover/keyboard-focus) that opens it in the core-owned `SettingsModal`. No cog if no `Settings`.

### Routing notes
- `body` is parsed JSON, or a `Uint8Array` for an `image/*` upload (≤12 MB; sniff the bytes, don't
  trust the declared type). `ctx.dataDir` is a per-module folder (`data/modules/<name>/`) for files.
- Handlers receive `{ params, query, body }` and return a value → JSON. To send a raw response
  (HTML page, redirect) return `html(...)` / `redirect(...)` from `@hub/sdk` (see `sdk/src/http.ts`).
- The core owns a generic `GET/PUT /api/m/:name/config` over the module's config store
  (non-secret values only). **A module must NOT define its own `/config` route** — it collides.

## Capability / AI system (the spine)

One primitive: a **Capability** `{ name, description, inputSchema, handler, annotations? }`
registered into a shared `CapabilityRegistry` (via `ctx.capabilities`). Anthropic tool-use defs
and MCP tool defs have the same shape, so a capability projects to both. The **assistant** module
is generic: it reads the whole registry (`toAnthropicTools()`), so **any module that registers a
capability instantly extends what the AI can do** — the assistant has zero module-specific code.
Its system prompt is built dynamically from the live tool list (no hardcoded feature names).

- Assistant backend: `modules/assistant/backend.ts` — Claude proxy with a manual tool-use loop.
  Model + effort come from `ctx.config` (`model`, `effort`; code default `claude-haiku-4-5` / `low`).
  `GET /api/m/assistant/models` lists what the key can use (live Models API, cached 1h) for the
  chat window's model picker; per-model request shaping (effort levels, thinking off) is read from
  those capabilities, never hard-coded.
  API key via `ANTHROPIC_API_KEY`. **API billing only** — consumer Pro/Max can't power it (ToS).
- **Chats are persisted server-side** (`modules/assistant/chats.ts`, in `ctx.store`): `POST /chat`
  takes `{ chatId?, message }` and owns the transcript; `GET /chats`, `GET|DELETE /chats/:id` feed
  the sidebar. The model can recall history itself via the `assistant_search_chats` /
  `assistant_read_chat` capabilities plus a recent-chats index in its system prompt.
- **Action buttons** (`CapabilityAction` in `sdk/src/capabilities.ts`): a capability may return
  `uiActions: [{ label, detail?, doneLabel?, capability, input }]`. The assistant strips them from
  what the model sees, stores them on the reply, and the chat renders each as a button that runs
  `capability(input)` once via `POST /chats/:id/actions/:actionId`. Generic — e.g. recipes'
  read-only `recipes_offer_save` offers "Add to Saved Recipes" → `recipes_add`. Text the model
  writes alongside a tool call is kept as the reply when it adds nothing afterwards.
- Roadmap: P1 in-process tool-use (now) → P2 expose registry as an MCP server → P3 consume
  external MCP servers declared by modules.

## Config vs Secrets

Two separate stores, both in `packages/core/src/stores.ts` (plus `ctx.store`: private per-module
data such as chat history — same sqlite `kv` table, scope `data`, no file defaults, and never
exposed by the generic `/config` endpoint):

- **Config** (`ctx.config`, non-secret): resolution = **DB override → file defaults**. Defaults come
  from merging `config.template.json` (committed) + `config.local.json` (gitignored). Writes go to
  the sqlite DB, so a Settings UI persists without rewriting the user's file. Exposed to the UI via
  the generic `/config` endpoint.
- **Secrets** (`ctx.secrets`, never sent to UI): resolution = **`HUB_<MODULE>_<KEY>` env → `secretEnv`
  alias env → sqlite secret store**. Repo-root `.env` (gitignored) is loaded at boot by
  `core/src/env.ts`. **Never** put secret values in committed/template files — only `.env.example`
  documents the NAMES.

### Shared Google client
All Google modules share ONE OAuth client (the hub's app identity): `.env` `GOOGLE_CLIENT_ID` /
`GOOGLE_CLIENT_SECRET`, wired via each module's `secretEnv` alias (`clientId`→`GOOGLE_CLIENT_ID`,
etc.). Per-account **refresh tokens stay per-module** (each module's own secret ns, least-privilege
scopes), so each account connects once per Google module. See `modules/calendar-google/google.ts`.

## Overlays & photo mode (screensaver)

- A module may export `Overlay` (`defineModule({ …, Overlay })`): mounted permanently by
  `packages/ui/src/components/OverlayHost.tsx`, fed the global `idleMs`. It decides when to
  take over (photos-drive = idle slideshow) and MUST mirror that via `setActive`. Any
  interaction wakes the screen and the waking event is swallowed.
- `setKeyHandler(fn)`: while active, the shell offers each keydown to `fn` first; returning
  `true` consumes it without waking (the slideshow uses ←/→ for prev/next).
- `setBackdrop(sampler)`: an overlay publishes `(rect) => luminance 0–1 | null` for what's under
  a viewport rect (call again with a new fn when the picture changes).
- **Floating widgets ("photo mode")**: hub config `overScreensaver` maps module name → anchor
  (`"in-place"` | `"top-left"` | `"top"` | `"top-right"` | `"bottom-left"` | `"bottom"` |
  `"bottom-right"`; `top`/`bottom` = full-width strip). Old `string[]` form = all in-place.
  Editable in Hub settings → "Over the screensaver", or `PUT /api/config`. The shell raises
  those cards above the overlay (`section[data-photo-mode]` in `ui/src/styles.css`), strips the
  card surface/cog, and `Title` renders nothing.
- Modules adapt via `@hub/components`: `usePhotoMode()` → `{ active, sample, anchor }` (render a
  read-only, chrome-free view; lay out per anchor) and `useBackdropInk(ref)` → `"light"|"dark"`
  ink for legibility over the photo. See `modules/clock` and `modules/notes` (`GhostNotes`).
- Slideshow order is a seeded hash-sort per page load (`shuffled()` in
  `modules/photos-drive/frontend/Slideshow.tsx`): stable across list refetches, position
  tracked by photo id, and the screensaver resumes where it left off.

## Theming

daisyUI v5 theme blocks live in `config/theme.template.css` (seeded → `theme.local.css`,
gitignored). Three ship by default: `hearth` (warm dark, default), `hearth-day` (warm light),
`hearth-night` (dim ember for evenings), plus extra palettes (seasonal: autumn/fall,
halloween, cute-spooky, dark-spooky, winter/ice; eccentric: synthwave, absinthe, citrus, …). **Themes are discovered at runtime** — the UI scans
the stylesheet for `[data-theme=…]` rules (`packages/ui/src/lib/themes.ts`), so adding a block
to `theme.local.css` makes it appear in Settings → Theme with zero code changes. Hub config
keys: `theme` (single mode) or `themeMode:"auto"` + `themeDay`/`themeNight`/`dayStart`/`nightStart`
(wall-clock day/night switching, applied by `lib/useTheme.ts`). Style rules for theme-proof UI:
**never hard-code white/black mixes** (`bg-white/5`, `rgba(255,255,255,…)`) in panels — use
`base-content`/`primary` opacity mixes so every theme (light included) renders correctly. In
light themes `base-200` (panels) is LIGHTER than `base-100` (canvas); dark is the reverse.

## Adding a module (recipe)

1. `modules/<name>/` with `package.json` (`@hub-module/<name>`, deps `@hub/sdk: workspace:*`,
   `react` peer), `tsconfig.json` (extends `../../tsconfig.base.json`, include your files).
2. `manifest.ts` exporting a `ModuleManifest` (set `hasBackend`/`hasFrontend`).
3. `backend.ts` (`defineBackend`) and/or `frontend.tsx` (`defineModule`).
4. `config.template.json` for any settings defaults.
5. `pnpm install` (if new deps), then restart `pnpm dev` (predev regenerates `modules.generated.ts`).
6. Typecheck the module, then verify against live endpoints (`curl localhost:4000/api/m/<name>/...`).

## Conventions & gotchas

- **Lean deps.** Prefer raw `fetch` over heavy SDKs (e.g. Google Calendar/Tasks via REST, not
  `googleapis`). Add a dependency only when it earns its weight (e.g. `node-ical` for the genuinely
  hard ICS/RRULE/timezone parsing). No new deps without a reason.
- **Mock data is shaped exactly like the real API** so swapping mock→real is a drop-in.
- **Tailwind v4 content scanning:** module frontends live outside `packages/ui`, so
  `packages/ui/src/styles.css` has `@source "../../../modules";`. A utility/daisyUI class used only
  inside a module won't generate without it.
- **`node-ical` is CJS with no usable named ESM export** — use `import ical from "node-ical"`
  (default) + `import type { VEvent } from "node-ical"`; a named import 400s at runtime.
- **`exactOptionalPropertyTypes`:** never assign `undefined` to an optional prop; build it
  conditionally (`...(x ? { x } : {})`). **`noUncheckedIndexedAccess`:** index access is `T | undefined`.
- **After editing `@hub/sdk`, rebuild it** (`pnpm --filter @hub/sdk build`) — consumers load `dist`.
- **Dialogs own the keyboard.** While any `Modal` is mounted, `HotkeyProvider` and the shell's
  global keys (digits, Space) stand down (`isModalOpen()` from `@hub/components`), so a module
  dialog can bind plain keys on `window`. Don't stack two `Modal`s — Esc closes both.
- **Layout/overflow:** the dashboard is locked to the viewport (`h-full overflow-hidden`); each card
  is a hard-bounded box that owns its own scroll. Don't let content grow the page.

## Module status & roadmap

| Module | State |
|---|---|
| clock | real |
| weather | **real** — Open-Meteo (no key), config lat/lon + °C/°F, night-aware icons, UV. Default Cambridge ON. |
| calendar-google | **real, verified live** — ICS subscriptions (read) + Google OAuth accounts (read/write). Merged, day-grouped; OAuth connect + basic event creation confirmed working. |
| todo-google | **still mock** — shaped like Google Tasks; not wired to real API yet. |
| assistant | **real** — Claude proxy + tool-use over the capability registry. Needs `ANTHROPIC_API_KEY`. |
| recipes | **real (local data)** — full-tab recipe library (CRUD, tags, effort flames, times, source link, photo). Recipes in `ctx.store`, photos in `ctx.dataDir/images` (phone upload via QR → `GET /upload/:id`). Recipes are *queued*, then "Add to grocery list" opens a keyboard-driven checklist (merged duplicates, list picker, already-on-list flags) and hands off via `todo_list_tasks` / `todo_add_tasks` capabilities — the cross-module pattern. |

**Next up:** Google **Tasks** module (reuses the shared Google client + per-module connect, mirrors
the calendar's OAuth pattern). Later: calendar multiple-view toggle (day/week/agenda/month);
MCP phases P2/P3; Pi deployment (kiosk Chromium, screen-blank off, auto-restart, night-dim).

## Working agreements

- **Verify against live endpoints**, not synthetic one-off scripts. Boot/observe the dev server and
  `curl` the real routes; that's the signal that something actually mounted and works.
- **Typecheck (and build the UI when frontend changed) before calling something done.** Report
  failures honestly with the output.
- **Never commit secrets.** `.env` only (gitignored); templates and `.env.example` carry names, not
  values. The generic config endpoint must never return secret values.
- **Keep dependencies lean** and modules decoupled — they talk to the core only through `ctx`
  (config, secrets, bus, capabilities, route), never to each other directly.
- Match the surrounding code's style and the warm visual language; confirm before
  hard-to-reverse or outward-facing actions.
- Git history exists and is maintained — mine it for context, and commit only when asked.
