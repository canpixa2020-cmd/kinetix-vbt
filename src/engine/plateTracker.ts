/**
 * Detecció i seguiment del disc olímpic per forma (no per color).
 *
 * 1) detectPlate(): en tocar la pantalla, busca el cercle del disc (vora exterior) a prop del toc
 *    amb vots de gradient radial. Retorna centre i radis (rx, ry) → calibratge automàtic amb el
 *    diàmetre real (45 cm). S'usa ry perquè el moviment és vertical i, si la càmera no està
 *    perfectament de perfil, el disc es veu com una el·lipse amb l'eix vertical intacte.
 * 2) PlateTracker: segueix el disc frame a frame amb correlació creuada normalitzada (NCC) d'una
 *    plantilla circular, retallant una ROI a resolució completa de la càmera al voltant de la
 *    posició prevista (velocitat constant). Funciona amb discos negres, poca llum i canvis
 *    d'exposició (la NCC és invariant a brillantor i contrast).
 */

export interface GrayImage { data: Float32Array; width: number; height: number }
/** Retorna en escala de grisos el rectangle (sx, sy, sw, sh) del frame de vídeo reescalat a dw×dh. */
export type Sampler = (sx: number, sy: number, sw: number, sh: number, dw: number, dh: number) => GrayImage;

export function rgbaToGray(rgba: Uint8ClampedArray, width: number, height: number): GrayImage {
  const data = new Float32Array(width * height);
  for (let i = 0, j = 0; i < data.length; i++, j += 4) data[i] = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
  return { data, width, height };
}

export interface PlateFit { found: boolean; cx: number; cy: number; rx: number; ry: number; score: number }

/** Gradients de Sobel sobre una còpia lleugerament suavitzada (3×3). */
function gradients(img: GrayImage): { gx: Float32Array; gy: Float32Array; meanMag: number } {
  const { width: w, height: h, data } = img;
  const b = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    let s = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += data[(y + dy) * w + x + dx];
    b[y * w + x] = s / 9;
  }
  const gx = new Float32Array(w * h), gy = new Float32Array(w * h);
  let sum = 0, n = 0;
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const i = y * w + x;
    const a = b[i - w - 1], c = b[i - w + 1], d = b[i - 1], f = b[i + 1], g = b[i + w - 1], k = b[i + w + 1];
    gx[i] = (c + 2 * f + k - a - 2 * d - g) / 8;
    gy[i] = (g + 2 * b[i + w] + k - a - 2 * b[i - w] - c) / 8;
    sum += Math.hypot(gx[i], gy[i]); n++;
  }
  return { gx, gy, meanMag: n ? sum / n : 1 };
}

const N_ANG = 64;
const COS = new Float32Array(N_ANG), SIN = new Float32Array(N_ANG);
for (let i = 0; i < N_ANG; i++) { COS[i] = Math.cos((2 * Math.PI * i) / N_ANG); SIN[i] = Math.sin((2 * Math.PI * i) / N_ANG); }

/**
 * Detecta el disc a prop del punt tocat (coordenades de `img`).
 * Puntuació d'un cercle: mitjana sobre angles de max(0, |g·radial| − |g·tangencial|), retallada perquè
 * una sola línia forta (terra, barra) no domini → premia vores circulars completes.
 */
export function detectPlate(img: GrayImage, tapX: number, tapY: number): PlateFit {
  const { width: w, height: h } = img;
  const { gx, gy, meanMag } = gradients(img);
  const cap = meanMag * 4 + 4;
  const m = Math.min(w, h);
  const rMin = Math.max(6, m * 0.05), rMax = m * 0.49;

  const score = (cx: number, cy: number, rx: number, ry: number, sel = 0): number => {
    let s = 0, n = 0;
    for (let a = 0; a < N_ANG; a++) {
      const c = COS[a], sn = SIN[a];
      if (sel === 1 && Math.abs(sn) < 0.6) continue; // només arcs de dalt i de baix
      if (sel === 2 && Math.abs(c) < 0.6) continue;  // només arcs laterals
      const x = Math.round(cx + rx * c), y = Math.round(cy + ry * sn);
      n++;
      if (x < 2 || y < 2 || x >= w - 2 || y >= h - 2) continue;
      const i = y * w + x;
      const gr = Math.abs(gx[i] * c + gy[i] * sn), gt = Math.abs(-gx[i] * sn + gy[i] * c);
      s += Math.min(cap, Math.max(0, gr - gt));
    }
    return n ? s / n / meanMag : 0;
  };

  // 1) Cerca gruixuda del centre (pas 2 px) i del radi (pas 4 %) a prop del toc.
  const D = Math.max(10, Math.round(m * 0.22));
  let best = { cx: tapX, cy: tapY, r: 0, s: 0 };
  for (let cy = Math.max(2, tapY - D); cy <= Math.min(h - 3, tapY + D); cy += 2) {
    for (let cx = Math.max(2, tapX - D); cx <= Math.min(w - 3, tapX + D); cx += 2) {
      for (let r = rMin; r <= rMax; r *= 1.04) {
        const s = score(cx, cy, r, r);
        if (s > best.s) best = { cx, cy, r, s };
      }
    }
  }
  if (best.s < 0.9) return { found: false, cx: tapX, cy: tapY, rx: 0, ry: 0, score: best.s };

  // 2) Els discos tenen cercles concèntrics (boixa, anell metàl·lic interior): ens quedem amb el
  //    més gran que tingui prou força, que és la vora exterior.
  const refineAt = (r0: number) => {
    let b = { cx: best.cx, cy: best.cy, r: r0, s: 0 };
    for (let cy = best.cy - 3; cy <= best.cy + 3; cy += 1)
      for (let cx = best.cx - 3; cx <= best.cx + 3; cx += 1) {
        const s = score(cx, cy, r0, r0);
        if (s > b.s) b = { cx, cy, r: r0, s };
      }
    return b;
  };
  const prof: { r: number; s: number }[] = [];
  for (let r = rMin; r <= rMax; r *= 1.02) prof.push({ r, s: score(best.cx, best.cy, r, r) });
  const maxS = Math.max(...prof.map((p) => p.s));
  let outer = prof.reduce((a, p) => (p.s > a.s ? p : a), prof[0]);
  for (let i = prof.length - 2; i >= 1; i--) {
    const p = prof[i];
    if (p.s >= 0.5 * maxS && p.s >= prof[i - 1].s && p.s >= prof[i + 1].s) { outer = p; break; }
  }
  let fit = refineAt(outer.r);

  // 3) Ajust fi subpíxel (centre ±1,5 px, radi ±4 %).
  let fx = fit.cx, fy = fit.cy, fr = fit.r, fs = fit.s;
  for (let it = 0; it < 2; it++) {
    const step = it === 0 ? 0.5 : 0.25;
    for (let cy = fy - 1.5; cy <= fy + 1.5; cy += step)
      for (let cx = fx - 1.5; cx <= fx + 1.5; cx += step)
        for (let r = fr * 0.96; r <= fr * 1.04; r += Math.max(0.25, fr * 0.005)) {
          const s = score(cx, cy, r, r);
          if (s > fs) { fs = s; fx = cx; fy = cy; fr = r; }
        }
  }
  fit = { cx: fx, cy: fy, r: fr, s: fs };

  // 4) Radi vertical (arcs superior/inferior) i horitzontal per separat: el·lipse per perspectiva.
  const axis = (sel: 1 | 2) => {
    let br = fr, bs = -1;
    for (let r = fr * 0.85; r <= fr * 1.15; r += Math.max(0.25, fr * 0.004)) {
      const s = sel === 1 ? score(fx, fy, fr, r, 1) : score(fx, fy, r, fr, 2);
      if (s > bs) { bs = s; br = r; }
    }
    return br;
  };
  const ry = axis(1), rx = axis(2);
  return { found: true, cx: fx, cy: fy, rx, ry, score: fit.s };
}

export interface TrackResult { ok: boolean; x: number; y: number; score: number }

/** Seguiment del disc per NCC amb plantilla circular, en coordenades de píxel del vídeo. */
export class PlateTracker {
  private static readonly RT = 24;      // radi de la plantilla en píxels de seguiment
  private sampler: Sampler;
  private cx = 0; private cy = 0;       // centre (px de vídeo)
  private vx = 0; private vy = 0;       // px de vídeo / frame
  private r = 0;                        // radi del disc (px de vídeo)
  private s = 1;                        // px de seguiment per px de vídeo
  private T = 0; private half = 0;
  private maskIdx: Int32Array = new Int32Array(0);
  private anchor: Float32Array = new Float32Array(0);
  private adaptive: Float32Array = new Float32Array(0);
  private tmpl: Float32Array = new Float32Array(0);   // plantilla normalitzada (mitjana 0, norma 1) sobre la màscara
  private lost = 0;
  public active = false;
  public lastScore = 0;

  constructor(sampler: Sampler) { this.sampler = sampler; }

  get radius(): number { return this.r; }
  get position(): { x: number; y: number } { return { x: this.cx, y: this.cy }; }

  init(cx: number, cy: number, radiusPx: number): void {
    const RT = PlateTracker.RT;
    this.cx = cx; this.cy = cy; this.vx = 0; this.vy = 0; this.lost = 0;
    this.r = Math.max(4, radiusPx);
    this.s = RT / this.r;
    this.half = Math.ceil(RT * 1.1);
    this.T = 2 * this.half + 1;
    const T = this.T, mr = RT * 1.08, idx: number[] = [];
    for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) if ((x - this.half) ** 2 + (y - this.half) ** 2 <= mr * mr) idx.push(y * T + x);
    this.maskIdx = Int32Array.from(idx);
    this.anchor = this.grabPatch(cx, cy);
    this.adaptive = this.anchor.slice();
    this.rebuildTemplate();
    this.active = true;
    this.lastScore = 1;
  }

  private grabPatch(cx: number, cy: number): Float32Array {
    const T = this.T, s = this.s;
    const img = this.sampler(cx - (this.half + 0.5) / s, cy - (this.half + 0.5) / s, T / s, T / s, T, T);
    return img.data.slice(0, T * T);
  }

  private rebuildTemplate(): void {
    const n = this.maskIdx.length, t = new Float32Array(this.T * this.T);
    let mean = 0;
    for (let k = 0; k < n; k++) { const i = this.maskIdx[k]; t[i] = 0.6 * this.anchor[i] + 0.4 * this.adaptive[i]; mean += t[i]; }
    mean /= n;
    let ss = 0;
    for (let k = 0; k < n; k++) { const i = this.maskIdx[k]; t[i] -= mean; ss += t[i] * t[i]; }
    const norm = Math.sqrt(ss) || 1;
    for (let k = 0; k < n; k++) t[this.maskIdx[k]] /= norm;
    this.tmpl = t;
  }

  /** Processa el frame actual (a través del sampler). */
  update(): TrackResult {
    if (!this.active) return { ok: false, x: this.cx, y: this.cy, score: 0 };
    const RT = PlateTracker.RT, s = this.s, T = this.T;
    const wide = this.lost > 0;
    const mx = Math.ceil(RT * (wide ? 0.9 : 0.4)), my = Math.ceil(RT * (wide ? 1.6 : 0.7));
    const px = this.cx + (wide ? 0 : this.vx), py = this.cy + (wide ? 0 : this.vy);
    const RW = T + 2 * mx, RH = T + 2 * my;
    const roi = this.sampler(px - (this.half + mx + 0.5) / s, py - (this.half + my + 0.5) / s, RW / s, RH / s, RW, RH).data;

    const n = this.maskIdx.length, mask = this.maskIdx, tm = this.tmpl;
    // Desplaçament de cada índex de màscara de la plantilla (T) a la ROI (RW).
    const off = new Int32Array(n);
    for (let k = 0; k < n; k++) { const i = mask[k]; off[k] = Math.floor(i / T) * RW + (i % T); }
    const W = 2 * mx + 1, H = 2 * my + 1, ncc = new Float32Array(W * H);
    let bi = 0, bv = -2;
    for (let dy = 0; dy < H; dy++) {
      for (let dx = 0; dx < W; dx++) {
        const base = dy * RW + dx;
        let si = 0, si2 = 0, st = 0;
        for (let k = 0; k < n; k++) {
          const v = roi[base + off[k]];
          si += v; si2 += v * v; st += v * tm[mask[k]];
        }
        const varI = si2 - (si * si) / n;
        const c = varI > 1e-3 ? st / Math.sqrt(varI) : 0;
        ncc[dy * W + dx] = c;
        if (c > bv) { bv = c; bi = dy * W + dx; }
      }
    }
    this.lastScore = bv;
    const threshold = wide ? 0.55 : 0.4;
    if (bv < threshold) {
      this.lost++;
      this.vx = 0; this.vy = 0;
      return { ok: false, x: this.cx, y: this.cy, score: bv };
    }
    const bx = bi % W, by = Math.floor(bi / W);
    const sub = (a: number, b: number, c: number) => { const d = a - 2 * b + c; return d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / d)) : 0; };
    const ox = bx > 0 && bx < W - 1 ? sub(ncc[by * W + bx - 1], bv, ncc[by * W + bx + 1]) : 0;
    const oy = by > 0 && by < H - 1 ? sub(ncc[(by - 1) * W + bx], bv, ncc[(by + 1) * W + bx]) : 0;
    const nx = px + (bx - mx + ox) / s, ny = py + (by - my + oy) / s;

    if (this.lost === 0) {
      // Predicció de velocitat constant amb una mica d'esmorteïment; limitada a la finestra de cerca.
      this.vx = Math.max(-mx / s, Math.min(mx / s, 0.8 * (nx - this.cx)));
      this.vy = Math.max(-my / s, Math.min(my / s, 0.9 * (ny - this.cy)));
    } else { this.vx = 0; this.vy = 0; }
    this.cx = nx; this.cy = ny; this.lost = 0;

    // Plantilla adaptativa (lenta) només amb coincidències molt bones; l'àncora evita la deriva.
    if (bv > 0.85) {
      const p = this.grabPatch(nx, ny);
      for (let k = 0; k < n; k++) { const i = mask[k]; this.adaptive[i] = 0.92 * this.adaptive[i] + 0.08 * p[i]; }
      this.rebuildTemplate();
    }
    return { ok: true, x: nx, y: ny, score: bv };
  }
}

/**
 * Segona passada: torna a detectar el disc sobre un retall a més resolució (fins a `maxR` px de radi)
 * al voltant d'una primera estimació. Redueix l'error de calibratge de la detecció sobre la imatge reduïda.
 * Coordenades d'entrada i sortida en píxels del vídeo.
 */
export function refinePlate(sampler: Sampler, cx: number, cy: number, r: number, maxR = 64): PlateFit {
  const s = Math.min(1, maxR / r);
  const half = Math.ceil(1.35 * r * s), size = 2 * half + 1;
  const img = sampler(cx - (half + 0.5) / s, cy - (half + 0.5) / s, size / s, size / s, size, size);
  const f = detectPlate(img, half, half);
  const ok = f.found && Math.abs(f.ry / s - r) / r < 0.2 && Math.hypot(f.cx - half, f.cy - half) / s < 0.3 * r;
  if (!ok) return { found: false, cx, cy, rx: r, ry: r, score: f.score };
  return { found: true, cx: cx + (f.cx - half) / s, cy: cy + (f.cy - half) / s, rx: f.rx / s, ry: f.ry / s, score: f.score };
}
