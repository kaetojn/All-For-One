# Going Public, Phase 1 (Web) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the single-owner web app into a free public app: open accounts (email/password with emailed reset, Sign in with Apple, deletion), a full tracker with no AI, AI only through the user's own Claude connector or their own API key in the browser, and no owner-paid AI.

**Architecture:** One Cloudflare Worker (`worker/`) serves `public/`, the JSON API, OAuth and `/mcp`. New server modules: `worker/email.js` (sending), `worker/apple.js` (Sign in with Apple), `worker/account.js` (deletion). The client (`public/app.js`, no build step) gates AI sections on a `claude.connected` flag from `/api/state` and on a browser-stored key; instant photo estimates move to `public/estimate.js`, which calls Anthropic from the browser.

**Tech Stack:** Cloudflare Workers, D1 (SQLite), R2, WebCrypto, `node:test` with `test/d1.js` (Node SQLite), vanilla JS modules, Resend HTTP API for email.

**Spec:** `docs/superpowers/specs/2026-12-17-public-phase-1-design.md`

## Global Constraints

- No new npm dependencies; no build step. Server crypto uses WebCrypto only.
- Schema changes are new arrays appended to `MIGRATIONS` in `worker/schema.js`; never edit an earlier one.
- Every query on user data is scoped by `user_id`.
- Contact email in user-facing copy: `manlikewe@gmail.com`.
- Copy voice: plain, short, encouraging (see `PRODUCT.md` Brand Commitments). Error messages say what to do next.
- New secrets (all optional; features degrade when unset): `RESEND_API_KEY`, `EMAIL_FROM`, `APPLE_SERVICES_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`. The server must not read `ANTHROPIC_API_KEY` anywhere.
- Anthropic model for browser estimates: `claude-sonnet-5-5`.
- Work on a branch `public-phase-1` cut from `main`.
- Known pre-existing failure: `tracking: weight, measurements...` at `test/app.test.js:123` (`h.weights.length` 1 vs 2). It fails on `main` before any change; leave it unless a task touches history. Every other test must pass after each task.
- Bump `SHELL` in `public/sw.js` (`shell-v3` → `shell-v4`) in the first task that changes `public/`, and add any new `public/*.js` file to its `FILES`.

## Review Focus

1. **A returning Apple user whose ID token carries no email** must land in their existing account (found by Apple `sub`), not get a new one. Test in Task 5.
2. **A session cookie issued before a password reset** must stop working after the reset. Test in Task 4.
3. **After Disconnect Claude**, a connector access token Claude still holds must be refused at `/mcp`. Test in Task 3.
4. **Forgot-password for an unknown email** must look identical to a known one (same status and body). Test in Task 4.
5. **A rejected or rate-limited browser API key** must show a clear message and save nothing; and the server must refuse malformed or oversized estimates posted by a browser. Server test in Task 2; browser check in Task 9.

---

### Task 1: Open sign-up and keep users apart

**Files:**
- Modify: `worker/auth.js`, `worker/index.js`, `worker/meals.js`, `worker/mcp.js` (prices tool call sites), `worker/schema.js`
- Test: `test/app.test.js`

**Interfaces:**
- Produces: `signUp(db, email, password) -> {id, email}` with no owner lock; duplicate email throws `HttpError(409, 'An account with this email already exists. Sign in instead.')`.
- Produces: `setPrices(db, uid, input)` and `getPrices(db, uid, chain)` read and write only that user's rows.
- Produces: signed-out `/api/state` returns `{ signed_in: false }` (no `can_sign_up`).

- [ ] **Step 1: Replace the test `the first account claims the app and sign-up then closes`** with `anyone can sign up; a taken email is refused`: two different emails both get 201; the first email again (any case, e.g. `ME@example.com`) gets 409; signed-out `/api/state` has no `can_sign_up` key.
- [ ] **Step 2: Add test `two users never see each other's data`**: user A logs a weight, a day log, uploads a body photo (fake `PHOTOS` as in the photos test), and gets prices via `meals.setPrices(env.DB, uidA, { chain: 'Metro', prices: [{ item: 'eggs', price: 4 }] })` with both users' profile `store` set to `Metro`. Signed in as B: `state.latest.weight` is null, `/api/history?days=30` has empty `weights` and `days`, `/api/photos` is `[]`, `/api/food` has `prices.items === 0`.
- [ ] **Step 3: Run `node --test`**; expect both new tests to FAIL (403 on second sign-up; B sees A's prices).
- [ ] **Step 4: Implement.** Remove the `userCount` check from `signUp` and look up the email first for the 409. Drop `can_sign_up` from `/api/state`. Append migration: create `user_prices (user_id TEXT NOT NULL, chain TEXT NOT NULL, item TEXT NOT NULL, unit TEXT, price REAL NOT NULL, as_of TEXT NOT NULL, PRIMARY KEY (user_id, chain, item))`, copy existing `prices` rows to the earliest-created user (only if a user exists), drop `prices`. Point `setPrices`, `getPrices`, `foodState` and the MCP price tools at `user_prices` with `uid`. Delete `userCount` if nothing else uses it.
- [ ] **Step 5: Run `node --test`**; expect PASS (except the known failure).
- [ ] **Step 6: Commit** `git commit -m "Open sign-up to anyone and keep store prices per user"`

### Task 2: Retire owner-paid AI and the Shortcut sync

**Files:**
- Modify: `worker/photos.js`, `worker/index.js`, `worker/coach.js`, `worker/schema.js`
- Test: `test/app.test.js`

**Interfaces:**
- Produces: `upload(db, env, uid, request)` always stores the photo in R2 and returns a row with `estimate: null`.
- Produces: `saveAppEstimate(db, uid, { kind, pose, estimate }) -> photoView` creating a row with `object_key = ''`, `estimated_by = 'app'`.
- Produces: `checkEstimate(kind, estimate) -> void` throws `HttpError(400, 'That estimate could not be saved.')` unless it is `{ unclear: true, notes?: string }`, or for `body` numbers `3 <= body_fat_low <= body_fat_high <= 60` with optional string `notes`, or for `meal` a non-empty string `name`, `0 <= kcal <= 5000`, `0 <= protein_g <= 500`, optional `items` (array of strings) and `confidence` in `low|medium|high`; and its JSON is at most 2000 characters.
- Produces: route `POST /api/photos/estimate` (JSON body) → 201 photo view. `/api/state` no longer has `photo_ai`.
- Removed: `estimate()`, `PROMPTS` (they move to the browser in Task 9; copy them before deleting), `/api/health/ingest`, `/api/sync-key`, `coach.healthIngest`, `coach.newSyncKey`. `GET /api/health` and the `health_days` table stay for phase 2.

- [ ] **Step 1: Update the photos test** (`photos: stored privately...`): remove `ANTHROPIC_API_KEY` from its env; an upload with no AI is stored (`url` not null, `estimate` null). Add: `POST /api/photos/estimate` with `{ kind: 'meal', estimate: { name: 'Oats', kcal: 350, protein_g: 12, confidence: 'medium' } }` → 201, `url` null, `estimated_by === 'app'`; `{ kind: 'meal', estimate: { kcal: 'lots' } }` → 400; a body estimate with `body_fat_low: 30, body_fat_high: 20` → 400; a meal estimate whose `items` make the JSON over 2000 characters → 400; user B cannot see A's estimate row.
- [ ] **Step 2: Replace `apple health sync: key, ingest...`** with `the Shortcut sync is gone`: signed in, `POST /api/health/ingest` → 404 and `POST /api/sync-key` → 404; `GET /api/health` → 200.
- [ ] **Step 3: Run `node --test`**; expect FAIL.
- [ ] **Step 4: Implement** per Interfaces. Save the two prompt strings in a scratch note for Task 9. Append migration `UPDATE profiles SET sync_key_hash = NULL`. Move `/api/health/ingest` out of the pre-auth block, and remove the routes. Update the header comment in `worker/index.js` (no API-key secret). Move the photo-storage line in `photos.js`'s header comment to describe: stored until Claude reads it, or never stored when the browser already estimated it.
- [ ] **Step 5: Run `node --test`**; expect PASS. Run `grep -rn ANTHROPIC_API_KEY worker/`: expect no output.
- [ ] **Step 6: Commit** `git commit -m "Stop calling Anthropic from the server and remove the Shortcut sync"`

### Task 3: Claude connection state and Disconnect

**Files:**
- Modify: `worker/oauth.js`, `worker/index.js`
- Test: `test/app.test.js`

**Interfaces:**
- Produces: `connectorStatus(db, uid) -> Promise<{ connected: boolean }>`: true when the user has an unexpired `oauth_tokens` row of kind `refresh`.
- Produces: `disconnect(db, uid) -> Promise<void>` deletes all of the user's `oauth_tokens` and `oauth_codes`.
- Produces: signed-in `/api/state` includes `claude: { connected }`; route `POST /api/claude/disconnect` → `{ claude: { connected: false } }`.

- [ ] **Step 1: Extend `claude connector: discovery, sign-in, tokens and tools`**: `state.claude.connected` is false before the token exchange and true after; after `POST /api/claude/disconnect`, state says false, and a `tools/list` call to `/mcp` with the previously issued access token returns 401.
- [ ] **Step 2: Run `node --test`**; expect FAIL.
- [ ] **Step 3: Implement** per Interfaces.
- [ ] **Step 4: Run `node --test`**; expect PASS.
- [ ] **Step 5: Commit** `git commit -m "Report whether Claude is connected and let users disconnect it"`

### Task 4: Password reset by email

**Files:**
- Create: `worker/email.js`
- Modify: `worker/auth.js`, `worker/index.js`, `worker/schema.js`
- Test: `test/app.test.js`

**Interfaces:**
- Produces: `mailer(env) -> { send({ to, subject, text }): Promise<void> }`. Returns `env.MAILER` when set (tests); else, with `env.RESEND_API_KEY`, POSTs `https://api.resend.com/emails` (`Authorization: Bearer <key>`, JSON `{ from: env.EMAIL_FROM, to, subject, text }`), throwing on a non-2xx; else logs `to`, `subject` and `text` with `console.log` (local preview).
- Produces: `requestReset(db, env, email, origin) -> Promise<void>`: never reveals whether the email exists. Sends only when a user with that email has a non-empty `pass_hash` and fewer than 3 resets were created for them in the last hour. Token: `randomToken()`, stored as `sha256`, valid 1 hour. Email subject `Reset your All For One password`; body contains `${origin}/?reset=${token}` and says the link lasts an hour and can be ignored if they didn't ask.
- Produces: `resetPassword(db, token, password) -> Promise<{ id, email }>`: refuses an unknown, used or expired token with `HttpError(400, 'This reset link has expired or was already used. Ask for a new one.')`; password rule as sign-up (10+ chars, same message); sets new hash and salt, `pass_changed_at = Date.now()`, marks the token used.
- Changes: `sessionCookie` adds `iat: Date.now()` to the payload; `sessionUser` returns null when `(data.iat || 0) < user.pass_changed_at`.
- Produces: routes `POST /api/password/forgot { email }` → always `200 { ok: true }`; `POST /api/password/reset { token, password }` → `200 { user }` with a fresh session cookie.
- Migration: `password_resets (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER)` and `ALTER TABLE users ADD COLUMN pass_changed_at INTEGER NOT NULL DEFAULT 0`.

- [ ] **Step 1: Write test `password reset by email`** with `env.MAILER = { sent: [], async send(m) { this.sent.push(m); } }`:
  - forgot for `nobody@example.com` and for the real email both return status 200 and identical bodies; only one message is sent, to the real email, and its `text` matches `/\/\?reset=([\w-]+)/`.
  - Keep the pre-reset cookie; reset with the token and a new password → 200. The old cookie now gets `signed_in: false` from `/api/state`; the old password → 401 at login; the new one → 200.
  - The same token again → 400. A second token with `expires_at` set in the past (via `env.DB`) → 400.
  - Four forgot requests in a row send at most three emails in total for that hour.
- [ ] **Step 2: Run `node --test`**; expect FAIL.
- [ ] **Step 3: Implement** `worker/email.js`, then the auth functions, migration and routes.
- [ ] **Step 4: Run `node --test`**; expect PASS.
- [ ] **Step 5: Commit** `git commit -m "Let people reset a forgotten password by email"`

### Task 5: Sign in with Apple (web)

**Files:**
- Create: `worker/apple.js`
- Modify: `worker/index.js`, `worker/oauth.js` (consent page), `worker/schema.js`
- Test: `test/apple.test.js`

**Interfaces:**
- Consumes: `sessionCookie`, `newId`, `randomToken`, `sha256` from `worker/auth.js`.
- Produces: `appleEnabled(env) -> boolean` (all four `APPLE_*` secrets set). `/api/state` includes `apple: appleEnabled(env)` both signed in and signed out.
- Produces: `startUrl(db, env, origin, returnTo) -> Promise<string>`: stores a state (hashed), a nonce and a safe `returnTo` (must start with `/` and not `//`, else `/`) for 10 minutes; returns `https://appleid.apple.com/auth/authorize?response_type=code&response_mode=form_post&scope=name%20email&client_id=<APPLE_SERVICES_ID>&redirect_uri=<origin>/auth/apple/callback&state=<state>&nonce=<sha256(nonce)>`.
- Produces: `callback(db, env, form, origin, send = fetch) -> Promise<{ user: { id, email }, returnTo }>`: single-use state; exchanges `code` at `https://appleid.apple.com/auth/token` with an ES256 client-secret JWT (header `kid` = `APPLE_KEY_ID`; claims `iss` team id, `sub` services id, `aud` `https://appleid.apple.com`, `iat`, `exp` = iat + 300; key = PKCS8 from `APPLE_PRIVATE_KEY`); verifies the returned `id_token` (RS256, key from `https://appleid.apple.com/auth/keys` by `kid`; `iss` `https://appleid.apple.com`; `aud` = services id; `exp` in the future; `nonce` = `sha256(nonce)`). Account choice: existing `apple_accounts.sub` → that user; else verified email (`email_verified` true or `'true'`) of an existing user → link; else unused email → new user with `pass_hash = ''`, `salt = ''` and a `profiles` row; else (email taken but unverified, or no email at all with no match) → throw `HttpError(409, 'apple_email_taken')`. Stores Apple's `refresh_token`.
- Produces: `revoke(env, refreshToken, send = fetch) -> Promise<void>` POSTs `https://appleid.apple.com/auth/revoke` (`token_type_hint=refresh_token`).
- Produces: routes, outside `/api` and added to `dynamic` in `worker/index.js`: `GET /auth/apple?return_to=` → 302 to `startUrl`; `POST /auth/apple/callback` (form-encoded) → 302 to `returnTo` with `Set-Cookie`, or on any error 302 to `/?auth_error=apple` (`/?auth_error=apple_email_taken` for that case). `index.js` passes `env.APPLE_FETCH || fetch` as `send`.
- Produces: `authorize(db, request, env)`; the consent page shows a "Continue with Apple" link to `/auth/apple?return_to=<this authorize path and query>` when `appleEnabled(env)`.
- Migration: `apple_accounts (sub TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE, refresh_token TEXT, created_at TEXT NOT NULL)` and `apple_states (state_hash TEXT PRIMARY KEY, nonce TEXT NOT NULL, return_to TEXT NOT NULL, expires_at INTEGER NOT NULL)`.

- [ ] **Step 1: Write `test/apple.test.js`.** Build the app like `test/app.test.js` does (copy its `app()` helper or export it from a new `test/helpers.js` and use it in both). Generate an RSA key pair (`crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })`, public key exported as JWK with `kid: 'k1'`) and an EC P-256 PKCS8 PEM for `APPLE_PRIVATE_KEY`. `env.APPLE_FETCH` answers `/auth/keys` with the JWKS and `/auth/token` with `{ id_token, refresh_token: 'r1' }`, where `id_token` is signed with the RSA key using claims the test chooses. Each case reads `state` and `nonce` out of the URL from `GET /auth/apple` (the nonce in the URL is already hashed; the token's `nonce` claim must equal it). Tests:
  - `a new Apple user gets an account and a session`: callback → 302 to `/`, cookie set, `/api/state` signed in with the Apple email.
  - `a returning Apple user without an email lands in the same account` (Review Focus 1).
  - `a verified Apple email links to the existing password account`: same user id as the password sign-up.
  - `an unverified email that is already taken is refused`: 302 to `/?auth_error=apple_email_taken`.
  - `a bad state, a wrong audience or an expired token is refused`: each → `/?auth_error=apple`; a state cannot be used twice.
  - `return_to stays on this site`: `return_to=//evil.example` ends at `/`.
- [ ] **Step 2: Run `node --test`**; expect FAIL.
- [ ] **Step 3: Implement `worker/apple.js`**, then the migration, routes and consent-page link.
- [ ] **Step 4: Run `node --test`**; expect PASS.
- [ ] **Step 5: Commit** `git commit -m "Add Sign in with Apple on the web"`

### Task 6: Account deletion

**Files:**
- Create: `worker/account.js`
- Modify: `worker/index.js`
- Test: `test/app.test.js`

**Interfaces:**
- Consumes: `revoke` from Task 5.
- Produces: `USER_TABLES: string[]`, every table with a `user_id` column.
- Produces: `deleteAccount(db, env, uid, send = fetch) -> Promise<void>`: revokes the Apple refresh token if any (a failure is logged, not fatal); deletes every R2 object under `${uid}/` (paging `env.PHOTOS.list({ prefix, cursor })`); deletes `workout_items` of the user's workouts, then rows in each `USER_TABLES` table, then the `users` row.
- Produces: route `POST /api/account/delete { confirm: 'DELETE' }` → `200 { ok: true }` with the clear-cookie header; any other `confirm` → `400 'Type DELETE to confirm.'`.

- [ ] **Step 1: Write test `every table that holds user data is covered by deletion`**: from `sqlite_master` and `PRAGMA table_info`, every table with a `user_id` column is in `USER_TABLES`.
- [ ] **Step 2: Write test `deleting an account removes everything of theirs and nothing of anyone else's`**: the fake `PHOTOS` gains `list({ prefix })`. User A has a weight, a day log, a finished workout, a stored photo, a connector token and prices; user B has a weight. `confirm: 'nope'` → 400. Deleting A: every `USER_TABLES` table and `workout_items` have no rows for A, no R2 key starts with A's id, A's old cookie gives `signed_in: false`, signing up again with A's email works, B's weight is still there.
- [ ] **Step 3: Run `node --test`**; expect FAIL.
- [ ] **Step 4: Implement** per Interfaces.
- [ ] **Step 5: Run `node --test`**; expect PASS.
- [ ] **Step 6: Commit** `git commit -m "Let people delete their account and everything in it"`

### Task 7: Sign-in, reset and deletion screens

**Files:**
- Modify: `public/app.js`, `public/styles.css` (only if a new style is needed), `public/sw.js`

**Interfaces:**
- Consumes: `/api/signup`, `/api/login`, `/api/password/forgot`, `/api/password/reset`, `/api/account/delete`, `state.data.apple`, `/auth/apple`.

- [ ] **Step 1: Rework `authScreen()`.** `state.authMode` is `'login' | 'signup' | 'forgot' | 'reset'`, default `'login'`; a link switches between sign in and create account. When `state.data.apple`, a full-width "Continue with Apple" link (`href="/auth/apple?return_to=/"`) sits above the form. "Forgot your password?" opens an email field; after submit the screen says "If an account uses that email, a reset link is on its way. It lasts an hour." On load, `?reset=<token>` opens the reset mode (new password, 10+ characters); success signs them in and `history.replaceState` drops the query. `?auth_error=apple` shows "Apple sign-in didn't finish. Try again."; `?auth_error=apple_email_taken` shows "That email already has an account. Sign in with your password, then try Apple again." The footer links to `/privacy.html` (Task 10 creates the page).
- [ ] **Step 2: Add "Delete account".** A row in the Settings "App" section opens a sub-screen. It says the account, data and photos are deleted for good and Claude loses access. The user types `DELETE`, then confirms with an `armed()` button, which POSTs and then calls `load()`.
- [ ] **Step 3: Bump `SHELL` to `shell-v4` in `public/sw.js`.**
- [ ] **Step 4: Verify in the preview** (`preview_start` name `all-for-one`). Create two accounts, sign out and in, run forgot → reset using the link the dev server logs (`preview_logs` search `reset=`), and delete an account. Check `read_console_messages` has no errors. Take a screenshot of the sign-in screen at mobile size.
- [ ] **Step 5: Commit** `git commit -m "Add sign-up, password reset, Apple sign-in and account deletion screens"`

### Task 8: Hide AI when Claude isn't connected

**Files:**
- Modify: `public/app.js`

**Interfaces:**
- Consumes: `state.data.claude.connected` (Task 3), `keyStore` from Task 9 for `ai().key`. Until Task 9 lands, `ai().key` is `false`.
- Produces: `ai() -> { connector: boolean, key: boolean }` and `anyAI() -> boolean` in `public/app.js`.

- [ ] **Step 1: Gate the Claude-made content on `ai().connector`.** `coachNote()` returns `''` when disconnected, which covers its four call sites. Hide all of these: the Coach review section on Today; on the Food tab, the meal-plan note, "This week's meals", Shopping, Store prices and the shopping setup row; and in Settings, the "Coach review" and "Shopping setup" rows. When disconnected, the Settings section "Coach and reminders" is called "Reminders" and its "Connect Claude" row stays. Target history keeps "set by your coach" (it is history, and the target stays in force per spec decision 8).
- [ ] **Step 2: Photos.** "Snap a meal" shows only when `anyAI()`. In `photosCard()`, when `!anyAI()`, the note reads "Saved privately so you can compare over time." and stored photos (rows with `url`) show as a `.gallery` of images with date and pose captions. With AI, the card keeps today's behaviour, and the note's "Results appear straight away" clause depends on `ai().key`.
- [ ] **Step 3: Rework the Settings "Connect Claude" screen.** When connected, it shows "Connected" with a "Disconnect Claude" `armed()` button that POSTs `/api/claude/disconnect`, then reloads state. When not connected, it shows the current steps, with step 2 reading "When asked, sign in to All For One (Apple or email and password)." The row's value says "Connected" or nothing.
- [ ] **Step 4: Remove the Apple Health row**, the `health` sub-screen, the `sync-key` action and `state.syncKey`.
- [ ] **Step 5: Verify in the preview.** A fresh account shows no coach notes, review, meal plan, shopping, prices, meal snap or Apple Health row, and the Food tab still shows calories. Connect through the OAuth flow, or for the preview, insert a refresh token by hand: the sections appear. Disconnect: they hide, and a target Claude set stays. Check the console for errors.
- [ ] **Step 6: Commit** `git commit -m "Hide Claude-made sections until Claude is connected"`

### Task 9: Bring-your-own API key in the browser

**Files:**
- Create: `public/estimate.js`
- Modify: `public/app.js`, `public/sw.js` (`FILES`), `worker/index.js`
- Test: `test/app.test.js`

**Interfaces:**
- Produces (`public/estimate.js`): `keyStore = { get(): string | null, set(key: string | null): void }`, backed by `localStorage` key `afo:anthropic-key` and silent when storage is unavailable.
- Produces: `estimatePhoto(key, kind, blob, context) -> Promise<object>`, using the two prompts removed in Task 2 verbatim, with `max_tokens: 400`, the model from Global Constraints, and the header `anthropic-dangerous-direct-browser-access: true`. It throws an `Error` with a user-facing message: 401/403 → "Anthropic didn't accept your API key. Check it in Settings."; 429 → "Your Anthropic account is busy or out of credit. Try again later."; other failures → "The photo couldn't be read. Nothing was saved."; an unparseable reply → the same message.
- Changes: `uploadPhoto(input)`. With a key, it shrinks the photo (existing code), calls `estimatePhoto`, then POSTs `/api/photos/estimate`; the photo itself never goes to the server. If the estimate fails, it shows the error toast and saves nothing. Without a key, the upload is unchanged.
- Produces: HTML responses from the Worker (`env.ASSETS` responses with an HTML content type) carry `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https://api.anthropic.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://appleid.apple.com` and `Referrer-Policy: no-referrer`.

- [ ] **Step 1: Write test `the app page carries a content security policy`.** Use `ASSETS` that returns `text/html`. `GET /` has a CSP whose `connect-src` includes `https://api.anthropic.com` and whose `script-src` is `'self'`, plus `Referrer-Policy: no-referrer`; a `text/css` asset has no CSP.
- [ ] **Step 2: Run `node --test`**; expect FAIL.
- [ ] **Step 3: Implement the headers in `worker/index.js`.** Replace the inline `onclick` in `app.js`'s offline fallback with a listener.
- [ ] **Step 4: Run `node --test`**; expect PASS.
- [ ] **Step 5: Implement `public/estimate.js` and the upload change.** Add a Settings > Connect Claude section, "Instant photo estimates", with a password-type field and Save and Remove buttons. Its note says: "Your own Anthropic API key, stored only in this browser. Photos are read straight away on your account; nothing is stored." `ai().key` now reads `keyStore.get()`. Add `/estimate.js` to `FILES` in `sw.js`.
- [ ] **Step 6: Verify in the preview** (Review Focus 5). With a made-up key such as `sk-ant-test-invalid`, snap a meal: the toast says the key wasn't accepted, and `/api/photos?kind=meal` stays empty. Remove the key: Snap a meal hides again for a fresh account. `read_console_messages` shows no CSP violations on the normal screens.
- [ ] **Step 7: Commit** `git commit -m "Let people use their own Anthropic key for instant photo estimates"`

### Task 10: Privacy page and shipping docs

**Files:**
- Create: `public/privacy.html`, `docs/shipping.md`
- Modify: `PRODUCT.md`, `README.md`, `public/app.js` (Settings link)

- [ ] **Step 1: Write `public/privacy.html`.** It is static, uses `styles.css`, and has no inline script. It covers what is stored (account, tracking data, photos until read or until the user deletes them); that AI runs only through the user's own Claude connector or their own API key, which stays in their browser; that there are no ads and no trackers; how to delete the account; and contact `manlikewe@gmail.com`. Link it from Settings > App.
- [ ] **Step 2: Write `docs/shipping.md`.** It covers:
  - The layout: `public/` (the web app), `worker/` (the server), and the planned `ios/` (a phase 2 native shell that reuses `public/` where useful).
  - The web app and the iOS app ship separately: the web app through the existing GitHub Actions deploy to Cloudflare Workers, iOS through Xcode and TestFlight to the App Store.
  - The rule that shared code lives in `public/` or `worker/` and `ios/` never forks it silently.
  - The secrets table: `RESEND_API_KEY`, `EMAIL_FROM`, and the four `APPLE_*` secrets, each with what happens when it's unset.
  - Apple setup: a Services ID with the return URL `<origin>/auth/apple/callback`, and a Sign in with Apple key.
  - The owner step `wrangler secret delete ANTHROPIC_API_KEY`.
- [ ] **Step 3: Update `PRODUCT.md`** (Users, Positioning and the photo line) and **`README.md`** to describe a public, multi-user app. Drop the single-owner and Shortcut wording.
- [ ] **Step 4: Run `node --test`**; expect PASS. Open `/privacy.html` in the preview to check that it renders.
- [ ] **Step 5: Commit** `git commit -m "Add a privacy page and document how web and iOS ship"`
