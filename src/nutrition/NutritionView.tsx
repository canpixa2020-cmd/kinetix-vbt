import { useEffect, useMemo, useRef, useState } from 'react';
import {
  analitzarPlat, construirTextXat, ErrorAnalisi, ImatgeB64, llegirPaquetImportacio, llegirRespostaXat, PaquetImportacio,
  prepararImatge, resultatImportat,
} from './claude';
import { balancDia, determinarMode, esExigent, fiSessio, kcalSessio, objectiuDiari, objectiusApat, sessionsClau, sumarApats } from './engine';
import {
  carregarApats, carregarConfig, carregarPerfil, carregarSessions, carregarTokensStrava, ConfigNutri,
  desarApats, desarConfig, desarPerfil, desarSessions, desarTokensStrava,
} from './storage';
import { completarAutoritzacio, importarActivitats, urlAutoritzacio } from './strava';
import type { ApatDesat, ContextApat, DispEnergetica, Fase, Intensitat, ObjectiuComposicio, PerfilIBloc, ResultatNutricio, Sessio } from './types';

const FASES: [Fase, string][] = [
  ['base', 'Base'], ['carrega', 'Càrrega'], ['tapering', 'Tapering'], ['competicio', 'Competició'], ['recuperacio', 'Recuperació'],
];
const DISP: [DispEnergetica, string][] = [
  ['adequada', 'Adequada'], ['deficit_moderat', 'Dèficit moderat'], ['deficit_alt', 'Dèficit alt'],
];
const INTENS: Intensitat[] = ['suau', 'moderada', 'alta'];
const OBJECTIUS: [ObjectiuComposicio, string][] = [['deficit', 'Dèficit (perdre greix)'], ['manteniment', 'Manteniment'], ['superavit', 'Superàvit (guanyar pes)']];
const TIPUS = ['Carrera', 'Bici', 'Gimnàs', 'Natació', 'Caminar', 'Altres'];
const MODE_TXT = { pre_entreno: 'Pre-entrenament', post_entreno: 'Post-entrenament', apat_normal: 'Àpat normal' };
const VEREDICTE_TXT = { optim: 'Òptim', acceptable: 'Acceptable', millorable: 'Millorable', no_recomanat: 'No recomanat' };

/** Date → valor per a <input type="datetime-local"> en hora local. */
const aInputLocal = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const mateixDia = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('ca', { hour: '2-digit', minute: '2-digit' });
const nouId = () => Math.random().toString(36).slice(2, 10);

const classeNivell = (n: string) => (n === 'alt' ? 'crit' : n === 'moderat' || n === 'moderada' ? 'warn' : 'good');

export function NutritionView() {
  const [perfil, setPerfil] = useState<PerfilIBloc>(carregarPerfil);
  const [config, setConfig] = useState<ConfigNutri>(carregarConfig);
  const [sessions, setSessions] = useState<Sessio[]>(carregarSessions);
  const [apats, setApats] = useState<ApatDesat[]>(carregarApats);
  const [stravaConnectat, setStravaConnectat] = useState(() => carregarTokensStrava() !== null);
  const [horaApat, setHoraApat] = useState(() => aInputLocal(new Date()));
  const [foto, setFoto] = useState<{ imatge: ImatgeB64; url: string } | null>(null);
  const [resultat, setResultat] = useState<ResultatNutricio | null>(null);
  const [desat, setDesat] = useState(false);
  const [carregant, setCarregant] = useState(false);
  const [missatge, setMissatge] = useState<{ text: string; tipus: 'info' | 'error' } | null>(null);
  const [novaSessio, setNovaSessio] = useState({
    estat: 'feta' as 'feta' | 'planificada', tipus: 'Carrera', hora: aInputLocal(new Date()), durada_min: 60,
    intensitat: 'moderada' as Intensitat, kcal: '',
  });
  const [respostaXat, setRespostaXat] = useState('');
  const [descripcio, setDescripcio] = useState('');
  const [pendent, setPendent] = useState<PaquetImportacio | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => desarPerfil(perfil), [perfil]);
  useEffect(() => desarConfig(config), [config]);
  useEffect(() => desarSessions(sessions), [sessions]);
  useEffect(() => desarApats(apats), [apats]);

  // Tornada de l'autorització de Strava (?code=…)
  useEffect(() => {
    if (!config.strava.clientId) return;
    completarAutoritzacio(config.strava)
      .then((t) => {
        if (t) { desarTokensStrava(t); setStravaConnectat(true); setMissatge({ text: 'Strava connectat.', tipus: 'info' }); }
      })
      .catch((e) => setMissatge({ text: String(e.message ?? e), tipus: 'error' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Enllaç d'importació (#importa=…): resultat calculat fora de l'app, p. ex. en una conversa amb Claude.
  useEffect(() => {
    let paquet: PaquetImportacio | null;
    try {
      paquet = llegirPaquetImportacio(window.location.hash);
    } catch (e) {
      setMissatge({ text: (e as Error).message, tipus: 'error' });
      paquet = null;
    }
    if (window.location.hash.startsWith('#importa=')) history.replaceState(null, '', window.location.pathname + window.location.search);
    if (!paquet) return;
    if (paquet.h) {
      const [hh, mm] = paquet.h.split(':').map(Number);
      const d = new Date();
      d.setHours(hh, mm, 0, 0);
      setHoraApat(aInputLocal(d));
    }
    setPendent(paquet);
  }, []);

  const dataApat = new Date(horaApat);
  const apatsDelDia = apats.filter((a) => mateixDia(new Date(a.hora_apat), dataApat) && new Date(a.hora_apat) < dataApat);
  const acumulat = useMemo(() => sumarApats(apatsDelDia), [apatsDelDia]);

  const ctx: ContextApat = {
    perfil,
    hora_apat: dataApat.toISOString(),
    sessions,
    acumulat_dia: config.registraTotsElsApats ? acumulat : null,
  };
  const { previa, propera } = sessionsClau(ctx);
  const modePrevist = determinarMode(ctx);
  const obj = objectiusApat(perfil.pes_kg);
  useEffect(() => {
    if (!pendent) return;
    setPendent(null);
    try {
      setResultat(resultatImportat(pendent, ctx));
      setDesat(false);
      setMissatge({ text: 'Resultat importat. Revisa\'l i prem «Desar al diari».', tipus: 'info' });
    } catch (e) {
      setMissatge({ text: e instanceof ErrorAnalisi ? e.message : String(e), tipus: 'error' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendent]);

  const nomXat = config.assistent === 'gemini' ? 'Gemini' : 'Claude';
  const urlXat = config.assistent === 'gemini' ? 'https://gemini.google.com/app' : 'https://claude.ai/new';
  const actPerfil = (p: Partial<PerfilIBloc>) => setPerfil((x) => ({ ...x, ...p }));
  const actConfig = (c: Partial<ConfigNutri>) => setConfig((x) => ({ ...x, ...c }));

  const triarFoto = async (f: File | undefined) => {
    if (!f) return;
    setResultat(null); setDesat(false); setMissatge(null);
    try {
      setFoto(await prepararImatge(f));
    } catch {
      setMissatge({ text: "No s'ha pogut llegir la imatge.", tipus: 'error' });
    }
  };

  const analitzar = async () => {
    if (!foto && !descripcio.trim()) return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setCarregant(true); setMissatge(null); setResultat(null); setDesat(false);
    try {
      const { resultat } = await analitzarPlat({ apiKey: config.apiKey, model: config.model, imatge: foto?.imatge ?? null, descripcio, ctx, signal: ac.signal });
      setResultat(resultat);
    } catch (e) {
      if (ac.signal.aborted) return;
      setMissatge({ text: e instanceof ErrorAnalisi ? e.message : `Error inesperat: ${String((e as Error)?.message ?? e)}`, tipus: 'error' });
    } finally {
      setCarregant(false);
    }
  };

  // Mode subscripció: tot passa al xat de Claude, sense cap cost d'API.
  const copiarPerClaude = () => {
    const text = construirTextXat(ctx, descripcio, !!foto);
    setResultat(null); setDesat(false); setRespostaXat('');
    // Totes dues accions dins del mateix toc (iOS ho exigeix per al porta-retalls i per obrir enllaços).
    const copia = navigator.clipboard?.writeText(text);
    window.open(urlXat, '_blank');
    (copia ?? Promise.reject())
      .then(() => setMissatge({ text: foto ? 'Text copiat. Enganxa\'l a ' + nomXat + ' amb la foto del plat.' : 'Text copiat. Enganxa\'l a ' + nomXat + ' i envia.', tipus: 'info' }))
      .catch(() => setMissatge({ text: "No s'ha pogut copiar automàticament.", tipus: 'error' }));
  };

  // Foto feta a l'app → full de compartir d'iOS → app de Claude (foto + text), sense cost d'API.
  const enviarAClaude = () => {
    if (!foto) return;
    const text = construirTextXat(ctx, descripcio, true);
    setResultat(null); setDesat(false); setRespostaXat('');
    // També al porta-retalls: alguns destins del full de compartir descarten el text quan hi ha una imatge.
    navigator.clipboard?.writeText(text).catch(() => {});
    const bin = atob(foto.imatge.data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const fitxer = new File([bytes], 'plat.jpg', { type: 'image/jpeg' });
    const dades = { files: [fitxer], text };
    if (navigator.canShare?.(dades)) {
      navigator.share(dades)
        .then(() => setMissatge({ text: `Enviat. A ${nomXat}, si el text no hi és, enganxa'l (ja està copiat) i envia.`, tipus: 'info' }))
        .catch((e) => { if (e?.name !== 'AbortError') setMissatge({ text: `No s'ha pogut compartir. Fes servir «Copiar i obrir ${nomXat}».`, tipus: 'error' }); });
    } else {
      window.open(urlXat, '_blank');
      setMissatge({ text: `Aquest navegador no pot compartir la foto: text copiat; adjunta la foto a ${nomXat} a mà.`, tipus: 'info' });
    }
  };

  const calcularDeText = (text: string) => {
    setMissatge(null);
    try {
      setResultat(llegirRespostaXat(text, ctx));
      setDesat(false);
    } catch (e) {
      setMissatge({ text: e instanceof ErrorAnalisi ? e.message : String(e), tipus: 'error' });
    }
  };

  // Un sol toc: llegeix el porta-retalls i calcula.
  const enganxarICalcular = async () => {
    let text: string;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      setMissatge({ text: 'No puc llegir el porta-retalls: obre «Enganxar a mà», mantén premut el quadre i tria «Enganxar».', tipus: 'info' });
      return;
    }
    setRespostaXat(text);
    calcularDeText(text);
  };

  const llegirResposta = () => {
    setMissatge(null);
    try {
      setResultat(llegirRespostaXat(respostaXat, ctx));
      setDesat(false);
    } catch (e) {
      setMissatge({ text: e instanceof ErrorAnalisi ? e.message : String(e), tipus: 'error' });
    }
  };

  const desarApat = () => {
    if (!resultat || !resultat.imatge_valida) return;
    setApats((a) => [...a, { id: nouId(), hora_apat: dataApat.toISOString(), resultat }]);
    setDesat(true);
  };

  const importarStrava = async () => {
    const tokens = carregarTokensStrava();
    if (!tokens) return;
    setMissatge({ text: 'Important activitats de Strava…', tipus: 'info' });
    try {
      const { sessions: noves, atleta } = await importarActivitats(config.strava, tokens, desarTokensStrava);
      if (atleta.pes_kg) actPerfil({ pes_kg: Math.round(atleta.pes_kg * 10) / 10 });
      setSessions((s) => {
        const manuals = s.filter((x) => x.font === 'manual');
        // Es conserva la intensitat corregida a mà de les que ja hi eren.
        const previes = new Map(s.map((x) => [x.id, x]));
        return [...manuals, ...noves.map((n) => (previes.has(n.id) ? { ...n, intensitat: previes.get(n.id)!.intensitat } : n))];
      });
      setMissatge({ text: `${noves.length} activitats importades des d'ahir${atleta.pes_kg ? ` · pes de Strava: ${atleta.pes_kg} kg` : ''}.`, tipus: 'info' });
    } catch (e) {
      setMissatge({ text: `${(e as Error).message} Si el navegador bloqueja la connexió (CORS), afegeix les sessions a mà.`, tipus: 'error' });
    }
  };

  const afegirSessio = () => {
    const kcal = novaSessio.kcal === '' ? null : Number(novaSessio.kcal);
    const durada = Math.max(1, Number(novaSessio.durada_min) || 0);
    const hora = new Date(novaSessio.hora).getTime();
    // Feta: l'usuari diu quan ha acabat; planificada: quan començarà.
    const inici = novaSessio.estat === 'feta' ? hora - durada * 60000 : hora;
    setSessions((s) => [...s, {
      id: nouId(), tipus: novaSessio.tipus, inici: new Date(inici).toISOString(),
      durada_min: durada, intensitat: novaSessio.intensitat, kcal, font: 'manual',
    }]);
    setNovaSessio((n) => ({ ...n, kcal: '' }));
    setMissatge({ text: `${novaSessio.tipus} afegit.`, tipus: 'info' });
  };

  const sessionsAvui = sessions.filter((x) => mateixDia(new Date(x.inici), dataApat));
  const resumDia = {
    minuts: sessionsAvui.reduce((a, x) => a + x.durada_min, 0),
    kcal: sessionsAvui.reduce((a, x) => a + kcalSessio(x, perfil.pes_kg), 0),
  };
  const objDia = objectiuDiari(perfil, sessionsAvui);
  const apatsAvui = apats.filter((a) => mateixDia(new Date(a.hora_apat), dataApat));
  const consumitAvui = sumarApats(apatsAvui);
  const balanc = balancDia(objDia, consumitAvui);

  const sessionsVisibles = [...sessions]
    .filter((s) => Math.abs(new Date(s.inici).getTime() - dataApat.getTime()) < 36 * 3600_000)
    .sort((a, b) => a.inici.localeCompare(b.inici));

  return (
    <div className="nutri">
      <section className="card">
        <h2>Perfil i bloc</h2>
        <div className="row controls">
          <label>Pes (kg)
            <input type="number" inputMode="decimal" min={30} max={200} step={0.5} value={perfil.pes_kg}
              onChange={(e) => actPerfil({ pes_kg: Number(e.target.value) || 0 })} />
          </label>
          <label>Fase de temporada
            <select value={perfil.fase_temporada} onChange={(e) => actPerfil({ fase_temporada: e.target.value as Fase })}>
              {FASES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
            </select>
          </label>
          <label>Disponibilitat energètica (setmana)
            <select value={perfil.disponibilitat_energetica_setmanal}
              onChange={(e) => actPerfil({ disponibilitat_energetica_setmanal: e.target.value as DispEnergetica })}>
              {DISP.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
            </select>
          </label>
          <label>Objectiu
            <select value={perfil.objectiu ?? 'manteniment'} onChange={(e) => actPerfil({ objectiu: e.target.value as ObjectiuComposicio })}>
              {OBJECTIUS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
            </select>
          </label>
          <label>% greix (opcional)
            <input type="number" inputMode="decimal" min={3} max={50} step={0.5} value={perfil.percentatge_greix ?? ''}
              placeholder="—" onChange={(e) => actPerfil({ percentatge_greix: e.target.value === '' ? null : Number(e.target.value) })} />
          </label>
        </div>
        <p className="small muted">
          Objectiu per àpat: {obj.proteina.obj} g de proteïna ({obj.proteina.min}–{obj.proteina.max} g).
          El % de greix permet calcular la disponibilitat energètica real (kcal/kg de massa lliure de greix).
        </p>
      </section>

      <section className="card">
        <h2>Què has entrenat?</h2>
        <div className="seg" role="radiogroup" aria-label="Estat de la sessió">
          {([['feta', "Ja l'he fet"], ['planificada', 'La faré']] as const).map(([v, t]) => (
            <button key={v} role="radio" aria-checked={novaSessio.estat === v} className={novaSessio.estat === v ? 'mode on' : 'mode'}
              onClick={() => setNovaSessio({ ...novaSessio, estat: v })}>{t}</button>
          ))}
        </div>
        <div className="row controls">
          <label>Esport
            <select value={novaSessio.tipus} onChange={(e) => setNovaSessio({ ...novaSessio, tipus: e.target.value })}>
              {TIPUS.map((t) => <option key={t}>{t}</option>)}
            </select>
          </label>
          <label>Durada (min)
            <input type="number" inputMode="numeric" min={1} value={novaSessio.durada_min}
              onChange={(e) => setNovaSessio({ ...novaSessio, durada_min: Number(e.target.value) })} />
          </label>
          <label>kcal gastades
            <input type="number" inputMode="numeric" min={0} value={novaSessio.kcal} placeholder="del rellotge"
              onChange={(e) => setNovaSessio({ ...novaSessio, kcal: e.target.value })} />
          </label>
          <label>Intensitat
            <select value={novaSessio.intensitat} onChange={(e) => setNovaSessio({ ...novaSessio, intensitat: e.target.value as Intensitat })}>
              <option value="suau">Suau (rodatge, Z1-Z2)</option>
              <option value="moderada">Moderada (tempo, Z3)</option>
              <option value="alta">Alta (sèries, Z4-Z5)</option>
            </select>
          </label>
          <label>{novaSessio.estat === 'feta' ? "Hora en què has acabat" : "Hora d'inici"}
            <input type="datetime-local" value={novaSessio.hora} onChange={(e) => setNovaSessio({ ...novaSessio, hora: e.target.value })} />
          </label>
        </div>
        <button className="primary" onClick={afegirSessio}>Afegir entrenament</button>
        <p className="small muted">Si no saps les kcal, deixa-ho en blanc i s'estimaran per durada, intensitat i pes.</p>

        {sessionsVisibles.length > 0 && (
          <table className="tbl">
            <thead><tr><th>Hora</th><th>Sessió</th><th>Min</th><th>Intensitat</th><th>kcal</th><th></th></tr></thead>
            <tbody>
              {sessionsVisibles.map((s) => (
                <tr key={s.id} className={s.id === previa?.id || s.id === propera?.id ? 'hl' : ''}>
                  <td>{new Date(s.inici).toLocaleDateString('ca', { weekday: 'short' })} {hhmm(s.inici)}–{hhmm(fiSessio(s).toISOString())}</td>
                  <td>{s.tipus}{esExigent(s) ? ' ●' : ''}</td>
                  <td>{s.durada_min}</td>
                  <td>
                    <select value={s.intensitat} aria-label="Intensitat"
                      onChange={(e) => setSessions((l) => l.map((x) => (x.id === s.id ? { ...x, intensitat: e.target.value as Intensitat } : x)))}>
                      {INTENS.map((i) => <option key={i}>{i}</option>)}
                    </select>
                  </td>
                  <td>{kcalSessio(s, perfil.pes_kg)}{s.kcal == null ? '*' : ''}</td>
                  <td><button className="link" aria-label="Elimina" onClick={() => setSessions((l) => l.filter((x) => x.id !== s.id))}>✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {sessionsVisibles.length > 0 && <p className="small muted">● sessió exigent (alta intensitat o ≥ 90 min) · * kcal estimades</p>}
        {resumDia.minuts > 0 && (
          <p className="notice">
            Avui: {resumDia.minuts} min d'entrenament · {resumDia.kcal} kcal gastades entrenant ·
            mira el balanç del dia a sota.
          </p>
        )}

        <details>
          <summary>Importar de Strava (opcional)</summary>
          <div className="row">
            {stravaConnectat ? (
              <>
                <button onClick={importarStrava}>Importar de Strava</button>
                <button className="link" onClick={() => { desarTokensStrava(null); setStravaConnectat(false); }}>Desconnectar</button>
              </>
            ) : (
              <button disabled={!config.strava.clientId || !config.strava.clientSecret}
                onClick={() => { location.href = urlAutoritzacio(config.strava); }}>
                Connectar Strava
              </button>
            )}
            {!config.strava.clientId && <span className="small muted">Cal configurar l'app de Strava a Configuració.</span>}
          </div>
        </details>
      </section>

      <section className="card balanc">
        <h2>Balanç del dia</h2>
        <p className="small muted">
          {OBJECTIUS.find(([v]) => v === objDia.objectiu)![1]} · manteniment ≈ {objDia.kcal_manteniment} kcal
          {objDia.ajust !== 0 && <> ({objDia.ajust > 0 ? '+' : ''}{objDia.ajust} kcal)</>}
          {objDia.kcal_exercici > 0 && <> · inclou {objDia.kcal_exercici} kcal d'entrenament</>}
        </p>
        <p className={`estat ${balanc.estat}`}>
          {balanc.estat === 'assolit' && <>Objectiu assolit ({consumitAvui.kcal} de {objDia.kcal} kcal)</>}
          {balanc.estat === 'falta' && <>Et falten <strong>{balanc.falta.kcal} kcal</strong> per arribar a {objDia.kcal} kcal</>}
          {balanc.estat === 'excés' && <>T'has passat <strong>{-balanc.falta.kcal} kcal</strong> de l'objectiu de {objDia.kcal} kcal</>}
        </p>
        {([
          ['kcal', 'Energia', consumitAvui.kcal, objDia.kcal, 'kcal'],
          ['p', 'Proteïna', consumitAvui.proteina_g, objDia.proteina_g, 'g'],
          ['c', 'Carbohidrats', consumitAvui.carbohidrats_g, objDia.carbohidrats_g, 'g'],
          ['g', 'Greix', consumitAvui.greixos_g, objDia.greixos_g, 'g'],
        ] as const).map(([k, nom, fet, obj, u]) => {
          const resta = Math.round((obj - fet) * 10) / 10;
          return (
            <div key={k} className="barra">
              <div className="barra-cap">
                <span>{nom}</span>
                <span className="muted">{Math.round(fet)} / {obj} {u} · {resta >= 0 ? `falten ${resta}` : `+${-resta} de més`}</span>
              </div>
              <div className="barra-fons"><div className={`barra-ple ${fet > obj * 1.05 ? 'excés' : ''}`} style={{ width: `${Math.min(100, obj > 0 ? (fet / obj) * 100 : 0)}%` }} /></div>
            </div>
          );
        })}
        {objDia.avisos.map((a, i) => <p key={i} className="small status warn">{a}</p>)}
        <p className="small muted">
          {apatsAvui.length} àpats desats avui. Només compta el que desis al diari.
          {sessionsAvui.length === 0 && ' Sense entrenaments afegits: objectiu de dia de descans.'}
        </p>
      </section>

      <section className="card">
        <h2>Àpat</h2>
        <div className="row controls">
          <label>Hora de l'àpat
            <input type="datetime-local" value={horaApat} onChange={(e) => { setHoraApat(e.target.value); setResultat(null); }} />
          </label>
          <label className="check">
            <input type="checkbox" checked={config.registraTotsElsApats} onChange={(e) => actConfig({ registraTotsElsApats: e.target.checked })} />
            Registro tots els àpats a l'app
          </label>
        </div>
        <p className="small">
          Mode previst: <strong>{MODE_TXT[modePrevist]}</strong>
          {config.registraTotsElsApats
            ? <> · Acumulat abans d'aquest àpat: {acumulat.kcal} kcal, {acumulat.proteina_g} g P, {acumulat.carbohidrats_g} g CHO ({apatsDelDia.length} àpats)</>
            : <> · Sense acumulat: el balanç diari no es calcularà</>}
        </p>
        <label className="foto">
          <input type="file" accept="image/*" capture="environment" onChange={(e) => triarFoto(e.target.files?.[0])} />
          <span>{foto ? 'Canviar foto' : 'Fer o triar una foto del plat'}</span>
        </label>
        {foto && (
          <div className="row">
            <img className="preview" src={foto.url} alt="Plat a analitzar" />
            <button className="link" onClick={() => setFoto(null)}>Treure la foto</button>
          </div>
        )}
        <label className="descripcio">{foto ? 'Afegeix detalls (opcional)' : 'No tens foto? Escriu el que has menjat'}
          <textarea value={descripcio} onChange={(e) => { setDescripcio(e.target.value); setResultat(null); }} rows={3}
            placeholder="Ex.: 150 g d'arròs bullit, 2 ous ferrats, amanida amb una cullerada d'oli, 1 plàtan" />
        </label>
        {config.apiKey ? (
          <div className="row">
            <button className="primary" disabled={(!foto && !descripcio.trim()) || carregant} onClick={analitzar}>
              {carregant ? 'Analitzant…' : foto ? 'Analitzar plat (API, de pagament)' : 'Analitzar text (API, de pagament)'}
            </button>
            {carregant && <button onClick={() => { abortRef.current?.abort(); setCarregant(false); }}>Cancel·lar</button>}
          </div>
        ) : (
          <>
          <div className="seg" role="radiogroup" aria-label="Xat on es fa l'anàlisi">
            {(['claude', 'gemini'] as const).map((a) => (
              <button key={a} role="radio" aria-checked={config.assistent === a} className={config.assistent === a ? 'mode on' : 'mode'}
                onClick={() => actConfig({ assistent: a })}>
                {a === 'claude' ? 'Claude' : 'Gemini'}
              </button>
            ))}
          </div>
          <ol className="passos">
            <li>
              {foto ? (
                <>
                  <button className="primary" onClick={enviarAClaude}>Enviar a {nomXat}</button>
                  <div className="small muted">S'obre el full de compartir: tria {nomXat}. Hi van la foto i el text, i després envies.</div>
                  <button className="link" onClick={copiarPerClaude}>No surt {nomXat}? Copiar el text i obrir-lo al navegador</button>
                </>
              ) : (
                <>
                  <button className="primary" disabled={!descripcio.trim()} onClick={copiarPerClaude}>Copiar i obrir {nomXat}</button>
                  <div className="small muted">S'obre {nomXat} amb el text copiat: enganxa'l i envia.</div>
                </>
              )}
            </li>
            <li>A {nomXat}, toca el botó de copiar de la resposta i torna aquí.</li>
            <li>
              <button className="primary" onClick={enganxarICalcular}>Enganxar i calcular</button>
              <details>
                <summary>Enganxar a mà</summary>
                <textarea value={respostaXat} onChange={(e) => setRespostaXat(e.target.value)} rows={4}
                  placeholder={`Enganxa aquí la resposta de ${nomXat}`} aria-label="Resposta del xat" />
                <button disabled={!respostaXat.trim()} onClick={llegirResposta}>Calcular</button>
              </details>
            </li>
          </ol>
          </>
        )}
        {missatge && <p className={`notice ${missatge.tipus === 'error' ? 'status crit' : ''}`} role="status">{missatge.text}</p>}
      </section>

      {resultat && <Resultat r={resultat} onDesar={desarApat} desat={desat} />}

      {apats.length > 0 && (
        <section className="card">
          <h2>Diari d'avui</h2>
          <table className="tbl">
            <thead><tr><th>Hora</th><th>Plat</th><th>kcal</th><th>P</th><th>CHO</th><th>G</th><th></th></tr></thead>
            <tbody>
              {apats.filter((a) => mateixDia(new Date(a.hora_apat), dataApat)).map((a) => (
                <tr key={a.id}>
                  <td>{hhmm(a.hora_apat)}</td><td>{a.resultat.nom_plat_estimat}</td><td>{a.resultat.totals.kcal}</td>
                  <td>{a.resultat.totals.proteina_g}</td><td>{a.resultat.totals.carbohidrats.totals_g}</td><td>{a.resultat.totals.greixos.totals_g}</td>
                  <td><button className="link" aria-label="Elimina" onClick={() => setApats((l) => l.filter((x) => x.id !== a.id))}>✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <details className="card">
        <summary>Configuració</summary>
        <p className="small">Sense clau, l'app fa servir la teva subscripció de Claude (gratis). La clau de l'API és opcional i es paga per foto.</p>
        <label>Clau de l'API de Claude (opcional, de pagament)
          <input type="password" autoComplete="off" value={config.apiKey} onChange={(e) => actConfig({ apiKey: e.target.value.trim() })} placeholder="sk-ant-…" />
        </label>
        <label>Model
          <input type="text" value={config.model} onChange={(e) => actConfig({ model: e.target.value.trim() })} />
        </label>
        <p className="small muted">
          La clau es desa només en aquest dispositiu i les fotos s'envien directament a l'API d'Anthropic.
          Fes-la servir només per a ús personal: no comparteixis l'app amb la teva clau configurada.
        </p>
        <label>Strava — Client ID
          <input type="text" value={config.strava.clientId} onChange={(e) => actConfig({ strava: { ...config.strava, clientId: e.target.value.trim() } })} />
        </label>
        <label>Strava — Client Secret
          <input type="password" autoComplete="off" value={config.strava.clientSecret} onChange={(e) => actConfig({ strava: { ...config.strava, clientSecret: e.target.value.trim() } })} />
        </label>
        <p className="small muted">
          Crea una aplicació a strava.com/settings/api amb «Authorization Callback Domain» = {location.hostname}.
        </p>
      </details>
    </div>
  );
}

function Resultat({ r, onDesar, desat }: { r: ResultatNutricio; onDesar: () => void; desat: boolean }) {
  if (!r.imatge_valida) {
    return (
      <section className="card">
        <h2>Imatge no vàlida</h2>
        <p>{r.indicacions_practiques.resum_executiu}</p>
      </section>
    );
  }
  const t = r.totals;
  const at = r.avaluacio_timing;
  const ac = r.avaluacio_cientifica;
  return (
    <section className="card resultat" aria-live="polite">
      <h2>{r.nom_plat_estimat}</h2>
      <p className="small muted">Confiança de l'estimació: {r.confianca_estimacio}</p>
      <p>{r.indicacions_practiques.resum_executiu}</p>

      <div className="metrics">
        <div className="metric big"><span className="m-label">kcal</span><span className="m-value">{t.kcal}</span><span className="small muted">{t.kcal_min}–{t.kcal_max}</span></div>
        <div className="metric"><span className="m-label">Proteïna</span><span className="m-value">{t.proteina_g}<small> g</small></span></div>
        <div className="metric"><span className="m-label">CHO</span><span className="m-value">{t.carbohidrats.totals_g}<small> g</small></span><span className="small muted">IG {t.carbohidrats.index_glucemic_estimat}</span></div>
        <div className="metric"><span className="m-label">Greix</span><span className="m-value">{t.greixos.totals_g}<small> g</small></span></div>
      </div>
      <p className="small muted">
        Sucres {t.carbohidrats.sucres_g} g · fibra {t.carbohidrats.fibra_g} g · greixos: saturats {t.greixos.saturats_g} g,
        monoinsaturats {t.greixos.monoinsaturats_g} g, poliinsaturats {t.greixos.poliinsaturats_g} g · ràtio CHO:PRO {at.ratio_cho_pro}
      </p>

      <table className="tbl">
        <thead><tr><th>Aliment</th><th>g</th><th>kcal</th><th>P</th><th>CHO</th><th>G</th></tr></thead>
        <tbody>
          {r.aliments_detectats.map((a, i) => (
            <tr key={i} title={a.notes}>
              <td>{a.nom}{a.notes ? <div className="small muted">{a.notes}</div> : null}</td>
              <td>{a.grams_estimats}</td><td>{a.kcal}</td><td>{a.proteina_g}</td><td>{a.carbohidrats_g}</td><td>{a.greixos_g}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3>Timing · {MODE_TXT[at.mode]}</h3>
      <p><strong>{VEREDICTE_TXT[at.veredicte]}</strong> · adequació {at.puntuacio_adequacio}/100</p>
      {at.finestra_metabolica.aplicable && <p className="small">Finestra {at.finestra_metabolica.estat}: {at.finestra_metabolica.missatge}</p>}

      <h3>Avaluació científica</h3>
      <ul className="avals">
        <li><strong>Periodització de CHO</strong> ({ac.perioditzacio_cho.estrategia_detectada.replace('_', ' ')}{ac.perioditzacio_cho.alineada_amb_sessio ? ', alineada' : ', no alineada'}): {ac.perioditzacio_cho.feedback}</li>
        <li><strong className={`status ${classeNivell(ac.risc_red_s.nivell_alerta)}`}>RED-S: {ac.risc_red_s.nivell_alerta}</strong> — {ac.risc_red_s.missatge}</li>
        <li><strong className={`status ${classeNivell(ac.risc_gastrointestinal.nivell_risc)}`}>Risc GI: {ac.risc_gastrointestinal.nivell_risc}</strong>
          {ac.risc_gastrointestinal.factors_detectats.length ? ` (${ac.risc_gastrointestinal.factors_detectats.join(', ')})` : ''} — {ac.risc_gastrointestinal.feedback}</li>
        <li><strong>Hidratació i electròlits ({ac.hidratacio_i_suplements.necessitat_electrolits})</strong>: {ac.hidratacio_i_suplements.recomanacio}</li>
      </ul>

      <h3>Balanç del dia</h3>
      <p className="small">
        {r.balanc_strava_diari.cobreix_necessitat_restant === null ? '' : r.balanc_strava_diari.cobreix_necessitat_restant ? '✔ ' : '✖ '}
        {r.balanc_strava_diari.impacte_objectiu}
      </p>

      <div className="cols">
        <div><h3>Punts forts</h3><ul>{r.indicacions_practiques.punts_forts.map((p, i) => <li key={i}>{p}</li>)}</ul></div>
        <div><h3>Què hi falta o canviaria</h3><ul>{r.indicacions_practiques.que_hi_falta_o_canviar.map((p, i) => <li key={i}>{p}</li>)}</ul></div>
      </div>
      <div className="row">
        <button className="primary" disabled={desat} onClick={onDesar}>{desat ? 'Desat al diari' : 'Desar al diari'}</button>
      </div>
      <p className="small muted">Estimació visual: els grams poden variar un 20–40 %, sobretot l'oli i les salses. No substitueix un dietista-nutricionista.</p>
    </section>
  );
}
