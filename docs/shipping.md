# Shipping

## Layout

- `public/` is the web app. Vanilla JS, no build step.
- `worker/` is the server: one Cloudflare Worker with D1 and R2. It serves `public/`, the API, sign-in and `/mcp`.
- `ios/` is the iPhone app: an Xcode project (scheme `AllForOne`, bundle ID `com.kaetojn.allforone`) with a Swift shell around the live site. It owns Apple Health, reminders, the Keychain and native Sign in with Apple. Debug builds load `http://localhost:8787` (run `node scripts/dev-server.js`). Release builds load `https://all-for-one.kaetojn.workers.dev`, set by the build setting `AFO_SITE_URL`, and drop local networking.

Shared code lives in `public/` or `worker/`. `ios/` must not fork it silently: if the iOS app needs a change to shared code, make it there so the web app gets it too.

## How each one ships

The web app and the iOS app ship separately.

- **Web:** pushing to `main` runs `.github/workflows/deploy.yml`, which runs `node --test` and then `wrangler deploy`.
- **iOS:** Xcode archive, TestFlight, then the App Store. See "Shipping the iPhone app" below.

Because the deploy runs the test suite, a failing test blocks the deploy.

## Worker secrets

All are optional. Set them with `wrangler secret put NAME`.

| Secret | If unset |
| --- | --- |
| `RESEND_API_KEY` | Reset emails are only logged, not sent. Fine for local preview, but production users get no emails. The logged email includes the reset link itself, so production must have Resend set up. |
| `EMAIL_FROM` | Same as above. Set it to a sender address on a domain verified in Resend. |
| `APPLE_BUNDLE_ID` | The Apple button in the iPhone app is hidden. Set it to `com.kaetojn.allforone`. |
| `APPLE_SERVICES_ID` | The Apple button on the web is hidden. |
| `APPLE_TEAM_ID` | The Apple button is hidden on the web and in the iPhone app. |
| `APPLE_KEY_ID` | The Apple button is hidden on the web and in the iPhone app. |
| `APPLE_PRIVATE_KEY` | The Apple button is hidden on the web and in the iPhone app. |

The web Apple button shows only when `APPLE_SERVICES_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID` and `APPLE_PRIVATE_KEY` are set. The iPhone app's Apple button shows only when `APPLE_BUNDLE_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID` and `APPLE_PRIVATE_KEY` are set (not the Services ID). If any is missing the button is simply hidden; nothing fails, and email sign-in still works. Account deletion revokes Apple tokens with the client they were issued to, so web and iPhone accounts both clean up. For production, set `RESEND_API_KEY` and `EMAIL_FROM`.

## Sign in with Apple setup

In the Apple Developer account:

1. Create a Services ID (its identifier is `APPLE_SERVICES_ID`). Enable Sign in with Apple for it and add the return URL `<origin>/auth/apple/callback`, for example `https://your-app.example.com/auth/apple/callback`.
2. Create a Sign in with Apple key. Its Key ID is `APPLE_KEY_ID` and the downloaded `.p8` contents are `APPLE_PRIVATE_KEY`.
3. Your Team ID is `APPLE_TEAM_ID`.

## Shipping the iPhone app

### Order matters: deploy the site first

`POST /api/health/sync` and `POST /auth/apple/native` exist only once the `ios-phase-2` branch is merged to `main` and deployed. A Release or TestFlight build loads the live site, so until that deploy is done, Health sync and native sign-in will not work. Merge and deploy first (step 6), set the Worker secrets below, and only then test a Release or TestFlight build.

### Owner steps

Do these in order. Each needs you; none can be done from the code.

1. **Join the Apple Developer Program** at developer.apple.com/programs (paid, yearly). Note your Team ID (Membership details). This is `APPLE_TEAM_ID`.
2. **Create the App ID.** Certificates, Identifiers & Profiles, then Identifiers, then add an App ID of type App. Bundle ID (explicit): `com.kaetojn.allforone`. Under Capabilities tick **HealthKit** and **Sign in with Apple**, then save.
3. **Create the Sign in with Apple key** (Keys, then add). Tick Sign in with Apple, configure it and pick the App ID `com.kaetojn.allforone` as primary. Download the `.p8` once (Apple will not show it again). Its Key ID is `APPLE_KEY_ID` and its contents are `APPLE_PRIVATE_KEY`. If you already made a key for the web button, edit it to cover this App ID instead of making a second one.
4. **Set the Worker secrets** (see the table above). With a key already set up for the web, you only add the bundle ID:
   ```
   wrangler secret put APPLE_BUNDLE_ID    # value: com.kaetojn.allforone
   ```
   Also make sure `APPLE_TEAM_ID`, `APPLE_KEY_ID` and `APPLE_PRIVATE_KEY` are set the same way.
5. **Set your team in Xcode.** Open `ios/AllForOne.xcodeproj`, select the AllForOne target, Signing & Capabilities, and pick your team. Keep "Automatically manage signing" on. The HealthKit (read only) and Sign in with Apple capabilities are already in the entitlements.
   - The Simulator needs no team. Running on a real iPhone, or archiving, fails until a team is set.
   - Picking a team writes `DEVELOPMENT_TEAM` into `ios/AllForOne.xcodeproj/project.pbxproj` (it is empty in the repo). Commit that change so every later build has it.
6. **Merge and deploy** the branch so the live site has the new routes (see above). This is your call: when you're ready, merge, then deploy. Check it by loading `https://all-for-one.kaetojn.workers.dev` after the deploy finishes in GitHub Actions.
7. **Create the App Store Connect record.** appstoreconnect.apple.com, then Apps, then New App. Platform iOS, name `All For One`, primary language, bundle ID `com.kaetojn.allforone`, and any SKU (for example `allforone`).
8. **Fill in the listing.**
   - Support URL: `https://all-for-one.kaetojn.workers.dev/privacy`
   - Privacy Policy URL: `https://all-for-one.kaetojn.workers.dev/privacy`
   - Contact (review contact and support): manlikewe@gmail.com
   - Price: Free.
   - Category: Health & Fitness.
   - Age rating: answer the questionnaire (no objectionable content; the app gives general fitness and food guidance, not medical treatment).
   - Export compliance (encryption): the app uses only Apple's standard HTTPS, and `Info.plist` already sets `ITSAppUsesNonExemptEncryption` to false, so App Store Connect should not ask. If it does, answer that the app uses no non-exempt encryption.
   - App Review notes (under App Review Information): the demo account (step 10), that Health is optional and read only, that Sign in with Apple is offered next to email, and that Health data reaches Claude only if the user connects Claude themselves.
9. **Answer the privacy questions** so they match `public/privacy.html`. The page says the app stores your account (email and a hashed password, or an Apple account ID and refresh token), your tracking data (profile and goal, weight, measurements, food checks, workouts, notes, plans), photos, a push subscription if reminders are on, and what it reads from Apple Health. The push subscription is for web reminders only: the iPhone app schedules reminders on the phone, so nothing is collected for them. `ios/AllForOne/PrivacyInfo.xcprivacy` declares the same data types; keep the two in step. Answer:
   - **Health & Fitness** (steps, active energy, exercise minutes, weight, workouts): collected, **linked to the user**, **not used for tracking**. Purpose: app functionality.
   - **Contact info: email address** (the account): collected, linked to the user, not used for tracking. Purpose: app functionality.
   - **Photos** (progress photos, only if the user adds them): collected, linked to the user, not used for tracking. Purpose: app functionality.
   - **User content / other tracking data** (food checks, notes, measurements, workouts): collected, linked to the user, not used for tracking.
   - **Identifiers** (Apple account ID, for Sign in with Apple): collected, linked to the user, not used for tracking.
   - Tracking: **No.** There are no ads, analytics or third-party trackers.
10. **Make a demo account with sample data** for the reviewer. Sign up on the live site with a throwaway email and password (for example a review address you control), finish the five first-run questions, and log some weights, a few workouts and food checks so every screen has content. Put the email and password in App Store Connect under App Review Information, with the review notes from step 8.
11. **Take screenshots** from a real build (Simulator or iPhone) with the demo account. Show the real app only. iPhone 6.9-inch size is required; Xcode's Simulator on a Pro Max model gives it. Check App Store Connect for the current required size.
12. **Archive and upload.** In Xcode pick the AllForOne scheme and "Any iOS Device (arm64)", then Product, then Archive. In the Organizer choose Distribute App, then App Store Connect, then Upload. Wait for the build to finish processing, then add it to a TestFlight internal group. Archive uses the Release configuration, so it loads the live site.
13. **Check it on a real iPhone** through TestFlight (see below), then pick the build on the version page, add the review notes and Submit for Review.

### What to check on a real iPhone first

These could only be partly tested in the Simulator:

- Native Sign in with Apple end to end, with the real secrets set (a new account, then signing out and back in, and an account first made on the web).
- Health sync with real data: steps, active energy, exercise minutes, weights and workouts show on Today, and a workout recorded on a Watch is counted once.
- Reminders fire at the chosen times and stop for the day once you have logged.
- Sign out, then confirm reminders stop.
- Reminders are scheduled a week ahead each time the app opens, so they lapse if the app isn't opened for 7 days.
- A possible brief dark frame at launch in light mode (seen only in the Simulator).

Debug builds load `http://localhost:8787`, even on a device, so do these checks on a TestFlight or Release build.

### App Review checklist

Check each one on the TestFlight build before submitting.

- **No browser look.** No address bar or browser controls, and no blank or white area behind the page when you pull past the edge. Outside links (Anthropic console, claude.ai) open in an in-app Safari view; links within the site stay in the app.
- **The offline screen.** Open with no connection (airplane mode): a native screen says so, with Try again. It is never blank.
- **Permission only on connect.** Health permission is asked only when you tap Connect Apple Health, never at launch. The permission text is: "All For One shows your steps, activity, weigh-ins and workouts, and counts workouts you record elsewhere." The app only reads Health, so there is no write text.
- **The privacy Health section.** `https://all-for-one.kaetojn.workers.dev/privacy` has an Apple Health section: what is read, that it is stored on your account, shown only to you and used only for your own coaching, never for ads or sale, deleted with the account.
- **Account deletion.** Settings, Delete account removes the account and everything in it, including Health data and the Sign in with Apple link.
- **Sign in with Apple alongside email.** Both appear on the sign-in screen: the Apple button reads "Continue with Apple".
- **A TestFlight check on a real iPhone with real Health data** before you submit.

## Tests

- `node --test` runs the server and web tests (also run by the deploy).
- iPhone: `xcodebuild -project ios/AllForOne.xcodeproj -scheme AllForOne -destination 'platform=iOS Simulator,name=iPhone 18 Pro' test`

## Owner step

The server no longer uses `ANTHROPIC_API_KEY`. Remove it from the Worker once:

```
wrangler secret delete ANTHROPIC_API_KEY
```

## Local preview

`node scripts/dev-server.js` serves on port 8787 with in-memory data, which is lost when it stops.
