import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import {
  addDays, addMonths, addonLabel, dateDay, daysInMonth, jobTitle, monthYear, startOfMonth,
  startOfWeek, todayYmd, urgencyOf, weekday, weekdayShort, type Urgency,
} from '../lib/format';
import type { Job } from '../lib/types';
import { useLoad } from '../lib/useLoad';
import { jobPath } from '../components/JobRow';
import { Empty, ErrorBox, Loading } from '../components/States';

type View = 'week' | 'month';

function useWide(): boolean {
  const query = '(min-width: 900px)';
  const [wide, setWide] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return wide;
}

function hourOf(job: Job): number | null {
  return job.deadline_time ? Number(job.deadline_time.slice(0, 2)) : null;
}

function chipClass(job: Job, today: string): string {
  if (job.status === 'delivered') return 'chip done';
  const u = urgencyOf(job, today);
  return 'chip' + (u === 'late' ? ' late' : u === 'today' ? ' today' : ' later');
}

function Chip({ job, today }: { job: Job; today: string }) {
  return (
    <Link to={jobPath(job)} className={chipClass(job, today)}>
      <span className="ellipsis">
        {job.deadline_time && <b>{job.deadline_time} </b>}
        {jobTitle(job)}
      </span>
      <span className="ellipsis">
        {job.customer_name} · {addonLabel[job.addon]}
      </span>
    </Link>
  );
}

function dotsFor(jobs: Job[], today: string) {
  const urgencies: Urgency[] = jobs.filter((j) => j.status !== 'delivered').map((j) => urgencyOf(j, today));
  return urgencies.slice(0, 3).map((u, i) => (
    <span key={i} className={'dot' + (u === 'late' ? ' late' : u === 'today' ? ' today' : ' later')} />
  ));
}

export function Calendar() {
  const today = todayYmd();
  const wide = useWide();
  const [view, setView] = useState<View>('week');
  const [anchor, setAnchor] = useState(today);

  const range = useMemo(() => {
    if (view === 'week') {
      const from = startOfWeek(anchor);
      return { from, to: addDays(from, 6) };
    }
    const from = startOfMonth(anchor);
    return { from, to: addDays(from, daysInMonth(anchor) - 1) };
  }, [view, anchor]);

  const jobs = useLoad(() => api<Job[]>(`/jobs?from=${range.from}&to=${range.to}`), [range.from, range.to]);

  const byDay = useMemo(() => {
    const m = new Map<string, Job[]>();
    for (const j of jobs.data ?? []) {
      if (!j.deadline_date) continue;
      const list = m.get(j.deadline_date) ?? [];
      list.push(j);
      m.set(j.deadline_date, list);
    }
    for (const list of m.values()) {
      list.sort((a, b) => (a.deadline_time ?? '99').localeCompare(b.deadline_time ?? '99'));
    }
    return m;
  }, [jobs.data]);

  function shift(dir: -1 | 1) {
    setAnchor(view === 'week' ? addDays(anchor, dir * 7) : addMonths(anchor, dir));
  }

  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(range.from, i));
  const columns = view === 'week' ? (wide ? weekDays : [anchor]) : [];

  const hourRange = useMemo(() => {
    let lo = 8;
    let hi = 21;
    for (const d of columns) {
      for (const j of byDay.get(d) ?? []) {
        const h = hourOf(j);
        if (h === null) continue;
        lo = Math.min(lo, h);
        hi = Math.max(hi, h);
      }
    }
    return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
  }, [columns, byDay]);

  const title = view === 'week'
    ? `${dateDay(range.from)} s.d. ${dateDay(range.to)}`
    : monthYear(anchor);

  return (
    <main className="page">
      <div className="page-head">
        <h1>Kalender</h1>
        <div className="seg" role="group" aria-label="Tampilan">
          <button type="button" aria-pressed={view === 'week'} onClick={() => setView('week')}>
            Minggu
          </button>
          <button type="button" aria-pressed={view === 'month'} onClick={() => setView('month')}>
            Bulan
          </button>
        </div>
      </div>

      <div className="cal-toolbar">
        <div className="cal-title">{title}</div>
        <div className="cal-nav">
          <button type="button" className="btn small" onClick={() => shift(-1)}>
            {view === 'week' ? 'Minggu lalu' : 'Bulan lalu'}
          </button>
          <button type="button" className="btn small" onClick={() => setAnchor(today)}>
            Hari ini
          </button>
          <button type="button" className="btn small" onClick={() => shift(1)}>
            {view === 'week' ? 'Minggu depan' : 'Bulan depan'}
          </button>
        </div>
      </div>

      <div className="legend" aria-hidden="true">
        <span><i className="dot late" /> Telat</span>
        <span><i className="dot today" /> Hari ini</span>
        <span><i className="dot later" /> Nanti</span>
      </div>

      {jobs.error && <ErrorBox message={jobs.error} onRetry={jobs.reload} />}
      {jobs.loading && !jobs.data && <Loading label="Ngambil jadwal..." />}

      {view === 'week' && (
        <>
          {!wide && (
            <div className="daystrip" role="group" aria-label="Pilih hari">
              {weekDays.map((d) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={d === anchor}
                  className={d === today ? 'is-today' : undefined}
                  onClick={() => setAnchor(d)}
                >
                  <span className="dw">{weekdayShort(d)}</span>
                  <span className="dn">{Number(d.slice(8))}</span>
                  <span className="dots">{dotsFor(byDay.get(d) ?? [], today)}</span>
                </button>
              ))}
            </div>
          )}

          {jobs.data && (
            <div className="hours" style={{ ['--cols' as string]: columns.length }}>
              {wide && (
                <div className="hours-row head">
                  <div />
                  {columns.map((d) => (
                    <div key={d} style={d === today ? { color: 'var(--accent)' } : undefined}>
                      {weekdayShort(d)} {Number(d.slice(8))}
                    </div>
                  ))}
                </div>
              )}
              <div className="hours-row">
                <div className="h">Tanpa jam</div>
                {columns.map((d) => (
                  <div className="cell" key={d}>
                    {(byDay.get(d) ?? []).filter((j) => !j.deadline_time).map((j) => (
                      <Chip key={j.id} job={j} today={today} />
                    ))}
                  </div>
                ))}
              </div>
              {hourRange.map((h) => (
                <div className="hours-row" key={h}>
                  <div className="h">{String(h).padStart(2, '0')}:00</div>
                  {columns.map((d) => (
                    <div className="cell" key={d}>
                      {(byDay.get(d) ?? []).filter((j) => hourOf(j) === h).map((j) => (
                        <Chip key={j.id} job={j} today={today} />
                      ))}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}

          {jobs.data && columns.every((d) => (byDay.get(d) ?? []).length === 0) && (
            <Empty>{wide ? 'Gak ada deadline minggu ini.' : `Gak ada deadline di ${dateDay(anchor)}.`}</Empty>
          )}
        </>
      )}

      {view === 'month' && jobs.data && (
        <div className="month">
          {Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(today), i)).map((d) => (
            <div className="wd" key={d}>
              {weekdayShort(d)}
            </div>
          ))}
          {Array.from({ length: weekday(range.from) }, (_, i) => (
            <button key={'pad' + i} type="button" className="out" tabIndex={-1} aria-hidden="true" />
          ))}
          {Array.from({ length: daysInMonth(anchor) }, (_, i) => {
            const d = addDays(range.from, i);
            const list = byDay.get(d) ?? [];
            const open = list.filter((j) => j.status !== 'delivered').length;
            return (
              <button
                key={d}
                type="button"
                className={d === today ? 'is-today' : undefined}
                onClick={() => {
                  setAnchor(d);
                  setView('week');
                }}
                aria-label={`${dateDay(d)}, ${open} video belum selesai`}
              >
                <span className="dn">{i + 1}</span>
                <span className="dots">{dotsFor(list, today)}</span>
                {open > 3 && <span className="more">+{open - 3}</span>}
              </button>
            );
          })}
        </div>
      )}
    </main>
  );
}
