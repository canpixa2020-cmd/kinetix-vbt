import { describe, it, expect } from 'vitest';
import { computeProfile } from '../src/lib/profile';
import type { StoredSet } from '../src/lib/storage';

const NOW = Date.parse('2026-12-11T12:00:00Z');
const mk = (kg: number, v: number, daysAgo = 0, source: StoredSet['source'] = 'camera'): StoredSet => ({
  id: kg * 1000 + daysAgo, timestamp: new Date(NOW - daysAgo * 86400000).toISOString(), exercise: 'Press banca',
  weightKg: kg, bestMeanVel: v, velocityLossPct: 0, avgRomCm: 40, reps: [], source,
});
const opts = { days: 21, includeSimulated: false, now: NOW };

describe('computeProfile', () => {
  it('bloqueja l\'1RM amb menys de 3 càrregues', () => {
    const r = computeProfile([mk(40, 1.0), mk(60, 0.7)], 'Press banca', 0.17, opts);
    expect(r.shown1RM).toBeNull();
    expect(r.blockedReason).toMatch(/3 càrregues/);
  });
  it('fa servir l\'MVT de l\'exercici', () => {
    const sets = [mk(40, 0.968), mk(60, 0.702), mk(80, 0.436)]; // v = 1.5 - 0.0133·kg
    expect(computeProfile(sets, 'Press banca', 0.17, opts).shown1RM).toBeCloseTo(100, 0);
    expect(computeProfile(sets, 'Press banca', 0.3, opts).shown1RM).toBeCloseTo(90.2, 0);
  });
  it('exclou sèries antigues i simulades', () => {
    const sets = [mk(40, 0.968), mk(60, 0.702), mk(80, 0.436, 40), mk(80, 0.436, 0, 'simulator')];
    const r = computeProfile(sets, 'Press banca', 0.17, opts);
    expect(r.points.length).toBe(2);
    expect(r.shown1RM).toBeNull();
  });
  it('avisa d\'extrapolació llarga', () => {
    const sets = [mk(20, 1.234), mk(30, 1.101), mk(40, 0.968)];
    expect(computeProfile(sets, 'Press banca', 0.17, opts).warnings.join(' ')).toMatch(/extrapolació/);
  });
});
