// models — the current model of each tier, named once (JY, 2026-12-25: "everything should default to the most
// current model usage unless otherwise instructed across all of our work").
//
//   const { OPUS, SONNET, HAIKU } = require('yarms-core').models;
//   const MODEL = () => process.env.X_MODEL || OPUS;
//
// A new release: change it here, add its row to model_prices (db/usage_pricing.sql), run each repo's live checks,
// then move the repos' pin. OPUS where judgment carries the output, SONNET for brief and routine work, HAIKU for
// bulk sorting. No other file names a model.
const OPUS = 'claude-opus-5-6';
const SONNET = 'claude-sonnet-5-6';
const HAIKU = 'claude-haiku-5-5';

/** Does this model reason before it answers without being asked? Claude 5 does. PURE. */
const thinks = (model) => /^claude-(opus|sonnet|haiku|fable)-([5-9]|\d{2,})(-|$)/.test(String(model || ''));

// Reasoning counts toward the output limit, so a limit set for the answer alone would cut the answer off.
const THINKING_ROOM = 16000;
const room = (model, max) => (thinks(model) ? Math.min(128000, max + THINKING_ROOM) : max);

module.exports = { OPUS, SONNET, HAIKU, thinks, room };
