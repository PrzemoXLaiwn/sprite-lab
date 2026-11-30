// Image-to-video walk frames: green screen off, one continuous cycle, no skipped poses.
// Pure buffer work so it can be tested without a provider call.

export interface Rgba {
  data: Uint8Array;
  width: number;
  height: number;
}

const KEY = [0, 255, 0];

function idx(w: number, x: number, y: number): number {
  return (y * w + x) * 4;
}

function isBackground(data: Uint8Array, p: number): boolean {
  const a = data[p + 3];
  if (a < 16) return true;
  const r = data[p], g = data[p + 1], b = data[p + 2];
  const mn = Math.min(r, g, b);
  const mx = Math.max(r, g, b);
  if (mn >= 220 && mx - mn <= 36) return true;
  return Math.abs(r - KEY[0]) + Math.abs(g - KEY[1]) + Math.abs(b - KEY[2]) <= 90;
}

function greenish(r: number, g: number, b: number): boolean {
  return g > r + 20 && g > b + 20;
}

/**
 * Chroma-key green, including the pale anti-aliased tint left inside a sprite.
 * Green has to lead both other channels. Saturated greens cover a wider hue;
 * pale ones sit near 100–150°. Grey fur fails because green barely leads.
 */
export function isChromaKey(r: number, g: number, b: number): boolean {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  if (mx < 36 || g !== mx) return false;
  const lead = Math.min(g - r, g - b);
  if (lead < 12) return false;
  const sat = (mx - mn) / mx;
  const d = mx - mn || 1;
  const hue = (60 * ((b - r) / d + 2) + 360) % 360;
  if (sat >= 0.38 && hue >= 90 && hue <= 165) return true;
  return lead >= 24 && sat >= 0.22 && hue >= 100 && hue <= 150;
}

/** Opaque colours of a source sprite, quantised so a real green costume is kept. */
export function sourcePalette(frame: Rgba): Set<number> {
  const pal = new Set<number>();
  const { data } = frame;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 16 || isBackground(data, i)) continue;
    pal.add(((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4));
  }
  return pal;
}

function inPalette(r: number, g: number, b: number, palette: Set<number> | null): boolean {
  if (!palette) return false;
  return palette.has(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
}

function isKeySpill(data: Uint8Array, p: number, palette: Set<number> | null): boolean {
  if (data[p + 3] === 0) return false;
  const r = data[p], g = data[p + 1], b = data[p + 2];
  return isChromaKey(r, g, b) && !inPalette(r, g, b, palette);
}

/** Opaque chroma-key pixels that are not part of the source palette, rim or interior. */
export function keyPixelCount(frame: Rgba, palette: Set<number> | null = null): number {
  const { data } = frame;
  let n = 0;
  for (let i = 0; i < data.length; i += 4) if (isKeySpill(data, i, palette)) n++;
  return n;
}

/**
 * Key colour anywhere in the sprite. Pixels that touch the outside become
 * transparent. Enclosed blobs are recoloured from the nearest real pixel.
 */
export function removeInteriorKey(frame: Rgba, palette: Set<number> | null = null): Rgba {
  const { width, height } = frame;
  const data = new Uint8Array(frame.data);
  const n = width * height;
  const spill = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (isKeySpill(data, i * 4, palette)) spill[i] = 1;

  const outside = new Uint8Array(n);
  const stack: number[] = [];
  const push = (i: number) => {
    if (i < 0 || i >= n || outside[i]) return;
    const a = data[i * 4 + 3];
    if (a !== 0 && !spill[i]) return;
    outside[i] = 1;
    stack.push(i);
  };
  for (let x = 0; x < width; x++) { push(x); push((height - 1) * width + x); }
  for (let y = 0; y < height; y++) { push(y * width); push(y * width + width - 1); }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % width;
    const y = (i - x) / width;
    if (x > 0) push(i - 1);
    if (x + 1 < width) push(i + 1);
    if (y > 0) push(i - width);
    if (y + 1 < height) push(i + width);
  }
  for (let i = 0; i < n; i++) {
    if (spill[i] && outside[i]) data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = data[i * 4 + 3] = 0;
  }

  for (let pass = 0; pass < 32; pass++) {
    const fill: Array<[number, number, number, number]> = [];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (!spill[i] || outside[i] || data[i * 4 + 3] === 0) continue;
        let rs = 0, gs = 0, bs = 0, c = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
          const j = yy * width + xx;
          if (data[j * 4 + 3] === 0 || spill[j]) continue;
          rs += data[j * 4]; gs += data[j * 4 + 1]; bs += data[j * 4 + 2]; c++;
        }
        if (c) {
          let r = Math.round(rs / c), g = Math.round(gs / c), b = Math.round(bs / c);
          if (isChromaKey(r, g, b)) g = Math.min(g, Math.max(r, b));
          fill.push([i, r, g, b]);
        }
      }
    }
    if (!fill.length) break;
    for (const [i, r, g, b] of fill) {
      data[i * 4] = r; data[i * 4 + 1] = g; data[i * 4 + 2] = b; data[i * 4 + 3] = 255;
      spill[i] = 0;
    }
  }
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    if (spill[i]) {
      data[p] = data[p + 1] = data[p + 2] = data[p + 3] = 0;
      continue;
    }
    if (data[p + 3] === 0) continue;
    if (!isChromaKey(data[p], data[p + 1], data[p + 2]) || inPalette(data[p], data[p + 1], data[p + 2], palette)) continue;
    data[p + 1] = Math.min(data[p + 1], Math.max(data[p], data[p + 2]));
  }
  return { data, width, height };
}

export function contentBox(frame: Rgba): { x0: number; y0: number; x1: number; y1: number } | null {
  const { data, width, height } = frame;
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[idx(width, x, y) + 3] < 16) continue;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    }
  }
  return x1 < x0 ? null : { x0, y0, x1, y1 };
}

/** Drop the green screen and any white plate, then peel a green fringe. */
export function keyAndClean(frame: Rgba): Rgba {
  const { width, height } = frame;
  const data = new Uint8Array(frame.data);
  for (let i = 0; i < data.length; i += 4) {
    if (isBackground(data, i)) {
      data[i] = data[i + 1] = data[i + 2] = data[i + 3] = 0;
    } else {
      data[i + 3] = data[i + 3] >= 128 ? 255 : 0;
    }
  }
  for (let pass = 0; pass < 4; pass++) {
    const kill: number[] = [];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = idx(width, x, y);
        if (data[p + 3] === 0) continue;
        const edge = x === 0 || y === 0 || x === width - 1 || y === height - 1
          || data[idx(width, x - 1, y) + 3] === 0
          || data[idx(width, Math.min(width - 1, x + 1), y) + 3] === 0
          || data[idx(width, x, y - 1) + 3] === 0
          || data[idx(width, x, Math.min(height - 1, y + 1)) + 3] === 0;
        if (edge && greenish(data[p], data[p + 1], data[p + 2])) kill.push(p);
      }
    }
    if (kill.length === 0) break;
    for (const p of kill) data[p] = data[p + 1] = data[p + 2] = data[p + 3] = 0;
  }
  return { data, width, height };
}

export function greenRimCount(frame: Rgba): number {
  const { data, width, height } = frame;
  let n = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = idx(width, x, y);
      if (data[p + 3] === 0 || !greenish(data[p], data[p + 1], data[p + 2])) continue;
      const edge = x === 0 || y === 0 || x === width - 1 || y === height - 1
        || data[idx(width, Math.max(0, x - 1), y) + 3] === 0
        || data[idx(width, Math.min(width - 1, x + 1), y) + 3] === 0
        || data[idx(width, x, Math.max(0, y - 1)) + 3] === 0
        || data[idx(width, x, Math.min(height - 1, y + 1)) + 3] === 0;
      if (edge) n++;
    }
  }
  return n;
}

/** How far apart the feet are. Wide at a plant, narrow when one foot passes. */
export function footSpan(frame: Rgba): number {
  const box = contentBox(frame);
  if (!box) return 0;
  const { data, width } = frame;
  const band = Math.max(2, Math.floor((box.y1 - box.y0) * 0.1));
  let min = width, max = -1;
  for (let y = box.y1 - band; y <= box.y1; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      if (data[idx(width, x, y) + 3] === 0) continue;
      if (x < min) min = x;
      if (x > max) max = x;
    }
  }
  return max < min ? 0 : max - min;
}

function pose(frame: Rgba): Uint8Array | null {
  const box = contentBox(frame);
  if (!box) return null;
  const gw = 16, gh = 24;
  const out = new Uint8Array(gw * gh);
  const { data, width } = frame;
  for (let y = 0; y < gh; y++) {
    const sy = box.y0 + Math.floor(((box.y1 - box.y0) * y) / gh);
    for (let x = 0; x < gw; x++) {
      const sx = box.x0 + Math.floor(((box.x1 - box.x0) * x) / gw);
      out[y * gw + x] = data[idx(width, sx, sy) + 3] > 0 ? 1 : 0;
    }
  }
  return out;
}

function poseDelta(a: Uint8Array | null, b: Uint8Array | null): number {
  if (!a || !b) return 1;
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
  return d / a.length;
}

export interface CyclePick {
  indices: number[];
  found: boolean;
  reason?: string;
  loopDelta: number;
  maxStep: number;
}

/** One contiguous gait. Steps ahead only while the pose change stays small. The last frame matches the first. */
export function chooseCycle(frames: Rgba[]): CyclePick {
  const spans = frames.map(footSpan);
  const poses = frames.map(pose);
  const consecutive = poses.slice(0, -1).map((p, i) => poseDelta(p, poses[i + 1]));
  const sorted = [...consecutive].sort((a, b) => a - b);
  const typical = sorted.length ? sorted[Math.floor(sorted.length * 0.9)] : 0.05;
  const thresh = Math.max(0.11, typical * 1.15);
  const peak = Math.max(...spans);
  const low = Math.min(...spans);
  if (frames.length < 8 || peak - low < 4) {
    return { indices: frames.map((_, i) => i).slice(0, 8), found: false, reason: "feet do not separate into a step", loopDelta: 1, maxStep: 1 };
  }
  // Peaks: local maxima of the foot span, at least 6 frames apart.
  const peaks: number[] = [];
  for (let i = 2; i < spans.length - 2; i++) {
    if (spans[i] < peak * 0.75) continue;
    if (spans[i] < spans[i - 1] || spans[i] < spans[i + 1]) continue;
    if (peaks.length && i - peaks[peaks.length - 1] < 6) {
      if (spans[i] > spans[peaks[peaks.length - 1]]) peaks[peaks.length - 1] = i;
      continue;
    }
    peaks.push(i);
  }
  const start = peaks[0] ?? 0;
  const limit = peaks[2] ?? peaks[1] ?? Math.min(frames.length - 1, start + 16);
  let end = limit;
  let best = Infinity;
  const lo = start + Math.max(8, Math.floor((limit - start) * 0.55));
  for (let e = lo; e <= Math.min(frames.length - 1, limit + 2); e++) {
    const d = poseDelta(poses[start], poses[e]);
    if (d < best) { best = d; end = e; }
  }
  const indices = [start];
  let i = start;
  while (i < end) {
    let next = i + 1;
    for (let j = i + 1; j <= end && j - i <= 2; j++) {
      if (poseDelta(poses[i], poses[j]) <= thresh) next = j;
      else break;
    }
    indices.push(next);
    i = next;
    if (indices.length > 48) break;
  }
  const steps = indices.slice(1).map((n, k) => poseDelta(poses[indices[k]], poses[n]));
  const maxStep = steps.length ? Math.max(...steps) : 0;
  return {
    indices,
    found: peaks.length >= 2 && maxStep <= thresh * 1.2,
    reason: peaks.length >= 2 ? undefined : "no full step cycle",
    loopDelta: poseDelta(poses[indices[0]], poses[indices[indices.length - 1]]),
    maxStep,
  };
}

/** A front view has a centred head. A side view puts the head toward one edge, or the body is wide. */
export function isSideView(frame: Rgba): boolean {
  const box = contentBox(frame);
  if (!box) return false;
  const bw = box.x1 - box.x0 + 1;
  const bh = box.y1 - box.y0 + 1;
  const { data, width } = frame;
  let sum = 0, n = 0;
  const y1 = box.y0 + Math.floor(bh * 0.35);
  for (let y = box.y0; y <= y1; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      if (data[idx(width, x, y) + 3] === 0) continue;
      sum += x;
      n++;
    }
  }
  if (!n) return false;
  const offset = Math.abs(sum / n - (box.x0 + box.x1) / 2) / bw;
  return offset > 0.1 || bw > bh * 1.2;
}

export interface AddedPart { name: string; share: number }

/** Shapes on the profile that the source silhouette does not contain. */
export function addedParts(source: Rgba, profile: Rgba): AddedPart[] {
  const src = raster(source);
  const prof = raster(profile);
  const dilated = dilate(src);
  const extra: boolean[] = [];
  for (let i = 0; i < prof.length; i++) extra.push(prof[i] === 1 && dilated[i] === 0);
  const labels = label(extra, 64);
  const total = prof.reduce((a, v) => a + v, 0) || 1;
  const parts: AddedPart[] = [];
  const ids = new Set(labels.filter((v) => v > 0));
  for (const id of ids) {
    const pts: Array<[number, number]> = [];
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) if (labels[y * 64 + x] === id) pts.push([x, y]);
    const share = pts.length / total;
    const bw = Math.max(...pts.map((p) => p[0])) - Math.min(...pts.map((p) => p[0])) + 1;
    const bh = Math.max(...pts.map((p) => p[1])) - Math.min(...pts.map((p) => p[1])) + 1;
    const long = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh));
    const fill = pts.length / (bw * bh);
    // A different pose moves a lot of the body. A new object is smaller and thinner.
    if (share < 0.025 || share > 0.12 || (long < 2 && fill > 0.5)) continue;
    const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length / 64;
    const cy = pts.reduce((a, p) => a + p[1], 0) / pts.length / 64;
    const name = cx > 0.62 ? "weapon-like object in front"
      : cx < 0.38 && cy < 0.45 ? "wing, shield or pack behind the body"
      : cx < 0.4 ? "tail or extra limb behind the body"
      : "extra shape that is not on the source";
    parts.push({ name, share: Math.round(share * 1000) / 1000 });
  }
  return parts;
}

function raster(frame: Rgba): Uint8Array {
  const box = contentBox(frame);
  const out = new Uint8Array(64 * 64);
  if (!box) return out;
  const { data, width } = frame;
  for (let y = 0; y < 64; y++) {
    const sy = box.y0 + Math.floor(((box.y1 - box.y0) * y) / 64);
    for (let x = 0; x < 64; x++) {
      const sx = box.x0 + Math.floor(((box.x1 - box.x0) * x) / 64);
      out[y * 64 + x] = data[idx(width, sx, sy) + 3] > 0 ? 1 : 0;
    }
  }
  return out;
}

function dilate(mask: Uint8Array): Uint8Array {
  const out = new Uint8Array(mask);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    if (!mask[y * 64 + x]) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy >= 0 && xx >= 0 && yy < 64 && xx < 64) out[yy * 64 + xx] = 1;
    }
  }
  return out;
}

function label(extra: boolean[], n: number): Uint16Array {
  const labels = new Uint16Array(n * n);
  let next = 0;
  const stack: number[] = [];
  for (let i = 0; i < extra.length; i++) {
    if (!extra[i] || labels[i]) continue;
    next++;
    stack.push(i);
    labels[i] = next;
    while (stack.length) {
      const p = stack.pop()!;
      const x = p % n, y = (p - x) / n;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= n || yy >= n) continue;
        const q = yy * n + xx;
        if (!extra[q] || labels[q]) continue;
        labels[q] = next;
        stack.push(q);
      }
    }
  }
  return labels;
}
