# SecondLook — Chrome extension

Manifest V3. Detects the garment on a retail product page and ranks second-hand
alternatives from `resale-data/`. Ranking is deterministic and local; Gemini
Flash re-ranks on top when a key is available, and is never required.

## Load it unpacked

1. Open `chrome://extensions`.
2. Turn **Developer mode** on (top right).
3. Click **Load unpacked** and choose this `SecondLook/` folder — the one with
   `manifest.json` in it.
4. Pin the icon: puzzle-piece in the toolbar → pin **SecondLook**.
5. Open a product page on one of the seven target sites, then **click the
   SecondLook icon** to open the side panel. Leave it open; it follows you.

Chrome 114+. Nothing to download, nothing to warm up.

After editing any file, hit the reload arrow on the extension card **and**
reload the retail tab, so the content script is re-injected.

Chrome re-reads the options page every time you open it but keeps the service
worker running whatever it loaded, so editing `background.js` and pressing Test
without reloading gives you a fresh page talking to stale code. The worker
fingerprints its own sources and the Test output says so in block capitals when
that happens — but the reload arrow is still the fix.

## The Local / AI toggle

The header carries a two-state switch: **Local** and **AI verified**. It defaults
to AI whenever Gemini answered.

Every payload the worker sends carries **both** result sets — `local` and `ai` —
plus a `delta`. Switching re-reads an array already in memory: no message to the
worker, no refetch, no second Gemini call. Measured at ~6 ms from click to
painted.

| | Local | AI verified |
|---|---|---|
| ordering | by raw score | Gemini's, match_type then confidence |
| the chip on each card | `score 1.523` | EXACT MATCH / SAME MODEL DIFFERENT COLOUR / CLOSE ALTERNATIVE |
| reason line | locally composed from the signals used | Gemini's rewrite |
| confidence bar | local score mapped to 0-100 | Gemini's own 0-1 |
| rows | all 10 | NOT_RELEVANT removed |

Local mode shows the score rather than a badge on purpose: the local ranker
sorts by a number and holds no opinion about what a match *is*. Putting EXACT
MATCH on a locally ranked card would claim a judgement nothing made.

Cards are kept as DOM elements across the switch and moved with FLIP, so rows
visibly travel to their new positions and dropped rows fade where they stand
instead of vanishing under the cards closing over them. `prefers-reduced-motion`
skips all of it.

When Gemini is off, unavailable or rate limited the AI half is disabled and the
caption says which — the panel still shows the full local ranking. There is no
state in which it empties.

## Which page to demo

```bash
node tests/ab-demo.mjs                      # headroom, no key needed
GEMINI_API_KEY=... node tests/ab-demo.mjs   # the real per-page delta
```

## Gemini

Optional. Without it the panel works exactly as it does with it, minus the
re-ranking, the rewritten reason lines, and the "Verified by AI" mark.

Two ways to set the key, storage wins over the file:

- **Settings page** — `chrome://extensions` → SecondLook → *Extension options*,
  or right-click the toolbar icon → *Options*. Paste, Save, then **Test** to
  make one real call and see the actual error if it fails.
- **`config.local.js`** — gitignored, useful for pre-loading a demo machine.
  `config.example.js` is the committed template.

Free key, no card: <https://aistudio.google.com/apikey>.

Every failure path — no key, wrong model, 429, timeout, blocked prompt, a
thinking budget that ate the whole output allowance, malformed JSON, a response
naming listings we never sent — falls back to the local ranking with the
locally composed reason strings. The debug strip at the bottom of the results
says which happened.

**Test prints everything.** HTTP status, the complete response body verbatim,
`promptFeedback`, `finishReason`, `safetyRatings`, `usageMetadata` (including
`thoughtsTokenCount`), and every attempt on the retry ladder. It summarises
nothing: a summary is what once reported a local category miss as though it
were an API error.

The default model is **`gemini-3.6-flash`**, set in one place
(`DEFAULT_MODEL` in `background.js`) and overridable from the Options page.
A profile that still has the old `gemini-3.8-flash` default saved in
`chrome.storage.local` is moved onto the current one and told so on the Options
page, because stored settings outrank every default in the source.

Two model-family details the call handles for you. Gemini 3 Flash has thinking
on by default and `maxOutputTokens` counts thought tokens against the same
budget, so the request pins thinking down per family:
`thinkingConfig.thinkingLevel: "MINIMAL"` for `gemini-3.*`,
`thinkingConfig.thinkingBudget: 0` for `gemini-2.5.*`, under an 8192-token
ceiling. Both live INSIDE `thinkingConfig` — the v1beta discovery document
gives `GenerationConfig` no `thinkingLevel` property of its own, and
`thinkingLevel` is an enum whose names are upper-case. Sending
`{ thinkingLevel: "low" }` at the top level, as this once did, is an unknown
field and a bad enum name, and the 400 it earns used to fall back to a request
with thinking un-pinned — which is how thinking ate the budget and every page
reported "model did not return a JSON array".

If the API rejects a knob, the call walks a named ladder — `full` →
`no-schema` (schema dropped, **thinking still pinned**) → `bare` — and records
which rung worked in the debug dump. `GEMINI_API_KEY=... node
tests/gemini-live.mjs --compare-shapes` makes one real call and prints the raw
body, `finishReason` and `usageMetadata` next to both request shapes.

## Layout

```
manifest.json
background.js              service worker: index, scoring, Gemini, panel
config.local.js            gitignored — your key
config.example.js          committed template
lib/
  score.js                 the local ranker: category filter + 4 weighted signals
  gemini.js                the Gemini call, its parser, and its validators
  taxonomy.js              page vocabulary -> corpus vocabulary
  normalise.js             raw extraction -> the object rank() expects
  describe.js              title cleaning, ported from resale-data/build-index.js
  colours.js               COLOUR_NEIGHBOURS, copied from generate-seed.js
  present.js               badge, confidence bar, saving, reason, verdict merge
  impact.js                CO2 and water figures, with their provenance
content/extract.js         JSON-LD -> og: -> title+image, plus SPA navigation
sidepanel/panel.*          the panel UI
settings/settings.*        the options page
data/listings.json         the catalogue (web accessible)
images/                    one SVG tile per listing — no network, no stock photos
tools/
  demo-listings.json       the 40 hand-written rows the demo runs on
  build-catalogue.mjs      rebuilds data/listings.json and images/
tests/                     run without a browser — see below
```

## The catalogue

290 listings: 40 hand-written around the eight demo pages (five each), plus the
250 seeded rows from `resale-data/` re-mapped onto the flat categories and left
in as background noise. The demo rows have to win on merit, not by being alone
in the file.

Rebuild after editing `tools/demo-listings.json`:

```bash
node tools/build-catalogue.mjs
```

That regenerates every image tile and rewrites every `listing_url` to a real
marketplace **search** url — brand plus garment, no colour, because a narrow
query returns an empty results page. Search urls cannot 404 the way the seeded
invented item ids did.

## How the local ranker scores

**Strict** hard filter on category first, from `lib/taxonomy.js`. If the page
does not map onto one of the catalogue's categories — or maps to one that holds
nothing — `rank()` returns an empty array and the panel says so. It never
widens the search and it never backfills across categories. A jeans page that
returns knitwear is worse than a jeans page that returns nothing.

Brand is deliberately **not** filtered on — it is a scoring signal, so a Zara
page still ranks an H&M coat instead of being narrowed to nothing.

Categories are flat: **Denim, Knitwear, Outerwear, T-Shirts**. They used to
carry a gender, which died on contact with the demo sites — Zara and Mango
product pages have no gender signal the extractor can trust, and under a strict
filter a wrong guess returns exactly the half of the catalogue that cannot hold
the answer.

Then four signals, weighted:

| signal | weight | how |
|---|---|---|
| token overlap | 1.00 | IDF-weighted cosine over the two titles, after `cleanTitle` plus EN/FR stopwords |
| brand | 0.35 | 1 for an exact match, else 0 |
| colour | 0.30 | exact 1, adjacent 0.5, unknown 0, distant −1, via `COLOUR_NEIGHBOURS`, scaled by confidence |
| gender | −0.20 | subtracted on a known mismatch. Never added, never a filter |
| material | 0.15 | 1 for the same material, 0.5 for a shared fibre word |

Relative ranking inside the category, no threshold anywhere, up to 10 results.

**Gender is a penalty, not a gate.** It used to be half the category and it
filtered, which meant a page whose gender could not be read got the wrong half
of the catalogue or nothing at all. Now an unknown gender on either side costs
nothing and a known mismatch costs 0.2 — deliberately less than colour, so a
genuine same-model match is never beaten by a same-gender near-miss. Resolved
from `audience.suggestedGender`, then the URL path, then breadcrumbs, then
title text. **Never from the site's top-level nav tabs**: Zara marks one with
`aria-selected="true"` on every product page and on a cold load it is always
WOMAN, verified on two products pulled straight out of `man-outerwear` and
`man-knitwear`.

**Colour carries a confidence.** `high` for a structured field, a labelled line
on the page, or the colour slot in the page title (`NAME - Colour | Site`, a
fixed template all three brands use). `low` for a colour merely spotted in free
text. `unknown` when nothing fires, which stays neutral. The `COLOUR_NEIGHBOURS`
adjustment is scaled by that — low confidence nudges rather than decides. Both
appear in the panel's debug strip.

## Tests

No dependencies. Run them from this folder.

`worker-boot.mjs` is the one that matters most: every other suite imports `lib/*`
directly and never loads the service worker, so a reference that only breaks at
call time inside `background.js` stays invisible to them and to `node --check`.
That is exactly how a deleted function shipped once. Run it before you trust a
green sweep.

```bash
node tests/worker-boot.mjs       # loads the real background.js and drives a product through it
node tests/demo-pages.mjs        # the rehearsal sheet: the 8 pages and their top results
node tests/demo-pages.mjs --full # plus the runners-up
node tests/score-quality.mjs     # recall@1/@3/@10 and MRR against targets.json
node tests/gemini-parse.mjs      # the response parser vs. fences, prose, junk
node tests/gemini-diagnostics.mjs # every Gemini failure path + stale-worker detection
node tests/signals.mjs           # gender never gates, colour confidence scales, delta captions
node tests/ab-demo.mjs           # which demo page differs most between the two modes
node tests/normalise-match.mjs   # site payloads, end to end
node tests/timing.mjs            # cold and warm latency
node tests/make-fixture.mjs      # regenerate the panel preview fixture
```

The panel UI, without loading the extension:

```bash
python3 -m http.server 8765
```

- `http://localhost:8765/tests/panel-preview.html` — the toggle, defaulting to AI
- `http://localhost:8765/tests/panel-preview.html?nokey=1` — AI half disabled, no key
- `http://localhost:8765/tests/panel-preview.html?limited=1` — AI half disabled, rate limited
- `http://localhost:8765/tests/panel-preview.html?empty=1` — the strict-filter empty state
- `http://localhost:8765/tests/settings-preview.html?case=thinking` — the options page's
  diagnostic dump. `?case=` takes `worker`, `stale`, `404`, `schema`, `thinking` or `ok`.

## What needs the network

Ranking does not. The corpus, the scorer and the panel are all local, so with
the wifi off the extension still detects products and still fills the panel.

**Gemini** is the only thing that does, by definition, and it fails back to
local silently. The listing images are SVG tiles bundled in `images/` — a solid
block in the listing's own colour with the brand and garment type on it — so
the panel looks the same with the wifi off.
