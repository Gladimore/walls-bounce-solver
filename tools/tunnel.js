// does the ball ever end up inside a moving wall, or escape the box?
const W=require(process.env.ENG||'../src/engine.js'),LV=require('../src/levels.js');
for (const lv of LV.filter(l=>l.name.startsWith('Moving')||l.name.includes('moving bar')||l.name.includes('rotating'))) {
  const v=JSON.parse(JSON.stringify(lv)); v.count=400; const L=W.prep(v); let s=11; const R=()=>{s=(s*16807)%2147483647;return s/2147483647};
  const res={}; let inside=0, n=0, worst=0;
  for (let k=0;k<3000;k++){ const g=W.launchGene(L,R()*6.283,L.maxPull*(0.3+0.7*R()),R()*L.period); if(!g) continue; const r=W.simulate(L,g,{rec:true}); res[r.result]=(res[r.result]||0)+1;
    for (const p of r.path) { n++; L.segs.forEach(sg=>{ if(!sg.move) return; const q=W.segAt(sg,p.t,[0,0,0,0]); const ux=q[2]-q[0],uy=q[3]-q[1],l=Math.hypot(ux,uy); const ps=((p.x-q[0])*ux+(p.y-q[1])*uy)/l, pn=((p.y-q[1])*ux-(p.x-q[0])*uy)/l, x0=-(sg.ext0||0), x1=l+(sg.ext1||0); const qs=Math.max(x0,Math.min(x1,ps)), qn=Math.max(-sg.hw,Math.min(sg.hw,pn)); const d=Math.hypot(ps-qs,pn-qn); const pen=(d===0?L.r+Math.min(sg.hw-Math.abs(pn),ps-x0,x1-ps):L.r-d); if(sg.k==='ghost') return; if(pen>1e-3){inside++; worst=Math.max(worst,pen);} }); } }
  console.log(lv.name.padEnd(28), JSON.stringify(res), 'nodes',n,'inside',inside,'worst',worst.toFixed(3));
}
