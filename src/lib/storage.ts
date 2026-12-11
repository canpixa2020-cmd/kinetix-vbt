import type { SetRecord } from '../engine/kinetix-vbt-engine';
import { DEFAULT_EXERCISES, LEGACY_DEFAULT_MVT } from './exercises';
import type { ModeId, ModeParams } from './modes';

/** Sèrie desada: SetRecord del motor + origen de les dades + mode d'entrenament (opcional: sèries antigues no en tenen). */
export type StoredSet = SetRecord & { source: 'camera' | 'simulator'; mode?: ModeId };

const SETS_KEY = 'kinetix.sets.v1';
const PREFS_KEY = 'kinetix.prefs.v1';

export interface Prefs {
  plateRadiusPx: number;
  plateDiameterCm: number;
  fatigueThreshold: number;
  mvtByExercise: Record<string, number>;
  exercise: string;
  weightKg: number;
  mode: ModeId;
  modeOverrides: Partial<Record<ModeId, ModeParams>>;
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export const loadSets = (): StoredSet[] => read<StoredSet[]>(SETS_KEY, []);
export const saveSets = (sets: StoredSet[]) => localStorage.setItem(SETS_KEY, JSON.stringify(sets));
export function loadPrefs(fallback: Prefs): Prefs {
  const stored = read<Partial<Prefs>>(PREFS_KEY, {});
  return migratePrefs(fallback, stored);
}

/**
 * Combina preferències desades amb les per defecte: afegeix exercicis nous i actualitza els MVT
 * que l'usuari no havia tocat (valors per defecte antics) als nous valors amb font.
 */
export function migratePrefs(fallback: Prefs, stored: Partial<Prefs>): Prefs {
  const mvt: Record<string, number> = Object.fromEntries(DEFAULT_EXERCISES.map((e) => [e.name, e.mvt]));
  for (const [name, v] of Object.entries(stored.mvtByExercise ?? {})) {
    if (LEGACY_DEFAULT_MVT[name] !== undefined && v === LEGACY_DEFAULT_MVT[name]) continue;
    mvt[name] = v;
  }
  return { ...fallback, ...stored, mvtByExercise: mvt, modeOverrides: stored.modeOverrides ?? {} };
}
export const savePrefs = (p: Prefs) => localStorage.setItem(PREFS_KEY, JSON.stringify(p));

export async function exportSetsJson(sets: StoredSet[]) {
  const name = `kinetix-series-${new Date().toISOString().slice(0, 10)}.json`;
  const blob = new Blob([JSON.stringify(sets, null, 2)], { type: 'application/json' });
  // iPhone (app a la pantalla d'inici): una descàrrega pot deixar l'usuari atrapat sense botó enrere.
  // Fem servir el full de compartir d'iOS (Desa a Fitxers, AirDrop, Mail...).
  const file = new File([blob], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'Sèries Kinetix' });
    } catch {
      /* l'usuari ha cancel·lat */
    }
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
