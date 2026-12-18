import { describe, expect, it } from 'vitest';
import {
  calcularBalanc, calcularFinestra, determinarMode, disponibilitatEnergetica, nivellRedS, objectiusApat, objectiusDia, postProcessar,
} from '../src/nutrition/engine';
import { RESULTAT_SCHEMA, esResultatValid } from '../src/nutrition/schema';
import type { ContextApat, ResultatNutricio, Sessio } from '../src/nutrition/types';

const perfil = { pes_kg: 70, fase_temporada: 'base' as const, disponibilitat_energetica_setmanal: 'adequada' as const, percentatge_greix: null };
const at = (h: number, m = 0) => new Date(2026, 11, 17, h, m).toISOString();
const sessio = (h: number, durada: number, intensitat: Sessio['intensitat'] = 'alta', kcal: number | null = 800): Sessio => ({
  id: `s${h}`, tipus: 'Carrera', inici: at(h), durada_min: durada, intensitat, kcal, font: 'manual',
});
const ctx = (p: Partial<ContextApat> = {}): ContextApat => ({ perfil, hora_apat: at(13), sessions: [], acumulat_dia: null, ...p });

function cru(p: Partial<ResultatNutricio> = {}): ResultatNutricio {
  return {
    imatge_valida: true,
    confianca_estimacio: 'mitjana',
    nom_plat_estimat: 'Arròs amb pollastre',
    aliments_detectats: [
      { nom: 'Arròs bullit', grams_estimats: 200, kcal: 260, proteina_g: 5, carbohidrats_g: 57, greixos_g: 0.6, notes: '' },
      { nom: 'Pit de pollastre', grams_estimats: 150, kcal: 999, proteina_g: 46, carbohidrats_g: 0, greixos_g: 5, notes: 'planxa' },
      { nom: "Oli d'oliva (estimat)", grams_estimats: 10, kcal: 88, proteina_g: 0, carbohidrats_g: 0, greixos_g: 10, notes: 'estimat' },
    ],
    totals: {
      kcal: 1, kcal_min: 500, kcal_max: 800, proteina_g: 0,
      carbohidrats: { totals_g: 0, sucres_g: 99, fibra_g: 1.2, index_glucemic_estimat: 'alt' },
      greixos: { totals_g: 0, saturats_g: 3, monoinsaturats_g: 9, poliinsaturats_g: 3 },
    },
    avaluacio_timing: {
      mode: 'pre_entreno', puntuacio_adequacio: 140, veredicte: 'optim',
      finestra_metabolica: { aplicable: true, estat: 'optima', minuts_referencia: 15, missatge: 'inventat' }, ratio_cho_pro: '9:1',
    },
    avaluacio_cientifica: {
      perioditzacio_cho: { estrategia_detectada: 'alta_disponibilitat', alineada_amb_sessio: true, feedback: '' },
      risc_red_s: { nivell_alerta: 'alt', missatge: 'Alerta.' },
      risc_gastrointestinal: { nivell_risc: 'baix', factors_detectats: [], feedback: '' },
      hidratacio_i_suplements: { necessitat_electrolits: 'baixa', recomanacio: '' },
    },
    balanc_strava_diari: { cobreix_necessitat_restant: true, impacte_objectiu: 'inventat' },
    indicacions_practiques: { resum_executiu: 'Bon plat.', punts_forts: [], que_hi_falta_o_canviar: [] },
    ...p,
  };
}

describe('objectius', () => {
  it('proteïna per àpat 0,3 g/kg i CHO de recuperació 1,0–1,2 g/kg', () => {
    const o = objectiusApat(70);
    expect(o.proteina.obj).toBe(21);
    expect(o.choRecuperacio).toEqual({ min: 70, max: 84 });
  });
  it('CHO diaris segons la càrrega (Burke 2011)', () => {
    expect(objectiusDia(perfil, []).cho_gkg).toEqual([3, 5]);
    expect(objectiusDia(perfil, [sessio(8, 60)]).cho_gkg).toEqual([5, 7]);
    expect(objectiusDia(perfil, [sessio(8, 150)]).cho_gkg).toEqual([6, 10]);
    expect(objectiusDia(perfil, [sessio(8, 300)]).cho_gkg).toEqual([8, 12]);
    // Fase de càrrega: part alta del rang
    expect(objectiusDia({ ...perfil, fase_temporada: 'carrega' }, [sessio(8, 150)]).carbohidrats_g).toBe(Math.round(9 * 70));
  });
  it('estima kcal per METs quan Strava no en dona', () => {
    expect(objectiusDia(perfil, [sessio(8, 60, 'moderada', null)]).kcal_exercici).toBe(Math.round(9 * 70));
  });
});

describe('dades absents', () => {
  it('sense sessions: àpat normal, finestra no aplica i balanç null', () => {
    const c = ctx();
    expect(determinarMode(c)).toBe('apat_normal');
    expect(calcularFinestra(c, 'apat_normal')).toMatchObject({ aplicable: false, estat: 'no_aplica', minuts_referencia: 0 });
    const r = postProcessar(cru(), c);
    expect(r.avaluacio_timing.mode).toBe('apat_normal');
    expect(r.avaluacio_timing.finestra_metabolica.aplicable).toBe(false);
    expect(r.balanc_strava_diari.cobreix_necessitat_restant).toBeNull();
    expect(r.balanc_strava_diari.impacte_objectiu).toContain('no es pot calcular');
  });
  it('amb sessions però sense acumulat: balanç null', () => {
    expect(calcularBalanc(ctx({ sessions: [sessio(10, 60)] }), { kcal: 500, proteina_g: 30, carbohidrats_g: 60, greixos_g: 10 }).cobreix_necessitat_restant).toBeNull();
  });
});

describe('timing', () => {
  it('post-entrenament si la sessió va acabar fa ≤ 120 min', () => {
    const c = ctx({ sessions: [sessio(11, 90)], hora_apat: at(13) }); // acaba 12:30
    expect(determinarMode(c)).toBe('post_entreno');
    const f = calcularFinestra(c, 'post_entreno');
    expect(f).toMatchObject({ aplicable: true, estat: 'optima', minuts_referencia: 30 });
  });
  it('finestra urgent només si la propera sessió exigent és a < 8 h', () => {
    const urgent = calcularFinestra(ctx({ sessions: [sessio(11, 90), sessio(18, 60)] }), 'post_entreno');
    expect(urgent.missatge).toContain('prioritària');
    const tranquil = calcularFinestra(ctx({ sessions: [sessio(11, 90)] }), 'post_entreno');
    expect(tranquil.missatge).toContain('total');
  });
  it('pre-entrenament si la propera comença en ≤ 180 min', () => {
    expect(determinarMode(ctx({ sessions: [sessio(15, 60)] }))).toBe('pre_entreno');
    expect(determinarMode(ctx({ sessions: [sessio(18, 60)] }))).toBe('apat_normal');
  });
});

describe('RED-S', () => {
  it('adequada sense dades del dia: un sol àpat no passa de "baix"', () => {
    expect(nivellRedS(ctx(), 'alt', 600).nivell).toBe('baix');
  });
  it('l\'etiqueta autodeclarada només eleva', () => {
    const c = (d: any) => ctx({ perfil: { ...perfil, disponibilitat_energetica_setmanal: d } });
    expect(nivellRedS(c('deficit_moderat'), 'cap', 700).nivell).toBe('baix');
    expect(nivellRedS(c('deficit_moderat'), 'cap', 400).nivell).toBe('moderat');
    expect(nivellRedS(c('deficit_alt'), 'cap', 900).nivell).toBe('moderat');
    expect(nivellRedS(c('deficit_alt'), 'alt', 900).nivell).toBe('alt');
  });
  it('EA < 30 kcal/kg MLG a final de dia eleva l\'alerta', () => {
    const c = ctx({
      perfil: { ...perfil, percentatge_greix: 15 },
      hora_apat: at(21),
      sessions: [sessio(8, 120, 'alta', 1500)],
      acumulat_dia: { kcal: 1200, proteina_g: 60, carbohidrats_g: 150, greixos_g: 40 },
    });
    // (1200 + 500 - 1500) / 59,5 ≈ 3,4
    expect(disponibilitatEnergetica(c, 500)).toBeCloseTo(3.4, 1);
    expect(nivellRedS(c, 'cap', 500).nivell).toBe('alt');
  });
});

describe('postProcessar', () => {
  it('recalcula totals, kcal coherents i greixos que sumen el total', () => {
    const r = postProcessar(cru(), ctx());
    expect(r.totals.proteina_g).toBe(51);
    expect(r.totals.carbohidrats.totals_g).toBe(57);
    expect(r.totals.greixos.totals_g).toBe(15.6);
    expect(r.totals.kcal).toBe(Math.round(4 * 51 + 4 * 57 + 9 * 15.6));
    const g = r.totals.greixos;
    expect(g.saturats_g + g.monoinsaturats_g + g.poliinsaturats_g).toBeCloseTo(g.totals_g, 5);
    expect(r.totals.carbohidrats.sucres_g).toBeLessThanOrEqual(57);
    expect(r.totals.kcal_min).toBeLessThanOrEqual(r.totals.kcal);
    expect(r.totals.kcal_max).toBeGreaterThanOrEqual(r.totals.kcal);
    // kcal del pollastre incoherents (999) → substituïdes per les dels macros
    expect(r.aliments_detectats[1].kcal).toBe(Math.round(4 * 46 + 9 * 5));
    expect(r.avaluacio_timing.puntuacio_adequacio).toBe(100);
    expect(r.avaluacio_timing.ratio_cho_pro).toBe('1.1:1');
  });
  it('imatge no vàlida: tot a zero', () => {
    const r = postProcessar(cru({ imatge_valida: false }), ctx());
    expect(r.totals.kcal).toBe(0);
    expect(r.aliments_detectats).toHaveLength(0);
  });
  it('balanç amb acumulat i sessions', () => {
    const c = ctx({ sessions: [sessio(8, 90)], acumulat_dia: { kcal: 800, proteina_g: 30, carbohidrats_g: 120, greixos_g: 20 } });
    const r = postProcessar(cru(), c);
    expect(r.balanc_strava_diari.cobreix_necessitat_restant).not.toBeNull();
    expect(r.balanc_strava_diari.impacte_objectiu).toMatch(/cobreix el \d+ %/);
  });
});

describe('schema', () => {
  it('tots els objectes són estrictes (additionalProperties false i tots els camps obligatoris)', () => {
    const revisa = (s: any) => {
      if (s?.type === 'object') {
        expect(s.additionalProperties).toBe(false);
        expect([...s.required].sort()).toEqual(Object.keys(s.properties).sort());
        Object.values(s.properties).forEach(revisa);
      }
      if (s?.type === 'array') revisa(s.items);
    };
    revisa(RESULTAT_SCHEMA);
  });
  it('valida una resposta completa', () => {
    expect(esResultatValid(cru())).toBe(true);
    expect(esResultatValid({ imatge_valida: true })).toBeFalsy();
  });
});

import { classificarIntensitat } from '../src/nutrition/strava';

describe('intensitat de Strava', () => {
  // Carrera de 15 km amb sèries curtes: FC mitjana de zona 2, però ~10 min a ritme de 5 km.
  const fartlek = {
    sport_type: 'Run', moving_time: 3916, distance: 14960, suffer_score: 32,
    laps: [
      [1213, 3.66], [76, 5.26], [121, 3.32], [58, 5.23], [90, 3.37], [37, 5.73], [60, 3.31], [21, 5.66], [273, 3.47],
      [77, 5.23], [117, 3.47], [56, 5.41], [86, 3.5], [38, 5.9], [58, 3.42], [20, 5.58], [29, 3.44], [241, 3.5],
      [193, 5.24], [1052, 3.56],
    ].map(([moving_time, average_speed]) => ({ moving_time, average_speed })),
  };
  it('detecta les sèries encara que la mitjana sigui suau', () => {
    expect(classificarIntensitat(fartlek, null)).toBe('alta');
  });
  it('rodatge de ciclisme al 58 % de l\'FTP: suau', () => {
    const rodatge = { sport_type: 'Ride', moving_time: 7471, device_watts: true, average_watts: 173, suffer_score: 27,
      laps: [{ moving_time: 7404, average_watts: 173 }] };
    expect(classificarIntensitat(rodatge, 300)).toBe('suau');
    expect(classificarIntensitat({ ...rodatge, average_watts: 270 }, 300)).toBe('alta');
  });
  it('sense voltes ni potència: esforç relatiu per hora', () => {
    expect(classificarIntensitat({ sport_type: 'Run', moving_time: 3600, suffer_score: 100 }, null)).toBe('alta');
    expect(classificarIntensitat({ sport_type: 'Run', moving_time: 3600 }, null)).toBe('moderada');
  });
});

import { construirTextXat, llegirRespostaXat } from '../src/nutrition/claude';

describe('mode subscripció (xat)', () => {
  it('el text per al xat porta el prompt i el context calculat', () => {
    const t = construirTextXat(ctx({ sessions: [sessio(11, 90)] }));
    expect(t).toContain('ESTRUCTURA JSON OBLIGATÒRIA');
    expect(t).toContain('"mode_apat": "post_entreno"');
  });
  it('llegeix una resposta amb ```json i text al voltant, i la post-processa', () => {
    const enganxat = "Aquí tens l'anàlisi:\n```json\n" + JSON.stringify(cru()) + '\n```\nBon profit!';
    const r = llegirRespostaXat(enganxat, ctx());
    expect(r.totals.proteina_g).toBe(51);
    expect(r.avaluacio_timing.mode).toBe('apat_normal');
  });
  it('errors clars si falta o està tallat', () => {
    expect(() => llegirRespostaXat('no hi ha res', ctx())).toThrow(/cap JSON/);
    expect(() => llegirRespostaXat('{"imatge_valida": true, "totals": {', ctx())).toThrow();
    expect(() => llegirRespostaXat('{"imatge_valida": true}', ctx())).toThrow(/estructura/);
  });
});

import { balancDia, objectiuDiari } from '../src/nutrition/engine';

describe('objectiu diari i balanç', () => {
  const p58 = { pes_kg: 58, fase_temporada: 'base' as const, disponibilitat_energetica_setmanal: 'adequada' as const, percentatge_greix: null };
  const bici = sessio(10, 125, 'suau', 1450);
  it('manteniment = despesa estimada + entrenament', () => {
    const o = objectiuDiari({ ...p58, objectiu: 'manteniment' }, [bici]);
    expect(o.kcal).toBe(Math.round(24 * 58 * 1.5) + 1450);
    expect(o.ajust).toBe(0);
    expect(o.proteina_g).toBe(Math.round(1.8 * 58));
  });
  it('dèficit: −15 % (màx. 500), més proteïna i CHO segons l\'entrenament', () => {
    const o = objectiuDiari({ ...p58, objectiu: 'deficit' }, [bici]);
    expect(o.ajust).toBe(-500);
    expect(o.proteina_g).toBe(128);
    expect(o.carbohidrats_g).toBe(464);
    expect(o.greixos_g).toBeGreaterThanOrEqual(46);
  });
  it('dèficit en dia de descans: retalla CHO dins del rang abans que el greix', () => {
    const o = objectiuDiari({ ...p58, objectiu: 'deficit' }, []);
    expect(o.carbohidrats_g).toBeGreaterThanOrEqual(3 * 58);
    expect(o.greixos_g).toBeGreaterThanOrEqual(46);
  });
  it('el dèficit mai baixa de 30 kcal/kg de massa magra', () => {
    // 5 % de greix: massa magra 55,1 kg → mínim 30 × 55,1 + 1450 = 3103 kcal (el −500 donaria 3038)
    const o = objectiuDiari({ ...p58, percentatge_greix: 5, objectiu: 'deficit' }, [bici]);
    expect(o.kcal).toBe(Math.round(30 * 58 * 0.95 + 1450));
    expect(o.avisos[0]).toMatch(/RED-S/);
  });
  it('superàvit: +10 % (250–500 kcal)', () => {
    const o = objectiuDiari({ ...p58, objectiu: 'superavit' }, [bici]);
    expect(o.ajust).toBe(Math.round(o.kcal_manteniment * 0.1));
  });
  it('balanç: el que falta, l\'excés i l\'objectiu assolit', () => {
    const o = objectiuDiari({ ...p58, objectiu: 'manteniment' }, [bici]);
    const m = (kcal: number) => ({ kcal, proteina_g: 50, carbohidrats_g: 200, greixos_g: 40 });
    expect(balancDia(o, m(1500)).estat).toBe('falta');
    expect(balancDia(o, m(1500)).falta.kcal).toBe(o.kcal - 1500);
    expect(balancDia(o, m(o.kcal + 500)).estat).toBe('excés');
    expect(balancDia(o, m(o.kcal - 50)).estat).toBe('assolit');
  });
});

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { llegirPaquetImportacio, resultatImportat, textAB64url } from '../src/nutrition/claude';

describe('entrada per text', () => {
  it('sense foto: el text porta la descripció, ració habitual i confiança màxima mitjana', () => {
    const t = construirTextXat(ctx(), '2 ous ferrats i pa', false);
    expect(t).toContain('No hi ha foto');
    expect(t).toContain('«2 ous ferrats i pa»');
    expect(t).toContain('"mitjana"');
    expect(t).not.toContain('foto adjunta');
  });
  it('amb foto i detalls: la descripció complementa la foto', () => {
    const t = construirTextXat(ctx(), 'oli d\'oliva, 1 cullerada', true);
    expect(t).toContain('foto adjunta');
    expect(t).toContain('prioritat');
  });
  it('sense descripció es manté el text original de foto', () => {
    expect(construirTextXat(ctx())).toContain('Analitza el plat de la foto adjunta.');
  });
});

describe("enllaç d'importació", () => {
  it('ida i tornada amb accents i post-processament amb el context actual', () => {
    const hash = '#importa=' + textAB64url(JSON.stringify({ h: '13:30', r: { ...cru(), resum_executiu: 'Arròs i pèsols' } }));
    const p = llegirPaquetImportacio(hash)!;
    expect(p.h).toBe('13:30');
    const r = resultatImportat(p, ctx());
    expect(r.resum_executiu).toBe('Arròs i pèsols');
    expect(r.totals.proteina_g).toBe(51);
  });
  it('ignora hashes que no són d\'importació i rebutja enllaços malmesos', () => {
    expect(llegirPaquetImportacio('')).toBeNull();
    expect(llegirPaquetImportacio('#perfil')).toBeNull();
    expect(() => llegirPaquetImportacio('#importa=AAAA')).toThrow(/malmès/);
    expect(() => llegirPaquetImportacio('#importa=' + textAB64url('{"h":"25h","r":{}}'))).toThrow(/hora/);
    expect(() => resultatImportat({ r: { imatge_valida: true } }, ctx())).toThrow(/estructura/);
  });
  it("l'script genera enllaços que l'app llegeix", () => {
    const dir = mkdtempSync(join(tmpdir(), 'kx-'));
    const f = join(dir, 'r.json');
    writeFileSync(f, JSON.stringify(cru()));
    const url = execFileSync('node', ['scripts/enllac-apat.mjs', f, '08:05']).toString().trim();
    expect(url).toMatch(/\/nutricio\/#importa=/);
    const p = llegirPaquetImportacio(url.slice(url.indexOf('#')))!;
    expect(p.h).toBe('08:05');
    expect(resultatImportat(p, ctx()).totals.proteina_g).toBe(51);
  });
});

describe('respostes de Gemini', () => {
  it('accepta comes finals i cometes tipogràfiques fora de les cadenes', () => {
    const txt = JSON.stringify(cru(), null, 2).replace(/\n(\s*)}/g, ',\n$1}').replace(/"imatge_valida"/, '\u201Cimatge_valida\u201D');
    expect(() => JSON.parse(txt)).toThrow();
    expect(llegirRespostaXat('```json\n' + txt + '\n```', ctx()).totals.proteina_g).toBe(51);
  });
});
