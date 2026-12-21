const W=require(require('path').resolve(process.argv[2]||__dirname+'/../src/engine.js')),LV=require('../src/levels.js');
for(const i of (process.env.IDX||'4,9,13,17,18,19,20,21').split(',').map(Number)){const L=W.prep(LV[i]);let r=1;const R=()=>{r=(r*16807)%2147483647;return r/2147483647};
 const gs=[];for(let k=0;k<3000;k++){let x,y;do{x=L.bounds[0]+R()*(L.bounds[2]-L.bounds[0]);y=L.bounds[1]+R()*(L.bounds[3]-L.bounds[1]);}while(!W.validPos(L,x,y));gs.push([x,y,R()*6.283,R()*L.period]);}
 for(const g of gs)W.simulate(L,g); let t0=process.hrtime.bigint(),b=0,n=0;
 while(Number(process.hrtime.bigint()-t0)<1.5e9){for(const g of gs){b+=W.simulate(L,g).bounces;n++;}}
 const s=Number(process.hrtime.bigint()-t0)/1e9; console.log(String(i).padStart(2),LV[i].name.padEnd(32),'sims/s',Math.round(n/s),'bounces/s',Math.round(b/s));}
