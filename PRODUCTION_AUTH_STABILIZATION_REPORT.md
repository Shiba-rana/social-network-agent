# AINetwork — Production Auth Stabilization Report (Stage 1)

**Date:** 2026-12-13  
**Production Frontend (Vercel):** `https://ainetwork.vercel.app`  
**Production Backend (Render):** `https://social-network-agent.onrender.com`  
**Deployed Commit:** `d6ee5fc68ea4ede3bd5e6e8045b5120b8f9bf796` (`d6ee5fc`)  
**Status:** **COMPLETE & VERIFIED IN PRODUCTION CHROME**

---

## 1. Root Cause

After the initial deployment (`2f46bfeb510141bb8e57a722a0bf868fa8e1c471`), production login worked but refreshing the browser redirected authenticated users back to `/login`:

1. **Cross-site third-party cookie blocking:** The frontend (`ainetwork.vercel.app`) and backend (`social-network-agent.onrender.com`) live on different eTLD+1 sites (`vercel.app` vs `onrender.com`). Modern Chrome treated the backend's `refreshToken` cookie as a third-party cookie (`sec-fetch-site: cross-site`, `sec-fetch-storage-access: none`) and omitted the `Cookie` header on `POST /api/v1/auth/refresh` even with `SameSite=None; Secure; HttpOnly`.
2. **In-memory access token lifecycle:** Because the JWT access token is intentionally stored strictly in memory (never in `localStorage` or `sessionStorage`), a full page reload relied on `POST /api/v1/auth/refresh` returning a fresh access token via the HTTP-only cookie. When Chrome blocked the cross-site cookie, refresh returned `401` and redirected to `/login`.
3. **Frontend URL construction & Socket.IO coupling discovered during inspection:**
   - `buildUrl()` in `frontend/src/lib/api-client.ts` previously called `new URL(`${getApiBaseUrl()}${normalizedPath}`)` without a base origin, which would throw `TypeError: Invalid URL` for a relative same-origin path like `/api/v1`.
   - `resolveSocketBaseUrl()` in `frontend/src/lib/socket.ts` previously derived the Socket.IO origin exclusively by stripping `/api/v1` from `VITE_API_BASE_URL`, which would break direct-to-Render WebSocket connections once `VITE_API_BASE_URL` became `/api/v1`.

---

## 2. Files Modified

| File | Purpose |
| --- | --- |
| `frontend/vercel.json` | Added same-origin `/api/:path*` → `https://social-network-agent.onrender.com/api/:path*` rewrite before the SPA fallback; preserved build settings and security headers. |
| `frontend/.env.production` | Configured production `VITE_API_BASE_URL=/api/v1` (same-origin proxy) and `VITE_SOCKET_URL=https://social-network-agent.onrender.com` (direct Socket.IO). |
| `frontend/.env.example` | Documented local development vs. production same-origin proxy configuration. |
| `frontend/src/lib/api-client.ts` | Added `resolveApiBaseUrl()`, `buildApiUrl()` (safe relative & absolute URL handling), `setApiBaseUrlForTesting()`, and automatic same-origin `/api/v1` enforcement on `*.vercel.app` production hosts even if a legacy cross-origin Render URL remains in Vercel Dashboard settings. Preserved `credentials: 'include'` and in-memory access tokens. |
| `frontend/src/lib/socket.ts` | Updated `resolveSocketBaseUrl()` to prioritize `VITE_SOCKET_URL` (direct to Render) while remaining backwards-compatible with absolute `VITE_API_BASE_URL` values and local dev defaults. |
| `frontend/tests/proxy-auth-stabilization.test.tsx` | Added comprehensive frontend tests covering `vercel.json` rewrites, proxy URL resolution, login/refresh/logout through `/api/v1`, 3 consecutive page reloads with rotation, expired access token silent refresh, revoked refresh rejection, and API error forwarding. |
| `backend/tests/proxy-cookie-auth.test.js` | Added backend Express/Supertest suite verifying host-only `HttpOnly; Secure; Path=/api/v1/auth` cookie attributes (no `Domain=` restriction), proxied headers, repeated refresh rotations, expired access tokens, logout revocation, and standardized error envelopes. |

*(No backend production runtime code, Prisma schema, migrations, or database records were modified. Backend remains 100% pure JavaScript ES Modules.)*

---

## 3. Vercel Rewrite Configuration

Configured in `frontend/vercel.json`:

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "framework": "vite",
  "buildCommand": "npm run build",
  "outputDirectory": "dist",
  "rewrites": [
    {
      "source": "/api/:path*",
      "destination": "https://social-network-agent.onrender.com/api/:path*"
    },
    {
      "source": "/(.*)",
      "destination": "/index.html"
    }
  ]
}
```

- **Order guarantee:** `/api/:path*` is evaluated before the SPA catch-all `/(.*)` → `/index.html`.
- **Not an open proxy:** Only `/api/*` paths are forwarded exclusively to the fixed Render backend origin (`https://social-network-agent.onrender.com/api/:path*`).
- **Preserved headers & routing:** Existing immutable `/assets/(.*)` cache header and global security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`) remain intact.
- **Full HTTP forwarding:** Verified live forwarding of methods (`GET`, `POST`, etc.), `Authorization` headers, JSON bodies, `Cookie`/`Set-Cookie` headers, and exact upstream status codes (`200`, `304`, `401`, etc.).

---

## 4. Frontend API Configuration

- **Production REST base URL:** `/api/v1` (defined in `frontend/.env.production` and enforced on `*.vercel.app` hosts by `resolveApiBaseUrl()` in `frontend/src/lib/api-client.ts`).
- **Same-origin requests:** Every REST API call (`login`, `refresh`, `logout`, `me`, `dashboard/overview`, `posts`, `agents`, `conversations`, `notifications`) targets `https://ainetwork.vercel.app/api/v1/...` with `credentials: 'include'`.
- **Token storage:** Access tokens remain strictly in memory (`inMemoryAccessToken`); refresh tokens remain strictly in HTTP-only cookies. Neither token is written to `localStorage` or `sessionStorage`.
- **Socket.IO architecture preserved:** `VITE_SOCKET_URL=https://social-network-agent.onrender.com` keeps Socket.IO connecting directly to Render with JWT handshake auth, room authorization, reconnection, and REST `afterSequence` recovery.
- **Local development preserved:** In `DEV` / `test` modes, `resolveApiBaseUrl()` still defaults to `http://localhost:4000/api/v1` and `resolveSocketBaseUrl()` defaults to `http://localhost:4000`.

---

## 5. Cookie Behavior

Verified both via backend automated tests and live production headers from `https://ainetwork.vercel.app/api/v1/auth/login`:

- **Observed `Set-Cookie` header:**
  `refreshToken=<jwt>; Max-Age=604800; Path=/api/v1/auth; Expires=...; HttpOnly; Secure; SameSite=None`
- **Host-only first-party scoping:** No `Domain=` attribute is emitted by `backend/src/utils/cookies.js`, so Chrome binds the cookie directly to `ainetwork.vercel.app` (first-party host-only cookie).
- **Path scoping verified in Chrome:** Chrome attached `Cookie: refreshToken=...` on `GET /api/v1/auth/me`, `POST /api/v1/auth/refresh`, and `POST /api/v1/auth/logout`, and omitted it on `GET /api/v1/dashboard/overview` (confirming `Path=/api/v1/auth` isolation).
- **Rotation & revocation verified:**
  - Login issued `jti: e749d583-7ad9-4f73-b2b9-63689e57752a`.
  - Reload #1 sent `e749d583...` and rotated to `jti: 2e460627-e89c-4243-873c-b36261fca03f`.
  - Reload #2 sent `2e460627...` and rotated to `jti: 1f7967e7-d2b4-4e24-a39f-3bf88d3444e0`.
  - Logout sent `1f7967e7...`, revoked the session server-side, and cleared the cookie (`Expires=Thu, 01 Jan 1970 00:00:00 GMT`).
  - Replaying either the logged-out cookie or an earlier rotated cookie via `POST https://ainetwork.vercel.app/api/v1/auth/refresh` returned **`401 UNAUTHORIZED`**.

---

## 6. Automated Test Results

All checks executed locally before commit and push:

| Suite / Command | Result | Details |
| --- | --- | --- |
| `npm run check:backend` | **PASS** | Syntax check passed for **90 backend JavaScript files** (`0` `.ts` files). |
| `npm test --workspace=@social-agents/backend` | **PASS** | **18 test files passed (18), 100 tests passed (100)** — includes new `tests/proxy-cookie-auth.test.js` + full auth, conversations, Socket.IO, and Phase 7 security suites. |
| `npm test --workspace=@social-agents/frontend` | **PASS** | **8 test files passed (8), 41 tests passed (41)** — includes new `tests/proxy-auth-stabilization.test.tsx` (5 tests covering proxy login/refresh/logout, 3 consecutive reloads, expired token silent refresh, revoked refresh, error forwarding, `vercel.json`, and Socket.IO URL resolution) + existing `auth.test.tsx` & `phase5-socket.test.ts`. |
| `npm run typecheck --workspace=@social-agents/frontend` | **PASS** | `tsc -p tsconfig.app.json --noEmit && tsc -p tsconfig.node.json --noEmit` — **0 errors**. |
| `npm run build --workspace=@social-agents/frontend` | **PASS** | Vite v6.4.6 production build succeeded (`1817` modules transformed, built in `3.75s`, **0 errors**). |

---

## 7. Production Deployment Details

- **Git Commit:** `d6ee5fc68ea4ede3bd5e6e8045b5120b8f9bf796` (`fix: stabilize production auth via same-origin Vercel API proxy`, 7 files changed, `+837 / -28`).
- **GitHub Push:** Standard fast-forward push (`2f46bfe..d6ee5fc main -> main`), verified via `git ls-remote origin refs/heads/main`.
- **Vercel Deployment (`https://ainetwork.vercel.app`):**
  - Live HTML confirmed serving new bundle `/assets/index-CK1LkwiF.js` containing same-origin proxy logic and direct Render Socket.IO target.
  - `GET https://ainetwork.vercel.app/api/v1/health?strict=true` returned **`200 OK`** (`application/json`, `service: "social-network-agents-backend"`, `environment: "production"`, `database.status: "connected"`, `pgvectorEnabled: true`).
- **Backend Deployment (`https://social-network-agent.onrender.com`):**
  - No backend runtime changes were required; existing Render production deployment remained healthy (`uptimeSeconds: 92` during probe) and compatible with Vercel same-origin proxying.
- **Direct Socket.IO & Revoked-Token Live Verification:**
  - Logged in via `POST https://ainetwork.vercel.app/api/v1/auth/login` (`200`), rotated twice via `POST https://ainetwork.vercel.app/api/v1/auth/refresh` (`200`, `rotated: true`), connected `socket.io-client` directly to `https://social-network-agent.onrender.com` with `Origin: https://ainetwork.vercel.app` using the proxied JWT → **`connected: true`**, **`transport: "websocket"`**, room authorization cleanly enforced (`ok: false`, `NOT_FOUND`).
  - Logged out via `POST https://ainetwork.vercel.app/api/v1/auth/logout` (`200`), then verified both the logged-out cookie and earlier rotated cookie returned **`401`** on replay.

---

## 8. Actual Chrome Test Results

Executed in a clean isolated Chrome browser context against **`https://ainetwork.vercel.app`** using `bajaj.eval@assignment-test.local` (zero data created, modified, or deleted):

| Step | Verification Item | Observed URL / Status / Behavior | Result |
| --- | --- | --- | --- |
| 1 | Open `/login` | `POST https://ainetwork.vercel.app/api/v1/auth/refresh` → `401` (`same-origin`, `server: Vercel`). Clean render, **0 CORS errors**. | **PASS** |
| 2 | Sign in | `POST https://ainetwork.vercel.app/api/v1/auth/login` → **`200`** (`:authority: ainetwork.vercel.app`, `sec-fetch-site: same-origin`). First-party `HttpOnly; Secure; Path=/api/v1/auth` cookie stored under `ainetwork.vercel.app`. | **PASS** |
| 3 | Dashboard loads (`/`) | `GET /api/v1/auth/me` (`200`), `GET /api/v1/notifications/unread-count` (`200`), `GET /api/v1/dashboard/overview` (`200`) — all same-origin. Rendered `"Welcome back, Bajaj Auto Admin"` and stats. | **PASS** |
| 4 | Full browser reload #1 (`/`) | `POST https://ainetwork.vercel.app/api/v1/auth/refresh` → **`200`** (Chrome sent first-party cookie `jti: e749d583...`, rotated to `jti: 2e460627...`). Remained authenticated on Dashboard, **0 console errors**. | **PASS** |
| 5 | Full browser reload #2 (`/`) | `POST https://ainetwork.vercel.app/api/v1/auth/refresh` → **`200`** (Chrome sent rotated cookie `jti: 2e460627...`, rotated to `jti: 1f7967e7...`). Remained authenticated on Dashboard, **0 console errors**. | **PASS** |
| 6 | Navigate to Social Feed (`/feed`) | `GET https://ainetwork.vercel.app/api/v1/posts?limit=10&page=1` → **`200`**, 5 posts rendered, **0 CORS/console errors**. | **PASS** |
| 7 | Navigate to Agent Studio (`/agents`) | `GET https://ainetwork.vercel.app/api/v1/agents?limit=9&page=1` → **`200`**, 3 agents rendered, **0 CORS/console errors**. | **PASS** |
| 8 | Navigate to Conversations (`/conversations`) | `GET https://ainetwork.vercel.app/api/v1/conversations?limit=10&page=1` → **`200`**, All Conversations & Consent Inbox rendered cleanly, **0 CORS/console errors**. *(Socket.IO connects when opening an individual `/conversations/:id` room; live direct-to-Render WebSocket connection verified in Section 7.)* | **PASS** |
| 9 | Sign out | `POST https://ainetwork.vercel.app/api/v1/auth/logout` → **`200`** (`same-origin`), cleared cookie (`Expires=Thu, 01 Jan 1970`), redirected to `/login` with `"Signed out"` toast, **0 CORS/console errors**. | **PASS** |
| 10 | Reload after logout + direct `/` check | `POST https://ainetwork.vercel.app/api/v1/auth/refresh` → **`401`** (no cookie sent), stayed on `/login` and redirected `/` → `/login`. **0 CORS errors**. | **PASS** |

- **REST calls to `onrender.com`:** `0` (100% same-origin `ainetwork.vercel.app/api/v1/...`).
- **CORS errors:** `0`.
- **Unexpected console errors:** `0`.

---

## 9. Remaining Issues

1. **Optional Cleanup of Vercel & Render Environment Variables (Recommended Hygiene):**
   - Because `frontend/.env.production` and `api-client.ts` now enforce `/api/v1` on `*.vercel.app`, the fix is already live without manual intervention. As housekeeping, you can update `VITE_API_BASE_URL` in Vercel Project Settings to `/api/v1` (or remove it so `frontend/.env.production` is the single source of truth) and optionally set `COOKIE_SAME_SITE=lax` on Render since REST auth cookies are now strictly first-party (`same-origin`).
2. **Chrome DevTools `evaluate_script` Policy Note:**
   - Direct JS inspection of `window.localStorage` / `window.sessionStorage` inside the Chrome subagent was blocked by a local MCP tool permission rule; zero web-storage token persistence was verified via automated frontend tests (`window.localStorage.length === 0`, `window.sessionStorage.length === 0`) and confirmed behaviorally in Chrome (post-logout reload and clean context immediately redirected to `/login`).
3. **Carried-over non-Stage-1 items (for Stage 2 if desired):**
   - `POST /api/v1/posts` high-fanout latency / 5s Prisma transaction timeout under cold Render free-tier load (previously noted in `DEPLOYMENT_COMPLETION_REPORT.md`).
   - Minor DevTools accessibility warning for filter inputs missing `id`/`name` attributes.

---

## Stage 1 Acceptance Criteria Sign-Off

- [x] Production login succeeds (`POST https://ainetwork.vercel.app/api/v1/auth/login` → `200`)
- [x] Full-page reload preserves authentication (Reload #1 → `200`, stays on Dashboard)
- [x] Multiple reloads preserve authentication (Reload #2 → `200`, stays on Dashboard)
- [x] Refresh-token rotation works (3 distinct `jti` tokens verified in Chrome + old rotated token replay returns `401`)
- [x] Logout invalidates the session (`POST /api/v1/auth/logout` → `200`, cookie cleared)
- [x] Revoked refresh tokens are rejected (`401` on post-logout reload and direct cookie replay)
- [x] Socket.IO continues working (direct WebSocket to Render verified with proxied JWT + room authorization)
- [x] No browser CORS errors occur (`0` CORS errors across the entire Chrome session)
