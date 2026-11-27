import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { dateLong, dateShort, rupiah, serviceLabel } from '../lib/format';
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

export function Today() {
  const recap = useLoad(() => api<Recap>('/recap'), []);

  // Classify WhatsApp chats that went quiet, then refresh the draft count if anything changed.
  useEffect(() => {
    api<{ processed: number }>('/inbox/process', { method: 'POST' })
      .then((r) => {
        if (r.processed > 0) recap.reload();
      })
      .catch(() => {
        // Not worth an error on the home screen; the Inbox tab retries.
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const r = recap.data;
  const nothingDue =
    r &&
    r.overdue.length + r.due_today.length + r.due_tomorrow.length + r.waiting_raw.length + r.preview_waiting_payment.length === 0;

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
          {r.pending_drafts > 0 && (
            <Link to="/inbox" className="banner">
              <span>
                <span className="num">{r.pending_drafts}</span> draft dari chat nunggu dicek
              </span>
              <span className="go">Buka inbox</span>
            </Link>
          )}

          <JobSection title="Telat" jobs={r.overdue} showDate />
          <JobSection title="Deadline hari ini" jobs={r.due_today} />
          <JobSection title="Deadline besok" jobs={r.due_tomorrow} />

          {nothingDue && (
            <Empty
              action={
                <Link to="/pelanggan" className="btn small">
                  Catat video baru
                </Link>
              }
            >
              Belum ada deadline hari ini dan besok, dan gak ada video yang telat.
            </Empty>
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
