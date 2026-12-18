# Private Google sign-in

The full web planner uses one personal Google account as owner. The owner
can keep multiple private trips and manage a separate guest list for each.
The standalone planner works offline without an account. Local files and
browser data stay on the original device unless you import them.

## Open a trip

Choose **Continue with Google**. The owner opens **My trips** at `/planner/`.
Create a trip or idea, or use **Restore backup** to import an existing trip.
Restore cannot overwrite an existing ID. Download a backup before deleting
a trip. The original pilot is required for owner authorization and cannot be
deleted. Archive it to move it out of the active list.

Only the owner can restore a deleted trip or idea from **My trips → Trash**.
Restoration expires after 30 days. A daily authenticated job removes
expired copies even without a sign-in. Opening **My trips** or using
Trash also checks for expired copies. For deployment and failure
handling see [Trash cleanup](validation/r05.md#daily-cleanup).
Choose **Delete forever**
in Trash to remove a copy early. Recovery includes the trip settings,
shortlist and scenarios. Invite guests and authorize assistants again to
share a restored trip.

A trip over the [recovery size limits](validation/r05.md) stays active.
Cancel to download a backup, or acknowledge the warning and choose
**Delete permanently (no recovery)**. The server verifies the size and
current trip revision again. A full Trash requires freeing space.

The hosted planner needs a connection. Wait for **Saved to cloud**.
When you return to an open trip, the editor checks for newer revisions.
Choose **Reload trip** to see them. The server checks the revision on every
save. The shared day view at `/shared/` receives live changes.
Use **Open shared view** on the intended trip to switch it. To connect a
personal assistant, choose **Assistant setup** and **Use this trip**.
Follow the [owner consent and approval guide](claude-pilot.md#traveler-steps).
Switching changes the selected collaboration for this browser. Reopen any
older shared tab before using it again. A session lasts at most 30 minutes.

Guests get **Shared with me** or open an authorized trip from its individual
link. A trip ID in the link only selects from authorized trips. Use the
primary Google address, without a forwarding alias. If an invitation was
added after signing in, sign out and sign back in with the invited account.

## Recover an unfinished form

While creating or editing a trip, activity or expense, wait for **Draft saved
in this tab** before reloading. The editor hides saved details if it
detects an expired session when you return to the tab, compare drafts
or check a payment after a missing reply. Copy **Your unsaved input**
before choosing **Sign in again**.
Keep a manual copy when draft storage is blocked or another form holds the
tab's draft. A save you start yourself can still take you directly to
sign-in when the session has expired.

Sign in as the same owner in the same tab. Open the original trip if prompted. Choose
**Recover draft**, check your entries and save. Select profile fields and
confirm any warnings again. If the saved trip changed, choose **Compare
changes**. Older drafts without the original values still support **Review
draft** so you can copy your entries.

The tab can hold one encrypted draft per owner for 30 minutes after the last
successful draft update. Another form cannot replace it. **Discard draft**,
canceling the original editor or saving successfully removes that draft.
Explicit sign-out clears draft access for tabs in this browser profile.
It leaves other browsers and devices signed in with their own drafts.
Automatic login expiry lets the same owner sign in again to recover the form.

If **Draft recovery unavailable** appears, keep the form open and save
manually. A failed draft update discards the earlier copy when storage
permits. Check recovered values before saving. If sign-out is unconfirmed,
retry it before leaving the device. Recovery depends on browser cookies,
tab storage and encryption. Closing the tab, switching devices or leaving
before encryption finishes can lose recent edits. Only **Saved to cloud**
confirms that the trip was updated.

## Resolve a concurrent edit

If the trip changed while you were editing its details, an activity or an
expense, compare **Your draft** and **Saved trip**. The original value appears
with each changed field. Edits to other fields stay on the saved trip. For a
field you both changed, the saved value stays selected until you choose
**Use mine**. Read the full choice because related values such as a split
and its shares can change together.

**Reload trip** refreshes the workspace and keeps a stored draft, even when
a comparison is open. Choose **Discard draft and reload** to delete it and
take the saved version. Choose **Reapply reviewed changes** to keep editing.
The planner checks the revision again and reopens your form. Review the
result, confirm any new warnings and save. If another edit arrived during
review, compare again. A temporary connection failure when you return
to the tab leaves your choices in place. They apply only to the revision
you reviewed. Reloading or reapplying trip details keeps your current
day when it still exists.

When a traveler is renamed, a planned stop moves or a deposit is
corrected, the reopened expense shows the current label for the selected
record. Check the payer, planned item and deposit before saving. A
replacement with the same name still requires a new selection.

If another session adds travelers while you edit an equal or exact split,
the comparison shows their shares. Your draft leaves each new traveler
unchecked for equal shares or blank for exact amounts. If the saved
expense already assigns someone a share, compare both versions before
choosing **Use mine**. Reapplying only reopens the form. Check each
traveler and amount before selecting **Save expense**.

A moved, removed or completed activity cannot be recreated from a stale
edit. Changed dates, currency or payment options may require a new form.
If a response goes missing, wait for the check. Save, Cancel and Escape
stay locked during confirmation. If the editor cannot confirm a new
payment or activity, it keeps the original ID and stays open. Choose
**Check again** after reconnecting. If a later revision is missing the
record, explicitly discard or reapply your draft. **Reopen planner** loads
the trip from the server. You may lose unsaved changes if tab recovery is
unavailable. If the session ends during the check, sign in again after
copying your changes. Check the saved expense before entering another
payment. The server may already have accepted the first one.

If an activity may have been saved and then undone in another session,
review the latest itinerary. Only select **Add this activity again** if
you want to restore it. Reloading the page or seeing a newer revision
requires a fresh decision. Reapplying still requires a separate save.

If the server denies access or returns the wrong trip or an older version,
the planner hides the saved details and blocks saving. Other dialogs
close, including a pending date confirmation. Only trip, activity and
expense forms offer a copy of your unsaved changes. Select and copy
**Your unsaved input** before leaving. Linked selections omit names and IDs.
An ellipsis hides saved text and repeated words or numbers. The copy
keeps text in previously empty fields and additions that the planner can
separate from saved text. Replacements, partial deletions and ambiguous
edits can appear as **Edited (saved text hidden)**. Clearing the whole
field shows **Empty**.

Returning to the tab keeps your selection. Choose **Check again** to
verify access before continuing. The editor retains the full change in
memory for a successful retry. If the session expired and draft storage
is unavailable, hidden edits cannot be recovered after leaving the page.

If **Add dates** loses the save response and cannot check the result, keep
the review open. Retry **Apply dates** after reconnecting to reuse the same
dated copy.

## Invite or remove someone

The owner opens **Manage access**, enters the exact Google account email,
chooses **Can view** or **Can edit**, and selects **Invite**. Share the
sign-in link shown there separately. Saving an invitation sends no email.
The first successful Google login activates the invitation. Guests start
with itinerary access. **Share spending** and **Share reservations** are
independent options. An editor can change activities, move visits and
confirm visits. **Edit schedule** opens day, time, duration, destination
and transport controls. Review [schedule conflicts](validation/r17.md)
before saving. Adding expenses also requires spending access. Sharing
spending reveals traveler labels, who paid, shares and beneficiaries,
reimbursements and the shared forecast. Only an explicit traveler link
can preselect a guest as payer. The guest can choose a different traveler
for each payment. Review the [shared expense workflow](validation/r15.md).
Private notes, provider references, checklists, cash settings, comparisons,
profile, wishlist and guest lists stay with the owner. Only the owner can
connect remote chat on this installation. Review the proposed scope first.
Keep sensitive information out of shared text fields.

Use **Change access** to edit permissions. A change requires a fresh
guest sign-in and preserves the guest's traveler link. Use **Remove** and
**Confirm removal** to revoke a pending or active invitation. This removes
trip membership, any traveler link and chat grants. The identity remains
in Firebase Authentication. Only the owner can see the invitation list.

## Link a guest to a traveler

In **Manage access**, find the pending or active account on this trip.
Choose the traveler by position in the trip roster, then choose **Save
traveler**. The position distinguishes people with identical names.
If unsure, leave **No linked traveler** selected. An unresolved guest
keeps the permissions you granted.

To reassign, choose a different traveler and save. To unlink, choose
**No linked traveler** and save. The guest sees only their own link in
the shared view. The link applies to this trip only. It does not change
the account's role or the trip's financial records. After changing the
roster, review any unresolved links. Changing one of several identically
named travelers can clear links for all of them. Select the right traveler
again and save each link explicitly. If the traveler list or invitation
changes while the picker is open, use **Refresh access** before choosing
again. See [traveler links](validation/r14.md) for checks and privacy
boundaries.

## Configure an isolated installation

Start from the [private pilot](private-pilot.md) with the free personal
projects, Firestore rules, validated production origin and limited runtime
identity from that guide. Keep user creation and deletion by end users
disabled and use one Firebase user per email. Leave billing unlinked.
Free quotas can interrupt use. Keep separate backups and use fictional
trips for testing. This personal installation has no automated recovery
service. The operator can read stored data. Avoid storing identity documents,
passwords, payment credentials and sensitive booking information.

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
node scripts/build-private-pilot.mjs --with-google --with-planner
node scripts/check-private-pilot.mjs "$pilot_origin" --with-google --with-planner
```

Run the second command after deployment. The single-trip build omits
`--with-planner` on both commands. It opens the original `/shared/` view
directly and cannot load other trips. The multi-trip build uses the existing
Firestore trip parts, membership and revision markers. Keep the default
deny rules on `plannerPrivate`, `plannerGuests`, `plannerRevisions`,
`plannerManifests`, `plannerTrash` and `ownerOptions`. Both deletion paths
remove all grants and invitations. Only a move to Trash saves a recovery copy.
A revision counter prevents stale tabs from overwriting a restored trip. Backup files exclude owner settings,
guest lists, comparisons and provider references.

Add `--with-remote` to both
commands only for an installation with the [separate issuer](claude-pilot.md).
The Google mode and runtime settings must agree. After an upgrade check
the live alias, sign-in, owner controls, an uninvited session, a revoked
session and sign-out. For rollback use a previously verified Google build
with compatible access controls. If none exists, keep the site unavailable
while repairing it. Never enable the old test passwords as a fallback.
