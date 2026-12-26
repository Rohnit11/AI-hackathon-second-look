/**
 * gemini.js — the optional AI re-rank.
 *
 * Sends the page's product plus the local top 10 to Gemini Flash and asks for
 * a JSON array judging each one. Everything about this file is built around
 * one rule: it must never be able to break the demo. It does not throw, it
 * does not retry, it times out fast, and every failure path returns
 * `{ ok: false }` so the caller can keep the local ranking it already has.
 *
 * The panel only shows "Verified by AI" when this returns ok.
 *
 * A note on trust: `product` is scraped from a live retail page, so its text is
 * attacker-controllable in principle. Nothing that comes back from the model is
 * trusted either — ids are checked against the candidate set we sent,
 * match_type must be one of four literals, confidence is clamped, and the
 * reason is truncated. A hostile page can at worst make the reason lines
 * useless, never make the panel link somewhere we did not choose.
 */

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';

const MATCH_TYPES = ['EXACT_MATCH', 'SAME_MODEL_DIFFERENT_COLOUR', 'CLOSE_ALTERNATIVE', 'NOT_RELEVANT'];

/** Sort order once NOT_RELEVANT has been dropped. */
const TYPE_RANK = {
  EXACT_MATCH: 0,
  SAME_MODEL_DIFFERENT_COLOUR: 1,
  CLOSE_ALTERNATIVE: 2,
};

const PROMPT = `You are helping a shopper decide whether a second-hand listing is a good substitute for the new item they are looking at.

For EVERY listing in CANDIDATE LISTINGS, judge how well it substitutes for PRODUCT.

match_type must be exactly one of:
  EXACT_MATCH                  same garment type and the same colour
  SAME_MODEL_DIFFERENT_COLOUR  same garment type, different colour
  CLOSE_ALTERNATIVE            a reasonable substitute, different garment type or clearly different piece
  NOT_RELEVANT                 a shopper would not consider this a substitute

confidence is 0 to 1.
reason is at most 12 words, written for the shopper, plain and concrete. No marketing language.

Reply with ONLY a JSON array. No prose, no markdown fences. One object per listing:
[{"id":"ls-0001","match_type":"EXACT_MATCH","confidence":0.92,"reason":"Same camel wool coat, barely worn"}]`;

const RESPONSE_SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: {
      id: { type: 'STRING' },
      match_type: { type: 'STRING', enum: MATCH_TYPES },
      confidence: { type: 'NUMBER' },
      reason: { type: 'STRING' },
    },
    required: ['id', 'match_type', 'confidence', 'reason'],
  },
};

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/**
 * Models wrap JSON in fences even when told not to, and sometimes add a
 * sentence before it. Strip the fences, then fall back to the first balanced
 * bracket run in the string.
 */
export function extractJsonArray(text) {
  if (typeof text !== 'string') return null;

  let s = text.trim();

  // ```json ... ```  or  ``` ... ```
  const fenced = s.match(/```(?:json|JSON)?\s*([\s\S]*?)```/);
  if (fenced) s = fenced[1].trim();

  const attempt = (candidate) => {
    try {
      const parsed = JSON.parse(candidate);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };

  const direct = attempt(s);
  if (direct) return direct;

  // Last resort: the first [ ... ] that parses. Scanning backwards from the
  // final ] keeps a trailing "Hope this helps!" from breaking it.
  const open = s.indexOf('[');
  if (open === -1) return null;
  for (let close = s.lastIndexOf(']'); close > open; close = s.lastIndexOf(']', close - 1)) {
    const got = attempt(s.slice(open, close + 1));
    if (got) return got;
  }
  return null;
}

const truncateWords = (s, max) => {
  const words = String(s ?? '').trim().split(/\s+/).filter(Boolean);
  return words.slice(0, max).join(' ');
};

/**
 * Keeps only rows that name a candidate we actually sent, with a match_type we
 * actually defined. Anything else is dropped rather than repaired.
 */
export function sanitise(rows, allowedIds) {
  if (!Array.isArray(rows)) return [];
  const seen = new Set();
  const out = [];

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const id = typeof row.id === 'string' ? row.id.trim() : null;
    if (!id || !allowedIds.has(id) || seen.has(id)) continue;

    const type = String(row.match_type ?? '').trim().toUpperCase();
    if (!MATCH_TYPES.includes(type)) continue;

    const raw = Number(row.confidence);
    const confidence = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0.5;

    seen.add(id);
    out.push({
      id,
      match_type: type,
      confidence,
      reason: truncateWords(row.reason, 12),
    });
  }
  return out;
}

/** Drops NOT_RELEVANT, then sorts by match_type, then confidence. */
export function orderVerdicts(verdicts) {
  return verdicts
    .filter((v) => v.match_type !== 'NOT_RELEVANT')
    .sort((a, b) => {
      const byType = TYPE_RANK[a.match_type] - TYPE_RANK[b.match_type];
      return byType !== 0 ? byType : b.confidence - a.confidence;
    });
}

// ---------------------------------------------------------------------------
// The call
// ---------------------------------------------------------------------------

/** Only the fields the model needs. Keeps the request small and the cost low. */
const slimListing = (hit) => ({
  id: hit.id,
  title: hit.title,
  brand: hit.brand,
  subcategory: hit.subcategory,
  colour: hit.colour,
  material: hit.material,
  condition: hit.condition,
  price_eur: hit.price,
  marketplace: hit.marketplace,
});

const slimProduct = (product) => ({
  name: product.name,
  brand: product.brand,
  category: product.category,
  subcategory: product.subcategory,
  colour: product.colour,
  material: product.material,
  price: product.price,
});

/**
 * Thinking config, which is model-family specific and will 400 if sent to the
 * wrong family OR in the wrong shape.
 *
 * This matters more than it looks. Gemini 3 Flash has thinking ON by default,
 * and maxOutputTokens counts thought tokens against the same budget — so a
 * model that thinks its way through the budget returns finishReason MAX_TOKENS
 * with empty or TRUNCATED output and no error at all. Judging ten short
 * listings needs no reasoning, so thinking is pinned to the floor.
 *
 * The shape below is not a guess. The v1beta discovery document
 * (https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta)
 * says GenerationConfig has NO `thinkingLevel` property — the only thinking
 * field on it is `thinkingConfig`, and ThinkingConfig holds thinkingLevel,
 * thinkingBudget and includeThoughts. thinkingLevel is an ENUM whose valid
 * names are THINKING_LEVEL_UNSPECIFIED / MINIMAL / LOW / MEDIUM / HIGH, and
 * proto3 JSON enum parsing is case-sensitive.
 *
 * This file previously sent `{ thinkingLevel: 'low' }` spread straight into
 * generationConfig, which is wrong twice over: an unknown field at the top
 * level AND a lower-case enum name. Both make the API reject the request with
 * 400 "Invalid JSON payload received. Unknown name ...", which OPTIONAL_FIELD_RE
 * catches and retries — and the retry used to drop the thinking config
 * altogether, handing Gemini 3 its default thinking level against a small
 * budget. That is the chain that turned every product page into
 * "model did not return a JSON array".
 *
 * MINIMAL rather than LOW: the schema describes it as "little to no thinking",
 * and classifying ten one-line listings is not a reasoning task.
 */
function thinkingFor(model) {
  const m = String(model ?? '').toLowerCase();
  // thinkingLevel is "recommended for Gemini 3 or later models. Use with
  // earlier models results in an error" — hence the family split.
  if (/gemini-3/.test(m)) return { thinkingConfig: { thinkingLevel: 'MINIMAL' } };
  if (/gemini-2\.5/.test(m)) return { thinkingConfig: { thinkingBudget: 0 } };
  return {};
}

/**
 * Thought tokens are charged against this too, so it is a THINKING budget as
 * much as an answer budget. Ten verdicts of a dozen words each need well under
 * a thousand tokens; the rest is headroom so that a model which ignores the
 * thinking hint still has room to finish the JSON rather than truncating it
 * mid-object.
 */
const MAX_OUTPUT_TOKENS = 8192;

/**
 * The retry ladder, least to most defensive. Each rung is named so the debug
 * dump says which contract the API actually accepted.
 *
 *   full       response schema + JSON mime type + thinking pinned
 *   no-schema  drop the schema knobs, KEEP thinking pinned
 *   bare       nothing but temperature and the budget
 *
 * 'no-schema' keeping the thinking config is the whole point of the ladder.
 * The old single-step fallback dropped every optional field at once, so a 400
 * about the schema and a 400 about thinking both landed on a request with
 * default thinking and no way to say so.
 */
const RUNGS = ['full', 'no-schema', 'bare'];

function buildConfig(model, rung) {
  const base = { temperature: 0, maxOutputTokens: MAX_OUTPUT_TOKENS };
  if (rung === 'bare') return base;
  if (rung === 'no-schema') return { ...base, ...thinkingFor(model) };
  return {
    ...base,
    responseMimeType: 'application/json',
    responseSchema: RESPONSE_SCHEMA,
    ...thinkingFor(model),
  };
}

/** A 400 naming one of the optional knobs is worth one retry without them. */
const OPTIONAL_FIELD_RE = /responseSchema|response_schema|responseMimeType|response_mime_type|thinkingLevel|thinking_level|thinkingConfig|thinking_config|Unknown name|Invalid JSON payload/i;

/**
 * One HTTP round trip. Captures the complete response verbatim and never
 * throws; the caller decides what to do with a failure.
 */
async function callOnce({ product, listings, apiKey, model, timeoutMs, rung }) {
  const generationConfig = buildConfig(model, rung);
  const endpoint = `${ENDPOINT}/${encodeURIComponent(model)}:generateContent`;

  const body = {
    contents: [
      {
        role: 'user',
        parts: [
          {
            text:
              `${PROMPT}\n\nPRODUCT:\n${JSON.stringify(slimProduct(product))}\n\n` +
              `CANDIDATE LISTINGS:\n${JSON.stringify(listings.map(slimListing))}`,
          },
        ],
      },
    ],
    generationConfig,
  };

  const attempt = {
    rung,
    endpoint,
    method: 'POST',
    // Header NAMES only. x-goog-api-key's value never enters the diagnostics.
    headerNames: ['content-type', 'x-goog-api-key'],
    generationConfig,
    promptBytes: JSON.stringify(body).length,
    // The complete request, verbatim, so a failure can be reproduced with curl
    // rather than guessed at. The key is not in here — it travels in a header.
    requestBody: body,
    promptText: body.contents[0].parts[0].text,
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      // Header, not a query parameter: a key in a URL ends up in logs.
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    // text(), not json(): a non-JSON error body has to survive too, and the
    // raw string is what gets shown in the settings page.
    const rawBody = await res.text();
    let parsedBody = null;
    try {
      parsedBody = JSON.parse(rawBody);
    } catch {
      /* left null on purpose — rawBody still carries everything */
    }

    const candidate = parsedBody?.candidates?.[0];
    Object.assign(attempt, {
      ms: Date.now() - started,
      httpStatus: res.status,
      httpStatusText: res.statusText,
      rawBody,
      parsedBody,
      promptFeedback: parsedBody?.promptFeedback ?? null,
      finishReason: candidate?.finishReason ?? null,
      safetyRatings: candidate?.safetyRatings ?? parsedBody?.promptFeedback?.safetyRatings ?? null,
      usageMetadata: parsedBody?.usageMetadata ?? null,
      modelVersion: parsedBody?.modelVersion ?? null,
      partCount: candidate?.content?.parts?.length ?? 0,
      modelText: candidate?.content?.parts?.map((p) => p?.text ?? '').join('') ?? '',
      ok: res.ok,
    });
  } catch (err) {
    Object.assign(attempt, {
      ms: Date.now() - started,
      httpStatus: null,
      transportError: err?.name === 'AbortError' ? `timed out after ${timeoutMs}ms` : String(err?.message ?? err),
      ok: false,
    });
  } finally {
    clearTimeout(timer);
  }

  return attempt;
}

/**
 * @param {object} args
 * @param {Array}  args.listings  the local ranker's top N. NOT the API's own
 *   "candidates" field — the collision between those two meanings is what made
 *   an empty local result read as a Gemini failure.
 * @returns {Promise<{ok: true, verdicts, model, ms, debug}
 *                 | {ok: false, reason, status?, debug}>}
 *   Never rejects. `debug` is present on every path and is never truncated.
 */
export async function verify({ product, listings, apiKey, model, timeoutMs = 6000 }) {
  const base = {
    model,
    listingCount: listings?.length ?? 0,
    listingIds: (listings ?? []).map((l) => l.id),
    attempts: [],
  };

  if (!apiKey) {
    return { ok: false, reason: 'no API key', debug: { ...base, stoppedBefore: 'request' } };
  }
  if (!listings?.length) {
    return {
      ok: false,
      // Deliberately unambiguous. This is a LOCAL condition and no HTTP request
      // was made: the strict category filter returned nothing to ask about.
      reason:
        'nothing to send — the local ranker returned 0 listings for this product, so no request was made to Gemini',
      debug: { ...base, stoppedBefore: 'request' },
    };
  }

  const started = Date.now();

  // Walk the ladder while the API keeps rejecting an optional knob. Anything
  // that is not a 400 about generationConfig stops it immediately: a 429 or a
  // 404 is not going to be fixed by sending fewer fields.
  let attempt = null;
  for (const rung of RUNGS) {
    attempt = await callOnce({ product, listings, apiKey, model, timeoutMs, rung });
    base.attempts.push(attempt);
    const rejectedAKnob = attempt.httpStatus === 400 && OPTIONAL_FIELD_RE.test(attempt.rawBody ?? '');
    if (!rejectedAKnob) break;
  }
  base.rungUsed = attempt.rung;

  const debug = { ...base, ms: Date.now() - started };

  if (attempt.transportError) {
    return { ok: false, reason: attempt.transportError, debug };
  }

  if (!attempt.ok) {
    const detail = attempt.parsedBody?.error?.message ?? '';
    const status = attempt.httpStatus;
    let reason = `HTTP ${status}${detail ? `: ${detail}` : ''}`;
    if (status === 429) {
      // Worth naming, because the panel can look healthy while this fails: the
      // product path has a per-product cache and a minimum interval between
      // calls, and Test deliberately has neither.
      reason =
        `rate limited${detail ? `: ${detail}` : ''} — every product page you open spends ` +
        `from the same quota, and Test bypasses both the cache and the interval floor`;
    }
    if (status === 404) {
      // Do not suggest the model that just 404'd, and do not send people to
      // gemini-2.5-* by default: it is retired for keys issued recently, and
      // Google's own 404 body names the 3.x line as its replacement.
      const alternative = /gemini-3\.6/.test(String(model ?? '')) ? 'gemini-2.5-flash' : 'gemini-3.6-flash';
      reason = `model "${model}" not found for this key${detail ? `: ${detail}` : ''} — try ${alternative}`;
    }
    if (status === 403) reason = `key rejected for this model${detail ? `: ${detail}` : ''}`;
    return { ok: false, reason, status, debug };
  }

  // 200, but the model may still have produced nothing usable.
  if (attempt.promptFeedback?.blockReason) {
    return {
      ok: false,
      reason: `prompt blocked: ${attempt.promptFeedback.blockReason}`,
      debug,
    };
  }

  if (!attempt.modelText) {
    const thoughts = attempt.usageMetadata?.thoughtsTokenCount;
    const reason =
      attempt.finishReason === 'MAX_TOKENS'
        ? `finishReason MAX_TOKENS with no text — the ${thoughts ?? '?'} thought tokens used the whole ${MAX_OUTPUT_TOKENS}-token budget`
        : `empty response (finishReason ${attempt.finishReason ?? 'unset'}, ${attempt.partCount} parts)`;
    return { ok: false, reason, debug };
  }

  const parsed = extractJsonArray(attempt.modelText);
  debug.parsedArrayLength = parsed?.length ?? null;
  if (!parsed) {
    // The parser is deliberately NOT loosened here. If the model returned text
    // that is not a JSON array, the useful thing is to say why it might have —
    // a MAX_TOKENS finish with thought tokens on the clock means the array was
    // cut off mid-flight, which is a budget problem and not a parsing one.
    const thoughts = attempt.usageMetadata?.thoughtsTokenCount ?? 0;
    const truncated = attempt.finishReason === 'MAX_TOKENS';
    const why = truncated
      ? `response was CUT OFF (finishReason MAX_TOKENS${thoughts ? `, ${thoughts} of the ${MAX_OUTPUT_TOKENS} tokens went on thinking` : ''}) — this is a budget problem, not a parsing one`
      : `finishReason ${attempt.finishReason ?? 'unset'}${thoughts ? `, ${thoughts} thought tokens` : ''}`;
    return {
      ok: false,
      reason: `model did not return a JSON array — ${why}. Text began: ${JSON.stringify(attempt.modelText.slice(0, 120))}`,
      debug,
    };
  }

  const allowed = new Set(listings.map((l) => l.id));
  const verdicts = sanitise(parsed, allowed);
  debug.sanitisedLength = verdicts.length;
  debug.droppedByValidator = parsed.length - verdicts.length;

  if (!verdicts.length) {
    return { ok: false, reason: 'no usable rows in the response', debug };
  }

  return { ok: true, verdicts, model, ms: debug.ms, debug };
}

export { MATCH_TYPES, TYPE_RANK };
