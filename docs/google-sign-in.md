# Private Google sign-in

The web address belongs to a private installation serving one shared
itinerary. Local files stay on their original device. The local planner
continues to work without an account.

## Open a trip

Choose **Continue with Google** using the invited account. A successful
sign-in opens `/shared/`, the synchronized view of the itinerary. Opening
that path in a new browser goes to sign-in. Neither the URL nor a Google
account alone lets someone see the trip. A different account cannot claim
an invitation. Use the primary Google address, without a forwarding alias.

## Invite or remove someone

The owner opens **Manage access**, enters the exact Google account email,
chooses **Can view** or **Can edit**, and selects **Invite**. Share the
sign-in link shown there separately. Saving an invitation sends no email.
The first successful Google login activates the invitation.

Use **Remove** and **Confirm removal** to revoke a pending or active
invitation. To change permissions, remove the guest and invite them again.
The guest needs a fresh sign-in. Removal drops trip membership and chat
grants. It retains the identity in Firebase Authentication. Only the owner
can see the invitation list. A shared address does not convey ownership.

## Configure an isolated installation

Start from the [private pilot](private-pilot.md) with the free personal
projects, Firestore rules, validated production origin and limited runtime
identity from that guide. Keep user creation and deletion by end users
disabled and use one Firebase user per email. Leave billing unlinked.
Free quotas can interrupt use. Continue to use only fictional trip contents.

1. Enable [Google in Firebase Authentication](https://firebase.google.com/docs/auth/web/google-signin).
   Set the public app name and an approved support address. Add the exact
   deployed hostname to Authorized domains. Disable password and anonymous
   sign-in and retire the synthetic accounts. Do not share a project with
   another product.
2. As a trusted operator, pre-provision the owner's verified Google identity
   in Firebase Auth. Bind the Google provider subject to the Firebase UID.
   Verify the subject and the account independently. Never accept a claimed
   owner from a browser, email parameter or first sign-in.
3. For an existing test trip, confirm the intended trip and previous
   membership before migration. Atomically set `tripAccess/{tripId}.ownerUid`
   and the owner's `members/{uid}` role to `owner`. Remove previous test
   memberships and invalidate any previous invitations and grants. Leave the
   trip contents, versions and receipts intact. Check the final access list.
4. Allow the dedicated runtime to get and create Firebase Auth users for
   pre-provisioning invited email addresses. It needs no user updates,
   deletion or project administration. Only the server reads or writes
   `tripAccess/{tripId}/googleGuests`. Each guest is bound to a Firebase UID
   and a normalized, verified Google email. The owner can revoke it without
   redeploying. Keep Firestore client access to this collection denied.
5. On the separate planner project's production environment set
   `PILOT_AUTH` to `google` and `PILOT_UIDS` to just the owner's Firebase UID.
   Keep the other settings from the installation guide. Use the project's
   public Web API key for `PILOT_WEB_KEY`. No Google OAuth client secret
   belongs in the planner bundle. Use only the exact project auth domain.
6. With both locked installs present, run the suites from the deployment
   guide. The build bundles Firebase Auth from the locked cloud development
   dependencies into the login script. Deploy only the printed directory.

```sh
node scripts/build-private-pilot.mjs --with-google
node scripts/check-private-pilot.mjs "$pilot_origin" --with-google
```

Run the second command after deployment. Add `--with-remote` to both
commands only for an installation with the [separate issuer](claude-pilot.md).
The Google mode and runtime settings must agree. After an upgrade check
the live alias, sign-in, owner controls, an uninvited session, a revoked
session and sign-out. For rollback use a previously verified Google build
with compatible access controls. If none exists, keep the site unavailable
while repairing it. Never enable the old test passwords as a fallback.
