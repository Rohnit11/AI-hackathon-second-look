# SecondLook — stage runsheet

Two minutes on the Zara Purl Knit Quarter-Zip page. Every number below comes
from the recorded freeze of 14 Sep 2026 (`data/demo-freeze.json`, 9 recorded,
0 synthesised), not from the old headroom estimate.

**The stage page changed on 14 Sep.** It was the H&M brossée page, chosen when
headroom was a prediction. Recorded against the real model, brossée removes
NOTHING — it reorders 7 of 10 but keeps all ten, so "the AI strips the filler"
is no longer true there. Purl Knit removes 4 of 10 and still sits on the deep
109-item Knitwear pool. brossée is now the second page.

---

## The eight demo pages

Eight URLs, nine entries — the Zara flare jeans are two separate entries
sharing one URL, told apart by which swatch is selected.

1. **Zara — FLARE FIT JEANS**
   Two entries, one URL — the colourway is chosen with the swatch:
     · Flare Fit Jeans (Charcoal)
     · Flare Fit Jeans (Mid-blue, the page default)
   <https://www.zara.com/fr/en/flare-fit-jeans-p00840444.html>

2. **H&M — Regular Jeans**
   <https://www2.hm.com/fr_fr/productpage.1309974005.html>

3. **Zara — RELAXED FIT WOOL BLEND COAT**
   <https://www.zara.com/fr/en/relaxed-fit-wool-blend-coat-p08281615.html>

4. **Mango — Manteau laine croisé boutons**
   <https://shop.mango.com/fr/fr/p/homme/manteaux/laine/manteau-laine-croise-boutons/37047884/57/00>

5. **Zara — PURL KNIT QUARTER-ZIP JUMPER**  ← **STAGE PAGE**
   <https://www.zara.com/fr/en/purl-knit-quarter-zip-jumper-p03332310.html>

6. **H&M — Pull Regular Fit à la finition brossée**  ← **SECOND PAGE**
   <https://www2.hm.com/fr_fr/productpage.1341516004.html>

7. **H&M — T-shirt Relaxed Fit en interlock**
   <https://www2.hm.com/fr_fr/productpage.1351218002.html>

8. **Mango — T-shirt 100 % coton regular-fit**
   <https://shop.mango.com/fr/fr/p/homme/t-shirts/basiques/t-shirt-100-coton-regular-fit/37064462/01/00>

> **Quota: this key is 5 requests per minute, not 15.** Every product page you
> open spends one. Do not click through more than three in the ten minutes
> before you present. In Demo mode nothing is called and this does not apply.

---

## Before you walk on

1. **Decide demo mode, once, and check the icon.** Options → Demo mode.
   The toolbar icon shows an orange **DEMO** badge when it is on. That badge is
   the only indicator visible with the panel shut — look at it before you start.
2. **If you want the real AI side, record it first.** Put your key in
   `config.local.js` (gitignored, stays on this machine):

       GEMINI_API_KEY: 'AIza…',

   then `node tools/build-demo-freeze.mjs` — no env var needed.
   **Done — recorded 14 Sep, 9 of 9, against gemini-3.6-flash.** Only re-run
   this if the catalogue or the demo pages change. Without a key the AI half
   falls back to a deterministic stand-in and the banner says so.
3. `node tests/demo-urls.mjs` — then open the six it cannot judge in a browser.
4. **Mind the quota** — see the warning under the URL list above.

---

## The sequence

### 0:00 — open the page, panel shut
`https://www.zara.com/fr/en/purl-knit-quarter-zip-jumper-p03332310.html`
Let it settle. **Glance at the toolbar icon** to confirm which mode you are in.

### 0:10 — click the toolbar icon
The panel slides in. Ten cards paint from the local ranking immediately — no
spinner, and that is the point worth saying out loud: *"this ran on the machine,
with no network."* Ten out of **109 knitwear listings**, not ten out of ten.

### 0:25 — the top card
**dl-501**, the navy Zara purl-knit quarter-zip, EXACT MATCH at 98%. Point at
the saving and the impact footer.

### 0:40 — open the debug strip, read the colour
> colour: Navy (high, selected colour swatch)

Zara publishes no JSON-LD and no colour meta tag. The colour comes from the
swatch the shopper actually clicked — and it has to, because **Zara's page title
does not update when you switch colourway.** Click Charcoal on the flare jeans
and the title still says Mid-blue nine seconds later. Reading the title would
have shown the wrong colour on every soft switch.

### 1:00 — PAUSE HERE. The toggle.
Click **Local**. Wait a beat, let the cards settle, *then* talk.

Ten results, ranked by the on-device scorer. Position 4 is a charcoal cable
knit, 8 is another, 9 is an ice-blue turtleneck, 10 is a navy crew neck. Same
category, close on the numbers, not the thing.

### 1:20 — click **AI verified**
**Ten cards become six.** That is the moment — it is visible from the back of
the room. The four that go are the two cable knits, the turtleneck and the crew
neck. What survives is re-graded:

- **dl-501** EXACT MATCH 98% — *"Exact same Zara purl knit navy quarter-zip jumper in cotton."*
- **dl-503** SAME MODEL DIFFERENT COLOUR 95% — *"Same Zara purl knit quarter-zip jumper model in grey marl."*
- **dl-502** SAME MODEL DIFFERENT COLOUR 95% — *"Same Zara purl knit quarter-zip jumper model in ecru."*
- **dl-505 / ls-0216 / ls-0140** CLOSE ALTERNATIVE 85 / 82 / 80%

All three badge types on one screen, in order, with a reason under each.

**The sentence the whole pitch is for:** local ranking gets you close; the model
is what throws out what does not belong and says how close the rest are, in
words a shopper can act on.

### 1:40 — the caption under the toggle
> AI removed 4 irrelevant results and reordered 3

Generated, not scripted.

### 1:50 — land it
Every card links to a real marketplace search. Local-first means the panel works
with the wifi off; the model is additive, never load-bearing.

---

## If you have longer: the second page

**H&M — Pull Regular Fit à la finition brossée**
`https://www2.hm.com/fr_fr/productpage.1341516004.html`

This page removes nothing — it keeps all ten and reorders seven. Do not promise
removals here. What it shows instead is **grading**, and the reasons are the best
in the set at explaining degree:

- *"Same H&M regular fit brushed jumper model, but in charcoal."* (95%)
- *"Navy jumper, but has a half zip collar instead of crew neck."* (65%)
- *"Navy jumper from Zara, but quarter zip style in cotton."* (60%)

Confidence runs 98 → 60% down the list. Local mode cannot express any of that.

It also carries the strongest extraction story: H&M ships **185 variants** on
this product and the URL's article code is what picks the right one. Read the
first variant instead — which is what it used to do — and you get
"Beige clair chiné" on a page that is plainly dark navy.

---

## What the debug strip should read

Same page, four states. The AI clause is the one that tells you where you are.

**Live call just happened**
```
… · AI: gemini-3.6-flash in 912ms · tokens: quarter zip jumper purl knit
```

**Cached — no call was made** (you have already scanned this product)
```
… · AI: gemini-3.6-flash (cached) · …
```

**Demo mode** — this is what you will see, the freeze is recorded
```
… · AI: FROZEN demo set (recorded from gemini-3.6-flash), 4 dropped as not relevant · …
```
If it ever says `(stand-in, not a recording)`, the freeze was rebuilt without a
key. Re-run `./tools/record-freeze.sh`.

**Rate limited / no key** — cards still there, AI half of the toggle disabled
```
… · AI: local ranking — rate limited: … · …
… · AI: off — no API key — add one in the extension options · …
```

The full strip on the **stage page** reads:
```
mode: AI verified · filter: filtered to the same category · corpus: 290 ·
read from: og · colour: Navy (high, selected colour swatch) ·
gender: unknown — no penalty applied ·
AI: FROZEN demo set (recorded from gemini-3.6-flash), 4 dropped as not relevant ·
tokens: quarter zip jumper purl knit
```
`gender: unknown` is expected on every Zara page and costs nothing — it is a
penalty on mismatch, never a filter. Say so if a judge asks.

On the **second page** (brossée):
```
… · read from: json-ld (ProductGroup) + og ·
colour: Navy (high, json-ld variant matching the url) ·
gender: Men's (json-ld audience) · AI: FROZEN demo set (recorded from gemini-3.6-flash) · …
```

**A timing means a live call. `(cached)` means none. `FROZEN` means neither.**

---

## If something goes wrong

| Symptom | What it is | Do this |
|---|---|---|
| Panel says *"Reading the page…"* then *"Nothing came back from this page"* | The content script never reported. 9s watchdog fired. | **Rescan**. |
| *"Could not read this page"* | The extractor threw and ran out of retries. | **Rescan**, then move to the Zara coat page. |
| AI half greyed out, cards fine | Rate limited or no key. Expected. | Say "the model is additive" and carry on in Local. |
| *"Not a product page"* | Soft navigation landed on a listing page. | Open the product URL directly. |
| Orange DEMO banner you did not expect | Demo mode is on. | Options → untick, then **Rescan**. |

**If the stage page itself fails:** fall back to **H&M — Regular Jeans**
(`https://www2.hm.com/fr_fr/productpage.1309974005.html`). It has the largest
recorded delta of all nine — removes 4, reorders 5 — but the Denim pool is only
10 listings, so do not say "out of 290" on it; say "out of the ten pairs of
jeans in the catalogue" or skip the number.
