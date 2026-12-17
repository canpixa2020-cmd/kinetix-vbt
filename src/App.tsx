import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { KinetixVBTEngine, RepMetrics } from './engine/kinetix-vbt-engine';
import { LiveView, SimState, Telemetry } from './components/LiveView';
import { ProfileView } from './components/ProfileView';
import { DEFAULT_EXERCISES } from './lib/exercises';
import { computeProfile } from './lib/profile';
import { exportSetsJson, loadPrefs, loadSets, Prefs, savePrefs, saveSets, StoredSet } from './lib/storage';
import { createBarTrajectory } from './sim/barSimulator';
import { MODES, ModeId, computeTarget, getMode, zoneFeedback } from './lib/modes';

// Pestanya de nutrició en un fragment a part: el SDK de Claude no carrega fins que s'obre.
const NutritionView = lazy(() => import('./components/NutritionView').then((m) => ({ default: m.NutritionView })));

const DEFAULT_PREFS: Prefs = {
  plateRadiusPx: 65,
  plateDiameterCm: 45,
  fatigueThreshold: 20,
  mvtByExercise: Object.fromEntries(DEFAULT_EXERCISES.map((e) => [e.name, e.mvt])),
  exercise: DEFAULT_EXERCISES[0].name,
  weightKg: 60,
  mode: 'lliure',
  modeOverrides: {},
};

type Tab = 'live' | 'profile' | 'history' | 'nutrition';

export default function App() {
  const [prefs, setPrefs] = useState<Prefs>(() => loadPrefs(DEFAULT_PREFS));
  const [sets, setSets] = useState<StoredSet[]>(() => loadSets());
  const [tab, setTab] = useState<Tab>('live');
  const hasCamera = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
  const [mode, setMode] = useState<'camera' | 'simulator'>(hasCamera ? 'camera' : 'simulator');
  const [recording, setRecording] = useState(false);
  const [reps, setReps] = useState<RepMetrics[]>([]);
  const [fatigue, setFatigue] = useState(false);
  const [live, setLive] = useState({ vel: 0, phase: 'IDLE' as Telemetry['phase'], lost: false });
  const [fps, setFps] = useState(0);
  const [locked, setLocked] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [days, setDays] = useState(21);
  const [includeSim, setIncludeSim] = useState(false);
  const [cameraInfo, setCameraInfo] = useState<string | null>(null);

  const telemetryRef = useRef<Telemetry | null>(null);
  const simRef = useRef<SimState | null>(null);
  const boxRef = useRef({ w: 360, h: 480 });

  // Una sola instància del motor per a tota la vida de l'app
  const engine = useMemo(
    () =>
      new KinetixVBTEngine(
        {
          plateRadiusPx: prefs.plateRadiusPx,
          plateDiameterCm: prefs.plateDiameterCm,
          fatigueThreshold: prefs.fatigueThreshold,
        },
        {
          onFrameProcessed: (t) => {
            telemetryRef.current = t;
          },
          onRepCompleted: (rep, isFatigue) => {
            setReps((prev) => [...prev, rep]);
            setFatigue(isFatigue);
            if (isFatigue) navigator.vibrate?.([120, 60, 120]);
          },
        }
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  // Accés de depuració a les proves E2E: ?debug
  useEffect(() => {
    if (location.search.includes('debug')) (window as any).__kinetix = { engine, telemetryRef };
  }, [engine]);

  useEffect(() => savePrefs(prefs), [prefs]);
  useEffect(() => saveSets(sets), [sets]);
  const tmode = getMode(prefs.mode, prefs.modeOverrides);
  // En un mode amb objectiu, el llindar d'aturada és la pèrdua de velocitat del mode.
  const vlStop = tmode.id === 'lliure' ? prefs.fatigueThreshold : tmode.vlStop;

  useEffect(() => {
    engine.setPlateCalibration(prefs.plateRadiusPx, prefs.plateDiameterCm);
    engine.config.fatigueThreshold = vlStop;
  }, [engine, prefs.plateRadiusPx, prefs.plateDiameterCm, vlStop]);

  // Telemetria a la UI a ~10 Hz (el dibuix va a 60 fps per canvas, fora de React)
  useEffect(() => {
    const id = setInterval(() => {
      const t = telemetryRef.current;
      if (t) setLive({ vel: t.instantVel, phase: t.phase, lost: !!t.trackingLost });
    }, 100);
    return () => clearInterval(id);
  }, []);

  // Pantalla sempre encesa durant la sèrie
  useEffect(() => {
    if (!recording || !('wakeLock' in navigator)) return;
    let lock: any;
    (navigator as any).wakeLock.request('screen').then((l: any) => (lock = l)).catch(() => {});
    return () => lock?.release?.();
  }, [recording]);

  const exercises = Object.keys(prefs.mvtByExercise);
  const mvt = prefs.mvtByExercise[prefs.exercise] ?? 0.3;
  const update = (p: Partial<Prefs>) => setPrefs((prev) => ({ ...prev, ...p }));

  const startSet = () => {
    setNotice(null);
    setReps([]);
    setFatigue(false);
    engine.startSet();
    setRecording(true);
    if (mode === 'simulator') {
      // Demo: perfil fictici amb 1RM ≈ 100 kg i fatiga del 4 % per rep
      const v0 = Math.max(mvt + 0.02, mvt + (1.25 - mvt) * (1 - prefs.weightKg / 100));
      const simReps = Array.from({ length: 5 }, (_, i) => ({ meanVel: v0 * (1 - 0.04 * i), romM: 0.5 }));
      const metersPerPx = prefs.plateDiameterCm / 100 / (prefs.plateRadiusPx * 2);
      const traj = createBarTrajectory(simReps, { topYPx: boxRef.current.h * 0.25, metersPerPx, leadInSec: 0.8 });
      simRef.current = { yAt: traj.yAt, t0: performance.now(), x: boxRef.current.w * 0.5 };
    }
  };

  const stopSet = () => {
    const rec = engine.stopSet(prefs.exercise, prefs.weightKg);
    setRecording(false);
    simRef.current = null;
    if (!rec) {
      setNotice("No s'ha detectat cap repetició vàlida: la sèrie no s'ha desat.");
      return;
    }
    setSets((prev) => [...prev, { ...rec, source: mode, mode: prefs.mode }]);
    setNotice(`Sèrie desada: ${rec.reps.length} reps · millor VM ${rec.bestMeanVel.toFixed(2)} m/s · pèrdua ${rec.velocityLossPct} %`);
  };

  const profile = useMemo(
    () => computeProfile(sets, prefs.exercise, mvt, { days, includeSimulated: includeSim }),
    [sets, prefs.exercise, mvt, days, includeSim]
  );

  const last = reps[reps.length - 1];
  const best = reps.length ? Math.max(...reps.map((r) => r.meanVel)) : null;
  const own = profile.shown1RM !== null ? { slope: profile.slope, intercept: profile.intercept, oneRM: profile.shown1RM } : null;
  const target = computeTarget(tmode, prefs.exercise, own);
  const feedback = best !== null && target ? zoneFeedback(best, target, own) : null;
  const setOverride = (patch: Partial<{ pctMin: number; pctMax: number; vlStop: number }>) =>
    update({ modeOverrides: { ...prefs.modeOverrides, [tmode.id]: { pctMin: tmode.pctMin, pctMax: tmode.pctMax, vlStop: tmode.vlStop, ...patch } } });
  const mmPerPx = (prefs.plateDiameterCm * 10) / (prefs.plateRadiusPx * 2);

  return (
    <div className="app">
      <header className="top">
        <h1>Kinetix VBT</h1>
        <nav>
          {(['live', 'profile', 'history', 'nutrition'] as Tab[]).map((t) => (
            <button key={t} className={tab === t ? 'tab on' : 'tab'} onClick={() => setTab(t)} disabled={recording && t !== 'live'}>
              {t === 'live' ? 'En directe' : t === 'profile' ? 'Perfil i 1RM' : t === 'history' ? 'Historial' : 'Nutrició'}
            </button>
          ))}
        </nav>
      </header>

      {tab === 'nutrition' && (
        <Suspense fallback={<p className="muted">Carregant…</p>}>
          <NutritionView />
        </Suspense>
      )}

      {tab !== 'nutrition' && <section className="row controls">
        <label>
          Exercici
          <select value={prefs.exercise} onChange={(e) => update({ exercise: e.target.value })} disabled={recording}>
            {exercises.map((ex) => <option key={ex}>{ex}</option>)}
          </select>
        </label>
        <label>
          Càrrega (kg)
          <input type="number" inputMode="decimal" min={0} step={2.5} value={prefs.weightKg}
            onChange={(e) => update({ weightKg: Number(e.target.value) })} disabled={recording} />
        </label>
        {tab === 'live' && (
          <label>
            Font
            <select value={mode} onChange={(e) => { setMode(e.target.value as any); setLocked(false); }} disabled={recording}>
              {hasCamera && <option value="camera">Càmera</option>}
              <option value="simulator">Simulador</option>
            </select>
          </label>
        )}
      </section>}

      {tab === 'live' && (
        <>
          <div className="modes" role="radiogroup" aria-label="Mode d'entrenament">
            {MODES.map((m) => (
              <button key={m.id} role="radio" aria-checked={prefs.mode === m.id}
                className={prefs.mode === m.id ? 'mode on' : 'mode'} disabled={recording}
                onClick={() => update({ mode: m.id as ModeId })}>
                {m.name}
              </button>
            ))}
          </div>
          {tmode.id !== 'lliure' && (
            <section className="target" aria-live="polite">
              <p className="t-main">
                <strong>{tmode.pctMin}–{tmode.pctMax} % 1RM</strong>
                {target ? <> · VM objectiu <strong>{target.vLow.toFixed(2)}–{target.vHigh.toFixed(2)} m/s</strong></> : null}
                {' '}· atura a −{tmode.vlStop} %
              </p>
              {target?.kgMin != null && (
                <p className="t-sub">Càrrega suggerida: <strong>{target.kgMin}–{target.kgMax} kg</strong></p>
              )}
              <p className="t-sub muted">
                {target ? `Font: ${target.sourceLabel}.` : `${prefs.exercise}: sense equació general en VM verificada. Calen 3 càrregues al teu perfil per calcular la velocitat objectiu.`}
                {' '}{tmode.cue}
              </p>
            </section>
          )}
          <LiveView
            key={mode}
            engine={engine}
            mode={mode}
            plateRadiusPx={prefs.plateRadiusPx}
            telemetryRef={telemetryRef}
            simRef={simRef}
            onFps={setFps}
            onLocked={setLocked}
            onBoxSize={(w, h) => (boxRef.current = { w, h })}
            onCameraInfo={setCameraInfo}
          />

          <section className="metrics" aria-live="polite">
            <Metric label="Reps" value={String(reps.length)} />
            <Metric label="VM última" value={last ? last.meanVel.toFixed(2) : '—'} unit="m/s" big />
            <Metric label="ROM" value={last ? String(last.romCm) : '—'} unit="cm" />
            <Metric label="Pèrdua VM" value={last ? String(last.lossPct) : '—'} unit="%" alert={fatigue} />
          </section>
          {feedback && (
            <p className={`status ${feedback.status === 'zona' ? 'good' : 'warn'}`} role="status">
              {feedback.status === 'zona'
                ? `✓ Càrrega dins la zona de ${tmode.name.toLowerCase()} (millor VM ${best!.toFixed(2)} m/s).`
                : `${feedback.status === 'rapida' ? '↑ Massa ràpida' : '↓ Massa lenta'} per a ${tmode.name.toLowerCase()} (millor VM ${best!.toFixed(2)} m/s)` +
                  (feedback.deltaKg !== null ? `: ${feedback.deltaKg > 0 ? 'puja' : 'baixa'} uns ${Math.abs(feedback.deltaKg)} kg a la propera sèrie.` : `: ${feedback.status === 'rapida' ? 'puja' : 'baixa'} la càrrega a la propera sèrie.`)}
            </p>
          )}
          {fatigue && (
            <p className="status crit" role="alert">
              ⛔ Pèrdua de velocitat ≥ {vlStop} %{tmode.id !== 'lliure' ? ` (límit de ${tmode.name.toLowerCase()})` : ''}: atura la sèrie.
            </p>
          )}

          <p className="sub muted">
            Fase {phaseLabel(live.phase)} · v {live.vel.toFixed(2)} m/s · {fps} fps
            {best !== null && ` · millor VM ${best.toFixed(2)} m/s`}
            {live.lost && <span className="status warn"> · ⚠ objectiu perdut</span>}
          </p>
          {mode === 'camera' && cameraInfo && <p className="sub muted small">Càmera: {cameraInfo}</p>}
          {mode === 'camera' && fps > 0 && fps < 50 && (
            <p className="status warn">⚠ {fps} fps: en reps ràpides (&gt;1 m/s) la VM pot sortir subestimada un 10-15 %.</p>
          )}

          <div className="row">
            {!recording ? (
              <button className="primary" onClick={startSet} disabled={mode === 'camera' && !locked}>
                Inicia sèrie
              </button>
            ) : (
              <button className="danger" onClick={stopSet}>Atura i desa</button>
            )}
          </div>
          {notice && <p className="notice">{notice}</p>}

          {reps.length > 0 && (
            <table className="tbl">
              <thead><tr><th>#</th><th>VM</th><th>VP</th><th>ROM</th><th>Pèrdua</th></tr></thead>
              <tbody>
                {reps.map((r) => (
                  <tr key={r.repNumber}>
                    <td>{r.repNumber}</td><td>{r.meanVel.toFixed(2)}</td><td>{r.peakVel.toFixed(2)}</td>
                    <td>{r.romCm} cm</td><td>{r.lossPct} %</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <details className="card">
            <summary>Calibració i configuració</summary>
            <label>
              Radi del disc a la pantalla: {prefs.plateRadiusPx} px (1 px ≈ {mmPerPx.toFixed(1)} mm)
              <input type="range" min={15} max={220} value={prefs.plateRadiusPx}
                onChange={(e) => update({ plateRadiusPx: Number(e.target.value) })} disabled={recording} />
            </label>
            <p className="muted small">
              Ajusta-ho fins que el cercle discontinu coincideixi amb la vora del disc. Un error del 5 % aquí
              és un error del 5 % a totes les velocitats i ROM.
            </p>
            <label>
              Diàmetre real del disc (cm)
              <input type="number" step={0.5} value={prefs.plateDiameterCm}
                onChange={(e) => update({ plateDiameterCm: Number(e.target.value) })} disabled={recording} />
            </label>
            {tmode.id === 'lliure' ? (
              <label>
                Llindar d'alerta de pèrdua (%) · mode lliure
                <input type="number" min={5} max={60} value={prefs.fatigueThreshold}
                  onChange={(e) => update({ fatigueThreshold: Number(e.target.value) })} />
              </label>
            ) : (
              <>
                <p className="small"><strong>Paràmetres de {tmode.name.toLowerCase()}</strong> (valors de partida de la literatura VBT, editables)</p>
                <div className="row controls">
                  <label>% 1RM mín.
                    <input type="number" min={20} max={100} value={tmode.pctMin} disabled={recording}
                      onChange={(e) => setOverride({ pctMin: Number(e.target.value) })} />
                  </label>
                  <label>% 1RM màx.
                    <input type="number" min={20} max={100} value={tmode.pctMax} disabled={recording}
                      onChange={(e) => setOverride({ pctMax: Number(e.target.value) })} />
                  </label>
                  <label>Atura a pèrdua (%)
                    <input type="number" min={5} max={60} value={tmode.vlStop} disabled={recording}
                      onChange={(e) => setOverride({ vlStop: Number(e.target.value) })} />
                  </label>
                </div>
                {prefs.modeOverrides[tmode.id] && (
                  <button className="link" disabled={recording} onClick={() => {
                    const { [tmode.id]: _, ...rest } = prefs.modeOverrides;
                    update({ modeOverrides: rest });
                  }}>Restaura els valors per defecte</button>
                )}
              </>
            )}
          </details>
        </>
      )}

      {tab === 'profile' && (
        <>
          <section className="row controls">
            <label>
              MVT {prefs.exercise} (m/s)
              <input type="number" step={0.01} min={0.05} max={0.6} value={mvt}
                onChange={(e) => update({ mvtByExercise: { ...prefs.mvtByExercise, [prefs.exercise]: Number(e.target.value) } })} />
            </label>
            <label>
              Finestra
              <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                <option value={7}>7 dies</option>
                <option value={21}>21 dies</option>
                <option value={60}>60 dies</option>
                <option value={3650}>Tot</option>
              </select>
            </label>
            <label className="check">
              <input type="checkbox" checked={includeSim} onChange={(e) => setIncludeSim(e.target.checked)} />
              Inclou sèries simulades
            </label>
          </section>
          <ProfileView exercise={prefs.exercise} mvt={mvt} profile={profile} includesSimulated={includeSim} />
        </>
      )}

      {tab === 'history' && (
        <section className="card">
          <div className="row">
            <h2>Historial ({sets.length})</h2>
            <button onClick={() => exportSetsJson(sets)} disabled={!sets.length}>Exporta JSON</button>
          </div>
          {sets.length === 0 && <p className="muted">Encara no hi ha sèries desades.</p>}
          <table className="tbl">
            <tbody>
              {[...sets].reverse().map((s) => (
                <tr key={s.id}>
                  <td>{new Date(s.timestamp).toLocaleString('ca')}</td>
                  <td>
                    {s.exercise}{s.source === 'simulator' && <em className="muted"> (sim.)</em>}
                    {s.mode && s.mode !== 'lliure' && <div className="muted small">{getMode(s.mode).name}</div>}
                  </td>
                  <td>{s.weightKg} kg</td>
                  <td>{s.reps.length} reps</td>
                  <td>{s.bestMeanVel.toFixed(2)} m/s</td>
                  <td>{s.velocityLossPct} %</td>
                  <td>
                    <button className="link" onClick={() => confirm('Esborrar aquesta sèrie?') && setSets((p) => p.filter((x) => x.id !== s.id))}>
                      Esborra
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

function Metric({ label, value, unit, big, alert }: { label: string; value: string; unit?: string; big?: boolean; alert?: boolean }) {
  return (
    <div className={`metric${big ? ' big' : ''}${alert ? ' alert' : ''}`}>
      <span className="m-label">{label}</span>
      <span className="m-value">{value}{unit && <small> {unit}</small>}</span>
    </div>
  );
}

const phaseLabel = (p: Telemetry['phase']) => (p === 'IDLE' ? 'repòs' : p === 'ECCENTRIC' ? 'excèntrica' : 'concèntrica');
