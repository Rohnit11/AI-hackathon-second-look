/**
 * tests/worker-boot.mjs — actually loads background.js and drives a product
 * through it.
 *
 * This test exists because of a bug it would have caught in one second.
 *
 * The Local/AI toggle refactor replaced a block of background.js that spanned
 * from a comment inside runMatch to the line `function setTabPayload(`. The
 * definition of maybeVerify sat between those two anchors, so the replacement
 * swallowed it whole — runMatch still called it, nothing defined it any more.
 * Every existing test passed: they import lib/* directly and never load the
 * service worker, and `node --check` only parses, so an undefined identifier at
 * call time is invisible to it. The panel was broken on every product page
 * while the suite stayed green.
 *
 * So: stub chrome.*, evaluate the real background.js, push a real SL_PRODUCT
 * message through it, and assert on the payload that comes out the other side.
 *
 *   node tests/worker-boot.mjs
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
// The smallest chrome.* that background.js can actually run on
// ---------------------------------------------------------------------------

const listeners = { message: [], startup: [], installed: [], tabsUpdated: [], tabsActivated: [], tabsRemoved: [], navHistory: [], navCommitted: [] };
const pushed = [];
const sessionStore = new Map();
const localStore = new Map([
  ['apiKey', 'AIza-test-key'],
  ['model', 'gemini-3.6-flash'],
  ['timeoutMs', 6000],
  ['enabled', true],
]);
const panelOptions = [];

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
  tabs: {
    query: async () => [{ id: 7 }],
    get: async () => ({ id: 7, url: 'https://www2.hm.com/fr_fr/productpage.1341516004.html' }),
    sendMessage: async () => {},
    onUpdated: ev('tabsUpdated'),
    onActivated: ev('tabsActivated'),
    onRemoved: ev('tabsRemoved'),
  },
  webNavigation: { onHistoryStateUpdated: ev('navHistory'), onCommitted: ev('navCommitted') },
  sidePanel: {
    setPanelBehavior: async () => {},
    setOptions: async (o) => { panelOptions.push(o); },
    open: async () => {},
  },
};

// Extension URLs resolve to disk; the Gemini endpoint gets a canned reply.
let geminiCalls = 0;
const GEMINI_REPLY = (ids) =>
  JSON.stringify({
    candidates: [
      {
        content: {
          parts: [
            {
              text: JSON.stringify([
                { id: ids[0], match_type: 'EXACT_MATCH', confidence: 0.95, reason: 'Same navy H&M jumper, barely worn' },
                { id: ids[3], match_type: 'EXACT_MATCH', confidence: 0.82, reason: 'Identical crew neck in navy' },
                { id: ids[1], match_type: 'SAME_MODEL_DIFFERENT_COLOUR', confidence: 0.6, reason: 'Same jumper in charcoal' },
                ...ids.slice(4).map((id) => ({ id, match_type: 'NOT_RELEVANT', confidence: 0.1, reason: 'Not a substitute' })),
              ]),
            },
          ],
        },
        finishReason: 'STOP',
        safetyRatings: [],
      },
    ],
    usageMetadata: { promptTokenCount: 600, candidatesTokenCount: 120, thoughtsTokenCount: 0, totalTokenCount: 720 },
    modelVersion: 'gemini-3.6-flash',
  });

let lastSentIds = [];
globalThis.fetch = async (u, init) => {
  const url = String(u);
  if (url.startsWith('https://generativelanguage.googleapis.com')) {
    geminiCalls++;
    const body = JSON.parse(init.body);
    lastSentIds = JSON.parse(body.contents[0].parts[0].text.split('CANDIDATE LISTINGS:\n')[1]).map((l) => l.id);
    return { ok: true, status: 200, statusText: 'OK', text: async () => GEMINI_REPLY(lastSentIds) };
  }
  const file = url.replace(`file://${ROOT}/`, `${ROOT}/`);
  const text = await readFile(file, 'utf8');
  return { ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text) };
};

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

console.log('── the worker boots ' + '─'.repeat(68));

let bootError = null;
try {
  await import(`file://${ROOT}/background.js`);
} catch (err) {
  bootError = err;
}
check('background.js evaluates with no error', bootError === null, bootError?.message ?? '');
check('it registered an onMessage listener', listeners.message.length === 1);

// ---------------------------------------------------------------------------
// Drive a real product through it
// ---------------------------------------------------------------------------

console.log('\n── a product goes in, a payload comes out ' + '─'.repeat(46));

const { PAGES, asExtracted } = await import(`file://${ROOT}/tests/demo-pages.data.mjs`);
const hmJumper = PAGES.find((p) => /Pull Regular Fit/.test(p.label));

const send = (msg, sender = { tab: { id: 7 } }) =>
  new Promise((resolve) => {
    let settled = false;
    const done = (r) => { if (!settled) { settled = true; resolve(r); } };
    for (const fn of listeners.message) fn(msg, sender, done);
    setTimeout(() => done(undefined), 50);
  });

let runError = null;
try {
  await send({ type: 'SL_PRODUCT', product: asExtracted(hmJumper) });
} catch (err) {
  runError = err;
}
// runMatch is async and detached from the listener; give it room to finish.
await new Promise((r) => setTimeout(r, 400));

check('handling SL_PRODUCT threw nothing', runError === null, runError?.message ?? '');
check('the worker pushed at least two payloads (local first, then AI)', pushed.length >= 2, `${pushed.length} pushed`);

const first = pushed[0];
const last = pushed[pushed.length - 1];

check('the first payload is the immediate local one', first?.status === 'ok' && Array.isArray(first.local) && first.ai === null);
check('  and it marks AI as pending', first?.aiState?.state === 'pending', JSON.stringify(first?.aiState));

check('exactly one Gemini call was made', geminiCalls === 1, `${geminiCalls} calls`);
check('the final payload carries the local set', Array.isArray(last?.local) && last.local.length === 10, `${last?.local?.length} local`);
check('the final payload carries the AI set', Array.isArray(last?.ai) && last.ai.length > 0, `${last?.ai?.length} ai`);
check('the AI set is smaller — NOT_RELEVANT was dropped', last?.ai?.length < last?.local?.length);
check('aiState is ok', last?.aiState?.state === 'ok', JSON.stringify(last?.aiState?.reason ?? ''));
check('a delta was computed', Boolean(last?.delta), JSON.stringify(last?.delta));
check('  and its caption reads as a sentence', /^AI /.test(last?.delta?.caption ?? ''), last?.delta?.caption);

check('AI cards carry Gemini reasons', last?.ai?.every((c) => /jumper|crew neck|charcoal/i.test(c.reason)));
check('local cards kept their own reasons', last?.local?.every((c) => c.reason && !/barely worn/.test(c.reason)));
check('every AI card is verified', last?.ai?.every((c) => c.verified === true));
check('every local card is not', last?.local?.every((c) => c.verified === false));
check('AI cards still carry the raw local score for Local mode', last?.ai?.every((c) => Number.isFinite(c.score)));

// ---------------------------------------------------------------------------
// The failure path must still produce a usable panel
// ---------------------------------------------------------------------------

console.log('\n── with no key, the panel still gets results ' + '─'.repeat(43));

localStore.set('apiKey', '');
pushed.length = 0;
geminiCalls = 0;
await send({ type: 'SL_PRODUCT', product: asExtracted(PAGES.find((p) => /interlock/.test(p.label))) });
await new Promise((r) => setTimeout(r, 300));

const noKey = pushed[pushed.length - 1];
check('no Gemini call was attempted', geminiCalls === 0);
check('the panel still gets a full local set', noKey?.local?.length === 10);
check('ai is null, so the toggle disables its AI half', noKey?.ai === null);
check('and the reason is stated', /no API key/i.test(noKey?.aiState?.reason ?? ''), noKey?.aiState?.reason);

// ---------------------------------------------------------------------------
// The model default, and the stored value that used to outrank it
// ---------------------------------------------------------------------------

console.log('\n── the model default ' + '─'.repeat(67));

const settingsNow = () => send({ type: 'SL_GET_SETTINGS' });

localStore.delete('model');
let st = await settingsNow();
check('nothing stored -> gemini-3.6-flash', st.model === 'gemini-3.6-flash', st.model);
check('and nothing claims to have been migrated', st.modelMigratedFrom === null, String(st.modelMigratedFrom));

// The case that makes changing the constants insufficient on its own: a profile
// that has already run SecondLook carries the old default in chrome.storage,
// and storage outranks every default in the source.
localStore.set('model', 'gemini-3.8-flash');
st = await settingsNow();
check('the old default stored -> still gemini-3.6-flash', st.model === 'gemini-3.6-flash', st.model);
check('and the page is told what it replaced', st.modelMigratedFrom === 'gemini-3.8-flash', String(st.modelMigratedFrom));

// A model the user actually typed is theirs, and is left alone.
localStore.set('model', 'gemini-2.5-flash');
st = await settingsNow();
check('a deliberate choice is untouched', st.model === 'gemini-2.5-flash', st.model);
check('and is not reported as migrated', st.modelMigratedFrom === null, String(st.modelMigratedFrom));

localStore.set('model', 'gemini-3.6-flash');

console.log('\n' + (failed === 0 ? '✓ the service worker runs end to end' : `✗ ${failed} failing`));
process.exitCode = failed ? 1 : 0;
