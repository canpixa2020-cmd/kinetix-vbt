import type { SetRecord } from '../engine/kinetix-vbt-engine';

/** Sèrie desada: SetRecord del motor + origen de les dades. */
export type StoredSet = SetRecord & { source: 'camera' | 'simulator' };

const SETS_KEY = 'kinetix.sets.v1';
const PREFS_KEY = 'kinetix.prefs.v1';

export interface Prefs {
  plateRadiusPx: number;
  plateDiameterCm: number;
  fatigueThreshold: number;
  mvtByExercise: Record<string, number>;
  exercise: string;
  weightKg: number;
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
export const loadPrefs = (fallback: Prefs): Prefs => ({ ...fallback, ...read<Partial<Prefs>>(PREFS_KEY, {}) });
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
