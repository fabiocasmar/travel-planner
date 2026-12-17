# Private testing with a free Firebase project

For owner-managed invitations, use the [Google configuration](google-sign-in.md).
It replaces the password steps and fixed list of test accounts below. The
password configuration is for separate synthetic rehearsals only. Never
restore it over an installation that has switched to Google.

This optional host serves one fictional shared trip. It uses the same planner
and transaction code as [the private installation](private-installation.md).
The sign-in page is reachable from the internet. Only test accounts on both
the UID allowlist and the trip membership list can open the shared interface.
The offline cache and attachments stay disabled. The default package also
excludes MCP. For an optional remote test with a separate issuer, follow
the [Claude pilot guide](claude-pilot.md). The local client works independently.

## Prepare isolated resources

Use a personal, non-commercial [Vercel Hobby](https://vercel.com/docs/plans/hobby)
project and a new [Firebase Spark](https://firebase.google.com/pricing) project.
Verify the plan before each deployment. Leave billing unlinked and avoid paid
addons, upgrades and trial credits. Hitting a free quota can interrupt testing.
Do not use this setup for real trip data.

1. Create the default Firestore Standard database in Native mode in the chosen
   region. The package targets Northern Virginia. Verify the free database
   allocation and deploy [the rules](../cloud/firestore.rules) before loading
   any fixture. Leave automatic backups, point-in-time recovery and TTL off.
2. Start standard Firebase Authentication. Disable self-registration and
   account deletion before enabling email and password. Only provision
   authorized test accounts. Never assert ownership of a real mailbox
   without verifying it. The server rejects unverified accounts.
3. Prepare a fresh pair with `node scripts/shared-pilot.mjs`. Import the
   fictional trip and grant the editor access with the [paired
   exercise](mobile-pilot/shared.md). Keep the generated backup and proposal
   off the deployment. No real invitation or email needs to be sent.
4. Use a dedicated service account called `planner-qa` in a project whose
   ID matches `travel-planner-qa-` plus six lowercase letters or digits.
   Restrict it to reading Firebase user status and reading and writing
   Firestore entities in that disposable project. No account or project
   administration permissions are required at runtime.

## Bind the runtime to one project

Configure [Vercel OIDC](https://vercel.com/docs/oidc/gcp) with a team issuer.
In the isolated Google project use the global workload identity pool
`tp-pilot-vercel` and provider `vercel`. Check the team-specific issuer,
audience, exact production subject, immutable owner and project identifiers
and environment. Limit workload identity user permission on the service
account to the expected subject. Never grant it to an entire pool.
Stop if the provider requires billing. Do not upload a service account key.

Set the following variables on the **production environment of the separate
pilot project only**. Use the hosting provider's sensitive value setting
for the session key. Never export or print the environment.

| Variable | Value |
| --- | --- |
| NODE_OPTIONS | `--experimental-require-module` for the Node.js 24 function |
| PILOT_ORIGIN | Exact HTTPS origin of the pilot alias without a trailing slash |
| PILOT_PROJECT_ID | Isolated Firebase project ID |
| PILOT_PROJECT_NUMBER | Numeric Google Cloud project number |
| PILOT_WEB_KEY | Firebase web application key for client sign-in, restricted to the intended Firebase APIs |
| PILOT_SESSION_KEY | A random 32-byte key encoded as base64url, identical across instances |
| PILOT_TRIP_ID | Identifier of the single imported fictional trip |
| PILOT_UIDS | Comma-separated approved Firebase user IDs |

The locked Firebase Admin dependency uses `jwks-rsa`, which calls
`require('jose')` for an ES module. With this feature disabled, the function
fails at startup with `ERR_REQUIRE_ESM` and the sign-in page returns HTTP 500.
Set `NODE_OPTIONS` on the pilot project before deploying. Changes to environment
variables require a new deployment.

The function reads the platform-issued deployment identity on each request.
It writes a rotating token to a private temporary directory for the Google
authentication library. Google checks that identity before issuing short-lived
credentials. Preview environments and other hostnames cannot serve the trip.

## Build, deploy and check

Run the locked installs described in the [installation guide](private-installation.md).
Run `npm run verify`, `npm run test:mobile` and `npm run test:cloud`.
Sign in to the Vercel CLI with the personal account. Set `pilot_team` and
`pilot_project` to the existing test team slug and project name, and
`pilot_origin` to the exact HTTPS alias in `PILOT_ORIGIN`. Record the current
working deployment ID privately before replacing it.

From the checkout root run the following command. Inspect the printed directory
under `.private/`. It should contain only the prebuilt `.vercel/output` tree
with a single function and no static files.

```sh
stage=$(node scripts/build-private-pilot.mjs) && printf '%s\n' "$stage"
```

Stop on any mismatch. Link only that directory to the existing pilot. Decline
any offer to download environment variables. Check the account, team and
project again before deploying. Never link or upload the repository root.

```sh
(
  cd "${stage:?Missing build directory}" || exit 1
  vercel link --scope "${pilot_team:?}" --project "${pilot_project:?}" || exit 1
  vercel deploy --scope "$pilot_team" --prebuilt --prod --archive=tgz
)
```

Check the alias in the Vercel dashboard. From the checkout root run

```sh
node scripts/check-private-pilot.mjs "${pilot_origin:?}"
```

This anonymous check expects the pilot login form at `/`, HTTP 401 for the
shared page, assets and load request, and HTTP 404 for the disabled chat,
offline worker and private files module. It checks for `no-store` on the
login and protected routes. It sends no credentials and follows no redirects.
Stop on failure. A ready deployment alone does not prove the function starts.

Open the alias in a fresh browser profile. Verify an invited
account can load its assigned trip. Confirm that another account cannot
load it. Check sign-out in both tabs, then remove one member and retry.
Use the real phone checklist separately. Record only de-identified outcomes.

Sessions use an opaque secure cookie. A fresh login rotates it. The server
keeps the ID token encrypted in a client-inaccessible collection for up to
30 minutes of session use. Expired records are ignored and removed on
access or in bounded batches on login. Remove the remaining test records
when retiring the environment. The same-origin `POST /logout` endpoint
also ends a session after the account has lost trip access.

## Rehearse a traffic rollback

On Hobby, [instant rollback](https://vercel.com/docs/instant-rollback) targets
the immediately previous deployment. Only proceed if that deployment was
tested with compatible Firestore rules, records, access lists and session
settings. If there is no working baseline, block access and correct the
configuration before redeploying.

Set `previous_id` to the recorded working deployment ID. From the checkout
root use the linked pilot directory for the [rollback](https://vercel.com/docs/cli/rollback).

```sh
(
  cd "${stage:?Missing build directory}" || exit 1
  vercel rollback "${previous_id:?}" --scope "${pilot_team:?}"
)
```

Confirm in the dashboard that the pilot alias now serves the recorded deployment.
Repeat the anonymous check and the invited and uninvited browser checks. Verify
that the latest fictional changes are present and the revoked user is still
blocked. Switching traffic does not restore database records or rules. Review
the current project settings before deploying a fix. Confirm the new deployment
receives traffic and repeat the checks. Keep the evidence free of identifiers.

## Retire the pilot

To retire the pilot, block the deployment, remove the workload identity
binding, revoke test sessions and grants, and remove the test accounts
and fictional data under the operator's control. Check that the URL and
previous deployments no longer expose the application. Retain no passwords,
session keys, backups or personal account details in the repository.
