# All For One

A free, public diet and fitness tracker. Connect your own Claude to add a coach.

One Cloudflare Worker serves everything: the web app, its API, and a connector that lets Claude read your data and adjust your plan.

## What works today

- **Account:** open sign-up with email and password or Sign in with Apple, emailed password reset, and account deletion in Settings that removes everything.
- **First run:** five quick questions (goal, level, time, equipment, basic numbers) and a starter plan is built.
- **Workouts:** a plan of ordered days built from your equipment and target areas. One tap completes an exercise; sets, reps and weights come pre-filled from last time. Each exercise has start and end photos that loop, plus written steps.
- **After a workout:** rate the effort from 1 to 10 and how you feel; the app says what that effort level means.
- **Tracking:** weight, tape measurements, and a daily food check (on target or not, calories, protein).
- **Body fat:** the US Navy tape formula (neck and waist, plus hips for women) averaged with estimates from progress photos taken in the last 30 days.
- **Goal and calorie target:** an aggressive pace gets a warning and a safer alternative, and you choose.
- **Projection:** where your weight is heading on the calorie target in force, shown on the weight chart.
- **Claude connector:** at `/mcp`. Claude can read everything above, log entries, search the exercise library, replace the workout plan and change the calorie target, each with a note you can read in the app.

## iPhone app

The `ios/` folder is a free iPhone app: a Swift shell around the live site that reads Apple Health (steps, activity, weight and workouts, read only), schedules reminders on the phone, signs in with Apple natively and keeps your own Anthropic key in the Keychain. Workouts you record elsewhere, such as on a Watch, count once. How it is built, shipped and reviewed is in `docs/shipping.md`.

## Also built

- **Body figure:** pre-drawn, faceless pencil figures (male and female, 9 each) seen from the front, side and back; swipe to turn. The drawing nearest your body fat is shown, from seated and worn out to flexing, and Build under You (lean, muscular, bodybuilder) picks between the lean ones. The images are cut from sheets with `python3 scripts/slice-figures.py <sheet dir>`. The older generated sketch is at `?sketch`.
- **Photos:** photos are stored privately. With no AI they stay until you delete them; with the Claude connector a photo is deleted once Claude has read it and saved its estimate; with your own Anthropic API key (stored only in your browser) the browser sends the photo straight to Anthropic and only the result is saved. Meal photos are only offered when AI is available.
- **No AI, still useful:** without Claude connected the app is a tracker and the AI sections are hidden. There are no analytics, ads or third-party trackers; see `/privacy`.
- **Food:** store, budget, household and dietary needs; a weekly meal plan and shopping list that Claude writes; a price list Claude fills in.
- **Reminders:** up to two a day, sent only when there is something to do.
- **No signal:** the app still opens from the Home Screen and says it is offline; a tap that cannot be saved is undone on screen and says so.
- **Reviews:** Claude reads a brief, adjusts targets and plans, and saves a summary you see on the home screen. The connector runs on your own Claude plan.
- **Health notes:** conditions, and symptoms after a workout, with a clear stop message for warning signs. A stop message stays at the top of Today, across days, until you say you have been checked.

## Not done yet

- The iPhone app is built but not yet in the App Store; the owner steps and review checklist are in `docs/shipping.md`.
- The grocery price list starts empty; Claude fills it on the first refresh.
- The recurring review task in Claude is created once the connector is working.

## Layout

```
worker/       The backend
  index.js    Routes requests: static files, /api, /oauth, /mcp
  schema.js   Database tables; applied automatically on first request
  auth.js     Accounts, password hashing, session cookies
  store.js    Reads and writes tracking data (used by both the API and the connector)
  calc.js     Body fat, energy needs, and the calorie target a goal implies
  coach.js    Reviews and reminders
  email.js    Sends reset emails (Resend)
  apple.js    Sign in with Apple
  account.js  Account deletion
  meals.js    Meal plans, shopping list and the price list
  photos.js   Photo storage and estimates
  body.js     The measurements behind the body figure and goal shape
  workouts.js Workout plans, sessions, streaks, unlocks and the win messages
  planner.js  Builds the starter plan and searches the exercise library
  exercise-data.js  The exercise library (generated; see scripts/build-exercises.py)
  oauth.js    Sign-in flow for Claude
  mcp.js      The connector's tools
public/       The web app, served as written (no build step)
docs/         Shipping notes (docs/shipping.md) and design specs
test/         Tests and a stand-in database
ios/          The iPhone app (Xcode project)
scripts/      A local preview server and the exercise library builder
```

## Run it locally

```
node --test                 # run the tests
node scripts/dev-server.js     # preview at http://localhost:8787 (data is lost when it stops)
node scripts/reset-password.js you@example.com # set a new password for one account (asks for it; nothing is shown as you type)
```

Needs Node 22 or newer. There are no dependencies to install.

## Deploy

Pushing to `main` runs the tests and deploys the Worker. The repository needs two secrets: `CLOUDFLARE_API_TOKEN` (with Workers Scripts and D1 edit permission) and `CLOUDFLARE_ACCOUNT_ID`.

The optional Worker secrets (reset emails, Sign in with Apple) and the Apple setup are in `docs/shipping.md`. The deploy token also needs R2 edit permission for the photo bucket. The session signing key is generated on first use and stored in the database.

## Credits

Exercise data and photos come from [Free Exercise DB](https://github.com/yuhonas/free-exercise-db), which is in the public domain.
