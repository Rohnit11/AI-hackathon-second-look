/**
 * settings/settings.js — paste the key, check it works.
 *
 * Values land in chrome.storage.local and take precedence over config.local.js.
 * Leaving the key blank here falls back to whatever that file holds, so a demo
 * machine can be pre-loaded and this page left untouched.
 *
 * Test goes through the service worker rather than calling Gemini from here,
 * so it exercises the same code path the extension actually uses — including
 * the host permission and the parser.
 */

import { assessWorker } from '../lib/build.js';

const $ = (id) => document.getElementById(id);
const els = {
  key: $('key'), reveal: $('reveal'), model: $('model'), timeout: $('timeout'),
  enabled: $('enabled'), save: $('save'), test: $('test'), copy: $('copy'),
  status: $('status'), output: $('output'), fileKey: $('file-key'), modelHint: $('model-hint'),
  demoMode: $('demo-mode'), demoHint: $('demo-hint'),
};

/**
 * Is the service worker running this build?
 *
 * The first version of this check asked the worker to report its own staleness,
 * which is useless precisely when it matters: an old worker has no such code,
 * so it says nothing and the page concludes all is well. That is exactly how
 * this got missed twice. The page now decides on its own evidence.
 *
 * Three independent signals, any one of which is conclusive:
 *   1. SL_WORKER_INFO goes unanswered — that case does not exist in old builds.
 *   2. The worker reports a different manifest version than this page's.
 *   3. A Test reply arrives with no `diagnostics` field, which only an old
 *      handler produces. Checked separately, in case 1 and 2 somehow pass.
 */
const PAGE_VERSION = chrome.runtime.getManifest().version;
let workerInfo = null;

async function probeWorker(replyHasDiagnostics) {
  try {
    const info = await chrome.runtime.sendMessage({ type: 'SL_WORKER_INFO' });
    return { ...assessWorker({ pageVersion: PAGE_VERSION, info, replyHasDiagnostics }), info };
  } catch (err) {
    // An unhandled message type closes the port without replying. That
    // rejection is the signal, not an error.
    return assessWorker({ pageVersion: PAGE_VERSION, error: String(err?.message ?? err) });
  }
}

const STALE_BANNER = (why, info) =>
  [
    '!'.repeat(70),
    'THIS SERVICE WORKER IS RUNNING OLDER CODE THAN WHAT IS ON DISK.',
    '',
    `  why             ${why}`,
    `  this page       v${PAGE_VERSION}`,
    info?.version ? `  worker          v${info.version}` : null,
    info?.freshness?.startedAt ? `  worker started  ${info.freshness.startedAt}` : null,
    info?.freshness?.atStartup ? `  sources it has  ${info.freshness.atStartup}` : null,
    info?.freshness?.onDisk ? `  sources on disk ${info.freshness.onDisk}` : null,
    '',
    'Open chrome://extensions and click the reload arrow on the SecondLook card.',
    'A page refresh is not enough — Chrome re-reads this page every time you open',
    'it, but keeps the worker running whatever it loaded. Check the card says',
    `v${PAGE_VERSION}; if it does not, the folder Chrome loaded is not the one being`,
    'edited.',
    '!'.repeat(70),
    '',
  ]
    .filter((l) => l !== null)
    .join('\n');

function setStatus(text, kind) {
  els.status.textContent = text;
  if (kind) els.status.dataset.kind = kind;
  else delete els.status.dataset.kind;
}

function show(obj) {
  els.output.textContent = typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2);
  els.output.hidden = false;
  els.copy.hidden = false;
}

/**
 * The whole reply, in the order you want to read it when something is wrong:
 * what the extension did locally, then the HTTP status, then the response body
 * verbatim. Nothing here is summarised or truncated — a summary is what turned
 * a local filter miss into a string that read like an API error.
 */
function renderDiagnostics(result) {
  const out = [];
  const rule = (t) => `${'─'.repeat(8)} ${t} ${'─'.repeat(Math.max(0, 60 - t.length))}`;

  // Before anything else, because a stale worker invalidates everything below.
  if (workerInfo?.stale) out.push(STALE_BANNER(workerInfo.why, workerInfo.info));

  out.push(rule('OUTCOME'));
  out.push(`ok         ${result?.ok === true}`);
  if (result?.reason) out.push(`reason     ${result.reason}`);
  if (result?.status != null) out.push(`httpStatus ${result.status}`);
  if (result?.ms != null) out.push(`elapsed    ${result.ms} ms`);
  if (result?.stack) out.push(`\nstack\n${result.stack}`);

  if (result?.diagnostics) {
    out.push('');
    out.push(rule('WHAT THE EXTENSION DID BEFORE CALLING'));
    out.push(JSON.stringify(result.diagnostics, null, 2));
    if (result.diagnostics.keyMatchesPanelKey === false) {
      out.push('');
      out.push('!! The key Test used is NOT the key the panel uses. Press Save first,');
      out.push('!! or clear the field so Test falls back to the stored key.');
    }
  }

  const d = result?.debug;
  if (d) {
    out.push('');
    out.push(rule('REQUEST'));
    out.push(
      JSON.stringify(
        { model: d.model, listingCount: d.listingCount, listingIds: d.listingIds, stoppedBefore: d.stoppedBefore ?? null },
        null,
        2
      )
    );

    for (const [i, a] of (d.attempts ?? []).entries()) {
      out.push('');
      out.push(rule(`ATTEMPT ${i + 1}${a.rung && a.rung !== 'full' ? ` (retry, rung "${a.rung}")` : ''}`));

      out.push('--- REQUEST ---');
      out.push(`${a.method ?? 'POST'} ${a.endpoint}`);
      out.push(`headers: ${(a.headerNames ?? []).join(', ')}   (the key travels in x-goog-api-key and is never shown here)`);
      out.push(`promptBytes ${a.promptBytes}`);
      out.push('');
      out.push('generationConfig:');
      out.push(JSON.stringify(a.generationConfig, null, 2));
      if (a.promptText) {
        out.push('');
        out.push('prompt (verbatim, this is contents[0].parts[0].text):');
        out.push(a.promptText);
      }
      if (a.requestBody) {
        out.push('');
        out.push('full request body as sent:');
        out.push(JSON.stringify(a.requestBody, null, 2));
      }

      out.push('');
      out.push('--- RESPONSE ---');
      if (a.transportError) out.push(`transportError ${a.transportError}`);
      out.push(`HTTP ${a.httpStatus ?? '—'} ${a.httpStatusText ?? ''}   ${a.ms} ms`);
      out.push(`finishReason ${a.finishReason ?? '—'}   parts ${a.partCount ?? 0}   modelVersion ${a.modelVersion ?? '—'}`);
      out.push(`promptFeedback ${JSON.stringify(a.promptFeedback ?? null)}`);
      out.push(`safetyRatings  ${JSON.stringify(a.safetyRatings ?? null)}`);
      out.push(`usageMetadata  ${JSON.stringify(a.usageMetadata ?? null)}`);
      out.push('');
      out.push('raw response body (verbatim, untruncated):');
      out.push(a.rawBody ?? '(no body — the request never completed)');
    }

    if (d.parsedArrayLength != null || d.sanitisedLength != null) {
      out.push('');
      out.push(rule('PARSING'));
      out.push(
        JSON.stringify(
          {
            parsedArrayLength: d.parsedArrayLength ?? null,
            sanitisedLength: d.sanitisedLength ?? null,
            droppedByValidator: d.droppedByValidator ?? null,
          },
          null,
          2
        )
      );
    }
  }

  if (result?.verdicts) {
    out.push('');
    out.push(rule('VERDICTS'));
    out.push(JSON.stringify(result.verdicts, null, 2));
  }

  // Last section, always. Whatever the sections above did or did not find, this
  // is the entire object the service worker sent back, verbatim. The failure
  // that took three rounds to pin down was invisible because the renderer had
  // nothing to render and said nothing about it.
  out.push('');
  out.push(rule('RAW REPLY FROM THE SERVICE WORKER'));
  out.push(`keys: ${result ? Object.keys(result).join(', ') || '(none)' : '(no reply at all)'}`);
  out.push(JSON.stringify(result, null, 2));

  return out.join('\n');
}

async function load() {
  // Say it before anything is clicked, rather than making a failed Test the
  // first hint that the worker is old.
  workerInfo = await probeWorker();
  if (workerInfo.stale) {
    setStatus('Stale service worker — reload the extension on chrome://extensions.', 'bad');
    show(STALE_BANNER(workerInfo.why, workerInfo.info));
  }

  const settings = await chrome.runtime
    .sendMessage({ type: 'SL_GET_SETTINGS' })
    .catch(() => ({}));
  els.key.value = settings.apiKey ?? '';
  els.model.value = settings.model ?? '';
  // The old default was written into chrome.storage.local, which outranks every
  // default in the source. getSettings() ignores that one value; say so here,
  // because a setting that silently stops meaning what it says is worse than a
  // wrong one you can see.
  if (settings.modelMigratedFrom) {
    els.modelHint.textContent =
      `This profile had "${settings.modelMigratedFrom}" saved, which was an old default rather than a choice. ` +
      `Now using ${settings.model}. Type a name here and Save to override.`;
  }
  els.timeout.value = settings.timeoutMs ?? 6000;
  els.enabled.checked = settings.enabled !== false;
  els.demoMode.checked = settings.demoMode === true;
  describeFreeze();
  els.fileKey.textContent = settings.fileKeyPresent
    ? 'config.local.js also has a key. Anything you save here wins.'
    : 'config.local.js has no key, so this page is the only source.';
}

/**
 * What the frozen set actually holds, read straight from the file.
 *
 * The AI half of Demo mode is either a RECORDING of what the model said or a
 * deterministic stand-in, and those are not the same claim to make in front of
 * judges. tools/build-demo-freeze.mjs stamps which; this prints it where the
 * toggle is, so turning Demo mode on and saying "here is what Gemini returned"
 * cannot happen by accident.
 */
async function describeFreeze() {
  try {
    const res = await fetch(chrome.runtime.getURL('data/demo-freeze.json'));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const freeze = await res.json();
    const built = new Date(freeze.builtAt);
    const when = Number.isNaN(built.getTime()) ? freeze.builtAt : built.toLocaleDateString();
    const ai =
      freeze.aiSource === 'recorded'
        ? `the AI side is a RECORDING of ${freeze.model}`
        : freeze.aiSource === 'mixed'
          ? `the AI side is PART recording, part stand-in (${freeze.recorded} recorded, ${freeze.synthesised} synthesised)`
          : 'the AI side is a SYNTHESISED stand-in, not a recording of anything the model said';
    els.demoHint.textContent =
      `${freeze.entries.length} pages frozen on ${when}; ${ai}. ` +
      'Both sides of the Local / AI toggle come from this file, so the toggle still works offline. ' +
      'The extension icon shows a DEMO badge and the panel shows a banner the whole time it is on.';
  } catch (err) {
    els.demoHint.textContent =
      `Could not read data/demo-freeze.json (${err.message}). Demo mode will show an error rather than frozen results — run: node tools/build-demo-freeze.mjs`;
  }
}

els.reveal.addEventListener('click', () => {
  const showing = els.key.type === 'text';
  els.key.type = showing ? 'password' : 'text';
  els.reveal.textContent = showing ? 'Show' : 'Hide';
});

els.copy.addEventListener('click', async () => {
  await navigator.clipboard.writeText(els.output.textContent).catch(() => {});
  els.copy.textContent = 'Copied';
  setTimeout(() => { els.copy.textContent = 'Copy'; }, 1200);
});

els.save.addEventListener('click', async () => {
  setStatus('Saving…', 'busy');
  await chrome.runtime.sendMessage({
    type: 'SL_SET_SETTINGS',
    settings: {
      apiKey: els.key.value.trim(),
      model: els.model.value.trim(),
      timeoutMs: Number(els.timeout.value) || 6000,
      enabled: els.enabled.checked,
      demoMode: els.demoMode.checked,
    },
  });
  setStatus('Saved.', 'ok');
  els.output.hidden = true;
  els.copy.hidden = true;
});

els.test.addEventListener('click', async () => {
  setStatus('Calling Gemini…', 'busy');
  els.output.hidden = true;
  els.copy.hidden = true;

  const result = await chrome.runtime.sendMessage({
    type: 'SL_TEST_GEMINI',
    settings: {
      apiKey: els.key.value.trim(),
      model: els.model.value.trim(),
      timeoutMs: Number(els.timeout.value) || 6000,
    },
  });

  // Re-probe: the worker may have been reloaded since the page opened. The
  // reply's own shape is fed in as a third, independent signal.
  workerInfo = await probeWorker(Boolean(result?.diagnostics));

  if (workerInfo.stale) {
    setStatus('Stale service worker — reload the extension, then test again.', 'bad');
  } else if (result?.ok) {
    setStatus(`Works — ${result.verdicts.length} verdict(s) in ${result.ms} ms.`, 'ok');
  } else {
    setStatus(`Failed — ${result?.reason ?? 'no response from the service worker'}`, 'bad');
  }
  // Printed either way. A call that succeeds is also worth inspecting: it is
  // where you see thoughtsTokenCount and whether the schema retry fired.
  show(renderDiagnostics(result ?? { ok: false, reason: 'no response from the service worker' }));
});

load();
