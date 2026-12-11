/**
 * Modos de entrenamiento basados en velocidad.
 * Cada modo se define por un rango de %1RM y una pérdida de velocidad (VL) máxima por serie.
 * La velocidad objetivo se calcula con el perfil carga-velocidad propio del usuario si existe;
 * si no, con tablas poblacionales por ejercicio (aproximadas).
 */
export type ModeId = 'lliure' | 'forca' | 'potencia' | 'hipertrofia';

export interface ModeParams {
  pctMin: number; // % 1RM
  pctMax: number;
  vlStop: number; // % de pérdida de velocidad para parar la serie
}

export interface TrainingMode extends ModeParams {
  id: ModeId;
  name: string;
  cue: string;
}

/** Valores de partida de la literatura VBT (González-Badillo, Pareja-Blanco y otros). Editables. */
export const MODES: TrainingMode[] = [
  { id: 'lliure', name: 'Lliure', pctMin: 0, pctMax: 0, vlStop: 20, cue: 'Sense objectiu: només mesura.' },
  { id: 'forca', name: 'Força màxima', pctMin: 80, pctMax: 90, vlStop: 15, cue: 'Càrrega alta, poques reps, cada rep a màxima intenció.' },
  { id: 'potencia', name: 'Potència', pctMin: 40, pctMax: 60, vlStop: 10, cue: 'Mou la barra tan ràpid com puguis. Atura abans de frenar.' },
  { id: 'hipertrofia', name: 'Hipertròfia funcional', pctMin: 65, pctMax: 80, vlStop: 25, cue: 'Càrrega moderada i més fatiga acumulada, sense arribar al fallo.' },
];

export const getMode = (id: ModeId, overrides?: Partial<Record<ModeId, ModeParams>>): TrainingMode => {
  const base = MODES.find((m) => m.id === id) ?? MODES[0];
  return { ...base, ...(overrides?.[id] ?? {}) };
};

/**
 * Ecuaciones generales %1RM = a·VM² + b·VM + c en VELOCIDAD MEDIA (VM, la que mide el motor),
 * copiadas de los textos completos (grupo González-Badillo / Pallarés):
 *  - Sentadillas: Martínez-Cava A, Morán-Navarro R, Sánchez-Medina L, González-Badillo JJ, Pallarés JG.
 *    Velocity- and power-load relationships in the half, parallel and full back squat. J Sports Sci 2019;37(10):1088-96.
 *  - Peso muerto: Morán-Navarro R, Martínez-Cava A, Escribano-Peñas P, Courel-Ibáñez J.
 *    Load-velocity relationship of the deadlift exercise. Eur J Sport Sci 2021;21(5).
 *  - Press militar: Hernández-Belmonte A, Martínez-Cava A, Morán-Navarro R, Courel-Ibáñez J, Pallarés JG.
 *    A comprehensive analysis of the velocity-based method in the shoulder press exercise. Biol Sport 2021;38(2):235-43.
 * Press banca: no se ha obtenido una ecuación verificada en VM de este grupo (las disponibles están en MPV),
 * así que su objetivo solo se calcula con el perfil propio.
 */
export interface PopulationEquation {
  a: number;
  b: number;
  c: number;
  source: string;
}

export const POPULATION_EQUATIONS: Record<string, PopulationEquation> = {
  Sentadilla: { a: -12.266, b: -82.567, c: 124.75, source: 'Martínez-Cava et al. 2019 (sentadilla completa)' },
  'Sentadilla paral·lela': { a: 9.548, b: -123.46, c: 137.74, source: 'Martínez-Cava et al. 2019 (paral·lela)' },
  'Mitja sentadilla': { a: 44.314, b: -180.0, c: 148.53, source: 'Martínez-Cava et al. 2019 (mitja)' },
  'Pes mort': { a: 3.129, b: -82.178, c: 120.38, source: 'Morán-Navarro et al. 2021' },
  'Press militar': { a: 10.592, b: -77.083, c: 115.35, source: 'Hernández-Belmonte et al. 2021' },
};

/** VM (m/s) que corresponde a un %1RM según la ecuación general; null si el ejercicio no tiene ecuación. */
export function populationVelocity(exercise: string, pct: number): number | null {
  const eq = POPULATION_EQUATIONS[exercise];
  if (!eq) return null;
  const load = (v: number) => eq.a * v * v + eq.b * v + eq.c;
  // La carga decrece monótonamente con la velocidad en 0–2 m/s para todas las ecuaciones: bisección.
  let lo = 0, hi = 2;
  if (pct >= load(lo)) return lo;
  if (pct <= load(hi)) return hi;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (load(mid) > pct) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

export interface OwnProfile {
  slope: number; // m/s por kg (negativa)
  intercept: number;
  oneRM: number;
}

export interface ModeTarget {
  vLow: number; // VM al %max (más lenta)
  vHigh: number; // VM al %min (más rápida)
  kgMin: number | null;
  kgMax: number | null;
  source: 'perfil' | 'poblacio';
  sourceLabel: string;
}

const round25 = (kg: number) => Math.round(kg / 2.5) * 2.5;

export function computeTarget(mode: TrainingMode, exercise: string, own: OwnProfile | null): ModeTarget | null {
  if (mode.id === 'lliure') return null;
  if (own) {
    const v = (pct: number) => own.intercept + own.slope * ((pct / 100) * own.oneRM);
    return {
      vLow: v(mode.pctMax),
      vHigh: v(mode.pctMin),
      kgMin: round25((mode.pctMin / 100) * own.oneRM),
      kgMax: round25((mode.pctMax / 100) * own.oneRM),
      source: 'perfil',
      sourceLabel: 'el teu perfil càrrega-velocitat',
    };
  }
  const vLow = populationVelocity(exercise, mode.pctMax);
  const vHigh = populationVelocity(exercise, mode.pctMin);
  if (vLow === null || vHigh === null) return null; // sense equació verificada: cal perfil propi
  return { vLow, vHigh, kgMin: null, kgMax: null, source: 'poblacio', sourceLabel: POPULATION_EQUATIONS[exercise].source };
}

export interface ZoneFeedback {
  status: 'zona' | 'rapida' | 'lenta';
  /** Ajuste de carga sugerido (kg, redondeado a 2,5) si hay perfil propio. */
  deltaKg: number | null;
}

/** Se evalúa con la mejor VM de la serie (normalmente la 1ª o 2ª rep): es la que refleja la carga, no la fatiga. */
export function zoneFeedback(bestVm: number, target: ModeTarget, own: OwnProfile | null): ZoneFeedback {
  const tol = 0.02; // margen para no oscilar en el borde
  if (bestVm >= target.vLow - tol && bestVm <= target.vHigh + tol) return { status: 'zona', deltaKg: null };
  const mid = (target.vLow + target.vHigh) / 2;
  const deltaKg = own && own.slope < 0 ? round25((mid - bestVm) / own.slope) : null;
  return { status: bestVm > target.vHigh ? 'rapida' : 'lenta', deltaKg };
}
