/* OMR Grader UI: answer key -> scan -> results -> sheet list. Needs js/engine.js loaded first. */
const $=i=>document.getElementById(i),L='ABCD';
let K={name:'',pos:1,neg:0,key:[]},S=[],cur=null;
const sv=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}},ld=(k,d)=>{try{return JSON.parse(localStorage.getItem(k))||d}catch(e){return d}};
function tab(n){for(const i of[1,2,3]){$('v'+i).classList.toggle('on',i===n);$('t'+i).classList.toggle('on',i===n)}if(n===3)lst()}
[1,2,3].forEach(i=>$('t'+i).onclick=()=>tab(i));
function parse(t){const m=[],has=/\d/.test(t);
  if(has){for(const x of t.matchAll(/(\d{1,3})\s*[.):\-=]?\s*([A-Da-d])(?![A-Za-z])/g))m[+x[1]-1]=x[2].toUpperCase();}
  else{[...t.replace(/[^A-Da-d]/g,'').toUpperCase()].forEach((c,i)=>m[i]=c);}
  return m}
function kview(){const k=parse($('kt').value),n=k.length,miss=[];for(let i=0;i<n;i++)if(!k[i])miss.push(i+1);
  $('ks').innerHTML=n?`<b>${n-miss.length}</b> answers read, highest question <b>${n}</b>.`+(n>160?' <span class="err">Sheet supports 160 questions max.</span>':'')+(miss.length?` <span class="err">Missing: ${miss.slice(0,20).join(', ')}${miss.length>20?'…':''}</span>`:' <span class="okc">No gaps.</span>'):'Nothing parsed yet.';
  $('kc').innerHTML=k.map((a,i)=>a?`<span>${i+1}${a}</span>`:'').join('');return{k,n,miss}}
$('kt').oninput=kview;
$('ksave').onclick=()=>{const{k,n,miss}=kview();if(!n||miss.length||n>160){$('ks').insertAdjacentHTML('beforeend',' <span class="err">Fix the key first.</span>');return}
  K={name:$('nm').value.trim(),pos:+$('mp').value||1,neg:+$('mn').value||0,key:k,raw:$('kt').value};sv('omr.key',K);S=[];sv('omr.sheets',S);head();tab(2)};
function head(){$('ex').textContent=K.name||'Scan a sheet';$('exs').textContent=`${K.key.length} questions · +${K.pos} correct · −${K.neg} wrong`;}
function grade(sel){let ok=0,wr=0,bl=0,mu=0;const key=K.key;
  const st=key.map((a,i)=>{const s=sel[i]||'';if(!s){bl++;return'b'}if(s.length>1){mu++;return'm'}if(s===a){ok++;return'o'}wr++;return'w'});
  return{ok,wr,bl,mu,st,score:Math.round((ok*K.pos-(wr+mu)*K.neg)*100)/100}}
async function load(f){let bm;try{bm=await createImageBitmap(f,{imageOrientation:'from-image'})}catch(e){bm=await new Promise((r,j)=>{const im=new Image();im.onload=()=>r(im);im.onerror=j;im.src=URL.createObjectURL(f)})}
  const w0=bm.width||bm.naturalWidth,h0=bm.height||bm.naturalHeight,s=Math.min(1,1600/Math.max(w0,h0)),c=document.createElement('canvas');
  c.width=Math.round(w0*s);c.height=Math.round(h0*s);const x=c.getContext('2d',{willReadFrequently:true});x.drawImage(bm,0,0,c.width,c.height);return{c,x}}
async function scan(files){if(!K.key.length){tab(1);return}
  for(const f of files){$('st').textContent='Reading '+f.name+' …';await new Promise(r=>setTimeout(r,30));
    try{const{c,x}=await load(f),d=x.getImageData(0,0,c.width,c.height),r=OMR.analyze(d.data,c.width,c.height,K.key.length);
      if(r.error){$('st').innerHTML='<span class="err">'+r.error+'</span>';continue}
      const g=grade(r.sel),sh={id:Date.now()+Math.random(),label:$('lb').value.trim()||('Sheet '+(S.length+1)),t:new Date().toLocaleString(),sel:r.sel,...g};
      S.unshift(sh);sv('omr.sheets',S);cur=sh;show(sh,c,r);$('st').innerHTML=r.warn?'<span class="a">'+r.warn+'</span>':'';$('lb').value=''}
    catch(e){$('st').innerHTML='<span class="err">Could not read that image.</span>'}}
  $('fc').value='';$('fu').value=''}
$('fc').onchange=e=>scan([...e.target.files]);$('fu').onchange=e=>scan([...e.target.files]);
function ring(x,p,r,col,fill,dash){x.beginPath();x.arc(p[0],p[1],r,0,7);x.lineWidth=Math.max(2,r*.28);x.strokeStyle=col;x.setLineDash(dash?[r*.5,r*.4]:[]);if(fill){x.fillStyle=col+'55';x.fill()}x.stroke()}
function overlay(c,r,sh){const x=c.getContext('2d'),p=r.pos,rad=Math.hypot(p[0][1][0]-p[0][0][0],p[0][1][1]-p[0][0][1])*.36;
  x.lineWidth=3;x.strokeStyle='#4b3fc4';x.setLineDash([]);x.beginPath();r.corners.forEach((q,i)=>i?x.lineTo(q[0],q[1]):x.moveTo(q[0],q[1]));x.closePath();x.stroke();
  K.key.forEach((a,i)=>{const s=sh.sel[i],ki=L.indexOf(a);
    if(!s)ring(x,p[i][ki],rad,'#e59a00',0,1);else if(s===a)ring(x,p[i][ki],rad,'#16a34a',1);
    else{for(const ch of s)ring(x,p[i][L.indexOf(ch)],rad,'#dc2626',1);ring(x,p[i][ki],rad,'#16a34a',0,1)}})}
function show(sh,c,r){const tot=K.key.length*K.pos;
  $('res').innerHTML=`<div class="card"><div class="mu">${sh.label}</div><div class="big">${sh.score}<span class="mu" style="font-size:20px"> / ${tot}</span></div>
  <div class="stats"><span class="g">✔ ${sh.ok} correct</span><span class="r">✘ ${sh.wr} wrong</span><span class="a">○ ${sh.bl} blank</span>${sh.mu?`<span class="r">⚠ ${sh.mu} multi-marked</span>`:''}</div>
  ${c?'<canvas id="ov"></canvas><p class="mu">Green = correct · red = your mark when wrong, dashed green = right answer · amber dashed = left blank.</p>':''}
  <div class="row" style="margin:8px 0"><button data-f="a" class="on">All</button><button data-f="w">Wrong</button><button data-f="b">Blank</button></div><div id="gr" class="grid"></div></div>`;
  if(c){const o=$('ov');o.width=c.width;o.height=c.height;o.getContext('2d').drawImage(c,0,0);overlay(o,r,sh)}
  const gr=(f)=>{$('gr').innerHTML=K.key.map((a,i)=>{const s=sh.st[i];if(f==='w'&&s!=='w'&&s!=='m')return'';if(f==='b'&&s!=='b')return'';
    const m=sh.sel[i]||'–';return`<div class="${s==='o'?'ok':s==='b'?'bl':'wr'}">Q${i+1} ${m}${s==='o'?' ✔':` → ${a}`}</div>`}).join('')};
  gr('a');document.querySelectorAll('[data-f]').forEach(b=>b.onclick=()=>{document.querySelectorAll('[data-f]').forEach(x=>x.classList.toggle('on',x===b));gr(b.dataset.f)})}
function lst(){$('ls').innerHTML=S.length?S.map((s,i)=>`<div data-i="${i}"><span>${s.label}<br><span class="mu">${s.t}</span></span><span><b>${s.score}</b> <span class="mu">✔${s.ok} ✘${s.wr+s.mu} ○${s.bl}</span></span></div>`).join(''):'<p class="mu">No sheets scanned yet.</p>';
  document.querySelectorAll('#ls [data-i]').forEach(d=>d.onclick=()=>{const s=S[+d.dataset.i];const g=grade(s.sel);Object.assign(s,g);tab(2);show(s,null)})}
$('cp').onclick=async()=>{const n=K.key.length,rows=[['label','time','correct','wrong','blank','multi','score',...K.key.map((_,i)=>'Q'+(i+1))]];
  S.slice().reverse().forEach(s=>rows.push([s.label,s.t,s.ok,s.wr,s.bl,s.mu,s.score,...s.sel.map(v=>v||'-')]));
  const t=rows.map(r=>r.map(v=>`"${String(v).replace(/"/g,'""')}"`).join(',')).join('\n');
  try{await navigator.clipboard.writeText(t);$('cp').textContent='Copied ✔'}catch(e){const a=$('csv');a.value=t;a.classList.remove('hide');a.select()}};
$('cl').onclick=()=>{if($('cl').dataset.s!=='1'){$('cl').dataset.s='1';$('cl').textContent='Tap again to clear';return}S=[];sv('omr.sheets',S);$('cl').dataset.s='';$('cl').textContent='Clear list';lst()};
(function init(){const k=ld('omr.key',null);S=ld('omr.sheets',[]);if(k&&k.key&&k.key.length){K=k;$('nm').value=K.name||'';$('kt').value=K.raw||'';$('mp').value=K.pos;$('mn').value=K.neg;head();kview();tab(2)}else tab(1)})();
