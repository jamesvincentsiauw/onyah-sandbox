import { useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { notifyDraftsChanged } from '../lib/drafts';
import { addDays, dateLong, dateShort, rupiah, serviceLabel } from '../lib/format';
import type { Job, Recap } from '../lib/types';
import { useLoad } from '../lib/useLoad';
import { JobRow } from '../components/JobRow';
import { Empty, ErrorBox, Loading } from '../components/States';

function JobSection({ title, jobs, showDate }: { title: string; jobs: Job[]; showDate?: boolean }) {
  if (jobs.length === 0) return null;
  return (
    <section className="section">
      <div className="section-head">
        <h2>{title}</h2>
        <span className="count num">{jobs.length}</span>
      </div>
      <ul className="list">
        {jobs.map((j) => (
          <li key={j.id}>
            <JobRow job={j} showDate={showDate} />
          </li>
        ))}
      </ul>
    </section>
  );
}

// The one line at the top: what needs Sonia now, built only from counts in the recap and job list.
function focusLine(r: Recap, upcoming: Job[], openCount: number | null): { text: string; calm: boolean } {
  const parts: string[] = [];
  if (r.overdue.length) parts.push(`${r.overdue.length} video telat`);
  if (r.due_today.length) parts.push(`${r.due_today.length} video deadline hari ini`);
  if (parts.length) return { text: parts.join(', ') + '.', calm: false };

  if (r.due_tomorrow.length) return { text: `Hari ini aman. ${r.due_tomorrow.length} video deadline besok.`, calm: true };
  if (upcoming.length) {
    return { text: `Hari ini aman. Deadline terdekat ${dateLong(upcoming[0].deadline_date!)}.`, calm: true };
  }
  if (r.waiting_raw.length) {
    return { text: `Gak ada deadline 7 hari ke depan. ${r.waiting_raw.length} video nunggu raw dari pelanggan.`, calm: true };
  }
  if (r.preview_waiting_payment.length) {
    return { text: `Gak ada deadline 7 hari ke depan. ${r.preview_waiting_payment.length} preview nunggu dibayar.`, calm: true };
  }
  if (openCount) return { text: 'Gak ada deadline 7 hari ke depan.', calm: true };
  return { text: 'Gak ada video yang lagi jalan.', calm: true };
}

export function Today() {
  const recap = useLoad(() => api<Recap>('/recap'), []);
  // Without from/to the API returns every undelivered job; "Berikutnya" is filtered from it here.
  const open = useLoad(() => api<Job[]>('/jobs'), []);

  // Classify WhatsApp chats that went quiet, then refresh the draft count if anything changed.
  useEffect(() => {
    api<{ processed: number }>('/inbox/process', { method: 'POST' })
      .then((r) => {
        if (r.processed > 0) {
          recap.reload();
          notifyDraftsChanged();
        }
      })
      .catch(() => {
        // Not worth an error on the home screen; the Inbox tab retries.
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const r = recap.data;
  const openJobs = useMemo(() => open.data?.filter((j) => j.status !== 'delivered') ?? null, [open.data]);
  const upcoming = useMemo(() => {
    if (!r || !openJobs) return [];
    const after = addDays(r.date, 1);
    const until = addDays(r.date, 7);
    return openJobs
      .filter((j) => j.deadline_date && j.deadline_date > after && j.deadline_date <= until)
      .sort((a, b) =>
        (a.deadline_date! + (a.deadline_time ?? '99')).localeCompare(b.deadline_date! + (b.deadline_time ?? '99')),
      );
  }, [r, openJobs]);

  // Open work counted from the job list when it loaded, else from the recap sections.
  const recapOpen = r
    ? r.overdue.length + r.due_today.length + r.due_tomorrow.length + r.waiting_raw.length + r.preview_waiting_payment.length
    : 0;
  const openCount = openJobs ? openJobs.length : null;
  const noOpenWork = r && (openCount ?? recapOpen) === 0 && recapOpen === 0;
  const focus = r ? focusLine(r, upcoming, openCount ?? recapOpen) : null;

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1>Hari ini</h1>
          {r && <p className="sub">{dateLong(r.date)}</p>}
        </div>
      </div>

      {recap.loading && !r && <Loading label="Ngambil rekap..." />}
      {recap.error && <ErrorBox message={recap.error} onRetry={recap.reload} />}

      {r && (
        <>
          {focus && !noOpenWork && (
            <p className={'focus' + (focus.calm ? ' calm' : '')} role="status">
              {focus.text}
            </p>
          )}

          {r.pending_drafts > 0 && (
            <Link to="/inbox" className="banner">
              <span>
                <span className="num">{r.pending_drafts}</span> draft dari chat nunggu dicek
              </span>
              <span className="go">Buka inbox</span>
            </Link>
          )}

          {noOpenWork && (
            <Empty
              action={
                <Link to="/pelanggan" className="btn small">
                  Catat video baru
                </Link>
              }
            >
              Gak ada video yang lagi jalan. Order baru dari WhatsApp muncul di Inbox, atau catat sendiri dari
              halaman pelanggan.
            </Empty>
          )}

          <JobSection title="Telat" jobs={r.overdue} showDate />
          <JobSection title="Deadline hari ini" jobs={r.due_today} />
          <JobSection title="Deadline besok" jobs={r.due_tomorrow} />
          <JobSection title="Berikutnya" jobs={upcoming} showDate />
          {open.error && (
            <ErrorBox message={`Deadline 7 hari ke depan gagal dimuat. ${open.error}`} onRetry={open.reload} />
          )}

          <JobSection title="Nunggu raw dari pelanggan" jobs={r.waiting_raw} />
          <JobSection title="Preview terkirim, nunggu bayar" jobs={r.preview_waiting_payment} />

          {r.unpaid.length > 0 && (
            <section className="section">
              <div className="section-head">
                <h2>Belum lunas</h2>
                <span className="count num">{r.unpaid.length}</span>
              </div>
              <ul className="list">
                {r.unpaid.map((u) => (
                  <li key={u.customer_id}>
                    <Link to={`/pelanggan/${u.customer_id}`} className="list-link">
                      <span className="grow ellipsis">{u.customer_name}</span>
                      <span className="num">kurang {rupiah(u.due)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {r.expiring.length > 0 && (
            <section className="section">
              <div className="section-head">
                <h2>Paket mau habis masa berlaku</h2>
                <span className="count num">{r.expiring.length}</span>
              </div>
              <ul className="list">
                {r.expiring.map((x) => (
                  <li key={x.package.id}>
                    <Link to={`/pelanggan/${x.package.customer_id}`} className="list-link">
                      <span className="grow">
                        <span className="ellipsis" style={{ display: 'block', fontWeight: 600 }}>
                          {x.customer_name}
                        </span>
                        <span className="muted small">
                          {serviceLabel[x.package.service]}, sisa {x.package.videos_left} video
                        </span>
                      </span>
                      <span className="right small num">
                        {x.package.expires_on ? dateShort(x.package.expires_on) : ''}
                        <br />
                        <span className="muted">{x.days_left === 0 ? 'hari ini' : `${x.days_left} hari lagi`}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </main>
  );
}
