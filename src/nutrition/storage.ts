import type { ApatDesat, PerfilIBloc, Sessio } from './types';
import type { StravaConfig, StravaTokens } from './strava';
import { MODEL_PER_DEFECTE } from './claude';

const K = {
  perfil: 'kinetix.nutri.perfil.v1',
  config: 'kinetix.nutri.config.v1',
  sessions: 'kinetix.nutri.sessions.v1',
  apats: 'kinetix.nutri.apats.v1',
  strava: 'kinetix.nutri.strava.v1',
};

export interface ConfigNutri {
  apiKey: string;
  model: string;
  strava: StravaConfig;
  /** true = l'usuari registra tots els àpats a l'app, i l'acumulat del dia és fiable. */
  registraTotsElsApats: boolean;
  /** Xat on es fa l'anàlisi gratuïta (mode sense API). */
  assistent: 'claude' | 'gemini';
}

export const PERFIL_PER_DEFECTE: PerfilIBloc = {
  pes_kg: 70,
  fase_temporada: 'base',
  disponibilitat_energetica_setmanal: 'adequada',
  percentatge_greix: null,
  objectiu: 'manteniment',
};

export const CONFIG_PER_DEFECTE: ConfigNutri = {
  apiKey: '',
  model: MODEL_PER_DEFECTE,
  strava: { clientId: '', clientSecret: '' },
  registraTotsElsApats: false,
  assistent: 'claude',
};

function llegir<T>(clau: string, perDefecte: T): T {
  try {
    const raw = localStorage.getItem(clau);
    return raw ? { ...perDefecte, ...JSON.parse(raw) } : perDefecte;
  } catch {
    return perDefecte;
  }
}
function llegirLlista<T>(clau: string): T[] {
  try {
    const raw = localStorage.getItem(clau);
    return raw ? (JSON.parse(raw) as T[]) : [];
  } catch {
    return [];
  }
}
const escriure = (clau: string, v: unknown) => {
  try { localStorage.setItem(clau, JSON.stringify(v)); } catch { /* espai ple */ }
};

export const carregarPerfil = () => llegir(K.perfil, PERFIL_PER_DEFECTE);
export const desarPerfil = (p: PerfilIBloc) => escriure(K.perfil, p);
export const carregarConfig = () => llegir(K.config, CONFIG_PER_DEFECTE);
export const desarConfig = (c: ConfigNutri) => escriure(K.config, c);
export const carregarSessions = () => llegirLlista<Sessio>(K.sessions);
export const desarSessions = (s: Sessio[]) => escriure(K.sessions, s);
export const carregarApats = () => llegirLlista<ApatDesat>(K.apats);
/** No es desa la imatge: només el resultat (localStorage té ~5 MB). */
export const desarApats = (a: ApatDesat[]) => escriure(K.apats, a.slice(-300));
export function carregarTokensStrava(): StravaTokens | null {
  try {
    const raw = localStorage.getItem(K.strava);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
export const desarTokensStrava = (t: StravaTokens | null) =>
  t ? escriure(K.strava, t) : localStorage.removeItem(K.strava);
