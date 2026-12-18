'use strict';
// A small QR code reader, written for Flick (no dependencies): finds a QR code in a camera frame and returns its text.
// Made for what Flick scans: a code on a screen (the PC's or another phone's pairing code), byte, alphanumeric or
// numeric mode, any version. Steps: grey, local threshold, the three finder patterns, the alignment pattern (version 2+)
// for the perspective, the grid sampled, format and version read, the mask taken off, the blocks put back together and
// corrected (Reed-Solomon), the text read. QRScan.decode(imageData) -> string or null. Used by the phone app's scanner,
// and in node by the tests (module.exports).
(function (root) {
  // ---------------------------------------------------------------- tables (ISO/IEC 18004)
  const ECC_PER_BLOCK = [
    [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
    [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  ];
  const NUM_BLOCKS = [
    [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
    [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
    [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
    [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
  ];
  // the format's two error-correction bits, in the order of the tables' rows (L, M, Q, H)
  const ECL_OF_BITS = [1, 0, 3, 2];
  function rawModules(ver) {
    let r = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      const na = Math.floor(ver / 7) + 2;
      r -= (25 * na - 10) * na - 55;
      if (ver >= 7) r -= 36;
    }
    return r;
  }
  function alignPositions(ver) {
    if (ver === 1) return [];
    const n = Math.floor(ver / 7) + 2, size = ver * 4 + 17;
    const step = ver === 32 ? 26 : Math.ceil((size - 13) / (n * 2 - 2)) * 2;
    const out = [6];
    for (let p = size - 7; out.length < n; p -= step) out.splice(1, 0, p);
    return out;
  }

  // ---------------------------------------------------------------- GF(256), polynomial 0x11D
  const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
  (function () { let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; } for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]; })();
  const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
  const div = (a, b) => (a ? EXP[(LOG[a] + 255 - LOG[b]) % 255] : 0);
  // polynomials as arrays, lowest degree first
  function polyEval(p, x) { let y = 0; for (let i = p.length - 1; i >= 0; i--) y = mul(y, x) ^ p[i]; return y; }

  // Corrects one block in place (codewords: highest degree first, nsym of them for correction). False if it can't.
  function rsCorrect(cw, nsym) {
    const n = cw.length;
    const S = new Array(nsym);
    let bad = false;
    for (let j = 0; j < nsym; j++) {
      let y = 0;
      const a = EXP[j];
      for (let i = 0; i < n; i++) y = mul(y, a) ^ cw[i];
      S[j] = y;
      if (y) bad = true;
    }
    if (!bad) return true;
    // Berlekamp-Massey: the error locator
    let C = [1], B = [1], L = 0, m = 1, b = 1;
    for (let k = 0; k < nsym; k++) {
      let d = S[k];
      for (let i = 1; i <= L; i++) d ^= mul(C[i] || 0, S[k - i]);
      if (d === 0) { m++; continue; }
      const T = C.slice();
      const coef = div(d, b);
      const need = B.length + m;
      while (C.length < need) C.push(0);
      for (let i = 0; i < B.length; i++) C[i + m] ^= mul(coef, B[i]);
      if (2 * L <= k) { L = k + 1 - L; B = T; b = d; m = 1; } else m++;
    }
    while (C.length > L + 1) C.pop();
    if (L === 0 || L * 2 > nsym) return false;
    // Chien search: positions (as powers: the codeword at index n-1-p has degree p)
    const pos = [];
    for (let p = 0; p < n; p++) if (polyEval(C, EXP[(255 - p) % 255]) === 0) pos.push(p);
    if (pos.length !== L) return false;
    // Forney (first root alpha^0): e = X * Omega(X^-1) / Lambda'(X^-1)
    const Om = new Array(nsym).fill(0);
    for (let i = 0; i < nsym; i++) for (let j = 0; j < C.length && i + j < nsym; j++) Om[i + j] ^= mul(S[i], C[j]);
    const dC = [];
    for (let i = 1; i < C.length; i++) dC.push(i & 1 ? C[i] : 0);
    for (const p of pos) {
      const X = EXP[p], Xi = EXP[(255 - p) % 255];
      const den = polyEval(dC, Xi);
      if (!den) return false;
      cw[n - 1 - p] ^= mul(X, div(polyEval(Om, Xi), den));
    }
    for (let j = 0; j < nsym; j++) {           // (checked: a wrong correction says so here)
      let y = 0;
      const a = EXP[j];
      for (let i = 0; i < n; i++) y = mul(y, a) ^ cw[i];
      if (y) return false;
    }
    return true;
  }

  // ---------------------------------------------------------------- the image
  // grey (0..255) of an RGBA frame, made smaller first when it's big (a QR code on a screen needs few pixels)
  function grey(img, maxSide) {
    const sc = Math.max(1, Math.max(img.width, img.height) / maxSide);
    const w = Math.floor(img.width / sc), h = Math.floor(img.height / sc);
    const g = new Uint8Array(w * h), d = img.data;
    for (let y = 0; y < h; y++) {
      const sy = Math.floor(y * sc) * img.width;
      for (let x = 0; x < w; x++) {
        const i = (sy + Math.floor(x * sc)) * 4;
        g[y * w + x] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
      }
    }
    return { w, h, g };
  }
  // black (1) and white (0): each pixel against the average around it (8x8 blocks, 5x5 of them), so uneven light and a
  // screen's glare still read
  function threshold(im) {
    const { w, h, g } = im, B = 8;
    const bw = Math.ceil(w / B), bh = Math.ceil(h / B);
    const avg = new Float32Array(bw * bh);
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
      let s = 0, n = 0, mn = 255, mx = 0;
      for (let y = by * B; y < Math.min(h, by * B + B); y++) for (let x = bx * B; x < Math.min(w, bx * B + B); x++) {
        const v = g[y * w + x]; s += v; n++; if (v < mn) mn = v; if (v > mx) mx = v;
      }
      // a flat block (all one colour) takes half its lowest: a flat white area stays white, a flat dark one dark
      avg[by * bw + bx] = mx - mn > 24 ? s / n : mn / 2;
    }
    const bits = new Uint8Array(w * h);
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
      let s = 0, n = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const yy = by + dy, xx = bx + dx;
        if (yy >= 0 && yy < bh && xx >= 0 && xx < bw) { s += avg[yy * bw + xx]; n++; }
      }
      const t = s / n;
      for (let y = by * B; y < Math.min(h, by * B + B); y++) for (let x = bx * B; x < Math.min(w, bx * B + B); x++) bits[y * w + x] = g[y * w + x] < t ? 1 : 0;
    }
    return { w, h, bits };
  }

  // ---------------------------------------------------------------- finder patterns (1:1:3:1:1)
  function ratioOk(c) {
    const tot = c[0] + c[1] + c[2] + c[3] + c[4];
    if (tot < 7) return false;
    const m = tot / 7, v = m * 0.7;
    return Math.abs(m - c[0]) < v && Math.abs(m - c[1]) < v && Math.abs(3 * m - c[2]) < 3 * v && Math.abs(m - c[3]) < v && Math.abs(m - c[4]) < v;
  }
  // the runs through (x, y) along (dx, dy): the centre's offset and the pattern's size, or null
  function crossCheck(bm, x, y, dx, dy, maxRun) {
    const { w, h, bits } = bm;
    const at = (i) => { const xx = Math.round(x + dx * i), yy = Math.round(y + dy * i); return xx >= 0 && yy >= 0 && xx < w && yy < h ? bits[yy * w + xx] : -1; };
    if (at(0) !== 1) return null;
    const c = [0, 0, 0, 0, 0];
    let i = 0;
    while (at(i) === 1) { c[2]++; i--; if (c[2] > maxRun * 3) return null; }
    while (at(i) === 0) { c[1]++; i--; if (c[1] > maxRun) return null; }
    while (at(i) === 1) { c[0]++; i--; if (c[0] > maxRun) return null; }
    const start = i + 1;
    i = 1;
    while (at(i) === 1) { c[2]++; i++; if (c[2] > maxRun * 3) return null; }
    while (at(i) === 0) { c[3]++; i++; if (c[3] > maxRun) return null; }
    while (at(i) === 1) { c[4]++; i++; if (c[4] > maxRun) return null; }
    if (!c[0] || !c[1] || !c[3] || !c[4] || !ratioOk(c)) return null;
    const end = i - 1;
    // the centre: the middle of the middle run
    const midStart = start + c[0] + c[1], mid = midStart + c[2] / 2 - 0.5;
    return { off: mid, size: end - start + 1 };
  }
  function findFinders(bm) {
    const { w, h, bits } = bm;
    const cands = [];
    for (let y = 0; y < h; y += 1) {
      const c = [0, 0, 0, 0, 0];
      let st = 0;
      for (let x = 0; x <= w; x++) {
        const b = x < w ? bits[y * w + x] : 0;
        if (b === 1) {
          if (st === 1 || st === 3) st++;
          c[st]++;
        } else {
          if (st === 0 || st === 2 || st === 4) {
            if (st === 4 && ratioOk(c)) {
              const tot = c[0] + c[1] + c[2] + c[3] + c[4];
              const cx = x - c[4] - c[3] - c[2] / 2 - 0.5;
              const v = crossCheck(bm, cx, y, 0, 1, tot);
              if (v) {
                const cy = y + v.off;
                const hh = crossCheck(bm, cx, cy, 1, 0, tot);
                if (hh) {
                  const cx2 = cx + hh.off;
                  const v2 = crossCheck(bm, cx2, cy, 0, 1, tot);
                  if (v2) cands.push({ x: cx2, y: cy + v2.off, ms: (tot + v.size + hh.size) / 21 });
                }
              }
              // keep looking from the second dark run on
              c[0] = c[2]; c[1] = c[3]; c[2] = c[4]; c[3] = 1; c[4] = 0; st = 3;
              continue;
            }
            if (st === 4) { c[0] = c[2]; c[1] = c[3]; c[2] = c[4]; c[3] = 1; c[4] = 0; st = 3; continue; }
            if (st === 0 && c[0] === 0) continue;          // (white before the first dark run)
            st++;
            c[st]++;
          } else c[st]++;
        }
      }
    }
    // the same pattern is found on many rows: merged
    const groups = [];
    for (const p of cands) {
      const g = groups.find((q) => Math.hypot(q.x - p.x, q.y - p.y) < q.ms * 3 && Math.abs(q.ms - p.ms) < q.ms * 0.5);
      if (g) { g.x = (g.x * g.n + p.x) / (g.n + 1); g.y = (g.y * g.n + p.y) / (g.n + 1); g.ms = (g.ms * g.n + p.ms) / (g.n + 1); g.n++; }
      else groups.push({ x: p.x, y: p.y, ms: p.ms, n: 1 });
    }
    return groups.filter((g) => g.n >= 2).sort((a, b) => b.n - a.n).slice(0, 8);
  }
  // three of them that make the corners of a QR code: top-left (the right angle), top-right, bottom-left
  function* cornerSets(fs) {
    const sets = [];
    for (let i = 0; i < fs.length; i++) for (let j = i + 1; j < fs.length; j++) for (let k = j + 1; k < fs.length; k++) {
      const t = [fs[i], fs[j], fs[k]];
      const ms = t.map((p) => p.ms);
      if (Math.max(...ms) > Math.min(...ms) * 1.6) continue;
      const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
      const ds = [d(t[1], t[2]), d(t[0], t[2]), d(t[0], t[1])];   // the side opposite each
      const top = ds.indexOf(Math.max(...ds));                   // the right angle is opposite the longest side
      const A = t[top], P = t[(top + 1) % 3], Q = t[(top + 2) % 3];
      const a = d(A, P), b = d(A, Q);
      if (Math.min(a, b) / Math.max(a, b) < 0.6) continue;
      const cos = ((P.x - A.x) * (Q.x - A.x) + (P.y - A.y) * (Q.y - A.y)) / (a * b);
      if (Math.abs(cos) > 0.35) continue;
      // top-right is the one clockwise from bottom-left as seen from top-left
      const cross = (P.x - A.x) * (Q.y - A.y) - (P.y - A.y) * (Q.x - A.x);
      const tr = cross > 0 ? P : Q, bl = cross > 0 ? Q : P;
      sets.push({ tl: A, tr, bl, score: Math.abs(cos) + Math.abs(1 - a / b) });
    }
    sets.sort((x, y) => x.score - y.score);
    for (const s of sets) yield s;
  }

  // ---------------------------------------------------------------- perspective
  // the projective map from the unit square's corners (0,0) (1,0) (1,1) (0,1) to four points
  function squareToQuad(p) {
    const [x0, y0, x1, y1, x2, y2, x3, y3] = p;
    const dx3 = x0 - x1 + x2 - x3, dy3 = y0 - y1 + y2 - y3;
    if (!dx3 && !dy3) return [x1 - x0, x2 - x1, x0, y1 - y0, y2 - y1, y0, 0, 0];
    const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2;
    const den = dx1 * dy2 - dx2 * dy1;
    const a13 = (dx3 * dy2 - dx2 * dy3) / den, a23 = (dx1 * dy3 - dx3 * dy1) / den;
    return [x1 - x0 + a13 * x1, x3 - x0 + a23 * x3, x0, y1 - y0 + a13 * y1, y3 - y0 + a23 * y3, y0, a13, a23];
  }
  function quadToSquare(p) {
    const [a, b, c, d, e, f, g, h] = squareToQuad(p);
    // the adjugate (the inverse up to a factor, which cancels out)
    return [e - f * h, c * h - b, b * f - c * e, f * g - d, a - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d];
  }
  function compose(src, dst) {
    // src: four points in module coordinates, dst: the same four in the image
    const s = quadToSquare(src), t = squareToQuad(dst);
    const T = [t[0], t[1], t[2], t[3], t[4], t[5], t[6], t[7], 1];
    // (T after s; both as 3x3, columns: x, y, 1)
    const S = [s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7], s[8]];
    const m = (A, B) => {
      const r = new Array(9);
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
      return r;
    };
    // squareToQuad gives x' = (a x + b y + c) / (g x + h y + 1) with rows (a b c) (d e f) (g h 1)
    return m(T, S);
  }
  const apply = (M, x, y) => { const z = M[6] * x + M[7] * y + M[8]; return [(M[0] * x + M[1] * y + M[2]) / z, (M[3] * x + M[4] * y + M[5]) / z]; };

  // the alignment pattern near where it should be (dark centre, light ring, dark ring): the best match in a window
  function findAlign(bm, ex, ey, ms) {
    const { w, h, bits } = bm;
    const px = (x, y) => { x = Math.round(x); y = Math.round(y); return x >= 0 && y >= 0 && x < w && y < h ? bits[y * w + x] : 0; };
    let best = null, bestS = -1;
    const R = Math.max(4, ms * 5);
    for (let y = ey - R; y <= ey + R; y += Math.max(1, ms / 3)) for (let x = ex - R; x <= ex + R; x += Math.max(1, ms / 3)) {
      let s = 0;
      for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
        const want = Math.max(Math.abs(i), Math.abs(j)) === 1 ? 0 : 1;
        if (px(x + i * ms, y + j * ms) === want) s++;
      }
      if (s > bestS) { bestS = s; best = { x, y }; }
    }
    return bestS >= 22 ? best : null;
  }

  // ---------------------------------------------------------------- the code itself
  function functionMask(ver) {
    const size = ver * 4 + 17;
    const f = new Uint8Array(size * size);
    const set = (x, y) => { if (x >= 0 && y >= 0 && x < size && y < size) f[y * size + x] = 1; };
    const rect = (x0, y0, ww, hh) => { for (let y = y0; y < y0 + hh; y++) for (let x = x0; x < x0 + ww; x++) set(x, y); };
    rect(0, 0, 9, 9); rect(size - 8, 0, 8, 9); rect(0, size - 8, 9, 8);
    for (let i = 0; i < size; i++) { set(6, i); set(i, 6); }
    const al = alignPositions(ver);
    for (const ay of al) for (const ax of al) {
      if ((ax === 6 && ay === 6) || (ax === 6 && ay === size - 7) || (ax === size - 7 && ay === 6)) continue;
      rect(ax - 2, ay - 2, 5, 5);
    }
    if (ver >= 7) { rect(size - 11, 0, 3, 6); rect(0, size - 11, 6, 3); }
    return f;
  }
  const MASKS = [
    (x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
  ];
  function bch(v, poly, len) { let r = v << len; const top = 31 - Math.clz32(poly); while (r && 31 - Math.clz32(r) >= top) r ^= poly << (31 - Math.clz32(r) - top); return (v << len) | r; }
  const FORMATS = []; for (let i = 0; i < 32; i++) FORMATS.push({ v: i, code: bch(i, 0x537, 10) ^ 0x5412 });
  const VERSIONS = []; for (let v = 7; v <= 40; v++) VERSIONS.push({ v, code: bch(v, 0x1f25, 12) });
  const pop = (x) => { let n = 0; while (x) { n += x & 1; x >>>= 1; } return n; };
  function nearest(list, bits, max) {
    let best = null, bd = max + 1;
    for (const e of list) { const d = pop(e.code ^ bits); if (d < bd) { bd = d; best = e; } }
    return best;
  }

  // the text of a grid of modules (grid[y*size+x], 1 dark), or null
  function readGrid(grid, size) {
    const ver = (size - 17) / 4;
    const at = (x, y) => grid[y * size + x];
    // format: both copies tried
    // (bit i of each copy, from bit 0)
    let f1 = 0, f2 = 0;
    const p1 = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
    for (let i = 0; i < 15; i++) f1 |= at(p1[i][0], p1[i][1]) << i;
    for (let i = 0; i < 8; i++) f2 |= at(size - 1 - i, 8) << i;
    for (let i = 8; i < 15; i++) f2 |= at(8, size - 15 + i) << i;
    const fm = nearest(FORMATS, f1, 3) || nearest(FORMATS, f2, 3);
    if (!fm) return null;
    const ecl = ECL_OF_BITS[fm.v >> 3], mask = MASKS[fm.v & 7];
    const fn = functionMask(ver);
    // the codewords, two columns at a time from the bottom right, up and down in turn
    const bitsOut = [];
    let up = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let k = 0; k < size; k++) {
        const y = up ? size - 1 - k : k;
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          if (fn[y * size + x]) continue;
          bitsOut.push(at(x, y) ^ (mask(x, y) ? 1 : 0));
        }
      }
      up = !up;
    }
    const total = Math.floor(rawModules(ver) / 8);
    const cws = new Uint8Array(total);
    for (let i = 0; i < total; i++) { let b = 0; for (let j = 0; j < 8; j++) b = (b << 1) | (bitsOut[i * 8 + j] || 0); cws[i] = b; }
    // the blocks, apart again, each corrected
    const nb = NUM_BLOCKS[ecl][ver], ecc = ECC_PER_BLOCK[ecl][ver];
    const shortLen = Math.floor(total / nb), nShort = nb - (total % nb);
    const blocks = [];
    for (let i = 0; i < nb; i++) blocks.push(new Array(shortLen + (i < nShort ? 0 : 1)));
    let k = 0;
    for (let i = 0; i <= shortLen - ecc; i++) for (let b = 0; b < nb; b++) { if (i === shortLen - ecc && b < nShort) continue; blocks[b][i] = cws[k++]; }
    for (let i = 0; i < ecc; i++) for (let b = 0; b < nb; b++) { const L = blocks[b].length; blocks[b][L - ecc + i] = cws[k++]; }
    const data = [];
    for (const bl of blocks) {
      if (!rsCorrect(bl, ecc)) return null;
      for (let i = 0; i < bl.length - ecc; i++) data.push(bl[i]);
    }
    return readData(data, ver);
  }
  const ALNUM = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
  function readData(data, ver) {
    let pos = 0;
    const take = (n) => { let v = 0; for (let i = 0; i < n; i++) { const byte = data[(pos >> 3)]; if (byte === undefined) throw new Error('short'); v = (v << 1) | ((byte >> (7 - (pos & 7))) & 1); pos++; } return v; };
    const bytes = [];
    let text = '';
    const flush = () => { if (bytes.length) { text += utf8(bytes); bytes.length = 0; } };
    try {
      for (;;) {
        if (pos + 4 > data.length * 8) break;
        const mode = take(4);
        if (mode === 0) break;
        if (mode === 4) {
          const n = take(ver < 10 ? 8 : 16);
          for (let i = 0; i < n; i++) bytes.push(take(8));
        } else if (mode === 2) {
          flush();
          let n = take(ver < 10 ? 9 : ver < 27 ? 11 : 13);
          while (n >= 2) { const v = take(11); text += ALNUM[Math.floor(v / 45)] + ALNUM[v % 45]; n -= 2; }
          if (n) text += ALNUM[take(6)];
        } else if (mode === 1) {
          flush();
          let n = take(ver < 10 ? 10 : ver < 27 ? 12 : 14);
          while (n >= 3) { text += String(take(10)).padStart(3, '0'); n -= 3; }
          if (n === 2) text += String(take(7)).padStart(2, '0');
          else if (n === 1) text += String(take(4));
        } else if (mode === 7) {
          take(8);                                  // ECI: UTF-8 is assumed anyway
        } else return null;
      }
    } catch (e) { /* the data ended: what was read stands */ }
    flush();
    return text;
  }
  function utf8(b) {
    let s = '';
    for (let i = 0; i < b.length;) {
      const c = b[i++];
      if (c < 0x80) s += String.fromCharCode(c);
      else if (c < 0xe0) s += String.fromCharCode(((c & 31) << 6) | (b[i++] & 63));
      else if (c < 0xf0) s += String.fromCharCode(((c & 15) << 12) | ((b[i++] & 63) << 6) | (b[i++] & 63));
      else { const cp = ((c & 7) << 18) | ((b[i++] & 63) << 12) | ((b[i++] & 63) << 6) | (b[i++] & 63); s += String.fromCodePoint(cp); }
    }
    return s;
  }

  function sample(bm, M, size) {
    const { w, h, bits } = bm;
    const grid = new Uint8Array(size * size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const [px, py] = apply(M, x + 0.5, y + 0.5);
      const ix = Math.round(px), iy = Math.round(py);
      grid[y * size + x] = ix >= 0 && iy >= 0 && ix < w && iy < h ? bits[iy * w + ix] : 0;
    }
    return grid;
  }
  function tryCorners(bm, c) {
    const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const ms = (c.tl.ms + c.tr.ms + c.bl.ms) / 3;
    const est = ((d(c.tl, c.tr) + d(c.tl, c.bl)) / 2) / ms + 7;
    const base = Math.round((est - 17) / 4);
    for (const ver of [base, base - 1, base + 1]) {
      if (ver < 1 || ver > 40) continue;
      const size = ver * 4 + 17;
      const src = [3.5, 3.5, size - 3.5, 3.5, size - 3.5, size - 3.5, 3.5, size - 3.5];
      // the fourth corner first as a parallelogram, then with the alignment pattern where there is one
      const br = { x: c.tr.x + c.bl.x - c.tl.x, y: c.tr.y + c.bl.y - c.tl.y };
      let M = compose(src, [c.tl.x, c.tl.y, c.tr.x, c.tr.y, br.x, br.y, c.bl.x, c.bl.y]);
      const tries = [M];
      if (ver >= 2) {
        const [ex, ey] = apply(M, size - 6.5, size - 6.5);
        const al = findAlign(bm, ex, ey, ms);
        if (al) tries.unshift(compose([3.5, 3.5, size - 3.5, 3.5, size - 6.5, size - 6.5, 3.5, size - 3.5], [c.tl.x, c.tl.y, c.tr.x, c.tr.y, al.x, al.y, c.bl.x, c.bl.y]));
      }
      for (const T of tries) {
        const r = readBoth(sample(bm, T, size), size);
        if (r != null) return r;
      }
      // a camera at an angle (no alignment pattern found, or a version 1 code, which has none): the fourth corner
      // looked for around the parallelogram's, along the code's own sides (the codes that don't check out say so)
      const ux = { x: (c.tr.x - c.tl.x) / (size - 7), y: (c.tr.y - c.tl.y) / (size - 7) };
      const uy = { x: (c.bl.x - c.tl.x) / (size - 7), y: (c.bl.y - c.tl.y) / (size - 7) };
      const span = Math.max(2, Math.min(6, size / 8));
      for (let r1 = 0.75; r1 <= span; r1 += 0.75) for (let du = -r1; du <= r1; du += 0.75) for (let dv = -r1; dv <= r1; dv += 0.75) {
        if (Math.max(Math.abs(du), Math.abs(dv)) < r1 - 0.01) continue;       // (each ring once, nearest first)
        if (Date.now() > deadline) return null;
        const bx = br.x + du * ux.x + dv * uy.x, by = br.y + du * ux.y + dv * uy.y;
        const r = readBoth(sample(bm, compose(src, [c.tl.x, c.tl.y, c.tr.x, c.tr.y, bx, by, c.bl.x, c.bl.y]), size), size);
        if (r != null) return r;
      }
    }
    return null;
  }
  // a grid, and the same grid transposed (a mirrored picture: a front camera)
  function readBoth(grid, size) {
    const r = readGrid(grid, size);
    if (r != null) return r;
    const t = new Uint8Array(size * size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) t[y * size + x] = grid[x * size + y];
    return readGrid(t, size);
  }

  let deadline = Infinity;
  /** The text of a QR code in an image ({ width, height, data: RGBA }), or null. ms: how long one frame may take at
   *  most (the scanner reads the next frame instead). */
  function decode(img, ms) {
    deadline = Date.now() + (ms || 1e9);
    for (const side of [640, 960]) {
      if (side === 960 && Math.max(img.width, img.height) <= 640) break;
      const bm = threshold(grey(img, side));
      const fs = findFinders(bm);
      if (fs.length < 3) continue;
      let n = 0;
      for (const c of cornerSets(fs)) {
        const r = tryCorners(bm, c);
        if (r != null) return r;
        if (++n >= 6 || Date.now() > deadline) break;
      }
    }
    return null;
  }

  const api = { decode, _readGrid: readGrid, _rsCorrect: rsCorrect, _finders: (img) => findFinders(threshold(grey(img, 640))) };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.QRScan = api;
})(typeof window !== 'undefined' ? window : this);
