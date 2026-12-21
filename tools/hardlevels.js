// Harder benchmark set for tuning the solver (not shown in the app).
const LV = require('../src/levels.js');
const by = n => JSON.parse(JSON.stringify(LV.find(l => l.name.startsWith(n))));
const H = [];
let a = by('Sinai'); a.count = 1000; a.name = 'H Sinai 1000 fixed'; H.push(a);
let b = by('Chaos'); b.count = 1000; b.name = 'H Chaos 1000'; H.push(b);
let c = by('Level 71'); c.count = 80; c.name = 'H L71 portals 80'; H.push(c);
let d = by('Classic — 1000'); d.count = 2000; d.name = 'H Classic 2000'; H.push(d);
let e = by('Sinai'); e.count = 1500; e.fixedSpawn = false; e.name = 'H Sinai 1500 free'; H.push(e);
let f = by('Level 27'); f.count = 60; f.name = 'H checkpoint 60'; H.push(f);
module.exports = H;
