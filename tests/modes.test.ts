import { describe, it, expect } from 'vitest';
import { MODES, POPULATION_EQUATIONS, computeTarget, getMode, populationVelocity, zoneFeedback } from '../src/lib/modes';
import { migratePrefs, Prefs } from '../src/lib/storage';

const forca = getMode('forca');
const own = { slope: -0.0133, intercept: 1.5, oneRM: 100 }; // v = 1.5 − 0.0133·kg → 0.17 a 100 kg

describe('equacions poblacionals (VM)', () => {
  it('la velocitat trobada reprodueix el %1RM de l\'equació publicada', () => {
    for (const [ex, eq] of Object.entries(POPULATION_EQUATIONS)) {
      for (const pct of [40, 60, 80, 90]) {
        const v = populationVelocity(ex, pct)!;
        expect(eq.a * v * v + eq.b * v + eq.c).toBeCloseTo(pct, 3);
      }
    }
  });
  it('la VM al 100 % coincideix amb la VM a l\'1RM publicada (±1 DE)', () => {
    expect(Math.abs(populationVelocity('Sentadilla', 100)! - 0.28)).toBeLessThan(0.04); // 0,28 ± 0,04
    expect(Math.abs(populationVelocity('Pes mort', 100)! - 0.24)).toBeLessThan(0.03); // 0,24 ± 0,03
  });
  it('més càrrega → menys velocitat', () => {
    expect(populationVelocity('Pes mort', 50)!).toBeGreaterThan(populationVelocity('Pes mort', 85)!);
  });
  it('press banca: sense equació verificada → null', () => {
    expect(populationVelocity('Press banca', 80)).toBeNull();
    expect(computeTarget(forca, 'Press banca', null)).toBeNull();
  });
});

describe('modes', () => {
  it('Lliure no té objectiu', () => {
    expect(computeTarget(getMode('lliure'), 'Sentadilla', own)).toBeNull();
  });
  it('mateix %1RM, velocitat diferent segons exercici', () => {
    const squat = computeTarget(forca, 'Sentadilla', null)!;
    const dl = computeTarget(forca, 'Pes mort', null)!;
    expect(squat.source).toBe('poblacio');
    expect(squat.vLow).not.toBeCloseTo(dl.vLow, 2);
  });
  it('perfil propi: té prioritat, dona velocitats i càrregues', () => {
    const t = computeTarget(forca, 'Press banca', own)!;
    expect(t.source).toBe('perfil');
    expect([t.kgMin, t.kgMax]).toEqual([80, 90]);
    expect(t.vHigh).toBeCloseTo(1.5 - 0.0133 * 80, 3);
  });
  it('feedback de zona i ajust de càrrega', () => {
    const t = computeTarget(forca, 'Press banca', own)!; // 0.303–0.436 m/s
    expect(zoneFeedback(0.38, t, own).status).toBe('zona');
    const fast = zoneFeedback(0.7, t, own);
    expect(fast.status).toBe('rapida');
    expect(fast.deltaKg).toBeGreaterThan(20);
    const slow = zoneFeedback(0.2, t, own);
    expect(slow.status).toBe('lenta');
    expect(slow.deltaKg!).toBeLessThan(0);
    expect(zoneFeedback(0.7, t, null).deltaKg).toBeNull();
  });
  it('overrides de paràmetres', () => {
    expect(getMode('potencia', { potencia: { pctMin: 30, pctMax: 50, vlStop: 5 } }).vlStop).toBe(5);
    expect(MODES.map((m) => m.id)).toEqual(['lliure', 'forca', 'potencia', 'hipertrofia']);
  });
});

describe('migració de preferències', () => {
  const base = { mvtByExercise: {}, mode: 'lliure', modeOverrides: {} } as unknown as Prefs;
  it('actualitza MVT per defecte antics però respecta els personalitzats', () => {
    const p = migratePrefs(base, { mvtByExercise: { Sentadilla: 0.3, 'Pes mort': 0.18, 'Press banca': 0.17 } });
    expect(p.mvtByExercise.Sentadilla).toBe(0.28);
    expect(p.mvtByExercise['Pes mort']).toBe(0.18);
    expect(p.mvtByExercise['Mitja sentadilla']).toBe(0.29);
  });
});
