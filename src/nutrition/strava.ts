// Importació d'activitats de Strava amb l'aplicació d'API pròpia de l'usuari (client_id + client_secret).
// Ús personal: el client_secret queda al dispositiu. Per distribuir l'app, l'intercanvi de tokens ha d'anar a un backend.
import type { Intensitat, Sessio } from './types';

export interface StravaConfig {
  clientId: string;
  clientSecret: string;
}

export interface StravaTokens {
  access_token: string;
  refresh_token: string;
  expires_at: number; // segons UNIX
}

const AUTH = 'https://www.strava.com/oauth/authorize';
const TOKEN = 'https://www.strava.com/oauth/token';
const API = 'https://www.strava.com/api/v3';

export const redirectUri = () => location.origin + location.pathname;

export function urlAutoritzacio(cfg: StravaConfig): string {
  const p = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: redirectUri(),
    response_type: 'code',
    approval_prompt: 'auto',
    scope: 'activity:read_all',
    state: 'kx-nutri',
  });
  return `${AUTH}?${p}`;
}

async function demanarToken(body: Record<string, string>): Promise<StravaTokens> {
  const r = await fetch(TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`Strava ha rebutjat l'autorització (${r.status}).`);
  const j = await r.json();
  return { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: j.expires_at };
}

/** Si la URL porta ?code=… de tornada de Strava, l'intercanvia per tokens i neteja la URL. */
export async function completarAutoritzacio(cfg: StravaConfig): Promise<StravaTokens | null> {
  const q = new URLSearchParams(location.search);
  const code = q.get('code');
  if (!code || q.get('state') !== 'kx-nutri') return null;
  history.replaceState(null, '', redirectUri());
  if (!(q.get('scope') ?? '').includes('activity:read')) throw new Error("Cal acceptar el permís de lectura d'activitats a Strava.");
  return demanarToken({ client_id: cfg.clientId, client_secret: cfg.clientSecret, code, grant_type: 'authorization_code' });
}

async function tokenVigent(cfg: StravaConfig, t: StravaTokens, desar: (t: StravaTokens) => void): Promise<string> {
  if (t.expires_at - 60 > Date.now() / 1000) return t.access_token;
  const nou = await demanarToken({
    client_id: cfg.clientId, client_secret: cfg.clientSecret, refresh_token: t.refresh_token, grant_type: 'refresh_token',
  });
  desar(nou);
  return nou.access_token;
}

/**
 * [Suposició] Intensitat a partir de l'esforç relatiu de Strava per hora (suffer_score).
 * Sense esforç relatiu: moderada. L'usuari la pot corregir a la llista.
 */
export function intensitatDeStrava(sufferScore: number | null | undefined, duradaMin: number): Intensitat {
  if (!sufferScore || duradaMin <= 0) return 'moderada';
  const perHora = sufferScore / (duradaMin / 60);
  return perHora < 40 ? 'suau' : perHora < 90 ? 'moderada' : 'alta';
}

/** Activitats des de l'inici d'ahir (per cobrir la sessió prèvia d'un esmorzar). */
export async function importarActivitats(
  cfg: StravaConfig,
  tokens: StravaTokens,
  desarTokens: (t: StravaTokens) => void
): Promise<Sessio[]> {
  const token = await tokenVigent(cfg, tokens, desarTokens);
  const ahir = new Date();
  ahir.setDate(ahir.getDate() - 1);
  ahir.setHours(0, 0, 0, 0);
  const cap = { Authorization: `Bearer ${token}` };
  const r = await fetch(`${API}/athlete/activities?after=${Math.floor(ahir.getTime() / 1000)}&per_page=50`, { headers: cap });
  if (!r.ok) throw new Error(`Strava: no s'han pogut llegir les activitats (${r.status}).`);
  const llista: any[] = await r.json();
  return Promise.all(
    llista.map(async (a): Promise<Sessio> => {
      const durada = Math.round((a.moving_time ?? a.elapsed_time ?? 0) / 60);
      // Les calories només surten al detall de l'activitat.
      let kcal: number | null = null;
      try {
        const d = await fetch(`${API}/activities/${a.id}`, { headers: cap });
        if (d.ok) kcal = (await d.json()).calories || null;
      } catch { /* sense detall: s'estimarà per METs */ }
      // En ciclisme amb potència, kJ de treball ≈ kcal gastades (eficiència ~ 20-25 %).
      if (!kcal && a.kilojoules) kcal = Math.round(a.kilojoules);
      return {
        id: `strava-${a.id}`,
        tipus: a.sport_type || a.type || 'Activitat',
        inici: a.start_date,
        durada_min: durada,
        intensitat: intensitatDeStrava(a.suffer_score, durada),
        kcal,
        font: 'strava',
      };
    })
  );
}
