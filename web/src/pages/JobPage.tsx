import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import {
  addonLabel, dateLong, dateTimeShort, jobTitle, rupiah, serviceLabel, statusLabel, todayYmd, urgencyOf,
} from '../lib/format';
import type { Addon, CustomerDetail, Job, JobStatus } from '../lib/types';
import { useLoad } from '../lib/useLoad';
import { PaymentForm } from '../components/Forms';
import { Sheet } from '../components/Sheet';
import { ErrorBox, Loading } from '../components/States';

const STATUSES: JobStatus[] = ['waiting_raw', 'editing', 'revision', 'preview_sent', 'delivered'];

export function JobPage() {
  const { cid = '', jid = '' } = useParams();
  const navigate = useNavigate();
  // The contract has no single-job endpoint, so the job comes from its customer's detail.
  const detail = useLoad(() => api<CustomerDetail>(`/customers/${cid}`), [cid]);
  const job = detail.data?.jobs.find((j) => j.id === jid) ?? null;
  const pkg = detail.data?.packages.find((p) => p.id === job?.package_id) ?? null;

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [addon, setAddon] = useState<Addon>('regular');
  const [dDate, setDDate] = useState('');
  const [dTime, setDTime] = useState('');
  const [paying, setPaying] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!job) return;
    setTitle(job.title);
    setNotes(job.notes);
    setAddon(job.addon);
    setDDate(job.deadline_date ?? todayYmd());
    setDTime(job.deadline_time ?? '');
  }, [job?.id, job?.title, job?.notes, job?.addon, job?.deadline_date, job?.deadline_time]);

  async function patch(label: string, body: Record<string, unknown>, okText: string) {
    setBusy(label);
    setError(null);
    setSaved(null);
    try {
      await api<Job>(`/jobs/${jid}`, { method: 'PATCH', body });
      setSaved(okText);
      detail.reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setBusy('delete');
    setError(null);
    try {
      await api(`/jobs/${jid}`, { method: 'DELETE' });
      navigate(`/pelanggan/${cid}`, { replace: true });
    } catch (e) {
      setError(errorMessage(e));
      setConfirmDelete(false);
    } finally {
      setBusy(null);
    }
  }

  if (detail.error) {
    return (
      <main className="page">
        <ErrorBox message={detail.error} onRetry={detail.reload} />
      </main>
    );
  }
  if (!detail.data) {
    return (
      <main className="page">
        <Loading label="Ngambil data video..." />
      </main>
    );
  }
  if (!job) {
    return (
      <main className="page">
        <Link to={`/pelanggan/${cid}`} className="back">
          {detail.data.customer.name}
        </Link>
        <ErrorBox message="Video ini gak ketemu. Mungkin sudah dihapus." />
      </main>
    );
  }

  const urgency = urgencyOf(job, todayYmd());
  const addonDue = Math.max(0, job.addon_price - job.addon_paid);

  return (
    <main className="page">
      <Link to={`/pelanggan/${cid}`} className="back">
        {detail.data.customer.name}
      </Link>

      <div className="page-head">
        <div style={{ minWidth: 0 }}>
          <h1>{jobTitle(job)}</h1>
          <p className="sub">
            {addonLabel[job.addon]} · {pkg ? serviceLabel[pkg.service] : 'Tanpa paket'}
          </p>
        </div>
      </div>

      <section className="card" aria-label="Deadline">
        <div className="card-head">
          <h2>Deadline</h2>
          {urgency === 'late' && <span className="tag late">Telat</span>}
          {urgency === 'today' && <span className="tag today">Hari ini</span>}
        </div>
        {job.deadline_date ? (
          <p style={{ fontSize: '1.25rem', fontWeight: 700 }} className="num">
            {dateLong(job.deadline_date)}
            {job.deadline_time ? `, ${job.deadline_time}` : ''}
          </p>
        ) : (
          <p className="muted">Belum ada. Deadline dihitung begitu raw footage masuk.</p>
        )}
        <p className="small muted">
          {job.raw_received_at ? `Raw masuk ${dateTimeShort(job.raw_received_at)}. ` : ''}
          {job.deadline_overridden ? 'Diatur manual.' : job.deadline_date ? 'Dihitung otomatis dari add-on.' : ''}
        </p>
        {!job.raw_received_at && (
          <button
            type="button"
            className="btn primary"
            disabled={busy !== null}
            onClick={() => patch('raw', { raw_received_at: new Date().toISOString() }, 'Raw dicatat masuk sekarang.')}
          >
            {busy === 'raw' ? 'Menyimpan...' : 'Raw masuk sekarang'}
          </button>
        )}
        <div className="field-row">
          <label className="field">
            <span>Tanggal</span>
            <input type="date" value={dDate} onChange={(e) => setDDate(e.target.value)} />
          </label>
          <label className="field">
            <span>
              Jam <span className="hint">(opsional)</span>
            </span>
            <input type="time" value={dTime} onChange={(e) => setDTime(e.target.value)} />
          </label>
        </div>
        <div className="btn-row">
          <button
            type="button"
            className="btn"
            disabled={busy !== null || !dDate}
            onClick={() =>
              patch('deadline', { deadline_date: dDate, deadline_time: dTime || null }, 'Deadline manual disimpan.')
            }
          >
            {busy === 'deadline' ? 'Menyimpan...' : 'Pakai tanggal ini'}
          </button>
          {job.deadline_overridden && (
            <button
              type="button"
              className="btn ghost"
              disabled={busy !== null}
              onClick={() => patch('reset', { reset_deadline: true }, 'Balik ke deadline otomatis.')}
            >
              Balik ke otomatis
            </button>
          )}
        </div>
      </section>

      <section className="section">
        <h2>Status</h2>
        <div className="status-list" role="group" aria-label="Status video">
          {STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={job.status === s}
              disabled={busy !== null}
              onClick={() => job.status !== s && patch('status', { status: s }, `Status jadi "${statusLabel[s]}".`)}
            >
              <span>{statusLabel[s]}</span>
              {job.status === s && <span className="small muted">sekarang</span>}
            </button>
          ))}
        </div>
      </section>

      {(saved || error) && (
        <p className={error ? 'form-error' : 'ok-note'} role={error ? 'alert' : 'status'}>
          {error ?? saved}
        </p>
      )}

      <section className="card">
        <h2>Add-on</h2>
        <dl className="kv">
          <dt>Harga</dt>
          <dd>{rupiah(job.addon_price)}</dd>
          <dt>Sudah bayar</dt>
          <dd>{rupiah(job.addon_paid)}</dd>
          {addonDue > 0 && (
            <>
              <dt>Kurang</dt>
              <dd style={{ color: 'var(--late)', fontWeight: 600 }}>{rupiah(addonDue)}</dd>
            </>
          )}
        </dl>
        {job.addon_price > 0 && (
          <button type="button" className="btn" onClick={() => setPaying(true)}>
            Catat bayar add-on
          </button>
        )}
      </section>

      <section className="card">
        <h2>Detail</h2>
        <label className="field">
          <span>Judul</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="field">
          <span>Add-on</span>
          <select value={addon} onChange={(e) => setAddon(e.target.value as Addon)}>
            {(['regular', 'next_day', 'same_day', 'instant'] as Addon[]).map((a) => (
              <option key={a} value={a}>
                {addonLabel[a]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Catatan</span>
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        <button
          type="button"
          className="btn"
          disabled={busy !== null || (title === job.title && notes === job.notes && addon === job.addon)}
          onClick={() => patch('detail', { title, notes, addon }, 'Detail disimpan.')}
        >
          {busy === 'detail' ? 'Menyimpan...' : 'Simpan detail'}
        </button>
      </section>

      {job.status !== 'delivered' && (
        <section className="section">
          {confirmDelete ? (
            <div className="card">
              <p>Hapus video ini? Kuota paketnya balik lagi.</p>
              <div className="btn-row">
                <button type="button" className="btn danger" disabled={busy !== null} onClick={remove}>
                  {busy === 'delete' ? 'Menghapus...' : 'Ya, hapus'}
                </button>
                <button type="button" className="btn" onClick={() => setConfirmDelete(false)}>
                  Batal
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="btn danger" onClick={() => setConfirmDelete(true)}>
              Hapus video
            </button>
          )}
        </section>
      )}

      {paying && (
        <Sheet title="Bayar add-on" onClose={() => setPaying(false)}>
          <PaymentForm
            customerId={cid}
            packages={detail.data.packages}
            jobs={detail.data.jobs}
            preset={`j:${job.id}`}
            onDone={() => {
              setPaying(false);
              detail.reload();
            }}
          />
        </Sheet>
      )}
    </main>
  );
}
