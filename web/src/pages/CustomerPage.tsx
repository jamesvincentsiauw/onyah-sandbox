import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import {
  addonLabel, dateShort, jobTitle, paymentStatusLabel, rupiah, serviceLabel,
} from '../lib/format';
import type { CustomerDetail, Package } from '../lib/types';
import { useLoad } from '../lib/useLoad';
import { JobRow } from '../components/JobRow';
import { CustomerForm, JobForm, PackageForm, PaymentForm } from '../components/Forms';
import { Sheet } from '../components/Sheet';
import { Empty, ErrorBox, Loading } from '../components/States';

type Open = null | 'edit' | 'package' | 'job' | 'payment';

function PackageCard({ p }: { p: Package }) {
  const usedPct = p.videos_total ? Math.round((p.videos_used / p.videos_total) * 100) : 0;
  let validity: string;
  if (p.service === 'single') validity = 'Tanpa masa berlaku';
  else if (!p.starts_on) validity = 'Mulai berlaku setelah bayar';
  else if (p.expired) validity = `Habis ${p.expires_on ? dateShort(p.expires_on) : ''}`;
  else validity = `Berlaku s.d. ${p.expires_on ? dateShort(p.expires_on) : '-'}`;

  return (
    <div className="card" style={p.expired ? { opacity: 0.7 } : undefined}>
      <div className="card-head">
        <h3>{serviceLabel[p.service]}</h3>
        <span className={'small' + (p.payment_status === 'paid' ? ' muted' : '')} style={p.payment_status !== 'paid' ? { color: 'var(--late)', fontWeight: 600 } : undefined}>
          {paymentStatusLabel[p.payment_status]}
        </span>
      </div>
      <div>
        <div className="small" style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
          <span>
            Sisa <b className="num">{p.videos_left}</b> dari {p.videos_total} video
          </span>
          <span className="muted">{validity}</span>
        </div>
        <div className="meter" aria-hidden="true">
          <span style={{ width: `${usedPct}%` }} />
        </div>
      </div>
      <dl className="kv">
        <dt>Harga</dt>
        <dd>{rupiah(p.price)}</dd>
        <dt>Sudah bayar</dt>
        <dd>{rupiah(p.paid)}</dd>
        {p.due > 0 && (
          <>
            <dt>Kurang</dt>
            <dd style={{ color: 'var(--late)', fontWeight: 600 }}>{rupiah(p.due)}</dd>
          </>
        )}
      </dl>
      {p.notes && <p className="small muted">{p.notes}</p>}
    </div>
  );
}

export function CustomerPage() {
  const { id = '' } = useParams();
  const detail = useLoad(() => api<CustomerDetail>(`/customers/${id}`), [id]);
  const [open, setOpen] = useState<Open>(null);
  const [showDone, setShowDone] = useState(false);

  const done = () => {
    setOpen(null);
    detail.reload();
  };

  const d = detail.data;
  const activeJobs = d?.jobs.filter((j) => j.status !== 'delivered') ?? [];
  const doneJobs = d?.jobs.filter((j) => j.status === 'delivered') ?? [];

  return (
    <main className="page">
      <Link to="/pelanggan" className="back">
        Semua pelanggan
      </Link>

      {detail.error && <ErrorBox message={detail.error} onRetry={detail.reload} />}
      {detail.loading && !d && <Loading label="Ngambil data pelanggan..." />}

      {d && (
        <>
          <div className="page-head">
            <div style={{ minWidth: 0 }}>
              <h1 className="ellipsis">{d.customer.name}</h1>
              <p className="sub num">
                {d.customer.wa_number ? (
                  <a href={`https://wa.me/${d.customer.wa_number.replace(/\D/g, '')}`} target="_blank" rel="noreferrer">
                    {d.customer.wa_number}
                  </a>
                ) : (
                  'Tanpa nomor WA'
                )}
              </p>
            </div>
            <button type="button" className="btn small" onClick={() => setOpen('edit')}>
              Ubah
            </button>
          </div>

          <dl className="kv card" style={{ gridTemplateColumns: '1fr auto' }}>
            <dt>Sisa video di paket aktif</dt>
            <dd className="num" style={{ fontWeight: 700 }}>{d.customer.videos_left}</dd>
            <dt>Total kurang bayar</dt>
            <dd className="num" style={d.customer.due > 0 ? { color: 'var(--late)', fontWeight: 700 } : undefined}>
              {d.customer.due > 0 ? rupiah(d.customer.due) : 'Lunas'}
            </dd>
          </dl>
          {d.customer.notes && <p className="muted small">{d.customer.notes}</p>}

          <div className="btn-row">
            <button type="button" className="btn primary" onClick={() => setOpen('job')}>
              Tambah video
            </button>
            <button type="button" className="btn" onClick={() => setOpen('package')}>
              Jual paket
            </button>
            <button type="button" className="btn" onClick={() => setOpen('payment')}>
              Catat bayar
            </button>
          </div>

          <section className="section">
            <div className="section-head">
              <h2>Video berjalan</h2>
              <span className="count num">{activeJobs.length}</span>
            </div>
            {activeJobs.length === 0 ? (
              <Empty>Gak ada video yang lagi dikerjain buat pelanggan ini.</Empty>
            ) : (
              <ul className="list">
                {activeJobs.map((j) => (
                  <li key={j.id}>
                    <JobRow job={j} showDate showCustomer={false} />
                  </li>
                ))}
              </ul>
            )}
            {doneJobs.length > 0 && (
              <>
                <button type="button" className="btn ghost small" onClick={() => setShowDone((v) => !v)} aria-expanded={showDone}>
                  {showDone ? 'Sembunyikan' : 'Lihat'} {doneJobs.length} video selesai
                </button>
                {showDone && (
                  <ul className="list">
                    {doneJobs.map((j) => (
                      <li key={j.id}>
                        <JobRow job={j} showDate showCustomer={false} />
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Paket</h2>
              <span className="count num">{d.packages.length}</span>
            </div>
            {d.packages.length === 0 ? (
              <Empty>Belum pernah beli paket. Video tanpa paket otomatis dicatat sebagai 1 video.</Empty>
            ) : (
              d.packages.map((p) => <PackageCard key={p.id} p={p} />)
            )}
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Pembayaran</h2>
              <span className="count num">{d.payments.length}</span>
            </div>
            {d.payments.length === 0 ? (
              <Empty>Belum ada pembayaran tercatat.</Empty>
            ) : (
              <ul className="list">
                {d.payments.map((pay) => {
                  const pkg = d.packages.find((p) => p.id === pay.package_id);
                  const job = d.jobs.find((j) => j.id === pay.job_id);
                  const forText = pkg ? serviceLabel[pkg.service] : job ? `Add-on ${addonLabel[job.addon]}: ${jobTitle(job)}` : '';
                  return (
                    <li key={pay.id} className="list-link" style={{ cursor: 'default' }}>
                      <span className="grow">
                        <span style={{ display: 'block', fontWeight: 600 }} className="num">
                          {rupiah(pay.amount)}
                        </span>
                        <span className="muted small ellipsis" style={{ display: 'block' }}>
                          {forText}
                          {pay.method ? `, ${pay.method}` : ''}
                        </span>
                        {pay.duplicate_of && <span className="tag today">Mungkin dobel</span>}
                      </span>
                      <span className="small muted num">{dateShort(pay.paid_on)}</span>
                      {pay.media_id && (
                        <a className="btn small" href={`/api/media/${pay.media_id}`} target="_blank" rel="noreferrer">
                          Bukti
                        </a>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {open === 'edit' && (
            <Sheet title="Ubah pelanggan" onClose={() => setOpen(null)}>
              <CustomerForm customer={d.customer} onDone={done} />
            </Sheet>
          )}
          {open === 'package' && (
            <Sheet title="Jual paket" onClose={() => setOpen(null)}>
              <PackageForm customerId={d.customer.id} onDone={done} />
            </Sheet>
          )}
          {open === 'job' && (
            <Sheet title="Video baru" onClose={() => setOpen(null)}>
              <JobForm customerId={d.customer.id} packages={d.packages} onDone={done} />
            </Sheet>
          )}
          {open === 'payment' && (
            <Sheet title="Catat pembayaran" onClose={() => setOpen(null)}>
              <PaymentForm customerId={d.customer.id} packages={d.packages} jobs={d.jobs} onDone={done} />
            </Sheet>
          )}
        </>
      )}
    </main>
  );
}
