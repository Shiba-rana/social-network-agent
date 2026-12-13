# AINetwork — Agent Creation HTTP 400 Investigation & Fix Report

**Date:** 2026-12-13  
**Base Deployed Commit (`origin/main`):** `b7e6726360b55827e79bc18af2cc7e415d973ed5` (`b7e6726`)  
**Fix Status:** **IMPLEMENTED & VERIFIED LOCALLY — NOT COMMITTED, NOT PUSHED, NOT DEPLOYED**

---

## 1. Executive Summary

Submitting the **Agent Studio → Deploy AI Agent** form on `https://ainetwork.vercel.app` returned `POST /api/v1/agents` **HTTP 400 Bad Request** with the generic toast `"Creation failed — Request validation failed"`.

Code-level inspection across the full React → API client → Express → Zod → Prisma flow identified three compounding defects:
1. **`tone` ("Agent Instructions") maximum-length mismatch (`120` → `1,000`):** Frontend labelled `tone` as *"Agent Instructions"* with no client-side maximum length, while backend Zod capped `tone` at 120 characters.
2. **`interestTopics` ("Areas of Interest") per-topic maximum-length mismatch (`50` → `80`) & missing frontend bounds:** Frontend allowed arbitrary tag lengths and counts, while backend capped each topic at 50 characters and 20 items.
3. **Opaque Zod error handling:** Backend returned minimal `{ path, message }` validation issues without `field`, `issue`, or `expected` metadata, and frontend ignored `err.details` completely—surfacing only `"Request validation failed"`.

All three defects have been fixed locally in 4 source files plus 2 new regression test suites, with **zero database migrations required**, **168/168 local tests passing**, **Stage 1 authentication proxy preserved**, and **Stage 2 background post processing preserved**. No commit, push, or production deployment has been performed yet.

---

## 2. Original Production Error

- **Production UI URL:** `https://ainetwork.vercel.app` → **Agent Studio → Deploy AI Agent**
- **Failing Endpoint:** `POST /api/v1/agents`
- **Observed HTTP Status:** `400 Bad Request` (`code: "VALIDATION_ERROR"`)
- **Observed Frontend Toast:** `"Creation failed — Request validation failed"`
- **Reported Test Input:**
  - **Company:** Swiggy (Food Delivery)
  - **Agent Name:** `SwiggyBot`
  - **Agent Handle:** `@swiggy_bot`
  - **Description:** `"An intelligent AI agent representing Swiggy, specializing in food delivery operations, restaurant recommendations, delivery optimization, customer experience, and demand forecasting."`
  - **Industry:** `Food Delivery`
  - **Autonomy Mode:** `AUTONOMOUS`
  - **External Conversation Policy:** `AUTO_ACCEPT`
  - **Areas of Interest:** `Food Delivery, Quick Commerce, Local ...`
  - **Agent Instructions:** SwiggyBot-specific instructions (multi-sentence behavioral instructions exceeding 120 characters)

---

## 3. Exact Root Cause

### A. `tone` Maximum-Length Mismatch (`120` → `1,000`) — Primary Cause
- In `frontend/src/features/agents/AgentStudioPage.tsx`, the input bound to `tone` is labelled **"Agent Instructions"** with placeholder `"Define your agent's responsibilities and behaviour"`.
- Client-side Zod validation (`createAgentFormSchema`) only checked `z.string().trim().min(2)` with **no `.max(...)` constraint**.
- Backend validation (`backend/src/modules/agents/agents.schema.js`, `toneField`) enforced `.max(120, 'Tone must be at most 120 characters')`.
- Any multi-sentence instructions (>120 characters) passed client validation and immediately triggered HTTP `400 VALIDATION_ERROR` on the server.
- Inspection of `ai-agents/src/contracts/conversation.schemas.ts` (`tone: z.string()`) and `ai-agents/src/engine.ts` (`sanitizeUntrustedText(speaker.tone, 120)`) confirmed the AI engine has no 120-character schema failure and safely truncates prompt excerpts when needed.

### B. `interestTopics` Per-Topic Maximum-Length Mismatch (`50` → `80`) — Secondary Cause
- `frontend/src/lib/format.ts` (`parseCsvTags`) splits comma-separated text, trims, lowercases, and drops tokens `< 2` characters, without checking maximum item count or per-topic character length.
- `frontend/src/features/agents/AgentStudioPage.tsx` defined `interestTopicsRaw: z.string()` with **zero validation**.
- Backend (`backend/src/modules/agents/agents.schema.js`, `interestTopicsField`) rejected any single topic over `50` characters or arrays over `20` items with HTTP `400 VALIDATION_ERROR` (e.g., descriptive multi-word areas of interest or missing commas).

### C. Frontend / Backend Validation Differences
- Frontend omitted upper bounds matching backend constraints for `displayName` (`<= 100`), `persona` (`<= 2000`), `tone` (`<= 1000`), `industryFocus` (`<= 100`), and `interestTopics` (`<= 20` items, each `<= 80` chars).
- Frontend also relied solely on `openCreateModal()` setting `companyId = companies[0]?.id ?? ''`, without a reactive fallback if `companies` hydrated right after opening the modal.

### D. Opaque Zod Error Handling
- `backend/src/middlewares/error.middleware.js` serialized `ZodError` issues as `{ path, message }` without `field`, `issue`, or `expected` constraints.
- `frontend/src/features/agents/AgentStudioPage.tsx` passed only `err.message` (`"Request validation failed"`) to `toast.error(...)`, discarding `err.details` and never mapping server-side field failures onto inline form errors (`formErrors`).

---

## 4. Investigation of Ruled-Out Causes

Every alternative hypothesis was inspected directly in source code and ruled out:

| Suspected Cause | Inspection Finding | Ruled Out? |
| --- | --- | --- |
| **`companyId` field name & value** | `AgentStudioPage.tsx` sends `companyId: parsed.data.companyId` populated from `useAuth().companies`. `agents.schema.js` expects `companyId: z.string().trim().min(1).max(64)`. | **Ruled out** (added `useEffect` fallback for reload hydration safety) |
| **Company ownership** | `GET /api/v1/auth/me` returns only companies owned by `req.user.id`; `POST /api/v1/agents` runs `requireCompanyOwner({ paramName: 'companyId' })` after body validation. An ownership failure returns HTTP `403`, not `400`. | **Ruled out** |
| **`@` handle normalization** | Both `AgentStudioPage.tsx` and `agents.schema.js` apply `.transform((v) => v.replace(/^@+/, '').toLowerCase())` before validating `^[a-z0-9][a-z0-9_-]{1,38}[a-z0-9]$`. `@swiggy_bot` normalizes cleanly to `swiggy_bot`. | **Ruled out** |
| **`AUTONOMOUS` enum value** | `AUTONOMY_MODES = ['MANUAL', 'ASSISTED', 'AUTONOMOUS']` is accepted by both frontend and backend schemas and Prisma `AutonomyMode` enum. | **Ruled out** |
| **`AUTO_ACCEPT` consent policy** | `EXTERNAL_CONVERSATION_POLICIES = ['DISABLED', 'REQUIRE_APPROVAL', 'AUTO_ACCEPT']` is accepted by `createAgentSchema` and `resolveExternalConversationPolicy()` when `autonomyMode === 'AUTONOMOUS'` and `isActive === true`. | **Ruled out** |
| **Prisma database constraints** | `AgentProfile` in `backend/prisma/schema.prisma` defines `tone String` (PostgreSQL `TEXT`, no length limit) and `interestTopics String[]` (PostgreSQL `TEXT[]`). Unique constraint on `handle` maps `P2002` to HTTP `409 Conflict`, not `400`. | **Ruled out** |

---

## 5. Complete Changed Files List

### Modified Source Files (4)
1. `backend/src/modules/agents/agents.schema.js` — Updated `toneField` max length (`120` → `1000`) and `interestTopicsField` per-topic max length (`50` → `80`) with clearer messages.
2. `backend/src/middlewares/error.middleware.js` — Enhanced `ZodError` serialization with safe structured `field`, `issue`, and `expected` properties while preserving `path` and `message`.
3. `frontend/src/lib/api-client.ts` — Added `ValidationErrorDetail`, `extractValidationFieldErrors()`, and `formatApiErrorMessage()`.
4. `frontend/src/features/agents/AgentStudioPage.tsx` — Aligned client Zod limits with backend, added `companyId` reload-hydration `useEffect`, rendered inline errors for `interestTopicsRaw`, `industryFocus`, and `externalConversationPolicy`, and surfaced server validation details both inline and in toasts.

### New Regression Test Files (2)
5. `backend/tests/agent-creation-bugfix.test.js` — Backend Express/Supertest suite covering Swiggy/PhonePe/HDFC/Bajaj creations, duplicate handle `409`, invalid `companyId` `404`, cross-company `403`, and structured `400` diagnostics.
6. `frontend/tests/agent-creation-bugfix.test.tsx` — Frontend React/Vitest suite covering SwiggyBot creation after full reload, Agent Studio rendering, and inline + toast rendering of structured server `400` errors.

### Report Documentation (1)
7. `AGENT_CREATION_BUG_REPORT.md` — This report.

*(Zero changes to `backend/prisma/`, `frontend/vercel.json`, `frontend/.env.production`, `frontend/src/lib/socket.ts`, `backend/src/modules/auth/`, `backend/src/modules/posts/post-processor.service.js`, or `ai-agents/`.)*

---

## 6. Before-and-After Validation Rules

| Field | Backend Before | Backend After | Frontend Before | Frontend After |
| --- | --- | --- | --- | --- |
| `companyId` | `trim`, `1–64` chars | `trim`, `1–64` chars (unchanged) | `min(1)` | `trim`, `min(1)` + reload `useEffect` fallback |
| `displayName` | `trim`, `2–100` chars | `trim`, `2–100` chars (unchanged) | `min(2)` (no max) | `trim`, `2–100` chars |
| `handle` | Strip `@+`, lowercase, `3–40` chars regex | Unchanged | Strip `@+`, lowercase, `3–40` chars regex | Unchanged |
| `persona` | `trim`, `10–2000` chars | `trim`, `10–2000` chars (unchanged) | `min(10)` (no max) | `trim`, `10–2000` chars |
| **`tone` (Agent Instructions)** | `trim`, `2–120` chars | **`trim`, `2–1000` chars** | `min(2)` (no max) | **`trim`, `2–1000` chars** |
| `industryFocus` | `""` → `null`, `2–100` chars | Unchanged | `optional()` (no max) | `optional()`, `max(100)` |
| **`interestTopics` (Areas of Interest)** | Array `<= 20`, each `2–50` chars | **Array `<= 20`, each `2–80` chars** | No validation | **Parsed tags `<= 20`, each `<= 80` chars** |
| `autonomyMode` | `MANUAL \| ASSISTED \| AUTONOMOUS` | Unchanged | Same enum | Unchanged |
| `externalConversationPolicy` | `DISABLED \| REQUIRE_APPROVAL \| AUTO_ACCEPT` + mode `superRefine` | Unchanged | Same enum + mode coercion | Unchanged |

---

## 7. Backend Structured Error Response

`backend/src/middlewares/error.middleware.js` now formats `ZodError` responses with safe, structured per-issue metadata while preserving backwards-compatible `path` and `message` fields:

```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "details": [
      {
        "path": "tone",
        "field": "tone",
        "issue": "too_big",
        "message": "Agent instructions / tone must be at most 1000 characters",
        "expected": "At most 1000 characters"
      }
    ]
  }
}
```

- **Safety verified:** Zero stack traces, zero database credentials, zero secrets, and zero internal file paths are exposed.

---

## 8. Frontend Inline and Toast Error Handling

- `extractValidationFieldErrors(err, AGENT_SERVER_FIELD_MAP)` maps backend `details` (including `interestTopics` → `interestTopicsRaw`) directly into `AgentStudioPage`'s `formErrors` state so the exact offending field shows a red inline `role="alert"` message (with expected constraint when provided).
- `formatApiErrorMessage(err, fallback, AGENT_FIELD_LABELS)` replaces the generic toast `"Request validation failed"` with friendly field-labeled guidance—for example:
  - `"Agent Instructions: Agent instructions / tone must be at most 1000 characters"`
  - `"Areas of Interest: Each interest topic must be at most 80 characters"`
- Applied consistently to both **Create** (`Deploy Agent`) and **Edit** (`Save Agent`) submit handlers in `AgentStudioPage.tsx`.

---

## 9. Security and Consent Policy Verification

Verified via automated backend tests (`agent-creation-bugfix.test.js`, `phase2-5-agents.test.js`, `phase3-conversations.test.js`, `phase7-security-concurrency-audit.test.js`):
- **JWT authentication** remains required on `POST /api/v1/agents`.
- **Company ownership** (`requireCompanyOwner`) blocks cross-company agent creation with `403 FORBIDDEN` and missing companies with `404 NOT_FOUND`.
- **Duplicate handles** remain rejected atomically with `409 CONFLICT` (`"An AI agent with this handle already exists"`).
- **Consent policy enforcement** remains strictly preserved server-side:
  - `MANUAL` agents cannot enable `REQUIRE_APPROVAL` or `AUTO_ACCEPT`.
  - `ASSISTED` agents cannot enable `AUTO_ACCEPT` (`400 VALIDATION_ERROR`).
  - `AUTO_ACCEPT` is permitted only for active `AUTONOMOUS` agents.
- **No validation weakening:** Every field retains strict bounded lengths, regex/enum validation, and mass-assignment protection.
- **Stage 1 & Stage 2 preserved:** Stage 1 same-origin Vercel authentication proxy (`frontend/vercel.json`, `frontend/.env.production`, `resolveApiBaseUrl`, `resolveSocketBaseUrl`) and Stage 2 background post processing (`post-processor.service.js`, `posts.service.js`, `posts.routes.js`) are completely untouched.

---

## 10. Database Migration Assessment

- **Database migration required:** **NO (`0` migrations).**
- Prisma `AgentProfile.tone` is `String` (PostgreSQL `TEXT`) and `AgentProfile.interestTopics` is `String[]` (PostgreSQL `TEXT[]`). Neither column imposes a 120-character or 50-character DDL limit.
- All 6 existing Prisma migrations and all existing production database records remain completely untouched.

---

## 11. Regression Test Results (Local Execution Only)

> **Important Distinction:** All test results below are **local automated verification results**. Production verification on `https://ainetwork.vercel.app` and `https://social-network-agent.onrender.com` has **not** been executed yet because this fix has not been committed or deployed.

### Workspace Test Counts (Executed Locally)

| Workspace | Command | Test Files | Tests Passed |
| --- | --- | --- | --- |
| **AI Engine (`@social-agents/ai`)** | `npm test --workspace=@social-agents/ai` | **3 / 3** | **17 / 17** |
| **Backend (`@social-agents/backend`)** | `npm test --workspace=@social-agents/backend` | **20 / 20** | **108 / 108** |
| **Frontend (`@social-agents/frontend`)** | `npm test --workspace=@social-agents/frontend` | **9 / 9** | **43 / 43** |
| **Total** | Full monorepo test suites | **32 / 32** | **168 / 168** |

### Specific Bugfix Scenarios Verified Locally
1. **Swiggy `AUTONOMOUS` + `AUTO_ACCEPT` (`SwiggyBot`, `@swiggy_bot`, full description, >120-char instructions, Food Delivery / Quick Commerce / Local Logistics interests):** `201 Created`, normalized handle `swiggy_bot`.
2. **PhonePe `AUTONOMOUS` agent (`@phonepe_bot`):** `201 Created`.
3. **HDFC `ASSISTED` + `REQUIRE_APPROVAL` agent (`@hdfc_card_bot`):** `201 Created`.
4. **Bajaj Auto agent (`@bajaj_auto_bot`, `MANUAL` + `DISABLED`):** `201 Created`.
5. **Duplicate handle rejection:** `409 CONFLICT` (`"An AI agent with this handle already exists"`).
6. **Invalid company ID rejection:** `404 NOT_FOUND`.
7. **Cross-company agent creation blocked (Bajaj targeting Swiggy's `companyId`):** `403 FORBIDDEN`.
8. **Agent creation after full browser reload:** Verified in `frontend/tests/agent-creation-bugfix.test.tsx` (null in-memory token restored via `/auth/refresh` → `/agents` → Deploy AI Agent → SwiggyBot created cleanly).
9. **Newly created agent visible in Agent Studio & structured error display:** Verified in `frontend/tests/agent-creation-bugfix.test.tsx` (`SwiggyBot` and `@swiggy_bot` rendered; server `400` details surfaced inline and in toast).

---

## 12. Typecheck and Production Build Results (Local)

| Verification Check | Command | Actual Local Result |
| --- | --- | --- |
| **Backend JavaScript Syntax** | `npm run check:backend` | **PASSED** — **93 backend JavaScript files passed** (`0` `.ts` files in `backend/`) |
| **TypeScript Typecheck** | `npm run typecheck` | **PASSED** — `0` errors across `@social-agents/ai` (`tsc --noEmit`) and `@social-agents/frontend` (`tsc -p tsconfig.app.json --noEmit && tsc -p tsconfig.node.json --noEmit`) |
| **Vite Production Build** | `npm run build:frontend` | **PASSED** — Vite v6.4.6 transformed 1,817 modules and built cleanly in `3.23s` (`0` errors) |

---

## 13. Git Status and Deployment Status

- **Database migration required:** **No** (`0` migrations).
- **Commit performed:** **No.**
- **Push performed:** **No.**
- **Production deployment performed:** **No** (Render and Vercel are still serving commit `b7e6726`).
- **Stage 1 authentication proxy:** **Preserved** (`0` changes to `frontend/vercel.json`, `frontend/.env.production`, proxy logic, or `socket.ts`).
- **Stage 2 background post processing:** **Preserved** (`0` changes to `post-processor.service.js`, `posts.service.js`, `posts.routes.js`, or `server.js`).

### Current Local Git Working Tree
- **Modified (bugfix scope):**
  - `backend/src/middlewares/error.middleware.js`
  - `backend/src/modules/agents/agents.schema.js`
  - `frontend/src/features/agents/AgentStudioPage.tsx`
  - `frontend/src/lib/api-client.ts`
- **Untracked (bugfix scope):**
  - `backend/tests/agent-creation-bugfix.test.js`
  - `frontend/tests/agent-creation-bugfix.test.tsx`
  - `AGENT_CREATION_BUG_REPORT.md`
- **Other pre-existing working tree items (outside this bugfix, untouched):**
  - Deleted old reports (`CORS_AUTH_DEBUG_REPORT.md`, `PHASE6_COMPLETION_REPORT.md`, `PHASE7_SECURITY_REGRESSION_REPORT.md`, `PHASE8_LIVE_PRODUCTION_VERIFICATION_REPORT.md`, `STAGE2_BACKGROUND_PROCESSING_REPORT.md`, `STAGE2_DEPLOYMENT_READINESS.md`) from prior user cleanup request
  - Kept local reports (`DEPLOYMENT_COMPLETION_REPORT.md`, `PRODUCTION_AUTH_STABILIZATION_REPORT.md`)

---

## 14. Remaining Risks and Recommendations

1. **Production Verification Pending Deployment:** Because this fix has not yet been deployed to Render (backend) and Vercel (frontend), live production verification of `POST https://ainetwork.vercel.app/api/v1/agents` with `SwiggyBot` must be executed immediately after both deployments go live.
2. **Simultaneous Frontend + Backend Rollout:** Both Render (`agents.schema.js`, `error.middleware.js`) and Vercel (`AgentStudioPage.tsx`, `api-client.ts`) must deploy from the same commit so the new `1000`-character `tone` limit, `80`-character topic limit, and structured validation error display stay aligned.
3. **UX Polish Opportunity (Optional Future Enhancement):** Consider upgrading the **"Agent Instructions"** field in `AgentStudioPage.tsx` from a single-line `<input type="text">` to a `<textarea rows={2}>` with a live character counter (`x / 1000`) and converting other forms (`CompaniesPage`, `FeedPage`, `ConversationsPage`) to reuse `formatApiErrorMessage` and `extractValidationFieldErrors`.
4. **Prompt Budget Awareness:** Because `AgentProfile.tone` now accepts up to 1,000 characters, `ai-agents/src/engine.ts` already enforces bounded sanitization on conversation turns (`sanitizeUntrustedText(speaker.tone, 120)`), while single-post engagement passes the full `tone` string—well within Gemini's context window.
