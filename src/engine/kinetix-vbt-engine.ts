/**
 * ============================================================================
 * KINETIX VBT ENGINE (Velocity-Based Training Computer Vision & Kinematics)
 * ============================================================================
 * Mòdul core desacoplat de la UI, llest per integrar a React / React Native /
 * Capacitor / Next.js amb Claude Code.
 *
 * Funcionalitats incloses:
 * 1. Tracking òptic de centreide cromàtic en ROI local a 60 FPS + filtre EMA.
 * 2. Calibració mètrica en temps real basada en disc olímpic estàndard (45 cm).
 * 3. Màquina d'estats biomecànica (IDLE -> ECCENTRIC -> CONCENTRIC).
 * 4. Càlcul de Velocitat Mitjana (VM), Velocitat Pic (VP), ROM (cm) i % Pèrdua.
 * 5. Regressió lineal Perfil Càrrega-Velocitat i estimació automàtica de 1RM.
 * ============================================================================
 * REVISIÓ (integració app): API pública idèntica. Canvis interns:
 *  - Velocitat en temps real per regressió lineal en finestra de 150 ms (no
 *    diferència fotograma a fotograma, que amplificava el soroll ~±0,3 m/s).
 *  - Detecció de fases per desplaçament amb histèresi (3 cm) en lloc de
 *    llindars de velocitat instantània: robust al soroll i al punt de bloqueig.
 *  - Mètriques de cada rep calculades a posteriori amb suavitzat sense desfasament.
 *  - Suport d'exercicis que comencen per la concèntrica (pes mort).
 *  - Pèrdua de tracking: no s'alimenta la cinemàtica amb posicions congelades.
 * ============================================================================
 */

export interface Point2D {
  x: number;
  y: number;
}

export interface RGBColor {
  r: number;
  g: number;
  b: number;
}

export interface TrailPoint extends Point2D {
  vel: number;
  time: number;
}

export interface RepMetrics {
  repNumber: number;
  meanVel: number;      // Velocitat Mitjana concèntrica (m/s)
  peakVel: number;      // Velocitat Pic concèntrica (m/s)
  romCm: number;        // Rang de moviment (cm)
  lossPct: number;      // % Pèrdua de velocitat respecte la millor rep de la sèrie
  durationSec: number;  // Durada fase concèntrica (s)
  timestamp: number;
}

export interface SetRecord {
  id: number;
  timestamp: string;
  exercise: string;
  weightKg: number;
  bestMeanVel: number;
  velocityLossPct: number;
  avgRomCm: number;
  reps: RepMetrics[];
}

export interface VBTConfig {
  plateDiameterCm: number;   // Per defecte: 45 cm (disc olímpic estàndard)
  plateRadiusPx: number;     // Radi visual en píxels al canvas/vídeo
  fatigueThreshold: number;  // % de pèrdua per disparar alerta (ex: 20%)
  minRomCm: number;          // ROM mínim per validar una repetició (ex: 15 cm)
  velThresholdMs: number;    // Llindar mínim de velocitat per detectar fase (0.08 m/s)
}

export interface VBTEngineCallbacks {
  onRepCompleted?: (rep: RepMetrics, isFatigueAlert: boolean) => void;
  onFrameProcessed?: (telemetry: {
    position: Point2D;
    instantVel: number;
    phase: 'IDLE' | 'ECCENTRIC' | 'CONCENTRIC';
    trail: TrailPoint[];
    trackingLost?: boolean;
  }) => void;
}

export class KinetixVBTEngine {
  public config: VBTConfig;
  private callbacks: VBTEngineCallbacks;

  // Estat del Tracker Òptic
  private trackerActive = false;
  private targetPos: Point2D = { x: 0, y: 0 };
  private targetColor: RGBColor | null = null;
  private trail: TrailPoint[] = [];
  private smoothedY = 0;
  private prevTime = 0;
  private lostFrames = 0;
  private history: { t: number; y: number }[] = [];

  // Estat de la Sèrie i Màquina d'Estats Biomecànica
  private isRecording = false;
  private phase: 'IDLE' | 'ECCENTRIC' | 'CONCENTRIC' = 'IDLE';
  private topY: number | null = null;
  private bottomY: number | null = null;
  private concentricStartTime = 0;
  private concentricSamples: number[] = [];
  private bottomTime = 0;
  private idleLowY: number | null = null;
  private idleLowTime = 0;
  private concTopY = 0;
  private concTopTime = 0;
  private lastRepEndTime = 0;
  private currentReps: RepMetrics[] = [];
  private bestMeanVel = 0;

  constructor(config?: Partial<VBTConfig>, callbacks?: VBTEngineCallbacks) {
    this.config = {
      plateDiameterCm: 45,
      plateRadiusPx: 65,
      fatigueThreshold: 20,
      minRomCm: 15,
      velThresholdMs: 0.08,
      ...config,
    };
    this.callbacks = callbacks || {};
  }

  // --------------------------------------------------------------------------
  // 1. CALIBRACIÓ I CONVERSIÓ MÈTRICA
  // --------------------------------------------------------------------------

  public setPlateCalibration(radiusPx: number, diameterCm = 45): void {
    this.config.plateRadiusPx = Math.max(10, radiusPx);
    this.config.plateDiameterCm = diameterCm;
  }

  public pixelsToMeters(deltaPx: number): number {
    const plateDiameterPx = this.config.plateRadiusPx * 2;
    const metersPerPixel = (this.config.plateDiameterCm / 100) / plateDiameterPx;
    return deltaPx * metersPerPixel;
  }

  // --------------------------------------------------------------------------
  // 2. SELECCIÓ D'OBJECTIU I TRACKING ÒPTIC (60 FPS)
  // --------------------------------------------------------------------------

  /**
   * Fixa el punt inicial quan l'usuari toca el disc a la pantalla i mostra el color RGB.
   */
  public lockTarget(
    x: number,
    y: number,
    sampledColor?: RGBColor
  ): void {
    this.targetPos = { x, y };
    this.smoothedY = y;
    this.prevTime = performance.now();
    this.trackerActive = true;
    this.trail = [];
    this.history = [];
    this.lostFrames = 0;
    if (sampledColor) {
      this.targetColor = sampledColor;
    }
  }

  /**
   * Processa un frame de ImageData (recomanat a resolució reduïda ex. 180px d'ample)
   * per rastrejar el centroide de color dins una finestra local (ROI).
   */
  public processVideoFrame(
    imageData: ImageData,
    displayWidth: number,
    displayHeight: number,
    nowMs = performance.now()
  ): void {
    if (!this.trackerActive) return;

    if (this.targetColor) {
      const procW = imageData.width;
      const procH = imageData.height;
      const scaleX = procW / displayWidth;
      const scaleY = procH / displayHeight;

      const cx = Math.round(this.targetPos.x * scaleX);
      const cy = Math.round(this.targetPos.y * scaleY);
      const searchRadius = Math.max(18, Math.round(this.config.plateRadiusPx * scaleX * 1.2));

      const startX = Math.max(0, cx - searchRadius);
      const startY = Math.max(0, cy - searchRadius);
      const w = Math.min(procW - startX, searchRadius * 2);
      const h = Math.min(procH - startY, searchRadius * 2);

      if (w > 0 && h > 0) {
        const data = imageData.data;
        const { r: tr, g: tg, b: tb } = this.targetColor;
        let sumX = 0;
        let sumY = 0;
        let totalWeight = 0;

        for (let py = startY; py < startY + h; py++) {
          for (let px = startX; px < startX + w; px++) {
            const idx = (py * procW + px) * 4;
            const dr = data[idx] - tr;
            const dg = data[idx + 1] - tg;
            const db = data[idx + 2] - tb;
            const distSq = dr * dr + dg * dg + db * db;

            if (distSq < 2600) {
              const weight = 1 / (1 + distSq * 0.01);
              sumX += px * weight;
              sumY += py * weight;
              totalWeight += weight;
            }
          }
        }

        if (totalWeight > 2) {
          const newX = (sumX / totalWeight) / scaleX;
          const newY = (sumY / totalWeight) / scaleY;
          // Filtre EMA (Exponential Moving Average) per suavitzar tremolor del sensor
          this.targetPos.x = this.targetPos.x * 0.35 + newX * 0.65;
          this.targetPos.y = this.targetPos.y * 0.25 + newY * 0.75;
          this.lostFrames = 0;
        } else {
          this.lostFrames++;
        }
      }
    }

    // Si l'objectiu s'ha perdut, no alimentem la cinemàtica amb una posició congelada
    // (es llegiria com velocitat 0 i tallaria la repetició).
    if (this.lostFrames >= 3) {
      this.callbacks.onFrameProcessed?.({
        position: { ...this.targetPos },
        instantVel: 0,
        phase: this.phase,
        trail: [...this.trail],
        trackingLost: true,
      });
      return;
    }

    this.processKinematics(this.targetPos.y, nowMs);
  }

  /** Per a seguidors externs: indica que en aquest frame no s'ha trobat l'objectiu (no s'alimenta la cinemàtica). */
  public markTrackingLost(): void {
    this.callbacks.onFrameProcessed?.({
      position: { ...this.targetPos },
      instantVel: 0,
      phase: this.phase,
      trail: [...this.trail],
      trackingLost: true,
    });
  }

  /**
   * També es pot alimentar directament amb coordenades externes (ex. MediaPipe / PoseNet / Simulador)
   */
  public feedExternalCoordinates(x: number, y: number, nowMs = performance.now()): void {
    this.targetPos = { x, y };
    this.trackerActive = true;
    this.processKinematics(y, nowMs);
  }

  // --------------------------------------------------------------------------
  // 3. CINEMÀTICA I DETECCIÓ DE REPETICIONS
  // --------------------------------------------------------------------------

  private cmToPx(cm: number): number {
    return cm / 100 / this.pixelsToMeters(1);
  }

  /** Regressió lineal de y(t) sobre els últims `windowMs`: posició ajustada (px) i velocitat (m/s, + = amunt). */
  private fitRecent(windowMs: number): { pos: number; vel: number } {
    const h = this.history;
    const tEnd = h[h.length - 1].t;
    let n = 0, st = 0, sy = 0, stt = 0, sty = 0;
    for (let i = h.length - 1; i >= 0 && tEnd - h[i].t <= windowMs; i--) {
      const t = (h[i].t - tEnd) / 1000;
      n++; st += t; sy += h[i].y; stt += t * t; sty += t * h[i].y;
    }
    const den = n * stt - st * st;
    if (n < 2 || den <= 0) return { pos: h[h.length - 1].y, vel: 0 };
    const slope = (n * sty - st * sy) / den; // px/s
    const intercept = (sy - slope * st) / n;  // valor a t = tEnd
    return { pos: intercept, vel: -this.pixelsToMeters(slope) };
  }

  private processKinematics(currentY: number, nowMs: number): void {
    if (!this.prevTime || this.history.length === 0) {
      this.prevTime = nowMs;
      this.smoothedY = currentY;
      this.history = [{ t: nowMs, y: currentY }];
      return;
    }

    const dt = (nowMs - this.prevTime) / 1000;
    if (dt <= 0.005) return; // fotograma duplicat
    if (dt > 0.5) {
      // Forat a la seqüència: reiniciem l'historial
      this.prevTime = nowMs;
      this.history = [{ t: nowMs, y: currentY }];
      this.smoothedY = currentY;
      return;
    }

    this.history.push({ t: nowMs, y: currentY });
    while (this.history.length > 2 && nowMs - this.history[0].t > 15000) this.history.shift();

    const { pos, vel: instVel } = this.fitRecent(150);
    this.smoothedY = pos;

    this.trail.push({
      x: this.targetPos.x,
      y: this.smoothedY,
      vel: instVel,
      time: nowMs,
    });
    if (this.trail.length > 45) this.trail.shift();

    if (this.isRecording) {
      this.updateRepStateMachine(this.smoothedY, instVel, nowMs);
    }

    this.callbacks.onFrameProcessed?.({
      position: { ...this.targetPos, y: this.smoothedY },
      instantVel: instVel,
      phase: this.phase,
      trail: [...this.trail],
    });

    this.prevTime = nowMs;
  }

  /**
   * Detecció de fases per desplaçament amb histèresi (robusta al soroll):
   *  IDLE -> ECCENTRIC quan la barra baixa > 3 cm des del punt alt.
   *  IDLE -> CONCENTRIC quan puja > 3 cm des del punt baix (exercicis que comencen a baix).
   *  ECCENTRIC -> CONCENTRIC quan puja > 3 cm des del punt més baix.
   *  CONCENTRIC acaba quan torna a baixar > 2,5 cm o queda aturada 500 ms al punt alt.
   */
  private updateRepStateMachine(yPx: number, _instVel: number, nowMs: number): void {
    const hyst = this.cmToPx(3);
    const settle = this.cmToPx(2.5);

    if (this.phase === 'IDLE') {
      if (this.topY === null || yPx < this.topY) this.topY = yPx;
      if (this.idleLowY === null || yPx > this.idleLowY) {
        this.idleLowY = yPx;
        this.idleLowTime = nowMs;
      }
      if (yPx > this.topY + hyst) {
        this.phase = 'ECCENTRIC';
        this.bottomY = yPx;
        this.bottomTime = nowMs;
      } else if (yPx < this.idleLowY - hyst) {
        this.phase = 'CONCENTRIC';
        this.bottomY = this.idleLowY;
        this.bottomTime = this.idleLowTime;
        this.concTopY = yPx;
        this.concTopTime = nowMs;
      }
    } else if (this.phase === 'ECCENTRIC') {
      if (this.bottomY === null || yPx > this.bottomY) {
        this.bottomY = yPx;
        this.bottomTime = nowMs;
      }
      if (yPx < this.bottomY - hyst) {
        this.phase = 'CONCENTRIC';
        this.concTopY = yPx;
        this.concTopTime = nowMs;
      }
    } else if (this.phase === 'CONCENTRIC') {
      if (yPx < this.concTopY) {
        this.concTopY = yPx;
        this.concTopTime = nowMs;
      }
      if (yPx > this.concTopY + settle || nowMs - this.concTopTime > 500) {
        // Mai reanalitzar dades de la repetició anterior
        const m = this.analyzeConcentric(Math.max(this.bottomTime - 800, this.lastRepEndTime), nowMs);
        if (m && m.romCm >= this.config.minRomCm && m.durationSec >= 0.18) {
          this.registerRep(m.meanVel, m.peakVel, m.romCm, m.durationSec, nowMs);
        }
        this.phase = 'IDLE';
        this.lastRepEndTime = this.concTopTime;
        this.topY = this.concTopY;
        this.idleLowY = yPx;
        this.idleLowTime = nowMs;
        this.bottomY = yPx;
        this.concentricSamples = [];
      }
    }
  }

  /**
   * Anàlisi a posteriori de la fase concèntrica amb suavitzat centrat (sense desfasament):
   * inici/final = on la velocitat suavitzada creua 0,05 m/s al voltant del recorregut ascendent.
   */
  private analyzeConcentric(
    fromMs: number,
    toMs: number
  ): { meanVel: number; peakVel: number; romCm: number; durationSec: number } | null {
    const seg = this.history.filter((p) => p.t >= fromMs && p.t <= toMs);
    if (seg.length < 5) return null;

    const half = 60; // ms a cada costat (ajustat per simulació, veure scripts/accuracy-report.ts)
    const pos: number[] = [];
    const vel: number[] = [];
    for (let i = 0; i < seg.length; i++) {
      const tc = seg[i].t;
      let n = 0, st = 0, sy = 0, stt = 0, sty = 0;
      for (let j = i; j >= 0 && tc - seg[j].t <= half; j--) {
        const t = (seg[j].t - tc) / 1000;
        n++; st += t; sy += seg[j].y; stt += t * t; sty += t * seg[j].y;
      }
      for (let j = i + 1; j < seg.length && seg[j].t - tc <= half; j++) {
        const t = (seg[j].t - tc) / 1000;
        n++; st += t; sy += seg[j].y; stt += t * t; sty += t * seg[j].y;
      }
      const den = n * stt - st * st;
      const slope = den > 0 ? (n * sty - st * sy) / den : 0;
      pos.push((sy - slope * st) / n);
      vel.push(-this.pixelsToMeters(slope));
    }

    // Punt alt final i punt baix previ
    let topIdx = 0;
    for (let i = 1; i < pos.length; i++) if (pos[i] < pos[topIdx]) topIdx = i;
    let botIdx = 0;
    for (let i = 1; i < topIdx; i++) if (pos[i] > pos[botIdx]) botIdx = i;
    if (topIdx <= botIdx + 2) return null;

    // Cerquem des de DINS del moviment cap enfora (10 % i 90 % del recorregut),
    // perquè el soroll de les pauses a baix/dalt no allargui la fase.
    const vOn = 0.05;
    const rom = pos[botIdx] - pos[topIdx];
    let i10 = botIdx;
    while (i10 < topIdx && pos[botIdx] - pos[i10] < 0.1 * rom) i10++;
    let i90 = i10;
    while (i90 < topIdx && pos[botIdx] - pos[i90] < 0.9 * rom) i90++;
    let s = i10;
    while (s > botIdx && vel[s] > vOn) s--;
    s = Math.min(s + 1, i10);
    let e = i90;
    while (e < topIdx && vel[e] > vOn) e++;
    e = Math.max(e - 1, i90);
    if (e <= s) return null;
    // Interpolació lineal dels creuaments del llindar per afinar el temps
    const cross = (a: number, b: number) => {
      const va = vel[a], vb = vel[b];
      const f = vb !== va ? (vOn - va) / (vb - va) : 0;
      const k = Math.min(1, Math.max(0, f));
      return { t: seg[a].t + (seg[b].t - seg[a].t) * k, y: pos[a] + (pos[b] - pos[a]) * k };
    };
    const startP = s > 0 ? cross(s - 1, s) : { t: seg[s].t, y: pos[s] };
    const endP = e + 1 < seg.length ? cross(e, e + 1) : { t: seg[e].t, y: pos[e] };

    const durationSec = (endP.t - startP.t) / 1000;
    if (durationSec <= 0) return null;

    // Plausibilitat física: un salt > 12 cm entre dos fotogrames (> 3,6 m/s fins i tot a 30 fps)
    // no és moviment de la barra sinó un salt del tracking (objectiu perdut i recuperat, toc nou...).
    const maxJumpPx = this.cmToPx(12);
    for (let i = 1; i < seg.length; i++) {
      if (seg[i].t < startP.t - 100 || seg[i - 1].t > endP.t + 100) continue;
      if (Math.abs(seg[i].y - seg[i - 1].y) > maxJumpPx) return null;
    }
    const meanVel = this.pixelsToMeters(startP.y - endP.y) / durationSec;
    let peakVel = meanVel;
    for (let i = s; i <= e; i++) peakVel = Math.max(peakVel, vel[i]);
    const romCm = Math.round(this.pixelsToMeters(pos[botIdx] - pos[topIdx]) * 100);
    this.concentricStartTime = startP.t;
    return { meanVel, peakVel, romCm, durationSec };
  }

  private registerRep(
    rawMeanVel: number,
    rawPeakVel: number,
    romCm: number,
    durationSec: number,
    timestamp: number
  ): void {
    const vm = Math.min(2.8, Math.max(0.05, Number(rawMeanVel.toFixed(2))));
    const vp = Math.min(3.5, Math.max(vm, Number(rawPeakVel.toFixed(2))));

    if (vm > this.bestMeanVel) {
      this.bestMeanVel = vm;
    }

    const lossPct =
      this.bestMeanVel > 0
        ? Math.max(0, Math.round(((this.bestMeanVel - vm) / this.bestMeanVel) * 100))
        : 0;

    const rep: RepMetrics = {
      repNumber: this.currentReps.length + 1,
      meanVel: vm,
      peakVel: vp,
      romCm,
      lossPct,
      durationSec: Number(durationSec.toFixed(2)),
      timestamp,
    };

    this.currentReps.push(rep);
    const isFatigue = lossPct >= this.config.fatigueThreshold;
    this.callbacks.onRepCompleted?.(rep, isFatigue);
  }

  // --------------------------------------------------------------------------
  // 4. CONTROL DE SÈRIE (START / STOP)
  // --------------------------------------------------------------------------

  public startSet(): void {
    this.isRecording = true;
    this.phase = 'IDLE';
    this.topY = this.smoothedY;
    this.bottomY = this.smoothedY;
    this.idleLowY = this.smoothedY;
    this.idleLowTime = this.prevTime;
    this.lastRepEndTime = 0;
    this.concentricStartTime = 0;
    this.concentricSamples = [];
    this.currentReps = [];
    this.bestMeanVel = 0;
  }

  public stopSet(exercise: string, weightKg: number): SetRecord | null {
    this.isRecording = false;
    if (this.currentReps.length === 0) return null;

    const bestMeanVel = Math.max(...this.currentReps.map((r) => r.meanVel));
    const velocityLossPct = this.currentReps[this.currentReps.length - 1].lossPct;
    const avgRomCm = Math.round(
      this.currentReps.reduce((acc, r) => acc + r.romCm, 0) / this.currentReps.length
    );

    return {
      id: Date.now(),
      timestamp: new Date().toISOString(),
      exercise,
      weightKg,
      bestMeanVel,
      velocityLossPct,
      avgRomCm,
      reps: [...this.currentReps],
    };
  }

  // --------------------------------------------------------------------------
  // 5. PERFIL CÀRREGA-VELOCITAT I ESTIMACIÓ 1RM (REGRESSIÓ LINEAL)
  // --------------------------------------------------------------------------

  /**
   * Calcula el 1RM estimat a partir de l'historial de sèries d'un exercici
   * mitjançant regressió lineal (assumint V1RM = 0.30 m/s per defecte).
   */
  public static estimate1RM(
    sets: SetRecord[],
    exerciseName: string,
    v1rmThreshold = 0.3
  ): { estimated1RM: number | null; slope: number; intercept: number; points: { kg: number; vel: number }[] } {
    const bestByLoad: Record<number, number> = {};

    sets.forEach((set) => {
      if (set.exercise === exerciseName && set.weightKg > 0) {
        if (!bestByLoad[set.weightKg] || set.bestMeanVel > bestByLoad[set.weightKg]) {
          bestByLoad[set.weightKg] = set.bestMeanVel;
        }
      }
    });

    const points = Object.keys(bestByLoad)
      .map((kg) => ({ kg: parseFloat(kg), vel: bestByLoad[parseFloat(kg)] }))
      .sort((a, b) => a.kg - b.kg);

    if (points.length < 2) {
      return { estimated1RM: null, slope: 0, intercept: 0, points };
    }

    const n = points.length;
    const sumX = points.reduce((s, p) => s + p.kg, 0);
    const sumY = points.reduce((s, p) => s + p.vel, 0);
    const sumXY = points.reduce((s, p) => s + p.kg * p.vel, 0);
    const sumXX = points.reduce((s, p) => s + p.kg * p.kg, 0);

    const slope = (n * sumXY - sumX * sumY) / (n * sumXX - sumX * sumX);
    const intercept = (sumY - slope * sumX) / n;

    if (slope >= -0.0005) {
      return { estimated1RM: null, slope, intercept, points };
    }

    const raw1RM = (v1rmThreshold - intercept) / slope;
    const estimated1RM = raw1RM > 0 && raw1RM < 600 ? Number(raw1RM.toFixed(1)) : null;

    return { estimated1RM, slope, intercept, points };
  }
}
