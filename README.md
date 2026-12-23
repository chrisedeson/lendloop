# LendLoop

LendLoop lets neighbours lend and borrow tools. Anyone can see which tools are
listed. Signed-in members can list their own tools, ask to borrow one for a
date range, approve or decline requests for their tools, and mark loans
returned. Admins can remove any listing, see every loan and mark members as
Trusted Lenders.

Two n8n workflows run alongside the app: one sends a notification whenever a
request is created or changes status, and one sends a daily reminder for
overdue loans and records it back in Convex. A third workflow handles errors
from the other two.

Stack: Next.js (App Router) and TypeScript, Clerk for sign-in, Convex for the
database and server functions, self-hosted n8n in Docker.

## Contents

- [Pages](#pages)
- [Architecture](#architecture)
- [Local setup](#local-setup)
- [Environment variables](#environment-variables)
- [How requests are signed](#how-requests-are-signed)
- [Security and data minimisation](#security-and-data-minimisation)
- [Tests and checks](#tests-and-checks)
- [What I'd change for production](#what-id-change-for-production)
- [Project layout](#project-layout)

## Pages

| Route          | Who       | What                                                                          |
| -------------- | --------- | ----------------------------------------------------------------------------- |
| `/`            | Everyone  | Name, tagline, read-only tool list (name and category only), sign-in          |
| `/tools`       | Signed in | All tools with availability, category filter, borrow form                     |
| `/my/listings` | Signed in | Your tools: add, edit, remove                                                 |
| `/my/requests` | Signed in | Requests you made, their status and automation activity; cancel pending       |
| `/my/incoming` | Signed in | Requests for your tools: approve, decline, mark returned                      |
| `/admin`       | Admins    | Automation failures, members (Trusted Lender toggle), all listings, all loans |

Each loan card shows its automation activity, for example "Reminder sent 2
days ago" or "Notification failed 3 hours ago".

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI["Next.js pages<br/>Clerk sign-in"]
  end

  subgraph Convex
    FN["Queries and mutations<br/>role checks in convex/lib/auth.ts"]
    ACT["notifications.deliver<br/>(scheduled action, retries)"]
    HTTP["HTTP actions<br/>/n8n/*"]
    DB[("users, tools, loans,<br/>automationEvents")]
  end

  subgraph n8n["n8n (Docker)"]
    WF1["request notifications<br/>(webhook)"]
    WF2["overdue reminders<br/>(daily 08:00 UTC)"]
    WF3["error handler"]
  end

  UI -- "Clerk JWT" --> FN
  FN --> DB
  FN -- "schedules" --> ACT
  ACT -- "signed POST" --> WF1
  WF2 -- "signed GET /n8n/overdue-loans" --> HTTP
  WF2 -- "signed POST /n8n/reminders" --> HTTP
  WF3 -- "signed POST /n8n/workflow-failures" --> HTTP
  HTTP --> DB
  WF1 -. "on failure" .-> WF3
  WF2 -. "on failure" .-> WF3
```

How the pieces work together:

1. **Auth.** Clerk signs the user in and issues a JWT for Convex. Every Convex
   function works out the caller from `ctx.auth`, never from an argument. The
   helpers in `convex/lib/auth.ts` (`requireUser`, `requireAdmin`,
   `assertOwner`, `assertLender`, `assertBorrower`) are called at the top of
   each function, so the rules hold even if someone calls Convex directly and
   skips the UI.
2. **Request notifications.** When a loan is requested, approved, declined,
   cancelled or returned, the mutation schedules `notifications.deliver`. That
   action builds a small payload, signs it and POSTs it to the n8n webhook.
   If n8n is down or answers with an error it retries after 30 s, 2 min and
   10 min, then records a `notification_failed` event that shows on the loan
   card and on the admin page.
3. **Overdue reminders.** Every day at 08:00 UTC n8n asks Convex for a batch
   of approved loans that are past their end date and have not had a
   reminder today. It sends one reminder per borrower (mocked), tells Convex
   each reminder went out, and asks for the next batch while Convex says
   there are more. Convex stores each reminder once per loan per day.
4. **Errors.** Both main workflows name the error handler in their settings.
   When either fails, the error handler raises a mock alert and reports the
   failure to Convex, where admins see it.

## Local setup

You need Node.js 20.9 or newer, Docker, and a free Clerk account. Convex can
run on your machine without an account (option A below), or in Convex's cloud
(option B).

Everything below runs from the repo root.

### 1. Install

```sh
npm install
```

### 2. Clerk

1. In the [Clerk dashboard](https://dashboard.clerk.com), create an
   application and pick how people sign in (email is enough).
2. Open **Configure > Integrations > Convex** (or go to
   <https://dashboard.clerk.com/apps/setup/convex>) and activate it. Copy the
   **Frontend API URL** it shows, something like
   `https://your-app-12.clerk.accounts.dev`.
3. Open **Configure > Sessions > Customize session token**. The integration
   has already put `"aud": "convex"` there. Add the three claims LendLoop
   reads, then save:

   ```json
   {
     "aud": "convex",
     "name": "{{user.full_name}}",
     "email": "{{user.primary_email_address}}",
     "email_verified": "{{user.email_verified}}"
   }
   ```

   Without them, members show up as "Neighbor" with no email, and nobody
   gets notifications or reminders.

4. From **API keys**, copy the publishable key and the secret key.
5. Create `.env.local` from the example and paste the two keys:

   ```sh
   cp .env.example .env.local
   ```

   ```sh
   NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_...
   CLERK_SECRET_KEY=sk_test_...
   ```

The Convex integration only adds the `aud` claim; the name and email claims
come from step 3. LendLoop stores a member's email only when `email_verified`
is true (see [Security](#security-and-data-minimisation)).

### 3. Convex

```sh
npx convex dev
```

It asks how you want to run Convex:

- **Option A: "Start without an account (run Convex locally)".** The backend
  runs on your machine. Its HTTP actions URL is `http://127.0.0.1:3211`.
- **Option B: log in** and create a project. Its HTTP actions URL is
  `https://<deployment-name>.convex.site` (shown in the Convex dashboard
  under Settings > URL and Deploy Key).

Either way, `npx convex dev` writes `CONVEX_DEPLOYMENT` and
`NEXT_PUBLIC_CONVEX_URL` into `.env.local` and keeps pushing your functions
while it runs. Leave it running in its own terminal. The first push fails
until the next step is done, because the functions need their environment
variables.

In a second terminal, generate the two shared secrets and set the Convex
environment variables. Keep this terminal open: step 5 uses the same
variables.

```sh
export CONVEX_TO_N8N_SECRET=$(openssl rand -hex 32)
export N8N_TO_CONVEX_SECRET=$(openssl rand -hex 32)

npx convex env set CLERK_JWT_ISSUER_DOMAIN https://your-app-12.clerk.accounts.dev
npx convex env set CONVEX_TO_N8N_SECRET "$CONVEX_TO_N8N_SECRET"
npx convex env set N8N_TO_CONVEX_SECRET "$N8N_TO_CONVEX_SECRET"
```

(If you lose the terminal, `npx convex env get CONVEX_TO_N8N_SECRET` prints
the value again.)

### 4. n8n

```sh
cp n8n/.env.example n8n/.env
# put the output of `openssl rand -hex 32` after N8N_ENCRYPTION_KEY= in n8n/.env
docker compose up -d
```

Open <http://localhost:5678> and create the n8n owner account (it only
exists in this local n8n).

### 5. n8n credentials

The workflows sign and check requests with two n8n credentials of type
**Crypto**. Create them from the terminal where you exported the secrets:

```sh
sh n8n/import-credentials.sh
```

The script pipes the secrets straight into `n8n import:credentials`, which
encrypts them with your `N8N_ENCRYPTION_KEY`. Nothing is written to a file.

To do it by hand instead: in n8n, **Credentials > Add credential > Crypto**,
fill in only **HMAC Secret**, and save two credentials named exactly
`LendLoop: Convex to n8n` (value of `CONVEX_TO_N8N_SECRET`) and
`LendLoop: n8n to Convex` (value of `N8N_TO_CONVEX_SECRET`).

### 6. Import and publish the workflows

```sh
docker compose exec n8n n8n import:workflow --separate --input=/workflows
docker compose exec n8n n8n publish:workflow --id=LendLoopErrors01
docker compose exec n8n n8n publish:workflow --id=LendLoopNotify01
docker compose exec n8n n8n publish:workflow --id=LendLoopRemind01
```

The import keeps the workflow ids, so both main workflows already point at
the error handler, and the Crypto nodes link to the credentials by name.

If you import through the editor instead (**Import from file**), n8n gives
the workflows new ids. Then open each main workflow's **Settings** and pick
`LendLoop: error handler` as the error workflow, and select the credential
in each Crypto node.

### 7. Connect Convex and n8n

**n8n to Convex.** The overdue-reminders and error-handler workflows each
start with a **Settings** node holding `convexSiteUrl`. It defaults to
`http://host.docker.internal:3211`, which is right for option A. For option B,
change it in both workflows to your `https://<deployment-name>.convex.site`
URL and publish again.

**Convex to n8n.** Tell Convex where the notification webhook is:

- Option A (Convex runs on your machine, so it can reach n8n directly):

  ```sh
  npx convex env set N8N_NOTIFY_WEBHOOK_URL http://localhost:5678/webhook/lendloop-loan-events
  ```

- Option B (Convex's cloud cannot reach your laptop): expose n8n with a
  tunnel, for example `cloudflared tunnel --url http://localhost:5678`, then

  ```sh
  npx convex env set N8N_NOTIFY_WEBHOOK_URL https://<tunnel-host>/webhook/lendloop-loan-events
  ```

Keep the path `/webhook/lendloop-loan-events`: it is part of the signature
(see [How requests are signed](#how-requests-are-signed)). Until
`N8N_NOTIFY_WEBHOOK_URL` is set, the app still works and records
"Notification skipped" on each loan.

### 8. Run the app

```sh
npm run dev
```

Open <http://localhost:3000> and sign in. The first sign-in creates your
member row with the `user` role.

### 9. Make yourself an admin

Admin is never granted from the app. Sign in once, then from the terminal:

```sh
npx convex run users:findByEmail '{"email":"you@example.com"}'
# prints { userId, name, email, role }; check it is you
npx convex run users:setRole '{"userId":"<userId from above>","role":"admin"}'
```

`findByEmail` only matches verified emails and refuses if it finds no one or
more than one person. Reload the app and an **Admin** link appears.

### 10. Try the automations

Load demo data: two demo members, four tools, one pending request and one
loan that ended two days ago.

```sh
npx convex run seed:demo
# or make yourself the borrower of the overdue loan:
npx convex run seed:demo '{"borrowerId":"<your userId>"}'
```

- **Notification:** request a tool from `/tools`, or approve or decline a
  request in `/my/incoming`. The loan card shows "Notification sent" a moment
  later, and the run appears under **Executions** in n8n.
- **Reminder:** open **LendLoop: overdue reminders** in n8n and click
  **Execute**. The overdue loan's card then shows "Reminder sent".
  Running it again the same day sends nothing new.
- **Error handling:** open **LendLoop: error handler** and click
  **Execute**. Run from the editor, the Error Trigger uses n8n's example
  error, and the report appears under "Automation failures" on `/admin`. Real
  failures take the same path, but only from automatic runs (schedule or
  webhook): n8n does not call error workflows for runs started in the
  editor.

To call the Convex endpoints without n8n:

```sh
N8N_TO_CONVEX_SECRET=... CONVEX_SITE_URL=http://127.0.0.1:3211 \
  node scripts/signed-request.mjs GET /n8n/overdue-loans
# add --stale or --bad-signature to see the 401s
```

## Environment variables

| Name                                | Where                            | Purpose                                                            |
| ----------------------------------- | -------------------------------- | ------------------------------------------------------------------ |
| `NEXT_PUBLIC_CONVEX_URL`            | `.env.local` (written by Convex) | Convex URL for the browser                                         |
| `CONVEX_DEPLOYMENT`                 | `.env.local` (written by Convex) | Which deployment `npx convex` commands target                      |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | `.env.local`                     | Clerk publishable key                                              |
| `CLERK_SECRET_KEY`                  | `.env.local`                     | Clerk secret key, used by `proxy.ts` on the server                 |
| `CLERK_JWT_ISSUER_DOMAIN`           | Convex env                       | Clerk Frontend API URL; Convex trusts tokens from this issuer only |
| `CONVEX_TO_N8N_SECRET`              | Convex env and n8n credential    | Signs notifications sent to n8n                                    |
| `N8N_TO_CONVEX_SECRET`              | Convex env and n8n credential    | Signs requests from n8n to Convex                                  |
| `N8N_NOTIFY_WEBHOOK_URL`            | Convex env (optional)            | n8n webhook for notifications; unset means "skipped"               |
| `N8N_ENCRYPTION_KEY`                | `n8n/.env`                       | Encrypts credentials stored by n8n                                 |

Convex checks its variables on every push (`convex/convex.config.ts`), so a
missing one fails the push with a clear message instead of failing later.
The two signing secrets are different on purpose: a leak of one direction
does not let anyone forge requests in the other.

## How requests are signed

Both directions use the same scheme (`convex/lib/hmac.ts`, and the Code and
Crypto nodes in the workflows):

```text
signed string = <timestamp>.<METHOD>.<path>.<raw body>
signature     = hex(HMAC-SHA256(secret, signed string))
headers       = X-LendLoop-Timestamp: <unix seconds>
                X-LendLoop-Signature: <signature>
```

For example, n8n fetching overdue loans signs
`1767225600.GET./n8n/overdue-loans.` (the body is empty for a GET).

The receiver rebuilds the same string from what it actually received and:

- rejects the request if the timestamp is more than 5 minutes from its own
  clock (limits replays);
- recomputes the signature and compares it in constant time (a loop over
  every byte, so response time does not leak how much of a guess matched);
- answers a plain 401 with no reason; the reason only goes to the logs.

Method and path are inside the signature, so a captured request cannot be
replayed against a different endpoint. Convex signs the path of
`N8N_NOTIFY_WEBHOOK_URL`, and the n8n workflow checks against
`/webhook/lendloop-loan-events`, which is why that path must not change.
In n8n the secret only lives in the Crypto credential: the Code nodes build
the string to sign, the Crypto node signs it, and no node reads environment
variables.

## Security and data minimisation

**Access rules live in Convex, not just the UI.** Every public function
derives the caller from the Clerk token. Members can only edit or remove
their own listings, only the tool's owner can approve, decline or mark a loan
returned, and only the borrower can cancel. Admin-only functions call
`requireAdmin`. The approve mutation re-checks for overlapping approved loans
inside the same transaction, so two approvals for the same dates cannot both
succeed. The tests cover each of these from the server side.

**Admins are made from the CLI by user id.** `users:setRole` is an internal
function (not callable from the browser) and takes a user id, not an email.
`users:findByEmail` exists for convenience: it prints the match and refuses
when there are zero or several. New members always start as `user`.

**Emails are stored only when verified.** `ensureViewer` keeps an email only
if Clerk's `email_verified` claim is true. An unverified address could belong
to someone else, so it is never used for role lookups or notifications. A
member without one gets "Notification not sent" or "Reminder not sent" on
the loan card instead; the lender still sees the Overdue badge.

**The public page shows tool names and categories only.** `tools:listPublic`
returns those two fields and nothing about owners. A test checks the exact
fields.

**n8n gets the minimum.** A notification carries the event, the recipient's
name and email, the other person's display name, the tool name and the
dates. It never includes the other person's email. The overdue
endpoint returns only what a reminder needs. Execution logs in n8n are pruned
after 7 days (`EXECUTIONS_DATA_MAX_AGE` in `docker-compose.yml`).

**Failure details stay with admins.** When a delivery fails, Convex stores a
fixed reason ("n8n timed out", "n8n unreachable", "n8n returned HTTP 503"),
never the raw error, which could contain internal hostnames or response text.
Members see only that a notification failed and when; the reason is shown to
admins only.

**Write-backs are idempotent.** Reminders are keyed
`reminder:<loanId>:<YYYY-MM-DD>`. A retried request returns
`duplicate: true` and adds nothing, and the key must match the loan id it is
sent with. On the other side, n8n remembers notification event ids for 7
days and does not send the same event twice if Convex retries.

**The overdue scan is bounded.** Each approved loan has a `nextReminderOn`
date: the day after its end date, then the day after each reminder. The
endpoint reads at most one batch (50) from the index
`["status", "nextReminderOn"]`, limited to dates up to today. Loans already
reminded today have tomorrow's date, so they are not read at all. Loans whose
borrower has no verified email are logged as "Reminder not sent" and moved to
tomorrow, so they are read once a day, not on every call. The endpoint
returns `hasMore`, and the workflow asks again until it is false, with a hard
stop after 40 batches. Every call does a fixed amount of work, however many
loans exist.

**Junk requests cannot reach the error workflow.** In the notification
workflow, the nodes that run before the signature check cannot throw: a
missing body, missing headers or bad JSON all end in the normal 401.
Otherwise an unauthenticated caller could make n8n write failure records to
Convex by posting junk. The other two workflows take no outside input.

**Failure records are capped.** The error handler keys each report by
workflow, node and hour (`workflow_failed:<workflow>:<node>:<hour>`), so a
node that keeps failing adds one record per hour, with the first run's
execution id, rather than one per run.

**Replay window.** A signed request is accepted for 5 minutes. For the GET
that is acceptable: a replay returns at most the same list to the holder of
a valid signature, and its only write (moving un-emailable loans to
tomorrow) is safe to repeat. The POSTs are idempotent, so a replay changes
nothing. The GET endpoint also refuses a request body.

**Secrets.** No secret is in the code, the workflow JSON or git. Convex reads
its secrets from deployment environment variables; n8n keeps them in
encrypted credentials. `$env` access stays blocked in n8n
(`N8N_BLOCK_ENV_ACCESS_IN_NODE=true`). The `.env*` files are git-ignored apart
from the two `.env.example` files, which hold names only.

**Failures are never silent.** Outbound: three retries with backoff, then a
`notification_failed` event. In n8n: the HTTP nodes make up to three
attempts, and any failed run triggers the error handler, which reports to
Convex. Both kinds appear on the admin page.

## Tests and checks

```sh
npm test            # Vitest + convex-test, 40 tests
npm run typecheck   # app and convex/
npm run lint
npm run build
```

The tests (`convex/*.test.ts`) run the real Convex functions against an
in-memory backend and cover:

- non-owners cannot edit or remove a listing; users cannot approve requests
  for someone else's tool; only admins can remove any listing and set
  Trusted Lender;
- role changes by user id, `findByEmail` refusing zero or several matches,
  unverified emails not stored;
- the public list has no owner fields;
- overlapping approved loans are rejected;
- HMAC: valid, wrong secret, tampered body, changed timestamp, stale
  timestamp, wrong method or path, missing headers;
- HTTP endpoints: 401s, a signature reused on another endpoint, minimal
  fields, idempotent reminder write-back;
- reminders: approval schedules the first one, loans reminded today are not
  read even when they outnumber a batch, a backlog bigger than one batch is
  worked through with `hasMore`, un-emailable borrowers skipped once and
  logged;
- failure reports with the same key recorded once;
- notifications: signed minimal payload, retries then a failure that only
  admins can read, raw errors mapped to fixed messages, skipped when there
  is no webhook URL or no verified email.

## What I'd change for production

- **Real channels.** Replace the two mock Code nodes with Email (or Slack)
  nodes, and let members opt out of notifications.
- **Replay protection beyond the time window.** Store each accepted signature
  (or a nonce header) for 5 minutes and reject repeats, instead of relying on
  idempotency for the POSTs.
- **Secret rotation.** Accept two secrets per direction during a rotation
  window, and rotate on a schedule.
- **Host n8n properly.** Postgres instead of SQLite, HTTPS behind a reverse
  proxy, queue mode with workers, and `saveDataSuccessExecution: none` on the
  notification workflow so successful runs keep no personal data.
- **Time zones.** Store a time zone per member and decide "overdue" and the
  reminder time in it, instead of UTC.
- **Clerk webhooks.** Sync profile changes and deletions from Clerk with a
  signed webhook, rather than only on sign-in, and delete a member's data
  when they delete their account.
- **Rate limits** on borrow requests and on the HTTP endpoints, and alerts on
  repeated 401s.
- **More scale work.** Paginate the admin tables and the tool list.
- **End-to-end tests** of the signed-in pages with Playwright and a Clerk
  test instance.

## Project layout

```text
app/                    Next.js pages (/, /tools, /my/*, /admin)
components/             UI pieces (forms, loan cards, header)
convex/
  lib/auth.ts           who is calling, role and ownership checks
  lib/hmac.ts           signing and verification
  tools.ts loans.ts     listings and the loan lifecycle
  users.ts              sign-in sync, Trusted Lender, admin role (CLI)
  notifications.ts      signed delivery to n8n with retries
  automation.ts         reminder batches and write-back, failure log
  http.ts               HTTP endpoints for n8n
  seed.ts               demo data
  *.test.ts             tests
n8n/workflows/          exported workflows (no secrets)
n8n/import-credentials.sh
docker-compose.yml      n8n
scripts/signed-request.mjs
proxy.ts                Clerk route protection for /tools, /my, /admin
```
