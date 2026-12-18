import { describe, it, expect } from 'vitest';
import { detectPlate, refinePlate, PlateTracker, Sampler } from '../src/engine/plateTracker';
import { KinetixVBTEngine, RepMetrics } from '../src/engine/kinetix-vbt-engine';
import { createBarTrajectory, SimRep } from '../src/sim/barSimulator';

/** Escena sintètica 1280×720: disc olímpic negre (boixa metàl·lica, llavi, logotip), barra, fons amb textura
 *  i un cos fosc darrere del disc (contrast feble en un costat), soroll de sensor i variació d'exposició. */
const VW = 1280, VH = 720;
function hash(a: number, b: number, c = 0): number {
  let h = (a * 374761393 + b * 668265263 + c * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
interface Scene { cx: number; R: number; plateColor: number; yAt: (t: number) => number; frame: number; t: number; exposure: number }
function shade(sc: Scene, x: number, y: number, plateY: number): number {
  const { cx, R } = sc;
  const dx = x - cx, dy = y - plateY, d = Math.hypot(dx, dy);
  let v: number;
  if (d < R) {
    if (d < 0.11 * R) v = 185;
    else if (d < 0.2 * R) v = 140;
    else if (d > 0.88 * R && d < 0.95 * R) v = sc.plateColor + 15;
    else if (dx > 0.3 * R && dx < 0.62 * R && dy > -0.16 * R && dy < 0.02 * R) v = 200; // logotip
    else v = sc.plateColor;
  } else if (Math.abs(dy) < 0.06 * R) v = 165; // barra
  else if (x > cx - 220 && x < cx - 60 && y > 80) v = 45; // cos de l'atleta (fosc) darrere el disc
  else v = 115 + 30 * Math.sin(x / 37) * Math.cos(y / 53) + (hash(Math.floor(x / 60), Math.floor(y / 60)) - 0.5) * 50;
  return v;
}
function makeSampler(sc: Scene): Sampler {
  return (sx, sy, sw, sh, dw, dh) => {
    const data = new Float32Array(dw * dh);
    const fx = sw / dw, fy = sh / dh;
    const bright = 1 + 0.08 * Math.sin(2 * Math.PI * 0.7 * sc.t);
    const ys = [0, 0.5, 1].map((k) => sc.yAt(sc.t - sc.exposure * k)); // desenfocament de moviment
    for (let j = 0; j < dh; j++) for (let i = 0; i < dw; i++) {
      let acc = 0;
      for (let q = 0; q < 4; q++) {
        const x = sx + (i + 0.25 + 0.5 * (q & 1)) * fx, y = sy + (j + 0.25 + 0.5 * (q >> 1)) * fy;
        if (x < 0 || y < 0 || x >= VW || y >= VH) continue;
        let v = 0;
        for (const py of ys) v += shade(sc, x, y, py);
        acc += v / ys.length + (hash(Math.round(x), Math.round(y), sc.frame) - 0.5) * 18;
      }
      data[j * dw + i] = Math.max(0, Math.min(255, (acc / 4) * bright));
    }
    return { data, width: dw, height: dh };
  };
}

function run(reps: SimRep[], fps: number, opts: { R?: number; plateColor?: number } = {}) {
  const R = opts.R ?? 110;
  const mpp = 0.45 / (2 * R);
  const traj = createBarTrajectory(reps, { topYPx: 250, metersPerPx: mpp, noisePx: 0, leadInSec: 1 });
  const sc: Scene = { cx: 640, R, plateColor: opts.plateColor ?? 30, yAt: traj.yAt, frame: 0, t: 0, exposure: 1 / 120 };
  const sampler = makeSampler(sc);
  // Detecció a la resolució de previsualització (320 px d'ample), toc a prop del centre.
  const det = sampler(0, 0, VW, VH, 320, 180);
  const k = 320 / VW;
  const fit0 = detectPlate(det, Math.round((sc.cx + 12) * k), Math.round((traj.yAt(0) - 8) * k));
  const ref = refinePlate(sampler, fit0.cx / k, fit0.cy / k, fit0.ry / k);
  // Tot en px de vídeo a partir d'aquí (k = 1 per als consumidors del resultat).
  const fit = ref.found ? { ...ref, k0: fit0.ry / k } : { ...fit0, cx: fit0.cx / k, cy: fit0.cy / k, rx: fit0.rx / k, ry: fit0.ry / k, k0: fit0.ry / k };
  const got: RepMetrics[] = [];
  const ryVideo = fit.ry;
  const eng = new KinetixVBTEngine({ plateRadiusPx: ryVideo }, { onRepCompleted: (r) => got.push(r) });
  const tr = new PlateTracker(sampler);
  tr.init(fit.cx, fit.cy, ryVideo);
  eng.lockTarget(fit.cx, fit.cy);
  let maxErr = 0, lostFrames = 0, started = false;
  for (let t = 0; t < traj.totalSec + 0.8; t += 1 / fps) {
    sc.t = t; sc.frame++;
    const r = tr.update();
    if (!r.ok) { lostFrames++; continue; }
    maxErr = Math.max(maxErr, Math.abs(r.y - traj.yAt(t - sc.exposure * 0.5)));
    eng.feedExternalCoordinates(r.x, r.y, 1000 + t * 1000);
    if (!started && t > 0.4) { eng.startSet(); started = true; }
  }
  return { fit: { ...fit0, found: fit0.found }, ry: fit.ry, ry0: fit.k0, cx: fit.cx, R, got, maxErr, lostFrames };
}

describe('detecció del disc olímpic', () => {
  it('troba la vora exterior (no la boixa ni el llavi) i calibra amb error < 1,5 %', () => {
    const { fit, R, ry, ry0, cx } = run([], 30);
    expect(fit.found).toBe(true);
    expect(Math.abs(ry0 - R) / R).toBeLessThan(0.03);   // 1a passada (imatge reduïda)
    expect(Math.abs(ry - R) / R).toBeLessThan(0.015);   // després del refinament a resolució completa
    expect(Math.abs(cx - 640)).toBeLessThan(3);
  });
});

describe('seguiment per forma amb disc negre', () => {
  const squat: SimRep[] = [1.0, 0.8, 0.6, 0.45].map((v) => ({ meanVel: v, romM: 0.5 }));
  for (const fps of [30, 60]) {
    it(`sentadilla a ${fps} fps: 4/4 reps, VM amb error mitjà < 6 %`, () => {
      const { got, maxErr, lostFrames } = run(squat, fps);
      expect(lostFrames).toBe(0);
      expect(maxErr).toBeLessThan(6); // px de vídeo (1 px ≈ 2 mm)
      expect(got.length).toBe(4);
      const errs = got.map((g, i) => Math.abs(g.meanVel - squat[i].meanVel) / squat[i].meanVel);
      errs.forEach((e) => expect(e).toBeLessThan(0.12));
      expect(errs.reduce((a, b) => a + b, 0) / errs.length).toBeLessThan(0.06);
    }, 60000);
  }
  it('disc gris fosc gairebé del color del cos de darrere i disc petit a la imatge', () => {
    const reps: SimRep[] = [0.7, 0.5, 0.35].map((v) => ({ meanVel: v, romM: 0.45 }));
    const { got, fit, R, ry, lostFrames } = run(reps, 30, { R: 70, plateColor: 50 });
    expect(fit.found).toBe(true);
    expect(Math.abs(ry - R) / R).toBeLessThan(0.03);
    expect(lostFrames).toBe(0);
    expect(got.length).toBe(3);
    got.forEach((g, i) => expect(Math.abs(g.meanVel - reps[i].meanVel) / reps[i].meanVel).toBeLessThan(0.15));
  }, 60000);
});
