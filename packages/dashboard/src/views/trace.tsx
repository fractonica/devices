// A trace on a canvas (state/trace.ts has the lines): the newest value at the right edge, a break where nothing came.
// It draws when it is told that something came, at most once a frame of the screen, and in the colour its CSS gives it.

import { type RefObject, useEffect, useRef } from 'react';

import { type TracePoint, traceRange, traceRuns } from '../state/trace.ts';

export interface TraceProps {
  /** The values, oldest first; read at each drawing. */
  points: () => readonly TracePoint[];
  spanMs: number;
  /** Two values further apart than this are not joined (Infinity: a reading that holds until the next one). */
  gapMs: number;
  /** The values at the bottom and at the top; absent: the ones shown, with room. */
  range?: { low: number; high: number };
  label: string;
  /** Set to what draws it: call it when something came. */
  draw?: RefObject<(() => void) | null>;
}

export function Trace({ points, spanMs, gapMs, range, label, draw }: TraceProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef({ points, spanMs, gapMs, range });
  latest.current = { points, spanMs, gapMs, range };
  const soon = useRef<() => void>(() => {});
  useEffect(() => {
    const el = canvas.current!;
    let asked = 0;
    // the window it is in now: a view kept on top is in another one (views/open.ts), whose frames go on
    const win = () => el.ownerDocument.defaultView ?? window;
    const paint = () => {
      asked = 0;
      const o = latest.current;
      const dpr = Math.min(win().devicePixelRatio || 1, 3);
      const width = el.clientWidth;
      const height = el.clientHeight;
      const ctx = el.getContext('2d');
      if (!ctx || !width || !height) {
        return;
      }
      if (el.width !== Math.round(width * dpr) || el.height !== Math.round(height * dpr)) {
        el.width = Math.round(width * dpr);
        el.height = Math.round(height * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const pts = o.points();
      const runs = traceRuns(pts, { width: width - 3, height, spanMs: o.spanMs, gapMs: o.gapMs, ...(o.range ?? traceRange(pts)), pad: 3 });
      ctx.strokeStyle = ctx.fillStyle = win().getComputedStyle(el).color;
      ctx.lineWidth = 1.25;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (const run of runs) {
        run.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        if (run.length === 1) {
          ctx.lineTo(run[0]![0] + 0.5, run[0]![1]);
        }
      }
      ctx.stroke();
      const last = runs.at(-1)?.at(-1);
      if (last) {
        ctx.beginPath();
        ctx.arc(last[0], last[1], 2, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    soon.current = () => {
      asked ||= win().requestAnimationFrame(paint);
    };
    if (draw) {
      draw.current = soon.current;
    }
    const size = new ResizeObserver(() => paint());
    size.observe(el);
    return () => {
      size.disconnect();
      if (draw) {
        draw.current = null;
      }
    };
  }, [draw]);
  // whatever else changed (the range, the state's colour)
  useEffect(() => soon.current());
  return <canvas ref={canvas} className="view-trace" role="img" aria-label={label} />;
}
