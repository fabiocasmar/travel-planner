# Private testing with a free Firebase project

This optional host serves one fictional shared trip. It uses the same planner
and transaction code as [the private installation](private-installation.md).
The sign-in page is reachable from the internet. Only test accounts on both
the UID allowlist and the trip membership list can open the shared interface.
The offline cache, attachments and remote MCP endpoints stay disabled. The
default local client has no dependency on this host.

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
| PILOT_ORIGIN | Exact HTTPS origin of the pilot alias without a trailing slash |
| PILOT_PROJECT_ID | Isolated Firebase project ID |
| PILOT_PROJECT_NUMBER | Numeric Google Cloud project number |
| PILOT_WEB_KEY | Firebase web application key for client sign-in, restricted to the intended Firebase APIs |
| PILOT_SESSION_KEY | A random 32-byte key encoded as base64url, identical across instances |
| PILOT_TRIP_ID | Identifier of the single imported fictional trip |
| PILOT_UIDS | Comma-separated approved Firebase user IDs |

The function reads the platform-issued deployment identity on each request.
It writes a rotating token to a private temporary directory for the Google
authentication library. Google checks that identity before issuing short-lived
credentials. Preview environments and other hostnames cannot serve the trip.

## Build and check

Run the locked installs described in the [installation guide](private-installation.md).
Run `npm run verify`, `npm run test:mobile` and `npm run test:cloud`. Then run
`node scripts/build-private-pilot.mjs`. Inspect the new directory printed
by the command. Only this directory contains the prebuilt deployment.
Link that directory to the dedicated project and deploy with the Vercel
CLI in prebuilt mode. Never link or upload the repository root.

Confirm that the root shows only the sign-in form. In a fresh session
verify that the shared page and assets cannot be retrieved, the shared API
requires a session, and other paths are unavailable. Verify an invited
account can load its assigned trip. Confirm that another account cannot
load it. Check sign-out in both tabs, then remove one member and retry.
Use the real phone checklist separately. Record only de-identified outcomes.

Sessions use an opaque secure cookie. A fresh login rotates it. The server
keeps the ID token encrypted in a client-inaccessible collection for up to
30 minutes of session use. Expired records are ignored and removed on
access or in bounded batches on login. Remove the remaining test records
when retiring the environment. The same-origin `POST /logout` endpoint
also ends a session after the account has lost trip access.

To retire the pilot, block the deployment, remove the workload identity
binding, revoke test sessions and grants, and remove the test accounts
and fictional data under the operator's control. Check that the URL and
previous deployments no longer expose the application. Retain no passwords,
session keys, backups or personal account details in the repository.
