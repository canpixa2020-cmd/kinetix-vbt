// JSON Schema de la sortida (structured outputs). Tots els objectes: additionalProperties false i tots els camps obligatoris.

type S = Record<string, unknown>;
const str: S = { type: 'string' };
const num: S = { type: 'number' };
const int: S = { type: 'integer' };
const bool: S = { type: 'boolean' };
const en = (...values: string[]): S => ({ type: 'string', enum: values });
const arr = (items: S): S => ({ type: 'array', items });
const obj = (properties: Record<string, S>): S => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

export const RESULTAT_SCHEMA: S = obj({
  imatge_valida: bool,
  confianca_estimacio: en('alta', 'mitjana', 'baixa'),
  nom_plat_estimat: str,
  aliments_detectats: arr(
    obj({ nom: str, grams_estimats: int, kcal: int, proteina_g: num, carbohidrats_g: num, greixos_g: num, notes: str })
  ),
  totals: obj({
    kcal: int,
    kcal_min: int,
    kcal_max: int,
    proteina_g: num,
    carbohidrats: obj({ totals_g: num, sucres_g: num, fibra_g: num, index_glucemic_estimat: en('baix', 'mig', 'alt') }),
    greixos: obj({ totals_g: num, saturats_g: num, monoinsaturats_g: num, poliinsaturats_g: num }),
  }),
  avaluacio_timing: obj({
    mode: en('pre_entreno', 'post_entreno', 'apat_normal'),
    puntuacio_adequacio: int,
    veredicte: en('optim', 'acceptable', 'millorable', 'no_recomanat'),
    finestra_metabolica: obj({
      aplicable: bool,
      estat: en('optima', 'activa', 'tancada', 'no_aplica'),
      minuts_referencia: int,
      missatge: str,
    }),
    ratio_cho_pro: str,
  }),
  avaluacio_cientifica: obj({
    perioditzacio_cho: obj({
      estrategia_detectada: en('alta_disponibilitat', 'moderada', 'baixa_disponibilitat'),
      alineada_amb_sessio: bool,
      feedback: str,
    }),
    risc_red_s: obj({ nivell_alerta: en('cap', 'baix', 'moderat', 'alt'), missatge: str }),
    risc_gastrointestinal: obj({ nivell_risc: en('baix', 'moderat', 'alt'), factors_detectats: arr(str), feedback: str }),
    hidratacio_i_suplements: obj({ necessitat_electrolits: en('baixa', 'moderada', 'alta'), recomanacio: str }),
  }),
  balanc_strava_diari: obj({ cobreix_necessitat_restant: { anyOf: [bool, { type: 'null' }] }, impacte_objectiu: str }),
  indicacions_practiques: obj({ resum_executiu: str, punts_forts: arr(str), que_hi_falta_o_canviar: arr(str) }),
});

/** Comprovació mínima abans de confiar en la resposta (el schema ja la garanteix, però el model pot refusar o tallar-se). */
export function esResultatValid(x: any): boolean {
  return !!(
    x && typeof x === 'object' && typeof x.imatge_valida === 'boolean' && Array.isArray(x.aliments_detectats) &&
    x.totals?.carbohidrats && x.totals?.greixos && x.avaluacio_timing?.finestra_metabolica &&
    x.avaluacio_cientifica?.risc_red_s && x.balanc_strava_diari && x.indicacions_practiques
  );
}
