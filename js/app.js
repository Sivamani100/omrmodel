/* OMR Grader UI: key -> live guided camera / upload -> enhanced grading overlay -> sheet list. Needs js/engine.js. */
const $ = i => document.getElementById(i), L = 'ABCD';
let K = { name: '', pos: 1, neg: 0, key: [] }, S = [], curScan = null;
let camStream = null, camTimer = null, camBusy = false, prevCorners = null, steadyCount = 0, torchOn = false, boostOn = false;

const sv = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
const ld = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } };

function tab(n) {
  if (n !== 2) stopCam();
  for (const i of [1, 2, 3]) {
    $('v' + i).classList.toggle('on', i === n);
    $('t' + i).classList.toggle('on', i === n);
  }
  if (n === 3) lst();
}
[1, 2, 3].forEach(i => $('t' + i).onclick = () => tab(i));

function parse(t) {
  const m = [], has = /\d/.test(t);
  if (has) {
    for (const x of t.matchAll(/(\d{1,3})\s*[.):\-=]?\s*([A-Da-d])(?![A-Za-z])/g)) m[+x[1] - 1] = x[2].toUpperCase();
  } else {
    [...t.replace(/[^A-Da-d]/g, '').toUpperCase()].forEach((c, i) => m[i] = c);
  }
  return m;
}

function kview() {
  const k = parse($('kt').value), n = k.length, miss = [];
  for (let i = 0; i < n; i++) if (!k[i]) miss.push(i + 1);
  $('ks').innerHTML = n
    ? `<b>${n - miss.length}</b> answers read, highest question <b>${n}</b>.` +
      (n > 160 ? ' <span class="err">Sheet supports 160 questions max.</span>' : '') +
      (miss.length ? ` <span class="err">Missing: ${miss.slice(0, 20).join(', ')}${miss.length > 20 ? '…' : ''}</span>` : ' <span class="okc">No gaps.</span>')
    : 'Nothing parsed yet.';
  $('kc').innerHTML = k.map((a, i) => a ? `<span>${i + 1}${a}</span>` : '').join('');
  return { k, n, miss };
}
$('kt').oninput = kview;
$('ksave').onclick = () => {
  const { k, n, miss } = kview();
  if (!n || miss.length || n > 160) { $('ks').insertAdjacentHTML('beforeend', ' <span class="err">Fix the key first.</span>'); return; }
  K = { name: $('nm').value.trim(), pos: +$('mp').value || 1, neg: +$('mn').value || 0, key: k, raw: $('kt').value };
  sv('omr.key', K); S = []; sv('omr.sheets', S); head(); tab(2);
};

function head() {
  $('ex').textContent = K.name || 'Scan a sheet';
  $('exs').textContent = `${K.key.length} questions · +${K.pos} correct · −${K.neg} wrong`;
}

function grade(sel) {
  let ok = 0, wr = 0, bl = 0, mu = 0;
  const st = K.key.map((a, i) => {
    const s = sel[i] || '';
    if (!s) { bl++; return 'b'; }
    if (s.length > 1) { mu++; return 'm'; }
    if (s === a) { ok++; return 'o'; }
    wr++; return 'w';
  });
  return { ok, wr, bl, mu, st, score: Math.round((ok * K.pos - (wr + mu) * K.neg) * 100) / 100 };
}

async function load(f) {
  let bm;
  try { bm = await createImageBitmap(f, { imageOrientation: 'from-image' }); }
  catch (e) {
    bm = await new Promise((r, j) => {
      const im = new Image();
      im.onload = () => r(im);
      im.onerror = j;
      im.src = URL.createObjectURL(f);
    });
  }
  const w0 = bm.width || bm.naturalWidth, h0 = bm.height || bm.naturalHeight;
  const s = Math.min(1, 1600 / Math.max(w0, h0));
  const c = document.createElement('canvas');
  c.width = Math.round(w0 * s); c.height = Math.round(h0 * s);
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(bm, 0, 0, c.width, c.height);
  return { c, x };
}

function processCanvas(c, x, defaultView) {
  const d = x.getImageData(0, 0, c.width, c.height);
  const r = OMR.analyze(d.data, c.width, c.height, K.key.length);
  if (r.error) return { error: r.error };

  const g = grade(r.sel);
  const sh = {
    id: Date.now() + Math.random(),
    label: $('lb').value.trim() || ('Sheet ' + (S.length + 1)),
    t: new Date().toLocaleString(),
    sel: r.sel,
    ...g
  };
  S.unshift(sh); sv('omr.sheets', S);
  const mode = defaultView || (r.lowLight ? 'ink' : 'deep');
  curScan = { sh, rawCanvas: c, rawData: d, r, cache: {}, mode };
  show(sh, curScan);
  const hints = [];
  if (r.lowLight) hints.push('Low-light enhanced into deep contrast.');
  if (r.rotDeg) hints.push(`Auto-rotated ${r.rotDeg}°.`);
  if (r.warn) hints.push(r.warn);
  $('st').innerHTML = hints.length ? `<span class="${r.warn ? 'a' : 'okc'}">${hints.join(' ')}</span>` : '';
  $('lb').value = '';
  return { ok: true };
}

async function scan(files) {
  if (!K.key.length) { tab(1); return; }
  stopCam();
  for (const f of files) {
    $('st').textContent = 'Reading ' + f.name + ' …';
    await new Promise(r => setTimeout(r, 30));
    try {
      const { c, x } = await load(f);
      const res = processCanvas(c, x);
      if (res.error) { $('st').innerHTML = '<span class="err">' + res.error + '</span>'; continue; }
    } catch (e) {
      $('st').innerHTML = '<span class="err">Could not read that image.</span>';
    }
  }
  $('fc').value = ''; $('fu').value = '';
}
$('fc').onchange = e => scan([...e.target.files]);
$('fu').onchange = e => scan([...e.target.files]);

/* ---------------- Live Guided Camera Scanner ---------------- */
function setCamMsg(text, cls = '') {
  const el = $('camMsg');
  el.textContent = text;
  el.className = 'cam-msg' + (cls ? ' ' + cls : '');
}

function drawGuide(ctx, w, h, corners, steady) {
  ctx.clearRect(0, 0, w, h);
  // Target portrait sheet guide inside frame
  const ratio = OMR.FR.w / OMR.FR.h;
  let gw = w * 0.84, gh = gw / ratio;
  if (gh > h * 0.86) { gh = h * 0.86; gw = gh * ratio; }
  const gx = (w - gw) * 0.5, gy = (h - gh) * 0.5;

  // Dim border outside target frame
  ctx.fillStyle = 'rgba(0,0,0,0.34)';
  ctx.fillRect(0, 0, w, gy);
  ctx.fillRect(0, gy + gh, w, h - (gy + gh));
  ctx.fillRect(0, gy, gx, gh);
  ctx.fillRect(gx + gw, gy, w - (gx + gw), gh);

  // Corner brackets
  const br = Math.min(gw, gh) * 0.09;
  ctx.strokeStyle = corners ? '#22c55e' : 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 3;
  ctx.setLineDash([]);
  const bks = [
    [[gx, gy + br], [gx, gy], [gx + br, gy]],
    [[gx + gw - br, gy], [gx + gw, gy], [gx + gw, gy + br]],
    [[gx + gw, gy + gh - br], [gx + gw, gy + gh], [gx + gw - br, gy + gh]],
    [[gx + br, gy + gh], [gx, gy + gh], [gx, gy + gh - br]]
  ];
  for (const pts of bks) {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    ctx.lineTo(pts[1][0], pts[1][1]);
    ctx.lineTo(pts[2][0], pts[2][1]);
    ctx.stroke();
  }

  if (corners) {
    ctx.strokeStyle = steady >= 2 ? '#4ade80' : '#22c55e';
    ctx.lineWidth = 3.5;
    ctx.fillStyle = 'rgba(34,197,94,0.12)';
    ctx.beginPath();
    corners.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#4ade80';
    for (const p of corners) {
      ctx.beginPath(); ctx.arc(p[0], p[1], 5, 0, Math.PI * 2); ctx.fill();
    }
  }
}

function quadArea(c) {
  let a = 0;
  for (let i = 0; i < 4; i++) {
    const p = c[i], q = c[(i + 1) % 4];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a) * 0.5;
}

async function startCam() {
  if (!K.key.length) { tab(1); return; }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    $('st').innerHTML = '<span class="err">Live camera needs HTTPS or localhost. Use Phone Camera or Upload Photos instead.</span>';
    return;
  }
  stopCam();
  $('st').textContent = '';
  try {
    camStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false
    });
  } catch (e) {
    $('st').innerHTML = '<span class="err">Camera access denied or unavailable. Use Phone Camera or Upload Photos.</span>';
    return;
  }

  const v = $('camV');
  v.srcObject = camStream;
  if (v.readyState < 1) await new Promise(res => { v.onloadedmetadata = res; });
  await v.play().catch(() => {});

  const vw = v.videoWidth || 1280, vh = v.videoHeight || 720;
  $('camWrap').style.aspectRatio = `${vw} / ${vh}`;
  $('camCard').classList.remove('hide');
  setCamMsg('Align the whole sheet border inside the guide');

  const track = camStream.getVideoTracks()[0];
  const caps = track && track.getCapabilities ? track.getCapabilities() : {};
  $('camTorch').classList.toggle('hide', !caps.torch);
  torchOn = false;
  $('camTorch').classList.remove('on');

  prevCorners = null; steadyCount = 0; camBusy = false;
  pollCam();
}

function stopCam() {
  if (camTimer) { clearTimeout(camTimer); camTimer = null; }
  if (camStream) {
    camStream.getTracks().forEach(t => t.stop());
    camStream = null;
  }
  if ($('camV')) $('camV').srcObject = null;
  if ($('camCard')) $('camCard').classList.add('hide');
  prevCorners = null; steadyCount = 0; camBusy = false; torchOn = false;
}

const prevC = document.createElement('canvas');
const prevX = prevC.getContext('2d', { willReadFrequently: true });

function pollCam() {
  if (!camStream || camBusy) return;
  const v = $('camV');
  const vw = v.videoWidth, vh = v.videoHeight;
  if (!vw || !vh) { camTimer = setTimeout(pollCam, 120); return; }

  const s = Math.min(1, 520 / Math.max(vw, vh));
  const pw = Math.max(1, Math.round(vw * s)), ph = Math.max(1, Math.round(vh * s));
  if (prevC.width !== pw || prevC.height !== ph) { prevC.width = pw; prevC.height = ph; }
  const o = $('camO');
  if (o.width !== pw || o.height !== ph) { o.width = pw; o.height = ph; }

  prevX.drawImage(v, 0, 0, pw, ph);
  const d = prevX.getImageData(0, 0, pw, ph);

  // Sample average frame brightness to detect dark rooms
  let lsum = 0, lcnt = 0;
  for (let y = (ph * 0.2) | 0; y < ph * 0.8; y += Math.max(8, (ph / 10) | 0)) {
    for (let x = (pw * 0.2) | 0; x < pw * 0.8; x += Math.max(8, (pw / 10) | 0)) {
      const p = (y * pw + x) * 4;
      lsum += 0.299 * d.data[p] + 0.587 * d.data[p + 1] + 0.114 * d.data[p + 2];
      lcnt++;
    }
  }
  const low = lcnt && (lsum / lcnt) < 72;

  const corners = OMR.frame(d.data, pw, ph);
  if (corners && quadArea(corners) >= 0.10 * pw * ph) {
    if (prevCorners) {
      let maxMove = 0;
      for (let i = 0; i < 4; i++) {
        maxMove = Math.max(maxMove, Math.hypot(corners[i][0] - prevCorners[i][0], corners[i][1] - prevCorners[i][1]));
      }
      steadyCount = maxMove < Math.min(pw, ph) * 0.035 ? steadyCount + 1 : 0;
    } else {
      steadyCount = 0;
    }
    prevCorners = corners;
    drawGuide(o.getContext('2d'), pw, ph, corners, steadyCount);
    setCamMsg(steadyCount >= 2 ? 'Sheet locked — capturing…' : 'Sheet locked — hold steady', 'lock');

    if (steadyCount >= 3 && $('camAuto').checked) {
      captureCam(true);
      return;
    }
  } else {
    prevCorners = null; steadyCount = 0;
    drawGuide(o.getContext('2d'), pw, ph, null, 0);
    if (low) setCamMsg('Low light — turn on 🔦 Flash or 🌙 Low-Light Boost', 'warn');
    else setCamMsg('Align the whole sheet border inside the guide');
  }

  if (camStream) camTimer = setTimeout(pollCam, 120);
}

async function captureCam(isAuto = false) {
  if (!camStream || camBusy) return;
  camBusy = true;
  const v = $('camV');
  const vw = v.videoWidth, vh = v.videoHeight;
  const s = Math.min(1, 1600 / Math.max(vw, vh));
  const c = document.createElement('canvas');
  c.width = Math.round(vw * s); c.height = Math.round(vh * s);
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(v, 0, 0, c.width, c.height);

  setCamMsg('Reading & enhancing sheet…', 'lock');
  await new Promise(r => setTimeout(r, 20));
  const res = processCanvas(c, x, boostOn ? 'ink' : null);
  camBusy = false;

  if (res.ok) {
    stopCam();
  } else {
    steadyCount = 0; prevCorners = null;
    if (!isAuto) setCamMsg(res.error, 'warn');
    if (camStream) camTimer = setTimeout(pollCam, 150);
  }
}

$('camBtn').onclick = startCam;
$('camClose').onclick = stopCam;
$('camSnap').onclick = () => captureCam(false);
$('camBoost').onclick = () => {
  boostOn = !boostOn;
  $('camV').classList.toggle('boost', boostOn);
  $('camBoost').classList.toggle('on', boostOn);
};
$('camTorch').onclick = async () => {
  if (!camStream) return;
  const track = camStream.getVideoTracks()[0];
  if (!track || !track.applyConstraints) return;
  try {
    torchOn = !torchOn;
    await track.applyConstraints({ advanced: [{ torch: torchOn }] });
    $('camTorch').classList.toggle('on', torchOn);
  } catch (e) { torchOn = false; }
};
window.addEventListener('pagehide', stopCam);

/* ---------------- Grading Overlay & Enhanced Views ---------------- */
function ring(x, p, r, col, fill, dash, bold) {
  x.beginPath(); x.arc(p[0], p[1], r, 0, 7);
  x.lineWidth = Math.max(bold ? 2.8 : 2, r * (bold ? 0.36 : 0.28));
  x.strokeStyle = col;
  x.setLineDash(dash ? [r * 0.5, r * 0.4] : []);
  if (fill) { x.fillStyle = col + (bold ? '66' : '55'); x.fill(); }
  x.stroke();
}

function overlay(c, pts, corners, sh, bold) {
  const x = c.getContext('2d');
  const rad = Math.hypot(pts[0][1][0] - pts[0][0][0], pts[0][1][1] - pts[0][0][1]) * (bold ? 0.42 : 0.38);
  if (corners) {
    x.lineWidth = 3; x.strokeStyle = '#4b3fc4'; x.setLineDash([]);
    x.beginPath();
    corners.forEach((q, i) => i ? x.lineTo(q[0], q[1]) : x.moveTo(q[0], q[1]));
    x.closePath(); x.stroke();
  }
  K.key.forEach((a, i) => {
    const s = sh.sel[i], ki = L.indexOf(a);
    if (!s) ring(x, pts[i][ki], rad, '#e59a00', 0, 1, bold);
    else if (s === a) ring(x, pts[i][ki], rad, '#16a34a', 1, 0, bold);
    else {
      for (const ch of s) ring(x, pts[i][L.indexOf(ch)], rad, '#dc2626', 1, 0, bold);
      ring(x, pts[i][ki], rad, '#16a34a', 0, 1, bold);
    }
  });
}

function renderView(scanObj, mode) {
  scanObj.mode = mode;
  document.querySelectorAll('[data-v]').forEach(b => b.classList.toggle('on', b.dataset.v === mode));
  const o = $('ov');
  if (!o) return;
  const x = o.getContext('2d');
  if (mode === 'orig') {
    o.width = scanObj.rawCanvas.width; o.height = scanObj.rawCanvas.height;
    x.drawImage(scanObj.rawCanvas, 0, 0);
    overlay(o, scanObj.r.pos, scanObj.r.corners, scanObj.sh, false);
  } else {
    if (!scanObj.cache[mode]) {
      scanObj.cache[mode] = OMR.enhance(
        scanObj.rawData.data, scanObj.rawCanvas.width, scanObj.rawCanvas.height, scanObj.r.corners, mode
      );
    }
    const enh = scanObj.cache[mode];
    o.width = enh.width; o.height = enh.height;
    x.putImageData(new ImageData(enh.data, enh.width, enh.height), 0, 0);
    overlay(o, scanObj.r.canPos, null, scanObj.sh, mode === 'ink');
  }
}

function show(sh, scanObj) {
  const tot = K.key.length * K.pos;
  const badges = scanObj
    ? (scanObj.r.lowLight ? '<span class="badge">🌙 Low-light enhanced</span>' : '') +
      (scanObj.r.rotDeg ? `<span class="badge">↻ ${scanObj.r.rotDeg}° auto-rotated</span>` : '')
    : '';
  $('res').innerHTML = `<div class="card">
    <div class="mu">${sh.label}${badges}</div>
    <div class="big">${sh.score}<span class="mu" style="font-size:20px"> / ${tot}</span></div>
    <div class="stats"><span class="g">✔ ${sh.ok} correct</span><span class="r">✘ ${sh.wr} wrong</span><span class="a">○ ${sh.bl} blank</span>${sh.mu ? `<span class="r">⚠ ${sh.mu} multi-marked</span>` : ''}</div>
    ${scanObj ? `
      <div class="views">
        <button type="button" data-v="deep">✨ Deep Color</button>
        <button type="button" data-v="ink">👁 Deep Ink (Low Vision)</button>
        <button type="button" data-v="orig">📷 Original Photo</button>
      </div>
      <canvas id="ov"></canvas>
      <p class="mu">Green = correct · red = your mark when wrong, dashed green = right answer · amber dashed = blank.</p>
    ` : ''}
    <div class="row" style="margin:8px 0"><button data-f="a" class="on">All</button><button data-f="w">Wrong</button><button data-f="b">Blank</button></div>
    <div id="gr" class="grid"></div>
  </div>`;

  if (scanObj) {
    renderView(scanObj, scanObj.mode || 'deep');
    document.querySelectorAll('[data-v]').forEach(b => b.onclick = () => renderView(scanObj, b.dataset.v));
  }

  const gr = f => {
    $('gr').innerHTML = K.key.map((a, i) => {
      const s = sh.st[i];
      if (f === 'w' && s !== 'w' && s !== 'm') return '';
      if (f === 'b' && s !== 'b') return '';
      const m = sh.sel[i] || '–';
      return `<div class="${s === 'o' ? 'ok' : s === 'b' ? 'bl' : 'wr'}">Q${i + 1} ${m}${s === 'o' ? ' ✔' : ` → ${a}`}</div>`;
    }).join('');
  };
  gr('a');
  document.querySelectorAll('[data-f]').forEach(b => b.onclick = () => {
    document.querySelectorAll('[data-f]').forEach(x => x.classList.toggle('on', x === b));
    gr(b.dataset.f);
  });
}

function lst() {
  $('ls').innerHTML = S.length
    ? S.map((s, i) => `<div data-i="${i}"><span>${s.label}<br><span class="mu">${s.t}</span></span><span><b>${s.score}</b> <span class="mu">✔${s.ok} ✘${s.wr + s.mu} ○${s.bl}</span></span></div>`).join('')
    : '<p class="mu">No sheets scanned yet.</p>';
  document.querySelectorAll('#ls [data-i]').forEach(d => d.onclick = () => {
    const s = S[+d.dataset.i];
    const g = grade(s.sel);
    Object.assign(s, g);
    tab(2);
    show(s, curScan && curScan.sh === s ? curScan : null);
  });
}

$('cp').onclick = async () => {
  const rows = [['label', 'time', 'correct', 'wrong', 'blank', 'multi', 'score', ...K.key.map((_, i) => 'Q' + (i + 1))]];
  S.slice().reverse().forEach(s => rows.push([s.label, s.t, s.ok, s.wr, s.bl, s.mu, s.score, ...s.sel.map(v => v || '-')]));
  const t = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
  try { await navigator.clipboard.writeText(t); $('cp').textContent = 'Copied ✔'; }
  catch (e) { const a = $('csv'); a.value = t; a.classList.remove('hide'); a.select(); }
};

$('cl').onclick = () => {
  if ($('cl').dataset.s !== '1') { $('cl').dataset.s = '1'; $('cl').textContent = 'Tap again to clear'; return; }
  S = []; sv('omr.sheets', S); $('cl').dataset.s = ''; $('cl').textContent = 'Clear list'; lst();
};

(function init() {
  const k = ld('omr.key', null);
  S = ld('omr.sheets', []);
  if (k && k.key && k.key.length) {
    K = k; $('nm').value = K.name || ''; $('kt').value = K.raw || ''; $('mp').value = K.pos; $('mn').value = K.neg;
    head(); kview(); tab(2);
  } else tab(1);
})();
