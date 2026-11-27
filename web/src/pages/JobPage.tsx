import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import {
  addonLabel, dateLong, dateShort, dateTimeShort, jobTitle, rupiah, serviceLabel, statusLabel, statusStep,
  todayYmd, urgencyOf,
} from '../lib/format';
import type { Addon, CustomerDetail, Job, JobStatus, Package } from '../lib/types';
import { useLoad } from '../lib/useLoad';
import { PaymentForm } from '../components/Forms';
import { Sheet } from '../components/Sheet';
import { ErrorBox, Loading } from '../components/States';

const STATUSES: JobStatus[] = ['waiting_raw', 'editing', 'revision', 'preview_sent', 'delivered'];

type Step = { key: string; label: string; body: Record<string, unknown>; ok: string };

// The one primary action on this page: the step that naturally follows the current status.
function nextStep(job: Job): Step | null {
  switch (job.status) {
    case 'waiting_raw':
      return job.raw_received_at
        ? { key: 'next', label: 'Mulai edit', body: { status: 'editing' }, ok: 'Status jadi "Lagi diedit".' }
        : {
            key: 'next',
            label: 'Raw udah masuk',
            body: { raw_received_at: new Date().toISOString() },
            ok: 'Raw dicatat masuk sekarang, deadline dihitung.',
          };
    case 'editing':
    case 'revision':
      return { key: 'next', label: 'Tandai preview terkirim', body: { status: 'preview_sent' }, ok: 'Status jadi "Preview terkirim".' };
    case 'preview_sent':
      return { key: 'next', label: 'Tandai selesai', body: { status: 'delivered' }, ok: 'Video ditandai selesai.' };
    case 'delivered':
      return null;
  }
}

// How the shown deadline was reached, in the API's own rules (docs/API.md, Jobs).
export function deadlineSource(job: Job): string {
  if (job.deadline_overridden) return 'Diatur manual, bukan dari add-on.';
  if (!job.raw_received_at) return '';
  const raw = dateTimeShort(job.raw_received_at);
  switch (job.addon) {
    case 'regular':
      return `Reguler: 3 hari kerja setelah raw masuk (${raw}).`;
    case 'next_day':
      return `Next day: hari kerja berikutnya setelah raw masuk (${raw}).`;
    case 'same_day':
      return `Same day: raw masuk ${raw}. Hari itu juga kalau masuk di hari kerja sebelum batas jam, kalau lewat pindah ke hari kerja berikutnya.`;
    case 'instant':
      return `Instant: dihitung dari jam raw masuk (${raw}).`;
  }
}

export function packageText(pkg: Package | null): string {
  if (!pkg) return 'Paket gak ketemu';
  if (pkg.service === 'single') return 'Satuan (1 video)';
  let validity = '';
  if (pkg.expired) validity = ', masa berlaku habis';
  else if (pkg.expires_on) validity = `, berlaku sampai ${dateShort(pkg.expires_on)}`;
  return `${serviceLabel[pkg.service]}, sisa ${pkg.videos_left} dari ${pkg.videos_total} video${validity}`;
}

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
  const [editDeadline, setEditDeadline] = useState(false);
  const [otherStatus, setOtherStatus] = useState(false);

  useEffect(() => {
    if (!job) return;
    setTitle(job.title);
    setNotes(job.notes);
    setAddon(job.addon);
    setDDate(job.deadline_date ?? todayYmd());
    setDTime(job.deadline_time ?? '');
  }, [job?.id, job?.title, job?.notes, job?.addon, job?.deadline_date, job?.deadline_time]);

  async function patch(label: string, body: Record<string, unknown>, okText: string): Promise<boolean> {
    setBusy(label);
    setError(null);
    setSaved(null);
    try {
      await api<Job>(`/jobs/${jid}`, { method: 'PATCH', body });
      setSaved(okText);
      detail.reload();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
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
  const next = nextStep(job);
  const current = STATUSES.indexOf(job.status);
  const source = deadlineSource(job);

  return (
    <main className="page">
      <Link to={`/pelanggan/${cid}`} className="back">
        {detail.data.customer.name}
      </Link>

      <div className="page-head">
        <div style={{ minWidth: 0 }}>
          <h1>{jobTitle(job)}</h1>
          <p className="sub">
            {addonLabel[job.addon]} · {packageText(pkg)}
          </p>
        </div>
      </div>

      <section className="section" aria-labelledby="status-h">
        <div className="section-head">
          <h2 id="status-h">Status</h2>
          <span className="count">{statusLabel[job.status]}</span>
        </div>
        <ol className="stepper" aria-label="Tahap video">
          {STATUSES.map((st, i) => (
            <li
              key={st}
              className={i === current ? 'current' : i < current ? 'done' : undefined}
              aria-current={i === current ? 'step' : undefined}
            >
              <span className="bar" aria-hidden="true" />
              <span>{statusStep[st]}</span>
            </li>
          ))}
        </ol>
        {next && (
          <button
            type="button"
            className="btn primary block"
            disabled={busy !== null}
            onClick={() => patch(next.key, next.body, next.ok)}
          >
            {busy === next.key ? 'Menyimpan...' : next.label}
          </button>
        )}
        <button
          type="button"
          className="btn ghost small"
          style={{ alignSelf: 'flex-start' }}
          aria-expanded={otherStatus}
          aria-controls="status-other"
          onClick={() => setOtherStatus((v) => !v)}
        >
          {otherStatus ? 'Tutup pilihan status' : 'Pilih status lain'}
        </button>
        {otherStatus && (
          <div className="status-other" id="status-other" role="group" aria-label="Ganti status ke">
            {STATUSES.filter((st) => st !== job.status).map((st) => (
              <button
                key={st}
                type="button"
                className="btn small"
                disabled={busy !== null}
                onClick={async () => {
                  if (await patch('status', { status: st }, `Status jadi "${statusLabel[st]}".`)) setOtherStatus(false);
                }}
              >
                {statusLabel[st]}
              </button>
            ))}
          </div>
        )}
        {(saved || error) && (
          <p className={error ? 'form-error' : 'ok-note'} role={error ? 'alert' : 'status'}>
            {error ?? saved}
          </p>
        )}
      </section>

      <section className="card" aria-labelledby="deadline-h">
        <div className="card-head">
          <h2 id="deadline-h">Deadline</h2>
          {urgency === 'late' && <span className="tag late">Telat</span>}
          {urgency === 'today' && <span className="tag today">Hari ini</span>}
        </div>
        {job.deadline_date ? (
          <p className="big-date num">
            {dateLong(job.deadline_date)}
            {job.deadline_time ? `, ${job.deadline_time}` : ''}
          </p>
        ) : (
          <p className="muted">Belum ada. Deadline dihitung begitu raw footage masuk.</p>
        )}
        {source && <p className="small muted">{source}</p>}
        {!job.raw_received_at && job.status !== 'waiting_raw' && (
          <button
            type="button"
            className="btn"
            disabled={busy !== null}
            onClick={() => patch('raw', { raw_received_at: new Date().toISOString() }, 'Raw dicatat masuk sekarang.')}
          >
            {busy === 'raw' ? 'Menyimpan...' : 'Catat raw masuk sekarang'}
          </button>
        )}
        <button
          type="button"
          className="btn small"
          style={{ alignSelf: 'flex-start' }}
          aria-expanded={editDeadline}
          aria-controls="deadline-edit"
          onClick={() => setEditDeadline((v) => !v)}
        >
          {editDeadline ? 'Tutup' : 'Ubah deadline'}
        </button>
        {editDeadline && (
          <div className="sub-block" id="deadline-edit">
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
                onClick={async () => {
                  const ok = await patch(
                    'deadline',
                    { deadline_date: dDate, deadline_time: dTime || null },
                    'Deadline manual disimpan.',
                  );
                  if (ok) setEditDeadline(false);
                }}
              >
                {busy === 'deadline' ? 'Menyimpan...' : 'Pakai tanggal ini'}
              </button>
              {job.deadline_overridden && (
                <button
                  type="button"
                  className="btn ghost"
                  disabled={busy !== null}
                  onClick={async () => {
                    if (await patch('reset', { reset_deadline: true }, 'Balik ke deadline otomatis dari add-on.')) {
                      setEditDeadline(false);
                    }
                  }}
                >
                  {busy === 'reset' ? 'Menyimpan...' : 'Balik ke tanggal otomatis'}
                </button>
              )}
            </div>
            {!job.deadline_overridden && job.deadline_date && (
              <p className="small muted">Kalau diubah, tanggal ini dipakai terus sampai kamu balikin ke tanggal otomatis.</p>
            )}
          </div>
        )}
      </section>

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
