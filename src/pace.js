// pace — tells a model at work how long a person has been waiting (JY, 2026-12-25: "fast and well").
// It cannot see a clock: asked one tax question, Yarm looked things up for over ten minutes, the last six on
// amounts that could not change its answer. The words go on the end of a tool's answer.
//
//   const late = pace({ settle: 4, finish: 7 });   // minutes
//   out + late()                                   // '' until then
function pace({ settle, finish, now = Date.now }) {
  const from = now();
  return () => {
    const min = (now() - from) / 60000;
    if (min >= finish) return `\n\n(${Math.round(min)} minutes so far. Answer now with what the records show. Say plainly what you did not settle; do not guess at it.)`;
    if (min >= settle) return `\n\n(${Math.round(min)} minutes so far, and a person is waiting. Look up only what could still change your answer, several things at once, then give it. Leave side questions; name them if they matter.)`;
    return '';
  };
}
module.exports = { pace };
