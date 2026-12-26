/**
 * tools/local-key.mjs — find the Gemini key without it passing through a shell.
 *
 * Two sources, in order:
 *
 *   1. process.env.GEMINI_API_KEY
 *   2. CONFIG.GEMINI_API_KEY in config.local.js
 *
 * The second exists so the key can live in the gitignored file the project
 * already keeps it in, instead of being retyped on a command line every time —
 * where it ends up in shell history, in scrollback, and in anything reading
 * either. config.local.js is already the documented place to pre-load a key on
 * a machine you control.
 *
 * Nothing here ever returns or prints the key itself except to the caller that
 * needs it for the request. `describeKey()` is what goes on screen.
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function loadKey() {
  const fromEnv = String(process.env.GEMINI_API_KEY ?? '').trim();
  // A literal "..." is the placeholder out of RUNSHEET.md, pasted verbatim.
  // Sending it produces a confusing API_KEY_INVALID rather than an obvious
  // "you did not set a key", so catch it here.
  if (fromEnv && fromEnv !== '...') return { key: fromEnv, from: 'GEMINI_API_KEY' };
  if (fromEnv === '...') {
    return { key: '', from: 'placeholder', note: 'GEMINI_API_KEY is literally "..." — that is the placeholder from RUNSHEET.md, not a key' };
  }

  try {
    const mod = await import(`file://${path.join(ROOT, 'config.local.js')}`);
    const fromFile = String(mod?.CONFIG?.GEMINI_API_KEY ?? '').trim();
    if (fromFile) return { key: fromFile, from: 'config.local.js' };
    return { key: '', from: 'none', note: 'config.local.js has an empty GEMINI_API_KEY' };
  } catch {
    return { key: '', from: 'none', note: 'no GEMINI_API_KEY and no config.local.js' };
  }
}

/** Safe to print: length and prefix only, never the key. */
export function describeKey({ key, from }) {
  if (!key) return 'no key';
  return `${key.length} chars, starts ${key.slice(0, 6)}…, from ${from}`;
}
