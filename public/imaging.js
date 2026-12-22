// Image work done on the phone before the letters are read. Plain arrays in, plain arrays out.

export function toGrey(rgba, w, h) {
  const grey = new Uint8ClampedArray(w * h);
  for (let i = 0, j = 0; i < grey.length; i++, j += 4) grey[i] = (rgba[j] * 77 + rgba[j + 1] * 151 + rgba[j + 2] * 28) >> 8;
  return grey;
}

// Average brightness and contrast around every pixel (summed-area tables make the radius cost nothing)
function surroundings(grey, w, h, radius) {
  const W = w + 1, sum = new Float64Array(W * (h + 1)), sq = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0, rowSq = 0;
    for (let x = 0; x < w; x++) {
      const v = grey[y * w + x], i = (y + 1) * W + x + 1;
      sum[i] = sum[i - W] + (row += v);
      sq[i] = sq[i - W] + (rowSq += v * v);
    }
  }
  const mean = new Float32Array(w * h), spread = new Float32Array(w * h);
  for (let y = 0, i = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius) * W, y1 = Math.min(h, y + radius + 1) * W;
    for (let x = 0; x < w; x++, i++) {
      const x0 = Math.max(0, x - radius), x1 = Math.min(w, x + radius + 1), n = ((y1 - y0) / W) * (x1 - x0);
      const m = (sum[y1 + x1] - sum[y0 + x1] - sum[y1 + x0] + sum[y0 + x0]) / n;
      mean[i] = m;
      spread[i] = Math.sqrt(Math.max(0, (sq[y1 + x1] - sq[y0 + x1] - sq[y1 + x0] + sq[y0 + x0]) / n - m * m));
    }
  }
  return { mean, spread };
}

// Evens out shadow and glare: how dark a pixel is compared with its surroundings, measured in
// that neighbourhood's own contrast. 0 is ink, 255 is paper, soft edges are kept.
export function flatten(grey, w, h) {
  const { mean, spread } = surroundings(grey, w, h, Math.max(4, Math.round(w / 28)));
  const out = new Uint8ClampedArray(w * h);
  for (let i = 0; i < out.length; i++) {
    const contrast = Math.max(spread[i], mean[i] * 0.09);
    out[i] = 255 * (1 + (grey[i] - mean[i] + 0.25 * contrast) / (1.9 * contrast));
  }
  return out;
}

// On every passport the two lines are 6.35 mm apart and 111.8 mm long
const LENGTH = 17.6; // in line gaps

// Finds the two passport lines anywhere in a small picture (540 px wide works well), tilted or
// not. What gives them away: two stripes of dense vertical strokes running right across, the
// right distance apart, with blank paper above, between and below.
// Returns up to `max` candidates, best first, in pixels of that picture:
// y (at the middle), slope, gap (between the lines), from and to (their two ends).
export function locate(grey, w, h, max = 3) {
  const { mean } = surroundings(grey, w, h, Math.round(w / 30));
  const stroke = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 1, i = y * w + 1; x < w - 1; x++, i++) stroke[i] = Math.min(0.5, Math.abs(grey[i + 1] - grey[i - 1]) / (mean[i] + 12));
  }

  const SEGMENTS = 6, left = w * 0.17, wide = (w * 0.66) / SEGMENTS, found = [];
  const rows = Array.from({ length: SEGMENTS }, () => new Float32Array(h));
  const dense = new Float32Array(h), usual = new Float32Array(h);
  const search = slope => {
    // How stroke-dense every tilted row is, segment by segment
    for (let s = 0; s < SEGMENTS; s++) {
      const row = rows[s].fill(0), from = Math.round(left + s * wide), to = Math.round(left + (s + 1) * wide);
      for (let x = from; x < to; x += 2) {
        const dy = Math.round((x - w / 2) * slope);
        for (let y = Math.max(0, -dy), end = Math.min(h, h - dy), i = (y + dy) * w + x; y < end; y++, i += w) row[y] += stroke[i];
      }
    }
    const scale = 1 / 5 / (wide / 2), v = new Float32Array(SEGMENTS);
    for (let y = 2; y < h - 2; y++) {
      for (let s = 0; s < SEGMENTS; s++) { const r = rows[s]; v[s] = r[y - 2] + r[y - 1] + r[y] + r[y + 1] + r[y + 2]; }
      v.sort();
      dense[y] = (v[0] + v[1]) / 2 * scale; // the emptiest parts: letters must reach all the way across
      usual[y] = (v[2] + v[3]) / 2 * scale;
    }
    for (let gap = w * 0.032; gap <= w * 0.057; gap += w * 0.0025) {
      const half = Math.round(gap / 2), full = Math.round(gap);
      for (let y = full; y < h - full; y++) {
        const ink = Math.min(dense[y - half], dense[y + half]);
        if (ink < 0.008) continue;
        const score = ink - Math.max(usual[y], usual[y - full], usual[y + full]);
        if (score > 0.005) found.push({ y, slope, gap, score });
      }
    }
  };
  for (let slope = -0.12; slope <= 0.1201; slope += 0.012) search(slope);

  const pick = () => {
    found.sort((a, b) => b.score - a.score);
    const best = [];
    for (const f of found) {
      if (best.length === max) break;
      if (!best.some(b => Math.abs(b.y - f.y) < w * 0.06)) best.push(f);
    }
    return best;
  };
  const rough = pick();
  if (rough.length) for (const d of [-0.006, 0.006]) search(rough[0].slope + d);
  return pick().map(f => ends(stroke, w, h, f)).filter(f => f.score > 0.8); // real print scores 1.4 to 2.6, a wooden desk 0 to 0.5
}

// Where the lines begin and end: a stretch of letters of the right length with blank paper on
// both sides. Keeps the desk, fingers and the edge of the page out of the picture.
function ends(stroke, w, h, { y, slope, gap }) {
  const ink = new Float32Array(w + 1); // running total along the lines
  for (let x = 0; x < w; x++) {
    let v = 0;
    for (const line of [-gap / 2, gap / 2]) {
      for (let d = -2; d <= 2; d++) {
        const Y = Math.round(y + line + d + (x - w / 2) * slope);
        if (Y >= 0 && Y < h) v += stroke[Y * w + x];
      }
    }
    ink[x + 1] = ink[x] + v;
  }
  const mean = (a, b) => {
    a = Math.max(0, Math.round(a)); b = Math.min(w, Math.round(b));
    return b > a ? (ink[b] - ink[a]) / (b - a) : 0;
  };
  const blank = gap * 0.6;
  let best = { from: 0, to: gap * LENGTH, score: -1 };
  for (let len = gap * 15; len <= gap * 21.5; len += 2) {
    for (let from = -blank; from + len <= w + blank; from += 2) {
      const to = from + len;
      const score = mean(from, to) - Math.max(mean(from - blank, from - 1), mean(to + 1, to + blank));
      if (score > best.score) best = { from, to, score };
    }
  }
  return settle(stroke, w, h, { y, slope, gap: (best.to - best.from) / LENGTH, from: best.from, to: best.to, score: best.score });
}

// Fine-tunes height and slope: finds the middle of the letters in each quarter of both lines
// and puts a straight line through those points
function settle(stroke, w, h, spot) {
  const { y, slope, gap, from, to } = spot, reach = Math.round(gap * 0.42), points = [];
  for (let q = 0; q < 4; q++) {
    const a = Math.max(0, Math.round(from + ((to - from) * q) / 4)), b = Math.min(w, Math.round(from + ((to - from) * (q + 1)) / 4));
    for (const line of [-gap / 2, gap / 2]) {
      const rows = [];
      for (let d = -reach; d <= reach; d++) {
        let v = 0;
        for (let x = a; x < b; x++) v += stroke[Math.round(y + line + d + (x - w / 2) * slope) * w + x] || 0;
        rows.push(v);
      }
      const floor = Math.min(...rows), ink = rows.reduce((s, v) => s + v - floor, 0);
      if (ink > 0) points.push({ x: (a + b - w) / 2, d: rows.reduce((s, v, i) => s + (v - floor) * (i - reach), 0) / ink });
    }
  }
  const mean = k => points.reduce((s, p) => s + p[k], 0) / points.length, mx = mean('x'), md = mean('d');
  const tilt = points.reduce((s, p) => s + (p.x - mx) * (p.d - md), 0) / (points.reduce((s, p) => s + (p.x - mx) ** 2, 0) || 1);
  return points.length < 6 ? spot : { ...spot, y: y + md - tilt * mx, slope: slope + tilt };
}
