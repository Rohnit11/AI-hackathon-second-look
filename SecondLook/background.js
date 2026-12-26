/**
 * background.js — the service worker.
 *
 * Owns the listings index, the local scorer, the optional Gemini re-rank, and
 * the side panel's contents. Content scripts push raw page products in; ranked
 * cards go out to whichever side panel is listening.
 *
 * There is no model and no offscreen document any more. Everything the ranking
 * needs is a megabyte of JSON and a few hundred lines of arithmetic, so a
 * suspended worker costs about five milliseconds to rebuild. ensureReady() is
 * still the only way in, because after a suspend that is exactly the situation.
 *
 * Gemini is strictly additive. The panel is painted from the local ranking
 * first, then repainted if and only if the call comes back clean.
 */

import { loadIndex, rank, isIndexLoaded, indexSize, catalogueCategories } from './lib/score.js';
import { normaliseProduct } from './lib/normalise.js';
import { decorate, applyVerdicts, stageNote, describeDelta } from './lib/present.js';
import { impactFor, IMPACT_SOURCE } from './lib/impact.js';
import { verify, orderVerdicts } from './lib/gemini.js';
import { getConfig, configSource } from './config.js';
import { sourceFingerprint } from './lib/build.js';

const TOP_K = 10;

/** When this particular worker instance booted. Shown in the Test diagnostics. */
const WORKER_STARTED_AT = Date.now();

/** What this build answers. The options page checks for what it needs. */
const HANDLED_MESSAGES = [
  'SL_PRODUCT', 'SL_PANEL_HELLO', 'SL_RESCAN_REQUEST', 'SL_REQUEST_PANEL',
  'SL_GET_SETTINGS', 'SL_SET_SETTINGS', 'SL_TEST_GEMINI', 'SL_WORKER_INFO',
];

/** From CONTEXT.md. hm.com covers www2.hm.com, mango.com covers shop.mango.com. */
const TARGET_HOSTS = ['zara.com', 'hm.com', 'mango.com', 'uniqlo.com', 'asos.com', 'amazon.fr', 'nike.com'];

const isTargetHost = (hostname) => {
  const h = String(hostname ?? '').toLowerCase();
  return TARGET_HOSTS.some((t) => h === t || h.endsWith(`.${t}`));
};

const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

// ---------------------------------------------------------------------------
// State — all of it rebuildable, none of it assumed present
// ---------------------------------------------------------------------------

let readyPromise = null;

/** tabId -> last payload sent to the panel. */
const byTab = new Map();

/** Gemini verdicts keyed by query identity, so a rescan does not re-spend quota. */
const verdictCache = new Map();
let lastGeminiCall = 0;

function ensureReady() {
  if (readyPromise) return readyPromise;
  readyPromise = loadIndex(chrome.runtime.getURL('data/listings.json')).catch((err) => {
    readyPromise = null;
    throw err;
  });
  return readyPromise;
}

chrome.runtime.onStartup.addListener(() => {
  ensureReady().catch((e) => console.error('[SecondLook] startup', e));
  getSettings().then((s) => paintBadge(s.demoMode)).catch(() => {});
});

chrome.runtime.onInstalled.addListener(() => {
  // Clicking the toolbar icon opens the panel. This is the one gesture path
  // Chrome guarantees; see openPanelForTab() for the rest.
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((e) => console.warn('[SecondLook] setPanelBehavior', e));
  ensureReady().catch((e) => console.error('[SecondLook] install', e));
  getSettings().then((s) => paintBadge(s.demoMode)).catch(() => {});
});

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** The model this project runs on. One spelling, one place. */
export const DEFAULT_MODEL = 'gemini-3.6-flash';

/**
 * A model name that was only ever this code's own bad default, never a choice.
 *
 * It matters because chrome.storage.local WINS over every default below, so a
 * profile that has already run SecondLook keeps whatever was written into it —
 * changing the constants alone would leave the demo laptop on the old value
 * with nothing on screen to say so. This is rewritten on read, and the settings
 * page is told, rather than silently corrected.
 */
const LEGACY_MODEL = 'gemini-3.8-flash';

/**
 * chrome.storage.local wins over config.local.js, so a machine can be
 * pre-loaded from the file and still overridden from the settings page.
 */
async function getSettings() {
  const CONFIG = await getConfig();
  const stored = await chrome.storage.local.get(['apiKey', 'model', 'timeoutMs', 'enabled', 'demoMode']);
  const storedModel = stored.model === LEGACY_MODEL ? null : stored.model;
  return {
    apiKey: stored.apiKey || CONFIG.GEMINI_API_KEY || '',
    apiKeyFromStorage: Boolean(stored.apiKey),
    model: storedModel || (CONFIG.GEMINI_MODEL === LEGACY_MODEL ? null : CONFIG.GEMINI_MODEL) || DEFAULT_MODEL,
    modelMigratedFrom: stored.model === LEGACY_MODEL ? LEGACY_MODEL : null,
    timeoutMs: Number(stored.timeoutMs) || CONFIG.GEMINI_TIMEOUT_MS || 6000,
    enabled: stored.enabled === undefined ? CONFIG.GEMINI_ENABLED !== false : stored.enabled !== false,
    // Demo mode. Off unless storage explicitly says otherwise, so a fresh
    // profile can never start in it, and it lives in storage.local rather than
    // storage.session so it survives the worker being suspended mid-pitch.
    demoMode: stored.demoMode === true,
    fileKeyPresent: Boolean(CONFIG.GEMINI_API_KEY),
    configSource: configSource(),
  };
}

// ---------------------------------------------------------------------------
// Demo mode
// ---------------------------------------------------------------------------

/**
 * The frozen demo payloads, loaded once per worker. See
 * tools/build-demo-freeze.mjs for what is in the file and where the AI side of
 * it came from.
 */
let freezePromise = null;

function loadFreeze() {
  if (freezePromise) return freezePromise;
  freezePromise = fetch(chrome.runtime.getURL('data/demo-freeze.json'))
    .then((r) => {
      if (!r.ok) throw new Error(`demo-freeze.json: HTTP ${r.status}`);
      return r.json();
    })
    .catch((err) => {
      freezePromise = null;
      throw err;
    });
  return freezePromise;
}

/**
 * The frozen entry for a page, or null.
 *
 * Matched on pathname, not the full URL: Zara appends ?v1=<colourway> on a
 * swatch click and a query string must not turn a frozen page into an unknown
 * one. Where two entries share a path — the Zara flare jeans, whose colourways
 * differ only by swatch — the extracted colour picks between them, and a visit
 * that resolves no colour gets the one marked isDefaultForPath.
 */
function frozenFor(freeze, raw, colour) {
  const path = String(raw?.pathname ?? '');
  const host = String(raw?.hostname ?? '').toLowerCase();
  const onPath = (freeze?.entries ?? []).filter(
    (e) => e.match.pathname === path && String(e.match.hostname).toLowerCase() === host
  );
  if (!onPath.length) return null;
  if (onPath.length === 1) return onPath[0];
  const byColour =
    colour && onPath.find((e) => String(e.match.colour ?? '').toLowerCase() === String(colour).toLowerCase());
  return byColour ?? onPath.find((e) => e.isDefaultForPath) ?? onPath[0];
}

/**
 * The badge is the one indicator visible with the panel CLOSED, which is
 * exactly the state you are in when you walk on stage. Repainted on every
 * settings read so a worker restart cannot lose it.
 */
async function paintBadge(on) {
  try {
    await chrome.action.setBadgeText({ text: on ? 'DEMO' : '' });
    if (on) await chrome.action.setBadgeBackgroundColor({ color: '#b4541f' });
  } catch {
    // Badge APIs are cosmetic. Never let them take the worker down.
  }
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

const identityOf = (product) =>
  [product.brand, product.category, product.subcategory, product.colour, product.name].join('|');

async function runMatch(tabId, raw) {
  // The content script's retry curve ran out with extract() throwing. That is
  // not "no product here", it is the extractor being broken on this page, and
  // it has to reach the panel as its own state — the failure it replaces was a
  // panel that sat on "Reading the page…" for ever because nothing was sent.
  if (raw?.extractionError) {
    setTabPayload(tabId, {
      status: 'extract-failed',
      hostname: raw.hostname ?? hostOf(raw.url ?? ''),
      url: raw.url ?? null,
      error: raw.extractionError,
      attempts: raw.attempts ?? null,
    });
    return;
  }

  if (!raw || !raw.looksLikeProduct) {
    setTabPayload(tabId, {
      status: 'no-product',
      hostname: raw?.hostname ?? hostOf(raw?.url ?? ''),
      url: raw?.url ?? null,
    });
    return;
  }

  await ensureReady();

  const product = normaliseProduct(raw);

  // Demo mode, before anything expensive. A frozen page never reaches the
  // ranker and never reaches Gemini; an unfrozen one still gets live LOCAL
  // results, because a presenter who wanders onto another product page should
  // see something honest rather than an empty panel. Gemini stays off either
  // way — the point of demo mode is that nothing on stage depends on a network
  // call, and that includes pages outside the script.
  let settings = null;
  try {
    settings = await getSettings();
  } catch {
    settings = null;
  }
  await paintBadge(Boolean(settings?.demoMode));

  if (settings?.demoMode) {
    let freeze = null;
    try {
      freeze = await loadFreeze();
    } catch (err) {
      // Loud, not silent: demo mode that quietly is not demo mode is the worst
      // of both worlds on stage.
      setTabPayload(tabId, {
        status: 'error',
        product,
        error: `Demo mode is on but the frozen set could not be loaded: ${err?.message ?? err}. Turn Demo mode off in the extension options to fall back to live matching.`,
        demo: { on: true, frozen: false, aiSource: null, builtAt: null },
      });
      return;
    }

    const entry = frozenFor(freeze, raw, product.colour);
    if (entry) {
      setTabPayload(tabId, {
        ...entry.payload,
        demo: {
          on: true,
          frozen: true,
          label: entry.label,
          aiSource: freeze.aiSource,
          builtAt: freeze.builtAt,
          model: freeze.model,
        },
        at: Date.now(),
      });
      return;
    }
  }

  const hits = rank(product, TOP_K);

  // The strict filter returned nothing: either the page is not one of the
  // categories the catalogue covers, or that category is empty. Say so rather
  // than widening the search — see the comment at the top of lib/score.js.
  if (!hits.length) {
    setTabPayload(tabId, {
      status: 'no-category',
      product,
      categories: catalogueCategories(),
      diagnostics: {
        stage: 'none',
        stageNote: product.category
          ? `nothing in the catalogue under ${product.category}`
          : 'the page did not map onto a catalogue category',
        queryTokens: null,
        indexSize: indexSize(),
        indexLoaded: isIndexLoaded(),
        sources: product.sources,
        brandInCorpus: product.brandInCorpus,
      },
      at: Date.now(),
    });
    return;
  }

  const local = decorate(product, hits);
  const unit = impactFor(product.category);

  const demo = settings?.demoMode ? { on: true, frozen: false, aiSource: null, builtAt: null } : null;

  const base = {
    status: 'ok',
    demo,
    product,
    impact: {
      co2Kg: unit.co2Kg,
      waterL: unit.waterL,
      ademeLabel: unit.ademeLabel,
      waterSourced: unit.waterSourced,
      source: IMPACT_SOURCE,
    },
    diagnostics: {
      stage: hits[0]?.stage ?? null,
      stageNote: stageNote(hits[0]?.stage ?? ''),
      queryTokens: hits[0]?.query_tokens ?? null,
      colour: product.colour,
      colourConfidence: product.colour_confidence,
      colourFrom: product.colour_from,
      gender: product.gender,
      genderFrom: product.gender_from,
      indexSize: indexSize(),
      indexLoaded: isIndexLoaded(),
      sources: product.sources,
      brandInCorpus: product.brandInCorpus,
    },
    at: Date.now(),
  };

  // Paint the local answer immediately. Whatever Gemini does or does not do
  // next, the presenter already has results on screen.
  //
  // From here on both result sets travel together in every payload: the panel's
  // Local/AI toggle switches between two arrays it already holds, so flipping
  // it costs a re-render and nothing else. No refetch, no second Gemini call.
  setTabPayload(tabId, { ...base, local, ai: null, delta: null, aiState: { state: 'pending' } });

  const aiState = settings?.demoMode
    ? { state: 'off', reason: 'Demo mode is on — this page is not in the frozen set, so Gemini was not called' }
    : await maybeVerify(product, local);
  if (aiState.state !== 'ok') {
    setTabPayload(tabId, { ...base, local, ai: null, delta: null, aiState });
    return;
  }

  const reordered = applyVerdicts(local, aiState.verdicts);

  // Gemini calling everything NOT_RELEVANT would empty the AI side of the
  // toggle. Treat that as a failed pass rather than shipping an empty mode.
  if (!reordered.length) {
    setTabPayload(tabId, {
      ...base,
      local,
      ai: null,
      delta: null,
      aiState: { state: 'failed', reason: 'every candidate was judged not relevant' },
    });
    return;
  }

  setTabPayload(tabId, {
    ...base,
    local,
    ai: reordered,
    delta: describeDelta(local, reordered),
    aiState,
  });
}

/**
 * The whole Gemini path, with every exit returning a plain object.
 *
 * Three reasons it may decline before making a call: disabled, no key, or
 * inside the rate-limit floor. The free tier is roughly 5-15 rpm and clicking
 * through a catalogue fires a query per product, so the floor is what keeps
 * quota alive for the parts of the demo that matter.
 *
 * It never throws. runMatch treats anything other than state 'ok' as "show the
 * local ranking and disable the AI half of the toggle", which is why every
 * branch here returns a reason a human can read.
 */
async function maybeVerify(product, cards) {
  let settings;
  try {
    settings = await getSettings();
  } catch {
    return { state: 'off', reason: 'settings unavailable' };
  }

  if (!settings.enabled) return { state: 'off', reason: 'turned off in settings' };
  if (!settings.apiKey) {
    return { state: 'off', reason: 'no API key — add one in the extension options' };
  }

  const key = identityOf(product);
  const cached = verdictCache.get(key);
  if (cached) return { ...cached, cached: true };

  const gap = (await getConfig()).GEMINI_MIN_INTERVAL_MS ?? 3000;
  if (Date.now() - lastGeminiCall < gap) {
    return { state: 'failed', reason: `skipped — less than ${gap}ms since the last call` };
  }
  lastGeminiCall = Date.now();

  let result;
  try {
    result = await verify({
      product,
      listings: cards,
      apiKey: settings.apiKey,
      model: settings.model,
      timeoutMs: settings.timeoutMs,
    });
  } catch (err) {
    // verify() is written not to throw. If it somehow does, this is still a
    // fallback and not a broken panel.
    return { state: 'failed', reason: String(err?.message ?? err) };
  }

  if (!result.ok) {
    return { state: 'failed', reason: result.reason, status: result.status, debug: result.debug };
  }

  const verdicts = orderVerdicts(result.verdicts);
  const ok = {
    state: 'ok',
    verdicts,
    model: result.model,
    ms: result.ms,
    dropped: result.verdicts.length - verdicts.length,
    debug: result.debug,
  };
  verdictCache.set(key, ok);
  if (verdictCache.size > 50) verdictCache.delete(verdictCache.keys().next().value);
  return ok;
}

function setTabPayload(tabId, payload) {
  const full = { ...payload, tabId };
  byTab.set(tabId, full);
  // Mirrored so a panel can repaint straight away after this worker is
  // replaced; the in-memory Map does not survive that.
  chrome.storage.session.set({ [`tab:${tabId}`]: full }).catch(() => {});
  pushToPanel(full);
}

function pushToPanel(payload) {
  chrome.runtime.sendMessage({ type: 'SL_RESULTS', payload }).catch(() => {
    // No panel open. Expected most of the time.
  });
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  switch (msg?.type) {
    case 'SL_PRODUCT': {
      const tabId = sender.tab?.id;
      if (tabId == null) return false;
      runMatch(tabId, msg.product).catch((err) => {
        console.error('[SecondLook] match failed', err);
        setTabPayload(tabId, { status: 'error', error: String(err?.message ?? err) });
      });
      sendResponse({ ok: true });
      return false;
    }

    // The panel asking for whatever we last had for the active tab.
    case 'SL_PANEL_HELLO': {
      (async () => {
        await ensureReady().catch(() => {});
        const tabId = msg.tabId ?? (await activeTabId());
        let payload = byTab.get(tabId);
        if (!payload) {
          const stored = await chrome.storage.session.get(`tab:${tabId}`);
          payload = stored[`tab:${tabId}`] ?? null;
          if (payload) byTab.set(tabId, payload);
        }
        sendResponse({ payload });
        // Nothing cached: the content script may have reported while we were
        // asleep, or before the panel existed. Ask it again.
        if (!payload && tabId != null) {
          chrome.tabs.sendMessage(tabId, { type: 'SL_RESCAN' }).catch(() => {});
        }
      })();
      return true;
    }

    case 'SL_RESCAN_REQUEST': {
      (async () => {
        const tabId = msg.tabId ?? (await activeTabId());
        if (tabId != null) {
          byTab.delete(tabId);
          await chrome.storage.session.remove(`tab:${tabId}`).catch(() => {});
          chrome.tabs.sendMessage(tabId, { type: 'SL_RESCAN' }).catch(() => {});
        }
        sendResponse({ ok: true });
      })();
      return true;
    }

    // Best-effort auto-open, relayed from a real user gesture in the page.
    case 'SL_REQUEST_PANEL': {
      const tabId = sender.tab?.id;
      if (tabId != null) openPanelForTab(tabId);
      sendResponse({ ok: true });
      return false;
    }

    // Identifies the running worker. The options page calls this on load: an
    // old worker has no such case, returns nothing, and the sendMessage promise
    // rejects — which is itself the answer. Staleness cannot be left to the
    // stale code to self-report.
    case 'SL_WORKER_INFO': {
      (async () => {
        sendResponse({
          version: chrome.runtime.getManifest().version,
          freshness: await workerFreshness(),
          handlers: HANDLED_MESSAGES,
        });
      })();
      return true;
    }

    case 'SL_GET_SETTINGS': {
      getSettings().then(sendResponse, () => sendResponse({}));
      return true;
    }

    case 'SL_SET_SETTINGS': {
      (async () => {
        await chrome.storage.local.set({
          apiKey: msg.settings?.apiKey ?? '',
          model: msg.settings?.model ?? '',
          timeoutMs: msg.settings?.timeoutMs ?? 6000,
          enabled: msg.settings?.enabled !== false,
          demoMode: msg.settings?.demoMode === true,
        });
        verdictCache.clear();
        await paintBadge(msg.settings?.demoMode === true);
        sendResponse({ ok: true });
      })();
      return true;
    }

    // One real call with three real listings, and everything that comes back.
    //
    // This handler deliberately summarises NOTHING. The first version reported
    // "no candidates" for what was actually a local failure — the probe below
    // still carried a pre-flattening category, so the strict filter returned no
    // listings and no HTTP request was ever made. A summary hid that behind a
    // string that read like an API error. Now the whole thing goes to the page.
    case 'SL_TEST_GEMINI': {
      (async () => {
        const diag = { step: 'start', at: new Date().toISOString() };
        try {
          // First, before anything else: is this worker even running the code
          // that is on disk? If not, nothing below it can be trusted.
          diag.worker = await workerFreshness();
          await ensureReady();
          diag.indexLoaded = isIndexLoaded();
          diag.indexSize = indexSize();
          diag.catalogueCategories = catalogueCategories();

          const settings = await getSettings();
          const apiKey = msg.settings?.apiKey || settings.apiKey;
          const model = msg.settings?.model || settings.model;
          const timeoutMs = msg.settings?.timeoutMs || settings.timeoutMs;

          diag.model = model;
          diag.timeoutMs = timeoutMs;
          // Never the key itself. Enough to tell "empty" from "wrong" apart.
          diag.apiKey = apiKey ? `present, ${apiKey.length} chars, starts ${apiKey.slice(0, 6)}…` : 'MISSING';

          // Which key, and whether it is the same one the panel uses.
          //
          // Test takes the value in the settings page's own field when there is
          // one; the panel always reads storage. If those two ever differ, Test
          // can fail on a key the panel never touches, so the dump says outright
          // which one was used and whether they agree.
          diag.keySource = msg.settings?.apiKey
            ? 'the settings page field'
            : (await getConfig()).GEMINI_API_KEY && !settings.apiKeyFromStorage
              ? 'config.local.js'
              : 'chrome.storage.local (the same key the panel uses)';
          diag.keyMatchesPanelKey = apiKey === settings.apiKey;

          // The probe has to use a category the catalogue actually has.
          const probe = {
            name: 'Double breasted camel wool coat',
            brand: 'Zara',
            category: 'Outerwear',
            subcategory: 'Wool Coat',
            colour: 'Camel',
            material: 'Wool Blend',
            price: 129,
          };
          diag.probe = probe;

          const listings = rank(probe, 3);
          diag.localListingCount = listings.length;
          diag.localListingIds = listings.map((l) => l.id);

          if (!listings.length) {
            diag.step = 'stopped: local ranker returned nothing';
            diag.hint = `The probe category "${probe.category}" is not in the catalogue. Covered: ${catalogueCategories().join(', ')}. No request was sent to Gemini.`;
            sendResponse({ ok: false, reason: diag.hint, diagnostics: diag });
            return;
          }

          diag.step = 'calling Gemini';
          const result = await verify({ product: probe, listings, apiKey, model, timeoutMs });
          diag.step = 'done';

          const payload = {
            ok: result.ok,
            reason: result.reason ?? null,
            status: result.status ?? null,
            verdicts: result.verdicts ?? null,
            ms: result.ms ?? null,
            diagnostics: diag,
            // Verbatim: the full request that was sent, plus http status, the
            // complete response body as text and as JSON, promptFeedback,
            // finishReason, safetyRatings, usageMetadata, and every attempt if
            // the schema retry fired.
            debug: result.debug ?? null,
          };
          // Also to the worker's own console, so it can be read from
          // chrome://extensions -> service worker even if this page misbehaves.
          console.log('[SecondLook] Gemini test', JSON.stringify(payload, null, 2));
          sendResponse(payload);
        } catch (err) {
          diag.step = 'threw';
          sendResponse({
            ok: false,
            reason: String(err?.message ?? err),
            stack: String(err?.stack ?? ''),
            diagnostics: diag,
          });
        }
      })();
      return true;
    }

    default:
      return false;
  }
});

async function activeTabId() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab?.id ?? null;
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

// The content script watches for soft navigations itself, but webNavigation is
// the only signal that is reliable on all seven sites, so it is relayed in as
// well. Duplicate triggers are harmless — the content script de-duplicates.
chrome.webNavigation.onHistoryStateUpdated.addListener(
  (details) => {
    if (details.frameId !== 0) return;
    chrome.tabs.sendMessage(details.tabId, { type: 'SL_RENAVIGATE' }).catch(() => {});
    applyPanelOptions(details.tabId, details.url);
  },
  { url: TARGET_HOSTS.map((h) => ({ hostSuffix: h })) }
);

chrome.webNavigation.onCommitted.addListener(
  (details) => {
    if (details.frameId !== 0) return;
    applyPanelOptions(details.tabId, details.url);
  },
  { url: TARGET_HOSTS.map((h) => ({ hostSuffix: h })) }
);

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === 'loading' && info.url) applyPanelOptions(tabId, info.url);
  else if (info.status === 'complete' && tab.url) applyPanelOptions(tabId, tab.url);
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab?.url) applyPanelOptions(tabId, tab.url);
  const payload = byTab.get(tabId);
  if (payload) pushToPanel(payload);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  byTab.delete(tabId);
  chrome.storage.session.remove(`tab:${tabId}`).catch(() => {});
});

// ---------------------------------------------------------------------------
// Side panel
// ---------------------------------------------------------------------------

/**
 * Enables the panel on the seven target domains and disables it everywhere
 * else, so the icon is live exactly where the extension has something to say.
 */
function applyPanelOptions(tabId, url) {
  const onTarget = isTargetHost(hostOf(url));
  chrome.sidePanel
    .setOptions({ tabId, path: 'sidepanel/panel.html', enabled: onTarget })
    .catch(() => {});
}

/**
 * "Auto-open on the target domains" — as far as Chrome allows.
 *
 * chrome.sidePanel.open() requires a user gesture, and there is no API that
 * opens a side panel purely because a tab navigated somewhere. What this does
 * instead: the toolbar icon opens it; the panel is enabled only on the seven
 * target domains so it follows the user across them; and the first real click
 * on a target page is relayed here and used as the gesture. Chrome accepts
 * that in current versions but it is not contractual, so the call is allowed
 * to fail quietly.
 *
 * For the pitch: open it once with the toolbar icon before you start.
 */
function openPanelForTab(tabId) {
  try {
    chrome.sidePanel.open({ tabId }).catch(() => {});
  } catch {
    /* no gesture — the toolbar icon is the fallback */
  }
}

// ---------------------------------------------------------------------------
// Staleness
// ---------------------------------------------------------------------------

/**
 * Fingerprint of the sources as they were when this worker started, compared
 * on demand against what is on disk now. See lib/build.js for why this exists.
 */
const startupFingerprint = sourceFingerprint();

async function workerFreshness() {
  const [atStartup, onDisk] = await Promise.all([startupFingerprint, sourceFingerprint()]);
  return {
    startedAt: new Date(WORKER_STARTED_AT).toISOString(),
    atStartup,
    onDisk,
    stale: Boolean(atStartup && onDisk && atStartup !== onDisk),
  };
}

// Keep the index warm the moment anything loads this worker.
ensureReady().catch((e) => console.error('[SecondLook] boot', e));
