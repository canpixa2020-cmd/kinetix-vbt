import { useEffect, useRef, useState } from 'react';
import type { KinetixVBTEngine, Point2D, TrailPoint } from '../engine/kinetix-vbt-engine';

export interface Telemetry {
  position: Point2D;
  instantVel: number;
  phase: 'IDLE' | 'ECCENTRIC' | 'CONCENTRIC';
  trail: TrailPoint[];
  trackingLost?: boolean;
}

export interface SimState {
  /** y(t) en px de pantalla; t en segons des de t0. */
  yAt: (t: number) => number;
  t0: number;
  x: number;
}

interface Props {
  engine: KinetixVBTEngine;
  mode: 'camera' | 'simulator';
  plateRadiusPx: number;
  telemetryRef: React.MutableRefObject<Telemetry | null>;
  simRef: React.MutableRefObject<SimState | null>;
  onFps: (fps: number) => void;
  onLocked: (locked: boolean) => void;
  onBoxSize: (w: number, h: number) => void;
  onCameraInfo?: (info: string) => void;
}

/**
 * Pide 60 fps de forma escalonada. Exigir 60 (exact) sin alternativa haría fallar la cámara
 * en los dispositivos que no lo soportan; por eso se baja la resolución antes de renunciar a los 60 fps.
 */
async function openCamera60(): Promise<{ stream: MediaStream; info: string }> {
  const base = { facingMode: { ideal: 'environment' } };
  const attempts: MediaTrackConstraints[] = [
    { ...base, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { exact: 60 } },
    { ...base, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { exact: 60 } },
    { ...base, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } },
  ];
  let lastErr: unknown = null;
  for (const video of attempts) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video });
      const track = stream.getVideoTracks()[0];
      // Algunos navegadores aceptan la petición y entregan menos: se reintenta sobre la pista abierta.
      if ((track.getSettings().frameRate ?? 0) < 59) {
        await track.applyConstraints({ ...video, frameRate: { ideal: 60 } }).catch(() => {});
      }
      const st = track.getSettings();
      return { stream, info: `${st.width ?? '?'}×${st.height ?? '?'} @ ${Math.round(st.frameRate ?? 0) || '?'} fps sol·licitats` };
    } catch (e: any) {
      lastErr = e;
      // Solo se prueba la siguiente opción si el problema son las restricciones, no un permiso denegado.
      if (e?.name !== 'OverconstrainedError' && e?.name !== 'ConstraintNotSatisfiedError') throw e;
    }
  }
  throw lastErr;
}

const PROC_WIDTH = 180; // resolució de procés recomanada pel motor

export function LiveView({ engine, mode, plateRadiusPx, telemetryRef, simRef, onFps, onLocked, onBoxSize, onCameraInfo }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const procRef = useRef<HTMLCanvasElement | null>(null);
  const lastImageRef = useRef<ImageData | null>(null);
  const boxRef = useRef({ w: 360, h: 480 });
  const radiusRef = useRef(plateRadiusPx);
  const [box, setBox] = useState({ w: 360, h: 480 });
  const [camError, setCamError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [hint, setHint] = useState<string | null>(null);

  radiusRef.current = plateRadiusPx;

  // Dimensiona la caixa a la proporció exacta del vídeo: coordenades de pantalla = fotograma sencer.
  const fitBox = (aspect: number) => {
    // Amplada útil real (sense padding): si la caixa és més ampla del que es pinta,
    // les coordenades de toc, ROI i calibració queden desplaçades.
    const maxW = wrapRef.current?.clientWidth || 360;
    const maxH = Math.max(240, window.innerHeight * 0.42); // deixa les mètriques visibles sota el vídeo
    let w = maxW;
    let h = w / aspect;
    if (h > maxH) {
      h = maxH;
      w = h * aspect;
    }
    const b = { w: Math.round(w), h: Math.round(h) };
    boxRef.current = b;
    setBox(b);
    onBoxSize(b.w, b.h);
  };

  // ---- Mode càmera -------------------------------------------------------
  useEffect(() => {
    if (mode !== 'camera') return;
    let stream: MediaStream | null = null;
    let stopped = false;
    let rafId = 0;
    let frames = 0;
    let fpsT0 = performance.now();
    const video = videoRef.current!;
    const proc = (procRef.current ??= document.createElement('canvas'));
    const pctx = proc.getContext('2d', { willReadFrequently: true })!;

    const handleFrame = (ts: number) => {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh) return;
      const ph = Math.round((PROC_WIDTH * vh) / vw);
      if (proc.width !== PROC_WIDTH || proc.height !== ph) {
        proc.width = PROC_WIDTH;
        proc.height = ph;
      }
      pctx.drawImage(video, 0, 0, PROC_WIDTH, ph);
      const img = pctx.getImageData(0, 0, PROC_WIDTH, ph);
      lastImageRef.current = img;
      engine.processVideoFrame(img, boxRef.current.w, boxRef.current.h, ts);

      frames++;
      const now = performance.now();
      if (now - fpsT0 >= 1000) {
        onFps(Math.round((frames * 1000) / (now - fpsT0)));
        frames = 0;
        fpsT0 = now;
      }
    };

    const hasRvfc = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
    const loopRvfc = () => {
      if (stopped) return;
      (video as any).requestVideoFrameCallback((now: number, meta: any) => {
        // Marca de temps de captura real del fotograma quan existeix (més precisa que performance.now()).
        const ts = meta?.captureTime ?? meta?.expectedDisplayTime ?? now;
        handleFrame(ts);
        loopRvfc();
      });
    };
    const loopRaf = () => {
      if (stopped) return;
      handleFrame(performance.now());
      rafId = requestAnimationFrame(loopRaf);
    };

    (async () => {
      try {
        const opened = await openCamera60();
        stream = opened.stream;
        onCameraInfo?.(opened.info);
        if (stopped) return;
        video.srcObject = stream;
        await video.play();
        fitBox(video.videoWidth / video.videoHeight);
        hasRvfc ? loopRvfc() : loopRaf();
      } catch (e: any) {
        setCamError(e?.message ?? String(e));
      }
    })();

    const onResize = () => video.videoWidth && fitBox(video.videoWidth / video.videoHeight);
    window.addEventListener('resize', onResize);
    return () => {
      stopped = true;
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
      stream?.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, engine]);

  // ---- Mode simulador (alimenta feedExternalCoordinates) ------------------
  useEffect(() => {
    if (mode !== 'simulator') return;
    fitBox(3 / 4);
    let rafId = 0;
    let frames = 0;
    let fpsT0 = performance.now();
    let noiseSeed = 7;
    const rnd = () => ((noiseSeed = (noiseSeed * 1664525 + 1013904223) >>> 0) / 4294967296 - 0.5);
    const loop = () => {
      const now = performance.now();
      const sim = simRef.current;
      const x = boxRef.current.w * 0.5;
      const restY = boxRef.current.h * 0.25;
      const y = sim ? sim.yAt((now - sim.t0) / 1000) : restY;
      // Soroll de tracking realista (~1 px)
      engine.feedExternalCoordinates(sim?.x ?? x, y + rnd() * 2, now);
      frames++;
      if (now - fpsT0 >= 1000) {
        onFps(Math.round((frames * 1000) / (now - fpsT0)));
        frames = 0;
        fpsT0 = now;
      }
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);
    setLocked(true);
    onLocked(true);
    return () => cancelAnimationFrame(rafId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, engine]);

  // ---- Capa de dibuix (trail, ROI, calibració) -----------------------------
  useEffect(() => {
    let rafId = 0;
    const draw = () => {
      const c = overlayRef.current;
      if (c) {
        const dpr = window.devicePixelRatio || 1;
        const { w, h } = boxRef.current;
        if (c.width !== Math.round(w * dpr)) {
          c.width = Math.round(w * dpr);
          c.height = Math.round(h * dpr);
        }
        const ctx = c.getContext('2d')!;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        const tel = telemetryRef.current;
        const r = radiusRef.current;

        if (mode === 'simulator' && tel) {
          // "Vídeo" sintètic: barra + disc
          ctx.fillStyle = '#1d1d1d';
          ctx.fillRect(0, 0, w, h);
          ctx.strokeStyle = '#555';
          ctx.lineWidth = 6;
          ctx.beginPath();
          ctx.moveTo(0, tel.position.y);
          ctx.lineTo(w, tel.position.y);
          ctx.stroke();
          ctx.fillStyle = '#2a2a2a';
          ctx.beginPath();
          ctx.arc(tel.position.x, tel.position.y, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#e24d8b';
          ctx.beginPath();
          ctx.arc(tel.position.x, tel.position.y, r * 0.18, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#9c9c9c';
          ctx.font = '12px system-ui';
          ctx.fillText('SIMULACIÓ', 10, 18);
        }

        if (tel && (locked || mode === 'simulator')) {
          // Trajectòria: verd pujant, taronja baixant
          const tr = tel.trail;
          ctx.lineWidth = 2;
          for (let i = 1; i < tr.length; i++) {
            ctx.strokeStyle = tr[i].vel > 0.05 ? '#0aac23' : tr[i].vel < -0.05 ? '#e76624' : '#9c9c9c';
            ctx.globalAlpha = 0.25 + (0.75 * i) / tr.length;
            ctx.beginPath();
            ctx.moveTo(tr[i - 1].x, tr[i - 1].y);
            ctx.lineTo(tr[i].x, tr[i].y);
            ctx.stroke();
          }
          ctx.globalAlpha = 1;
          // Cercle de calibració: ha de coincidir amb la vora del disc
          ctx.setLineDash([6, 5]);
          ctx.strokeStyle = tel.trackingLost ? '#eb6263' : '#338ced';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(tel.position.x, tel.position.y, r, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = tel.trackingLost ? '#eb6263' : '#338ced';
          ctx.beginPath();
          ctx.arc(tel.position.x, tel.position.y, 4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      rafId = requestAnimationFrame(draw);
    };
    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [mode, locked, telemetryRef]);

  // ---- Tocar el disc: fixa objectiu i color ---------------------------------
  const onPointerDown = (e: React.PointerEvent) => {
    if (mode !== 'camera') return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const img = lastImageRef.current;
    let color: { r: number; g: number; b: number } | undefined;
    if (img) {
      const px = Math.round((x / boxRef.current.w) * img.width);
      const py = Math.round((y / boxRef.current.h) * img.height);
      let r = 0, g = 0, b = 0, n = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const sx = px + dx, sy = py + dy;
          if (sx < 0 || sy < 0 || sx >= img.width || sy >= img.height) continue;
          const i = (sy * img.width + sx) * 4;
          r += img.data[i]; g += img.data[i + 1]; b += img.data[i + 2]; n++;
        }
      }
      if (n) color = { r: r / n, g: g / n, b: b / n };
    }
    // Sense color no hi ha tracking: no fixem l'objectiu en silenci.
    if (!color) {
      setHint('La càmera encara no està a punt. Torna a tocar en un segon.');
      return;
    }
    const sat = Math.max(color.r, color.g, color.b) - Math.min(color.r, color.g, color.b);
    setHint(
      sat < 45
        ? 'Color poc distintiu (gris/negre): el tracking pot confondre el disc amb el fons. Enganxa un adhesiu de color viu al centre del disc i toca\'l.'
        : null
    );
    engine.lockTarget(x, y, color);
    setLocked(true);
    onLocked(true);
  };

  return (
    <div className="live-wrap" ref={wrapRef}>
      <div className="live-box" style={{ width: box.w, height: box.h }} onPointerDown={onPointerDown}>
        {mode === 'camera' && <video ref={videoRef} playsInline muted className="live-video" />}
        <canvas ref={overlayRef} className="live-overlay" style={{ width: box.w, height: box.h }} />
        {mode === 'camera' && !locked && !camError && (
          <div className="live-hint">Toca el marcador de color del disc per fixar-lo</div>
        )}
        {hint && <div className="live-hint warn">{hint}</div>}
        {camError && (
          <div className="live-hint error">
            No s'ha pogut obrir la càmera: {camError}. Prova el mode simulador.
          </div>
        )}
      </div>
    </div>
  );
}
