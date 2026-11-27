import { useLayoutEffect, useRef, useState, type MutableRefObject, type TouchEvent } from 'react';
import { dateLong, dayNum, jobTitle, weekdayShort } from '../../lib/format';
import { markOf, monthGrid } from '../../lib/calendar';
import type { EventDrag, Resolver } from '../../lib/useEventDrag';
import type { Job } from '../../lib/types';
import { jobAria } from './TimeGrid';

// Chip height plus the 2px gap, the date circle with padding and border, and the "+n lagi" line.
const CHIP_PX = 19;
const CELL_TOP_PX = 34;
const MORE_PX = 16;
const LONG_PRESS_MS = 500;

type Props = {
  anchor: string;
  byDay: Map<string, Job[]>;
  today: string;
  drag: EventDrag;
  resolver: MutableRefObject<Resolver | null>;
  onOpenDay: (date: string) => void;
  onCreate: (date: string, time: string | null) => void;
};

export function MonthGrid({ anchor, byDay, today, drag, resolver, onOpenDay, onCreate }: Props) {
  const grid = monthGrid(anchor);
  const month = anchor.slice(0, 7);
  const rowsRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ all: 3, withMore: 2 });
  const pressed = useRef(0);

  // How many chips fit depends on the cell height, which follows the screen.
  useLayoutEffect(() => {
    const el = rowsRef.current;
    if (!el) return;
    const measure = () => {
      const room = el.clientHeight / grid.weeks - CELL_TOP_PX;
      setFit({
        all: Math.max(0, Math.floor(room / CHIP_PX)),
        withMore: Math.max(0, Math.floor((room - MORE_PX) / CHIP_PX)),
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [grid.weeks]);

  resolver.current = (x, y, _grabY, job) => {
    const cell = document.elementFromPoint(x, y)?.closest<HTMLElement>('.mg-cell');
    const date = cell?.dataset.date;
    if (!date || !rowsRef.current?.contains(cell)) return null;
    return { date, time: job.deadline_time };
  };

  // Long press on the empty part of a day starts a new video on that date. A plain tap opens the day.
  function cellTouchStart(e: TouchEvent, date: string) {
    if ((e.target as HTMLElement).closest('[data-job]') || e.touches.length !== 1) return;
    const sx = e.touches[0].clientX;
    const sy = e.touches[0].clientY;
    const stop = () => {
      window.clearTimeout(timer);
      window.removeEventListener('touchmove', move);
      window.removeEventListener('touchend', stop);
      window.removeEventListener('touchcancel', stop);
    };
    const move = (ev: globalThis.TouchEvent) => {
      if (Math.hypot(ev.touches[0].clientX - sx, ev.touches[0].clientY - sy) > 8) stop();
    };
    const timer = window.setTimeout(() => {
      stop();
      pressed.current = Date.now() + 800;
      navigator.vibrate?.(12);
      onCreate(date, null);
    }, LONG_PRESS_MS);
    window.addEventListener('touchmove', move, { passive: true });
    window.addEventListener('touchend', stop);
    window.addEventListener('touchcancel', stop);
  }

  const target = drag.drag?.target ?? null;
  const dragging = drag.drag;

  return (
    <div className="mg" style={{ ['--weeks' as string]: grid.weeks }}>
      <div className="mg-wd" aria-hidden="true">
        {grid.days.slice(0, 7).map((d) => (
          <span key={d}>{weekdayShort(d)}</span>
        ))}
      </div>
      <div className="mg-rows" ref={rowsRef}>
        {grid.days.map((d) => {
          const list = byDay.get(d) ?? [];
          const over = list.length > fit.all;
          const shown = over ? list.slice(0, fit.withMore) : list;
          const cls = [
            'mg-cell',
            d.slice(0, 7) !== month ? 'out' : '',
            d === today ? 'is-today' : '',
            target?.date === d ? 'drop' : '',
          ].filter(Boolean).join(' ');
          const summary = list.length ? `${list.length} video: ${list.map((j) => jobAria(j, today)).join('; ')}` : 'gak ada deadline';
          return (
            <button
              key={d}
              type="button"
              className={cls}
              data-date={d}
              onClick={() => {
                if (Date.now() < pressed.current || drag.suppressClick()) return;
                onOpenDay(d);
              }}
              onTouchStart={(e) => cellTouchStart(e, d)}
              onContextMenu={(e) => e.preventDefault()}
              aria-label={`${dateLong(d)}${d === today ? ', hari ini' : ''}. ${summary}. Buka tampilan hari`}
            >
              <span className="mg-dn num" aria-hidden="true">{dayNum(d)}</span>
              {shown.map((j) => (
                <span
                  key={j.id}
                  data-job={j.id}
                  className={`mg-chip ev-${markOf(j, today)}${dragging?.job.id === j.id ? ' is-dragging' : ''}`}
                  onMouseDown={(e) => drag.onMouseDown(e, j)}
                  onTouchStart={(e) => drag.onTouchStart(e, j)}
                  aria-hidden="true"
                >
                  {j.deadline_time && <b className="num">{j.deadline_time} </b>}
                  {jobTitle(j)}
                </span>
              ))}
              {over && (
                <span className="mg-more" aria-hidden="true">
                  +{list.length - shown.length} lagi
                </span>
              )}
            </button>
          );
        })}
      </div>
      {dragging && (
        <div className={`drag-float ev-${markOf(dragging.job, today)}`} style={{ left: dragging.x, top: dragging.y }} aria-hidden="true">
          {dragging.job.deadline_time && <b className="num">{dragging.job.deadline_time} </b>}
          {jobTitle(dragging.job)}
        </div>
      )}
    </div>
  );
}
