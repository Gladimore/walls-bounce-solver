const D=require('./detector.js'),fs=require('fs'),cp=require('child_process');
const cd={'727.0':'20','727.5':'20','728.0':'20','728.5':'20','729.0':'20','729.5':'20','730.0':'19','730.5':'18','731.0':'17','731.5':'15','732.0':'14','732.5':'13','733.0':'12','733.5':'12','734.0':'11','734.5':'10','735.0':'9','735.5':'8','736.0':'7','736.5':'6','737.0':'5','737.5':'4','738.0':'3','738.5':'1','739.0':'1','739.5':'0','740.5':'20','741.0':'20'};
const ml={0:0,1:3,2:3,3:2,4:2,5:2,6:0,7:2,8:1,10:0,11:5,13:3,14:0,15:2,16:6,18:2,19:2,20:0,21:2,23:4,24:4,25:0,26:2,27:2,28:2,29:3,30:1,31:2,33:0,34:0,35:1,36:0,37:0,38:2,39:0,40:1,42:1,43:1,45:0,46:0,47:2,48:3,49:0,50:1,51:2,52:4,53:2,54:4,55:0,56:0,57:0,58:1,59:6,60:11,61:17,62:2,63:2,64:4,65:4,66:2,67:4,68:2,69:1,70:2,71:2,72:2,73:1,74:1,75:3,76:4,77:4,79:4,80:4,81:3,82:1,83:1,84:2,86:0,87:4};
const times=[];for(let t=14;t<=1062;t+=12)times.push(t);
const data=[];
for(const [t,l] of Object.entries(cd))data.push({file:`train/t_${t}.png`,label:l,split:'train'});
for(const [k,l] of Object.entries(ml))data.push({file:`more/m_${times[k]}.png`,label:String(l),split:(+k%2===0)?'train':'test'});
const cache={};function load(png){if(cache[png])return cache[png];cp.execSync(`python3 toraw.py ${png} /tmp/x.raw`);const b=fs.readFileSync('/tmp/x.raw'),w=b.readUInt32LE(0),h=b.readUInt32LE(4);return cache[png]={px:new Uint8ClampedArray(b.buffer.slice(b.byteOffset+8,b.byteOffset+8+w*h*4)),w,h};}
const samples=[];let seg=0;
for(const d of data.filter(d=>d.split==='train')){const im=load(d.file);const r=D.detect(im.px,im.w,im.h,{});const g=r.glyphs||[];if(g.length!==d.label.length){seg++;continue;}g.forEach((x,i)=>samples.push(Object.assign(x,{d:d.label[i]})));}
// keep every exemplar (k-NN) plus per-digit means
function build(ss){const by={};ss.forEach(s=>{(by[s.d]=by[s.d]||[]).push(s);});const T=[];
 Object.keys(by).forEach(d=>{const L=by[d],n=L[0].f.length,f=new Array(n).fill(0),wt=new Array(n).fill(0);L.forEach(s=>{for(let i=0;i<n;i++){const c=s.care[i]>0.5?1:0;f[i]+=s.f[i]*c;wt[i]+=c;}});
  T.push({d,f:f.map((v,i)=>wt[i]?+(v/wt[i]).toFixed(3):0),aspect:+(L.reduce((a,s)=>a+s.aspect,0)/L.length).toFixed(3)});});
 return T;}
const T=samples; // k-NN over every exemplar
let ok=0,n=0;const miss=[];
for(const d of data.filter(d=>d.split==='test')){const im=load(d.file);const r=D.detect(im.px,im.w,im.h,{templates:T});n++;if(String(r.level.count)===d.label)ok++;else miss.push(d.file.split('/')[1]+' want '+d.label+' got '+r.level.count);}
console.log('train glyphs',samples.length,'(skipped',seg,'frames: segmentation)');
console.log(`held-out test frames: ${ok}/${n} = ${(100*ok/n).toFixed(1)}%`);console.log(miss.join('\n'));
fs.writeFileSync(''+(process.env.TPL||'templates.json'),JSON.stringify(T));

// final model: every labelled frame
const all=[];for(const d of data){const im=load(d.file);const r=D.detect(im.px,im.w,im.h,{});const g=r.glyphs||[];if(g.length!==d.label.length)continue;g.forEach((x,i)=>all.push({d:d.label[i],f:x.f,care:x.care,aspect:x.aspect}));}
fs.writeFileSync('templates_all.json',JSON.stringify(all));console.log('final templates',all.length);
