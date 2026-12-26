/**
 * config.js — the defaults, plus config.local.js if it happens to exist.
 *
 * THIS FILE IS COMMITTED. config.local.js is NOT: it is gitignored so a real
 * key can live in it, which means a fresh checkout does not have it.
 *
 * That mattered more than it looks. background.js used to do
 *
 *     import { CONFIG } from './config.local.js';
 *
 * a STATIC import of a file that is, by design, absent on any machine that has
 * not been set up by hand. A missing static import does not degrade the service
 * worker, it stops it evaluating at all: no panel, no local ranking, no error
 * in the UI, nothing. It worked here only because this laptop happens to have
 * the file. Loading it dynamically turns "the extension is dead" into "the
 * extension has no pre-loaded key", which is a state the Options page already
 * handles.
 *
 * The key is expected to come from chrome.storage.local via the Options page
 * anyway; config.local.js is only a convenience for pre-loading a machine.
 */

/** Defaults. Keep in sync with config.example.js, which is what people copy. */
const DEFAULTS = {
  GEMINI_API_KEY: '',
  GEMINI_MODEL: 'gemini-3.6-flash',
  GEMINI_TIMEOUT_MS: 6000,
  GEMINI_MIN_INTERVAL_MS: 3000,
  GEMINI_ENABLED: true,
};

let cached = null;
let source = 'defaults';

/**
 * @returns {Promise<object>} the merged config. Never rejects.
 *
 * The catch here is not swallowing a bug: config.local.js being absent is the
 * EXPECTED state on a machine nobody has set up, and `configSource()` reports
 * which of the two happened so the Options page can say so out loud.
 */
export async function getConfig() {
  if (cached) return cached;
  try {
    const mod = await import('./config.local.js');
    cached = { ...DEFAULTS, ...(mod?.CONFIG ?? {}) };
    source = 'config.local.js';
  } catch {
    cached = { ...DEFAULTS };
    source = 'defaults (config.local.js absent)';
  }
  return cached;
}

/** Which of the two the running worker actually loaded. For diagnostics. */
export function configSource() {
  return source;
}

export { DEFAULTS };
