const W = require('../src/engine.js'), LV = require('../src/levels.js');
const only = process.argv[2] ? process.argv[2].split(',').map(Number) : null;
const budget = +(process.argv[3] || 60);
LV.forEach((lv, i) => {
  if (only && !only.includes(i)) return;
  const L = W.prep(lv);
  const ga = W.GA(L, { seed: 1 + i });
  const t0 = Date.now(); let sol = null;
  while (!sol && Date.now() - t0 < budget * 1000) sol = ga.step();
  const st = ga.stats(), dt = (Date.now() - t0) / 1000;
  let line = `${i} ${lv.name.padEnd(32)} reach=${L.reach.cells.length} gen=${st.gen} evals=${st.evals} ${dt.toFixed(1)}s eval/s=${(st.evals / dt | 0)} best=${st.best.res}/${st.best.bounces}/${lv.count} fit=${st.best.fit.toFixed(3)}`;
  if (sol) { // independent re-check with recording
    const r = W.simulate(L, sol.g, { rec: true });
    line += ` | replay=${r.result} bounces=${r.bounces} nodes=${r.path.length} g=[${sol.g.map(v => v.toPrecision(17)).join(',')}]`;
  }
  console.log(line);
});
