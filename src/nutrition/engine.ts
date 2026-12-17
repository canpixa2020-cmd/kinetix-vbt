// Càlculs deterministes. El model identifica aliments i redacta; aquí es decideixen els números
// i les regles del prompt (dades absents, mode, finestra, pisos de RED-S, balanç).
import type {
  ContextApat, ObjectiuComposicio, EstatFinestra, Intensitat, Macros, ModeApat, NivellAlerta, PerfilIBloc, ResultatNutricio, Sessio,
} from './types';

const MIN = 60_000;
const NIVELLS: NivellAlerta[] = ['cap', 'baix', 'moderat', 'alt'];
const MET: Record<Intensitat, number> = { suau: 6, moderada: 9, alta: 12 };

export const fiSessio = (s: Sessio) => new Date(new Date(s.inici).getTime() + s.durada_min * MIN);
export const esExigent = (s: Sessio) => s.intensitat === 'alta' || s.durada_min >= 90;
const r1 = (x: number) => Math.round(x * 10) / 10;
const maxNivell = (a: NivellAlerta, b: NivellAlerta) => (NIVELLS.indexOf(a) >= NIVELLS.indexOf(b) ? a : b);
const minNivell = (a: NivellAlerta, b: NivellAlerta) => (NIVELLS.indexOf(a) <= NIVELLS.indexOf(b) ? a : b);

/** Despesa d'una sessió: la registrada o una estimació per METs (kcal ≈ MET × kg × h). */
export function kcalSessio(s: Sessio, pesKg: number): number {
  if (s.kcal != null && s.kcal > 0) return s.kcal;
  return Math.round((MET[s.intensitat] * pesKg * s.durada_min) / 60);
}

/** Sessió acabada més recent (fins a 24 h abans de l'àpat) i propera sessió (fins a 24 h després). */
export function sessionsClau(ctx: ContextApat): { previa: Sessio | null; propera: Sessio | null } {
  const t = new Date(ctx.hora_apat).getTime();
  let previa: Sessio | null = null;
  let propera: Sessio | null = null;
  for (const s of ctx.sessions) {
    const ini = new Date(s.inici).getTime();
    const fi = fiSessio(s).getTime();
    if (fi <= t && t - fi <= 24 * 60 * MIN && (!previa || fi > fiSessio(previa).getTime())) previa = s;
    if (ini > t && ini - t <= 24 * 60 * MIN && (!propera || ini < new Date(propera.inici).getTime())) propera = s;
  }
  return { previa, propera };
}

/** Objectius per àpat en g/kg (Vitale & Getzin 2019; Burke 2011). */
export function objectiusApat(pesKg: number) {
  return {
    proteina: { min: r1(0.25 * pesKg), obj: r1(0.3 * pesKg), max: r1(0.4 * pesKg) },
    choRecuperacio: { min: r1(1.0 * pesKg), max: r1(1.2 * pesKg) },
  };
}

/** Objectius diaris: CHO segons la càrrega del dia (Burke 2011), proteïna 1,6–2,0 g/kg, kcal estimades. */
export function objectiusDia(perfil: PerfilIBloc, sessionsDelDia: Sessio[]) {
  const minuts = sessionsDelDia.reduce((a, s) => a + s.durada_min, 0);
  const algunaAlta = sessionsDelDia.some((s) => s.intensitat === 'alta');
  let rang: [number, number];
  let carrega: string;
  if (minuts === 0) { rang = [3, 5]; carrega = 'descans'; }
  else if (minuts < 60 && !algunaAlta) { rang = [3, 5]; carrega = 'lleugera'; }
  else if (minuts <= 75) { rang = [5, 7]; carrega = 'moderada'; }
  else if (minuts <= 240) { rang = [6, 10]; carrega = 'alta'; }
  else { rang = [8, 12]; carrega = 'molt alta'; }
  const posicio = perfil.fase_temporada === 'carrega' || perfil.fase_temporada === 'competicio' ? 0.75 : 0.5;
  const choGkg = rang[0] + (rang[1] - rang[0]) * posicio;
  const kcalExercici = sessionsDelDia.reduce((a, s) => a + kcalSessio(s, perfil.pes_kg), 0);
  // [Suposició] Sense edat ni alçada: despesa basal + activitat diària ≈ 24 kcal/kg × 1,5.
  const kcalBase = Math.round(24 * perfil.pes_kg * 1.5);
  return {
    carrega,
    cho_gkg: rang,
    carbohidrats_g: Math.round(choGkg * perfil.pes_kg),
    proteina_g: Math.round(1.8 * perfil.pes_kg),
    kcal: kcalBase + kcalExercici,
    kcal_exercici: kcalExercici,
  };
}

/**
 * Objectiu diari segons dèficit, manteniment o superàvit.
 * - Dèficit: −15 % (màx. 500 kcal), però mai per sota de 30 kcal/kg de massa lliure de greix de disponibilitat
 *   energètica (llindar de baixa disponibilitat, IOC RED-S). Proteïna 2,2 g/kg per preservar massa magra (Helms 2014).
 * - Superàvit: +10 % (250–500 kcal).
 * - Els CHO segueixen la càrrega d'entrenament (Impey 2018); el dèficit surt primer del greix (mínim 0,8 g/kg).
 */
export function objectiuDiari(perfil: PerfilIBloc, sessionsDelDia: Sessio[]) {
  const base = objectiusDia(perfil, sessionsDelDia);
  const objectiu: ObjectiuComposicio = perfil.objectiu ?? 'manteniment';
  const pes = perfil.pes_kg;
  const pg = perfil.percentatge_greix;
  const mlgEstimada = pg == null || pg <= 0 || pg >= 60;
  // [Suposició] Sense % de greix: 15 %.
  const mlg = pes * (1 - (mlgEstimada ? 15 : pg!) / 100);
  const avisos: string[] = [];
  let kcal = base.kcal;
  if (objectiu === 'deficit') {
    kcal = base.kcal - Math.min(500, Math.round(base.kcal * 0.15));
    const minim = Math.round(30 * mlg + base.kcal_exercici);
    if (kcal < minim) {
      kcal = minim;
      avisos.push(`Dèficit limitat a ${base.kcal - minim} kcal: menjar menys et deixaria per sota de 30 kcal/kg de massa magra (risc de RED-S).`);
    }
  } else if (objectiu === 'superavit') {
    kcal = base.kcal + Math.min(500, Math.max(250, Math.round(base.kcal * 0.1)));
  }
  const proteina = Math.round((objectiu === 'deficit' ? 2.2 : 1.8) * pes);
  let cho = base.carbohidrats_g;
  const greixMin = 0.8 * pes;
  let greix = (kcal - 4 * proteina - 4 * cho) / 9;
  if (greix < greixMin) {
    cho = Math.max(Math.round(base.cho_gkg[0] * pes), Math.round((kcal - 4 * proteina - 9 * greixMin) / 4));
    greix = (kcal - 4 * proteina - 4 * cho) / 9;
    if (greix < greixMin - 1) avisos.push("Amb aquest entrenament no hi ha marge per al dèficit sense baixar dels mínims de CHO i greix: prioritza menjar suficient.");
  }
  // Superàvit o dies de descans: si el greix passa del 35 % de les kcal, l'excés va a CHO (fins al màxim del rang).
  const greixMax = (0.35 * kcal) / 9;
  if (greix > greixMax) {
    const choMax = Math.round(base.cho_gkg[1] * pes);
    cho = Math.min(choMax, cho + Math.round(((greix - greixMax) * 9) / 4));
    greix = (kcal - 4 * proteina - 4 * cho) / 9;
  }
  if (mlgEstimada && objectiu === 'deficit') avisos.push('Sense % de greix, el límit de seguretat suposa un 15 %.');
  return {
    objectiu,
    carrega: base.carrega,
    kcal_manteniment: base.kcal,
    kcal_exercici: base.kcal_exercici,
    kcal,
    ajust: kcal - base.kcal,
    proteina_g: proteina,
    carbohidrats_g: cho,
    greixos_g: Math.max(0, Math.round(greix)),
    avisos,
  };
}

export type ObjectiuDiari = ReturnType<typeof objectiuDiari>;

/** Balanç del dia: consumit vs objectiu. Valors positius = el que falta; negatius = excés. */
export function balancDia(obj: ObjectiuDiari, consumit: Macros) {
  const falta = {
    kcal: obj.kcal - consumit.kcal,
    proteina_g: r1(obj.proteina_g - consumit.proteina_g),
    carbohidrats_g: r1(obj.carbohidrats_g - consumit.carbohidrats_g),
    greixos_g: r1(obj.greixos_g - consumit.greixos_g),
  };
  const marge = Math.max(100, obj.kcal * 0.05);
  const estat = Math.abs(falta.kcal) <= marge ? 'assolit' : falta.kcal > 0 ? 'falta' : 'excés';
  return { falta, estat: estat as 'assolit' | 'falta' | 'excés' };
}

/** Mode de l'àpat: post si la sessió va acabar fa ≤ 120 min; pre si la propera comença en ≤ 180 min. */
export function determinarMode(ctx: ContextApat): ModeApat {
  const t = new Date(ctx.hora_apat).getTime();
  const { previa, propera } = sessionsClau(ctx);
  if (previa && t - fiSessio(previa).getTime() <= 120 * MIN) return 'post_entreno';
  if (propera && new Date(propera.inici).getTime() - t <= 180 * MIN) return 'pre_entreno';
  return 'apat_normal';
}

export function calcularFinestra(ctx: ContextApat, mode: ModeApat) {
  if (mode !== 'post_entreno') {
    return { aplicable: false, estat: 'no_aplica' as EstatFinestra, minuts_referencia: 0, missatge: 'No aplica: no és un àpat posterior a una sessió.' };
  }
  const t = new Date(ctx.hora_apat).getTime();
  const { previa, propera } = sessionsClau(ctx);
  const minuts = Math.max(0, Math.round((t - fiSessio(previa!).getTime()) / MIN));
  const horesFinsPropera = propera ? (new Date(propera.inici).getTime() - t) / (60 * MIN) : null;
  const urgent = propera != null && horesFinsPropera! < 8 && esExigent(propera);
  const estat: EstatFinestra = minuts <= 60 ? 'optima' : minuts <= 120 ? 'activa' : 'tancada';
  const o = objectiusApat(ctx.perfil.pes_kg);
  const missatge = urgent
    ? `Fa ${minuts} min que has acabat i la propera sessió exigent és d'aquí a ${horesFinsPropera!.toFixed(1)} h: la resíntesi de glucogen és prioritària (${o.choRecuperacio.min}–${o.choRecuperacio.max} g de CHO per hora durant les primeres 4 h).`
    : `Fa ${minuts} min que has acabat. Sense una sessió exigent en menys de 8 h, el total de CHO i proteïna del dia pesa més que el minut exacte de l'àpat.`;
  return { aplicable: true, estat, minuts_referencia: minuts, missatge };
}

const esMateixDia = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

export function sessionsDelDia(ctx: ContextApat): Sessio[] {
  const d = new Date(ctx.hora_apat);
  return ctx.sessions.filter((s) => esMateixDia(new Date(s.inici), d));
}

/** Disponibilitat energètica del dia fins ara (kcal/kg MLG), només si hi ha % de greix i acumulat. */
export function disponibilitatEnergetica(ctx: ContextApat, kcalPlat: number): number | null {
  const pg = ctx.perfil.percentatge_greix;
  if (pg == null || pg <= 0 || pg >= 60 || !ctx.acumulat_dia) return null;
  const mlg = ctx.perfil.pes_kg * (1 - pg / 100);
  const t = new Date(ctx.hora_apat).getTime();
  const fetes = sessionsDelDia(ctx).filter((s) => fiSessio(s).getTime() <= t);
  const eee = fetes.reduce((a, s) => a + kcalSessio(s, ctx.perfil.pes_kg), 0);
  return r1((ctx.acumulat_dia.kcal + kcalPlat - eee) / mlg);
}

/** Aplica els pisos i sostres de RED-S del prompt sobre el nivell que proposa el model. */
export function nivellRedS(ctx: ContextApat, nivellModel: NivellAlerta, kcalPlat: number) {
  const disp = ctx.perfil.disponibilitat_energetica_setmanal;
  const ea = disponibilitatEnergetica(ctx, kcalPlat);
  const hora = new Date(ctx.hora_apat).getHours();
  let nivell = nivellModel;
  // Amb "adequada" i sense dades del dia, un sol àpat no pot disparar l'alerta.
  if (disp === 'adequada' && ea === null) nivell = minNivell(nivell, 'baix');
  if (disp === 'deficit_moderat') nivell = maxNivell(nivell, kcalPlat < 500 ? 'moderat' : 'baix');
  if (disp === 'deficit_alt') nivell = maxNivell(nivell, 'moderat');
  // EA < 30 kcal/kg MLG (Loucks; IOC): només és concloent a final de dia.
  if (ea !== null && hora >= 19) {
    if (ea < 20) nivell = maxNivell(nivell, 'alt');
    else if (ea < 30) nivell = maxNivell(nivell, 'moderat');
  }
  return { nivell, ea };
}

export function calcularBalanc(ctx: ContextApat, plat: Macros) {
  const dia = sessionsDelDia(ctx);
  if (!ctx.acumulat_dia || dia.length === 0) {
    return {
      cobreix_necessitat_restant: null,
      impacte_objectiu: "Sense dades de Strava ni de l'acumulat diari: no es pot calcular.",
      detall: null,
    };
  }
  const obj = objectiuDiari(ctx.perfil, dia);
  const rest = {
    kcal: Math.max(0, obj.kcal - ctx.acumulat_dia.kcal),
    cho: Math.max(0, obj.carbohidrats_g - ctx.acumulat_dia.carbohidrats_g),
    pro: Math.max(0, obj.proteina_g - ctx.acumulat_dia.proteina_g),
  };
  const pct = (x: number, total: number) => (total <= 0 ? 100 : Math.round((x / total) * 100));
  const pCho = pct(plat.carbohidrats_g, rest.cho);
  const pPro = pct(plat.proteina_g, rest.pro);
  const pKcal = pct(plat.kcal, rest.kcal);
  // "Cobreix" = aporta almenys la part proporcional d'un dels ~3 àpats restants en CHO i proteïna.
  const cobreix = pCho >= 33 && pPro >= 33;
  return {
    cobreix_necessitat_restant: cobreix,
    impacte_objectiu:
      `Dia de càrrega ${obj.carrega} (${obj.objectiu}): objectiu ${obj.carbohidrats_g} g CHO, ${obj.proteina_g} g proteïna i ~${obj.kcal} kcal. ` +
      `Aquest plat cobreix el ${pCho} % dels CHO, el ${pPro} % de la proteïna i el ${pKcal} % de les kcal pendents.`,
    detall: { objectius: obj, pendent: rest },
  };
}

/** Context calculat que s'envia al model perquè el text sigui coherent amb els números. */
export function contextCalculat(ctx: ContextApat) {
  const { previa, propera } = sessionsClau(ctx);
  const mode = determinarMode(ctx);
  const dia = sessionsDelDia(ctx);
  const t = new Date(ctx.hora_apat).getTime();
  const desc = (s: Sessio | null) =>
    s && {
      tipus: s.tipus, durada_min: s.durada_min, intensitat: s.intensitat, exigent: esExigent(s),
      kcal: kcalSessio(s, ctx.perfil.pes_kg), kcal_estimades: s.kcal == null,
    };
  return {
    perfil_i_bloc: ctx.perfil,
    hora_apat: ctx.hora_apat,
    sessio_previa: previa && { ...desc(previa), minuts_des_de_final: Math.round((t - fiSessio(previa).getTime()) / MIN) },
    propera_sessio: propera && { ...desc(propera), hores_fins_inici: r1((new Date(propera.inici).getTime() - t) / (60 * MIN)) },
    acumulat_dia: ctx.acumulat_dia,
    calculat_per_l_app: {
      mode_apat: mode,
      finestra_metabolica: calcularFinestra(ctx, mode),
      objectius_apat: objectiusApat(ctx.perfil.pes_kg),
      objectius_dia: objectiuDiari(ctx.perfil, dia),
    },
  };
}

const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? Math.max(0, x) : 0);

/**
 * Post-procés de la resposta del model: recalcula totals a partir dels aliments, força la coherència
 * calòrica i el desglossament de greixos, i substitueix els camps que decideix l'app.
 */
export function postProcessar(raw: ResultatNutricio, ctx: ContextApat): ResultatNutricio {
  const r: ResultatNutricio = structuredClone(raw);

  if (!r.imatge_valida) {
    r.aliments_detectats = [];
    r.totals = {
      kcal: 0, kcal_min: 0, kcal_max: 0, proteina_g: 0,
      carbohidrats: { ...r.totals.carbohidrats, totals_g: 0, sucres_g: 0, fibra_g: 0 },
      greixos: { totals_g: 0, saturats_g: 0, monoinsaturats_g: 0, poliinsaturats_g: 0 },
    };
    r.balanc_strava_diari = { cobreix_necessitat_restant: null, impacte_objectiu: "No s'ha analitzat cap plat." };
    return r;
  }

  // 1. Totals = suma dels aliments, i kcal de cada aliment coherents amb els seus macros.
  for (const a of r.aliments_detectats) {
    a.grams_estimats = Math.round(num(a.grams_estimats));
    a.proteina_g = r1(num(a.proteina_g));
    a.carbohidrats_g = r1(num(a.carbohidrats_g));
    a.greixos_g = r1(num(a.greixos_g));
    const kMacros = 4 * a.proteina_g + 4 * a.carbohidrats_g + 9 * a.greixos_g;
    const k = num(a.kcal);
    a.kcal = Math.round(kMacros > 0 && Math.abs(k - kMacros) / kMacros > 0.1 ? kMacros : k);
  }
  const suma = (f: (a: ResultatNutricio['aliments_detectats'][number]) => number) =>
    r1(r.aliments_detectats.reduce((acc, a) => acc + f(a), 0));
  const P = suma((a) => a.proteina_g);
  const C = suma((a) => a.carbohidrats_g);
  const G = suma((a) => a.greixos_g);
  const kcal = Math.round(4 * P + 4 * C + 9 * G);
  const t = r.totals;
  t.proteina_g = P;
  t.carbohidrats.totals_g = C;
  t.carbohidrats.sucres_g = r1(Math.min(num(t.carbohidrats.sucres_g), C));
  t.carbohidrats.fibra_g = r1(num(t.carbohidrats.fibra_g));

  // 2. Greixos: el desglossament s'escala perquè sumi exactament el total.
  const g = t.greixos;
  const parts = num(g.saturats_g) + num(g.monoinsaturats_g) + num(g.poliinsaturats_g);
  if (parts > 0) {
    g.saturats_g = r1((num(g.saturats_g) / parts) * G);
    g.monoinsaturats_g = r1((num(g.monoinsaturats_g) / parts) * G);
    g.poliinsaturats_g = r1(G - g.saturats_g - g.monoinsaturats_g);
  } else {
    // [Suposició] Sense desglossament: perfil mixt típic d'àpat mediterrani.
    g.saturats_g = r1(G * 0.3); g.monoinsaturats_g = r1(G * 0.5); g.poliinsaturats_g = r1(G - g.saturats_g - g.monoinsaturats_g);
  }
  g.totals_g = G;

  // 3. Rang de kcal: el del model, ajustat perquè contingui el valor central (mínim ±10 %).
  t.kcal = kcal;
  t.kcal_min = Math.round(Math.min(num(t.kcal_min) || kcal * 0.9, kcal * 0.9));
  t.kcal_max = Math.round(Math.max(num(t.kcal_max), kcal * 1.1));
  if (r.aliments_detectats.length > 1 && r.confianca_estimacio === 'alta' && t.kcal_max - t.kcal_min > kcal * 0.4) {
    r.confianca_estimacio = 'mitjana';
  }

  // 4. Timing: mode i finestra els decideix l'app; ràtio calculada.
  const mode = determinarMode(ctx);
  r.avaluacio_timing.mode = mode;
  r.avaluacio_timing.finestra_metabolica = calcularFinestra(ctx, mode);
  r.avaluacio_timing.puntuacio_adequacio = Math.round(Math.min(100, Math.max(0, num(r.avaluacio_timing.puntuacio_adequacio))));
  r.avaluacio_timing.ratio_cho_pro = P > 0 ? `${r1(C / P)}:1` : C > 0 ? 'només CHO' : '—';

  // 5. RED-S: pisos i sostres de les regles del prompt.
  const red = nivellRedS(ctx, r.avaluacio_cientifica.risc_red_s.nivell_alerta, kcal);
  if (red.nivell !== r.avaluacio_cientifica.risc_red_s.nivell_alerta) {
    r.avaluacio_cientifica.risc_red_s.nivell_alerta = red.nivell;
  }
  if (red.ea !== null) {
    r.avaluacio_cientifica.risc_red_s.missatge += ` Disponibilitat energètica del dia fins ara: ${red.ea} kcal/kg de massa lliure de greix (referència: < 30 baixa, ≥ 45 òptima).`;
  }

  // 6. Balanç diari.
  const b = calcularBalanc(ctx, { kcal, proteina_g: P, carbohidrats_g: C, greixos_g: G });
  r.balanc_strava_diari = { cobreix_necessitat_restant: b.cobreix_necessitat_restant, impacte_objectiu: b.impacte_objectiu };
  return r;
}

/** Suma de macros dels àpats ja desats d'un dia. */
export function sumarApats(apats: { resultat: ResultatNutricio }[]): Macros {
  return apats.reduce(
    (a, { resultat: r }) => ({
      kcal: a.kcal + r.totals.kcal,
      proteina_g: r1(a.proteina_g + r.totals.proteina_g),
      carbohidrats_g: r1(a.carbohidrats_g + r.totals.carbohidrats.totals_g),
      greixos_g: r1(a.greixos_g + r.totals.greixos.totals_g),
    }),
    { kcal: 0, proteina_g: 0, carbohidrats_g: 0, greixos_g: 0 }
  );
}
