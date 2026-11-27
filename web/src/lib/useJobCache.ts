import { useCallback, useRef, useState } from 'react';
import { api, errorMessage } from './api';
import type { Range } from './calendar';
import type { Job } from './types';

type Entry = { range: Range; data: Job[] | null; error: string | null; loading: boolean; gen: number; req: number };
export type RangeState = { data: Job[] | null; error: string | null; loading: boolean };

const keyOf = (r: Range) => `${r.from}|${r.to}`;

// Jobs per visible range, kept for the whole visit so swiping back and forth shows data at once.
// invalidate() marks every range stale after a write: stale data stays on screen while the
// visible and adjacent ranges refetch, so nothing flashes empty.
export function useJobCache() {
  const store = useRef(new Map<string, Entry>());
  const gen = useRef(0);
  const seq = useRef(0);
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  const ensure = useCallback(
    (r: Range) => {
      const key = keyOf(r);
      const e = store.current.get(key);
      if (e && e.gen === gen.current && (e.loading || e.data || e.error)) return;
      const req = ++seq.current;
      store.current.set(key, { range: r, data: e?.data ?? null, error: null, loading: true, gen: gen.current, req });
      bump();
      api<Job[]>(`/jobs?from=${r.from}&to=${r.to}`)
        .then((d) => {
          const cur = store.current.get(key);
          if (cur?.req === req) store.current.set(key, { ...cur, data: d, loading: false });
        })
        .catch((err) => {
          const cur = store.current.get(key);
          if (cur?.req === req) store.current.set(key, { ...cur, loading: false, error: errorMessage(err) });
        })
        .finally(bump);
    },
    [bump],
  );

  const read = useCallback((r: Range): RangeState => {
    const e = store.current.get(keyOf(r));
    return e ? { data: e.data, error: e.error, loading: e.loading } : { data: null, error: null, loading: true };
  }, []);

  const retry = useCallback(
    (r: Range) => {
      const e = store.current.get(keyOf(r));
      if (e) store.current.set(keyOf(r), { ...e, error: null, gen: -1 });
      ensure(r);
    },
    [ensure],
  );

  const invalidate = useCallback(() => {
    gen.current += 1;
    bump();
  }, [bump]);

  // Optimistic update: move one job to wherever its new deadline belongs in every cached range.
  const placeLocal = useCallback(
    (job: Job) => {
      for (const [key, e] of store.current) {
        if (!e.data) continue;
        const rest = e.data.filter((j) => j.id !== job.id);
        const d = job.deadline_date;
        if (d && d >= e.range.from && d <= e.range.to) rest.push(job);
        store.current.set(key, { ...e, data: rest });
      }
      bump();
    },
    [bump],
  );

  return { ensure, read, retry, invalidate, placeLocal, version };
}

export type JobCache = ReturnType<typeof useJobCache>;
