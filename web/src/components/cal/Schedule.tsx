import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { addDays, addonLabel, dateLong, dayNum, jobTitle, monthShort, monthYear, statusLabel, weekdayShort } from '../../lib/format';
import { groupByDay, MARK_WORD, markOf, toMinutes, type Range } from '../../lib/calendar';
import type { JobCache } from '../../lib/useJobCache';
import type { Job } from '../../lib/types';
import { ErrorBox, Loading } from '../States';
import { jobAria } from './TimeGrid';

const CHUNK_DAYS = 28;
const MAX_CHUNKS = 26;

type Props = {
  start: string;
  today: string;
  nowMin: number;
  cache: JobCache;
  // Changes when "Hari ini" is pressed so the list jumps back to the top.
  resetKey: number;
  onOpenJob: (job: Job) => void;
  onTitle: (ymd: string) => void;
};

type Item =
  | { kind: 'month'; ymd: string }
  | { kind: 'day'; date: string; jobs: Job[] }
  | { kind: 'empty'; from: string; to: string };

function emptyText(from: string, to: string): string {
  if (from === to) return `Gak ada deadline, ${weekdayShort(from)} ${dayNum(from)} ${monthShort(from)}`;
  return `Gak ada deadline, ${dayNum(from)} s.d. ${dayNum(to)} ${monthShort(to)}`;
}

function ScheduleRow({ job, today }: { job: Job; today: string }) {
  const mark = markOf(job, today);
  return (
    <>
      <span className="sch-time num">{job.deadline_time ?? 'Tanpa jam'}</span>
      <span className="sch-main">
        <span className="sch-title ellipsis">{jobTitle(job)}</span>
        <span className="sch-meta">
          {job.customer_name}, {addonLabel[job.addon]}, {statusLabel[job.status]}
          {mark === 'late' || mark === 'today' ? `. ${MARK_WORD[mark]}` : ''}
        </span>
      </span>
    </>
  );
}

export function Schedule({ start, today, nowMin, cache, resetKey, onOpenJob, onTitle }: Props) {
  const [chunks, setChunks] = useState(2);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    setChunks(2);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    onTitle(start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, resetKey]);

  const ranges: Range[] = useMemo(
    () =>
      Array.from({ length: chunks }, (_, i) => ({
        from: addDays(start, i * CHUNK_DAYS),
        to: addDays(start, i * CHUNK_DAYS + CHUNK_DAYS - 1),
      })),
    [start, chunks],
  );

  useEffect(() => {
    ranges.forEach((r) => cache.ensure(r));
  }, [ranges, cache.version, cache.ensure]); // eslint-disable-line react-hooks/exhaustive-deps

  const states = ranges.map((r) => cache.read(r));
  // Only a continuous run of loaded chunks is shown, so a gap never reads as "no deadlines".
  let loaded = 0;
  while (loaded < states.length && states[loaded].data) loaded++;
  const pending = states[loaded];
  const pendingRange = ranges[loaded];

  const items = useMemo(() => {
    const out: Item[] = [];
    if (loaded === 0) return out;
    const byDay = groupByDay(states.slice(0, loaded).flatMap((s) => s.data ?? []));
    const last = addDays(start, loaded * CHUNK_DAYS - 1);
    let month = '';
    let run: { from: string; to: string } | null = null;
    const closeRun = () => {
      if (run) out.push({ kind: 'empty', ...run });
      run = null;
    };
    for (let d = start; d <= last; d = addDays(d, 1)) {
      if (d.slice(0, 7) !== month) {
        closeRun();
        month = d.slice(0, 7);
        out.push({ kind: 'month', ymd: d });
      }
      const jobs = byDay.get(d) ?? [];
      if (jobs.length || d === today) {
        closeRun();
        out.push({ kind: 'day', date: d, jobs });
      } else if (run) run.to = d;
      else run = { from: d, to: d };
    }
    closeRun();
    return out;
    // states identity changes every render; loaded data changes with cache.version
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, loaded, today, cache.version]);

  // Keep loading the next four weeks while the end of the list is in view.
  useEffect(() => {
    const el = sentinelRef.current;
    const root = scrollRef.current;
    if (!el || !root || loaded < chunks || chunks >= MAX_CHUNKS) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setChunks((c) => Math.min(MAX_CHUNKS, c + 1));
      },
      { root, rootMargin: '0px 0px 400px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [loaded, chunks]);

  // The header title follows the month at the top of the list.
  function onScroll() {
    const root = scrollRef.current;
    if (!root) return;
    const top = root.getBoundingClientRect().top;
    const rows = root.querySelectorAll<HTMLElement>('[data-ymd]');
    for (const r of rows) {
      if (r.getBoundingClientRect().bottom > top + 4) {
        onTitle(r.dataset.ymd!);
        return;
      }
    }
  }

  const noneAtAll = loaded > 0 && items.every((i) => i.kind !== 'day' || i.jobs.length === 0);

  return (
    <div className="sch" ref={scrollRef} onScroll={onScroll}>
      {loaded === 0 && pending?.loading && <Loading label="Ngambil jadwal..." />}
      {noneAtAll && (
        <p className="sch-hint">
          Belum ada deadline di sini. Video yang raw-nya belum masuk belum punya deadline, jadi belum muncul di kalender.
        </p>
      )}
      {items.map((it) => {
        if (it.kind === 'month') {
          return (
            <h2 key={'m' + it.ymd} className="sch-month" data-ymd={it.ymd}>
              {monthYear(it.ymd)}
            </h2>
          );
        }
        if (it.kind === 'empty') {
          return (
            <p key={'e' + it.from} className="sch-empty" data-ymd={it.from}>
              {emptyText(it.from, it.to)}
            </p>
          );
        }
        const isToday = it.date === today;
        // The current-time line sits before the first timed job that is still ahead.
        const nowAt = isToday
          ? (() => {
              const i = it.jobs.findIndex((j) => j.deadline_time && toMinutes(j.deadline_time) > nowMin);
              return i === -1 ? it.jobs.length : i;
            })()
          : -1;
        return (
          <section key={it.date} className="sch-day" data-ymd={it.date} aria-label={`${dateLong(it.date)}${isToday ? ', hari ini' : ''}`}>
            <div className={'sch-date' + (isToday ? ' is-today' : '')} aria-hidden="true">
              <span className="wd">{weekdayShort(it.date)}</span>
              <span className="dn num">{dayNum(it.date)}</span>
            </div>
            <ul className="sch-list">
              {it.jobs.length === 0 && <li className="sch-none">Gak ada deadline hari ini.</li>}
              {it.jobs.map((j, i) => (
                <Fragment key={j.id}>
                  {i === nowAt && <li className="sch-now" aria-hidden="true" />}
                  <li>
                    <button type="button" className={`sch-ev ev-${markOf(j, today)}`} onClick={() => onOpenJob(j)} aria-label={jobAria(j, today)}>
                      <ScheduleRow job={j} today={today} />
                    </button>
                  </li>
                </Fragment>
              ))}
              {isToday && nowAt === it.jobs.length && <li className="sch-now" aria-hidden="true" />}
            </ul>
          </section>
        );
      })}
      {loaded > 0 && pending?.loading && <Loading label="Ngambil jadwal berikutnya..." />}
      {pending?.error && pendingRange && <ErrorBox message={pending.error} onRetry={() => cache.retry(pendingRange)} />}
      {chunks >= MAX_CHUNKS && loaded === chunks && <p className="sch-empty">Jadwal ditampilkan sampai sekitar dua tahun ke depan.</p>}
      <div ref={sentinelRef} className="sch-sentinel" aria-hidden="true" />
    </div>
  );
}
