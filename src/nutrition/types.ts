// Tipus del mòdul de nutrició. Els noms dels camps segueixen el prompt (docs/prompts/nutricio_prompt.txt).

export type Fase = 'carrega' | 'tapering' | 'competicio' | 'recuperacio' | 'base';
export type DispEnergetica = 'adequada' | 'deficit_moderat' | 'deficit_alt';
export type ObjectiuComposicio = 'deficit' | 'manteniment' | 'superavit';
export type Intensitat = 'suau' | 'moderada' | 'alta';
export type ModeApat = 'pre_entreno' | 'post_entreno' | 'apat_normal';
export type NivellAlerta = 'cap' | 'baix' | 'moderat' | 'alt';
export type EstatFinestra = 'optima' | 'activa' | 'tancada' | 'no_aplica';

export interface PerfilIBloc {
  pes_kg: number;
  fase_temporada: Fase;
  disponibilitat_energetica_setmanal: DispEnergetica;
  /** Opcional: permet calcular la disponibilitat energètica per kg de massa lliure de greix. */
  percentatge_greix: number | null;
  /** Objectiu energètic: perdre greix, mantenir o guanyar pes. */
  objectiu: ObjectiuComposicio;
}

export interface Sessio {
  id: string;
  tipus: string;
  /** Inici en ISO 8601. */
  inici: string;
  durada_min: number;
  intensitat: Intensitat;
  /** Despesa de la sessió (Strava o manual). null = s'estima per METs. */
  kcal: number | null;
  font: 'strava' | 'manual';
}

export interface Macros {
  kcal: number;
  proteina_g: number;
  carbohidrats_g: number;
  greixos_g: number;
}

export interface ContextApat {
  perfil: PerfilIBloc;
  /** Hora de l'àpat en ISO 8601. */
  hora_apat: string;
  /** Sessions del dia (passades i planificades). */
  sessions: Sessio[];
  /** null = l'usuari no registra tots els àpats: no es pot calcular el balanç. */
  acumulat_dia: Macros | null;
}

export interface Aliment {
  nom: string;
  grams_estimats: number;
  kcal: number;
  proteina_g: number;
  carbohidrats_g: number;
  greixos_g: number;
  notes: string;
}

export interface ResultatNutricio {
  imatge_valida: boolean;
  confianca_estimacio: 'alta' | 'mitjana' | 'baixa';
  nom_plat_estimat: string;
  aliments_detectats: Aliment[];
  totals: {
    kcal: number;
    kcal_min: number;
    kcal_max: number;
    proteina_g: number;
    carbohidrats: { totals_g: number; sucres_g: number; fibra_g: number; index_glucemic_estimat: 'baix' | 'mig' | 'alt' };
    greixos: { totals_g: number; saturats_g: number; monoinsaturats_g: number; poliinsaturats_g: number };
  };
  avaluacio_timing: {
    mode: ModeApat;
    puntuacio_adequacio: number;
    veredicte: 'optim' | 'acceptable' | 'millorable' | 'no_recomanat';
    finestra_metabolica: { aplicable: boolean; estat: EstatFinestra; minuts_referencia: number; missatge: string };
    ratio_cho_pro: string;
  };
  avaluacio_cientifica: {
    perioditzacio_cho: {
      estrategia_detectada: 'alta_disponibilitat' | 'moderada' | 'baixa_disponibilitat';
      alineada_amb_sessio: boolean;
      feedback: string;
    };
    risc_red_s: { nivell_alerta: NivellAlerta; missatge: string };
    risc_gastrointestinal: { nivell_risc: 'baix' | 'moderat' | 'alt'; factors_detectats: string[]; feedback: string };
    hidratacio_i_suplements: { necessitat_electrolits: 'baixa' | 'moderada' | 'alta'; recomanacio: string };
  };
  balanc_strava_diari: { cobreix_necessitat_restant: boolean | null; impacte_objectiu: string };
  indicacions_practiques: { resum_executiu: string; punts_forts: string[]; que_hi_falta_o_canviar: string[] };
}

export interface ApatDesat {
  id: string;
  hora_apat: string;
  resultat: ResultatNutricio;
}
