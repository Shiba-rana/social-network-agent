# AINetwork — Local CORS & Authentication Debug Report

**Date:** 2026-12-13  
**Environment:** Local development (`http://localhost:5173` → `http://localhost:4000`)  
**Status:** RESOLVED & VERIFIED (Live HTTP + Automated Suites + Real Browser)

---

## 1. Root Cause

Two misconfigurations in the local gitignored `backend/.env` caused every browser request from `http://localhost:5173` to `http://localhost:4000` to fail CORS preflight and break local cookie-based session refresh:

1. **Primary Root Cause — `CORS_ORIGIN` omitted the local frontend origin:**
   - Local `backend/.env` contained `CORS_ORIGIN="https://ainetwork.vercel.app "` (production Vercel URL only, plus a trailing space) instead of allowing `http://localhost:5173`.
   - When the browser sent preflight requests (`OPTIONS /api/v1/auth/refresh` on page load and `OPTIONS /api/v1/auth/login` on form submit) with `Origin: http://localhost:5173`, Express `cors()` in `backend/src/app.js` rejected the origin with HTTP `403` (`Origin not allowed by CORS policy`) and omitted `Access-Control-Allow-Origin`.
   - Chrome blocked the requests with `net::ERR_FAILED`, which `frontend/src/lib/api-client.ts` caught as a network error and displayed as `"Unable to reach the backend server. Please verify the API is running."`.

2. **Secondary Root Cause — Production cookie settings active on plain HTTP localhost:**
   - Local `backend/.env` also had `NODE_ENV=production` and `COOKIE_SAME_SITE=none`.
   - `getRefreshCookieOptions()` in `backend/src/utils/cookies.js` derives `secure: env.NODE_ENV === 'production' || env.COOKIE_SAME_SITE === 'none'`, causing `Set-Cookie` to attach `Secure; SameSite=None` over plain `http://localhost:4000`.
   - Switching local `backend/.env` to `NODE_ENV=development` and `COOKIE_SAME_SITE=lax` ensures reliable HTTP-only refresh cookie persistence on `http://localhost` without weakening production deployment settings (`render.yaml` and Render dashboard remain `NODE_ENV=production` and `COOKIE_SAME_SITE=none`).

3. **Additional Middleware Hardening Identified:**
   - `parseAllowedOrigins()` in `backend/src/app.js` trimmed whitespace but did not strip trailing slashes (e.g. `http://localhost:5173/`).
   - `corsOptions` did not explicitly include `Accept` in `allowedHeaders` or set `optionsSuccessStatus: 204`.

4. **Frontend API Client Audit Result (No Bug Found):**
   - `frontend/src/lib/api-client.ts` correctly targets `http://localhost:4000/api/v1` in development, sends `credentials: 'include'` on auth/refresh requests, uses a single-flight `refreshAccessToken()` promise to prevent duplicate refresh requests or infinite loops, and routes login/refresh/me/logout to the exact backend paths (`/api/v1/auth/*`). No frontend source edits were required.

---

## 2. Files Modified

| File | Scope | Tracked in Git |
| --- | --- | --- |
| `backend/.env` | Local development environment (`NODE_ENV`, `CORS_ORIGIN`, `COOKIE_SAME_SITE` only; secrets untouched) | No (`.gitignore`) |
| `backend/src/app.js` | Hardened `parseAllowedOrigins()` and Express `cors()` options | Yes |
| `backend/tests/phase2-1-express-foundation.test.js` | Added CORS preflight regression test for `/api/v1/auth/login` & `/api/v1/auth/refresh` | Yes |

*(No frontend files, no Prisma schema/migrations, no production `render.yaml` settings, and no AI engine files were modified.)*

---

## 3. Exact Changes Made

### A. `backend/.env` (Local Development Only — Secrets Omitted)

Updated non-secret local runtime settings while preserving the production Vercel origin in the allowlist and leaving all credentials/secrets untouched:

```env
NODE_ENV=development
CORS_ORIGIN=http://localhost:5173,https://ainetwork.vercel.app
COOKIE_SAME_SITE=lax
```

- Exact origin allowlist (no wildcard `*` with `credentials: true`).
- Production deployment on Render continues to use `NODE_ENV=production` and `COOKIE_SAME_SITE=none` as configured in `render.yaml` and Render Dashboard.

### B. `backend/src/app.js` (Lines 45–93)

- Normalized configured origins and incoming `Origin` headers by trimming whitespace and stripping trailing slashes (`.trim().replace(/\/+$/, '')`).
- Confirmed CORS middleware executes immediately after `helmet()` and before body parsers and all `/api/v1/*` routes.
- Explicitly set:
  - `credentials: true`
  - `methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']`
  - `allowedHeaders: ['Content-Type', 'Authorization', 'Accept']`
  - `optionsSuccessStatus: 204`
- Preserved `ForbiddenError('Origin not allowed by CORS policy')` (`403`) for any origin outside the allowlist.

### C. `backend/tests/phase2-1-express-foundation.test.js` (Lines 144–179)

- Added automated Vitest/Supertest test verifying `OPTIONS` preflight on both `/api/v1/auth/login` and `/api/v1/auth/refresh`:
  - Returns `204` with exact `Access-Control-Allow-Origin`, `Access-Control-Allow-Credentials: true`, `Access-Control-Allow-Methods` (`POST`, `OPTIONS`), and `Access-Control-Allow-Headers` (`Content-Type`, `Authorization`) for both `http://localhost:5173` and `https://ainetwork.vercel.app` (including trailing-slash/whitespace normalization).
  - Rejects `https://untrusted.example.com` with `403` and no `Access-Control-Allow-Origin` header.

---

## 4. Backend Startup Result

- **Backend process:** Running on `http://localhost:4000` (`node --watch src/server.js`, PID `17568`), automatically reloaded cleanly with the updated `backend/.env` and `backend/src/app.js`.
- **Health endpoint check:** `GET http://localhost:4000/api/v1/health` with `Origin: http://localhost:5173`
  - HTTP Status: **`200 OK`**
  - Environment: `development`
  - Database: `connected` (Neon PostgreSQL + `pgvector` verified)
  - Response headers: `Access-Control-Allow-Origin: http://localhost:5173`, `Access-Control-Allow-Credentials: true`
- **Syntax & pure-JS check (`npm run check:backend`):**
  - `Syntax check passed for 89 backend JavaScript files.` (`0` `.ts` files in `backend/`).

---

## 5. CORS Preflight Results

### Before Fix (Reproduced Live on Port 4000)
| Request | Origin | Status | `Access-Control-Allow-Origin` | Result |
| --- | --- | --- | --- | --- |
| `OPTIONS /api/v1/auth/login` | `http://localhost:5173` | `403` | *(missing)* | Blocked (`FORBIDDEN: Origin not allowed by CORS policy`) |

### After Fix (Measured Live on Port 4000)
| Request | Origin | Status | `Access-Control-Allow-Origin` | `Access-Control-Allow-Credentials` | `Access-Control-Allow-Methods` | `Access-Control-Allow-Headers` |
| --- | --- | --- | --- | --- | --- | --- |
| `OPTIONS /api/v1/auth/login` | `http://localhost:5173` | `204` | `http://localhost:5173` | `true` | `GET,POST,PUT,PATCH,DELETE,OPTIONS` | `Content-Type,Authorization,Accept` |
| `OPTIONS /api/v1/auth/refresh` | `http://localhost:5173` | `204` | `http://localhost:5173` | `true` | `GET,POST,PUT,PATCH,DELETE,OPTIONS` | `Content-Type,Authorization,Accept` |
| `OPTIONS /api/v1/auth/login` | `https://evil.example.com` | `403` | *(missing)* | *(missing)* | *(rejected)* | *(rejected)* |

---

## 6. Authentication Test Results

### A. Live HTTP End-to-End Verification (`http://localhost:4000`, `Origin: http://localhost:5173`)
Verified using isolated test account `bajaj.eval@assignment-test.local` (created via `POST /api/v1/auth/register` without modifying any existing Neon records):

1. **Invalid credentials (`POST /api/v1/auth/login`)**: `401 UNAUTHORIZED` (`Invalid email or password`), valid CORS headers returned.
2. **Valid login (`POST /api/v1/auth/login`)**: `200 OK`, returned `accessToken` + `Set-Cookie: refreshToken=...; HttpOnly; SameSite=Lax; Path=/api/v1/auth`, `Access-Control-Allow-Origin: http://localhost:5173`, `Access-Control-Allow-Credentials: true`.
3. **Refresh token rotation (`POST /api/v1/auth/refresh`)**: `200 OK`, accepted HTTP-only cookie, issued rotated `accessToken` and rotated `HttpOnly` refresh cookie.
4. **Authenticated profile (`GET /api/v1/auth/me`)**: `200 OK`, returned operator profile (`bajaj.eval@assignment-test.local`) and associated company (`Bajaj Auto`).
5. **Logout (`POST /api/v1/auth/logout`)**: `200 OK` (`Logged out successfully`), cleared refresh cookie.
6. **Post-logout refresh replay (`POST /api/v1/auth/refresh`)**: `401 UNAUTHORIZED` (`Invalid or expired refresh token`), confirming server-side session revocation.

### B. Automated Backend Test Suite (`npm test --workspace=@social-agents/backend`)
- **Result:** **17 test files passed (17), 98 tests passed (98)** — Duration `6.77s`.
- Includes the new CORS preflight test in `tests/phase2-1-express-foundation.test.js`, full auth/session security suite (`tests/phase2-3-auth.test.js`), Socket.IO CORS/authz suite (`tests/phase5-socket.test.js`), and Phase 7 security regression suite (`tests/phase7-security-regression.test.js`).

---

## 7. Frontend Build and Test Results

- **Frontend unit/integration suite (`npm test --workspace=@social-agents/frontend`):**
  - **7 test files passed (7), 36 tests passed (36)** — Duration `7.28s`.
  - Includes `tests/auth.test.tsx` (6 tests: registration, login, session restore on reload, logout revocation, protected routes) and `tests/dashboard.test.tsx` (8 tests).
- **TypeScript typecheck (`npm run typecheck --workspace=@social-agents/frontend`):**
  - Passed with **0 errors** (`tsc -p tsconfig.app.json --noEmit && tsc -p tsconfig.node.json --noEmit`).
- **Production build (`npm run build --workspace=@social-agents/frontend`):**
  - Passed cleanly (`vite v6.4.6`, 1817 modules transformed, built in `3.64s`, 0 errors).

---

## 8. Actual Browser Verification Results

Executed in a real isolated Chrome browser context against `http://localhost:5173` → `http://localhost:4000` (all 5 checks **PASSED** with **0 CORS errors**):

| Step | Action | Observed Network / Status | UI & Console Outcome | Status |
| --- | --- | --- | --- | --- |
| 1 | Open `http://localhost:5173/login` | `OPTIONS /api/v1/auth/refresh` → `204`; `POST /api/v1/auth/refresh` → `401` with `ACAO: http://localhost:5173` & `ACAC: true` | Login page rendered cleanly (`Sign in to AINetwork`). **0 CORS errors**, no `net::ERR_FAILED`, no unreachable-backend banner. | **PASS** |
| 2 | Submit invalid password (`bajaj.eval@assignment-test.local` / `WrongPass999!`) | `OPTIONS /api/v1/auth/login` → `204`; `POST /api/v1/auth/login` → `401` | Alert displayed `"Invalid email or password"`. **0 CORS errors**. | **PASS** |
| 3 | Submit valid credentials (`bajaj.eval@assignment-test.local` / `DemoPass123!`) | `OPTIONS /api/v1/auth/login` → `204`; `POST /api/v1/auth/login` → `200` (`Set-Cookie: HttpOnly; SameSite=Lax; Path=/api/v1/auth`); `GET /api/v1/auth/me` → `200`; `GET /api/v1/notifications/unread-count` → `200`; `GET /api/v1/dashboard/overview` → `200` | Navigated to `http://localhost:5173/` and rendered authenticated Dashboard (`Welcome back, Bajaj Auto Admin`, `Companies: 1`, `Network Posts: 5`). **0 CORS errors**. | **PASS** |
| 4 | Full page reload on Dashboard (`/`) | `OPTIONS /api/v1/auth/refresh` → `204`; `POST /api/v1/auth/refresh` → `200` (browser sent `Cookie: refreshToken=...`, backend rotated cookie); `GET /api/v1/auth/me` → `200`; `GET /api/v1/dashboard/overview` → `304` | Session restored seamlessly; remained on Dashboard without redirect to `/login`. **0 console errors, 0 CORS errors**. | **PASS** |
| 5 | Click **Sign out** & reload `/login` | `OPTIONS /api/v1/auth/logout` → `204`; `POST /api/v1/auth/logout` → `200` (cleared `refreshToken` cookie); reload `POST /api/v1/auth/refresh` → `401` | Redirected to `/login` with toast `"Signed out — Your session has been closed."`; reload remained logged out. **0 CORS errors**. | **PASS** |

---

## 9. Remaining Issues

- **None blocking authentication or CORS.**
- **Minor non-blocking dev observation:** In Vite development mode (`React.StrictMode`), an initial `GET /api/v1/dashboard/overview` request on mount can be aborted (`net::ERR_ABORTED`) by React's StrictMode double-mount cleanup `AbortController`, immediately followed by a successful `200`/`304` fetch. This is expected dev-only `StrictMode` behavior and does not occur in production builds.
- **Deployment reminder:** Verify that the live Render web service environment has `CORS_ORIGIN=https://ainetwork.vercel.app`, `NODE_ENV=production`, and `COOKIE_SAME_SITE=none` (matching `render.yaml`) whenever deploying backend updates.
