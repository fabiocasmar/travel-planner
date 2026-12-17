# Connect Claude to the private pilot

This optional exercise uses one fictional trip in the [private pilot](private-pilot.md).
The default build has no chat routes. A separate issuer signs tokens. No
Claude API key, paid API, local tunnel or running desktop process is needed
by the service. The chat client needs an eligible account and uses its own
quota. Review [Anthropic's custom connector instructions](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)
and the [planner consent boundaries](remote-mcp.md) before testing.

## Traveler steps

1. On the sign-in page use only the assigned test account. In the shared
   itinerary choose **Remote chat** and the registered client `claude-pilot`.
   To test a proposed move, select **Allow proposals**. Leave dates, times
   and costs off. Choose **Preview chat access**. Inspect the fields and
   choose **Grant chat access** only if you agree to share them with Claude.
2. On Claude web open **Customize → Connectors** and add a custom connector.
   Use the planner's exact HTTPS origin followed by `/mcp`. Use OAuth and
   **Your own OAuth client**. The public client ID is `claude-pilot`.
   Leave the secret blank. Only the registered Claude callback works.
   The server does not accept arbitrary client registrations.
3. Choose **Connect**. In the same browser, confirm **Connect Claude** only
   for the request you initiated. If the grant is missing, open the planner
   in that browser and complete step 1. Restart the connection from Claude.
   Never paste a code, bearer token or planner password into a chat.
4. Use the connector in Claude with a new conversation. Ask it to read the
   fictional itinerary, preview moving the first visit from day one to the
   end of day two and submit one proposal for review. It cannot approve a
   change. Check the actual visit names and order in the planner before
   approving. Verify the next revision appears once in the editor session.
5. Reconnect for a fresh grant after any revision change. Repeat with the
   editor changing the itinerary first. The stale proposal must fail. Test
   a lost reply and retry with the same request, then verify a single
   approval. Record client name, version, device type, whether the owner's
   computer was off, and observations without IDs or conversation content.

The Claude service receives the approved projection and may retain it.
A web connector can be available on a signed-in mobile client. An automated
HTTP exchange or a desktop client does not verify the phone flow. A client
that omits resource binding or S256 cannot connect. A read-only scope cannot
submit proposals. Neither the chat UI nor the test accounts can browse local
files, offline trips or unrelated trips.

## Operator setup

Start with a tested planner-only deployment. Record its deployment ID privately.
Use a second isolated Vercel Hobby project in the same personal team for the
issuer. Leave the repository unlinked, billing unlinked and preview secrets
empty. Pin Node 24 on both. Verify both project names, HTTPS aliases and
quotas before uploading. The issuer must have no Google identity binding,
SDK, database access, planner credentials or session key.

Prepare these production-only values in a trusted secret manager. Keep them
out of command history, deployment files, logs, source control and chat.

| Setting | Planner | Issuer |
| --- | --- | --- |
| `PILOT_ORIGIN` | Exact planner origin | Same |
| `PILOT_ISSUER` | Exact issuer origin | Same |
| `PILOT_EXCHANGE_KEY` | Fresh random 32 bytes as unpadded base64url | Same |
| `PILOT_BINDING_KEY` | Independent random 32 bytes as unpadded base64url | Absent |
| `PILOT_PUBLIC_JWK` | Public EC P-256 JWK as JSON | Absent |
| `PILOT_SIGNING_JWK` | Absent | Corresponding private EC P-256 JWK as JSON |
| `PILOT_REMOTE` | `claude` | Absent |

Both origins use HTTPS with no path or trailing slash. Use a new signing
pair dedicated to this pilot. If a key ID is present it must match. Keep the
planner's other settings unchanged. On a tested checkout with locked installs,
build two **separate** directories from the repository root.

```sh
node scripts/build-pilot-issuer.mjs
node scripts/build-private-pilot.mjs --with-remote
```

For [Google sign-in](google-sign-in.md), add `--with-google` to both the
planner build and its anonymous verification command. Leave the issuer
unchanged. Signing in to Google does not grant Claude access.

Inspect each directory. The issuer contains just its runtime module and
routing configuration. The planner must not contain the signing module.
Link each staging directory only to its own project and deploy in prebuilt
mode as in the [deployment guide](private-pilot.md). Verify the issuer
before connecting the planner. After a rollback, confirm the alias actually
points at the intended deployment and promote it explicitly if needed.
Run `node scripts/check-private-pilot.mjs "$pilot_origin" --with-remote`
against the planner alias. Use the original command without the flag for
the planner-only build.

- The issuer's `/.well-known/oauth-authorization-server` must name the
  planner's `/oauth/authorize` and the issuer's `/token`. The planner's
  `/.well-known/oauth-protected-resource/mcp` must identify that issuer and
  only its own `/mcp`. Anonymous POST to `/mcp` must return 401 with a Bearer
  challenge. GET returns 405. The chat script requires a planner session.
- The only registered callback is `https://claude.ai/api/mcp/auth_callback`.
  The planner requires an active grant, a same-origin form submission and
  PKCE S256. A hashed one-time code expires in at most 90 seconds. The
  issuer checks the verifier through a mutually configured exchange key
  at `/oauth/redeem`. The resource validates ES256 tokens and rechecks the
  current account, trip, role, consent and revision. Tokens last five minutes,
  without refresh. A grant lasts up to 15 minutes. Revoke it to end access.
- Code cleanup is bounded on authorization. Per-instance request limits
  reduce bursts but cannot enforce a project-wide quota. Review hosting and
  Firestore usage. A free-tier limit can interrupt service.

## Disconnect

Choose **Revoke chat access** in the planner for each active grant and disconnect the
custom connector in Claude. Signing out alone does not recall an issued
grant. Redeploy the original planner-only build without the five additional
settings, confirm the chat endpoints and metadata are unavailable, and
disable the issuer. Verify previous deployment URLs cannot serve either
application. Retire the synthetic grants and any remaining `pilotCodes`
with the test data. Never reuse the signing, exchange or binding keys.
