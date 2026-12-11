import { KinetixVBTEngine, RepMetrics } from '../src/engine/kinetix-vbt-engine';
import { KinetixVBTEngine as Original } from './reference/kinetix-vbt-engine.original';
const Engine = process.env.ENGINE === 'original' ? Original : KinetixVBTEngine;
console.log('MOTOR:', process.env.ENGINE === 'original' ? 'ORIGINAL' : 'REVISAT');
import { createBarTrajectory, SimRep } from '../src/sim/barSimulator';

const RADIUS = 65; // px display
const MPP = 0.45 / (RADIUS * 2);

function run(name: string, reps: SimRep[], fps: number, noisePx = 0, startAtBottom = false) {
  const got: RepMetrics[] = [];
  const eng = new Engine({ plateRadiusPx: RADIUS }, { onRepCompleted: (r) => got.push(r) });
  const top = 200;
  const traj = createBarTrajectory(reps, { topYPx: top, metersPerPx: MPP, noisePx, leadInSec: 1 });
  const shift = startAtBottom ? reps[0].romM / MPP : 0;
  const dt = 1 / fps;
  let started = false;
  for (let t = 0; t < traj.totalSec + 1; t += dt) {
    // startAtBottom: la 1a fase és concèntrica (pes mort): repòs a baix, després puja
    let y = traj.yAt(t);
    if (startAtBottom && t < 1 + (reps[0].eccentricSec ?? 1.2)) y = top + shift;
    eng.feedExternalCoordinates(100, y, 1000 + t * 1000);
    if (!started && t > 0.3) { eng.startSet(); started = true; }
  }
  const rows = reps.map((r, i) => {
    const g = got[i];
    return `  rep${i + 1}: real VM=${r.meanVel.toFixed(2)} ROM=${(r.romM * 100).toFixed(0)}cm | motor VM=${g ? g.meanVel.toFixed(2) : '—'} ROM=${g ? g.romCm : '—'}cm` +
      (g ? `  error VM=${(((g.meanVel - r.meanVel) / r.meanVel) * 100).toFixed(0)}%` : '');
  });
  console.log(`\n[${name}] fps=${fps} soroll=${noisePx}px → reps detectades ${got.length}/${reps.length}`);
  rows.forEach((r) => console.log(r));
  if (got.length > reps.length) console.log('  EXTRA:', got.slice(reps.length).map((g) => `VM=${g.meanVel} ROM=${g.romCm}`).join(', '));
}

const squat = [1.0, 0.8, 0.6, 0.45].map((v) => ({ meanVel: v, romM: 0.5 }));
run('Sentadilla, sense soroll', squat, 60);
run('Sentadilla, sense soroll', squat, 30);
run('Sentadilla, soroll realista', squat, 60, 1.5);
run('Sentadilla, soroll realista', squat, 30, 1.5);
const heavyBench = [0.35, 0.28, 0.22].map((v) => ({ meanVel: v, romM: 0.4, stickingDip: 0.85 }));
run('Press banca pesat amb punt de bloqueig', heavyBench, 60, 1.0);
const fast = [1.3, 1.2].map((v) => ({ meanVel: v, romM: 0.45 }));
run('Càrrega lleugera ràpida', fast, 30, 1.0);
const dl = [0.7, 0.65, 0.6].map((v) => ({ meanVel: v, romM: 0.5 }));
run('Pes mort (comença a baix)', dl, 60, 1.0, true);
run('Sentadilla, soroll alt', squat, 30, 3);
const pausedBench = [0.6, 0.5, 0.4].map((v) => ({ meanVel: v, romM: 0.4, pauseBottomSec: 1.0 }));
run('Press banca amb pausa 1 s', pausedBench, 30, 1.5);
