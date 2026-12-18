# Community itinerary templates

Use a template to share a public route. Use a private backup if you need
to recover the trip with its dates, travelers and records. A template
never grants anyone access to the source.

## Export a public route

1. In the offline planner or signed-in owner planner, open a trip with at
   least one scheduled activity. Choose **Export template** beside the
   backup action. An undated plan with scheduled days works too.
2. Set a public title and a credit you may share. The form starts with a
   generic title and anonymous credit. It does not suggest the trip title,
   your account details or a traveler's name.
3. Check the names and cities. Edit a public label or uncheck the stop.
   An omitted stop leaves its day in place. A blank city is allowed.
   Recognizable private labels are cleared, and a cleared name starts
   unchecked. Supply a new public name before including it.
4. Read **Included in the file**. Check the box after reviewing every
   entry, then choose **Download template**. An edit resets the check.
   Cancel any time before downloading to leave the private trip untouched.
5. Share only the reviewed JSON with the intended recipients yourself.
   The planner does not publish it or send it to a community service.

The signed-in planner verifies ownership and the saved trip revision
before opening a review and again before downloading. This also applies
to **Download places** on a completed trip. Each check sends the trip ID
and revision to the private planner. The reviewed labels, credit and file
stay in the browser. If the connection fails, try again. If the account
or itinerary changed, reopen the latest trip as its owner and review it
again. The standalone planner still works without a connection.

If you click plain text while the access check runs, the review still
opens. If you move to another control or start editing, the planner
pauses the review and leaves your focus there. Choose **Export template**
or **Download places** again for a fresh check.

Viewers and editors open a separate shared view without these export
actions. Someone who can read the itinerary can still copy visible text.
Sign out and close private tabs before handing over a shared device.

Keep addresses, contacts, aliases tied to real accounts, references,
sensitive destinations and other identifying details out of public text.
Automated screening can miss personal details and can mistake a public
label for a private one. A combination of safe-looking stops can identify
a person. Check the route as a whole. Any recipient can retain the file.

## Import your own copy

1. In **My trips**, choose **Open template** and select the JSON. The
   browser validates it locally. A preview does not create a trip.
2. Check its version, credit, fields and day-by-day contents. Credit is
   supplied by the author. The planner cannot verify the attribution or
   grant permission to redistribute someone else's work. Keep the original
   file if you need the credit later.
3. Close the preview to discard it or choose **Use this template**.
   Supply a valid start date, name and optional destination and travelers.
   A destination fills cities that were left blank.
4. Choose **Create trip**. The new itinerary gets its own trip, day, place,
   activity, traveler and revision identifiers. Its calendar starts on
   the date you selected. The hosted owner planner saves this new trip
   privately in the signed-in account. Invite guests separately if needed.

No import brings in existing permissions, payment records, completed
visits, reservations, private notes or pending stops. Credit stays in the
template. Editing or deleting the copy cannot edit the original file or
trip. A shared guest cannot import into the owner's planner.

If a file is rejected, check the exact fields and version below, remove
any sensitive text, and retry with a smaller file if needed. Do not
rename a backup or receipt to make it a template. If a save is interrupted,
check **My trips** before starting over. Retrying the same unchanged form
reuses its pending trip identity. If the hosted planner rejects a file
for size or invalid details, the form keeps that error and your entries.
When the outcome is uncertain, the planner checks for a saved copy.
An unsuccessful check leaves the original save error visible.

## Version 3 file format

Save one UTF-8 JSON object of at most 1 MiB. Unknown fields, repeated
object keys, unsupported versions and IDs at any level are rejected.
Text limits are measured in UTF-16 code units. The client renders public
text literally and never follows an embedded link.

| Object | Required fields | Rules |
| --- | --- | --- |
| Template | `schemaVersion`, `kind`, `title`, `attribution`, `days` | Numeric version 3, kind `itinerary-template`, nonblank public title up to 150 units and credit up to 100 |
| Day | `offset`, `stops` | Consecutive, zero-based integer offsets in array order. At least one day and at most 36,600 days |
| Stop | `kind`, `name`, `city` | Kind `meal` or `visit`, nonblank public name up to 200 units, city up to 150 units or an empty string |

A day can be empty. Include at least one scheduled stop in the whole file.
The file carries no dates, time zones, prices or precise location fields.
Repeated place names are allowed. Each occurrence becomes a separate stop.

```json
{
  "schemaVersion": 3,
  "kind": "itinerary-template",
  "title": "Market walk",
  "attribution": "Anonymous",
  "days": [
    {
      "offset": 0,
      "stops": [
        { "kind": "visit", "name": "Clock tower", "city": "" },
        { "kind": "meal", "name": "Market lunch", "city": "" }
      ]
    }
  ]
}
```

The parser screens all versions for obvious contact details, booking
references, links, dates, control characters and some address patterns.
Export also screens traveler names and booking references. A private
title or note matching a public label can clear that draft label initially.
A title matching an existing city or destination and a short note embedded
in a longer name can remain visible for review. Owners can re-enter
ordinary place names and confirm the reviewed text. Known traveler
names, provider references and unsafe contact patterns remain blocked.
Screening supplements the owner's explicit review.

## Compatibility and optional examples

Version 2 uses the same days and stops as version 3. It omits
`attribution` and requires the exact title `Saved itinerary`. Completed
trips retain this format for **Trip summary → Download places**. Use
**Export template** for public credit and editable labels.

Version 1 requires `schemaVersion` equal to 1, `kind` equal to
`itinerary-template`, a public `title`, `exampleOnly` equal to true,
a supported `currency` and ordered `days`. Each day also has a public
`area` up to 150 units. A stop has `kind`, `name` and `estimateMinor`
instead of a city. The estimate must be a nonnegative safe integer.
The area becomes a location and estimates remain planned costs.
Neither earlier format requires author credit.

The default build and the hosted owner build contain no examples.
With the optional source files present, run
`npm run build -- --with-example` and choose **View New York example**.
Use **Fictional templates** in that preview to change itineraries.
The optional package contains these project-authored examples.

- [New York in Three Days](../examples/new-york/template.json) uses public
  places, a fictional schedule and illustrative prices.
- [A day in Lantern Harbor](../examples/harbor/template.json) demonstrates
  an attributed walk and one meal in a fictional town.
- [Two mornings in Juniper Vale](../examples/highlands/template.json)
  demonstrates consecutive days and a fictional hillside itinerary.

The optional script loads only on request. Rebuild without the flag to
remove it. Removing the entire examples directory produces the same
empty client, even if the optional flag is passed. Distribution review
of an example package requires all three original, pinned JSON files.
