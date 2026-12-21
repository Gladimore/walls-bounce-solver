const D=require('./detector.js'),fs=require('fs');
const [,,raw,out,tpl,name]=process.argv;
const buf=fs.readFileSync(raw),w=buf.readUInt32LE(0),h=buf.readUInt32LE(4),px=new Uint8ClampedArray(buf.buffer,buf.byteOffset+8,w*h*4);
const templates=tpl&&fs.existsSync(tpl)?JSON.parse(fs.readFileSync(tpl)):null;
const r=D.detect(px,w,h,{templates,name});
fs.writeFileSync(out,JSON.stringify(r));
console.log(JSON.stringify({found:r.report&&r.report.found,count:r.level&&r.level.count,scale:r.report&&r.report.scale,notes:r.report&&r.report.notes,ms:r.report&&r.report.ms}));
