/*
 * OMR engine (zero dependencies).
 *   OMR.analyze(rgba, width, height, questionCount) -> { sel, pos, canPos, corners, flipped, rotDeg, lowLight, warn, val }
 *   OMR.frame(rgba, width, height) -> [TL, TR, BR, BL] | null
 *   OMR.enhance(rgba, width, height, corners, mode) -> { data, width, height } ('deep' | 'ink')
 *
 * Pipeline:
 *   1) Normalize local lighting/white-balance, detect the sheet border (magenta connected component
 *      with gap-bridging + line-fitted corners, falling back to bright-paper + inner-border quad
 *      for B&W prints or broken borders).
 *   2) Resolve any orientation (0 / 90 / 180 / 270 deg) using the top-right QR code relative to local paper.
 *   3) Perspective-warp the sheet to canonical 769x1114 and divide by a smooth local paper background
 *      map so low light, shadows, and color casts vanish.
 *   4) Read 21 sample points per bubble on an ink-emphasized normalized channel and threshold against
 *      each 5-row group median.
 */
const OMR = (() => {
  const FR = { w: 769, h: 1114 }, X0 = 37, Y0 = 33;
  const XA = [80.7, 205.3, 329.4, 453.5, 577.5, 702.5].map(v => v - X0), DX = 18.2;
  const YS = [
    431.6, 454.5, 477.0, 499.5, 522.3, 553.1, 575.6, 598.1, 620.7, 643.1,
    674.0, 696.9, 719.4, 741.7, 764.7, 794.5, 817.9, 840.7, 863.2, 885.8,
    916.7, 939.1, 961.6, 984.4, 1007.2, 1037.6, 1060.5, 1082.8, 1105.5, 1128.7
  ].map(v => v - Y0);
  const L = 'ABCD';
  const PTS = [[0, 0]];
  for (const r of [2.4, 4.4]) {
    const n = r < 3 ? 8 : 12;
    for (let k = 0; k < n; k++) PTS.push([r * Math.cos(2 * Math.PI * k / n), r * Math.sin(2 * Math.PI * k / n)]);
  }

  const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  function blurRgbaToRgbGray(d, w, h) {
    const sm = new Uint8Array(w * h * 3);
    const gy = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const y0 = y > 0 ? y - 1 : 0, y1 = y < h - 1 ? y + 1 : h - 1;
      for (let x = 0; x < w; x++) {
        const x0 = x > 0 ? x - 1 : 0, x1 = x < w - 1 ? x + 1 : w - 1;
        let r = 0, g = 0, b = 0, cnt = 0;
        for (let yy = y0; yy <= y1; yy++) {
          let p = (yy * w + x0) * 4;
          for (let xx = x0; xx <= x1; xx++, p += 4) {
            r += d[p]; g += d[p + 1]; b += d[p + 2]; cnt++;
          }
        }
        const i = y * w + x, q = i * 3;
        sm[q] = (r / cnt) | 0; sm[q + 1] = (g / cnt) | 0; sm[q + 2] = (b / cnt) | 0;
        gy[i] = (0.299 * r + 0.587 * g + 0.114 * b) / cnt;
      }
    }
    return { sm, gy };
  }

  function blurRgb3x3(rgb, w, h) {
    const out = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      const y0 = y > 0 ? y - 1 : 0, y1 = y < h - 1 ? y + 1 : h - 1;
      for (let x = 0; x < w; x++) {
        const x0 = x > 0 ? x - 1 : 0, x1 = x < w - 1 ? x + 1 : w - 1;
        let r = 0, g = 0, b = 0, cnt = 0;
        for (let yy = y0; yy <= y1; yy++) {
          let p = (yy * w + x0) * 3;
          for (let xx = x0; xx <= x1; xx++, p += 3) {
            r += rgb[p]; g += rgb[p + 1]; b += rgb[p + 2]; cnt++;
          }
        }
        const q = (y * w + x) * 3;
        out[q] = (r / cnt) | 0; out[q + 1] = (g / cnt) | 0; out[q + 2] = (b / cnt) | 0;
      }
    }
    return out;
  }

  /**
   * Builds a smooth local paper-white RGB surface across a coarse grid using a 32-bin histogram quantile.
   */
  function buildPaperGrid(rgb, w, h, cs, pct, step = 2) {
    const gw = Math.max(1, Math.ceil(w / cs)), gh = Math.max(1, Math.ceil(h / cs));
    const raw = new Float32Array(gw * gh * 3);
    const cnt = new Int32Array(32), sr = new Float64Array(32), sg = new Float64Array(32), sb = new Float64Array(32);

    for (let gy = 0; gy < gh; gy++) {
      const y0 = gy * cs, y1 = Math.min(h, y0 + cs);
      for (let gx = 0; gx < gw; gx++) {
        const x0 = gx * cs, x1 = Math.min(w, x0 + cs);
        cnt.fill(0); sr.fill(0); sg.fill(0); sb.fill(0);
        let n = 0;
        for (let y = y0; y < y1; y += step) {
          for (let x = x0; x < x1; x += step) {
            const p = (y * w + x) * 3;
            const r = rgb[p], g = rgb[p + 1], b = rgb[p + 2];
            const bin = clamp(((0.299 * r + 0.587 * g + 0.114 * b) / 8) | 0, 0, 31);
            cnt[bin]++; sr[bin] += r; sg[bin] += g; sb[bin] += b; n++;
          }
        }
        const target = Math.max(1, Math.floor(n * pct));
        let cum = 0, selBin = 31;
        for (let k = 0; k < 32; k++) {
          cum += cnt[k];
          if (cum >= target) { selBin = k; break; }
        }
        let rr = 0, gg = 0, bb = 0, cc = 0;
        // Average around the selected quantile bin if sparse
        for (let k = Math.max(0, selBin - 1); k <= Math.min(31, selBin + 1); k++) {
          if (k === selBin || cnt[selBin] < 4) { rr += sr[k]; gg += sg[k]; bb += sb[k]; cc += cnt[k]; }
        }
        const o = (gy * gw + gx) * 3;
        raw[o] = Math.max(18, cc ? rr / cc : 200);
        raw[o + 1] = Math.max(18, cc ? gg / cc : 200);
        raw[o + 2] = Math.max(18, cc ? bb / cc : 200);
      }
    }

    // 3x3 smooth across grid cells to eliminate block steps
    const grid = new Float32Array(gw * gh * 3);
    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        let rr = 0, gg = 0, bb = 0, wt = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = clamp(gy + dy, 0, gh - 1);
          for (let dx = -1; dx <= 1; dx++) {
            const xx = clamp(gx + dx, 0, gw - 1);
            const wt0 = (dx === 0 ? 2 : 1) * (dy === 0 ? 2 : 1);
            const o = (yy * gw + xx) * 3;
            rr += raw[o] * wt0; gg += raw[o + 1] * wt0; bb += raw[o + 2] * wt0; wt += wt0;
          }
        }
        const o = (gy * gw + gx) * 3;
        grid[o] = rr / wt; grid[o + 1] = gg / wt; grid[o + 2] = bb / wt;
      }
    }

    return {
      gw, gh, cs, grid,
      at(x, y) {
        const fx = clamp(x / cs - 0.5, 0, gw - 1);
        const fy = clamp(y / cs - 0.5, 0, gh - 1);
        const x0 = fx | 0, y0 = fy | 0;
        const x1 = Math.min(gw - 1, x0 + 1), y1 = Math.min(gh - 1, y0 + 1);
        const tx = fx - x0, ty = fy - y0;
        const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
        const i00 = (y0 * gw + x0) * 3, i10 = (y0 * gw + x1) * 3, i01 = (y1 * gw + x0) * 3, i11 = (y1 * gw + x1) * 3;
        return [
          grid[i00] * w00 + grid[i10] * w10 + grid[i01] * w01 + grid[i11] * w11,
          grid[i00 + 1] * w00 + grid[i10 + 1] * w10 + grid[i01 + 1] * w01 + grid[i11 + 1] * w11,
          grid[i00 + 2] * w00 + grid[i10 + 2] * w10 + grid[i01 + 2] * w01 + grid[i11 + 2] * w11
        ];
      }
    };
  }

  function homog(src, dst) {
    const A = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = src[i], [u, v] = dst[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
    }
    for (let c = 0; c < 8; c++) {
      let p = c;
      for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      [A[c], A[p]] = [A[p], A[c]];
      for (let r = 0; r < 8; r++) {
        if (r === c) continue;
        const f = A[r][c] / A[c][c];
        for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k];
      }
    }
    return A.map((r, i) => r[8] / r[i]);
  }

  const mapPt = (H, x, y) => {
    const z = H[6] * x + H[7] * y + 1;
    return [(H[0] * x + H[1] * y + H[2]) / z, (H[3] * x + H[4] * y + H[5]) / z];
  };

  function sampleGray(gray, w, h, x, y) {
    x = clamp(x, 0, w - 2); y = clamp(y, 0, h - 2);
    const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * w + x0;
    return gray[i] * (1 - fx) * (1 - fy) + gray[i + 1] * fx * (1 - fy) +
           gray[i + w] * (1 - fx) * fy + gray[i + w + 1] * fx * fy;
  }

  function orderCW(c) {
    let area2 = 0;
    for (let i = 0; i < 4; i++) {
      const a = c[i], b = c[(i + 1) % 4];
      area2 += a[0] * b[1] - b[0] * a[1];
    }
    return area2 >= 0 ? c : [c[0], c[3], c[2], c[1]];
  }

  function fitLine(pts) {
    const fitOnce = (arr) => {
      const n = arr.length;
      if (n < 4) return null;
      let mx = 0, my = 0;
      for (const p of arr) { mx += p[0]; my += p[1]; }
      mx /= n; my /= n;
      let cxx = 0, cxy = 0, cyy = 0;
      for (const p of arr) {
        const dx = p[0] - mx, dy = p[1] - my;
        cxx += dx * dx; cxy += dx * dy; cyy += dy * dy;
      }
      const tr = cxx + cyy;
      const det = cxx * cyy - cxy * cxy;
      const disc = Math.sqrt(Math.max(0, tr * tr * 0.25 - det));
      const lmin = tr * 0.5 - disc;
      // Normal vector corresponds to smallest eigenvalue
      let nx = cxy, ny = lmin - cxx;
      if (Math.abs(nx) + Math.abs(ny) < 1e-8) { nx = lmin - cyy; ny = cxy; }
      const len = Math.hypot(nx, ny);
      if (len < 1e-8) return null;
      nx /= len; ny /= len;
      return [nx, ny, -(nx * mx + ny * my)];
    };
    let line = fitOnce(pts);
    if (!line) return null;
    const inliers = pts.filter(p => Math.abs(line[0] * p[0] + line[1] * p[1] + line[2]) <= 3.5);
    if (inliers.length >= 8 && inliers.length < pts.length) {
      const refined = fitOnce(inliers);
      if (refined) line = refined;
    }
    return line;
  }

  function intersectLines(L1, L2) {
    if (!L1 || !L2) return null;
    const det = L1[0] * L2[1] - L2[0] * L1[1];
    if (Math.abs(det) < 1e-6) return null;
    return [
      (L1[1] * L2[2] - L2[1] * L1[2]) / det,
      (L2[0] * L1[2] - L1[0] * L2[2]) / det
    ];
  }

  function refineCornersFromPoints(pts, rough, w, h) {
    if (pts.length < 40) return rough;
    const lines = [];
    for (let e = 0; e < 4; e++) {
      const a = rough[e], b = rough[(e + 1) % 4];
      const vx = b[0] - a[0], vy = b[1] - a[1];
      const len = Math.hypot(vx, vy);
      if (len < 20) { lines.push(null); continue; }
      const ux = vx / len, uy = vy / len;
      const band = Math.max(8, 0.028 * len);
      const edgePts = [];
      for (const p of pts) {
        const dx = p[0] - a[0], dy = p[1] - a[1];
        const t = (dx * ux + dy * uy) / len;
        if (t < 0.08 || t > 0.92) continue;
        const perp = Math.abs(dx * uy - dy * ux);
        if (perp <= band) edgePts.push(p);
      }
      lines.push(fitLine(edgePts));
    }
    const out = rough.map(p => [p[0], p[1]]);
    const maxShift = 0.07 * Math.min(w, h);
    for (let i = 0; i < 4; i++) {
      const inter = intersectLines(lines[(i + 3) % 4], lines[i]);
      if (inter && dist(inter, rough[i]) <= maxShift &&
          inter[0] >= -0.04 * w && inter[0] <= 1.04 * w &&
          inter[1] >= -0.04 * h && inter[1] <= 1.04 * h) {
        out[i] = inter;
      }
    }
    return out;
  }

  function qrScore(gray, w, h, Hm) {
    const vals = new Float32Array(144);
    let idx = 0;
    const x0 = FR.w * 0.86, x1 = FR.w * 0.97, y0 = FR.h * 0.02, y1 = FR.h * 0.09;
    for (let a = 0; a < 12; a++) {
      const sx = x0 + (x1 - x0) * a / 11;
      for (let b = 0; b < 12; b++) {
        const [u, v] = mapPt(Hm, sx, y0 + (y1 - y0) * b / 11);
        vals[idx++] = sampleGray(gray, w, h, u, v);
      }
    }
    const sorted = Float32Array.from(vals).sort();
    const p90 = sorted[129]; // 90th percentile = local white paper brightness in that corner
    if (p90 < 12) return 0;
    const thresh = p90 * 0.62;
    let dark = 0;
    for (let i = 0; i < 144; i++) {
      if (vals[i] < thresh && p90 - vals[i] > 7) dark++;
    }
    return dark / 144;
  }

  function validateAndOrient(gray, w, h, rawCorners, requireQR) {
    const c = orderCW(rawCorners);
    // Must be strictly convex
    for (let i = 0; i < 4; i++) {
      const a = c[i], b = c[(i + 1) % 4], d = c[(i + 2) % 4];
      const cross = (b[0] - a[0]) * (d[1] - b[1]) - (b[1] - a[1]) * (d[0] - b[0]);
      if (cross <= 0) return null;
    }
    const s0 = dist(c[0], c[1]), s1 = dist(c[1], c[2]), s2 = dist(c[2], c[3]), s3 = dist(c[3], c[0]);
    if (Math.min(s0, s1, s2, s3) < 0.15 * Math.min(w, h)) return null;
    if (Math.max(s0 / s2, s2 / s0) > 2.3 || Math.max(s1 / s3, s3 / s1) > 2.3) return null;

    const avgW = (s0 + s2) * 0.5, avgH = (s1 + s3) * 0.5;
    const ratio = Math.min(avgW, avgH) / Math.max(avgW, avgH);
    if (ratio < 0.40 || ratio > 0.92) return null;

    const can = [[0, 0], [FR.w, 0], [FR.w, FR.h], [0, FR.h]];
    const pairs = avgW <= avgH
      ? [{ c: [c[0], c[1], c[2], c[3]], rot: 0 }, { c: [c[2], c[3], c[0], c[1]], rot: 180 }]
      : [{ c: [c[3], c[0], c[1], c[2]], rot: 90 }, { c: [c[1], c[2], c[3], c[0]], rot: 270 }];

    const sc0 = qrScore(gray, w, h, homog(can, pairs[0].c));
    const sc1 = qrScore(gray, w, h, homog(can, pairs[1].c));
    const winner = sc1 > sc0 ? pairs[1] : pairs[0];
    const bestScore = Math.max(sc0, sc1), otherScore = Math.min(sc0, sc1);

    if (requireQR && (bestScore < 0.18 || bestScore - otherScore < 0.05)) return null;
    return { corners: winner.c, rotDeg: winner.rot, flipped: winner.rot === 180, score: bestScore };
  }

  function dilateMask(m, w, h, rad) {
    const out = new Uint8Array(w * h);
    for (let y = rad; y < h - rad; y++) {
      for (let x = rad; x < w - rad; x++) {
        const i = y * w + x;
        if (m[i]) { out[i] = 1; continue; }
        let hit = 0;
        for (let dy = -rad; dy <= rad && !hit; dy++) {
          const row = (y + dy) * w;
          for (let dx = -rad; dx <= rad; dx++) {
            if (m[row + x + dx]) { hit = 1; break; }
          }
        }
        if (hit) out[i] = 1;
      }
    }
    return out;
  }

  function extractQuadsFromMask(mask, w, h, minFrac, maxFill) {
    const seen = new Uint8Array(w * h), q = new Int32Array(w * h);
    const cands = [];
    for (let s = 0; s < w * h; s++) {
      if (!mask[s] || seen[s]) continue;
      let a = 0, x0 = w, x1 = 0, y0 = h, y1 = 0, qh = 0, qt = 0;
      const c = [null, null, null, null], v = [1e9, -1e9, -1e9, 1e9];
      q[qt++] = s; seen[s] = 1;
      while (qh < qt) {
        const i = q[qh++], x = i % w, y = (i / w) | 0;
        a++;
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
        const sxy = x + y, dxy = x - y;
        if (sxy < v[0]) { v[0] = sxy; c[0] = [x, y]; }
        if (dxy > v[1]) { v[1] = dxy; c[1] = [x, y]; }
        if (sxy > v[2]) { v[2] = sxy; c[2] = [x, y]; }
        if (dxy < v[3]) { v[3] = dxy; c[3] = [x, y]; }
        const n0 = i - 1, n1 = i + 1, n2 = i - w, n3 = i + w;
        if (x > 0 && mask[n0] && !seen[n0]) { seen[n0] = 1; q[qt++] = n0; }
        if (x < w - 1 && mask[n1] && !seen[n1]) { seen[n1] = 1; q[qt++] = n1; }
        if (y > 0 && mask[n2] && !seen[n2]) { seen[n2] = 1; q[qt++] = n2; }
        if (y < h - 1 && mask[n3] && !seen[n3]) { seen[n3] = 1; q[qt++] = n3; }
      }
      const ar = (x1 - x0) * (y1 - y0);
      if (ar >= minFrac * w * h && a < maxFill * ar && c[0]) {
        const pts = [], step = Math.max(1, (qt / 2000) | 0);
        for (let k = 0; k < qt; k += step) {
          const idx = q[k];
          pts.push([idx % w, (idx / w) | 0]);
        }
        cands.push({ c, ar, pts });
      }
    }
    cands.sort((a, b) => b.ar - a.ar);
    return cands;
  }

  /**
   * Fallback for B&W photocopies or heavily broken borders: segment the bright paper sheet,
   * then locate the printed border inset ~2-7% inside each paper edge.
   */
  function fallbackPaperQuad(gy, w, h) {
    const hist = new Int32Array(64);
    let total = 0;
    for (let y = 0; y < h; y += 2) {
      for (let x = 0; x < w; x += 2) {
        hist[clamp((gy[y * w + x] / 4) | 0, 0, 63)]++;
        total++;
      }
    }
    let sumAll = 0;
    for (let i = 0; i < 64; i++) sumAll += i * hist[i];
    let sumB = 0, wB = 0, maxVar = 0, bestTh = 128, bestSep = 0;
    for (let i = 0; i < 63; i++) {
      wB += hist[i];
      if (!wB) continue;
      const wF = total - wB;
      if (!wF) break;
      sumB += i * hist[i];
      const mB = sumB / wB, mF = (sumAll - sumB) / wF;
      const v = wB * wF * (mB - mF) * (mB - mF);
      if (v > maxVar) { maxVar = v; bestTh = (i + 0.5) * 4; bestSep = (mF - mB) * 4; }
    }
    if (bestSep < 14) return null;

    const mask = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) if (gy[i] >= bestTh) mask[i] = 1;

    const seen = new Uint8Array(w * h), q = new Int32Array(w * h);
    let best = null, bestA = 0;
    for (let s = 0; s < w * h; s++) {
      if (!mask[s] || seen[s]) continue;
      let a = 0, x0 = w, x1 = 0, y0 = h, y1 = 0, qh = 0, qt = 0;
      const c = [null, null, null, null], v = [1e9, -1e9, -1e9, 1e9];
      q[qt++] = s; seen[s] = 1;
      while (qh < qt) {
        const i = q[qh++], x = i % w, y = (i / w) | 0;
        a++;
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
        const sxy = x + y, dxy = x - y;
        if (sxy < v[0]) { v[0] = sxy; c[0] = [x, y]; }
        if (dxy > v[1]) { v[1] = dxy; c[1] = [x, y]; }
        if (sxy > v[2]) { v[2] = sxy; c[2] = [x, y]; }
        if (dxy < v[3]) { v[3] = dxy; c[3] = [x, y]; }
        const n0 = i - 1, n1 = i + 1, n2 = i - w, n3 = i + w;
        if (x > 0 && mask[n0] && !seen[n0]) { seen[n0] = 1; q[qt++] = n0; }
        if (x < w - 1 && mask[n1] && !seen[n1]) { seen[n1] = 1; q[qt++] = n1; }
        if (y > 0 && mask[n2] && !seen[n2]) { seen[n2] = 1; q[qt++] = n2; }
        if (y < h - 1 && mask[n3] && !seen[n3]) { seen[n3] = 1; q[qt++] = n3; }
      }
      if (a >= 0.08 * w * h && a <= 0.90 * w * h && a > bestA) {
        bestA = a; best = { c, x0, x1, y0, y1, pixels: q.slice(0, qt) };
      }
    }
    if (!best) return null;

    // Collect pure outer perimeter pixels of the winning paper blob (ignoring interior holes like text/QR)
    const paperMask = new Uint8Array(w * h);
    for (let k = 0; k < best.pixels.length; k++) paperMask[best.pixels[k]] = 1;
    const bpts = [];
    const rStep = Math.max(1, ((best.y1 - best.y0) / 180) | 0);
    for (let y = best.y0; y <= best.y1; y += rStep) {
      const row = y * w;
      for (let x = best.x0; x <= best.x1; x++) if (paperMask[row + x]) { bpts.push([x, y]); break; }
      for (let x = best.x1; x >= best.x0; x--) if (paperMask[row + x]) { bpts.push([x, y]); break; }
    }
    const cStep = Math.max(1, ((best.x1 - best.x0) / 180) | 0);
    for (let x = best.x0; x <= best.x1; x += cStep) {
      for (let y = best.y0; y <= best.y1; y++) if (paperMask[y * w + x]) { bpts.push([x, y]); break; }
      for (let y = best.y1; y >= best.y0; y--) if (paperMask[y * w + x]) { bpts.push([x, y]); break; }
    }
    const paperC = orderCW(refineCornersFromPoints(bpts, best.c, w, h));

    // Find the printed dark frame lines inside 1.2%..7.5% from each paper edge
    const s0 = dist(paperC[0], paperC[1]), s1 = dist(paperC[1], paperC[2]);
    const isPortrait = s0 <= s1;
    const innerLines = [];
    for (let e = 0; e < 4; e++) {
      const a = paperC[e], b = paperC[(e + 1) % 4];
      const vx = b[0] - a[0], vy = b[1] - a[1], len = Math.hypot(vx, vy);
      if (len < 30) { innerLines.push(null); continue; }
      // Inward normal for CW polygon: (-vy, vx) / len
      const nx = -vy / len, ny = vx / len;
      const opp = paperC[(e + 2) % 4];
      const span = Math.abs((opp[0] - a[0]) * nx + (opp[1] - a[1]) * ny);
      const dMin = span * 0.018, dMax = span * 0.056;
      const samples = [];
      for (let t = 0.06; t <= 0.94; t += 0.015) {
        const bx = a[0] + vx * t, by = a[1] + vy * t;
        const marginG = (
          sampleGray(gy, w, h, bx + nx * span * 0.006, by + ny * span * 0.006) +
          sampleGray(gy, w, h, bx + nx * span * 0.009, by + ny * span * 0.009) +
          sampleGray(gy, w, h, bx + nx * span * 0.012, by + ny * span * 0.012)
        ) / 3;
        const dropThresh = marginG - Math.max(5, marginG * 0.06);
        const prof = [];
        for (let d = dMin; d <= dMax; d += 0.8) {
          prof.push({ d, v: sampleGray(gy, w, h, bx + nx * d, by + ny * d) });
        }
        // Smooth 1D profile along ray so pixel noise never hides the border trough
        for (let k = 1; k < prof.length - 1; k++) {
          const sm0 = (prof[k - 1].v + 2 * prof[k].v + prof[k + 1].v) * 0.25;
          const smL = k > 1 ? (prof[k - 2].v + 2 * prof[k - 1].v + prof[k].v) * 0.25 : marginG;
          const smR = k < prof.length - 2 ? (prof[k].v + 2 * prof[k + 1].v + prof[k + 2].v) * 0.25 : marginG;
          if (sm0 < dropThresh && sm0 <= smL && sm0 <= smR) {
            samples.push({ t, d: prof[k].d, pt: [bx + nx * prof[k].d, by + ny * prof[k].d] });
          }
        }
      }
      // Pick the continuous border line depth (most rays within +-2.5px AND spanning across the edge)
      let bestHits = [];
      for (const s of samples) {
        const near = samples.filter(u => Math.abs(u.d - s.d) <= 2.5);
        if (near.length > bestHits.length) bestHits = near;
      }
      let tMin = 1, tMax = 0;
      for (const u of bestHits) { if (u.t < tMin) tMin = u.t; if (u.t > tMax) tMax = u.t; }
      const linePts = (bestHits.length >= 16 && tMax - tMin >= 0.45) ? bestHits.map(s => s.pt) : [];
      if (linePts.length >= 16) innerLines.push(fitLine(linePts));
      else {
        // Canonical fallback offset: 37/844 on horizontal edges, 33/1184 on vertical edges
        const isHorizEdge = (e % 2 === 0);
        const frac = (isPortrait ? isHorizEdge : !isHorizEdge) ? (33 / 1184) : (37 / 844);
        const p1 = [a[0] + nx * span * frac, a[1] + ny * span * frac];
        const p2 = [b[0] + nx * span * frac, b[1] + ny * span * frac];
        innerLines.push(fitLine([p1, [(p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5], p2, [p1[0] * 0.25 + p2[0] * 0.75, p1[1] * 0.25 + p2[1] * 0.75]]));
      }
    }
    const inner = [];
    for (let i = 0; i < 4; i++) {
      const pt = intersectLines(innerLines[(i + 3) % 4], innerLines[i]);
      if (!pt) return null;
      inner.push(pt);
    }
    return validateAndOrient(gy, w, h, inner, true);
  }

  function findSheet(d, w, h) {
    const { sm, gy } = blurRgbaToRgbGray(d, w, h);
    const cs = Math.max(20, Math.round(Math.min(w, h) / 22));
    const pg = buildPaperGrid(sm, w, h, cs, 0.88, 2);

    const m = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x, p = i * 3;
        const r = sm[p], g = sm[p + 1], b = sm[p + 2], luma = gy[i];
        // Classic daylight magenta OR local-white-balanced magenta (works in dim / warm / shaded light)
        if (r - g >= 7 && b - g >= 2 && luma > 28 && luma < 238) {
          m[i] = 1;
          continue;
        }
        if (luma > 10 && luma < 245) {
          const [Pr, Pg, Pb] = pg.at(x, y);
          const rn = r / Pr, gn = g / Pg, bn = b / Pb;
          if (rn - gn >= 0.042 && bn - gn >= -0.015 && (rn + bn - 2 * gn) >= 0.075 && gn < 0.94) {
            m[i] = 1;
          }
        }
      }
    }

    for (const rad of [1, 2]) {
      const mask = dilateMask(m, w, h, rad);
      const cands = extractQuadsFromMask(mask, w, h, 0.07, rad === 1 ? 0.34 : 0.44);
      for (let k = 0; k < Math.min(3, cands.length); k++) {
        const cand = cands[k];
        const refined = refineCornersFromPoints(cand.pts, cand.c, w, h);
        const res = validateAndOrient(gy, w, h, refined, cands.length > 1 || cand.ar < 0.14 * w * h);
        if (res) return { ...res, gy, sm, pg };
      }
    }

    const fb = fallbackPaperQuad(gy, w, h);
    if (fb) return { ...fb, gy, sm, pg };
    return null;
  }

  function frame(d, w, h) {
    const res = findSheet(d, w, h);
    return res ? res.corners : null;
  }

  function warpCanonical(d, w, h, corners) {
    const W = FR.w, H = FR.h;
    const Hm = homog([[0, 0], [W, 0], [W, H], [0, H]], corners);
    const out = new Uint8Array(W * H * 3);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const [u, v] = mapPt(Hm, x, y);
        const sx = clamp(u, 0, w - 2), sy = clamp(v, 0, h - 2);
        const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0;
        const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
        const p00 = (y0 * w + x0) * 4, p10 = p00 + 4, p01 = p00 + w * 4, p11 = p01 + 4;
        const o = (y * W + x) * 3;
        out[o] = (d[p00] * w00 + d[p10] * w10 + d[p01] * w01 + d[p11] * w11) | 0;
        out[o + 1] = (d[p00 + 1] * w00 + d[p10 + 1] * w10 + d[p01 + 1] * w01 + d[p11 + 1] * w11) | 0;
        out[o + 2] = (d[p00 + 2] * w00 + d[p10 + 2] * w10 + d[p01 + 2] * w01 + d[p11 + 2] * w11) | 0;
      }
    }
    return { warp: out, Hm };
  }

  function analyze(d, w, h, nq) {
    const found = findSheet(d, w, h);
    if (!found) {
      return { error: 'Sheet border not found. Fit the whole sheet border in frame on a plain background.' };
    }
    const { corners, flipped, rotDeg } = found;
    const W = FR.w, H = FR.h;
    const { warp, Hm } = warpCanonical(d, w, h, corners);

    // Smooth before local paper estimation so low-light sensor noise does not inflate paper baseline
    const smoothWarp = blurRgb3x3(warp, W, H);
    const bg = buildPaperGrid(smoothWarp, W, H, 28, 0.75, 2);

    let sumPaper = 0;
    for (let i = 0; i < bg.grid.length; i += 3) {
      sumPaper += 0.299 * bg.grid[i] + 0.587 * bg.grid[i + 1] + 0.114 * bg.grid[i + 2];
    }
    const avgPaper = sumPaper / (bg.grid.length / 3);
    const lowLight = avgPaper < 125;

    // Ink channel: local-paper-normalized red+green weighted response.
    // Printed magenta circles have high R (~paper) while blue pen, black pen, and pencil drop sharply.
    const ink = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x, p = i * 3;
        const [Pr, Pg, Pb] = bg.at(x, y);
        const rn = warp[p] / Pr, gn = warp[p + 1] / Pg, bn = warp[p + 2] / Pb;
        const rg = 0.60 * rn + 0.30 * gn + 0.10 * bn;
        const grn = 0.25 * rn + 0.55 * gn + 0.20 * bn;
        ink[i] = clamp(Math.min(rg, grn * 1.12), 0, 1.15);
      }
    }

    const val = [], pos = [], canPos = [];
    for (let q = 0; q < nq; q++) {
      const b = (q / 30) | 0, r = q % 30, vr = [], pr = [], cr = [];
      for (let k = 0; k < 4; k++) {
        const cx = XA[b] + DX * k, cy = YS[r];
        let t = 0;
        for (const [dx, dy] of PTS) {
          t += sampleGray(ink, W, H, cx + dx, cy + dy);
        }
        vr.push(t / PTS.length);
        pr.push(mapPt(Hm, cx, cy));
        cr.push([cx, cy]);
      }
      val.push(vr);
      pos.push(pr);
      canPos.push(cr);
    }

    const sel = [];
    let nm = 0;
    for (let q = 0; q < nq; q++) {
      const g0 = Math.floor((q % 30) / 5) * 5 + ((q / 30) | 0) * 30;
      const all = [];
      for (let r = g0; r < Math.min(g0 + 5, nq); r++) all.push(...val[r]);
      all.sort((a, b) => a - b);
      const paper = all[all.length >> 1];
      const m = [];
      val[q].forEach((v, k) => {
        if (v < 0.80 * paper && paper - v > 0.13) m.push(L[k]);
      });
      sel.push(m.join(''));
      nm += m.length;
    }

    const warn = nm > nq * 1.4
      ? 'Many marks detected: lighting or alignment may be uneven. Check the Deep Color view or retake.'
      : '';
    return { sel, pos, canPos, corners, flipped, rotDeg, lowLight, avgPaper, warn, val };
  }

  /**
   * Produces a straightened 769x1114 RGBA buffer enhanced for low light and low vision:
   * - 'deep': crisp white paper, clean shadows, deep rich ink & border colors
   * - 'ink': ultra-high-contrast view converting dark marks into deepest indigo-black while softening empty print
   */
  function enhance(d, w, h, corners, mode = 'deep') {
    const W = FR.w, H = FR.h;
    const { warp } = warpCanonical(d, w, h, corners);
    const smoothWarp = blurRgb3x3(warp, W, H);
    const bg = buildPaperGrid(smoothWarp, W, H, 28, 0.75, 2);
    const out = new Uint8ClampedArray(W * H * 4);

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x, p = i * 3, q = i * 4;
        const [Pr, Pg, Pb] = bg.at(x, y);
        const rn = warp[p] / Pr, gn = warp[p + 1] / Pg, bn = warp[p + 2] / Pb;

        if (mode === 'ink') {
          const ink = clamp(0.60 * rn + 0.30 * gn + 0.10 * bn, 0, 1.15);
          const lum = clamp(0.299 * rn + 0.587 * gn + 0.114 * bn, 0, 1.15);
          if (ink >= 0.80 && lum >= 0.78) {
            // Clean white paper; slightly soften magenta circle rims so marked ink pops clearly
            const t = clamp((ink - 0.78) / 0.16, 0, 1);
            const gVal = Math.round(180 + t * 75);
            out[q] = gVal; out[q + 1] = gVal; out[q + 2] = Math.min(255, gVal + 4); out[q + 3] = 255;
          } else {
            // Deepest indigo/black for any pen/pencil mark or dark printed text/QR
            const s = clamp((0.80 - Math.min(ink, lum)) / 0.42, 0, 1);
            const deep = Math.pow(s, 0.75);
            out[q] = Math.round((1 - deep) * 185 + deep * 10);
            out[q + 1] = Math.round((1 - deep) * 185 + deep * 14);
            out[q + 2] = Math.round((1 - deep) * 205 + deep * 95);
            out[q + 3] = 255;
          }
        } else {
          // 'deep' Magic-Color scan: shadow-free bright white paper + deepened vivid inks
          const lum = Math.max(1e-4, 0.299 * rn + 0.587 * gn + 0.114 * bn);
          if (lum >= 0.89) {
            out[q] = 255; out[q + 1] = 255; out[q + 2] = 255; out[q + 3] = 255;
          } else {
            const t = Math.pow(clamp((lum - 0.16) / (0.89 - 0.16), 0, 1), 1.45);
            const targetLum = t * 255;
            const scale = targetLum / lum;
            // Boost chroma slightly so blue ink & magenta frame read richly
            const mr = rn * scale, mg = gn * scale, mb = bn * scale;
            const avg = (mr + mg + mb) / 3;
            out[q] = clamp(Math.round(avg + (mr - avg) * 1.25), 0, 255);
            out[q + 1] = clamp(Math.round(avg + (mg - avg) * 1.25), 0, 255);
            out[q + 2] = clamp(Math.round(avg + (mb - avg) * 1.25), 0, 255);
            out[q + 3] = 255;
          }
        }
      }
    }
    return { data: out, width: W, height: H };
  }

  return { analyze, frame, enhance, FR, XA, DX, YS };
})();
if (typeof module !== 'undefined') module.exports = OMR;
