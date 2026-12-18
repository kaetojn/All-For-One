# Shipping

## Layout

- `public/` is the web app. Vanilla JS, no build step.
- `worker/` is the server: one Cloudflare Worker with D1 and R2. It serves `public/`, the API, sign-in and `/mcp`.
- `ios/` is planned for phase 2: a native shell (with HealthKit) that reuses `public/` where useful. It does not exist yet.

Shared code lives in `public/` or `worker/`. `ios/` must not fork it silently: if the iOS app needs a change to shared code, make it there so the web app gets it too.

## How each one ships

The web app and the iOS app ship separately.

- **Web:** pushing to `main` runs `.github/workflows/deploy.yml`, which runs `node --test` and then `wrangler deploy`.
- **iOS:** Xcode and TestFlight, then the App Store. Not started.

Because the deploy runs the test suite, a failing test blocks the deploy.

**Known issue:** the test `tracking: weight, measurements...` (`test/app.test.js:123`, `h.weights.length` is 1 instead of 2) fails on `main` too. Until it is fixed, a push to `main` will not deploy. Remove this note when the test is fixed.

## Worker secrets

All are optional. Set them with `wrangler secret put NAME`.

| Secret | If unset |
| --- | --- |
| `RESEND_API_KEY` | Reset emails are only logged, not sent. Fine for local preview, but production users get no emails. The logged email includes the reset link itself, so production must have Resend set up. |
| `EMAIL_FROM` | Same as above. Set it to a sender address on a domain verified in Resend. |
| `APPLE_SERVICES_ID` | The Sign in with Apple button is hidden. |
| `APPLE_TEAM_ID` | The Apple button is hidden. |
| `APPLE_KEY_ID` | The Apple button is hidden. |
| `APPLE_PRIVATE_KEY` | The Apple button is hidden. |

The Apple button shows only when all four `APPLE_*` secrets are set. For production, set `RESEND_API_KEY` and `EMAIL_FROM`.

## Sign in with Apple setup

In the Apple Developer account:

1. Create a Services ID (its identifier is `APPLE_SERVICES_ID`). Enable Sign in with Apple for it and add the return URL `<origin>/auth/apple/callback`, for example `https://your-app.example.com/auth/apple/callback`.
2. Create a Sign in with Apple key. Its Key ID is `APPLE_KEY_ID` and the downloaded `.p8` contents are `APPLE_PRIVATE_KEY`.
3. Your Team ID is `APPLE_TEAM_ID`.

## Owner step

The server no longer uses `ANTHROPIC_API_KEY`. Remove it from the Worker once:

```
wrangler secret delete ANTHROPIC_API_KEY
```

## Local preview

`node scripts/dev-server.js` serves on port 8787 with in-memory data, which is lost when it stops.
