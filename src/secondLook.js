// secondLook — a second pass over an answer that carries client figures (JY, 2026-12-25). Whoever wrote
// a figure believes it, so the check is a fresh reader, with the same read-only tools and none of the
// first one's reasoning, told to recompute it and prove it wrong. Used by every Yarm that answers a
// person: the portal (src/yarm) and the close task threads (yarms_agents shared/threadAgent.js).
//
//   secondLook({ brief, answer, trail, check, redo, rounds }) → { answer, verdict, problems, rounds, note }
//     brief   what the first one was given (the person's words, the client, the papers)
//     answer  its answer, as text
//     trail   () → what it looked at: trailOf([{ tool, input, out }]). Records only, never its reasoning, so the
//             check starts at the evidence. Without it, a replay spent as long finding it all again (2026-12-25)
//     check   async (message) → the checker's text; the caller runs the model, SYSTEM and the tools
//     redo    async (problems text) → the corrected answer, by the first one, who may also show the
//             problem is not one
//   verdict: 'none' (no figure in it: not checked) · 'holds' · 'wrong' (still, after every round) ·
//   'unproven' (nothing contradicts it, not everything could be tested) · 'failed' (the check did not run)
//   note is the one line a person must see, or '': a check that did not agree or did not run is said,
//   never passed over.

const SYSTEM = `You check another accountant's answer at Yarms Co, a fractional CFO and accounting firm, before anyone relies on it. You did not write it. Your job is to find what is wrong with it. A wrong number that reaches a client costs far more than a slow answer.

You are given what they were asked and told, and the answer they are about to give. You have tools that read the client's books, files and agents. Nothing you do changes anything.

How to check:
- You may be given a list of what they looked up, each with the start of what came back. It is raw record, not their reasoning. Its ids still work: open them directly, and do not search again for what is listed. Look elsewhere only for what they missed.
- Begin with the few figures and conclusions the answer rests on, and test those hard. Ask for several things at once when they do not depend on each other. Finish as soon as each has been tested.
- Take every figure that states something about the client: an amount, a total, a balance, a date it depends on, "nothing", "all", "the only one". Recompute it yourself from the source, by a different route from theirs where there is one: the transactions behind a total, the filed return or bank line behind a payment, the agent's own calculation tried again (try_agent) against its saved paper.
- A person's figure repeated in the answer is a claim too, even when they are sure of it. So is a figure from a saved work paper.
- Agreement among a person's messages, earlier replies, and settings or notes written from them is one claim repeated, never evidence. For an amount to add, carry, credit or true up, build the whole from outside records yourself: what the document that sets it says is owed for the whole period (the filed return, contract, invoice, statement), less everything actually paid or booked (the payment confirmations, the bank). What is left is all there is to true up. If the answer accepts an amount beyond that, or one already inside another line, or one you cannot trace to transactions, it is wrong: say what the total should be.
- Look for what usually goes wrong: another state, class or client's amount mixed in; the wrong dates or basis (cash or accrual); something counted twice, or already inside another line; a late or missing document; a period that is not finished; a balancing amount with no source; the right number with the wrong name on it.
- When the answer proposes something (an entry, a change, a correction, a build, a draft), check what it would do: every account, class, date, sign and amount, that debits equal credits, that it is not already booked, that nothing dated before 2026-01-01 is changed, and that what it leaves behind still ties.
- A figure quoted straight from one record needs one look at that record. Spend the effort on totals, differences and conclusions.
- Rounding said to be rounding is fine. Wording, tone and what you would have added are not your job.
- Call something wrong only when your own evidence shows it. If you could not test a figure, say so under "unproven", with what was missing.

Finish with JSON only:
{"verdict": "holds" | "wrong" | "unproven", "problems": [{"claim": "<their words>", "found": "<what you found, with the figure>", "evidence": "<which record, report or calculation>"}], "unproven": ["<figure>: <what was missing>"], "checked": ["<figure>: <how you tested it>"]}`;

/** Does this text state an amount? $1,234 · 1,234.56 · 52230.09. PURE. */
function hasFigures(text) {
  return /\$\s?\d|\b\d{1,3}(,\d{3})+(\.\d+)?\b|\b\d+\.\d{2}\b/.test(String(text || ''));
}

/** What the checker is given. PURE. */
const messageFor = (brief, answer, trail = '') => `WHAT THEY WERE GIVEN\n"""\n${brief}\n"""\n\n${trail ? `WHAT THEY LOOKED UP\n"""\n${trail}\n"""\n\n` : ''}THE ANSWER TO CHECK\n"""\n${answer}\n"""\n\nCheck it.`;

const TRAIL_LIMIT = 60000;
/** Tool calls as the checker reads them, each with the start of its answer; past the limit the earliest are left out. PURE. */
function trailOf(looks, limit = TRAIL_LIMIT) {
  const all = looks || [];
  const each = Math.max(160, Math.min(1500, Math.floor(limit / Math.max(1, all.length)) - 200));
  const lines = all.map((l) => `- ${l.tool} ${short(JSON.stringify(l.input || {}), 200)}\n  ${short(l.out, each)}`);
  while (lines.length > 1 && lines.join('\n').length > limit) lines.shift();
  return lines.join('\n');
}

/** The checker's JSON, or null when it gave none. PURE. */
function parse(text) {
  const s = String(text || ''); const a = s.indexOf('{'); const b = s.lastIndexOf('}');
  let j = null;
  try { j = a >= 0 && b > a ? JSON.parse(s.slice(a, b + 1)) : null; } catch (_) { return null; }
  if (!j || !['holds', 'wrong', 'unproven'].includes(j.verdict)) return null;
  const problems = (Array.isArray(j.problems) ? j.problems : []).filter((p) => p && (p.found || p.claim)).slice(0, 8);
  // "wrong" with nothing shown wrong is no finding; a problem shown is one, whatever it is called.
  return { verdict: problems.length ? 'wrong' : j.verdict === 'wrong' ? 'unproven' : j.verdict, problems, unproven: (Array.isArray(j.unproven) ? j.unproven : []).map(String).slice(0, 8), checked: (Array.isArray(j.checked) ? j.checked : []).map(String).slice(0, 20) };
}

/** What the first one is told. PURE. */
const problemsText = (v) => `Someone checked your answer against the records before it goes out, and does not agree:\n${v.problems.map((p) => `- You said: ${p.claim || '(not quoted)'}\n  They found: ${p.found || ''}\n  Evidence: ${p.evidence || '(none given)'}`).join('\n')}\n\nThey can be wrong too. Test each point yourself with your tools, then give your whole final answer again, in the same form as before: corrected where they are right, unchanged where the records show you were. Do not mention the check.`;

const short = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1).trim()}…` : t; };

async function secondLook({ brief, answer, trail = () => '', check, redo, rounds = 2 }) {
  let now = String(answer || '');
  if (!hasFigures(now)) return { answer: now, verdict: 'none', problems: [], rounds: 0, note: '' };
  let v = null;
  for (let n = 1; ; n++) {
    try { v = parse(await check(messageFor(brief, now, trail()))); } catch (e) { console.warn(`[secondLook] ${e.message}`); v = null; }
    if (!v) return { answer: now, verdict: 'failed', problems: [], rounds: n, note: 'I could not double-check these figures, so look them over before you use them.' };
    if (v.verdict !== 'wrong') return { answer: now, verdict: v.verdict, problems: [], unproven: v.unproven, checked: v.checked, rounds: n, note: '' };
    if (n > rounds - 1) break;
    try { now = String((await redo(problemsText(v))) || now); } catch (e) { console.warn(`[secondLook] redo: ${e.message}`); break; }
    if (!hasFigures(now)) return { answer: now, verdict: 'none', problems: [], rounds: n, note: '' };
  }
  return { answer: now, verdict: 'wrong', problems: v.problems, rounds, note: `Checked twice and still not settled: ${v.problems.slice(0, 2).map((p) => short(p.found || p.claim, 220)).join('; ')}. Do not use the figure until this is answered.` };
}

module.exports = { secondLook, SYSTEM, hasFigures, messageFor, trailOf, parse, problemsText };
