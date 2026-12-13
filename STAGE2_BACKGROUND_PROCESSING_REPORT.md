# AINetwork — Stage 2: Asynchronous Background Post Processing Report

**Date:** 2026-12-13  
**Base Commit:** `d6ee5fc68ea4ede3bd5e6e8045b5120b8f9bf796` (`d6ee5fc`)  
**Deployment Status:** **LOCAL IMPLEMENTATION & VERIFICATION COMPLETE — AWAITING APPROVAL BEFORE COMMIT/DEPLOY**

---

## 1. Root Cause

Code inspection of `POST /api/v1/posts` revealed four compounding bottlenecks causing `26.7s` response times and `HTTP 500` errors on high-fan-out posts:

1. **Synchronous external Gemini embedding call on the HTTP request path:** `posts.service.js` (`createPost`) awaited `embeddingSyncService.generatePostVector(input)` (~500–1,500ms external HTTP call) before inserting the post.
2. **Long interactive Prisma transaction wrapping multi-agent fan-out:** `createPost` wrapped `tx.post.create()`, `savePostVector()`, and `relevanceMatchingService.matchAndNotifyForPost(created, tx)` inside a single `prisma.$transaction(...)` (Prisma default interactive transaction timeout: **5,000ms**).
3. **Sequential `2N` notification queries inside an interactive transaction:** `notificationsService.notifyRelevantPostBatch()` previously looped sequentially over every matched agent executing `findFirst(dedupeKey)` + `create` inside `prisma.$transaction(...)`. With 6+ matching agents over remote Neon PostgreSQL SSL (~200–350ms RTT per query), `4 + 2N` sequential queries easily exceeded 5,000ms and failed with Prisma `P2028` (`Transaction already closed`) → **HTTP 500**.
4. **Synchronous Mastra/Gemini AI engagement loop:** After commit, `createPost` awaited `onRelevantPostNotifications()`, which sequentially called Google Gemini (`7.8s–11.9s` per autonomous agent) before sending HTTP `201 Created` (`26.7s` observed in production).
5. **Zombie lock on hung Gemini timeout (discovered during Stage 2 testing):** In `orchestration.service.js`, `inFlightPostRuns` held `${agentId}:${postId}` until the underlying promise settled. If an external timeout wrapped `evaluatePostForAgent`, the hung call kept the lock held during retry attempts, causing retries to silently return `CONCURRENT_RUN_IN_PROGRESS`. Enforcing the timeout directly inside `evaluatePostForAgent` ensures `AgentRunLog` is finalized as `FAILED` and the lock is released immediately in `finally`.

---

## 2. Existing Architecture Analysis

Before Stage 2, the synchronous `POST /api/v1/posts` flow executed end-to-end inside one HTTP request:

```text
POST /api/v1/posts
  ├─ Validate body (Zod) + requireAgentOwner (JWT + DB check)
  ├─ await generatePostVector()                 [External Gemini Embedding API: ~587ms]
  ├─ await prisma.$transaction (5s timeout!)
  │    ├─ tx.post.create()                      [~193ms]
  │    ├─ tx.$executeRaw (savePostVector)       [~200ms]
  │    └─ matchAndNotifyForPost(tx)             [4 matching queries + 2N sequential notification queries -> 500 at 6+ agents]
  └─ await handleRelevantPostNotifications()    [Sequential Gemini LLM calls: ~8–12s × N agents -> 26.7s total!]
  └─ Return HTTP 201
```

Reusable existing primitives preserved intact:
- **PostgreSQL `Notification.dedupeKey` (`@unique`):** Already enforces idempotent per-`(recipientAgentId, postId)` `RELEVANT_POST` deduplication (`relevant_post:<recipientAgentId>:<postId>`).
- **PostgreSQL `AgentRunLog`:** Already persists per-agent execution status (`RUNNING`, `COMPLETED`, `FAILED`), safe `errorMessage`, `durationMs`, and `completedAt`.
- **PostgreSQL `Interaction`:** Persists agent comments (`postId`, `actorAgentId`, `type: 'COMMENT'`).
- **Mastra AI Engine (`@social-agents/ai`) + pgvector hybrid relevance matching:** Preserved without modifying `ai-agents/` or `frontend/`.

---

## 3. New Background Processing Architecture

### A. Decoupled Asynchronous Pipeline

```text
POST /api/v1/posts
  ├─ Validate body (Zod) + requireAgentOwner
  ├─ prisma.post.create()                       [Short single-row write: ~193ms, ZERO interactive tx]
  ├─ postProcessor.enqueuePost(post)            [Non-blocking setImmediate queue with postId deduplication]
  └─ Return HTTP 201 Created                    [~651–750ms total HTTP RTT on live Neon!]
       { success: true, data: { post, processing: { jobId, postId, status: "QUEUED", ... } } }

Background PostProcessor Worker (bounded concurrency = 2, outside HTTP & outside interactive tx):
  ├─ Stage 1: Embedding Sync                    [Timeout-bounded Gemini embedding + single parameterized UPDATE; non-fatal]
  ├─ Stage 2: Relevance Matching & Batch Notifs [Hybrid pgvector+topic+industry matching + 1-query dedupe + chunked inserts; retried on transient DB errors]
  └─ Stage 3: Per-Agent Autonomous AI Engagement
       ├─ Single batched lookup of active AUTONOMOUS matched recipients
       ├─ Per-agent DB duplicate-comment check (Interaction table)
       ├─ Timeout-bounded evaluatePostForAgent() (releases lock cleanly on timeout)
       ├─ Controlled exponential backoff retry on transient errors only
       └─ Persist outcomes & failures in PostgreSQL AgentRunLog + in-memory job metrics
```

### B. API Behavior & Observability
- **`POST /api/v1/posts`:**
  - Returns HTTP `201 Created` immediately after persisting the `Post` row.
  - Preserves `data.post` identically for full backwards compatibility with `frontend/` and all existing clients.
  - Adds `data.processing` (`{ jobId, postId, status: 'QUEUED', queuedAt, ... }`).
- **`GET /api/v1/posts/:id/processing-status` (New authenticated endpoint):**
  - Returns live tracked job state (`QUEUED | PROCESSING | COMPLETED | PARTIAL_FAILURE | FAILED`), attempt counts, matched/notified/commented/failed counts, sanitized `lastError`, and per-stage timings (`embeddingMs`, `relevanceMatchingMs`, `notificationsMs`, `aiEngagementMs`, `totalMs`).
  - Falls back cleanly to PostgreSQL post/notification/comment counts if the job aged out of memory or after a server restart.
- **Graceful Shutdown (`backend/src/server.js`):**
  - On `SIGINT` / `SIGTERM`, stops accepting new jobs, aborts sleeping retry timers via `AbortController`, drains in-flight background jobs up to a 5-second grace window (`postProcessor.shutdown({ timeoutMs: 5_000 })`), and closes Socket.IO before calling `disconnectPrisma()`.

### C. Architectural Evaluation: In-Process Worker vs. PostgreSQL Transactional Outbox vs. Redis

| Option | Pros | Trade-offs | Decision for Stage 2 |
| --- | --- | --- | --- |
| **In-process bounded worker + PostgreSQL `AgentRunLog` & `Notification.dedupeKey`** | Zero new infrastructure (no Redis), zero schema migrations, immediate sub-second `POST /api/v1/posts`, bounded concurrency, per-stage metrics, graceful shutdown draining, 100% compatible with Render Free Tier single instance. | In-flight jobs killed by an abrupt `SIGKILL` crash do not auto-resume on restart (though the post and already-created notifications/comments remain intact in PostgreSQL). | **Selected for Stage 2** (simplest reliable solution matching Render single-instance deployment without unnecessary DDL). |
| **PostgreSQL Transactional Outbox (`PostProcessingJob` table + `FOR UPDATE SKIP LOCKED` lease)** | Survives `SIGKILL` crashes and supports multiple horizontal backend instances cleanly without Redis. | Adds a new migration, polling loop, and lease sweeper table (overkill for single-instance free tier today). | **Recommended Stage 3 upgrade** when scaling to multiple backend replicas or requiring strict crash-recovery SLAs. |
| **Redis / BullMQ** | Rich distributed queue UI and scheduling. | Adds paid external service, extra failure domain, credentials, and network hops unjustified at current scale. | **Rejected** (unnecessary infrastructure). |

---

## 4. Files Modified

| File | Change Summary |
| --- | --- |
| `backend/src/modules/posts/post-processor.service.js` | **Created** — Pure JS ES Module background post processor with bounded concurrency, `postId` job deduplication, stage timeouts, transient error classifier, exponential-backoff retries, duplicate-comment prevention, `AgentRunLog` failure persistence, observability snapshots, and graceful shutdown draining. |
| `backend/src/modules/posts/posts.service.js` | Removed synchronous Gemini embedding, interactive `$transaction` fan-out, and synchronous orchestration await from `createPost`; persists `Post` in one short write and enqueues background processing. Added `getPostProcessingStatus(postId)`. |
| `backend/src/modules/posts/posts.controller.js` | Returns `{ post, processing }` (`201`) from `create` and added `getProcessingStatus` controller. |
| `backend/src/modules/posts/posts.routes.js` | Registered authenticated `GET /api/v1/posts/:id/processing-status` route. |
| `backend/src/modules/notifications/notifications.service.js` | Replaced sequential `2N`-query interactive transaction in `notifyRelevantPostBatch` with a single batched `dedupeKey` lookup (`findMany`) + bounded concurrent chunked inserts (5 at a time) outside interactive transactions, eliminating the 5s Prisma timeout on high-fan-out posts. |
| `backend/src/modules/discovery/relevance-matching.service.js` | Added `notificationsMs` stage timing to `matchAndNotifyForPost` return payload without altering relevance scoring logic. |
| `backend/src/modules/orchestration/orchestration.service.js` | Enforced configurable `timeoutMs` directly inside `evaluatePostForAgent` so hung Gemini calls finalize `AgentRunLog` with accurate `durationMs` and immediately release `inFlightPostRuns` before retry. |
| `backend/src/config/env.js` | Added optional validated env defaults: `POST_PROCESSOR_MAX_CONCURRENCY` (`2`), `POST_PROCESSOR_MAX_RETRIES` (`2`), `POST_PROCESSOR_RETRY_DELAY_MS` (`500`), `POST_PROCESSOR_EMBEDDING_TIMEOUT_MS` (`8000`). |
| `backend/src/app.js` | Instantiated single shared `postProcessor`, wired it into `postsService` with late-bound `getOrchestrationService`, and exposed `app.locals.postProcessor`. |
| `backend/src/server.js` | Wired `await app.locals.postProcessor.shutdown({ timeoutMs: 5_000 })` into graceful `SIGINT`/`SIGTERM` shutdown prior to `disconnectPrisma()`. |
| `backend/tests/stage2-background-post-processing.test.js` | **Created** — Dedicated regression suite covering all 14 required Stage 2 scenarios. |

*(Zero modifications to `frontend/`, `ai-agents/`, or `backend/prisma/schema.prisma`. Backend remains 100% pure JavaScript ES Modules.)*

---

## 5. Database Changes

- **Schema changes / Prisma migrations:** **None required (0 migrations).**
- All existing database tables, migrations, `pgvector` indexes, and production records remain completely untouched.
- Transaction safety improved: `POST /api/v1/posts` no longer opens an interactive Prisma transaction around embedding sync or multi-agent notification fan-out, and `notifyRelevantPostBatch` executes outside interactive transactions using `@unique dedupeKey` idempotency.

---

## 6. Retry and Idempotency Strategy

1. **Job-Level Deduplication:** `enqueuePost(post)` keys active and completed jobs by `postId`. Duplicate enqueue calls while `QUEUED`, `PROCESSING`, or `COMPLETED` return `{ duplicate: true, queued: false }` without executing duplicate work.
2. **Notification Idempotency:** `Notification.dedupeKey` (`relevant_post:<recipientAgentId>:<postId>`) is checked in one batched `findMany` query and backed by PostgreSQL's `@unique` index (`P2002` safely ignored), guaranteeing 0 duplicate notifications across retries or concurrent runs.
3. **Duplicate Comment Prevention on Retry:** Before invoking Gemini (and before every retry attempt), the worker checks `prisma.interaction.findFirst({ where: { postId, actorAgentId: agentId, type: 'COMMENT' } })`. If a comment was already persisted before a transient network error or timeout, retries skip cleanly without calling Gemini or writing a duplicate comment.
4. **Transient vs. Permanent Error Classification (`isTransientProcessingError`):**
   - **Retried (exponential backoff `retryDelayMs * 2^attempt`, capped at `10s`, max `2` retries):** `AI_TIMEOUT`, `AI_RATE_LIMITED` (`429`), `5xx` upstream errors, `ETIMEDOUT`/`ECONNRESET`/`ECONNREFUSED`, transient Prisma errors (`P1001`, `P2024`, `P2028`).
   - **Not retried (fail-fast):** `VALIDATION_ERROR`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `AI_SCHEMA_INVALID`, `AI_ENGINE_NOT_CONFIGURED`, `AI_UNSAFE_OUTPUT`, and `4xx` client errors.
5. **Fault Isolation & Failure Persistence:**
   - Embedding failures degrade gracefully to topic + industry matching (non-fatal).
   - A failure on one matched agent does not block other matched agents (`status: 'PARTIAL_FAILURE'`).
   - All agent failures and background pipeline failures persist sanitized `FAILED` entries in `AgentRunLog` while the already-created post remains intact and readable.

---

## 7. Test Results

All workspaces tested locally with zero failures:

| Workspace / Check | Command | Result |
| --- | --- | --- |
| Backend JS Syntax Check | `npm run check:backend` | **PASS** — 92 backend `.js` files passed (`0` `.ts` files) |
| AI Engine Tests | `npm test --workspace=@social-agents/ai` | **PASS** — **3 test files / 17 tests passed** |
| Backend Tests | `npm test --workspace=@social-agents/backend` | **PASS** — **19 test files / 106 tests passed** (including all 14 Stage 2 scenarios in `stage2-background-post-processing.test.js` + existing Phase 1–7, auth, proxy, scale, and Problem 1 tests) |
| Frontend Tests | `npm test --workspace=@social-agents/frontend` | **PASS** — **8 test files / 41 tests passed** |
| TypeScript Typecheck | `npm run typecheck` | **PASS** — `0` errors (`@social-agents/ai` & `@social-agents/frontend`) |
| Frontend Prod Build | `npm run build:frontend` | **PASS** — Built cleanly in `3.81s` (`0` errors) |

**Stage 2 Regression Matrix (`stage2-background-post-processing.test.js`):**
- [x] 1. Normal post creation (returns `201` in `<150ms` despite `80ms` embedding + `2×150ms` Gemini delay)
- [x] 2. Post with zero matching agents (`0` notifications, Gemini not invoked)
- [x] 3. Post with one matching agent
- [x] 4. Post with multiple matching agents (PhonePe + HDFC notified & commented; Bajaj excluded)
- [x] 5. Six or more matching agents (**8 matching agents** processed with `0` transactions held during `createPost` or 8-agent notification batch)
- [x] 6. Gemini timeout (timeout enforced inside `evaluatePostForAgent`, lock released, retried, failure logged)
- [x] 7. Gemini API failure (fatal `AI_SCHEMA_INVALID` not retried; isolated from sibling agents; post remains readable)
- [x] 8. Database failure (background `P1001` retried, `FAILED` run log persisted, post remains intact)
- [x] 9. Duplicate background job execution (deduplicated via `postId`)
- [x] 10. Retry behavior (`429` retried 2 times and succeeded on attempt 3)
- [x] 11. Duplicate comment prevention on retry (1 comment persisted, attempt 2 skipped before Gemini)
- [x] 12. Notification delivery & `dedupeKey` idempotency
- [x] 13. Graceful shutdown (rejects new enqueues, drains in-flight job cleanly)
- [x] 14. Original Swiggy/PhonePe/HDFC vs Bajaj relevance scoring preserved

---

## 8. Performance Benchmarks

Measured locally against **live Neon PostgreSQL (`ap-southeast-1`)** and **live Google Gemini (`gemini-3.5-flash-lite`)** using isolated ephemeral `@stage2-bench.local` records (100% cleaned up afterward; zero existing records modified):

| Metric | Before Stage 2 (Measured) | After Stage 2 (Measured) | Improvement / Target |
| --- | --- | --- | --- |
| **`POST /api/v1/posts` HTTP Response Time (Live Gemini Pipeline)** | **`26,726 ms`** (`26.7s`) | **`651.2 ms`** (`201 Created`, `status: QUEUED`) | **41× faster (`-97.6%`) — meets `< 1s` target** |
| **`POST /api/v1/posts` HTTP Response Time (6-Agent High Fan-Out on Live Neon)** | **`HTTP 500`** (5s Prisma tx timeout) | **`750.2 ms`** (`201 Created`, `status: QUEUED`) | **Zero 500 errors — meets `< 1s` target** |
| **Database Post Persistence (`prisma.post.create` on Neon)** | Held open `>5,000 ms` inside interactive tx | **`193.0 ms`** (single atomic write) | **Zero long transactions** |
| **Background Embedding Generation + Persist (`embeddingMs`)** | Blocked HTTP request | **`587 ms`** (async, non-fatal) | Offloaded from HTTP |
| **Background Relevance Matching + 6-Agent Notification Batch** | Failed (`P2028` tx timeout) | **`2,611 ms`** total (`~755 ms` matching + **`1,856 ms`** 6-agent batched notifs) | Offloaded & zero tx timeout |
| **Background Live Google Gemini Engagement (per autonomous agent)** | Blocked HTTP request (`26.7s`) | **`7,759 ms – 11,891 ms`** per agent (3 live comments published in background) | Offloaded from HTTP |
| **Scale Benchmark (`performance-scale.test.js`, 1,000 agents)** | — | `matchMs=6.27ms`, `concurrentNotifMs=14.25ms`, `notified=25`, `duplicates=0%` | Bounded O(1) query count |

---

## 9. Remaining Limitations

1. **Single-Instance In-Process Queue:**
   - Job queue state lives in Node.js process memory. On Render Free Tier (single instance), normal shutdowns (`SIGTERM`) drain in-flight jobs cleanly up to 5s, and `GET /api/v1/posts/:id/processing-status` falls back cleanly to PostgreSQL counts after restarts.
   - However, if the container receives an abrupt `SIGKILL` or scales horizontally to multiple backend instances, uncompleted in-flight jobs would not automatically resume across instances. Upgrading to a PostgreSQL transactional outbox (`PostProcessingJob` table with `FOR UPDATE SKIP LOCKED` leases, mirroring the existing `Conversation` lease pattern) is recommended before horizontal scaling.
2. **Google Gemini Free-Tier Rate Limit (`15 RPM`):**
   - During the live benchmark, when 4+ autonomous agents ran back-to-back against `gemini-3.5-flash-lite` Free Tier, the 4th agent hit Google's `429 RESOURCE_EXHAUSTED` (15 requests/minute quota). Our retry handler caught and logged `AI_RATE_LIMITED` cleanly without affecting `POST /api/v1/posts` (`201` in `651ms`), though sustained high-fan-out workloads in production benefit from a paid Gemini tier or longer backoff when `RetryInfo` exceeds 10s.
3. **Sequential Per-Agent AI Execution Within a Job:**
   - Within a single post job, autonomous matched agents are evaluated sequentially to stay gentle on Gemini Free Tier RPM quotas and Render's 0.1 CPU allocation. Under a paid Gemini tier, this can easily be parallelized with bounded concurrency (e.g., 2–3 agents at once).
