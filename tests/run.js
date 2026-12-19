// Runs the engine on every image in tests/sample and tests/photos and compares with tests/sample/expected.json
const fs=require('fs'),path=require('path'),{PNG}=require('pngjs'),jpeg=require('jpeg-js'),OMR=require('../js/engine.js');
const exp=JSON.parse(fs.readFileSync(path.join(__dirname,'sample/expected.json')));
const files=[];for(const d of['sample','photos']){const dir=path.join(__dirname,d);if(fs.existsSync(dir))for(const f of fs.readdirSync(dir))if(/\.(png|jpe?g)$/i.test(f))files.push(path.join(dir,f));}
let fail=0;
for(const f of files){const b=fs.readFileSync(f),img=/\.png$/i.test(f)?PNG.sync.read(b):jpeg.decode(b,{useTArray:true});
  const r=OMR.analyze(img.data,img.width,img.height,160);
  if(r.error){console.log('FAIL',path.basename(f),r.error);fail++;continue}
  const bad=[];for(let q=1;q<=160;q++)if(r.sel[q-1]!==(exp[q]||''))bad.push(q);
  console.log(bad.length?'FAIL':'PASS',path.basename(f),'| mismatches:',bad.length,bad.slice(0,10).join(','),'| rotated 180:',r.flipped);fail+=bad.length?1:0;}
process.exit(fail?1:0);
