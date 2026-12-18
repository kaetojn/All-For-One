# Going public, phase 1 (web): design

Decided with the owner on 2026-12-17. Phase 2 (the iOS shell) has its own spec later.

## Goal

All For One becomes a free, public app that anyone can sign up for. It works fully as a workout, body and food tracker with no AI. AI is always paid for by the user, never by the owner.

## Decisions

1. **Audience:** public, many users, free. No payments. The owner pays Cloudflare only.
2. **Shipping:** web app and iOS app ship separately. Phase 2 adds an iOS shell (WKWebView/Capacitor) in its own subdirectory (`ios/`) that reuses `public/` where useful. This layout is documented in `docs/shipping.md` in phase 1.
3. **Accounts:** sign-up is open to anyone. Sign in with Apple (web) plus email and password. Passwords reset by emailed link. Users can delete their account in the app.
4. **Claude connector:** the existing MCP connector is how coaching works (reviews, notes, meal plans, shopping list, prices, Claude-set targets and plans). The user's own Claude plan pays.
5. **User's API key:** an optional Anthropic API key unlocks instant extras only (meal-photo and body-photo estimates). In phase 1 (web) it is stored in that browser only, and the browser calls Anthropic directly; only the result reaches the server. (iPhone Keychain comes in phase 2.)
6. **Owner's key removed:** the server no longer reads `ANTHROPIC_API_KEY` or calls Anthropic.
7. **No AI connected:** everything Claude-made is hidden: coach notes, reviews, the meal plan, the shopping list, store prices, meal-photo upload. Rule-based features stay: the starter plan, calorie math, safety stop messages, progress photos (shown as pictures). The only mention of Claude is a "Connect Claude" row in settings.
8. **Disconnecting:** notes and reviews hide; a calorie target or workout plan Claude set stays in force as the user's own, editable.
9. **Apple Health:** the Shortcut sync (`/api/health/ingest`, sync keys) is removed. HealthKit arrives in phase 2.
10. **Order:** phase 1 is the web app and server; phase 2 is iOS.

## Defaults chosen during planning (owner may veto)

- "Connected" means the user has an unexpired connector refresh token. Settings gets a **Disconnect Claude** button that revokes all of that user's connector tokens, since removing the connector inside Claude does not tell the app.
- An Apple sign-in links to an existing password account only when Apple reports the same email as verified.
- Store prices become per user (today one shared table means one user's Claude could change prices another user sees).
- A password reset ends every other session for that account.

## Contact

Public contact email in the privacy page and listings: manlikewe@gmail.com.
