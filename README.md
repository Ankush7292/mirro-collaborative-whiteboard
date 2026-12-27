# Mirro — Realtime Collaborative Infinite Whiteboard

Mirro is a multi-service, conflict-free collaborative whiteboard where teams run retrospectives, brainstorms, and system design sessions together. Edits sync live over CRDTs (**Yjs**), offline changes merge cleanly on reconnect (**IndexedDB**), boards load 2,000+ objects smoothly at 60 FPS (**HTML5 Canvas 2D + RBush spatial index**), and an async **AI Facilitator** clusters sticky notes, turns text into editable diagrams, and summarizes boards—landing as normal CRDT edits that are synced to everyone and undoable by any editor.

---

## Architecture

```text
                       ┌──────────────────────────────────────┐
                       │   Caddy / Nginx (HTTPS + WSS Proxy)  │
                       └───────┬───────────────┬──────────────┘
                               │ /api/*        │ /ws/*
                               ▼               ▼
                      ┌─────────────┐   ┌─────────────────────┐
                      │  REST API   │   │ Realtime Sync Server│
                      │ (apps/api)  ├──►│    (apps/sync)      │
                      │ Auth, RBAC, │   │ Yjs CRDT, WS RBAC,  │
                      │ Comments,   │   │ Snapshots/Compaction│
                      │ Eval Hooks  │   └──────────┬──────────┘
                      └──────┬──────┘              │
                             │ Enqueue             │ Snapshots & Deltas
                             ▼                     ▼
                      ┌─────────────┐       ┌────────────┐
                      │   Redis 7   │       │ PostgreSQL │
                      │  (BullMQ)   │       │     16     │
                      └──────┬──────┘       └────────────┘
                             ▼
                      ┌─────────────┐
                      │  AI Worker  │──── Applies tagged CRDT edits
                      │(apps/ai-wrk)│     via apps/sync internal RPC
                      └─────────────┘
```

### Workspace Packages
- `packages/shared` (`@mirro/shared`): Canvas object Zod schemas, RBAC permission helpers, custom Yjs WebSocket framing (`WS_MSG_TAGGED_UPDATE`), nested `Y.Map`/`Y.Text` helpers, and forward-CRDT version restore (`applyDiffRestore`).
- `packages/db` (`@mirro/db`): Drizzle ORM PostgreSQL schema (13 tables with native `BYTEA` CRDT storage), SQL migrations, and `PGlite` test helper.
- `apps/api`: Fastify REST API — JWT auth, workspaces, boards, server-side RBAC (`owner`, `editor`, `commenter`, `viewer`), share links, comments/`@mentions`/notifications, AI job submission & revert, and env-gated eval test hooks.
- `apps/sync`: Custom Yjs WebSocket sync server — server-side WS RBAC write blocking, single-flight room hydration, Awareness live cursors, batched delta persistence, snapshot compaction, version checkpoints & forward-CRDT restore, and internal CRDT RPC for REST & AI writes.
- `apps/ai-worker`: BullMQ async worker — provider-agnostic structured LLM adapter (`gemini`, `openai_compatible`, `mock`) + `@dagrejs/dagre` auto-layout for clustering, text-to-diagram, and board summaries.
- `apps/web`: React 19 + Vite + Tailwind CSS + HTML5 Canvas 2D renderer with `rbush` viewport culling, `y-indexeddb` offline sync, per-user + global AI undo/redo, PNG/SVG/PDF export, templates, version history, comments, notifications, and AI Facilitator UI.

---

## Core Capabilities

- **M1 Workspaces & Permissions**: Email/password auth (JWT), workspaces, boards, role-scoped share links, and server-side RBAC enforced on **both** REST API and WebSocket frames (`owner`, `editor`, `commenter`, `viewer`).
- **M2 Infinite Canvas**: Infinite zoom-to-cursor & pan, 6 primitives (`sticky`, `rect`, `ellipse`, `text`, `connector` with dynamic anchor snapping, `frame` with child parenting), marquee multi-select, move, 8-handle resize, inline text editor, keyboard shortcuts, and per-user Undo/Redo.
- **M3 Realtime Collaboration**: Yjs CRDT sync, live peer cursors & selection highlights, 10+ concurrent editors without lost edits, `y-indexeddb` offline persistence with automatic reconnect merge.
- **M4 Persistence & History**: Append-only binary `board_updates` + atomic `board_snapshots` compaction, named & auto checkpoints in `board_versions` with live forward-CRDT restore, and `<2s` cold load for 2,000-object boards.
- **M5 Comments & Notifications**: Object-anchored & canvas-level threads, replies, `@mention` autocomplete, resolve/reopen, canvas comment count badges, and live unread notifications bell.
- **M6 Async AI Facilitator**:
  1. **Cluster Stickies**: Groups selected sticky notes into labelled theme frames in a collision-free grid.
  2. **Text to Diagram**: Generates editable shapes and bound connectors laid out via `@dagrejs/dagre`.
  3. **Board Summary**: Synthesizes overview, key themes, decisions, and action items as editable canvas cards and in the AI drawer.
- **G1–G2 Extras**: PNG, SVG, and PDF export; built-in Retro, User Journey, and System Architecture templates; smooth 60 FPS pan/zoom at 2,000 objects via `rbush` culling and low-zoom LOD.

---

## Local Development Quick Start

### Prerequisites
- Node.js `>= 22` and `pnpm` (`npm install -g pnpm`)
- Docker Engine + Docker Compose (on Linux Mint / Ubuntu, run `bash scripts/install-prereqs.sh`)

### Run Locally
```bash
# 1. Configure environment
cp .env.example .env

# 2. Start PostgreSQL 16 + Redis 7
docker compose up -d

# 3. Install dependencies & run database migrations
pnpm install
pnpm db:migrate

# 4. Launch all 4 services (web :5173, api :4000, sync :4001, ai-worker)
pnpm dev
```

Open **http://localhost:5173** and create an account (which automatically sets up your default workspace).

### Configuring an LLM Provider for AI Facilitator
By default `.env` uses `AI_PROVIDER=mock` (smart deterministic heuristics for zero-cost offline testing). To switch to a real LLM, update `.env` and restart `ai-worker`:

- **Google AI Studio (Free tier Gemini)**:
  ```env
  AI_PROVIDER=gemini
  AI_API_KEY=your-gemini-api-key
  AI_MODEL=gemini-3.5-flash-lite
  ```
- **Groq / OpenRouter / OpenAI (OpenAI-compatible)**:
  ```env
  AI_PROVIDER=openai_compatible
  AI_BASE_URL=https://api.groq.com/openai/v1
  AI_API_KEY=your-api-key
  AI_MODEL=llama-3.3-70b-versatile
  ```

---

## Production VPS Deployment (Docker Compose + Caddy)

Caddy automatically provisions and renews TLS certificates (`HTTPS` + `WSS`) when `DOMAIN` points to your VPS.

```bash
cp .env.example .env
# Edit .env:
#   POSTGRES_PASSWORD=<strong-password>
#   JWT_SECRET=<long-random-secret>
#   INTERNAL_API_SECRET=<long-random-secret>
#   DOMAIN=mirro.yourdomain.com        # or :80 for IP-only testing
#   PUBLIC_APP_URL=https://mirro.yourdomain.com
#   ENABLE_EVAL_HOOKS=true             # enable automated evaluation hooks
#   AI_PROVIDER=gemini
#   AI_API_KEY=<your-key>

docker compose -f docker-compose.prod.yml up -d --build
```

The `migrate` one-shot service automatically runs Drizzle migrations against PostgreSQL before `sync`, `api`, and `ai-worker` start.

---

## Automated Evaluation Test Hooks

Enabled when `ENABLE_EVAL_HOOKS=true`:

| Endpoint | Auth | Behavior |
|---|---|---|
| `POST /api/eval/session` | None (env-gated) | Creates a board with 4 users and returns `{"board_id", "owner_token", "editor_token", "commenter_token", "viewer_token"}` |
| `GET /api/boards/{board_id}/objects` | `Bearer <token>` (`viewer+`) | Reads live CRDT state via `apps/sync` and returns `{"objects": [{"id", "type", "x", "y", "w", "h", "text", ...}]}` |
| `POST /api/boards/{board_id}/objects` | `Bearer <token>` (`editor+`) | Creates an object directly in the live `Y.Doc` (`type`: `sticky\|rect\|ellipse\|text\|connector\|frame`), broadcasts live to all browsers, returns `{"id", "object"}` |
| `PATCH /api/boards/{board_id}/objects/{id}` | `Bearer <token>` (`editor+`) | Patches fields on the object's nested `Y.Map`/`Y.Text` in the live `Y.Doc` and broadcasts live |

Tip: Browsers can also open `/boards/{board_id}?token={jwt}` directly to hydrate a per-tab session for multi-browser testing.

---

## Walkthrough Technical Deep-Dive

### 1. How Our CRDT Resolves Conflicts
- **Schema (`packages/shared/src/yjs.ts`)**: The root `Y.Map('objects')` maps each `objectId` to a **nested `Y.Map`** whose `text` property is a **`Y.Text`**, with fractional-indexed `zIndex` ordering.
- **Different fields edited concurrently** (e.g., User A drags `(x, y)` while User B edits `text` or `color`): Because each attribute is an independent `Y.Map` key, **both edits merge with zero data loss**.
- **Same field edited concurrently** (e.g., two users move the same shape's `x` offline): Yjs identifies every op by `(clientID, clock)` and applies deterministic Last-Writer-Wins ordering on `clientID`, guaranteeing identical convergence across all replicas without wall-clock synchronization.
- **Same text edited concurrently**: `Y.Text` uses the **YATA** algorithm (left/right origin pointers) to merge concurrent character edits cleanly.
- **Offline reconnect**: Clients persist local updates to IndexedDB via `y-indexeddb`. On reconnect, client and server exchange compact State Vectors (`SyncStep1` / `SyncStep2`) and merge only missing binary deltas.

### 2. How Snapshots, Incremental Updates, Compaction & Restore Work
- **Write path (`apps/sync/src/room.ts`, `persistence.ts`)**: Live CRDT updates are batched in memory (`SYNC_FLUSH_INTERVAL_MS`, default `200ms`) with `Y.mergeUpdates` and appended to `board_updates` (`BYTEA`) via a per-room serialized persistence queue. REST/AI mutations flush immediately for durability.
- **Compaction**: Once a board accumulates `SYNC_COMPACT_AFTER_UPDATES` (default `200`) delta rows—or on room eviction—`apps/sync` encodes `Y.encodeStateAsUpdate(doc)` into `board_snapshots` and deletes `board_updates WHERE id <= maxUpdateId` inside **one PostgreSQL transaction**, preventing races with concurrent writes.
- **Fast cold load (<2s for 2,000 objects)**: Cold room hydration reads 1 snapshot row + at most a few delta rows, merges once in memory, transmits a single compact binary WebSocket frame, indexes into `RBush`, and renders only viewport-visible objects on Canvas 2D.
- **Forward-CRDT Version Restore (`applyDiffRestore`)**: Never overwrites raw `Y.Doc` bytes (which would lose to connected/offline peers holding higher logical clocks). Instead, we decode the target `board_versions.snapshot_data` into an isolated `Y.Doc`, diff against the live `Y.Doc`, and apply **forward CRDT creates/patches/deletes** in a single transaction with new higher clocks—syncing cleanly to every connected & returning offline peer.

### 3. How AI Edits Stay Undoable for Everyone
Standard Yjs `Y.UndoManager` only tracks `ORIGIN_LOCAL`, ignoring remote WebSocket updates so User A cannot undo User B's human edits. Because AI edits originate on `apps/ai-worker`, they would normally look like remote updates to every browser. Mirro solves this with two complementary layers:
1. **Wire-Tagged Origin Propagation (`packages/shared/src/protocol.ts`)**: `apps/ai-worker` applies its atomic batch to `apps/sync` with `originTag = "ai:<jobId>"`. `apps/sync` broadcasts those bytes using custom frame type `WS_MSG_TAGGED_UPDATE (2)`. Every connected browser decodes the tag and applies the update under `ORIGIN_AI`. Each client configures `Y.UndoManager` with `trackedOrigins: new Set([ORIGIN_LOCAL, ORIGIN_AI])`:
   - Human edits remain **strictly per-user**.
   - AI edits land on **every connected editor's undo stack** as one atomic item, so **any editor can press `Ctrl+Z`** to undo the AI edit globally without reverting concurrent human edits.
2. **Persistent AI Inverse Patch (`POST /api/boards/:boardId/ai/jobs/:jobId/revert`)**: For editors who join or refresh after an AI job finishes, `ai_jobs.inverse_patch_json` stores created object IDs and before-snapshots of moved objects, powering the **"Undo AI Edit"** button in the AI Facilitator drawer.

---

## Testing & Verified Benchmarks

```bash
# Typecheck all 6 workspace packages
pnpm typecheck

# Production build (including Vite web bundle)
pnpm build

# Unit & integration tests (CRDT helpers, API RBAC/comments, Sync WS/compaction/2k perf, AI worker Dagre layout, Canvas spatial index)
pnpm test

# Full multi-browser Playwright E2E suite in real Chrome (requires Docker Postgres + Redis running)
pnpm test:e2e
```

### Verified Results
- **Unit & Integration Suite**: **23/23 tests passed** (`@mirro/shared`, `@mirro/api`, `@mirro/sync`, `@mirro/ai-worker`, `@mirro/web`).
- **Playwright Multi-Browser E2E (Real Chrome)**: **5/5 tests passed**:
  - 6 concurrent Chrome browsers + 4 simultaneous REST object creates → 10/10 objects converged across all 6 browsers with zero lost edits.
  - Read-only `viewer` role enforcement + live sync.
  - Offline IndexedDB edit + reconnect merge + live version restore.
  - Async AI Facilitator (URL shortener diagram + cross-browser `Ctrl+Z` global undo + sticky clustering + board summary).
  - **2,000-object real Chrome cold load**: **~1.29s** (`< 2.0s` target) with smooth 15-step panning across 2,000 objects.

---

## Test Logins & Quick Verification

1. **Interactive browser signup**: Open `https://mirro.hedg.co.in` (or `http://localhost:5173` locally) in an incognito window and click **Sign Up** — any email/password creates an account and provisions a default workspace immediately.
2. **Instant 4-role test session (automated eval hook)**:
   ```bash
   curl -s -X POST https://mirro.hedg.co.in/api/eval/session
   ```
   Returns a fresh `board_id` and JWTs for all four roles (`owner_token`, `editor_token`, `commenter_token`, `viewer_token`). You can open any role directly in separate incognito tabs via:
   `https://mirro.hedg.co.in/boards/<board_id>?token=<role_token>`

---

## Feature Status

| Area | Requirement | Status |
|---|---|---|
| **M1** | Auth, workspaces, boards, server-side RBAC (`owner`, `editor`, `commenter`, `viewer`), share links | Complete |
| **M2** | Infinite pan/zoom canvas, 6 primitives (`sticky`, `rect`, `ellipse`, `text`, `connector`, `frame`), select/move/resize, per-user undo/redo | Complete |
| **M3** | Realtime Yjs CRDT sync, live cursors & names, 10+ concurrent editors, offline IndexedDB reconnect merge | Complete |
| **M4** | Batched `BYTEA` deltas, atomic snapshot compaction, version history & forward-CRDT restore, `<2s` load at 2,000 objects | Complete |
| **M5** | Object & canvas comment threads, `@mentions`, resolve/reopen, live notifications | Complete |
| **M6** | Async AI Facilitator: (a) sticky clustering, (b) text-to-diagram, (c) board summary — synced via CRDT & globally undoable | Complete |
| **G1** | PNG, SVG, PDF export + Retro, User Journey, System Architecture templates | Complete |
| **G2** | Smooth 60 FPS panning at 2,000 objects (`RBush` viewport culling + low-zoom LOD) | Complete |
| **Eval Hooks** | `POST /api/eval/session`, `GET/POST/PATCH /api/boards/{id}/objects` via live CRDT (`ENABLE_EVAL_HOOKS=true`) | Complete |
| **Docs** | `README.md`, `ARCHITECTURE.md`, `.env.example` | Complete |

---

## AI Usage Log

- **Development assistance**: Used an AI coding assistant (Antigravity / Gemini) iteratively across architecture planning, monorepo scaffolding, Drizzle schema & Yjs protocol implementation, line-by-line edge-case auditing (18 bugs identified and fixed), Playwright multi-browser E2E testing, and Docker/Nginx VPS deployment tuning. All generated code was reviewed, typechecked, unit-tested (23/23), E2E-tested in real Chrome (5/5), and verified live on the VPS.
- **Runtime AI Facilitator**: Powered by Google Gemini (`gemini-3.5-flash-lite` via Google AI Studio) with 3-attempt exponential retry on transient `429`/`503` responses and a deterministic structured-layout fallback engine so jobs never silently fail under free-tier rate limits.
