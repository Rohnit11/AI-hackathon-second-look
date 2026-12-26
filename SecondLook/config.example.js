/**
 * Copy this file to `config.local.js` and put your key in it.
 *
 * `config.local.js` is gitignored. This file is not — never put a real key here.
 *
 * The settings page (extension icon -> right click -> Options, or
 * chrome://extensions -> SecondLook -> Extension options) writes to
 * chrome.storage.local, and that takes precedence over anything set here. The
 * file is only useful for pre-loading a key on a machine you control, so the
 * demo laptop works straight after `Load unpacked`.
 */

export const CONFIG = {
  // https://aistudio.google.com/apikey  — free tier, no card.
  GEMINI_API_KEY: '',

  // The model this project runs on. If your key's free tier does not cover it,
  // the settings page's Test button will say so.
  //
  // Note for anyone changing this: lib/gemini.js sends a DIFFERENT thinking
  // field per model family — thinkingConfig.thinkingLevel to gemini-3.*,
  // thinkingConfig.thinkingBudget to gemini-2.5.* — because the API errors on
  // the wrong one. A model outside both families gets neither.
  GEMINI_MODEL: 'gemini-3.6-flash',

  // Give up and use the local ranking after this long. Keep it short: the panel
  // is already showing local results by the time this call is in flight.
  GEMINI_TIMEOUT_MS: 6000,

  // Free tier is roughly 5-15 requests a minute. This is the floor between two
  // calls; inside it, SecondLook silently skips Gemini rather than burning quota
  // while someone clicks through a catalogue.
  GEMINI_MIN_INTERVAL_MS: 3000,

  // Set false to run purely local without clearing the key.
  GEMINI_ENABLED: true,
};
