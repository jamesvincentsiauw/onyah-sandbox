import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type MutableRefObject, type TouchEvent as ReactTouchEvent } from 'react';
import type { Job } from './types';

export type DropTarget = { date: string; time: string | null };
export type DragInfo = { job: Job; x: number; y: number; grabY: number; target: DropTarget | null };
// Each view registers how a pointer position maps to a date and time; grabY keeps the block
// under the finger at the spot where it was picked up.
export type Resolver = (x: number, y: number, grabY: number, job: Job) => DropTarget | null;

const LONG_PRESS_MS = 400;
const TOUCH_SLOP = 8;
const MOUSE_SLOP = 5;

type Opts = {
  resolver: MutableRefObject<Resolver | null>;
  canDrag: (job: Job) => boolean;
  onBlocked: (job: Job) => void;
  onDrop: (job: Job, target: DropTarget) => void;
};

export function useEventDrag(opts: Opts) {
  const [drag, setDrag] = useState<DragInfo | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const live = useRef<DragInfo | null>(null);
  const suppressUntil = useRef(0);

  const update = useCallback((x: number, y: number) => {
    const d = live.current;
    if (!d) return;
    const target = optsRef.current.resolver.current?.(x, y, d.grabY, d.job) ?? null;
    live.current = { ...d, x, y, target };
    setDrag(live.current);
  }, []);

  const begin = useCallback(
    (job: Job, x: number, y: number, el: HTMLElement) => {
      live.current = { job, x, y, grabY: y - el.getBoundingClientRect().top, target: null };
      update(x, y);
    },
    [update],
  );

  const finish = useCallback((commit: boolean) => {
    const d = live.current;
    live.current = null;
    setDrag(null);
    suppressUntil.current = Date.now() + 500;
    if (commit && d?.target) optsRef.current.onDrop(d.job, d.target);
  }, []);

  // Escape cancels a drag in progress and leaves the deadline where it was.
  useEffect(() => {
    if (!drag) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        finish(false);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [drag !== null, finish]); // eslint-disable-line react-hooks/exhaustive-deps

  const onMouseDown = useCallback(
    (e: ReactMouseEvent, job: Job) => {
      if (e.button !== 0) return;
      const el = e.currentTarget as HTMLElement;
      const sx = e.clientX;
      const sy = e.clientY;
      let active = false;
      const stop = () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
      };
      const move = (ev: MouseEvent) => {
        if (!active) {
          if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < MOUSE_SLOP) return;
          if (!optsRef.current.canDrag(job)) {
            stop();
            return;
          }
          active = true;
          begin(job, sx, sy, el);
        }
        ev.preventDefault();
        if (live.current) update(ev.clientX, ev.clientY);
      };
      const up = () => {
        stop();
        if (active && live.current) finish(true);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    },
    [begin, finish, update],
  );

  const onTouchStart = useCallback(
    (e: ReactTouchEvent, job: Job) => {
      if (e.touches.length !== 1) return;
      const el = e.currentTarget as HTMLElement;
      const sx = e.touches[0].clientX;
      const sy = e.touches[0].clientY;
      let lx = sx;
      let ly = sy;
      let active = false;
      const stop = () => {
        window.clearTimeout(timer);
        window.removeEventListener('touchmove', move);
        window.removeEventListener('touchend', end);
        window.removeEventListener('touchcancel', end);
      };
      const timer = window.setTimeout(() => {
        if (!optsRef.current.canDrag(job)) {
          suppressUntil.current = Date.now() + 800;
          stop();
          optsRef.current.onBlocked(job);
          return;
        }
        active = true;
        navigator.vibrate?.(12);
        begin(job, lx, ly, el);
      }, LONG_PRESS_MS);
      const move = (ev: TouchEvent) => {
        lx = ev.touches[0].clientX;
        ly = ev.touches[0].clientY;
        if (!active) {
          // Moving before the long press fires means the finger is scrolling or swiping.
          if (Math.hypot(lx - sx, ly - sy) > TOUCH_SLOP) stop();
          return;
        }
        ev.preventDefault();
        update(lx, ly);
      };
      const end = (ev: TouchEvent) => {
        stop();
        if (!active || !live.current) return;
        if (ev.cancelable) ev.preventDefault();
        finish(ev.type === 'touchend');
      };
      window.addEventListener('touchmove', move, { passive: false });
      window.addEventListener('touchend', end);
      window.addEventListener('touchcancel', end);
    },
    [begin, finish, update],
  );

  const refresh = useCallback(() => {
    if (live.current) update(live.current.x, live.current.y);
  }, [update]);

  const suppressClick = useCallback(() => Date.now() < suppressUntil.current, []);
  const isActive = useCallback(() => live.current !== null, []);

  return { drag, live, onMouseDown, onTouchStart, refresh, suppressClick, isActive };
}

export type EventDrag = ReturnType<typeof useEventDrag>;
