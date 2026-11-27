import { useEffect, useLayoutEffect, useRef, type MouseEvent, type MutableRefObject } from 'react';
import { addonLabel, dateLong, dayNum, jobTitle, statusLabel, weekdayShort } from '../../lib/format';
import { fromMinutes, layoutTimed, MARK_WORD, markOf, SLOT_MIN } from '../../lib/calendar';
import type { EventDrag, Resolver } from '../../lib/useEventDrag';
import type { Job } from '../../lib/types';

const HOUR_PX = 48;
const SNAP_MIN = 15;
const EDGE_PX = 40;

type Props = {
  days: string[];
  byDay: Map<string, Job[]>;
  today: string;
  nowMin: number;
  drag: EventDrag;
  resolver: MutableRefObject<Resolver | null>;
  onOpenJob: (job: Job) => void;
  onOpenDay: (date: string) => void;
  onCreate: (date: string, time: string | null) => void;
};

export function jobAria(job: Job, today: string, withTime = true): string {
  const mark = markOf(job, today);
  const time = withTime ? (job.deadline_time ? `${job.deadline_time}, ` : 'Tanpa jam, ') : '';
  const flag = mark === 'late' || mark === 'today' ? `, ${MARK_WORD[mark].toLowerCase()}` : '';
  return `${time}${jobTitle(job)}, ${job.customer_name}, ${statusLabel[job.status]}${flag}`;
}

export function TimeGrid({ days, byDay, today, nowMin, drag, resolver, onOpenJob, onOpenDay, onCreate }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const single = days.length === 1;
  const dragging = drag.drag;

  // Open at the current hour, with an hour of context above it.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    // Stop a little above the hour line so its label is not cut by the sticky all-day row.
    if (el) el.scrollTop = Math.max(0, (Math.floor(nowMin / 60) - 1) * HOUR_PX - 14);
    // Only on mount: moving between days keeps the scroll position, like a paper planner.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The header sits outside the scroller, so it gets the scrollbar's width as padding to keep columns aligned.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const root = rootRef.current;
    if (!el || !root) return;
    const set = () => root.style.setProperty('--sbw', `${el.offsetWidth - el.clientWidth}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  resolver.current = (x, y, grabY, job) => {
    const sc = scrollRef.current;
    if (!sc) return null;
    const body = sc.getBoundingClientRect();
    const gutter = 46;
    const colW = (sc.clientWidth - gutter) / days.length;
    const idx = Math.min(days.length - 1, Math.max(0, Math.floor((x - body.left - gutter) / colW)));
    const date = days[idx];
    // Anything above the hour grid (the all-day row or the day headers) means "no time".
    if (y < body.top) return { date, time: null };
    // A chip picked up from the all-day row has no hour offset to keep.
    const offset = job.deadline_time ? grabY : 0;
    const top = Math.min(y, body.bottom) - offset - body.top + sc.scrollTop;
    const raw = (top / HOUR_PX) * 60;
    const snapped = Math.min(24 * 60 - SNAP_MIN, Math.max(0, Math.round(raw / SNAP_MIN) * SNAP_MIN));
    return { date, time: fromMinutes(snapped) };
  };

  // Near the top or bottom edge while dragging, scroll so any hour of the day can be reached.
  useEffect(() => {
    if (!dragging) return;
    let raf = 0;
    const tick = () => {
      const sc = scrollRef.current;
      const p = drag.live.current;
      if (sc && p) {
        const r = sc.getBoundingClientRect();
        let dy = 0;
        if (p.y > r.top && p.y < r.top + EDGE_PX) dy = -8;
        else if (p.y > r.bottom - EDGE_PX) dy = 8;
        if (dy) {
          sc.scrollTop += dy;
          drag.refresh();
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [dragging !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  function slotClick(e: MouseEvent<HTMLDivElement>, date: string) {
    if (e.target !== e.currentTarget || drag.suppressClick()) return;
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
    const hour = Math.min(23, Math.max(0, Math.floor(y / HOUR_PX)));
    onCreate(date, fromMinutes(hour * 60));
  }

  function openJob(job: Job) {
    if (!drag.suppressClick()) onOpenJob(job);
  }

  const target = dragging?.target ?? null;

  return (
    <div className={'tg' + (single ? ' single' : '')} ref={rootRef} style={{ ['--n' as string]: days.length }}>
      <div className="tg-head">
        <div aria-hidden="true" />
        {days.map((d) => {
          const inner = (
            <>
              <span className="wd">{weekdayShort(d)}</span>
              <span className="dn num">{dayNum(d)}</span>
            </>
          );
          const cls = 'tg-dayhead' + (d === today ? ' is-today' : '');
          return single ? (
            <div key={d} className={cls}>
              {inner}
            </div>
          ) : (
            <button
              key={d}
              type="button"
              className={cls}
              onClick={() => onOpenDay(d)}
              aria-label={`${dateLong(d)}${d === today ? ', hari ini' : ''}. Buka tampilan hari`}
            >
              {inner}
            </button>
          );
        })}
      </div>

      <div className="tg-allday">
        <div className="tg-ad-label">Tanpa jam</div>
        {days.map((d) => {
          const untimed = (byDay.get(d) ?? []).filter((j) => !j.deadline_time);
          const isDrop = target?.date === d && target.time === null;
          // Multi-day views have room for one 44px chip per day; more collapse into a count
          // that opens the day, where each one gets its own row.
          const collapse = !single && untimed.length > 1;
          return (
            <div
              key={d}
              className={'tg-ad-cell' + (isDrop ? ' drop' : '')}
              onClick={(e) => {
                if (e.target === e.currentTarget && !drag.suppressClick()) onCreate(d, null);
              }}
            >
              {collapse ? (
                <button type="button" className="ev-chip ev-count" onClick={() => onOpenDay(d)} aria-label={`${untimed.length} video tanpa jam, ${dateLong(d)}. Buka tampilan hari`}>
                  {untimed.length} video
                </button>
              ) : (
                untimed.map((j) => (
                  <button
                    key={j.id}
                    type="button"
                    data-job={j.id}
                    className={`ev-chip ev-${markOf(j, today)}${dragging?.job.id === j.id ? ' is-dragging' : ''}`}
                    onClick={() => openJob(j)}
                    onMouseDown={(e) => drag.onMouseDown(e, j)}
                    onTouchStart={(e) => drag.onTouchStart(e, j)}
                    onContextMenu={(e) => e.preventDefault()}
                    aria-label={jobAria(j, today)}
                  >
                    <span className="ev-title">{jobTitle(j)}</span>
                    {single && <span className="ev-sub">{j.customer_name}</span>}
                  </button>
                ))
              )}
            </div>
          );
        })}
      </div>

      <div className="tg-scroll" ref={scrollRef}>
        <div className="tg-grid">
          <div className="tg-hours" aria-hidden="true">
            {Array.from({ length: 23 }, (_, i) => (
              <span key={i} style={{ top: (i + 1) * HOUR_PX }}>
                {fromMinutes((i + 1) * 60)}
              </span>
            ))}
          </div>
          {days.map((d) => {
            const placed = layoutTimed(byDay.get(d) ?? []);
            const ghost = target && target.date === d && target.time !== null ? target.time : null;
            return (
              <div key={d} className="tg-col" data-date={d} onClick={(e) => slotClick(e, d)}>
                {placed.map(({ job, start, col, cols }) => {
                  const mark = markOf(job, today);
                  const height = Math.min(SLOT_MIN, 24 * 60 - start) * (HOUR_PX / 60);
                  return (
                    <button
                      key={job.id}
                      type="button"
                      data-job={job.id}
                      className={`tg-ev ev-${mark}${dragging?.job.id === job.id ? ' is-dragging' : ''}`}
                      style={{
                        top: (start / 60) * HOUR_PX,
                        height,
                        left: `calc(${(col / cols) * 100}% + 1px)`,
                        width: `calc(${100 / cols}% - 2px)`,
                      }}
                      onClick={() => openJob(job)}
                      onMouseDown={(e) => drag.onMouseDown(e, job)}
                      onTouchStart={(e) => drag.onTouchStart(e, job)}
                      onContextMenu={(e) => e.preventDefault()}
                      aria-label={jobAria(job, today)}
                    >
                      <span className="ev-title">{jobTitle(job)}</span>
                      <span className="ev-sub">
                        <span className="ev-time num">{job.deadline_time}</span>
                        {days.length < 7 && `, ${job.customer_name}`}
                        {single ? `, ${addonLabel[job.addon]}` : ''}
                        {single && (mark === 'late' || mark === 'done') ? `, ${MARK_WORD[mark]}` : ''}
                      </span>
                    </button>
                  );
                })}
                {ghost && dragging && (
                  <div className="tg-ghost" style={{ top: (Number(ghost.slice(0, 2)) * 60 + Number(ghost.slice(3))) * (HOUR_PX / 60) }} aria-hidden="true">
                    <span className="num">{ghost}</span> {days.length < 7 && jobTitle(dragging.job)}
                  </div>
                )}
                {d === today && (
                  <div className="tg-now" style={{ top: (nowMin / 60) * HOUR_PX }} aria-hidden="true" />
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
