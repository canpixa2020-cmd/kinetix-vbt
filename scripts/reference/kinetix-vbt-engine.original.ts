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

  // Estat de la Sèrie i Màquina d'Estats Biomecànica
  private isRecording = false;
  private phase: 'IDLE' | 'ECCENTRIC' | 'CONCENTRIC' = 'IDLE';
  private topY: number | null = null;
  private bottomY: number | null = null;
  private concentricStartTime = 0;
  private concentricSamples: number[] = [];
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
        }
      }
    }

    this.processKinematics(this.targetPos.y, nowMs);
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

  private processKinematics(currentY: number, nowMs: number): void {
    if (!this.prevTime) {
      this.prevTime = nowMs;
      this.smoothedY = currentY;
      return;
    }

    const dt = (nowMs - this.prevTime) / 1000;
    if (dt <= 0.005 || dt > 0.5) {
      this.prevTime = nowMs;
      return;
    }

    const prevSmoothed = this.smoothedY;
    this.smoothedY = prevSmoothed * 0.3 + currentY * 0.7;

    // En coordenades de pantalla Y creix cap avall; pujada concèntrica implica dyPx > 0
    const dyPx = prevSmoothed - this.smoothedY;
    const dyMeters = this.pixelsToMeters(dyPx);
    const instVel = dyMeters / dt;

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

  private updateRepStateMachine(yPx: number, instVel: number, nowMs: number): void {
    const thresh = this.config.velThresholdMs;

    if (this.phase === 'IDLE') {
      if (this.topY === null || yPx < this.topY) {
        this.topY = yPx;
      }
      if (instVel < -thresh) {
        this.phase = 'ECCENTRIC';
        this.bottomY = yPx;
      }
    } else if (this.phase === 'ECCENTRIC') {
      if (this.bottomY === null || yPx > this.bottomY) {
        this.bottomY = yPx;
      }
      if (instVel > thresh) {
        this.phase = 'CONCENTRIC';
        this.concentricStartTime = nowMs;
        this.concentricSamples = [instVel];
      }
    } else if (this.phase === 'CONCENTRIC') {
      if (instVel > 0.03) {
        this.concentricSamples.push(instVel);
      }

      if (instVel <= 0.04 && this.bottomY !== null) {
        const durationSec = (nowMs - this.concentricStartTime) / 1000;
        const romMeters = this.pixelsToMeters(this.bottomY - yPx);
        const romCm = Math.round(romMeters * 100);

        if (
          romCm >= this.config.minRomCm &&
          durationSec >= 0.18 &&
          this.concentricSamples.length >= 3
        ) {
          const meanVel = romMeters / durationSec;
          const peakVel = Math.max(...this.concentricSamples, meanVel);
          this.registerRep(meanVel, peakVel, romCm, durationSec, nowMs);
        }

        // Reinici per a la següent repetició
        this.phase = 'IDLE';
        this.topY = yPx;
        this.bottomY = yPx;
        this.concentricSamples = [];
      }
    }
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
