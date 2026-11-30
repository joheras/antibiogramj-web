// Fine adjustment of a circle of the wizard (the plate crop, an antibiotic disk): arrow buttons to move it, a
// stepper for its diameter, and the keyboard (arrows move it, Shift for bigger steps, + / − resize it).
import { useEffect, useId, useRef } from "react";
import type { Circle } from "../api";
import "./CircleNudge.css";

interface Props {
  /** The circle to adjust; null disables the controls. */
  circle: Circle | null;
  onChange: (c: Circle) => void;
  /** Image size: the centre stays inside it, and it sets the step (about 1/1000 of the longest side). */
  width: number;
  height: number;
  /** Shown above the controls, e.g. "Disk 3". */
  title?: string;
  /** Shown when `circle` is null, e.g. "Select a disk to adjust it". */
  emptyText?: string;
  minR?: number;
}

const BIG = 10; // Shift multiplies the step

export default function CircleNudge({ circle, onChange, width, height, title, emptyText, minR = 3 }: Props) {
  const inputId = useId();
  const step = Math.max(1, Math.round(Math.max(width, height) / 1000));
  const latest = useRef({ circle, onChange });
  latest.current = { circle, onChange };

  const apply = (dx: number, dy: number, dr: number) => {
    const c = latest.current.circle;
    if (!c) return;
    const next = {
      cx: clamp(c.cx + dx, 0, width),
      cy: clamp(c.cy + dy, 0, height),
      r: clamp(c.r + dr, minR, Math.max(width, height)),
    };
    // Several steps before the next render (fast key repeat) add up.
    latest.current.circle = next;
    latest.current.onChange(next);
  };
  const applyRef = useRef(apply);
  applyRef.current = apply;

  const active = !!circle;
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      const s = step * (e.shiftKey ? BIG : 1);
      const moves: Record<string, [number, number, number]> = {
        ArrowLeft: [-s, 0, 0], ArrowRight: [s, 0, 0], ArrowUp: [0, -s, 0], ArrowDown: [0, s, 0],
        "+": [0, 0, s / 2], "=": [0, 0, s / 2], "-": [0, 0, -s / 2], "_": [0, 0, -s / 2],
      };
      const m = moves[e.key];
      if (!m) return;
      e.preventDefault();
      applyRef.current(...m);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, step]);

  const diameter = circle ? Math.round(circle.r * 20) / 10 : 0;
  const move = (dx: number, dy: number) => (big: boolean) => apply(dx * step * (big ? BIG : 1), dy * step * (big ? BIG : 1), 0);
  const resize = (sign: number) => (big: boolean) => apply(0, 0, (sign * step * (big ? BIG : 1)) / 2);

  return (
    <div className={`nudge ${active ? "" : "disabled"}`}>
      {title && <div className="nudge-title">{title}</div>}
      {!active && emptyText && <p className="muted small">{emptyText}</p>}
      <div className="nudge-row">
        <div className="dpad" role="group" aria-label="Move the circle">
          <RepeatButton className="up" label="Move up" onFire={move(0, -1)} disabled={!active}>▲</RepeatButton>
          <RepeatButton className="left" label="Move left" onFire={move(-1, 0)} disabled={!active}>◀</RepeatButton>
          <RepeatButton className="right" label="Move right" onFire={move(1, 0)} disabled={!active}>▶</RepeatButton>
          <RepeatButton className="down" label="Move down" onFire={move(0, 1)} disabled={!active}>▼</RepeatButton>
        </div>
        <div className="nudge-size">
          <label htmlFor={inputId}>Diameter (px)</label>
          <div className="slider-row">
            <RepeatButton className="step-btn" label="Smaller" onFire={resize(-1)} disabled={!active}>−</RepeatButton>
            <input
              id={inputId} type="number" min={2 * minR} step={step} disabled={!active} value={active ? diameter : ""}
              onChange={(e) => {
                const d = Number(e.target.value);
                if (circle && d > 0) onChange({ ...circle, r: clamp(d / 2, minR, Math.max(width, height)) });
              }}
            />
            <RepeatButton className="step-btn" label="Larger" onFire={resize(1)} disabled={!active}>+</RepeatButton>
          </div>
        </div>
      </div>
      <p className="muted small nudge-hint">
        Hold a button to repeat.<span className="nudge-keys"> Keyboard: arrow keys move, + / − resize, Shift for bigger steps.</span>
      </p>
    </div>
  );
}

/** A button that fires on press and keeps firing while held (touch-friendly); Shift fires bigger steps. */
function RepeatButton({ onFire, label, className, disabled, children }: {
  onFire: (big: boolean) => void; label: string; className?: string; disabled?: boolean; children: React.ReactNode;
}) {
  const timer = useRef<number | null>(null);
  const fire = useRef(onFire);
  fire.current = onFire;
  const stop = () => {
    if (timer.current !== null) { clearTimeout(timer.current); clearInterval(timer.current); }
    timer.current = null;
  };
  useEffect(() => stop, []);
  return (
    <button
      type="button" className={className} aria-label={label} title={label} disabled={disabled}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const big = e.shiftKey;
        fire.current(big);
        stop();
        timer.current = window.setTimeout(() => { timer.current = window.setInterval(() => fire.current(big), 60); }, 400);
      }}
      onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop}
      // Keyboard activation (Enter / Space) gives a click with detail 0; pointer presses already fired.
      onClick={(e) => { if (e.detail === 0) fire.current(e.shiftKey); }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </button>
  );
}

function isTyping(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}
