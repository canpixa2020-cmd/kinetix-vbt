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
    scope: 'read,activity:read_all,profile:read_all',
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

export interface AtletaStrava {
  pes_kg: number | null;
  ftp: number | null;
}

/** Pes i FTP del perfil de Strava (cal el permís profile:read_all). */
export async function llegirAtleta(token: string): Promise<AtletaStrava> {
  const r = await fetch(`${API}/athlete`, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) return { pes_kg: null, ftp: null };
  const a = await r.json();
  return { pes_kg: a.weight || null, ftp: a.ftp || null };
}

/** Camps del detall d'activitat de l'API de Strava que es fan servir per classificar la intensitat. */
export interface DetallActivitat {
  sport_type?: string;
  moving_time?: number;
  distance?: number;
  average_speed?: number;
  average_watts?: number;
  weighted_average_watts?: number;
  device_watts?: boolean;
  suffer_score?: number | null;
  laps?: { moving_time?: number; elapsed_time?: number; average_speed?: number; average_watts?: number }[];
}

/**
 * Intensitat d'una activitat. Les mitjanes amaguen les sèries (una sessió de 400 m forts amb recuperacions
 * dona una FC mitjana de zona 2), per això es miren primer les voltes:
 * 1. Sèries: ≥ 4 min en voltes a ≥ 1,25× la velocitat mitjana (carrera) o ≥ 1,05× FTP (ciclisme amb potenciòmetre) → alta.
 * 2. Ciclisme amb potència: IF = potència (normalitzada si n'hi ha) / FTP: < 0,75 suau, < 0,88 moderada, si no alta.
 * 3. [Suposició] Sense res d'això: esforç relatiu de Strava per hora.
 */
export function classificarIntensitat(a: DetallActivitat, ftp: number | null): Intensitat {
  const durada = (a.moving_time ?? 0) / 60;
  const mitjana = a.average_speed ?? (a.distance && a.moving_time ? a.distance / a.moving_time : 0);
  const potencia = a.device_watts ? (a.weighted_average_watts ?? a.average_watts ?? null) : null;
  const ciclisme = /ride/i.test(a.sport_type ?? '');
  let segonsForts = 0;
  for (const l of a.laps ?? []) {
    const t = l.moving_time ?? l.elapsed_time ?? 0;
    if (ciclisme && potencia && ftp && (l.average_watts ?? 0) >= 1.05 * ftp) segonsForts += t;
    else if (!ciclisme && mitjana > 0 && (l.average_speed ?? 0) >= 1.25 * mitjana) segonsForts += t;
  }
  if (segonsForts >= 240) return 'alta';
  if (ciclisme && potencia && ftp) {
    const IF = potencia / ftp;
    return IF < 0.75 ? 'suau' : IF < 0.88 ? 'moderada' : 'alta';
  }
  if (!a.suffer_score || durada <= 0) return 'moderada';
  const perHora = a.suffer_score / (durada / 60);
  return perHora < 40 ? 'suau' : perHora < 90 ? 'moderada' : 'alta';
}

/** Activitats des de l'inici d'ahir (per cobrir la sessió prèvia d'un esmorzar). */
export async function importarActivitats(
  cfg: StravaConfig,
  tokens: StravaTokens,
  desarTokens: (t: StravaTokens) => void
): Promise<{ sessions: Sessio[]; atleta: AtletaStrava }> {
  const token = await tokenVigent(cfg, tokens, desarTokens);
  const atleta = await llegirAtleta(token);
  const ahir = new Date();
  ahir.setDate(ahir.getDate() - 1);
  ahir.setHours(0, 0, 0, 0);
  const cap = { Authorization: `Bearer ${token}` };
  const r = await fetch(`${API}/athlete/activities?after=${Math.floor(ahir.getTime() / 1000)}&per_page=50`, { headers: cap });
  if (!r.ok) throw new Error(`Strava: no s'han pogut llegir les activitats (${r.status}).`);
  const llista: any[] = await r.json();
  const sessions = await Promise.all(
    llista.map(async (a): Promise<Sessio> => {
      const durada = Math.round((a.moving_time ?? a.elapsed_time ?? 0) / 60);
      // Calories i voltes només surten al detall de l'activitat.
      let kcal: number | null = null;
      let detall: DetallActivitat = a;
      try {
        const d = await fetch(`${API}/activities/${a.id}`, { headers: cap });
        if (d.ok) {
          detall = await d.json();
          kcal = (detall as any).calories || null;
        }
      } catch { /* sense detall: s'estimarà per METs */ }
      // En ciclisme amb potència, kJ de treball ≈ kcal gastades (eficiència ~ 20-25 %).
      if (!kcal && a.kilojoules) kcal = Math.round(a.kilojoules);
      return {
        id: `strava-${a.id}`,
        tipus: a.sport_type || a.type || 'Activitat',
        inici: a.start_date,
        durada_min: durada,
        intensitat: classificarIntensitat(detall, atleta.ftp),
        kcal,
        font: 'strava',
      };
    })
  );
  return { sessions, atleta };
}
