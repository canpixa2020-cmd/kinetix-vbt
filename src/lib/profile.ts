import { KinetixVBTEngine } from '../engine/kinetix-vbt-engine';
import type { StoredSet } from './storage';

export interface ProfileResult {
  points: { kg: number; vel: number }[];
  slope: number;
  intercept: number;
  r2: number | null;
  estimated1RM: number | null;
  /** 1RM que es mostra a l'usuari: null si les dades no ho permeten amb fiabilitat. */
  shown1RM: number | null;
  warnings: string[];
  blockedReason: string | null;
}

export const MIN_LOADS = 3;

/**
 * Envolta KinetixVBTEngine.estimate1RM() amb les regles de fiabilitat:
 * finestra temporal (el perfil canvia amb l'entrenament), mínim de 3 càrregues,
 * MVT per exercici, R² i extrapolació.
 */
export function computeProfile(
  sets: StoredSet[],
  exercise: string,
  mvt: number,
  opts: { days: number; includeSimulated: boolean; now?: number }
): ProfileResult {
  const now = opts.now ?? Date.now();
  const since = now - opts.days * 86400000;
  const eligible = sets.filter(
    (s) =>
      s.exercise === exercise &&
      new Date(s.timestamp).getTime() >= since &&
      (opts.includeSimulated || s.source === 'camera')
  );

  const r = KinetixVBTEngine.estimate1RM(eligible, exercise, mvt);
  const warnings: string[] = [];
  let r2: number | null = null;

  if (r.points.length >= 2 && r.slope !== 0) {
    const mean = r.points.reduce((a, p) => a + p.vel, 0) / r.points.length;
    const ssTot = r.points.reduce((a, p) => a + (p.vel - mean) ** 2, 0);
    const ssRes = r.points.reduce((a, p) => a + (p.vel - (r.intercept + r.slope * p.kg)) ** 2, 0);
    r2 = ssTot > 0 ? 1 - ssRes / ssTot : null;
  }

  let blockedReason: string | null = null;
  if (r.points.length < MIN_LOADS) {
    blockedReason = `Calen almenys ${MIN_LOADS} càrregues diferents (ara: ${r.points.length}).`;
  } else if (r.slope >= -0.0005) {
    blockedReason = 'La velocitat no baixa en augmentar la càrrega: revisa les dades o la calibració.';
  } else if (r.estimated1RM === null) {
    blockedReason = "No s'ha pogut extrapolar un 1RM vàlid.";
  }

  if (!blockedReason) {
    if (r2 !== null && r2 < 0.9) warnings.push(`Ajust feble (R² = ${r2.toFixed(2)}): confiança baixa.`);
    const slowest = Math.min(...r.points.map((p) => p.vel));
    if (slowest - mvt > 0.4) {
      warnings.push(
        `La sèrie més lenta (${slowest.toFixed(2)} m/s) és lluny de l'MVT (${mvt.toFixed(2)} m/s): extrapolació llarga. Afegeix una càrrega més pesada.`
      );
    }
    const loads = r.points.map((p) => p.kg);
    const spread = (Math.max(...loads) - Math.min(...loads)) / Math.max(...loads);
    if (spread < 0.25) warnings.push('Les càrregues estan massa juntes: separa-les més (ex. 40-60-80 % de l\'1RM).');
  }

  return {
    ...r,
    r2,
    warnings,
    blockedReason,
    shown1RM: blockedReason ? null : r.estimated1RM,
  };
}
