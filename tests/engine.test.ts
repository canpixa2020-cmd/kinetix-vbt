import { describe, it, expect } from 'vitest';
import { KinetixVBTEngine, RepMetrics, SetRecord } from '../src/engine/kinetix-vbt-engine';
import { createBarTrajectory, SimRep } from '../src/sim/barSimulator';

const RADIUS = 65;
const MPP = 0.45 / (RADIUS * 2);

function simulate(reps: SimRep[], fps: number, noisePx: number, seed = 42) {
  const got: RepMetrics[] = [];
  const eng = new KinetixVBTEngine({ plateRadiusPx: RADIUS }, { onRepCompleted: (r) => got.push(r) });
  const tr = createBarTrajectory(reps, { topYPx: 200, metersPerPx: MPP, noisePx, leadInSec: 1, seed });
  let started = false;
  for (let t = 0; t < tr.totalSec + 1; t += 1 / fps) {
    eng.feedExternalCoordinates(100, tr.yAt(t), 1000 + t * 1000);
    if (!started && t > 0.3) { eng.startSet(); started = true; }
  }
  return { eng, got };
}

const squat = [1.0, 0.8, 0.6, 0.45].map((v) => ({ meanVel: v, romM: 0.5 }));

describe('detecció de repeticions i VM', () => {
  for (const fps of [30, 60]) {
    for (const seed of [1, 2, 3, 4, 5]) {
      it(`sentadilla ${fps} fps, soroll 1,5 px (llavor ${seed})`, () => {
        const { got } = simulate(squat, fps, 1.5, seed);
        expect(got.length).toBe(4);
        const errs = got.map((g, i) => Math.abs(g.meanVel - squat[i].meanVel) / squat[i].meanVel);
        errs.forEach((e) => expect(e).toBeLessThan(0.25));
        expect(errs.reduce((a, b) => a + b, 0) / errs.length).toBeLessThan(0.12);
        got.forEach((g) => expect(Math.abs(g.romCm - 50)).toBeLessThanOrEqual(3));
      });
    }
  }

  it('press banca pesat amb punt de bloqueig: compta totes les reps', () => {
    const reps = [0.35, 0.28, 0.22].map((v) => ({ meanVel: v, romM: 0.4, stickingDip: 0.85 }));
    const { got } = simulate(reps, 60, 1.0);
    expect(got.length).toBe(3);
    got.forEach((g, i) => expect(Math.abs(g.meanVel - reps[i].meanVel) / reps[i].meanVel).toBeLessThan(0.15));
  });

  it('% pèrdua i stopSet()', () => {
    const { eng, got } = simulate(squat, 60, 0);
    expect(got[3].lossPct).toBeGreaterThan(45);
    const rec = eng.stopSet('Sentadilla', 100)!;
    expect(rec.reps.length).toBe(4);
    expect(rec.velocityLossPct).toBe(got[3].lossPct);
    expect(rec.avgRomCm).toBe(50);
  });

  it('un salt del tracking no compta com a repetició', () => {
    const got: RepMetrics[] = [];
    const eng = new KinetixVBTEngine({ plateRadiusPx: RADIUS }, { onRepCompleted: (r) => got.push(r) });
    const bottom = 200 + 0.5 / MPP;
    let t = 1000;
    for (let i = 0; i < 30; i++, t += 1000 / 30) eng.feedExternalCoordinates(100, bottom, t); // barra a baix
    eng.startSet();
    for (let i = 0; i < 60; i++, t += 1000 / 30) eng.feedExternalCoordinates(100, 200, t); // salt instantani a dalt
    expect(got.length).toBe(0);
    // i després una rep real es mesura bé
    const tr = createBarTrajectory([{ meanVel: 0.6, romM: 0.5 }], { topYPx: 200, metersPerPx: MPP, leadInSec: 0.5 });
    const t0 = t;
    for (let x = 0; x < tr.totalSec + 1; x += 1 / 30) eng.feedExternalCoordinates(100, tr.yAt(x), t0 + x * 1000);
    expect(got.length).toBe(1);
    expect(Math.abs(got[0].meanVel - 0.6) / 0.6).toBeLessThan(0.1);
  });

  it('stopSet sense reps retorna null', () => {
    const eng = new KinetixVBTEngine();
    eng.startSet();
    expect(eng.stopSet('X', 50)).toBeNull();
  });
});

describe('estimate1RM', () => {
  const mk = (kg: number, v: number, ex = 'Press banca'): SetRecord => ({
    id: kg, timestamp: '', exercise: ex, weightKg: kg, bestMeanVel: v, velocityLossPct: 0, avgRomCm: 40, reps: [],
  });
  it('perfil lineal exacte → 1RM on v = MVT', () => {
    // v = 1.5 - 0.0133·kg  →  v=0.17 a 100 kg
    const sets = [40, 60, 80].map((kg) => mk(kg, Number((1.5 - 0.0133 * kg).toFixed(4))));
    const r = KinetixVBTEngine.estimate1RM(sets, 'Press banca', 0.17);
    expect(r.estimated1RM).toBeCloseTo(100, 0);
  });
  it('menys de 2 càrregues → null', () => {
    expect(KinetixVBTEngine.estimate1RM([mk(60, 0.8)], 'Press banca').estimated1RM).toBeNull();
  });
});
