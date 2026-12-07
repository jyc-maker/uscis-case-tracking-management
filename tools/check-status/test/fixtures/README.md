# Test snapshots

Except `live-result.html` (copied from the live page, receipt replaced), these HTML files are **synthetic**. They were written from the page layout
described on 2026-12-07 (alert banner, status heading with a paragraph under it,
"Enter Another Receipt Number" box, "Related Tools" cards), not saved from the
live site. Replace them with real saved snapshots when you can, keeping the
placeholder receipt number `IOE0000000000`. Never commit a real client receipt
number.

- `result.html`: a finished lookup showing a status.
- `error.html`: the page's error for an empty or bad receipt number.
- `blocked.html`: an access-denied page, used to check the tool stops.
- `app.html`: an interactive copy of the lookup form for the end-to-end test.
  The button stays disabled until the box has text, and the result appears in
  place after a short delay, like the real page.
