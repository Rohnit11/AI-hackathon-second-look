/**
 * sidepanel/panel.js — renders whatever the service worker pushes.
 *
 * Holds no state of its own beyond the last payload and which side of the
 * Local / AI toggle is showing. The worker is the source of truth; the panel
 * says hello when it opens, and after that it just listens. That is what lets
 * it survive the worker being suspended underneath it: the reply to
 * SL_PANEL_HELLO comes from session storage if the in-memory copy is gone.
 *
 * The toggle is the demo's centrepiece, so it never does work on click. Every
 * payload carries BOTH result sets — `local` and `ai` — and switching re-reads
 * the one already in memory. No message to the worker, no refetch, no second
 * Gemini call. The card elements are kept across the switch and moved with
 * FLIP, so the reordering is something you watch rather than something that has
 * already happened by the time you look.
 */

const $ = (id) => document.getElementById(id);

const els = {
  demoBanner: $('demo-banner'),
  demoText: $('demo-text'),
  count: $('count'),
  rescan: $('rescan'),
  mode: $('mode'),
  modeLocal: $('mode-local'),
  modeAi: $('mode-ai'),
  modeCaption: $('mode-caption'),
  viewing: $('viewing'),
  viewingImg: $('viewing-img'),
  viewingName: $('viewing-name'),
  viewingMeta: $('viewing-meta'),
  results: $('results'),
  state: $('state'),
  stateTitle: $('state-title'),
  stateBody: $('state-body'),
  cards: $('cards'),
  debug: $('debug'),
  impact: $('impact'),
  co2: $('co2'),
  water: $('water'),
  impactSource: $('impact-source'),
  template: $('card-template'),
};

let currentTabId = null;

/**
 * `preferred` is what the user asked for and only a click changes it. The mode
 * actually showing is preferred-if-possible, so a panel that opens while Gemini
 * is still thinking starts on Local and slides into AI when the answer lands —
 * animated, because that transition is worth seeing.
 */
const state = {
  payload: null,
  preferred: 'ai',
};

/** id -> the live card element, so a mode switch moves nodes instead of rebuilding. */
const cardsById = new Map();

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

const aiAvailable = () => Array.isArray(state.payload?.ai) && state.payload.ai.length > 0;
const effectiveMode = () => (state.preferred === 'ai' && aiAvailable() ? 'ai' : 'local');
const activeList = () => (effectiveMode() === 'ai' ? state.payload?.ai : state.payload?.local) ?? [];

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const nf = new Intl.NumberFormat('en-GB');

const money = (value, currency) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  try {
    return new Intl.NumberFormat('en-GB', {
      style: 'currency',
      currency: currency || 'EUR',
      maximumFractionDigits: n % 1 === 0 ? 0 : 2,
    }).format(n);
  } catch {
    return `€${n}`;
  }
};

const titleCase = (s) => String(s ?? '').replace(/\b\w/g, (c) => c.toUpperCase());

function showState(title, body) {
  els.cards.replaceChildren();
  cardsById.clear();
  els.stateTitle.textContent = title;
  els.stateBody.textContent = body ?? '';
  els.state.hidden = false;
  els.cards.hidden = true;
}

function hideState() {
  els.state.hidden = true;
  els.cards.hidden = false;
}

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

/** The half of a card that does not change between modes. */
function createCard(hit) {
  const node = els.template.content.firstElementChild.cloneNode(true);
  node.dataset.id = hit.id;

  const q = (sel) => node.querySelector(sel);
  q('.card-link').href = hit.listing_url ?? '#';

  // image_url points at a bundled SVG tile, so this should never fail. The
  // fallback stays because a missing tile after a half-finished catalogue
  // rebuild should read as a gap, not as a broken-image glyph.
  const img = q('.card-img');
  const media = q('.card-media');
  const placeholder = () => {
    img.hidden = true;
    media.dataset.placeholder = String(hit.subcategory ?? hit.category ?? '')
      .split(' ')
      .map((w) => w[0])
      .join('')
      .slice(0, 3)
      .toUpperCase();
  };
  if (hit.image_url) {
    img.addEventListener('error', placeholder, { once: true });
    img.src = hit.image_url;
    img.alt = hit.title ?? '';
  } else {
    placeholder();
  }

  q('.card-title').textContent = hit.title ?? hit.id;
  q('.market').textContent = hit.marketplace ?? '';
  q('.condition').textContent = titleCase(hit.condition ?? '');
  q('.price').textContent = money(hit.price, 'EUR');

  const save = q('.saving');
  save.textContent = hit.saving_pct != null ? `−${hit.saving_pct}%` : '';

  return node;
}

/**
 * The half that does.
 *
 * AI mode gets the badge, Gemini's confidence and Gemini's reason. Local mode
 * gets the raw score instead of a badge, because the local ranker sorts by a
 * number and holds no opinion about what a match *is* — putting EXACT MATCH on
 * a locally ranked card would claim a judgement nothing made.
 */
function fillCard(node, hit, mode) {
  const q = (sel) => node.querySelector(sel);
  const badge = q('.badge');
  const rawscore = q('.rawscore');

  if (mode === 'ai') {
    badge.textContent = hit.match_type.label;
    badge.dataset.type = hit.match_type.key;
    badge.hidden = false;
    rawscore.hidden = true;
  } else {
    rawscore.textContent = `score ${Number(hit.score).toFixed(3)}`;
    rawscore.hidden = false;
    badge.hidden = true;
  }

  q('.conf-fill').style.width = `${hit.confidence}%`;
  q('.conf-label').textContent = `${hit.confidence}%`;
  q('.card-reason').textContent = hit.reason ?? '';
}

// ---------------------------------------------------------------------------
// The switch
// ---------------------------------------------------------------------------

const MOVE_MS = 340;
const FADE_MS = 200;

/**
 * Rebuilds the list, with the staggered entrance. Used when the product
 * changes — there is nothing meaningful to animate between two garments.
 */
function fullRender(list, mode) {
  els.cards.replaceChildren();
  cardsById.clear();
  for (const hit of list) {
    const node = createCard(hit);
    fillCard(node, hit, mode);
    cardsById.set(hit.id, node);
    els.cards.append(node);
  }
  // Let the entrance finish, then stop it applying again on a later mode
  // switch, where FLIP does the moving instead.
  setTimeout(() => {
    for (const node of cardsById.values()) node.classList.add('is-settled');
  }, 400);
}

/**
 * FLIP between the two result sets.
 *
 * Record where everything is, reorder the DOM, then transform each survivor
 * back to where it was and release it — so it appears to travel. Leavers come
 * out of flow first, so the survivors reflow once rather than twice, and the
 * leavers fade where they stand instead of vanishing under the cards closing
 * over them.
 */
function transitionTo(list, mode) {
  const targetIds = new Set(list.map((h) => h.id));

  // FIRST
  const before = new Map();
  for (const [id, node] of cardsById) before.set(id, node.getBoundingClientRect());
  const listRect = els.cards.getBoundingClientRect();

  const leaving = [];
  for (const id of [...cardsById.keys()]) {
    if (targetIds.has(id)) continue;
    const node = cardsById.get(id);
    const rect = before.get(id);
    node.style.top = `${rect.top - listRect.top}px`;
    node.style.height = `${rect.height}px`;
    node.classList.add('is-leaving');
    cardsById.delete(id);
    leaving.push(node);
  }

  const entering = [];
  for (const hit of list) {
    let node = cardsById.get(hit.id);
    if (!node) {
      node = createCard(hit);
      node.classList.add('is-settled');
      cardsById.set(hit.id, node);
      entering.push(node);
    }
    fillCard(node, hit, mode);
    els.cards.append(node); // appending an element already in the DOM moves it
  }

  if (reducedMotion()) {
    for (const node of leaving) node.remove();
    return;
  }

  // LAST, INVERT, PLAY
  for (const [id, node] of cardsById) {
    const first = before.get(id);
    if (!first) continue;
    const dy = first.top - node.getBoundingClientRect().top;
    if (Math.abs(dy) < 1) continue;
    node.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], {
      duration: MOVE_MS,
      easing: 'cubic-bezier(.2,.7,.3,1)',
    });
  }

  for (const node of entering) {
    node.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], {
      duration: FADE_MS,
      easing: 'ease-out',
    });
  }

  for (const node of leaving) {
    node
      .animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.97)' }], {
        duration: FADE_MS,
        easing: 'ease-out',
        fill: 'forwards',
      })
      .finished.catch(() => {})
      .then(() => node.remove());
  }
}

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

/** Why the AI side is unavailable, in one short line. Never a broken state. */
function aiUnavailableNote(aiState) {
  switch (aiState?.state) {
    case 'pending':
      return 'Asking Gemini…';
    case 'off':
      return /no API key/i.test(aiState.reason ?? '')
        ? 'AI off — add a Gemini key in the extension options'
        : `AI off — ${aiState.reason ?? 'disabled'}`;
    case 'failed':
      return /rate limit/i.test(aiState.reason ?? '')
        ? 'AI unavailable — rate limited, showing local ranking'
        : `AI unavailable — ${aiState.reason ?? 'the call did not return'}`;
    default:
      return 'AI unavailable — showing local ranking';
  }
}

function renderMode() {
  const payload = state.payload;
  if (!payload || payload.status !== 'ok') {
    els.mode.hidden = true;
    return;
  }
  els.mode.hidden = false;

  const mode = effectiveMode();
  const ready = aiAvailable();

  els.modeAi.disabled = !ready;
  els.modeAi.setAttribute('aria-checked', String(mode === 'ai'));
  els.modeLocal.setAttribute('aria-checked', String(mode === 'local'));

  if (!ready) {
    els.modeCaption.textContent = aiUnavailableNote(payload.aiState);
    els.modeCaption.dataset.kind = payload.aiState?.state === 'pending' ? 'pending' : 'off';
    return;
  }

  delete els.modeCaption.dataset.kind;
  const delta = payload.delta;
  if (mode === 'ai') {
    els.modeCaption.textContent = delta?.caption ?? `${payload.ai.length} results reviewed by AI`;
  } else {
    const bits = [`${payload.local.length} results ranked by score`];
    if (delta?.removed) bits.push(`AI drops ${delta.removed}`);
    if (delta?.reordered) bits.push(`reorders ${delta.reordered}`);
    els.modeCaption.textContent = bits.join(' · ');
  }
}

function setMode(next) {
  if (next === state.preferred) return;
  state.preferred = next;
  const mode = effectiveMode();
  renderMode();
  const list = activeList();
  els.count.textContent = String(list.length);
  transitionTo(list, mode);
  renderDebug(state.payload);
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------

function renderViewing(product) {
  if (!product) {
    els.viewing.hidden = true;
    return;
  }
  els.viewing.hidden = false;
  els.viewingName.textContent = product.name ?? '(unnamed product)';

  const meta = [
    product.brand,
    product.subcategory,
    product.colour,
    product.price ? money(product.price, product.currency) : null,
  ].filter(Boolean);
  els.viewingMeta.textContent = meta.join(' · ');

  if (product.image) {
    els.viewingImg.addEventListener('error', () => { els.viewingImg.hidden = true; }, { once: true });
    els.viewingImg.src = product.image;
    els.viewingImg.hidden = false;
  } else {
    els.viewingImg.hidden = true;
  }
}

function renderImpact(impact, count) {
  if (!impact || !count) {
    els.impact.hidden = true;
    return;
  }
  els.impact.hidden = false;
  els.co2.textContent = nf.format(Math.round(impact.co2Kg));
  // The "~" is load-bearing: the water figure is an estimate unless ADEME
  // published one for this garment. See lib/impact.js.
  els.water.textContent = `~${nf.format(impact.waterL)}`;
  els.impactSource.textContent =
    `CO₂ for one ${String(impact.ademeLabel).toLowerCase()} — ${impact.source.co2}. ` +
    (impact.waterSourced
      ? `Water: ${impact.source.waterSourced}.`
      : `Water figure is an ${impact.source.water}, not ADEME.`);
}

function renderDebug(payload) {
  const d = payload?.diagnostics;
  if (!d) {
    els.debug.hidden = true;
    return;
  }

  const ai = payload.aiState ?? {};
  let aiNote;
  if (ai.state === 'ok' && ai.frozen) {
    // Frozen is a THIRD thing and must not read like either of the other two.
    // "AI: frozen in 0ms" would have looked like a very fast live call, which
    // is the one misreading that matters when you are on stage saying what the
    // model just did.
    aiNote =
      `AI: FROZEN demo set (${payload.demo?.aiSource === 'recorded' ? `recorded from ${payload.demo?.model}` : 'stand-in, not a recording'})` +
      (ai.dropped ? `, ${ai.dropped} dropped as not relevant` : '');
  } else if (ai.state === 'ok') {
    aiNote =
      `AI: ${ai.model}${ai.cached ? ' (cached)' : ` in ${ai.ms}ms`}` +
      (ai.dropped ? `, ${ai.dropped} dropped as not relevant` : '');
  } else if (ai.state === 'pending') {
    aiNote = 'AI: asking Gemini…';
  } else if (ai.state === 'off') {
    aiNote = `AI: off — ${ai.reason}`;
  } else if (ai.state === 'failed') {
    aiNote = `AI: local ranking — ${ai.reason}`;
  } else {
    aiNote = null;
  }

  // Colour carries its confidence because the whole point of tracking it is
  // that a "low" colour is a guess the ranking only half-trusts, and that is
  // worth seeing when a result looks odd. Gender is here for the same reason:
  // "unknown" means no penalty was applied either way, not that it was ignored.
  const colourNote = d.colour
    ? `colour: ${d.colour} (${d.colourConfidence ?? 'unknown'}${d.colourFrom ? `, ${d.colourFrom}` : ''})`
    : 'colour: none found';
  const genderNote = d.gender
    ? `gender: ${d.gender}${d.genderFrom ? ` (${d.genderFrom})` : ''}`
    : 'gender: unknown — no penalty applied';

  const bits = [
    `mode: ${effectiveMode()}`,
    `filter: ${d.stageNote ?? d.stage ?? '—'}`,
    d.indexSize ? `corpus: ${d.indexSize}` : null,
    `read from: ${(d.sources ?? []).join(' + ') || 'unknown'}`,
    colourNote,
    genderNote,
    d.brandInCorpus === false ? 'brand not in the resale corpus' : null,
    aiNote,
    d.queryTokens ? `tokens: ${d.queryTokens}` : null,
  ].filter(Boolean);

  els.debug.textContent = bits.join(' · ');
  els.debug.hidden = false;
}

/**
 * The demo-mode banner.
 *
 * Driven by every payload rather than read once at load, so it appears the
 * moment the setting changes and disappears the moment it is turned off — a
 * banner that can lag behind the actual mode is worse than none.
 */
function renderDemoBanner(payload) {
  const demo = payload?.demo;
  if (!demo?.on) {
    els.demoBanner.hidden = true;
    els.demoText.textContent = '';
    return;
  }

  if (!demo.frozen) {
    els.demoText.innerHTML =
      '<b>DEMO MODE</b> — this page is not in the frozen set. Results are live and local; Gemini is not being called.';
    els.demoBanner.hidden = false;
    return;
  }

  const built = demo.builtAt ? new Date(demo.builtAt) : null;
  const when = built && !Number.isNaN(built.getTime()) ? built.toLocaleDateString() : null;
  // Say what the AI half actually is. "Recorded" and "synthesised" are
  // different claims and only one of them is "what the model returned".
  const ai =
    demo.aiSource === 'recorded'
      ? `AI side recorded from ${demo.model ?? 'the model'}`
      : demo.aiSource === 'mixed'
        ? 'AI side part recorded, part stand-in'
        : 'AI side is a stand-in, not a recording';
  els.demoText.innerHTML = `<b>DEMO MODE</b> — frozen results${when ? `, ${when}` : ''}. ${ai}.`;
  els.demoBanner.hidden = false;
}

function applyPayload(payload) {
  const previous = state.payload;
  state.payload = payload;

  clearWatchdog();
  renderDemoBanner(payload);

  if (!payload) {
    els.count.hidden = true;
    els.mode.hidden = true;
    renderViewing(null);
    els.impact.hidden = true;
    els.debug.hidden = true;
    showState('Nothing detected yet', 'Open a product page on one of the supported retailers.');
    return;
  }

  switch (payload.status) {
    case 'no-product':
      els.count.hidden = true;
      els.mode.hidden = true;
      renderViewing(null);
      els.impact.hidden = true;
      els.debug.hidden = true;
      showState(
        'Not a product page',
        payload.hostname
          ? `Nothing product-shaped found on ${payload.hostname}. Open a single item.`
          : 'Open a single product page.'
      );
      return;

    // The strict category filter found nothing. Say which categories exist
    // rather than showing something from the wrong one.
    case 'no-category': {
      els.count.hidden = true;
      els.mode.hidden = true;
      els.impact.hidden = true;
      renderViewing(payload.product);
      renderDebug(payload);
      const cats = payload.categories ?? [];
      showState(
        'No second-hand match in this category yet',
        cats.length
          ? `The demo catalogue covers ${cats.slice(0, -1).join(', ')}${cats.length > 1 ? ' and ' : ''}${cats[cats.length - 1]}.`
          : 'The demo catalogue is empty.'
      );
      return;
    }

    // The extractor threw on this page and ran out of retries.
    case 'extract-failed':
      els.count.hidden = true;
      els.mode.hidden = true;
      els.impact.hidden = true;
      renderViewing(null);
      els.debug.hidden = true;
      showState(
        'Could not read this page',
        `${payload.attempts ? `Tried ${payload.attempts} times. ` : ''}${payload.error ?? 'The page reader failed.'} — press Rescan, or open the product page again.`
      );
      return;

    case 'error':
      renderViewing(payload.product);
      els.count.hidden = true;
      els.mode.hidden = true;
      els.impact.hidden = true;
      showState('Could not finish the match', payload.error ?? 'Unknown error.');
      return;

    case 'ok':
      break;

    default:
      showState('Waiting for a product…', '');
      return;
  }

  renderViewing(payload.product);

  const mode = effectiveMode();
  const list = activeList();

  if (!list.length) {
    els.count.hidden = true;
    els.mode.hidden = true;
    els.impact.hidden = true;
    showState('No second-hand matches', 'The catalogue has nothing close to this piece.');
    return;
  }

  els.count.textContent = String(list.length);
  els.count.hidden = false;

  // Same product with cards already on screen: animate between the two states
  // instead of rebuilding. This is the path the Gemini answer arrives on, so
  // the panel visibly re-ranks itself the moment the model comes back.
  const sameProduct =
    previous?.status === 'ok' &&
    previous?.product?.url === payload.product?.url &&
    cardsById.size > 0 &&
    !els.cards.hidden;

  hideState();
  if (sameProduct) transitionTo(list, mode);
  else fullRender(list, mode);

  renderMode();
  renderImpact(payload.impact, list.length);
  renderDebug(payload);
  if (!sameProduct) els.results.scrollTop = 0;
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

els.modeLocal.addEventListener('click', () => setMode('local'));
els.modeAi.addEventListener('click', () => setMode('ai'));

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== 'SL_RESULTS') return;
  // Ignore chatter about tabs the user is not looking at.
  if (currentTabId != null && msg.payload?.tabId != null && msg.payload.tabId !== currentTabId) return;
  applyPayload(msg.payload);
});

els.rescan.addEventListener('click', () => {
  showState('Re-reading the page…', '');
  state.payload = null;
  startWatchdog();
  chrome.runtime.sendMessage({ type: 'SL_RESCAN_REQUEST', tabId: currentTabId }).catch(() => {});
});

async function hello() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  currentTabId = tab?.id ?? null;

  const reply = await chrome.runtime
    .sendMessage({ type: 'SL_PANEL_HELLO', tabId: currentTabId })
    .catch(() => null);

  if (reply?.payload) {
    clearWatchdog();
    applyPayload(reply.payload);
  } else {
    showState('Reading the page…', 'Looking for a product on this tab.');
    startWatchdog();
  }
}

/**
 * Nothing may wait for ever.
 *
 * The content script re-reads on a curve that ends at 4s, then reports either a
 * product, "no product", or that it threw. If NONE of those arrives — the
 * script was never injected, the tab is a page the manifest does not match, or
 * the worker died between the two — the panel used to sit on "Reading the
 * page…" with no way out. On stage that is indistinguishable from a hang.
 *
 * 9s is the 4s curve, plus the worker round trip, plus room for a cold start.
 */
const WATCHDOG_MS = 9000;
let watchdog = null;

function clearWatchdog() {
  if (watchdog) clearTimeout(watchdog);
  watchdog = null;
}

function startWatchdog() {
  clearWatchdog();
  watchdog = setTimeout(() => {
    watchdog = null;
    // Only fire if nothing has landed since. A payload of any kind counts.
    if (state.payload) return;
    showState(
      'Nothing came back from this page',
      'The page reader did not report within 9 seconds. Press Rescan. If this is not a product page on a supported retailer, that is expected.'
    );
  }, WATCHDOG_MS);
}

// The panel follows the user between tabs; re-ask on every switch.
chrome.tabs.onActivated.addListener(hello);
chrome.windows?.onFocusChanged?.addListener(() => hello());

hello();
