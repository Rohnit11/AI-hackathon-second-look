/**
 * build.js — is the service worker running the code that is on disk?
 *
 * Chrome re-reads an options page every time you open it, but the service
 * worker keeps running whatever it loaded until the extension is reloaded.
 * Edit background.js, open Options, hit Test, and you get a fresh page talking
 * to a stale worker — which looks exactly like a bug in the thing you just
 * fixed. That cost a debugging session, so it is now detectable.
 *
 * The worker fingerprints its own sources at startup, fingerprints them again
 * on demand, and reports whether the two agree. No hand-bumped version constant
 * to forget.
 */

/** Every file the service worker pulls in. Keep in step with its imports. */
export const WORKER_SOURCES = [
  'background.js',
  'config.js',
  'config.local.js',
  'lib/gemini.js',
  'lib/score.js',
  'lib/present.js',
  'lib/normalise.js',
  'lib/taxonomy.js',
  'lib/impact.js',
  'lib/colours.js',
  'lib/describe.js',
  'lib/build.js',
];

/** FNV-1a. Not security, just change detection — no crypto, no await chain. */
function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * Hash of the worker's sources as they currently sit on disk.
 * Returns null if anything cannot be read, which is reported as "cannot tell"
 * rather than as "stale".
 */
export async function sourceFingerprint() {
  try {
    const texts = await Promise.all(
      WORKER_SOURCES.map((p) =>
        fetch(chrome.runtime.getURL(p)).then((r) => (r.ok ? r.text() : Promise.reject(new Error(p))))
      )
    );
    // Each file hashed on its own and keyed by path, then hashed together.
    // Concatenating the sources and hashing once needs a separator that cannot
    // occur in the text, which is a needless thing to have to be right about.
    return fnv1a(WORKER_SOURCES.map((p, i) => `${p}:${fnv1a(texts[i])}`).join('|'));
  } catch {
    return null;
  }
}

/**
 * Decides whether the worker behind a reply is running this build.
 *
 * Pure, so it can be tested. The rule that matters: a build too old to answer
 * SL_WORKER_INFO is exactly the build that cannot tell you it is old, so the
 * absence of an answer counts as proof rather than as "unknown". Anything that
 * relies on the stale code cooperating will miss the case it exists for.
 *
 * @param {object}  a
 * @param {string}  a.pageVersion          manifest version the page was loaded with
 * @param {object?} a.info                 the SL_WORKER_INFO reply, if any
 * @param {string?} a.error                the sendMessage rejection, if any
 * @param {boolean} [a.replyHasDiagnostics] whether a Test reply carried diagnostics
 * @returns {{stale: boolean, why: string|null}}
 */
export function assessWorker({ pageVersion, info, error, replyHasDiagnostics }) {
  if (error) {
    return { stale: true, why: `the worker did not answer SL_WORKER_INFO (${error})` };
  }
  if (!info || typeof info.version !== 'string') {
    return { stale: true, why: 'the worker did not answer SL_WORKER_INFO, so it predates this build' };
  }
  if (info.version !== pageVersion) {
    return { stale: true, why: `worker reports v${info.version}, this page is v${pageVersion}` };
  }
  if (info.freshness?.stale) {
    return { stale: true, why: 'the worker booted before the current source files were written' };
  }
  if (replyHasDiagnostics === false) {
    return { stale: true, why: 'the Test reply carried no diagnostics, which only an old build does' };
  }
  return { stale: false, why: null };
}
