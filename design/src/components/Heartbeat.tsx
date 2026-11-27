import { useEffect, useRef } from "react";

interface Props {
  /** 0 = flatline, 1 = fully alive */
  vitality: number;
  bpm: number;
  className?: string;
  /** horizontal sweep speed in CSS px per second */
  speed?: number;
  lineWidth?: number;
}

const DEAD = [255, 91, 79];
const ALIVE = [109, 255, 168];

function mix(t: number) {
  const c = DEAD.map((d, i) => Math.round(d + (ALIVE[i] - d) * t));
  return `${c[0]}, ${c[1]}, ${c[2]}`;
}

// Sum of gaussians approximating a P-QRS-T complex. phase is 0..1 within one beat.
function ecg(phase: number) {
  const g = (mu: number, sigma: number, a: number) =>
    a * Math.exp(-((phase - mu) ** 2) / (2 * sigma * sigma));
  return (
    g(0.2, 0.028, 0.11) +
    g(0.37, 0.009, -0.14) +
    g(0.4, 0.011, 1) +
    g(0.43, 0.01, -0.3) +
    g(0.66, 0.05, 0.22)
  );
}

export function Heartbeat({ vitality, bpm, className, speed = 150, lineWidth = 2 }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const live = useRef({ vitality, bpm });
  live.current = { vitality, bpm };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let buffer = new Float32Array(0);
    let cursor = 0;
    let phase = 0;
    let shown = live.current.vitality;
    let raf = 0;
    let last = performance.now();

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, Math.floor(rect.width));
      height = Math.max(1, Math.floor(rect.height));
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      buffer = new Float32Array(width).fill(0);
      cursor = 0;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const { vitality: target, bpm: rate } = live.current;
      shown += (target - shown) * Math.min(1, dt * 1.5);

      const advance = speed * dt;
      const steps = Math.max(1, Math.round(advance));
      for (let s = 0; s < steps; s++) {
        phase += (dt / steps) * (rate / 60);
        if (phase >= 1) phase -= 1;
        const amp = rate > 0 ? shown : 0;
        const noise = (Math.random() - 0.5) * (0.012 + (1 - shown) * 0.01);
        cursor = (cursor + 1) % width;
        buffer[cursor] = ecg(phase) * amp + noise;
      }

      ctx.clearRect(0, 0, width, height);
      const mid = height * 0.62;
      const scale = height * 0.5;
      const color = mix(Math.min(1, shown * 1.6));
      const gap = 28;

      const trace = (alpha: number, w: number) => {
        ctx.beginPath();
        let pen = false;
        for (let x = 0; x < width; x++) {
          const ahead = (x - cursor + width) % width;
          if (ahead > 0 && ahead < gap) {
            pen = false;
            continue;
          }
          const y = mid - buffer[x] * scale;
          if (!pen) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
          pen = true;
        }
        ctx.strokeStyle = `rgba(${color}, ${alpha})`;
        ctx.lineWidth = w;
        ctx.lineJoin = "round";
        ctx.stroke();
      };
      trace(0.12, lineWidth * 5);
      trace(0.95, lineWidth);

      const hy = mid - buffer[cursor] * scale;
      const glow = ctx.createRadialGradient(cursor, hy, 0, cursor, hy, 14);
      glow.addColorStop(0, `rgba(${color}, 0.9)`);
      glow.addColorStop(1, `rgba(${color}, 0)`);
      ctx.fillStyle = glow;
      ctx.fillRect(cursor - 14, hy - 14, 28, 28);

      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [speed, lineWidth]);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}
