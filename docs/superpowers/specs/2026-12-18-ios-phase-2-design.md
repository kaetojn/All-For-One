# All For One on iPhone (phase 2): design

Decided with the owner on 2026-12-18. Follows phase 1 (`2026-12-17-public-phase-1-design.md`), which made the web app public and multi-user and said phase 2 would be an iOS shell in `ios/`.

## Intent

Put All For One on the App Store as a free iPhone app. The point is Apple Health: people get their Health numbers in the app without any effort, and their weigh-ins and workouts recorded elsewhere count. In every other way it is the same app as the website, and it stays in step with it.

## Goals

1. **Show Health data.** Today gets a Health card with steps, active calories and exercise minutes. Body gets a short history of the same three (last 14 days).
2. **Weigh-ins flow in.** Weights recorded in Apple Health (a smart scale, the Health app) land in the weight log, marked "from Apple Health". A weight the user typed by hand for the same day wins and is never overwritten by Health.
3. **Outside workouts count.** Workouts recorded in Apple Health by a Watch or another app, **walks included**, appear in history with type, minutes and calories, and count toward "workouts this week".
   - **Too short:** a workout under 10 minutes is ignored.
   - **No double counting:** an outside workout that overlaps in time with a session done in this app is the same workout. It is not counted again; its calories and minutes attach to that session.
   - **Its own stamp:** each counted outside workout gets a stamp naming the activity, for example "RUN · DEC 17", in the same style as the in-app stamp.
   - **The plan doesn't move:** outside workouts do not advance the workout plan. The plan's next day is still offered next.
4. **Reminders on the phone.** The user's two reminder times are scheduled as local notifications on the device. Logging for the day cancels that day's remaining reminder.
5. **Sign in with Apple** uses Apple's native button (`ASAuthorizationController`). Email and password sign-in stays.
6. **Your Anthropic API key lives in the iPhone Keychain,** not in web storage. The same rules as the web apply: it never reaches the server, and it is cleared on sign-out, account deletion, or when the app loads signed out.
7. **Passes App Review** (see Review requirements). TestFlight comes first.

## Non-goals

- iPad layout. The app is iPhone only for now.
- Android.
- Writing anything to Apple Health. The app only reads.
- Server-sent push notifications (APNs). Local reminders only. Server-sent can come later without undoing this.
- Health sync while the app is closed (background delivery). Sync happens when the app opens or comes to the foreground.
- Any change to what the website does. Health only arrives through the iPhone app; the website shows whatever has been synced.

## Anti-goals (it fails even if it works)

- It feels like a website in a frame: browser-style chrome, everyday links opening Safari, or a blank screen with no signal.
- The web app is forked. iOS-only copies of `public/` code drift from the website. Shared code changes go in `public/` or `worker/` so both get them (rule from `docs/shipping.md`).
- Health data is used for anything but showing it to the user and their own coaching, or Health permission is asked before the user chooses to connect Health.
- Users get double-counted workouts or lose a weight they typed.

## Constraints

- **Xcode 27.3** is installed, with iPhone simulators. The app is Swift; the minimum iOS version is the builder's call, as long as the APIs below are available.
- **The website has no build step and no dependencies,** and stays that way. The iOS project can use Apple frameworks only (WebKit, HealthKit, UserNotifications, AuthenticationServices, Security). No third-party packages.
- **The server is one Cloudflare Worker with D1.** Schema changes are appended to `MIGRATIONS` in `worker/schema.js`. Every query on user data is scoped by `user_id`. Tests use `node --test` with the fake D1 in `test/d1.js`. The deploy runs the tests first.
- **The pages run under a strict CSP** (`script-src 'self'`, `connect-src 'self' https://api.anthropic.com`). Native injection (`WKUserScript`) and `window.webkit.messageHandlers` are not affected by it.
- **Contact email:** manlikewe@gmail.com.
- **Owner setup** the plan must list, not do:
  - Apple Developer Program membership.
  - An App ID with HealthKit and Sign in with Apple.
  - The bundle ID added to the server's accepted Apple audiences (see Server).
  - App Store Connect listing, privacy answers, demo account and screenshots.

## Approaches

The choice was where the app gets its screens from.

- **A. A Swift app that opens the live site. Chosen.** A thin Swift shell around a `WKWebView` that loads `https://all-for-one.kaetojn.workers.dev`. Native parts (Health, reminders, Keychain, Apple button) are Swift and talk to the page through a small bridge. Web fixes reach the app at once, sign-in cookies just work because it is the same site, and the server change is small. Cost: it needs a connection on first open; after that the existing service-worker offline cache applies.
- **B. Bundle `public/` inside the app.** Opens offline from the first launch. But the page and the API become different sites, so cookies get blocked and the phone would need its own login system. Every web fix would need an App Store release, and phones would drift from the website. Rejected.
- **C. Capacitor.** Less Swift, but it adds npm packages and a build step. Its default is B; its live-site mode is A with extra layers, and its Health plugins are community-maintained. Rejected.
- A full native rewrite was ruled out by the phase 1 decision (a shell around the web app).

The owner asked which is least likely to be rejected. None is safer by construction: reviewers judge the experience, and A, B and C look alike to them. So the things that decide approval are requirements below, whatever the approach.

## How it fits together

```text
ios/                      Xcode project (Swift), shipped through TestFlight and the App Store
  App                     one window: a WKWebView on the live site, plus a native "No connection" screen
  Bridge                  window.afoNative (injected) ⇄ webkit.messageHandlers.afo
  Health                  HealthKit reads: steps, active energy, exercise time, body mass, workouts
  Reminders               UNUserNotificationCenter: schedule, cancel today's
  Keychain                the user's Anthropic key
  AppleSignIn             ASAuthorizationController → identity token
public/                   unchanged on the web; uses the bridge when window.afoNative exists
worker/                   new Health sync endpoint, native Apple sign-in, outside workouts in counts
```

### The bridge

- The app injects `window.afoNative` at document start, before the page's scripts run. It carries:
  - the platform (`'ios'`) and app version;
  - the user's Keychain key, if any, so the page can read it synchronously as it does today;
  - functions that post messages to `webkit.messageHandlers.afo`, and promise-returning calls for anything that needs an answer.
- **`public/` only uses native features when `window.afoNative` exists.** On the web nothing changes.
- Messages:
  - `health.connect` asks for Health permission, then syncs.
  - `health.sync` syncs now.
  - `health.status` answers whether Health is connected.
  - `health.reset` forgets the Health connection and sync state. The page sends it, with `reminders.set([])`, whenever it loads signed out.
  - `reminders.set(times)` and `reminders.loggedToday()`.
  - `key.set(value | null)`.
  - `apple.signIn` returns the identity token and nonce.
  - `links.open(url)` opens an outside link in an in-app Safari view.
- The bridge only accepts messages from pages on the app's own origin.

### Health sync

- **When it runs:** on app open, on return to the foreground, and right after the user connects Health.
- **How it gets to the server:** Swift reads Health, then hands the data to the page through the bridge, and the page sends it with `fetch`. That way the request carries the user's normal session cookie and passes the existing Origin check. No separate native login.
- **What it reads:** from a starting point (the last successful sync, or 30 days back on first connect) to now:
  - daily step count, active energy and Apple exercise minutes, per local day;
  - body-mass samples;
  - workouts: HealthKit UUID, activity type, start, end, duration and energy.
- **Endpoint:** `POST /api/health/sync`, idempotent. The payload is days, weights and workouts.
  - **Days** upsert into the existing `health_days` table. Exercise minutes go in `workout_minutes`, or a new column if the builder judges that clearer.
  - **Weights** go through `logWeight` with source `'health'`, under a new rule: a `'health'` weight never replaces a weight with any other source on the same date. A manual weight does replace a `'health'` one.
  - **Workouts** upsert by HealthKit UUID into a new table of outside workouts. If a workout disappears from Health, the app sends its UUID as deleted and the row goes.
- **Matching:** an outside workout matches an in-app workout when their times overlap (in-app `started_at` to `finished_at`). A matched one stores the in-app workout id, and its energy goes into that workout's `kcal`. It is not counted separately.
- **Counting:** "workouts this week", the week's stamp card, and the weekly-goal copy in `worker/workouts.js` count finished in-app workouts plus unmatched outside workouts of 10 minutes or more. The plan's next day is still decided by in-app workouts only.
- **Showing it:**
  - **Today:** the Health card appears once Health has synced at least once (for any user, web included), with an "updated" time.
  - **Body:** the 14-day history.
  - **Workout history:** outside workouts with their stamp.
  - **Settings › Apple Health:** shows the connect action only inside the app. On the web it says Health comes from the iPhone app.
- **Claude:** `get_review_brief` already includes `health_days`. Add outside workouts to it so reviews see all training.

### Reminders

- **On the iPhone, Settings › Reminders** asks for notification permission and schedules daily local notifications at the user's two times (`profiles.nudge_times`, saved through the existing API so the times stay in one place).
- **Cancelling:** when the user logs anything for the day, the page calls `reminders.loggedToday()` and that day's remaining notifications are cancelled. They are rescheduled for following days.
- **Wording:** fixed, plain and encouraging, chosen on the phone. It cannot come from Claude (accepted trade-off).
- **Web push:** the existing web-push flow is not offered inside the app.

### Sign in with Apple (native)

- **Where it shows:** inside the app, the auth screen's "Continue with Apple" uses the native button.
- **Flow:** the page creates a nonce and calls `apple.signIn`. Swift returns the identity token, and the page posts both to a new `POST /auth/apple/native`.
- **What the server checks:** it verifies the token like the web callback (Apple's keys, issuer, expiry, nonce). It accepts as audience either the Services ID (web) or the app's bundle ID, from new `APPLE_BUNDLE_ID` config.
- **Linking accounts:** the same rules as phase 1, so an existing account is linked only on a verified email.
- **Session:** the response sets the normal session cookie, and the page reloads its state.
- **When it shows:** whenever the app runs, even if the web Apple secrets aren't set. Verifying a native token needs only Apple's public keys and the bundle ID. Revoking at account deletion needs the client-secret key, as today.

### Keychain key

- **On the iPhone, `keyStore` in `public/estimate.js` uses the bridge:**
  - `get` reads the injected value;
  - `set` writes through `key.set`, and the app updates both the Keychain and the injected value.
- **Clearing:** all phase 1 clearing rules apply unchanged.
- **On the web:** localStorage, as today.

## Review requirements

These are requirements, not nice-to-haves.

- **No browser look.**
  - No address bar or browser controls, and no rubber-band overscroll showing a blank page behind the app.
  - Outside links (privacy policy sources, console.anthropic.com, claude.ai) open in an in-app Safari view.
  - Links within the site stay in the app.
- **No connection on first open:** a native screen saying so, with Try again. It is never blank.
- **Health permission** is asked only when the user taps connect. The purpose strings are plain:
  - read: "All For One shows your steps, activity, weigh-ins and workouts, and counts workouts you record elsewhere."
  - no write string, because the app only reads.
- **Privacy page** gains a Health section:
  - what is read and that it is stored on the user's account;
  - that it is only shown to them and used for their own coaching, never for ads or sale;
  - that it is deleted with the account, and that the app never writes to Health.
- **Account deletion** is already in the app.
- **Sign in with Apple** sits alongside email sign-in.
- **TestFlight build first,** checked against this list before submission.
- **App Store Connect** needs a demo account (with sample data), privacy answers and honest screenshots. Listed as owner steps.

## Settled after the builder check (calls made by Claude, for the owner to check)

1. **Key exposure.**
   - **Where it goes:** the Keychain key is injected into the main frame only, as `window.afoNative.key`.
   - **Same exposure as the web:** any script on the page can read it, exactly as it can read localStorage on the web today. The CSP is what limits that.
   - **Updates:** `key.set` updates both the Keychain and the injected value in place, so it is never stale. A reload reinjects it from the Keychain.
   - **Callers stay synchronous:** `keyStore.get` is unchanged for its callers.
2. **Matching outside workouts.**
   - **Recomputed on every sync,** and again when an in-app workout is finished or discarded. Nothing is frozen.
   - **What counts as overlap:** any overlap in time. An unfinished in-app session counts as running until now. For matching, an in-app session never spans more than 4 hours from its start, so one left open for days doesn't swallow later workouts.
   - **The window:** matching looks at the last 9 days. Anything that started before then keeps its match and calories.
   - **One match each way:**
     - An outside workout matches at most one in-app workout: the one it overlaps most.
     - One in-app workout can absorb several outside workouts, for example a Watch recording split in two. Their energy is summed into its `kcal`.
   - **Becoming matched later:** an outside workout counted unmatched loses its separate count and stamp once it becomes matched.
3. **Days and weeks.**
   - **Daily totals:** the phone buckets steps, energy and exercise minutes by its own calendar and sends date strings.
   - **Workouts:** the phone sends timestamps. The server turns them into dates with `profile.timezone`, the same way in-app workouts get theirs.
   - **The week** uses the existing `weekStart` in `worker/workouts.js`.
   - **The Body history** is the last 14 days by `profile.timezone`.
4. **The web sees it too.**
   - Synced Health data shows on the website as well: the card, the history, and outside workouts in counts and history.
   - **The card** shows an "updated" time and hides itself if the last sync is over 7 days old.
5. **Native Sign in with Apple.**
   - **Same account on both:** one Apple Developer team, so the user's Apple `sub` is the same on the web and in the app, and linking works.
   - **Revocation:** Apple requires revoking on account deletion, so the native flow also sends the authorization code. The server exchanges it for a refresh token, with the bundle ID as client, and stores it in `apple_accounts` like the web flow.
   - **When the native button shows:** native sign-in therefore needs `APPLE_BUNDLE_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID` and `APPLE_PRIVATE_KEY`. The button shows when those are set. `APPLE_SERVICES_ID` is only for the web.
   - **Name:** not stored. Accounts have no name field, and nothing in the app uses one. Apple's one-time name is ignored, the same as on the web.
6. **Cookies.**
   - **Store:** the app uses `WKWebsiteDataStore.default()`, so the session cookie lasts across launches.
   - **Apple buttons:** inside the app, the web "Continue with Apple" link is replaced by the native button. The web redirect flow and its `SameSite=None` state cookie are not used there.
   - **Origin check:** pages load from the site's own origin, so the existing check passes.
7. **Offline.**
   - **Cached app offline:** the app turns on App-Bound Domains (`WKAppBoundDomains` for the site), so the service worker and its offline cache run inside the web view.
   - **No-connection screen:** the native screen appears for any failed main-frame load that the cache can't answer, not only on first open.
   - **What works offline:** reminders and the Keychain key work offline.
   - **Shell version:** any change to `public/` bumps the service-worker `SHELL` version, as today.
8. **Other counts.**
   - **Where outside workouts count:** everywhere "workouts done this week" is used: the weekly count, the stamp card and goal copy, the rest-day check in `worker/coach.js`, and the Claude review brief.
   - **Where they don't:** the plan's next day only looks at in-app workouts.
9. **Testing.**
   - **Swift:** Health reads sit behind a small protocol, so the sync logic is tested against a fake reader.
   - **Server:** `/api/health/sync` is covered by `node --test` on the fake D1, including matching, counting and the weight rule.
   - **Sign-off:** the owner checks real Health data on a real iPhone in TestFlight before submission. That step is in the plan.
10. **Weights from Health.**
    - **What is sent:** the latest Health sample for each date, in kilograms.
    - **What each sync covers:** the time since the last sync, plus the last 7 days again. Edits and deletions in Health then come through, and if a typed weight is deleted, Health's weight for that date returns on the next sync.
    - **Older samples:** Health samples older than the resend window are not kept separately.

## Left to the builder

- Minimum iOS version, project structure inside `ios/`, Swift style, and how the bridge is coded.
- The app icon from `public/icon.svg`, launch screen and display name ("All For One").
- Exact table and column names for outside workouts and any new `health_days` column, as long as migrations are appended and `USER_TABLES` in `worker/account.js` covers the new table (the schema test enforces it).
- Health card and history layout, following DESIGN.md and the existing components.
- How the 30-day first sync is batched.
- Notification wording, within the copy voice.
- How the outside-workout stamp names map from HealthKit activity types to short labels.
