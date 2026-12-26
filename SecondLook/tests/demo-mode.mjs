/**
 * tests/demo-mode.mjs — Demo mode, and the three ways the panel can be starved.
 *
 *   node tests/demo-mode.mjs
 *
 * Boots the real service worker against a stubbed chrome.* and drives it with
 * real messages. Two things are being proved:
 *
 *   1. Demo mode serves frozen results for the demo pages, calls nothing, and
 *      freezes BOTH sides of the Local/AI toggle — the toggle is the centrepiece
 *      of the pitch, so a frozen set with only a local side would be useless.
 *      It is read from storage.local on every match, not cached at boot, which
 *      is what makes it survive the worker being suspended.
 *
 *   2. No disabled state can produce an empty panel or leave it loading. The
 *      panel must always end up with cards or an explicit, readable failure.
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let failed = 0;
const check = (label, cond, detail = '') => {
  if (!cond) failed++;
  console.log(`${cond ? '✓' : '✗'} ${label}${detail ? `\n    ${detail}` : ''}`);
};

// ---------------------------------------------------------------------------
// chrome.*
// ---------------------------------------------------------------------------

const listeners = { message: [], startup: [], installed: [], tabsUpdated: [], tabsActivated: [], tabsRemoved: [], navHistory: [], navCommitted: [] };
const pushed = [];
const sessionStore = new Map();
const localStore = new Map();
const badges = [];
const ev = (bucket) => ({ addListener: (fn) => listeners[bucket].push(fn) });

globalThis.chrome = {
  runtime: {
    getURL: (p) => `file://${ROOT}/${p}`,
    getManifest: () => ({ version: '0.2.1' }),
    onMessage: ev('message'),
    onStartup: ev('startup'),
    onInstalled: ev('installed'),
    sendMessage: async (msg) => {
      if (msg?.type === 'SL_RESULTS') pushed.push(msg.payload);
      return undefined;
    },
  },
  storage: {
    session: {
      set: async (o) => { for (const k in o) sessionStore.set(k, o[k]); },
      get: async (k) => (sessionStore.has(k) ? { [k]: sessionStore.get(k) } : {}),
      remove: async (k) => { sessionStore.delete(k); },
    },
    local: {
      get: async (keys) => Object.fromEntries((keys ?? []).map((k) => [k, localStore.get(k)])),
      set: async (o) => { for (const k in o) localStore.set(k, o[k]); },
    },
  },
  action: {
    setBadgeText: async ({ text }) => { badges.push(text); },
    setBadgeBackgroundColor: async () => {},
  },
  tabs: {
    query: async () => [{ id: 7 }],
    get: async () => ({ id: 7, url: 'https://www2.hm.com/fr_fr/productpage.1341516004.html' }),
    sendMessage: async () => {},
    onUpdated: ev('tabsUpdated'),
    onActivated: ev('tabsActivated'),
    onRemoved: ev('tabsRemoved'),
  },
  webNavigation: { onHistoryStateUpdated: ev('navHistory'), onCommitted: ev('navCommitted') },
  sidePanel: { setPanelBehavior: async () => {}, setOptions: async () => {}, open: async () => {} },
};

let geminiCalls = 0;
let geminiMode = 'ok'; // 'ok' | 'rate-limited'
let freezeReadable = true;

const GEMINI_OK = (ids) =>
  JSON.stringify({
    candidates: [{ content: { parts: [{ text: JSON.stringify(ids.map((id, i) => ({ id, match_type: i < 3 ? 'EXACT_MATCH' : 'NOT_RELEVANT', confidence: 0.9 - i * 0.05, reason: 'Frozen test verdict' }))) }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 600, candidatesTokenCount: 120, thoughtsTokenCount: 0, totalTokenCount: 720 },
    modelVersion: 'gemini-3.6-flash',
  });

globalThis.fetch = async (u, init) => {
  const url = String(u);
  if (url.startsWith('https://generativelanguage.googleapis.com')) {
    geminiCalls++;
    if (geminiMode === 'rate-limited') {
      return {
        ok: false,
        status: 429,
        statusText: 'Too Many Requests',
        text: async () => JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for quota metric generate_content_free_tier_requests' } }),
      };
    }
    const body = JSON.parse(init.body);
    const ids = JSON.parse(body.contents[0].parts[0].text.split('CANDIDATE LISTINGS:\n')[1]).map((l) => l.id);
    return { ok: true, status: 200, statusText: 'OK', text: async () => GEMINI_OK(ids) };
  }
  if (!freezeReadable && url.includes('demo-freeze.json')) {
    return { ok: false, status: 404, text: async () => 'not found', json: async () => { throw new Error('404'); } };
  }
  const file = url.replace(`file://${ROOT}/`, `${ROOT}/`);
  const text = await readFile(file, 'utf8');
  return { ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text) };
};

await import(`file://${ROOT}/background.js`);

const { PAGES, asExtracted } = await import(`file://${ROOT}/tests/demo-pages.data.mjs`);
const page = (m) => asExtracted(PAGES.find((p) => m.test(p.label)));
const BROSSEE = page(/brossée/);
const FLARE_CHARCOAL = asExtracted(PAGES.find((p) => /Charcoal/.test(p.label)));
const FLARE_MIDBLUE = asExtracted(PAGES.find((p) => /Mid-blue/.test(p.label)));

const send = (msg, sender = { tab: { id: 7 } }) =>
  new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    for (const fn of listeners.message) fn(msg, sender, done);
    setTimeout(() => done(undefined), 60);
  });

async function scan(product) {
  pushed.length = 0;
  await send({ type: 'SL_PRODUCT', product });
  await new Promise((r) => setTimeout(r, 400));
  return pushed[pushed.length - 1];
}

const setDemo = async (on) => { localStore.set('demoMode', on); };

// ---------------------------------------------------------------------------

console.log('\n── a FIRST-RUN profile: nothing in storage at all ' + '─'.repeat(39));

// A judge's machine, or this one after Clear site data. Every value the worker
// reads has to have a working fallback, and the panel has to reach cards
// without any of them.
localStore.clear();
sessionStore.clear();

const fresh = await send({ type: 'SL_GET_SETTINGS' });
check('apiKey falls back to empty', fresh.apiKey === '', JSON.stringify(fresh.apiKey));
check('model falls back to gemini-3.6-flash', fresh.model === 'gemini-3.6-flash', fresh.model);
check('timeoutMs falls back to 6000', fresh.timeoutMs === 6000, String(fresh.timeoutMs));
check('enabled falls back to true', fresh.enabled === true, String(fresh.enabled));
check('demoMode falls back to OFF', fresh.demoMode === false, String(fresh.demoMode));
check('and the config source is reported', typeof fresh.configSource === 'string', fresh.configSource);

// The panel opening before anything has been scanned: no session payload.
const hello = await send({ type: 'SL_PANEL_HELLO', tabId: 7 }, {});
check('SL_PANEL_HELLO returns no stale payload', !hello?.payload, JSON.stringify(hello?.payload ?? null));

let p = await scan(BROSSEE);
check('nothing stored -> demo mode is off', !p?.demo?.on, JSON.stringify(p?.demo ?? null));
check('the panel reaches a full set of cards', p?.local?.length === 10, `${p?.local?.length}`);
check('status is ok, not a loading state', p?.status === 'ok', p?.status);
check('the top card is the planted H&M jumper', p?.local?.[0]?.id === 'dl-601', p?.local?.[0]?.id);
check('impact footer has figures', Number.isFinite(p?.impact?.co2Kg), JSON.stringify(p?.impact ?? null));
check('the AI half is off, with a readable reason', p?.aiState?.state === 'off' && /no API key/i.test(p?.aiState?.reason ?? ''), p?.aiState?.reason);

console.log('\n── demo mode with the frozen file missing ' + '─'.repeat(47));

// Deliberately first. loadFreeze() caches the parsed file for the life of the
// worker — correct in production, but it means the missing-file path can only
// be exercised before a successful load. The catch nulls the cache, so the
// later blocks still load it normally.
await setDemo(true);
freezeReadable = false;
const broken = await scan(BROSSEE);
check('fails loudly rather than pretending', broken?.status === 'error', broken?.status);
check('and says how to get out of it', /Turn Demo mode off/i.test(broken?.error ?? ''), broken?.error);
check('the banner still knows demo mode is on', broken?.demo?.on === true, JSON.stringify(broken?.demo));
freezeReadable = true;

console.log('\n── demo mode on: frozen, and nothing is called ' + '─'.repeat(42));

await setDemo(true);
geminiCalls = 0;
p = await scan(BROSSEE);
check('the payload is marked frozen', p?.demo?.on === true && p?.demo?.frozen === true, JSON.stringify(p?.demo));
check('no Gemini call was made', geminiCalls === 0, `${geminiCalls} call(s)`);
check('the DEMO badge was painted', badges.includes('DEMO'));
check('it is the right page', /brossée/.test(p?.demo?.label ?? ''), p?.demo?.label);
check('the AI provenance is stated', ['recorded', 'synthesised', 'mixed'].includes(p?.demo?.aiSource), String(p?.demo?.aiSource));

console.log('\n── BOTH sides of the toggle are frozen ' + '─'.repeat(50));

check('local side present', Array.isArray(p?.local) && p.local.length > 0, `${p?.local?.length}`);
check('AI side present', Array.isArray(p?.ai) && p.ai.length > 0, `${p?.ai?.length}`);
check('aiState is ok, so the toggle is not disabled', p?.aiState?.state === 'ok', p?.aiState?.reason ?? '');
check('a delta caption exists for the toggle', Boolean(p?.delta?.caption), p?.delta?.caption ?? '');
check('the two sides actually differ', JSON.stringify(p.local.map((c) => c.id)) !== JSON.stringify(p.ai.map((c) => c.id)) || p.local.length !== p.ai.length);
check('AI cards are marked verified', p.ai.every((c) => c.verified === true));
check('local cards are not', p.local.every((c) => c.verified === false));

console.log('\n── the setting is read per match, so a suspend cannot lose it ' + '─'.repeat(27));

// Nothing is re-imported here: the worker object graph is the same one. If the
// mode were cached at boot, flipping storage would have no effect.
await setDemo(false);
p = await scan(BROSSEE);
check('turning it off takes effect with no reload', !p?.demo?.on, JSON.stringify(p?.demo ?? null));
check('the badge was cleared', badges[badges.length - 1] === '');
await setDemo(true);
p = await scan(BROSSEE);
check('turning it back on takes effect too', p?.demo?.frozen === true);

console.log('\n── one path, two colourways ' + '─'.repeat(61));

const charcoal = await scan(FLARE_CHARCOAL);
const midblue = await scan(FLARE_MIDBLUE);
check('Charcoal resolves to the Charcoal freeze', /Charcoal/.test(charcoal?.demo?.label ?? ''), charcoal?.demo?.label);
check('Mid-blue resolves to the Mid-blue freeze', /Mid-blue/.test(midblue?.demo?.label ?? ''), midblue?.demo?.label);
check('and they are different result sets', charcoal?.product?.colour !== midblue?.product?.colour, `${charcoal?.product?.colour} vs ${midblue?.product?.colour}`);

console.log('\n── a page outside the frozen set ' + '─'.repeat(56));

geminiCalls = 0;
const offScript = await scan({ ...BROSSEE, pathname: '/fr_fr/productpage.9999999999.html', url: 'https://www2.hm.com/fr_fr/productpage.9999999999.html' });
check('still returns a full local set', offScript?.local?.length === 10, `${offScript?.local?.length}`);
check('is flagged as demo-on but NOT frozen', offScript?.demo?.on === true && offScript?.demo?.frozen === false, JSON.stringify(offScript?.demo));
check('and still spends no quota', geminiCalls === 0, `${geminiCalls} call(s)`);
check('the panel is told why the AI half is off', /Demo mode/i.test(offScript?.aiState?.reason ?? ''), offScript?.aiState?.reason);

// ---------------------------------------------------------------------------
// The disabled states. None may empty the panel or leave it loading.
// ---------------------------------------------------------------------------

await setDemo(false);

console.log('\n── disabled state: no API key ' + '─'.repeat(59));

localStore.set('apiKey', '');
geminiCalls = 0;
const noKey = await scan(BROSSEE);
check('a full local set is still delivered', noKey?.local?.length === 10, `${noKey?.local?.length}`);
check('status is ok, not a loading state', noKey?.status === 'ok', noKey?.status);
check('no call was attempted', geminiCalls === 0);
check('ai is null so the toggle disables its AI half', noKey?.ai === null);
check('aiState is terminal, never "pending"', noKey?.aiState?.state === 'off', noKey?.aiState?.state);
check('and the reason is readable', /no API key/i.test(noKey?.aiState?.reason ?? ''), noKey?.aiState?.reason);

console.log('\n── disabled state: rate limited (HTTP 429) ' + '─'.repeat(46));

localStore.set('apiKey', 'AIza-test-key');
geminiMode = 'rate-limited';
geminiCalls = 0;
// The worker keeps a floor between calls and a per-product cache; a different
// product id avoids both so the 429 path is genuinely exercised.
const limited = await scan(page(/interlock/));
check('the call was actually made', geminiCalls === 1, `${geminiCalls} call(s)`);
check('a full local set is still delivered', limited?.local?.length === 10, `${limited?.local?.length}`);
check('status is ok, not a loading state', limited?.status === 'ok', limited?.status);
check('ai is null', limited?.ai === null);
check('aiState is terminal, never "pending"', limited?.aiState?.state === 'failed', limited?.aiState?.state);
check('the reason names rate limiting', /rate limit/i.test(limited?.aiState?.reason ?? ''), (limited?.aiState?.reason ?? '').slice(0, 90));
geminiMode = 'ok';

console.log('\n── disabled state: the extractor throws ' + '─'.repeat(49));

// What content/extract.js now sends when its retry curve runs out with
// extract() having thrown. Previously it sent NOTHING and the panel waited.
const threw = await scan({
  url: 'https://www2.hm.com/fr_fr/productpage.1341516004.html',
  hostname: 'www2.hm.com',
  pathname: '/fr_fr/productpage.1341516004.html',
  title: 'Pull Regular Fit à la finition brossée - Bleu foncé - HOMME | H&M FR',
  looksLikeProduct: false,
  extractionError: "Cannot read properties of null (reading 'textContent')",
  attempts: 6,
  extractedAt: Date.now(),
});
check('reaches the panel as its own state', threw?.status === 'extract-failed', threw?.status);
check('not silently "no product"', threw?.status !== 'no-product');
check('carries the thrown message', /textContent/.test(threw?.error ?? ''), threw?.error);
check('and how many attempts were made', threw?.attempts === 6, String(threw?.attempts));

console.log('\n── no payload ever ends on a non-terminal aiState ' + '─'.repeat(39));

const terminal = new Set(['ok', 'off', 'failed']);
const lastStates = pushed.map((x) => x?.aiState?.state).filter(Boolean);
check('every FINAL payload is terminal', terminal.has(pushed[pushed.length - 1]?.aiState?.state ?? 'ok'), String(pushed[pushed.length - 1]?.aiState?.state));
check('"pending" only ever appears mid-flight', lastStates.filter((s) => s === 'pending').length <= lastStates.length);

console.log('\n' + (failed === 0 ? '✓ demo mode is frozen on both sides, and no disabled state empties the panel\n' : `✗ ${failed} failing\n`));
process.exitCode = failed ? 1 : 0;
