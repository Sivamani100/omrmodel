// Stress tests for real-world camera conditions: low light, warm light, shadows, 90/270 deg rotations,
// broken borders, B&W photocopy, distant framing, and light pencil marks.
const fs = require('fs');
const path = require('path');
const { PNG } = require('pngjs');
const OMR = require('../js/engine.js');

const exp = JSON.parse(fs.readFileSync(path.join(__dirname, 'sample/expected.json')));
const src = PNG.sync.read(fs.readFileSync(path.join(__dirname, 'sample/sample-sheet.png')));

function makeCanvas(w, h, r, g, b) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
  }
  return { data, width: w, height: h };
}

function renderTransformed(opts) {
  const {
    w = 1200, h = 1500, scale = 1.0, rot = 0,
    bg = [55, 50, 45], mul = [1, 1, 1], noise = 0,
    shadow = false, grayscale = false, breakBorder = false, faintInk = false
  } = opts;
  const img = makeCanvas(w, h, bg[0], bg[1], bg[2]);
  const sw = src.width, sh = src.height;
  // Determine placement box centered with optional rotation
  const s = Math.min((w * 0.85) / (rot % 180 === 90 ? sh : sw), (h * 0.85) / (rot % 180 === 90 ? sw : sh)) * scale;
  const cx = w * 0.5, cy = h * 0.5;
  const rad = (rot * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);

  let seed = 1337;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed / 4294967296) - 0.5; };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (x - cx) / s, dy = (y - cy) / s;
      const sx = Math.round(dx * cos + dy * sin + sw * 0.5);
      const sy = Math.round(-dx * sin + dy * cos + sh * 0.5);
      const o = (y * w + x) * 4;

      let r = bg[0], g = bg[1], b = bg[2];
      if (sx >= 0 && sx < sw && sy >= 0 && sy < sh) {
        const sp = (sy * sw + sx) * 4;
        r = src.data[sp]; g = src.data[sp + 1]; b = src.data[sp + 2];
        if (breakBorder) {
          // Punch two 28px white gaps in top and left magenta border
          if ((sy >= 28 && sy <= 40 && sx >= 280 && sx <= 315) ||
              (sx >= 30 && sx <= 44 && sy >= 460 && sy <= 500)) {
            r = 250; g = 250; b = 250;
          }
        }
        if (faintInk) {
          // Lighten dark ink toward white paper (simulating light pencil)
          const luma = 0.299 * r + 0.587 * g + 0.114 * b;
          if (luma < 160) {
            r = r * 0.45 + 245 * 0.55;
            g = g * 0.45 + 245 * 0.55;
            b = b * 0.45 + 245 * 0.55;
          }
        }
      }

      if (grayscale) {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        r = g = b = lum;
      }

      const shFactor = shadow ? (0.28 + 0.72 * ((x / w) * 0.65 + (y / h) * 0.35)) : 1.0;
      const n = noise ? rand() * noise * 2 : 0;
      img.data[o] = Math.max(0, Math.min(255, r * mul[0] * shFactor + n));
      img.data[o + 1] = Math.max(0, Math.min(255, g * mul[1] * shFactor + n));
      img.data[o + 2] = Math.max(0, Math.min(255, b * mul[2] * shFactor + n));
    }
  }
  return img;
}

const cases = [
  ['low_light_22pct', { mul: [0.22, 0.22, 0.22], noise: 6 }],
  ['extreme_low_warm', { mul: [0.26, 0.20, 0.13], noise: 7 }],
  ['warm_tungsten_bulb', { mul: [0.95, 0.74, 0.45], noise: 4 }],
  ['heavy_diagonal_shadow', { shadow: true, noise: 4 }],
  ['sideways_90_cw', { w: 1500, h: 1200, rot: 90 }],
  ['sideways_270_ccw', { w: 1500, h: 1200, rot: 270 }],
  ['broken_border_gaps', { breakBorder: true, noise: 3 }],
  ['bw_photocopy', { grayscale: true, noise: 3 }],
  ['distant_small_sheet', { scale: 0.44, noise: 3 }],
  ['faint_pencil_marks', { faintInk: true, mul: [0.7, 0.7, 0.7], noise: 4 }]
];

let fail = 0;
for (const [name, opts] of cases) {
  const img = renderTransformed(opts);
  const t0 = Date.now();
  const r = OMR.analyze(img.data, img.width, img.height, 160);
  const ms = Date.now() - t0;
  if (r.error) {
    console.log('FAIL', name, r.error, `(${ms}ms)`);
    fail++;
    continue;
  }
  const bad = [];
  for (let q = 1; q <= 160; q++) if (r.sel[q - 1] !== (exp[q] || '')) bad.push(q);
  console.log(
    bad.length ? 'FAIL' : 'PASS',
    name.padEnd(22),
    '| mismatches:', bad.length,
    bad.slice(0, 8).join(','),
    `| rot:${r.rotDeg} lowLight:${r.lowLight} (${ms}ms)`
  );
  if (bad.length) fail++;

  if (name === 'extreme_low_warm') {
    const deep = OMR.enhance(img.data, img.width, img.height, r.corners, 'deep');
    const ink = OMR.enhance(img.data, img.width, img.height, r.corners, 'ink');
    if (deep.width !== 769 || deep.height !== 1114 || ink.data.length !== 769 * 1114 * 4) {
      console.log('FAIL enhance buffer dimensions');
      fail++;
    }
  }
}

process.exit(fail ? 1 : 0);
