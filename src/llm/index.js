// Model-agnostic LLM layer (Vercel AI SDK). Consolidates yarms_agents'
// battle-tested modelClient (retry budget, cache-token accounting, Anthropic-shaped
// drop-in, document extraction) with registry-driven routing.
//
// The model for a call is resolved from the Registry by `taskKey` (falling back to
// the caller's `model` / *_MODEL env), so a task's model can be changed centrally
// with one Registry row. Two surfaces:
//   generate({ taskKey, model, system, prompt, webSearch, schema })  → { text, model, tokens, finishReason }
//   create({ taskKey, model, max_tokens, system, messages }) → Anthropic-shaped drop-in
//   agent({ taskKey, model, system, messages, tools, maxSteps, stop }) → a tool-using run
//     think: 'low' … 'max' lets the model reason before each step. Opus 4.8 does not unless asked, so a run that has to
//     judge evidence passes it. maxOutputTokens is the answer's; room for the thinking is added (../models.js).
// The AI SDK is ESM, loaded via a cached dynamic import().

const { resolveModel } = require('../registry');
const logger = require('../usage/logger');
const { SONNET, room } = require('../models');

// Retry budget for transient provider errors (429 / 500 / 529 Overloaded). ~5
// spans ~60s of exponential backoff — enough to ride out a multi-batch
// "Overloaded" window (the kind that wiped a period's commentary on 2026-06-05).
const MAX_RETRIES = Number(process.env.MODEL_MAX_RETRIES) || 5;

function providerOf(model) {
  return /^gemini/i.test(model) ? 'google' : 'anthropic';
}

let _sdk = null;
async function _loadSdk() {
  if (!_sdk) {
    const ai = await import('ai');
    _sdk = { generateText: ai.generateText, stepCountIs: ai.stepCountIs, Output: ai.Output, jsonSchema: ai.jsonSchema };
  }
  return _sdk;
}
async function _model(effModel) {
  if (providerOf(effModel) === 'google') {
    const { createGoogleGenerativeAI } = await import('@ai-sdk/google');
    const provider = createGoogleGenerativeAI({ apiKey: process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY });
    return provider(effModel);
  }
  const { anthropic } = await import('@ai-sdk/anthropic');
  return anthropic(effModel);
}
// Prompt caching. An Anthropic call's system prompt is marked cacheable, so a run
// that sends the same instructions more than once (commentary batches, a fix pass,
// a statement read per account) pays ~10% of the input price for them after the
// first call. A prefix below the model's minimum (1024 tokens on Opus 4.8 / Sonnet
// 4.6, 512 on the 5.x models) is silently not cached — no error, no extra cost.
// A one-off call pays 1.25x on its system prompt, a rounding error next to the
// reads. The cache marker covers tools + system, so both must stay byte-identical
// across calls: put anything that changes per call (dates, ids, data) in the
// messages, never in `system`. `cache: false` sends the system prompt unmarked.
function systemFor(effModel, system, cache = true) {
  if (!system) return undefined;
  if (!cache || providerOf(effModel) !== 'anthropic' || typeof system !== 'string') return system;
  return { role: 'system', content: system, providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } } };
}

// Usage across EVERY step of a generateText result, in Anthropic field names.
// result.usage / result.providerMetadata describe the LAST step only; a call that
// ran tools (web search, stopWhen) bills every step, so each step's raw Anthropic
// usage is summed. Non-Anthropic providers fall back to the SDK's totalUsage.
function usageOf(result) {
  const steps = result.steps?.length ? result.steps : [result];
  const raws = steps.map((s) => s.providerMetadata?.anthropic?.usage).filter(Boolean);
  if (raws.length === steps.length) {
    const n = (f) => raws.reduce((t, u) => t + (f(u) || 0), 0);
    return {
      input_tokens: n((u) => u.input_tokens),
      output_tokens: n((u) => u.output_tokens),
      cache_read_input_tokens: n((u) => u.cache_read_input_tokens),
      cache_creation_input_tokens: n((u) => u.cache_creation_input_tokens),
      cache_creation: { ephemeral_1h_input_tokens: n((u) => u.cache_creation?.ephemeral_1h_input_tokens) },
      server_tool_use: { web_search_requests: n((u) => u.server_tool_use?.web_search_requests) },
    };
  }
  const t = result.totalUsage || result.usage || {};
  const d = t.inputTokenDetails || {};
  const searches = steps.reduce((c, s) => c + (s.toolCalls || []).filter((tc) => /search/i.test(tc.toolName || '')).length, 0);
  return {
    input_tokens: d.noCacheTokens ?? Math.max(0, (t.inputTokens || 0) - (d.cacheReadTokens || 0) - (d.cacheWriteTokens || 0)),
    output_tokens: t.outputTokens || 0,
    cache_read_input_tokens: d.cacheReadTokens || 0,
    cache_creation_input_tokens: d.cacheWriteTokens || 0,
    server_tool_use: { web_search_requests: searches },
  };
}

// The model that served the call: the response's id, not the one asked for.
function servedModel(result, effModel) {
  const steps = result.steps || [];
  return steps[steps.length - 1]?.response?.modelId || result.response?.modelId || effModel;
}

// A reply held to a JSON Schema by the provider, not by asking for "JSON only" (2026-12-28: a misplaced
// bracket in one reply stopped the Month Close Review). The mode is named because the SDK's default, 'auto',
// uses the provider's own enforcement only for model ids it knows, and silently falls back to a tool call for
// a newer one. The SDK's own parse is skipped: it throws, which would lose the call's usage and its text. The
// caller parses `text` and checks finishReason ('length' = cut off, which no schema prevents).
function schemaArgs(sdk, effModel, schema) {
  if (!schema) return {};
  return {
    output: { ...sdk.Output.object({ schema: sdk.jsonSchema(schema) }), parseCompleteOutput: async ({ text }) => text },
    ...(providerOf(effModel) === 'anthropic' ? { providerOptions: { anthropic: { structuredOutputMode: 'outputFormat' } } } : {}),
  };
}

// Research/one-shot call with optional web search + registry routing.
// Every call below is logged into the current run (logger.startRun().scope()),
// or as unattributed if there is none — callers never log model calls themselves.
// `schema` (a JSON Schema object): the reply is constrained to it (schemaArgs above).
async function generate({ taskKey, model, system, prompt, webSearch = true, maxOutputTokens = 2000, maxRetries = MAX_RETRIES, callType, cache, schema = null, languageModel = null }) {
  const effModel = await resolveModel(taskKey, model || SONNET);
  const sdk = await _loadSdk();
  const { generateText, stepCountIs } = sdk;

  let tools;
  if (providerOf(effModel) === 'google') {
    const { google } = await import('@ai-sdk/google');
    tools = webSearch ? { google_search: google.tools.googleSearch({}) } : undefined;
  } else {
    const { anthropic } = await import('@ai-sdk/anthropic');
    tools = webSearch ? { web_search: anthropic.tools.webSearch_20250305({ maxUses: 5 }) } : undefined;
  }

  const res = await generateText({
    model: languageModel || await _model(effModel), system: systemFor(effModel, system, cache), prompt, tools,
    stopWhen: stepCountIs(5), maxOutputTokens: room(effModel, maxOutputTokens), maxRetries,
    ...schemaArgs(sdk, effModel, schema),
  });

  const usage = usageOf(res);
  const served = servedModel(res, effModel);
  await logger.record({ model: served, usage, callType, taskKey });
  return {
    text: (res.text || '').trim(), model: served, usage, finishReason: res.finishReason || null,
    inputTokens: usage.input_tokens, outputTokens: usage.output_tokens,
    cacheReadTokens: usage.cache_read_input_tokens, cacheWriteTokens: usage.cache_creation_input_tokens,
    webSearchRequests: usage.server_tool_use.web_search_requests,
  };
}

// Anthropic-shaped drop-in for message-style calls (retries + cache tokens).
// Returns { model, content:[{type:'text',text}], usage:{ input_tokens, ... } } so
// existing call sites + logger.logClaudeCall() need no changes.
async function create({ taskKey, model, max_tokens = 4096, system, messages, maxRetries = MAX_RETRIES, callType, cache }) {
  const effModel = await resolveModel(taskKey, model || SONNET);
  const { generateText } = await _loadSdk();
  const result = await generateText({ model: await _model(effModel), system: systemFor(effModel, system, cache), messages, maxOutputTokens: room(effModel, max_tokens), maxRetries });
  const usage = usageOf(result);
  const served = servedModel(result, effModel);
  await logger.record({ model: served, usage, callType, taskKey });
  return {
    model: served,
    content: [{ type: 'text', text: result.text || '' }],
    usage,
  };
}

// Document/vision extraction (e.g. a PDF) via the AI SDK's unified file part.
async function extractFromDocument({ taskKey, model, max_tokens = 2048, system, fileBuffer, mediaType = 'application/pdf', userText, maxRetries = MAX_RETRIES, callType, cache }) {
  const effModel = await resolveModel(taskKey, model || SONNET);
  const { generateText } = await _loadSdk();
  const result = await generateText({
    model: await _model(effModel), system: systemFor(effModel, system, cache),
    messages: [{ role: 'user', content: [{ type: 'file', data: fileBuffer, mediaType }, { type: 'text', text: userText }] }],
    maxOutputTokens: room(effModel, max_tokens), maxRetries,
  });
  const usage = usageOf(result);
  const served = servedModel(result, effModel);
  await logger.record({ model: served, usage, callType, taskKey });
  return { text: result.text || '', model: served, usage, finishReason: result.finishReason || null };
}

// Tool-using agent run (2026-12-19, the portal's email worker). The model calls the
// caller's tools until it answers without one, reaches maxSteps, or the caller's
// stop(usage, steps) returns true: that is how a spend cap is kept, priced by the
// caller from the database's model_prices, never here. Tools are plain objects:
//   { description, input: <JSON Schema>, run: async (input) => string | object }
// A tool that throws hands the model "Error: <message>" so it can recover. Usage of
// every step is logged into the current run as one call, like the others.
// The conversation so far is cached too (2026-12-21): every step re-sends all of it, so on
// Anthropic the last message carries a moving cache marker and the next step reads what came
// before at ~10% of the input price. `cache: false` turns both off.
// `lastWord` (2026-12-22): on the last step maxSteps allows, this text is added as a user
// message, so a run out of steps answers with what it found instead of ending mid-lookup
// with nothing. The tools stay as they were, which keeps the cached prefix.
// Returns { text, steps: [{ text, calls: [{ name, input, output }] }], usage, model,
// finishReason, stopped: 'answer' | 'steps' | 'stop' }.
const EPHEMERAL = { type: 'ephemeral' };
/** Messages with the cache marker on the last one only, beside the caller's own on user messages (Anthropic takes four). Pure. */
function rollCache(messages) {
  return messages.map((m, i) => {
    const { cacheControl, ...rest } = (m.providerOptions && m.providerOptions.anthropic) || {};
    if (i === messages.length - 1) return m.role === 'user' ? m : { ...m, providerOptions: { ...m.providerOptions, anthropic: { ...rest, cacheControl: EPHEMERAL } } };
    return cacheControl && m.role !== 'user' ? { ...m, providerOptions: { ...m.providerOptions, anthropic: rest } } : m;
  });
}

async function agent({ taskKey, model, system, messages, tools = {}, maxSteps = 12, maxOutputTokens = 4000, stop = null, maxRetries = MAX_RETRIES, callType, cache, languageModel = null, lastWord = null, think = null }) {
  const effModel = await resolveModel(taskKey, model);
  const ai = await import('ai');
  const sdkTools = {};
  for (const [name, t] of Object.entries(tools)) {
    sdkTools[name] = ai.tool({
      description: t.description,
      inputSchema: ai.jsonSchema(t.input || { type: 'object', properties: {} }),
      execute: async (input) => {
        try {
          const out = await t.run(input || {});
          return typeof out === 'string' ? out : JSON.stringify(out);
        } catch (e) {
          return `Error: ${e.message}`;
        }
      },
    });
  }
  let stoppedByCaller = false;
  const stopWhen = [ai.stepCountIs(maxSteps)];
  // Each step's own usage, summed (a step carries its usage, not the run's total).
  const soFar = (steps) => steps.map((st) => usageOf({ steps: [st], usage: st.usage })).reduce((t, u) => ({
    input_tokens: t.input_tokens + u.input_tokens, output_tokens: t.output_tokens + u.output_tokens,
    cache_read_input_tokens: t.cache_read_input_tokens + u.cache_read_input_tokens,
    cache_creation_input_tokens: t.cache_creation_input_tokens + u.cache_creation_input_tokens,
  }), { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
  if (stop) stopWhen.push(({ steps }) => { const hit = Boolean(stop(soFar(steps), steps.length)); if (hit) stoppedByCaller = true; return hit; });
  const rolls = cache !== false && providerOf(effModel) === 'anthropic';
  const prepareStep = ({ messages: sofar, stepNumber }) => {
    const last = lastWord && maxSteps > 1 && stepNumber === maxSteps - 1;
    const next = last ? [...sofar, { role: 'user', content: [{ type: 'text', text: lastWord }] }] : sofar;
    if (!rolls) return { messages: next };
    // The marker stays on the last tool answer: that prefix is the one worth keeping.
    return { messages: last ? [...rollCache(sofar), next[next.length - 1]] : rollCache(next) };
  };
  const result = await ai.generateText({
    model: languageModel || await _model(effModel), system: systemFor(effModel, system, cache),
    messages, tools: sdkTools, stopWhen, maxOutputTokens: room(effModel, maxOutputTokens), maxRetries,
    ...(think && providerOf(effModel) === 'anthropic' ? { providerOptions: { anthropic: { thinking: { type: 'adaptive' }, effort: think } } } : {}),
    ...(rolls || lastWord ? { prepareStep } : {}),
  });
  const usage = usageOf(result);
  const served = languageModel ? effModel : servedModel(result, effModel);
  await logger.record({ model: served, usage, callType, taskKey });
  const steps = (result.steps || []).map((st) => ({
    text: st.text || '',
    calls: (st.toolCalls || []).map((c) => {
      const r = (st.toolResults || []).find((x) => x.toolCallId === c.toolCallId);
      return { name: c.toolName, input: c.input, output: r ? r.output : null };
    }),
  }));
  const last = steps[steps.length - 1];
  const stopped = last && last.calls.length ? (stoppedByCaller ? 'stop' : 'steps') : 'answer';
  return { text: (result.text || '').trim(), steps, usage, model: served, finishReason: result.finishReason || null, stopped };
}

module.exports = { generate, create, messages: { create }, extractFromDocument, agent, providerOf, usageOf, systemFor, rollCache };
