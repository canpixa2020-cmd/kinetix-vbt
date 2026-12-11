import { useState } from 'react';
import type { ProfileResult } from '../lib/profile';

interface Props {
  exercise: string;
  mvt: number;
  profile: ProfileResult;
  includesSimulated: boolean;
}

/** Diagrama de dispersió càrrega (kg) vs millor VM (m/s) + recta de regressió fins a l'MVT. */
export function ProfileView({ exercise, mvt, profile, includesSimulated }: Props) {
  const [hover, setHover] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);
  const { points, slope, intercept, shown1RM } = profile;

  const W = 340, H = 220, L = 44, R = 14, T = 14, B = 34;
  const maxKg = Math.max(10, ...points.map((p) => p.kg), shown1RM ?? 0) * 1.08;
  const maxV = Math.max(1, ...points.map((p) => p.vel)) * 1.1;
  const x = (kg: number) => L + (kg / maxKg) * (W - L - R);
  const y = (v: number) => T + (1 - v / maxV) * (H - T - B);
  const xTicks = niceTicks(maxKg);
  const yTicks = niceTicks(maxV, 0.25);

  return (
    <section className="card">
      <h2>Perfil càrrega-velocitat · {exercise}</h2>
      {points.length === 0 ? (
        <p className="muted">Encara no hi ha sèries d'aquest exercici a la finestra de temps seleccionada.</p>
      ) : (
        <figure className="chart">
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Perfil càrrega-velocitat de ${exercise}`}>
            {yTicks.map((v) => (
              <g key={`y${v}`}>
                <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="grid" />
                <text x={L - 6} y={y(v) + 4} className="tick" textAnchor="end">{v.toFixed(2)}</text>
              </g>
            ))}
            {xTicks.map((k) => (
              <text key={`x${k}`} x={x(k)} y={H - B + 16} className="tick" textAnchor="middle">{k}</text>
            ))}
            <text x={(L + W - R) / 2} y={H - 4} className="axis-label" textAnchor="middle">Càrrega (kg)</text>
            <text x={10} y={T + 4} className="axis-label">m/s</text>

            {/* MVT de referència */}
            <line x1={L} x2={W - R} y1={y(mvt)} y2={y(mvt)} className="mvt" />
            <text x={L + 4} y={y(mvt) - 5} className="tick">MVT {mvt.toFixed(2)} m/s</text>

            {/* Recta de regressió (fins a l'1RM si n'hi ha) */}
            {points.length >= 2 && slope < 0 && (
              <line
                x1={x(points[0].kg)}
                y1={y(intercept + slope * points[0].kg)}
                x2={x(shown1RM ?? points[points.length - 1].kg)}
                y2={y(intercept + slope * (shown1RM ?? points[points.length - 1].kg))}
                className="fit"
              />
            )}

            {points.map((p, i) => (
              <g key={p.kg} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)}>
                <circle cx={x(p.kg)} cy={y(p.vel)} r={14} fill="transparent" />
                <circle cx={x(p.kg)} cy={y(p.vel)} r={5} className="pt" />
              </g>
            ))}

            {shown1RM !== null && (
              <g>
                <circle cx={x(shown1RM)} cy={y(mvt)} r={6} className="rm" />
                <text x={Math.min(x(shown1RM), W - R)} y={y(mvt) + 18} className="tick strong" textAnchor={x(shown1RM) > W - 50 ? 'end' : 'middle'}>
                  1RM ≈ {shown1RM} kg
                </text>
              </g>
            )}

            {hover !== null && (
              <g pointerEvents="none">
                <rect x={Math.min(x(points[hover].kg) + 8, W - 112)} y={y(points[hover].vel) - 34} width={104} height={26} rx={4} className="tip" />
                <text x={Math.min(x(points[hover].kg) + 14, W - 106)} y={y(points[hover].vel) - 17} className="tip-text">
                  {points[hover].kg} kg · {points[hover].vel.toFixed(2)} m/s
                </text>
              </g>
            )}
          </svg>
          <figcaption className="muted">
            Millor VM per càrrega · regressió lineal{includesSimulated ? ' · INCLOU DADES SIMULADES' : ''}
          </figcaption>
        </figure>
      )}

      <div className="rm-box">
        {profile.blockedReason ? (
          <p><strong>1RM estimat: —</strong> <span className="muted">{profile.blockedReason}</span></p>
        ) : (
          <p>
            <strong className="big">1RM estimat ≈ {shown1RM} kg</strong>
            {profile.r2 !== null && <span className="muted"> · R² {profile.r2.toFixed(2)} · {points.length} càrregues</span>}
          </p>
        )}
        {profile.warnings.map((w) => (
          <p key={w} className="status warn" role="status">⚠ {w}</p>
        ))}
      </div>

      {points.length > 0 && (
        <button className="link" onClick={() => setShowTable((s) => !s)}>
          {showTable ? 'Amaga la taula' : 'Mostra la taula de dades'}
        </button>
      )}
      {showTable && (
        <table className="tbl">
          <thead><tr><th>Càrrega (kg)</th><th>Millor VM (m/s)</th></tr></thead>
          <tbody>{points.map((p) => <tr key={p.kg}><td>{p.kg}</td><td>{p.vel.toFixed(2)}</td></tr>)}</tbody>
        </table>
      )}
    </section>
  );
}

function niceTicks(max: number, step?: number): number[] {
  const s = step ?? [5, 10, 20, 25, 50, 100].find((c) => max / c <= 6) ?? 100;
  const out: number[] = [];
  for (let v = 0; v <= max + 1e-9; v += s) out.push(Number(v.toFixed(2)));
  return out;
}
