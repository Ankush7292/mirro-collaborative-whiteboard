# Mirro — System Architecture

This document describes Mirro's multi-service architecture, CRDT & relational data model, realtime sync & persistence flows, and key engineering trade-offs.

---

## 1. High-Level System Diagram

```mermaid
flowchart TB
    subgraph Client["Web Client (apps/web — React 19 + Canvas 2D)"]
        UI["Workspace / Board UI\nComments, Versions, AI Drawer"]
        Canvas["HTML5 Canvas 2D Renderer\nRBush Spatial Index + LOD"]
        LocalCRDT["Y.Doc + Y.UndoManager\n(ORIGIN_LOCAL + ORIGIN_AI)"]
        IDB["y-indexeddb\n(Offline Persistence)"]
        UI --> Canvas
        Canvas <--> LocalCRDT
        LocalCRDT <--> IDB
    end

    Proxy["Nginx (TLS Termination)\n+ Caddy (Internal Router)"]

    subgraph Services["Backend Services (Docker Compose)"]
        API["REST API (apps/api)\nFastify · Auth · RBAC\nComments · Eval Hooks · SSE"]
        Sync["Realtime Sync Server (apps/sync)\nYjs WS · WS RBAC · Awareness\nCompaction · Internal CRDT RPC"]
        Worker["Async AI Worker (apps/ai-worker)\nBullMQ · Gemini / OpenAI / Mock\nDagre Auto-Layout"]
    end

    subgraph Data["Stateful Infrastructure"]
        PG[("PostgreSQL 16\n13 Tables + BYTEA CRDT")]
        Redis[("Redis 7\nBullMQ Queue + Pub/Sub")]
    end

    LLM["External LLM API\n(Google Gemini / OpenAI-compatible)"]

    Client -- "HTTPS /api/*" --> Proxy
    Client <-- "WSS /ws/boards/:id" --> Proxy
    Client <-- "SSE /api/boards/:id/events" --> Proxy

    Proxy --> API
    Proxy --> Sync

    API -- "Internal CRDT RPC\n(REST writes & AI revert)" --> Sync
    API -- "Enqueue AI Jobs" --> Redis
    API <--> PG
    API <-- "Live Event Pub/Sub" --> Redis

    Sync <--> PG
    Sync -- "Publish Board Events" --> Redis

    Redis -- "Consume AI Jobs" --> Worker
    Worker -- "Structured JSON Prompt\n(with Retry + Fallback)" --> LLM
    Worker -- "Apply Tagged CRDT Batch\n(originTag = ai:<jobId>)" --> Sync
    Worker <--> PG
```

---

## 2. Service Responsibilities & Boundaries

| Service / Package | Tech Stack | Responsibility |
|---|---|---|
| `apps/web` | React 19, Vite, Tailwind CSS, Canvas 2D, `rbush`, `yjs`, `y-indexeddb` | Infinite pan/zoom canvas, 6 object primitives, offline persistence, per-user & global AI undo/redo, live cursors, comments, version history, PNG/SVG/PDF export, templates. |
| `apps/api` | Fastify 5, Zod, `jose` JWT, Drizzle ORM | Auth, workspaces, boards, server-side RBAC, share links, comments/`@mentions`/notifications, SSE stream, AI job submission & revert, env-gated eval test hooks. |
| `apps/sync` | Node `ws`, `yjs`, `y-protocols`, Drizzle ORM | Authoritative in-memory `Y.Doc` rooms, WebSocket RBAC write-blocking, Awareness presence, batched delta persistence, transactional snapshot compaction, forward-CRDT version restore, internal HTTP RPC for REST & AI writes. |
| `apps/ai-worker` | BullMQ, `@dagrejs/dagre`, Gemini / OpenAI-compatible / Mock adapters | Async execution of sticky clustering, text-to-diagram, and board summary with progress updates, retry/backoff + graceful fallback, and inverse patch recording. |
| `packages/shared` | TypeScript, Zod, `yjs`, `fractional-indexing` | Shared object schemas, RBAC permission matrix, binary WS framing (`WS_MSG_TAGGED_UPDATE`), CRDT helpers, and `applyDiffRestore`. |
| `packages/db` | Drizzle ORM, `pg`, `PGlite` | Relational schema (13 tables), SQL migrations, and in-memory test database harness. |

---

## 3. Data Model

### 3.1 Relational Schema (PostgreSQL 16 — `packages/db/src/schema.ts`)

```mermaid
erDiagram
    users ||--o{ workspace_members : belongs_to
    workspaces ||--o{ workspace_members : has
    workspaces ||--o{ boards : owns
    boards ||--o{ board_members : grants
    boards ||--o{ share_links : exposes
    boards ||--o| board_snapshots : compacted_into
    boards ||--o{ board_updates : appends
    boards ||--o{ board_versions : checkpoints
    boards ||--o{ comments : contains
    comments ||--o{ comments : replies_to
    users ||--o{ notifications : receives
    boards ||--o{ ai_jobs : runs
    boards ||--o{ audit_logs : records
```

- **Auth & RBAC (`users`, `workspaces`, `workspace_members`, `boards`, `board_members`, `share_links`)**:
  - Four strictly ordered roles: `viewer < commenter < editor < owner`.
  - Effective board role resolves from explicit `board_members` override or parent `workspace_members` membership, enforced identically in both `apps/api` middleware and `apps/sync` WebSocket frame handling.
- **CRDT Persistence (`board_snapshots`, `board_updates`, `board_versions`)**:
  - `board_snapshots`: Latest compacted `Y.encodeStateAsUpdate(doc)` stored as native PostgreSQL `BYTEA`, plus `last_update_id` watermark.
  - `board_updates`: Append-only batched binary CRDT deltas (`BYTEA`) written every `200ms` (or immediately for REST/AI mutations).
  - `board_versions`: Named manual checkpoints and periodic automatic snapshots (`BYTEA`) for one-click history restore.
- **Collaboration & AI (`comments`, `notifications`, `ai_jobs`, `audit_logs`)**:
  - `comments`: Threaded comments anchored to an `object_id` or canvas `(x, y)` coordinates, with `@mention` extraction and resolve/reopen state.
  - `notifications`: Per-user mention/reply alerts pushed live over Redis pub/sub → SSE.
  - `ai_jobs`: Tracks `status`, `progress`, `result_json`, and `inverse_patch_json` (created IDs + before-state of moved objects) for persistent undo.

### 3.2 CRDT Document Model (`Y.Doc` — `packages/shared/src/yjs.ts`)

```text
Y.Doc
 └── Y.Map("objects")
      └── [objectId: string] -> Y.Map (nested per object)
           ├── "id": string
           ├── "type": "sticky" | "rect" | "ellipse" | "text" | "connector" | "frame"
           ├── "x", "y", "w", "h", "rotation": number
           ├── "zIndex": string (fractional-indexing key)
           ├── "text": Y.Text (YATA character-level CRDT)
           ├── "style": JSON (fill, stroke, textColor, fontSize, strokeWidth)
           ├── "parentId": string | null (frame parenting)
           └── "startBinding" / "endBinding": connector anchor refs
```

---

## 4. Core Technical Flows

### 4.1 CRDT Conflict Resolution
- **Independent fields edited concurrently** (e.g., User A drags `(x, y)` while User B changes `color` or edits `text`): Nested `Y.Map` keys are independent, so both changes merge with zero data loss.
- **Same scalar field edited concurrently** (e.g., two offline editors move `x`): Yjs resolves deterministically by `(clientID, clock)` Lamport ordering—all peers converge to the exact same state without relying on wall clocks.
- **Concurrent text edits**: `Y.Text` uses the YATA algorithm to interleave concurrent character insertions/deletions cleanly.
- **Offline reconnect**: Clients persist updates locally via `y-indexeddb`. On reconnect, client and server exchange compact Yjs State Vectors (`SyncStep1` / `SyncStep2`) and transfer only missing deltas.

### 4.2 Snapshot Compaction & Forward-CRDT Version Restore
- **Compaction**: Once `board_updates` reaches `SYNC_COMPACT_AFTER_UPDATES` (default `200`) or when a room evicts idle clients, `apps/sync` atomically encodes the full `Y.Doc` into `board_snapshots` and deletes `board_updates WHERE id <= maxUpdateId` in a **single PostgreSQL transaction**. Cold loading a 2,000-object board reads 1 snapshot row + minimal deltas (`~1.28s` cold Chrome render).
- **Version Restore (`applyDiffRestore`)**: Rather than overwriting raw CRDT binary bytes (which would be silently overridden by connected or offline peers with higher logical clocks), Mirro decodes the target version into a scratch `Y.Doc`, diffs it against the live `Y.Doc`, and applies **forward CRDT creates/patches/deletes** in one transaction with higher clocks. Every online and returning offline peer converges cleanly to the restored state.

### 4.3 Globally Undoable Async AI Edits
1. **Wire-Tagged Origin (`WS_MSG_TAGGED_UPDATE`)**: `apps/ai-worker` applies its batch through `apps/sync` with `originTag = "ai:<jobId>"`. `apps/sync` broadcasts the update using custom frame type `2` (`WS_MSG_TAGGED_UPDATE`). Browsers decode the tag and apply the update under `ORIGIN_AI`. Because each client's `Y.UndoManager` tracks `new Set([ORIGIN_LOCAL, ORIGIN_AI])`, human edits remain strictly per-user while AI edits land as one atomic item on every connected editor's `Ctrl+Z` stack.
2. **Persistent Revert (`POST /api/boards/:id/ai/jobs/:jobId/revert`)**: For editors who join or reload after an AI job completes, `ai_jobs.inverse_patch_json` allows reverting the exact AI edit via a forward CRDT transaction from the AI Facilitator drawer.

---

## 5. Key Trade-Offs & Design Decisions

| Decision | Choice Made | Alternative Considered | Rationale & Trade-Off |
|---|---|---|---|
| **Canvas Renderer** | Custom HTML5 Canvas 2D + `RBush` spatial index + low-zoom LOD | DOM/SVG nodes or Konva/Fabric.js | Direct Canvas 2D + R-tree viewport culling guarantees smooth 60 FPS pan/zoom and `<2s` load at 2,000+ objects with minimal memory overhead. Trade-off: custom hit-testing and text overlay editing. |
| **CRDT Engine** | Yjs with nested `Y.Map` + `Y.Text` | Automerge or Operational Transform (OT) | Yjs has tiny binary payloads, mature `y-indexeddb` offline storage, and built-in `Y.UndoManager` origin filtering. Trade-off: requires custom WS framing (`WS_MSG_TAGGED_UPDATE`) to propagate AI origins. |
| **REST ↔ CRDT Consistency** | All REST object writes (`POST`/`PATCH`) proxy through `apps/sync` internal RPC | Writing directly from `apps/api` to PostgreSQL | Guarantees REST eval hooks, AI worker edits, and live browser WebSockets mutate the exact same in-memory `Y.Doc` with zero split-brain. Trade-off: `apps/sync` is a single-writer authority per room (scalable horizontally via Redis pub/sub sticky routing). |
| **Version Restore Strategy** | Forward-CRDT diff (`applyDiffRestore`) | Replacing `board_snapshots` and forcing client reload | Preserves CRDT monotonicity so offline/reconnecting clients merge cleanly without clock conflicts. Trade-off: slightly larger CRDT tombstone history until next compaction. |
| **AI Resilience** | Structured JSON LLM calls + 3x exponential retry + deterministic heuristic fallback | Direct single-shot LLM call | Prevents free-tier `429`/`503` spikes from failing user or evaluation runs while preserving full Gemini quality when available. |
| **Deployment Footprint** | Multi-container Docker Compose with explicit `mem_limit` (~330 MB total) behind Nginx TLS | Kubernetes / managed PaaS | Runs reliably alongside existing services on a single VPS with zero extra infrastructure cost and clean HTTPS/WSS termination. |
