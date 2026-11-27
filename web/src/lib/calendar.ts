import { useEffect, useState } from 'react';
import {
  addDays, addMonths, dateDay, daysInMonth, monthShort, monthYear, startOfMonth, startOfWeek,
  urgencyOf, weekday,
} from './format';
import type { Job } from './types';

export type View = 'schedule' | 'day' | '3day' | 'week' | 'month';

export const VIEWS: { id: View; label: string }[] = [
  { id: 'schedule', label: 'Jadwal' },
  { id: 'day', label: 'Hari' },
  { id: '3day', label: '3 Hari' },
  { id: 'week', label: 'Minggu' },
  { id: 'month', label: 'Bulan' },
];

export const viewLabel = (v: View) => VIEWS.find((x) => x.id === v)?.label ?? '';

const VIEW_KEY = 'onyah.calendar.view';

// Per-device memory of the last view. Storage can be blocked (private mode), so it is a convenience only.
export function loadView(): View {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    if (VIEWS.some((x) => x.id === v)) return v as View;
  } catch {
    // fall through to the default
  }
  return 'schedule';
}

export function saveView(v: View) {
  try {
    localStorage.setItem(VIEW_KEY, v);
  } catch {
    // not saved; the view still works for this visit
  }
}

export type Range = { from: string; to: string };

export function gridDays(view: View, anchor: string): string[] {
  const n = view === 'day' ? 1 : view === '3day' ? 3 : 7;
  const first = view === 'week' ? startOfWeek(anchor) : anchor;
  return Array.from({ length: n }, (_, i) => addDays(first, i));
}

// The month grid starts on the Monday on or before the 1st and has as many weeks as the month needs.
export function monthGrid(anchor: string): { start: string; weeks: number; days: string[] } {
  const first = startOfMonth(anchor);
  const start = startOfWeek(first);
  const weeks = Math.ceil((weekday(first) + daysInMonth(anchor)) / 7);
  return { start, weeks, days: Array.from({ length: weeks * 7 }, (_, i) => addDays(start, i)) };
}

export function rangeOf(view: View, anchor: string): Range {
  if (view === 'month') {
    const g = monthGrid(anchor);
    return { from: g.start, to: g.days[g.days.length - 1] };
  }
  const days = gridDays(view, anchor);
  return { from: days[0], to: days[days.length - 1] };
}

export function shiftAnchor(view: View, anchor: string, dir: number, today: string): string {
  if (view === 'day') return addDays(anchor, dir);
  if (view === '3day') return addDays(anchor, 3 * dir);
  if (view === 'week') return addDays(anchor, 7 * dir);
  const m = addMonths(anchor, dir);
  return startOfMonth(today) === m ? today : m;
}

// Header title: the month and year on screen, or both months when a range crosses one.
export function periodTitle(from: string, to: string): string {
  if (from.slice(0, 7) === to.slice(0, 7)) return monthYear(from);
  if (from.slice(0, 4) === to.slice(0, 4)) return `${monthShort(from)}/${monthShort(to)} ${from.slice(0, 4)}`;
  return `${monthShort(from)} ${from.slice(0, 4)}/${monthShort(to)} ${to.slice(0, 4)}`;
}

export const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
export const fromMinutes = (m: number) =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export function deadlineLabel(date: string, time: string | null): string {
  return `${dateDay(date)}${time ? ` ${time}` : ', tanpa jam'}`;
}

export type Mark = 'late' | 'today' | 'later' | 'done';

export function markOf(job: Job, today: string): Mark {
  if (job.status === 'delivered') return 'done';
  const u = urgencyOf(job, today);
  return u === 'late' ? 'late' : u === 'today' ? 'today' : 'later';
}

export const MARK_WORD: Record<Mark, string> = { late: 'Telat', today: 'Hari ini', later: 'Nanti', done: 'Selesai' };

// Jobs per deadline date. Untimed jobs first (they sit in the all-day row), then by time.
export function groupByDay(jobs: Job[]): Map<string, Job[]> {
  const m = new Map<string, Job[]>();
  for (const j of jobs) {
    if (!j.deadline_date) continue;
    const list = m.get(j.deadline_date) ?? [];
    list.push(j);
    m.set(j.deadline_date, list);
  }
  for (const list of m.values()) {
    list.sort((a, b) => (a.deadline_time ?? '').localeCompare(b.deadline_time ?? '') || a.id.localeCompare(b.id));
  }
  return m;
}

// Every timed job is drawn one hour tall. Jobs whose hours overlap form a cluster and share its
// width in columns, the first free column going to the earliest job.
export const SLOT_MIN = 60;
export type Placed = { job: Job; start: number; col: number; cols: number };

export function layoutTimed(jobs: Job[]): Placed[] {
  const items = jobs
    .filter((j) => j.deadline_time)
    .map((j) => ({ job: j, start: toMinutes(j.deadline_time!) }))
    .sort((a, b) => a.start - b.start || a.job.id.localeCompare(b.job.id));
  const out: Placed[] = [];
  let cluster: Placed[] = [];
  let colEnds: number[] = [];
  let clusterEnd = -1;
  const flush = () => {
    for (const p of cluster) p.cols = colEnds.length;
    cluster = [];
    colEnds = [];
  };
  for (const it of items) {
    if (it.start >= clusterEnd) flush();
    let col = colEnds.findIndex((end) => end <= it.start);
    if (col === -1) {
      col = colEnds.length;
      colEnds.push(0);
    }
    colEnds[col] = it.start + SLOT_MIN;
    const p: Placed = { job: it.job, start: it.start, col, cols: 1 };
    cluster.push(p);
    out.push(p);
    clusterEnd = Math.max(clusterEnd, it.start + SLOT_MIN);
  }
  flush();
  return out;
}

// Date and minute of the day in the business timezone, whatever the phone's timezone is.
export function nowJakarta(): { ymd: string; minutes: number; hhmm: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  const h = Number(get('hour')) % 24;
  const m = Number(get('minute'));
  return { ymd: `${get('year')}-${get('month')}-${get('day')}`, minutes: h * 60 + m, hhmm: fromMinutes(h * 60 + m) };
}

// Re-reads the clock every 30 seconds so the current-time line and "today" follow real time.
export function useNow() {
  const [now, setNow] = useState(nowJakarta);
  useEffect(() => {
    const id = window.setInterval(() => setNow(nowJakarta()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}
