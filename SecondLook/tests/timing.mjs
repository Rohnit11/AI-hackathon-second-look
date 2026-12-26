/**
 * tests/timing.mjs — how long the worker-side path actually takes.
 *
 * Measures exactly what background.js does between a content script's message
 * arriving and the payload going out to the panel: loadIndex (cold only),
 * normaliseProduct, rank, decorate. The Gemini leg is not measured here — it is
 * a network call, and the panel is already painted before it starts.
 *
 *   node tests/timing.mjs [--runs=200]
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUNS = Number(process.argv.find((a) => a.startsWith('--runs='))?.split('=')[1] ?? 200);

const LISTINGS = path.join(ROOT, 'data/listings.json');
// Reads from disk on every call rather than serving a pre-read string, so the
// cold number includes fetching the resource the way the worker has to.
globalThis.fetch = async () => ({
  ok: true,
  status: 200,
  json: async () => JSON.parse(await readFile(LISTINGS, 'utf8')),
});

const scoreUrl = `file://${ROOT}/lib/score.js`;
const { normaliseProduct } = await import(`file://${ROOT}/lib/normalise.js`);
const { decorate } = await import(`file://${ROOT}/lib/present.js`);

const PAGE = {
  url: 'https://www.zara.com/fr/fr/manteau-p02753238.html',
  hostname: 'www.zara.com',
  pathname: '/fr/fr/femme/manteaux/manteau-en-laine-melangee-a-double-boutonnage-p02753238.html',
  name: 'Manteau en laine mélangée à double boutonnage',
  brand: 'Zara', colour: 'Camel', material: 'Laine mélangée',
  crumbs: ['Femme', 'Manteaux'], price: '129.00', currency: 'EUR',
  looksLikeProduct: true, sources: ['json-ld'],
};

const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const at = (q) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
  return { mean: xs.reduce((a, b) => a + b, 0) / xs.length, p50: at(0.5), p95: at(0.95), max: s[s.length - 1] };
};
const fmt = (s, label) =>
  `  ${label.padEnd(34)} mean ${s.mean.toFixed(2)} ms   p50 ${s.p50.toFixed(2)}   p95 ${s.p95.toFixed(2)}   max ${s.max.toFixed(2)}`;

// Cold start: a fresh module each time, so nothing is cached between runs.
// This is what a replaced service worker pays.
const cold = [];
for (let i = 0; i < 25; i++) {
  const mod = await import(`${scoreUrl}?cold=${i}`);
  const t = performance.now();
  await mod.loadIndex('listings.json');
  cold.push(performance.now() - t);
}

const { loadIndex, rank } = await import(scoreUrl);
await loadIndex('listings.json');

const warm = [];
for (let i = 0; i < RUNS; i++) {
  const t = performance.now();
  const product = normaliseProduct(PAGE);
  const hits = rank(product, 10);
  decorate(product, hits);
  warm.push(performance.now() - t);
}

console.log(`\n  corpus 250 listings · ${RUNS} warm runs, 25 cold starts\n`);
console.log(fmt(stats(cold), 'cold: loadIndex (fetch+parse+IDF)'));
console.log(fmt(stats(warm), 'warm: normalise + rank + decorate'));
console.log(
  `\n  worst case from message to payload: ${(stats(cold).p95 + stats(warm).p95).toFixed(2)} ms ` +
    `(cold worker)\n  steady state:                       ${stats(warm).p95.toFixed(2)} ms\n`
);
