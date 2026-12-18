// Crida a l'API de Claude des del navegador amb la clau de l'usuari (ús personal).
// Per distribuir l'app a altres persones, aquesta crida ha d'anar a un backend propi: la clau no pot viatjar a un client.
import Anthropic from '@anthropic-ai/sdk';
import PROMPT from '../../docs/prompts/nutricio_prompt.txt?raw';
import { RESULTAT_SCHEMA, esResultatValid } from './schema';
import { contextCalculat, postProcessar } from './engine';
import type { ContextApat, ResultatNutricio } from './types';

export const MODEL_PER_DEFECTE = 'claude-opus-5-5';

export interface ImatgeB64 {
  media_type: 'image/jpeg' | 'image/png' | 'image/webp';
  data: string;
}

export class ErrorAnalisi extends Error {}

export async function analitzarPlat(opts: {
  apiKey: string;
  model: string;
  imatge?: ImatgeB64 | null;
  descripcio?: string;
  ctx: ContextApat;
  signal?: AbortSignal;
}): Promise<{ resultat: ResultatNutricio; cru: ResultatNutricio }> {
  if (!opts.apiKey) throw new ErrorAnalisi("Falta la clau de l'API de Claude (Configuració).");
  const descripcio = opts.descripcio?.trim() ?? '';
  if (!opts.imatge && !descripcio) throw new ErrorAnalisi('Fes una foto o descriu el que has menjat.');
  const client = new Anthropic({ apiKey: opts.apiKey, dangerouslyAllowBrowser: true });

  const context = contextCalculat(opts.ctx);
  const text =
    (opts.imatge ? 'Analitza el plat de la imatge amb aquest context. ' : 'Analitza l\'àpat descrit amb aquest context. ') +
    "Els valors de 'calculat_per_l_app' són definitius: el teu text ha de ser coherent amb ells.\n\n" +
    JSON.stringify(context, null, 2) +
    (descripcio ? '\n\n' + instruccioDescripcio(descripcio, !!opts.imatge) : '');

  let resposta;
  try {
    resposta = await client.beta.messages.create(
      {
        model: opts.model || MODEL_PER_DEFECTE,
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system: [{ type: 'text', text: PROMPT, cache_control: { type: 'ephemeral' } }],
        output_config: { effort: 'medium', format: { type: 'json_schema', schema: RESULTAT_SCHEMA } },
        messages: [
          {
            role: 'user',
            content: opts.imatge
              ? [
                  { type: 'image', source: { type: 'base64', media_type: opts.imatge.media_type, data: opts.imatge.data } },
                  { type: 'text', text },
                ]
              : [{ type: 'text', text }],
          },
        ],
      },
      { signal: opts.signal }
    );
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new ErrorAnalisi("Clau de l'API no vàlida.");
    if (e instanceof Anthropic.PermissionDeniedError) throw new ErrorAnalisi('La clau no té permís per a aquest model.');
    if (e instanceof Anthropic.NotFoundError) throw new ErrorAnalisi(`Model no disponible: ${opts.model}.`);
    if (e instanceof Anthropic.RateLimitError) throw new ErrorAnalisi("Límit de peticions de l'API: torna-ho a provar d'aquí a un moment.");
    if (e instanceof Anthropic.BadRequestError) throw new ErrorAnalisi(`Petició rebutjada: ${e.message}`);
    if (e instanceof Anthropic.APIConnectionError) throw new ErrorAnalisi("No s'ha pogut connectar amb l'API (xarxa o CORS).");
    if (e instanceof Anthropic.APIError) throw new ErrorAnalisi(`Error de l'API (${e.status}): ${e.message}`);
    throw e;
  }

  if (resposta.stop_reason === 'refusal') throw new ErrorAnalisi("El model ha refusat analitzar l'àpat.");
  if (resposta.stop_reason === 'max_tokens') throw new ErrorAnalisi('Resposta tallada (max_tokens). Torna-ho a provar.');
  const bloc = resposta.content.find((b) => b.type === 'text');
  if (!bloc || bloc.type !== 'text') throw new ErrorAnalisi('Resposta sense contingut.');
  let cru: unknown;
  try {
    cru = JSON.parse(bloc.text);
  } catch {
    throw new ErrorAnalisi('La resposta no és un JSON vàlid.');
  }
  if (!esResultatValid(cru)) throw new ErrorAnalisi("La resposta no segueix l'estructura esperada.");
  return { resultat: postProcessar(cru as ResultatNutricio, opts.ctx), cru: cru as ResultatNutricio };
}

/** Redueix la foto a ≤ 1568 px de costat llarg (mida útil màxima de visió) i la codifica en JPEG. */
export async function prepararImatge(file: File): Promise<{ imatge: ImatgeB64; url: string }> {
  const bitmap = await createImageBitmap(file);
  const escala = Math.min(1, 1568 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * escala);
  canvas.height = Math.round(bitmap.height * escala);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const url = canvas.toDataURL('image/jpeg', 0.85);
  return { imatge: { media_type: 'image/jpeg', data: url.split(',')[1] }, url };
}

// ---------- Mode subscripció (sense API): l'usuari fa l'anàlisi al xat de Claude ----------

/** Text per enganxar al xat de Claude amb la foto: prompt complet + context calculat per l'app. */
export function construirTextXat(ctx: ContextApat, descripcio?: string, ambFoto = true): string {
  const d = descripcio?.trim() ?? '';
  return (
    PROMPT +
    '\n\nCONTEXT DE L\'USUARI (els valors de "calculat_per_l_app" són definitius: el teu text ha de ser coherent amb ells):\n' +
    JSON.stringify(contextCalculat(ctx), null, 2) +
    '\n\n' +
    (d ? instruccioDescripcio(d, ambFoto) : 'Analitza el plat de la foto adjunta.') +
    " Respon NOMÉS amb l'objecte JSON de l'estructura obligatòria, sense cap text abans ni després."
  );
}

/** Instrucció quan l'usuari descriu l'àpat per text (sense foto, o com a complement de la foto). */
export function instruccioDescripcio(descripcio: string, ambFoto: boolean): string {
  if (ambFoto) return `Analitza el plat de la foto adjunta. L'usuari hi afegeix aquesta descripció, que té prioritat sobre el que es veu: «${descripcio}».`;
  return (
    `No hi ha foto: l'usuari descriu el que ha menjat: «${descripcio}». ` +
    'Identifica cada aliment de la descripció; si no diu la quantitat, fes servir una ració habitual i indica-ho a les notes de l\'aliment. ' +
    'Si es menciona oli, salsa o una cocció amb greix, comptabilitza-ho com a aliment propi. ' +
    'Posa "imatge_valida" a true si la descripció és de menjar. El nivell de confiança màxim és "mitjana" (no hi ha cap verificació visual).'
  );
}

// ---------- Enllaç d'importació (resultat calculat fora de l'app, p. ex. a una conversa amb Claude) ----------

export interface PaquetImportacio {
  /** Hora de l'àpat "HH:MM". */
  h?: string;
  /** Resposta del model (estructura del prompt). */
  r: unknown;
}

function b64urlAText(b64: string): string {
  const net = b64.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(net + '==='.slice((net.length + 3) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

export function textAB64url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Llegeix "#importa=<base64url(JSON)>" d'un hash d'URL. Retorna null si el hash no és d'importació. */
export function llegirPaquetImportacio(hash: string): PaquetImportacio | null {
  const m = /^#?importa=([A-Za-z0-9_-]+)$/.exec(hash.trim());
  if (!m) return null;
  let paquet: unknown;
  try {
    paquet = JSON.parse(b64urlAText(m[1]));
  } catch {
    throw new ErrorAnalisi("L'enllaç d'importació està malmès. Demana'n un de nou.");
  }
  if (!paquet || typeof paquet !== 'object' || !('r' in paquet)) throw new ErrorAnalisi("L'enllaç no conté cap resultat.");
  const p = paquet as PaquetImportacio;
  if (p.h !== undefined && !/^\d{2}:\d{2}$/.test(p.h)) throw new ErrorAnalisi("L'hora de l'enllaç no és vàlida.");
  return p;
}

/** Valida i post-processa el resultat d'un paquet d'importació amb el context actual de l'usuari. */
export function resultatImportat(p: PaquetImportacio, ctx: ContextApat): ResultatNutricio {
  if (!esResultatValid(p.r)) throw new ErrorAnalisi("El resultat de l'enllaç no segueix l'estructura esperada.");
  return postProcessar(p.r as ResultatNutricio, ctx);
}

/** Llegeix la resposta enganxada del xat (pot venir amb ```json o text al voltant) i la post-processa. */
export function llegirRespostaXat(text: string, ctx: ContextApat): ResultatNutricio {
  const net = text.replace(/```(?:json)?/gi, '');
  const ini = net.indexOf('{');
  const fi = net.lastIndexOf('}');
  if (ini < 0 || fi <= ini) throw new ErrorAnalisi("No hi ha cap JSON al text enganxat. Copia la resposta sencera del xat.");
  const tros = net.slice(ini, fi + 1);
  let cru: unknown;
  try {
    cru = JSON.parse(tros);
  } catch {
    // Relliscades habituals d'altres xats (p. ex. Gemini): cometes tipogràfiques i comes finals.
    try {
      cru = JSON.parse(tros.replace(/[\u201C\u201D]/g, '"').replace(/,\s*([}\]])/g, '$1'));
    } catch {
      cru = undefined;
    }
  }
  if (cru === undefined) {
    throw new ErrorAnalisi('El JSON enganxat està incomplet o malformat. Torna a copiar la resposta sencera.');
  }
  if (!esResultatValid(cru)) throw new ErrorAnalisi("La resposta no segueix l'estructura esperada. Demana al xat que respongui només amb el JSON.");
  return postProcessar(cru as ResultatNutricio, ctx);
}
