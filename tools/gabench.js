// time-to-solve across seeds: node gabench.js engine.js seeds budget [levels]
const W = require(require('path').resolve(process.argv[2])), LV = require(process.env.LVS ? require('path').resolve(process.env.LVS) : '../src/levels.js');
const seeds = +(process.argv[3] || 3), budget = +(process.argv[4] || 20);
const only = process.argv[5] ? process.argv[5].split(',').map(Number) : null;
const out = [];
LV.forEach((lv, i) => {
  if (only && !only.includes(i)) return;
  const L = W.prep(lv); const ts = [], ev = [];
  for (let s = 1; s <= seeds; s++) {
    const ga = W.GA(L, Object.assign({ seed: s * 7919 + i }, JSON.parse(process.env.GAOPTS || '{}'))); const t0 = Date.now(); let sol = null;
    while (!sol && Date.now() - t0 < budget * 1000) sol = ga.step();
    const dt = (Date.now() - t0) / 1000;
    if (sol) { const r = W.simulate(L, sol.g, {}); if (r.result !== 'win') { ts.push(Infinity); continue; } }
    ts.push(sol ? dt : Infinity); ev.push(ga.stats().evals);
  }
  const solved = ts.filter(isFinite).length, med = ts.slice().sort((a, b) => a - b)[ts.length >> 1];
  console.log(JSON.stringify({ i, name: lv.name, solved, seeds, med: isFinite(med) ? +med.toFixed(2) : null, ts: ts.map(t => isFinite(t) ? +t.toFixed(2) : null), evals: ev }));
});
