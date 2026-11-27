import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { dateLong, monthYear } from '../lib/format';
import {
  deadlineLabel, fromMinutes, gridDays, groupByDay, loadView, periodTitle, prefersReducedMotion,
  rangeOf, saveView, shiftAnchor, useNow, type View,
} from '../lib/calendar';
import { useJobCache } from '../lib/useJobCache';
import { useEventDrag, type DropTarget, type Resolver } from '../lib/useEventDrag';
import type { Job } from '../lib/types';
import { ErrorBox } from '../components/States';
import { TimeGrid } from '../components/cal/TimeGrid';
import { MonthGrid } from '../components/cal/MonthGrid';
import { Schedule } from '../components/cal/Schedule';
import { EventSheet } from '../components/cal/EventSheet';
import { CreateSheet } from '../components/cal/CreateSheet';
import { ViewMenu } from '../components/cal/ViewMenu';
import { Snackbar, type Snack } from '../components/cal/Snackbar';

const STEP_WORD: Record<View, string> = {
  schedule: 'Bulan', day: 'Hari', '3day': '3 hari', week: 'Minggu', month: 'Bulan',
};

const EMPTY_TEXT: Record<Exclude<View, 'schedule'>, string> = {
  day: 'Gak ada deadline di tanggal ini. Tap jam kosong buat catat video.',
  '3day': 'Gak ada deadline di 3 hari ini. Tap jam kosong buat catat video.',
  week: 'Gak ada deadline minggu ini. Tap jam kosong buat catat video.',
  month: 'Gak ada deadline bulan ini. Tahan tanggal buat catat video.',
};

function Chevron({ dir }: { dir: 'left' | 'right' }) {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      <path
        d={dir === 'left' ? 'M12.5 4.5 7 10l5.5 5.5' : 'M7.5 4.5 13 10l-5.5 5.5'}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function Calendar() {
  const now = useNow();
  const today = now.ymd;
  const [view, setViewState] = useState<View>(loadView);
  const [anchor, setAnchor] = useState(today);
  const [schedTop, setSchedTop] = useState(today);
  const [resetKey, setResetKey] = useState(0);
  const [openJob, setOpenJob] = useState<Job | null>(null);
  const [create, setCreate] = useState<{ date: string; time: string | null } | null>(null);
  const [snack, setSnack] = useState<Snack | null>(null);
  const snackSeq = useRef(0);
  const cache = useJobCache();
  const resolver = useRef<Resolver | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const slideRef = useRef<HTMLDivElement>(null);

  const showSnack = useCallback((text: string, action?: Snack['action']) => {
    snackSeq.current += 1;
    setSnack({ id: snackSeq.current, text, action });
  }, []);

  function setView(v: View) {
    // Leaving Jadwal keeps the date that was at the top of the list.
    if (view === 'schedule') setAnchor(schedTop);
    setViewState(v);
    saveView(v);
  }

  function openDay(d: string) {
    setAnchor(d);
    setViewState('day');
    saveView('day');
  }

  const isGrid = view !== 'schedule';
  const range = rangeOf(view, anchor);
  const prevRange = rangeOf(view, shiftAnchor(view, anchor, -1, today));
  const nextRange = rangeOf(view, shiftAnchor(view, anchor, 1, today));

  useEffect(() => {
    if (!isGrid) return;
    cache.ensure(range);
    cache.ensure(prevRange);
    cache.ensure(nextRange);
  }, [isGrid, range.from, range.to, prevRange.from, nextRange.to, cache.version]); // eslint-disable-line react-hooks/exhaustive-deps

  const state = cache.read(range);
  const byDay = groupByDay(state.data ?? []);

  // ---- Moving a deadline, and taking the move back ----

  const isOverdue = (date: string, time: string | null) =>
    date < today || (date === today && time !== null && time < now.hhmm);

  async function undoMove(job: Job, prev: { date: string; time: string | null; overridden: boolean }) {
    cache.placeLocal({
      ...job, deadline_date: prev.date, deadline_time: prev.time, deadline_overridden: prev.overridden,
      overdue: isOverdue(prev.date, prev.time),
    });
    // A computed deadline goes back through the API's own rule instead of being pinned by hand.
    const body = prev.overridden ? { deadline_date: prev.date, deadline_time: prev.time } : { reset_deadline: true };
    try {
      await api<Job>(`/jobs/${job.id}`, { method: 'PATCH', body });
      showSnack(`Deadline dikembalikan ke ${deadlineLabel(prev.date, prev.time)}`);
    } catch (e) {
      showSnack(errorMessage(e));
    } finally {
      cache.invalidate();
    }
  }

  async function moveJob(job: Job, t: DropTarget) {
    if (!job.deadline_date) return;
    if (job.deadline_date === t.date && (job.deadline_time ?? null) === t.time) return;
    const prev = { date: job.deadline_date, time: job.deadline_time, overridden: job.deadline_overridden };
    const moved: Job = {
      ...job, deadline_date: t.date, deadline_time: t.time, deadline_overridden: true, overdue: isOverdue(t.date, t.time),
    };
    cache.placeLocal(moved);
    try {
      await api<Job>(`/jobs/${job.id}`, { method: 'PATCH', body: { deadline_date: t.date, deadline_time: t.time } });
      showSnack(`Deadline dipindah ke ${deadlineLabel(t.date, t.time)}`, { label: 'Urungkan', run: () => undoMove(moved, prev) });
    } catch (e) {
      cache.placeLocal(job);
      showSnack(errorMessage(e));
    } finally {
      cache.invalidate();
    }
  }

  const drag = useEventDrag({
    resolver,
    canDrag: (j) => j.status !== 'delivered',
    onBlocked: () => showSnack('Video yang udah selesai gak bisa dipindah.'),
    onDrop: moveJob,
  });

  // ---- Paging: buttons, swipe, and the short slide that shows which way time moved ----

  function slideIn(dir: number, swiped: boolean) {
    const el = slideRef.current;
    if (!el) return;
    if (prefersReducedMotion()) {
      el.style.transition = '';
      el.style.transform = '';
      return;
    }
    const w = el.clientWidth;
    el.style.transition = 'none';
    el.style.transform = `translateX(${dir * (swiped ? w : w * 0.25)}px)`;
    el.style.opacity = swiped ? '' : '0.4';
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        el.style.transition = 'transform 200ms ease-out, opacity 200ms ease-out';
        el.style.transform = '';
        el.style.opacity = '';
      }),
    );
  }

  function go(dir: 1 | -1, swiped = false) {
    setAnchor((a) => shiftAnchor(view, a, dir, today));
    slideIn(dir, swiped);
  }

  function goToday() {
    const dir = anchor < today ? 1 : anchor > today ? -1 : 0;
    setAnchor(today);
    if (view === 'schedule') setResetKey((k) => k + 1);
    else if (dir) slideIn(dir, false);
  }

  const goRef = useRef(go);
  goRef.current = go;
  const viewRef = useRef(view);
  viewRef.current = view;

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    let sx = 0;
    let sy = 0;
    let dx = 0;
    let axis: 'x' | 'y' | null = null;
    let tracking = false;
    const reduced = prefersReducedMotion();
    const slide = () => slideRef.current;

    const start = (e: TouchEvent) => {
      tracking = viewRef.current !== 'schedule' && e.touches.length === 1;
      axis = null;
      dx = 0;
      sx = e.touches[0]?.clientX ?? 0;
      sy = e.touches[0]?.clientY ?? 0;
    };
    const move = (e: TouchEvent) => {
      // While an event is being dragged the page must not scroll or page.
      if (drag.isActive()) {
        e.preventDefault();
        tracking = false;
        return;
      }
      if (!tracking) return;
      const ddx = e.touches[0].clientX - sx;
      const ddy = e.touches[0].clientY - sy;
      if (!axis) {
        if (Math.abs(ddx) < 10 && Math.abs(ddy) < 10) return;
        axis = Math.abs(ddx) > Math.abs(ddy) ? 'x' : 'y';
      }
      if (axis !== 'x') return;
      e.preventDefault();
      dx = ddx;
      const el = slide();
      if (el && !reduced) {
        el.style.transition = 'none';
        el.style.transform = `translateX(${dx}px)`;
      }
    };
    const end = () => {
      if (!tracking || axis !== 'x') {
        tracking = false;
        return;
      }
      tracking = false;
      const el = slide();
      const w = vp.clientWidth;
      if (Math.abs(dx) > Math.min(80, w * 0.2)) {
        const dir = dx < 0 ? 1 : -1;
        if (el && !reduced) {
          el.style.transition = 'transform 140ms ease-in';
          el.style.transform = `translateX(${-dir * w}px)`;
          window.setTimeout(() => goRef.current(dir, true), 140);
        } else goRef.current(dir, true);
      } else if (el) {
        el.style.transition = 'transform 160ms ease-out';
        el.style.transform = '';
      }
    };
    vp.addEventListener('touchstart', start, { passive: true });
    vp.addEventListener('touchmove', move, { passive: false });
    vp.addEventListener('touchend', end);
    vp.addEventListener('touchcancel', end);
    return () => {
      vp.removeEventListener('touchstart', start);
      vp.removeEventListener('touchmove', move);
      vp.removeEventListener('touchend', end);
      vp.removeEventListener('touchcancel', end);
    };
  }, [drag.isActive]);

  // ---- Header text ----

  let title: string;
  let rangeText: string;
  if (view === 'schedule') {
    title = monthYear(schedTop);
    rangeText = `Jadwal mulai ${dateLong(anchor)}`;
  } else if (view === 'month') {
    title = monthYear(anchor);
    rangeText = `Bulan ${monthYear(anchor)}`;
  } else {
    const days = gridDays(view, anchor);
    title = periodTitle(days[0], days[days.length - 1]);
    rangeText = days.length === 1 ? dateLong(days[0]) : `${dateLong(days[0])} s.d. ${dateLong(days[days.length - 1])}`;
  }

  // New video from the "+" button: today when it is on screen, else the first day shown; next full hour.
  function createFromFab() {
    const shown = view === 'month' ? null : view === 'schedule' ? [anchor] : gridDays(view, anchor);
    let date = today;
    if (view === 'month') date = anchor.slice(0, 7) === today.slice(0, 7) ? today : anchor;
    else if (shown && !shown.includes(today)) date = shown[0];
    if (view === 'schedule' && anchor < today) date = today;
    const hour = Math.min(23, Math.floor(now.minutes / 60) + 1);
    setCreate({ date, time: view === 'month' ? null : fromMinutes(hour * 60) });
  }

  const showEmpty = isGrid && state.data !== null && !state.loading && state.data.every((j) => !j.deadline_date);

  return (
    <main className="cal-page">
      <header className="cal-head">
        <h1 className="cal-title">
          <span className="sr-only">Kalender, </span>
          {title}
        </h1>
        <div className="cal-navgrp">
          <button type="button" className="btn small" onClick={goToday}>
            Hari ini
          </button>
          <button type="button" className="icon-btn" onClick={() => go(-1)} aria-label={`${STEP_WORD[view]} sebelumnya`}>
            <Chevron dir="left" />
          </button>
          <button type="button" className="icon-btn" onClick={() => go(1)} aria-label={`${STEP_WORD[view]} berikutnya`}>
            <Chevron dir="right" />
          </button>
          {isGrid && state.loading && (
            <span className="cal-status">
              <span className="spinner" aria-hidden="true" />
              Ngambil jadwal...
            </span>
          )}
        </div>
        <ViewMenu view={view} onChange={setView} />
      </header>
      <p className="sr-only" aria-live="polite">
        {rangeText}
      </p>

      <div className="cal-body" ref={viewportRef}>
        {view === 'schedule' ? (
          <Schedule
            start={anchor}
            today={today}
            nowMin={now.minutes}
            cache={cache}
            resetKey={resetKey}
            onOpenJob={setOpenJob}
            onTitle={setSchedTop}
          />
        ) : (
          <div className="cal-slide" ref={slideRef}>
            {view === 'month' ? (
              <MonthGrid
                anchor={anchor}
                byDay={byDay}
                today={today}
                drag={drag}
                resolver={resolver}
                onOpenDay={openDay}
                onCreate={(date, time) => setCreate({ date, time })}
              />
            ) : (
              <TimeGrid
                days={gridDays(view, anchor)}
                byDay={byDay}
                today={today}
                nowMin={now.minutes}
                drag={drag}
                resolver={resolver}
                onOpenJob={setOpenJob}
                onOpenDay={openDay}
                onCreate={(date, time) => setCreate({ date, time })}
              />
            )}
          </div>
        )}
        {isGrid && state.error && (
          <div className="cal-overlay">
            <ErrorBox message={state.error} onRetry={() => cache.retry(range)} />
          </div>
        )}
        {showEmpty && <p className="cal-pill">{EMPTY_TEXT[view]}</p>}
      </div>

      <div className="cal-dock">
        <button type="button" className="fab" onClick={createFromFab} aria-label="Catat video">
          <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true">
            <path d="M13 5v16M5 13h16" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
          </svg>
        </button>
        <Snackbar snack={snack} onClose={() => setSnack(null)} />
      </div>

      {openJob && <EventSheet job={openJob} today={today} onClose={() => setOpenJob(null)} />}
      {create && (
        <CreateSheet
          date={create.date}
          time={create.time}
          onClose={() => setCreate(null)}
          onCreated={(job) => {
            setCreate(null);
            cache.placeLocal(job);
            cache.invalidate();
            showSnack(
              `Video dicatat untuk ${job.customer_name}, deadline ${job.deadline_date ? deadlineLabel(job.deadline_date, job.deadline_time) : 'belum ada'}`,
            );
          }}
        />
      )}
    </main>
  );
}
