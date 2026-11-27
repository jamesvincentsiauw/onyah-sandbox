import { useMemo, useState } from 'react';
import { api } from '../lib/api';
import {
  addDays, addMonths, dateDay, dateLong, daysInMonth, monthYear, startOfMonth,
  startOfWeek, todayYmd, urgencyOf, weekday, weekdayShort,
} from '../lib/format';
import type { Job } from '../lib/types';
import { useLoad } from '../lib/useLoad';
import { JobRow } from '../components/JobRow';
import { Empty, ErrorBox, Loading } from '../components/States';

type View = 'week' | 'month';
type Mark = 'late' | 'today' | 'later' | 'done';

const MARK_ORDER: Mark[] = ['late', 'today', 'later', 'done'];
const MARK_LABEL: Record<Mark, string> = { late: 'Telat', today: 'Hari ini', later: 'Nanti', done: 'Selesai' };

function markOf(job: Job, today: string): Mark {
  if (job.status === 'delivered') return 'done';
  const u = urgencyOf(job, today);
  return u === 'late' ? 'late' : u === 'today' ? 'today' : 'later';
}

function daySummary(jobs: Job[], today: string): string {
  if (jobs.length === 0) return 'gak ada deadline';
  const counts = new Map<Mark, number>();
  for (const j of jobs) counts.set(markOf(j, today), (counts.get(markOf(j, today)) ?? 0) + 1);
  const parts = MARK_ORDER.filter((m) => counts.has(m)).map((m) => `${counts.get(m)} ${MARK_LABEL[m].toLowerCase()}`);
  return `${jobs.length} video (${parts.join(', ')})`;
}

function JobList({ jobs }: { jobs: Job[] }) {
  return (
    <ul className="list">
      {jobs.map((j) => (
        <li key={j.id}>
          <JobRow job={j} />
        </li>
      ))}
    </ul>
  );
}

export function Calendar() {
  const today = todayYmd();
  const [view, setView] = useState<View>('week');
  // The selected day: the week view shows its week, the month view its month and its job list.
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
  // While a new range loads the old data is still there; hide it so a day never reads "Kosong" by mistake.
  const ready = jobs.data && !jobs.loading;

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
    if (view === 'week') {
      setAnchor(addDays(anchor, dir * 7));
      return;
    }
    const next = addMonths(anchor, dir);
    setAnchor(startOfMonth(today) === next ? today : next);
  }

  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(range.from, i));
  const monthMarks = MARK_ORDER.filter((m) => (jobs.data ?? []).some((j) => j.deadline_date && markOf(j, today) === m));

  const title = view === 'week' ? `${dateDay(range.from)} s.d. ${dateDay(range.to)}` : monthYear(anchor);
  const selectedJobs = byDay.get(anchor) ?? [];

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

      {jobs.error && <ErrorBox message={jobs.error} onRetry={jobs.reload} />}
      {jobs.loading && <Loading label="Ngambil jadwal..." />}

      {view === 'week' && ready && (
        <>
          {weekDays.every((d) => !byDay.has(d)) && (
            <Empty>
              Gak ada deadline minggu ini. Video yang raw-nya belum masuk belum punya deadline, jadi belum muncul di
              kalender.
            </Empty>
          )}
          <div className="agenda">
            {weekDays.map((d) => {
              const list = byDay.get(d) ?? [];
              if (list.length === 0) {
                return (
                  <div key={d} className={'agenda-empty' + (d === today ? ' is-today' : '')}>
                    <span>{dateDay(d)}</span>
                    {d === today && <span className="tag today">Hari ini</span>}
                    <span className="muted">Kosong</span>
                  </div>
                );
              }
              return (
                <section key={d} className="agenda-day" aria-label={`${dateLong(d)}, ${list.length} video`}>
                  <div className="agenda-head">
                    <h2>{dateLong(d)}</h2>
                    {d === today && <span className="tag today">Hari ini</span>}
                    <span className="count num">{list.length}</span>
                  </div>
                  <JobList jobs={list} />
                </section>
              );
            })}
          </div>
        </>
      )}

      {view === 'month' && ready && (
        <>
          <div className="month">
            {Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(today), i)).map((d) => (
              <div className="wd" key={d} aria-hidden="true">
                {weekdayShort(d)}
              </div>
            ))}
            {Array.from({ length: weekday(range.from) }, (_, i) => (
              <span key={'pad' + i} className="pad" aria-hidden="true" />
            ))}
            {Array.from({ length: daysInMonth(anchor) }, (_, i) => {
              const d = addDays(range.from, i);
              const list = byDay.get(d) ?? [];
              const marks = list.map((j) => markOf(j, today)).sort((a, b) => MARK_ORDER.indexOf(a) - MARK_ORDER.indexOf(b));
              const cls = [list.length ? 'has' : 'none', d === today ? 'is-today' : ''].filter(Boolean).join(' ');
              return (
                <button
                  key={d}
                  type="button"
                  className={cls}
                  aria-pressed={d === anchor}
                  onClick={() => setAnchor(d)}
                  aria-label={`${dateLong(d)}${d === today ? ' (hari ini)' : ''}: ${daySummary(list, today)}`}
                >
                  <span className="dn">{i + 1}</span>
                  {list.length > 0 && (
                    <span className="dots" aria-hidden="true">
                      {marks.slice(0, 3).map((m, k) => (
                        <span key={k} className={'dot ' + m} />
                      ))}
                      {list.length > 3 && <span className="more">+{list.length - 3}</span>}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {monthMarks.length > 0 && (
            <div className="legend" aria-hidden="true">
              {monthMarks.map((m) => (
                <span key={m}>
                  <i className={'dot ' + m} /> {MARK_LABEL[m]}
                </span>
              ))}
            </div>
          )}

          <section className="section" aria-live="polite">
            <div className="section-head">
              <h2>{dateLong(anchor)}</h2>
              {selectedJobs.length > 0 && <span className="count num">{selectedJobs.length}</span>}
            </div>
            {selectedJobs.length > 0 ? (
              <JobList jobs={selectedJobs} />
            ) : (
              <Empty>
                {monthMarks.length > 0
                  ? 'Gak ada deadline di tanggal ini. Tap tanggal yang ada titiknya buat lihat videonya.'
                  : 'Bulan ini belum ada deadline. Deadline muncul setelah raw video masuk.'}
              </Empty>
            )}
          </section>
        </>
      )}
    </main>
  );
}
