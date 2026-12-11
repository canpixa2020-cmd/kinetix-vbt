/**
 * Simulador de trajectòria vertical de la barra (coordenades de pantalla, Y cap avall).
 * Serveix per a proves automàtiques i per al mode demo de l'app via feedExternalCoordinates().
 */
export interface SimRep {
  meanVel: number;       // velocitat mitjana concèntrica real (m/s)
  romM: number;          // recorregut (m)
  eccentricSec?: number; // durada excèntrica (s)
  pauseBottomSec?: number;
  pauseTopSec?: number;
  stickingDip?: number;  // 0..1: caiguda de velocitat al punt de bloqueig (0 = cap)
}

export interface SimOptions {
  topYPx: number;        // posició Y del disc a dalt (px de pantalla)
  metersPerPx: number;   // escala real (ha de coincidir amb la calibració)
  noisePx?: number;      // soroll gaussià del tracking (px, desviació típica)
  leadInSec?: number;    // repòs inicial abans de la 1a rep
  seed?: number;
}

/** Perfil normalitzat de desplaçament concèntric (0..1) amb punt de bloqueig opcional. */
function buildConcentricProfile(dip: number, n = 400): Float64Array {
  const disp = new Float64Array(n + 1);
  let acc = 0;
  for (let i = 1; i <= n; i++) {
    const u = (i - 0.5) / n;
    const v = Math.sin(Math.PI * u) * (1 - dip * Math.exp(-(((u - 0.4) / 0.09) ** 2)));
    acc += Math.max(0, v);
    disp[i] = acc;
  }
  for (let i = 0; i <= n; i++) disp[i] /= acc;
  return disp;
}

function sampleProfile(profile: Float64Array, u: number): number {
  const n = profile.length - 1;
  const f = Math.min(Math.max(u, 0), 1) * n;
  const i = Math.floor(f);
  if (i >= n) return 1;
  return profile[i] + (profile[i + 1] - profile[i]) * (f - i);
}

/** Retorna y(t) (px) i la durada total de la seqüència. */
export function createBarTrajectory(reps: SimRep[], opts: SimOptions) {
  type Seg = { t0: number; t1: number; y: (t: number) => number };
  const segs: Seg[] = [];
  let t = opts.leadInSec ?? 1;
  const top = opts.topYPx;
  segs.push({ t0: 0, t1: t, y: () => top });

  for (const r of reps) {
    const romPx = r.romM / opts.metersPerPx;
    const bottom = top + romPx;
    const ecc = r.eccentricSec ?? 1.2;
    const pb = r.pauseBottomSec ?? 0.15;
    const pt = r.pauseTopSec ?? 0.8;
    const conc = r.romM / r.meanVel;
    const prof = buildConcentricProfile(r.stickingDip ?? 0);

    const a = t;
    segs.push({ t0: a, t1: a + ecc, y: (x) => top + romPx * (1 - Math.cos(Math.PI * ((x - a) / ecc))) / 2 });
    t += ecc;
    const b = t;
    segs.push({ t0: b, t1: b + pb, y: () => bottom });
    t += pb;
    const c = t;
    segs.push({ t0: c, t1: c + conc, y: (x) => bottom - romPx * sampleProfile(prof, (x - c) / conc) });
    t += conc;
    const d = t;
    segs.push({ t0: d, t1: d + pt, y: () => top });
    t += pt;
  }
  const total = t;

  // Soroll gaussià reproduïble (Box-Muller amb LCG)
  let s = (opts.seed ?? 42) >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const noise = opts.noisePx ?? 0;

  const yAt = (time: number): number => {
    const seg = segs.find((g) => time >= g.t0 && time < g.t1) ?? segs[segs.length - 1];
    const y = time >= total ? top : seg.y(time);
    return noise > 0 ? y + gauss() * noise : y;
  };

  return { yAt, totalSec: total };
}
