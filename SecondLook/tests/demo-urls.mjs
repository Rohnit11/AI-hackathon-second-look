/**
 * tests/demo-urls.mjs — are the eight retail URLs still live?
 *
 *   node tests/demo-urls.mjs
 *
 * READ THIS BEFORE TRUSTING IT.
 *
 * tests/demo-pages.mjs does NOT check the URLs. It stubs fetch and only re-runs
 * the matching against stored payloads, so it passes happily on a product that
 * was delisted months ago. CONTEXT.md used to say to run it "the morning of the
 * pitch" to catch rotation; that was false comfort and this file exists because
 * of it.
 *
 * What this can and cannot tell you, measured against these three sites:
 *
 *   Mango   RELIABLE. Server-renders og:title, and a dead URL has none.
 *   Zara    CANNOT TELL. A client-rendered SPA: it returns HTTP 200 with no
 *           og:title for a URL that does not exist. Verified against
 *           leather-ankle-boots-p12345678, an id that has never existed.
 *   H&M     CANNOT TELL. Returns 403 to a plain fetch whether the product is
 *           real or not.
 *
 * So this is a cheap pre-check, not a guarantee. Anything it reports as
 * INCONCLUSIVE has to be opened in a real browser. It prints the list to open.
 */

import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { PAGES } = await import(`file://${ROOT}/tests/demo-pages.data.mjs`);

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

/** Sites whose served HTML actually carries the product name. */
const SERVER_RENDERS_TITLE = /(^|\.)mango\.com$/;

async function probe(page) {
  const out = { label: page.label, url: page.url, host: page.hostname };
  try {
    const res = await fetch(page.url, {
      headers: { 'user-agent': UA, accept: 'text/html' },
      redirect: 'follow',
      signal: AbortSignal.timeout(25000),
    });
    out.status = res.status;
    const html = await res.text();
    const og = html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]*)"/i)?.[1] ?? null;
    out.ogTitle = og;

    if (!SERVER_RENDERS_TITLE.test(page.hostname)) {
      out.verdict = 'INCONCLUSIVE';
      out.note = res.status === 403 ? 'bot-blocked (403)' : 'client-rendered, no title in the HTML';
      return out;
    }
    if (!res.ok) {
      out.verdict = 'ROTATED';
      out.note = `HTTP ${res.status}`;
      return out;
    }
    if (!og) {
      out.verdict = 'ROTATED';
      out.note = 'no og:title — the product page did not render';
      return out;
    }
    // Compare on the product name, not the whole title: the country suffix
    // ("| MANGO France métropolitaine") changes without the product changing.
    //
    // Whitespace is flattened on BOTH sides first. Mango renders "100 % coton"
    // with a NON-BREAKING space before the %, and the fixture has an ordinary
    // one — which made a live page report as rotated on the first run of this.
    const flat = (x) => String(x ?? '').replace(/\s+/gu, ' ').trim().toLowerCase();
    const want = flat(String(page.name ?? '').split(' - ')[0]);
    out.verdict = flat(og).includes(want) ? 'LIVE' : 'ROTATED';
    if (out.verdict === 'ROTATED') out.note = `og:title is "${og}", expected to contain "${want}"`;
    return out;
  } catch (err) {
    out.verdict = 'INCONCLUSIVE';
    out.note = `fetch failed: ${err?.message ?? err}`;
    return out;
  }
}

// One entry per distinct URL: the two Zara flare-jeans colourways share one.
const seen = new Set();
const targets = PAGES.filter((p) => (seen.has(p.url) ? false : seen.add(p.url)));

const results = [];
for (const page of targets) {
  results.push(await probe(page));
}

const pad = (s, n) => String(s ?? '').padEnd(n).slice(0, n);
const MARK = { LIVE: '✓', ROTATED: '✗', INCONCLUSIVE: '?' };

console.log(`\n${targets.length} distinct URLs across ${PAGES.length} demo pages\n`);
console.log(`  ${pad('', 2)}${pad('page', 48)} ${pad('http', 6)} ${pad('verdict', 14)} note`);
for (const r of results) {
  console.log(`  ${MARK[r.verdict]} ${pad(r.label, 48)} ${pad(r.status ?? '—', 6)} ${pad(r.verdict, 14)} ${r.note ?? ''}`);
}

const rotated = results.filter((r) => r.verdict === 'ROTATED');
const unknown = results.filter((r) => r.verdict === 'INCONCLUSIVE');

console.log('');
if (rotated.length) {
  console.log(`  ${rotated.length} ROTATED — fix the slug in tools/demo-listings.json and tests/demo-pages.data.mjs, then:`);
  console.log('    node tools/build-catalogue.mjs && node tools/build-demo-freeze.mjs');
  for (const r of rotated) console.log(`    ${r.url}`);
  console.log('');
}
if (unknown.length) {
  console.log(`  ${unknown.length} could NOT be checked from Node. Open these in a browser and confirm the`);
  console.log('  product name and colour still render:');
  for (const r of unknown) console.log(`    ${r.url}`);
  console.log('');
}
console.log(rotated.length ? '✗ at least one URL has rotated\n' : '✓ nothing detectably rotated (see the inconclusive list above)\n');
process.exitCode = rotated.length ? 1 : 0;
