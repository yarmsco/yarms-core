// Proves yarms-core loads and its core paths work. Hermetic: `npm test` never calls a
// model, even with a key in the env (it runs on every push in GitHub Actions, and under
// `doppler run` a key is always there). The live generate() is opt-in:
//   doppler run --project yarms_co_portal --config prd -- npm run test:live
const { logger, llm, registry, signals } = require('..');

(async () => {
  let ok = true;
  const check = (name, cond) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`); ok = ok && cond; };

  check('exports logger/llm/registry/signals', !!(logger && llm && registry && signals));

  // usage across every step, not just the last (web search / tool loops)
  const step = (i, o, cr, cw, cw1h, ws) => ({ providerMetadata: { anthropic: { usage: {
    input_tokens: i, output_tokens: o, cache_read_input_tokens: cr, cache_creation_input_tokens: cw,
    cache_creation: { ephemeral_1h_input_tokens: cw1h }, server_tool_use: { web_search_requests: ws } } } } });
  const u = llm.usageOf({ steps: [step(100, 10, 5, 7, 2, 1), step(200, 20, 0, 0, 0, 2)] });
  check('usageOf sums all steps', u.input_tokens === 300 && u.output_tokens === 30 && u.cache_read_input_tokens === 5
    && u.cache_creation_input_tokens === 7 && u.cache_creation.ephemeral_1h_input_tokens === 2 && u.server_tool_use.web_search_requests === 3);
  const g = llm.usageOf({ totalUsage: { inputTokens: 50, outputTokens: 5, inputTokenDetails: { noCacheTokens: 40, cacheReadTokens: 10 } } });
  check('usageOf falls back to totalUsage (non-Anthropic)', g.input_tokens === 40 && g.cache_read_input_tokens === 10);

  // overlapping runs never see each other's calls
  const rows = [];
  const writeRows = async (r) => { rows.push(...r); };
  const a = logger.startRun({ client: 'A', agent: 'x', label: 'a' }, { writeRows });
  const b = logger.startRun({ client: 'B', agent: 'y', label: 'b' }, { writeRows });
  const usage = { input_tokens: 10, output_tokens: 1 };
  await Promise.all([
    a.scope(async () => { await new Promise((r) => setTimeout(r, 20)); await logger.record({ model: 'm', usage, callType: 'a1' }); }),
    b.scope(async () => { await logger.record({ model: 'm', usage, callType: 'b1' }); await b.finish();
                          await logger.record({ model: 'm', usage, callType: 'b-late' }); }),
  ]);
  await a.finish();
  const calls = (c) => rows.filter((r) => r.level === 'call' && r.client === c).map((r) => r.callType);
  check('run A keeps its call while B overlaps', JSON.stringify(calls('A')) === '["a1"]');
  check('a call after finish() is still written', calls('B').includes('b-late'));
  check('run rows carry their own call count', rows.find((r) => r.level === 'run' && r.client === 'A').claudeCalls === 1);

  // facts, not prices: no cost is written by the logger
  const row = logger._toRow({ level: 'call', client: 'A', agent: 'x', model: 'm', ...logger.factsFromUsage({
    input_tokens: 1, cache_creation_input_tokens: 4, cache_creation: { ephemeral_1h_input_tokens: 3 }, server_tool_use: { web_search_requests: 2 } }) });
  check('row records 1h cache writes + web searches, no cost', row.cache_write_tokens === 4 && row.cache_write_1h_tokens === 3
    && row.web_search_requests === 2 && !('cost_usd' in row));

  let threw = false; try { logger.setRunContext({}); } catch (_) { threw = true; }
  check('removed global API fails loudly', threw);

  check('providerOf(gemini-*) = google', llm.providerOf('gemini-2.5-flash') === 'google');
  check('providerOf(claude-*) = anthropic', llm.providerOf('claude-haiku-4-5') === 'anthropic');
  const m = await registry.resolveModel('yarms_core.selftest', 'claude-haiku-4-5');
  check('resolveModel falls back to caller model', m === 'claude-haiku-4-5');

  // agent(): a tool call, its result fed back, then an answer; and a caller's stop().
  {
    const { MockLanguageModelV4 } = await import('ai/test');
    const usage = (i, o) => ({ inputTokens: { total: i, noCache: i, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: o, text: o, reasoning: 0 } });
    const script = (turns) => { let n = 0; return new MockLanguageModelV4({ doGenerate: async () => turns[Math.min(n++, turns.length - 1)] }); };
    const callTurn = (id, input) => ({ content: [{ type: 'tool-call', toolCallId: id, toolName: 'lookup', input: JSON.stringify(input) }], finishReason: { unified: 'tool-calls', raw: 'tool_use' }, usage: usage(100, 10), warnings: [] });
    const textTurn = { content: [{ type: 'text', text: 'Found it: 42.' }], finishReason: { unified: 'stop', raw: 'end_turn' }, usage: usage(150, 8), warnings: [] };
    const seen = [];
    const tools = { lookup: { description: 'Look a key up', input: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] }, run: async ({ key }) => { seen.push(key); if (key === 'bad') throw new Error('no such key'); return { value: 42 }; } } };
    const out = await llm.agent({ taskKey: 'yarms_core.selftest', model: 'claude-haiku-4-5', system: 's', messages: [{ role: 'user', content: 'go' }], tools, languageModel: script([callTurn('c1', { key: 'answer' }), textTurn]) });
    check('agent(): runs the tool and answers', out.text === 'Found it: 42.' && seen[0] === 'answer' && out.stopped === 'answer');
    check('agent(): reports each call with its output', out.steps[0].calls[0].name === 'lookup' && /42/.test(out.steps[0].calls[0].output));
    check('agent(): usage sums every step', out.usage.input_tokens === 250 && out.usage.output_tokens === 18);
    const bad = await llm.agent({ taskKey: 'yarms_core.selftest', model: 'claude-haiku-4-5', system: 's', messages: [{ role: 'user', content: 'go' }], tools, languageModel: script([callTurn('c2', { key: 'bad' }), textTurn]) });
    check('agent(): a tool that throws hands the model the error', /Error: no such key/.test(bad.steps[0].calls[0].output) && bad.text === 'Found it: 42.');
    const capped = await llm.agent({ taskKey: 'yarms_core.selftest', model: 'claude-haiku-4-5', system: 's', messages: [{ role: 'user', content: 'go' }], tools, stop: (u) => u.input_tokens >= 100, languageModel: script([callTurn('c3', { key: 'a' }), callTurn('c4', { key: 'b' }), textTurn]) });
    check('agent(): stop() ends the run (a spend cap)', capped.stopped === 'stop' && capped.steps.length === 1);
    const looped = await llm.agent({ taskKey: 'yarms_core.selftest', model: 'claude-haiku-4-5', system: 's', messages: [{ role: 'user', content: 'go' }], tools, maxSteps: 3, languageModel: script([callTurn('c5', { key: 'a' })]) });
    check('agent(): maxSteps ends a run that never answers', looped.stopped === 'steps' && looped.steps.length === 3);
    // lastWord: only the last step allowed is told to answer.
    const lastMock = script([callTurn('c9', { key: 'a' }), callTurn('c10', { key: 'b' }), textTurn]);
    const ended = await llm.agent({ taskKey: 'yarms_core.selftest', model: 'claude-haiku-4-5', system: 's', messages: [{ role: 'user', content: 'go' }], tools, maxSteps: 3, lastWord: 'Answer now.', languageModel: lastMock });
    check('agent(): lastWord reaches the last step only, and it answers', ended.stopped === 'answer' && JSON.stringify(lastMock.doGenerateCalls.map((c) => JSON.stringify(c.prompt).includes('Answer now.'))) === '[false,false,true]');
    // The growing conversation is cached: each later step marks only its last message.
    const mock = script([callTurn('c6', { key: 'a' }), callTurn('c7', { key: 'b' }), textTurn]);
    await llm.agent({ taskKey: 'yarms_core.selftest', model: 'claude-haiku-4-5', system: 's', messages: [{ role: 'user', content: 'go' }], tools, languageModel: mock });
    const marks = mock.doGenerateCalls.map((c) => c.prompt.filter((m) => m.role !== 'system').map((m) => Boolean(m.providerOptions?.anthropic?.cacheControl)));
    check('agent(): the last message carries the cache marker, moving as it grows', JSON.stringify(marks) === JSON.stringify([[false], [false, false, true], [false, false, false, false, true]]));
    const plainMock = script([callTurn('c8', { key: 'a' }), textTurn]);
    await llm.agent({ taskKey: 'yarms_core.selftest', model: 'gemini-2.5-flash', system: 's', messages: [{ role: 'user', content: 'go' }], tools, languageModel: plainMock });
    check('agent(): no Anthropic marker for another provider', !JSON.stringify(plainMock.doGenerateCalls.map((c) => c.prompt)).includes('cacheControl'));
  }

  // generate({ schema }): what is sent, checked on the request itself (no network: fetch is replaced).
  {
    const schema = { type: 'object', properties: { word: { type: 'string' } }, required: ['word'] };
    const { createAnthropic } = await import('@ai-sdk/anthropic');
    const { SONNET } = require('../src/models');
    const ask = async (text, stop_reason, extra = {}) => {
      let body = null;
      const fetch = async (_url, req) => { body = JSON.parse(req.body); return new Response(JSON.stringify({ type: 'message', id: 'm', model: SONNET, role: 'assistant', content: [{ type: 'text', text }], stop_reason, stop_sequence: null, usage: { input_tokens: 11, output_tokens: 7 } }), { headers: { 'content-type': 'application/json' } }); };
      const out = await llm.generate({ taskKey: 'yarms_core.selftest', model: SONNET, system: 's', prompt: 'go', webSearch: false, languageModel: createAnthropic({ apiKey: 'x', fetch })(SONNET), ...extra });
      return { body, out };
    };
    const good = await ask('{"word":"ok"}', 'end_turn', { schema });
    check('generate({ schema }): the current model is held to it by the provider, not by a tool', good.body.output_config?.format?.type === 'json_schema' && !good.body.tools && good.out.text === '{"word":"ok"}');
    const cut = await ask('{"word":"o', 'max_tokens', { schema });
    check('generate({ schema }): a cut-off reply comes back with its text, usage and reason', cut.out.text === '{"word":"o' && cut.out.outputTokens === 7 && cut.out.finishReason === 'length');
    const plain = await ask('hello', 'end_turn');
    check('generate(): no schema, nothing added', !plain.body.output_config && plain.out.text === 'hello');
  }

  const live = process.argv.includes('--live');
  if (live && process.env.ANTHROPIC_API_KEY) {
    const out = await logger.withRun({ client: 'yarms_core', agent: 'selftest', label: 'selftest' }, () => llm.generate({
      taskKey: 'yarms_core.selftest', model: 'claude-haiku-4-5',
      system: 'Reply with exactly one word.', prompt: 'Say "ok".', webSearch: false, maxOutputTokens: 20,
    }));
    check('generate() returned text + served model', !!out.text && /^claude-haiku-4-5/.test(out.model));
    console.log('   →', JSON.stringify(out.text), '| tokens', out.inputTokens, '/', out.outputTokens);
  } else {
    if (live) check('live generate() needs ANTHROPIC_API_KEY in the env', false);
    else console.log('SKIP  live generate() — opt-in: npm run test:live');
  }

  console.log(ok ? '\nRESULT: PASS ✅' : '\nRESULT: FAIL ❌');
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error('FAIL', e.stack); process.exit(1); });
