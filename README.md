# Fieldboard

A small multi-tenant SaaS for field service companies. A job, its slot on the schedule and its support tickets live in one place.

**Self-made portfolio project by Mehmood Zafar. Not client work. Every company, person, job and price in it is invented.**

**[Open the live demo](https://mehmoodzafar.github.io/fieldboard-saas-demo/)**

![The board](shots/desktop-board.png)

## What it does

- **Schedule board.** Drag a job to a person and an hour, or do the same with the keyboard (Space, arrows, Enter). Works from a form on a phone.
- **No double booking.** Postgres refuses it with an exclusion constraint. The app has no "is it free?" check to get around.
- **Clock changes.** The day has 23 or 25 hours when the clocks change, and the skipped hour is not on the board.
- **Tickets** belong to a job. The technician and the office see the same thread.
- **Three roles.** Owner, dispatcher, technician. A technician sees only their own jobs.
- **Companies are kept apart by Postgres row level security**, not only by app code.
- **Plans and billing** with the official `stripe` package: Checkout, webhooks, plan limits checked on the server.
- **Break it page.** Five attacks you can run with a button, with the SQL that was sent and the answer that came back.

## Run it

Needs Node 22.12 or newer. No account, key, Docker or Postgres install.

```bash
npm ci
npm run build
npm start          # http://127.0.0.1:4103
```

Press "Open the board as dispatcher". The data is in memory and is fresh on every start.

**Static demo, no server at all:**

```bash
npm run demo       # builds demo-dist/ and serves it on http://127.0.0.1:4103
```

`demo-dist/` is plain files with relative paths, so any static host can serve it from a sub-folder. It has not been published. It must be opened over http, not by double-clicking `index.html`.

**All checks** (about a minute on my PC, needs Chrome):

```bash
npm run check      # typecheck, lint, tests, both builds, browser tests
```

## How it is built

1. `db/migrations/*.sql` is the core: tables, policies, rules. Plain SQL, no ORM.
2. `src/domain/ops.ts` holds every operation (book a job, reply to a ticket, invite someone) with its input check.
3. The Next.js API route runs an operation inside one transaction, as the role `fieldboard_app`.
4. That transaction gets only the hash of the session token. SQL functions look up the person, company and role from it.
5. Sign-in and Stripe use a second role, `fieldboard_system`, over a second database login. It has no access to jobs, customers or tickets, and the signed-in login cannot become it.
6. The database is PGlite (real Postgres compiled to WebAssembly) by default. With `DATABASE_URL` it uses the `pg` driver.
7. Stripe webhooks: check the signature, store the event id, then read the current state of the subscription. Order does not matter.
8. Without `DATABASE_URL`, a stand-in plays Stripe. It signs its events with the official package and sends them to the same handler.
9. `demo/` is a separate Vite entry. It uses the same SQL files, operations and screens as the server version, in the browser. It is not a build of the Next.js app.
10. Times are stored as instants. `src/domain/time.ts` turns them into local time with the browser's own time zone data.

## What is tested

| Command | What it covers | Last result, 22 Dec 2026 |
| --- | --- | --- |
| `npm test` | Reads and writes across companies, by raw SQL as the app role and through the operations. Roles. Double booking. Clock changes in 5 zones, compared with Postgres. Forged, expired, edited, repeated and out-of-order Stripe events. Plan limits. Sign-up, login limit, invites. Raw SQL that tries to change its own role. | 75 passed |
| `npm run test:pg` | The migration script and the `pg` driver over a real connection, with PGlite answering. One check needs a real server and is skipped without one: that the two logins cannot swap roles. | 4 passed, 1 skipped here. On GitHub, against Postgres 18: 5 passed |
| `npm run e2e` | Built server in Chrome: drag, keyboard, tickets, billing, invite, 375 px phone. HTTP: other company's ids, CSRF, foreign origin, login limit, webhook. Static demo from a sub-folder with no outside request. | 14 passed |

I also broke the code on purpose in seven places (no company check in the job policy, no overlap rule, no repeat check, old subscription wins, no skipped-hour check, one login for both roles, temporary tables allowed). The tests failed each time.

## What is not real, or not tested

- **No real Stripe account was ever connected.** Checkout and the customer portal are stand-in pages. The code that talks to Stripe ran only against canned answers.
- **It has never run on hosted Postgres, Supabase or Neon.** The SQL has run on PGlite and, in the GitHub tests, on a plain Postgres 18 server.
- **The two separate logins were tried on a real server only in the GitHub tests** (Postgres 18, first passed 22 Dec 2026). PGlite has one connection, so there the split is made by switching the session's user, and the functions that could switch it back are locked.
- **PGlite runs one query at a time.** The tests prove the double booking rule, not behaviour under real parallel load.
- **The GitHub tests are small.** They run the driver, migration and login checks on Postgres 18, not a load test.
- **The server version is not deployed; the live link runs in your browser with sample data. No real users, no load test, no outside security review.**
- No email is sent. An invite is a link the owner copies. There is no password reset.
- Two checkout pages left open in two tabs can both be paid, which starts two subscriptions. Before real use, turn on Stripe's limit of one subscription per customer, and test it.
- Refunds, disputes and fraud warnings from Stripe are not handled.
- One person in two companies has no way to switch between them.
- Five wrong passwords lock that email for 15 minutes, so a stranger can lock someone out.
- The board is not live. It reads the data again every 15 seconds, so a second dispatcher can be up to 15 seconds behind, or gets a clear message when saving.
- Only tried in Chrome. Drag is for mouse; on a phone you book from the form. No test with a real screen reader.
- In the static demo there is no server, so no passwords, cookies or network calls. The role buttons sign you in directly.

## Using hosted Postgres and Stripe

These steps are written from the docs and have not been run against the real services. All settings are listed in `.env.example`.

1. `MIGRATION_DATABASE_URL=<owner url> npm run db:migrate`
2. Give both logins a password: `alter role fieldboard_login login password '...'` and the same for `fieldboard_service`.
3. Set `DATABASE_URL` with `fieldboard_login`, `DATABASE_SERVICE_URL` with `fieldboard_service`, `APP_ORIGIN`, `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`.
4. In Stripe, create two monthly prices with the lookup keys `fieldboard_crew_monthly` and `fieldboard_fleet_monthly`, and send webhooks to `/api/stripe/webhook`.

Setting `DATABASE_URL` turns off the demo buttons and the break-it page.

## Docs used (checked December 2026)

- Next.js: [authentication](https://nextjs.org/docs/app/guides/authentication), [proxy](https://nextjs.org/docs/app/api-reference/file-conventions/proxy), [content security policy](https://nextjs.org/docs/app/guides/content-security-policy)
- Stripe: [webhooks](https://docs.stripe.com/webhooks), [subscription webhooks](https://docs.stripe.com/billing/subscriptions/webhooks)
- PGlite: [API](https://pglite.dev/docs/api), [socket server](https://pglite.dev/docs/pglite-socket), [extensions](https://pglite.dev/extensions/)
- Supabase: [row level security](https://supabase.com/docs/guides/database/postgres/row-level-security)
- OWASP: [password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- Vite: [static deploy](https://vite.dev/guide/static-deploy.html). Playwright: [web server](https://playwright.dev/docs/test-webserver)

Main versions: Next.js 16.5.3, React 19.3.1, TypeScript 6.0.3, PGlite 0.6.3 (Postgres 19.0), stripe 23.4.0, pg 8.23.1, Vite 8.4.5.
