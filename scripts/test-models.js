// node scripts/test-models.js: hermetic. The current models are named once, priced, and given room to think.
const assert = require('assert'); const fs = require('fs'); const path = require('path');
const { OPUS, SONNET, HAIKU, thinks, room } = require('../src/models');
const prices = fs.readFileSync(path.join(__dirname, '..', 'db', 'usage_pricing.sql'), 'utf8');
for (const m of [OPUS, SONNET, HAIKU]) { assert.ok(prices.includes(`('${m}'`), `${m} has no price`); assert.ok(thinks(m), m); }
assert.ok(!thinks('claude-opus-4-8') && !thinks('gemini-2.5-pro') && !thinks(null));
assert.deepStrictEqual([room(SONNET, 1500), room('claude-sonnet-4-6', 1500), room(OPUS, 127000)], [17500, 1500, 128000]);
(function walk(d) { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (f.name !== 'models.js') assert.ok(!/claude-(opus|sonnet|haiku)-\d/.test(fs.readFileSync(p, 'utf8')), `${p} names a model: use models.js`); } })(path.join(__dirname, '..', 'src'));
console.log('models: passed');
