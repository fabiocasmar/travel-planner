# Optional private files and recovery

The standalone planner ships with no attachment service or file panel. The
optional adapter is for a verified shared session. A cloned project starts
disabled. Testing uses fictional data on a loopback Firestore emulator.

## Private storage

- A verified owner or editor can choose **Save private file**. Only the
  uploader can list or download that file, including when another person
  owns the trip. A viewer cannot upload, delete or create a recovery copy.
  Every operation checks current membership inside the transaction.
- Files are stored separately under the trip in a server-only collection.
  Direct client reads, lists and writes are denied by the existing rules.
  The service accepts no user-selected path, owner, filename or role.
  The original filename stays on the device. Client errors omit inputs and
  administrative diagnostics.
- Each file is limited to 256 KiB. A trip holds up to 16 active files so
  revocation can remove a member's entire collection in one transaction.
  Use printable UTF-8 text or a metadata-free PNG. PNG support is limited
  to non-interlaced, 8-bit RGB or RGBA with at most 2,048 pixels per side
  and 1,048,576 pixels total. No PDFs, arbitrary archives or uploaded backups.
- The server checks canonical encoding, declared type, content, SHA-256,
  scope and expiration. PNG validation also checks chunk checksums, bounded
  decompression and scanlines. Downloads are checked again in the browser
  and saved as binary attachments. The checks detect corruption. They do
  not encrypt files or protect against a compromised server administrator.
- The panel offers 1–30 days of retention. The server denies access as soon
  as a file expires. The next upload or **Purge expired files** removes the
  expired bytes. There is no background deletion job. Membership revocation
  removes that person's files in the same transaction. Previously downloaded
  copies remain under the recipient's control.

## Recover a trip

1. As owner, choose **Save recovery copy**. The server serializes only the
   committed shared plan in the existing version 1 backup format. Personal
   checklists, private notes, unsynced edits, provider codes, other documents,
   invitation data, profiles and wishlists stay out. Shared names and
   financial records can remain, so keep the copy private.
2. Choose **List my files** and download the recovery JSON before deleting
   the trip. Use **Restore backup** in a fresh local planner. Check dates,
   activities, payments and reservation status. Existing trip IDs cannot be
   overwritten. Use a place template for sharing instead of sending a backup.
3. The trusted administration service can call
   `deleteTrip(token, tripId, { base: baseOf(trip), confirmed: true })`.
   Only the current owner can delete. The marker, plan parts, versions,
   receipts, files, memberships and invitations are deleted together. A stale
   base, transaction size failure or interruption leaves everything intact.
   The browser's file endpoint has no whole-trip deletion operation.
4. If sharing again, migrate the restored trip explicitly. Invite members
   again. Old grants, files and invitations are absent from the new copy.

## Integration and verification

After configuring [trip access](cloud-access.md), the trusted session host may
register `createPrivateFileHandler({ enabled: true, access })` from
[the server module](../cloud/files.mjs) as the `privateFiles` extension. The host
supplies the verified session token and current trip ID separately from the
request. Never expose the Admin adapter or accept either value from the body.

Mount [the optional panel](../src/integrations/private-files.mjs) with
`mountPrivateFiles(container, { enabled: true, client, role })`. The client
must return the handler response from `client.extension('privateFiles', input)`.
Call the returned disposer on sign-out, revoked access or a trip change.
The panel sends nothing until a traveler acts. No receipt extraction,
reservation parsing or assistant access is enabled.

Run `npm run test:cloud` for server and rule tests, and `npm run verify`
for browser, package and privacy checks. Live authentication, storage costs,
production retention policy, deployment and real devices remain unverified.
