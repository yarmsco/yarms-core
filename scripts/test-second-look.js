// secondLook: hermetic. node scripts/test-second-look.js
const assert = require('assert');
const { secondLook, hasFigures, parse } = require('../src/secondLook');
const J = (o) => JSON.stringify(o);
const wrong = J({ verdict: 'wrong', problems: [{ claim: '$407.95 is owed', found: '$407.95 is New Jersey tax', evidence: 'Invoice 6852' }] });
(async () => {
  assert.deepStrictEqual(['$5', 'it is 52,230.09', 'pay 407.95', 'JE 1450, 12/25/2026', 'done in 2 days', ''].map(hasFigures), [true, true, true, false, false, false]);
  assert.strictEqual(parse('no json'), null);
  assert.strictEqual(parse(J({ verdict: 'wrong', problems: [] })).verdict, 'unproven', 'wrong needs something shown');
  assert.strictEqual(parse(J({ verdict: 'holds', problems: [{ found: 'x' }] })).verdict, 'wrong');
  const never = async () => { throw new Error('called'); };
  assert.strictEqual((await secondLook({ brief: 'b', answer: 'Done, no figures.', check: never, redo: never })).verdict, 'none');
  const ok = await secondLook({ brief: 'b', answer: 'It is $5', check: async (m) => { assert.ok(m.includes('It is $5') && m.includes('b')); return J({ verdict: 'holds' }); }, redo: never });
  assert.deepStrictEqual([ok.verdict, ok.answer, ok.note], ['holds', 'It is $5', '']);
  let n = 0;
  const fixed = await secondLook({ brief: 'b', answer: '$407.95 is owed', check: async () => (n++ ? J({ verdict: 'holds' }) : wrong), redo: async (p) => { assert.ok(/New Jersey tax/.test(p) && /They can be wrong too/.test(p)); return 'Nothing is owed: the $407.95 is New Jersey tax'; } });
  assert.deepStrictEqual([fixed.verdict, fixed.rounds, fixed.note], ['holds', 2, '']); assert.ok(fixed.answer.startsWith('Nothing'));
  const stuck = await secondLook({ brief: 'b', answer: '$407.95 is owed', check: async () => wrong, redo: async () => '$407.95 is owed' });
  assert.strictEqual(stuck.verdict, 'wrong'); assert.ok(/still not settled: \$407\.95 is New Jersey tax/.test(stuck.note), 'a disagreement is said, never hidden');
  const down = await secondLook({ brief: 'b', answer: '$1', check: never, redo: never });
  assert.strictEqual(down.verdict, 'failed'); assert.ok(/could not double-check/.test(down.note)); assert.strictEqual(down.answer, '$1');
  console.log('secondLook: passed');
})().catch((e) => { console.error(e); process.exit(1); });
