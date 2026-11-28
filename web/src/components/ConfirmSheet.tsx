import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, errorMessage, newKey } from '../lib/api';
import {
  addonLabel, draftKindLabel, isoToLocalInput, jobTitle, localInputToIso, nowLocalInput, rupiah,
  serviceLabel, statusLabel, todayYmd,
} from '../lib/format';
import type {
  Addon, ConfirmBody, ConfirmJob, ConfirmResult, Customer, CustomerDetail, Draft, Service,
} from '../lib/types';
import { useLoad } from '../lib/useLoad';
import { usablePackages } from './Forms';
import { Chat } from './Chat';
import { Sheet } from './Sheet';

type JobDraft = {
  packageChoice: string; // '' = tanpa paket, 'new' = paket baru di konfirmasi ini, else package id
  title: string;
  addon: Addon;
  addonPrice: string;
  rawIn: boolean;
  rawAt: string;
  // A deadline the customer asked for in the chat; sent as a manual deadline so weekends are allowed.
  useChatDeadline: boolean;
  dDate: string;
  dTime: string;
};

const ADDONS: Addon[] = ['regular', 'next_day', 'same_day', 'instant'];

function lastMediaTime(d: Draft): string {
  const withMedia = [...d.messages].reverse().find((m) => m.media && m.direction === 'in');
  const last = withMedia ?? d.messages[d.messages.length - 1];
  return last ? isoToLocalInput(last.sent_at) : nowLocalInput();
}

function firstImageId(d: Draft): string {
  return d.messages.find((m) => m.media?.kind === 'image' && m.media.id)?.media?.id ?? '';
}

const toInt = (v: string) => (v.trim() === '' ? undefined : Math.round(Number(v)));

export function ConfirmSheet({ draft, onClose, onDone }: { draft: Draft; onClose: () => void; onDone: () => void }) {
  const ex = draft.extracted;
  // One key per sheet open: a double tap or a retry after a dropped connection returns the
  // first result instead of creating the order twice.
  const [key] = useState(newKey);

  const customers = useLoad(() => api<Customer[]>('/customers?q='), []);
  const [customerId, setCustomerId] = useState<string>(draft.customer.id ?? '');
  const [newName, setNewName] = useState(draft.customer.name ?? '');
  const [newWa, setNewWa] = useState(draft.customer.wa_number ?? '');

  // If the model did not link a customer but the number matches one, pick it.
  useEffect(() => {
    if (customerId || !draft.customer.wa_number || !customers.data) return;
    const digits = draft.customer.wa_number.replace(/\D/g, '');
    const hit = customers.data.find((c) => c.wa_number && c.wa_number.replace(/\D/g, '') === digits);
    if (hit) setCustomerId(hit.id);
  }, [customers.data, customerId, draft.customer.wa_number]);

  const detail = useLoad(
    () => (customerId ? api<CustomerDetail>(`/customers/${customerId}`) : Promise.resolve(null)),
    [customerId],
  );
  // Saving before the customer's packages arrive would put new videos on a single package instead of their open one.
  const loadingPackages = !!customerId && !detail.data && !detail.error;
  const packages = detail.data?.packages ?? [];
  const usable = usablePackages(packages);
  const openJobs = (detail.data?.jobs ?? []).filter((j) => j.status !== 'delivered');

  const isPkgService = ex.service === 'pkg10' || ex.service === 'pkg20';
  // A payment from someone with no customer record usually pays for the package the chat names.
  const [withPackage, setWithPackage] = useState(
    isPkgService && (draft.kind === 'order' || (draft.kind === 'payment' && !draft.customer.id)),
  );
  const [service, setService] = useState<Service>(isPkgService ? (ex.service as Service) : 'pkg10');
  const [pkgPrice, setPkgPrice] = useState('');

  const initialJobCount =
    draft.kind === 'order'
      ? ex.addon || ex.service === 'single' || (!isPkgService && ex.video_count)
        ? Math.max(1, ex.video_count ?? 1)
        : 0
      : 0;
  const makeJob = (): JobDraft => ({
    // Without a new package, a video draws from the customer's open package before falling back to a single.
    packageChoice: withPackage ? 'new' : (usable[0]?.id ?? ''),
    title: '',
    addon: ex.addon ?? 'regular',
    addonPrice: '',
    rawIn: false,
    rawAt: lastMediaTime(draft),
    useChatDeadline: !!ex.requested_deadline_date,
    dDate: ex.requested_deadline_date ?? '',
    dTime: ex.requested_deadline_time ?? '',
  });
  const [jobs, setJobs] = useState<JobDraft[]>(() => Array.from({ length: Math.min(initialJobCount, 20) }, makeJob));

  // Once the customer's packages load, point jobs without a choice at an open package.
  useEffect(() => {
    if (!detail.data || withPackage || usable.length === 0) return;
    setJobs((cur) => cur.map((j) => (j.packageChoice === '' ? { ...j, packageChoice: usable[0].id } : j)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.data]);

  // Raw footage: either for a video already on file, or a new video.
  const [rawFor, setRawFor] = useState<string>(draft.kind === 'raw' ? ex.refers_to_job_id ?? '' : '');
  const [rawAt, setRawAt] = useState(lastMediaTime(draft));
  useEffect(() => {
    if (draft.kind !== 'raw' || rawFor || !detail.data) return;
    const waiting = openJobs.find((j) => j.status === 'waiting_raw');
    if (waiting) setRawFor(waiting.id);
    else if (jobs.length === 0) setJobs([{ ...makeJob(), rawIn: true }]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.data]);

  const [withPayment, setWithPayment] = useState(draft.kind === 'payment' || (draft.kind === 'order' && ex.payment_amount != null));
  const [payTarget, setPayTarget] = useState<string>('');
  const [payAmount, setPayAmount] = useState(ex.payment_amount != null ? String(ex.payment_amount) : '');
  const [payOn, setPayOn] = useState(ex.payment_date ?? todayYmd());
  const [payMethod, setPayMethod] = useState(ex.payment_bank ?? '');
  const mediaId = firstImageId(draft);

  const [withRevision, setWithRevision] = useState(draft.kind === 'revision');
  const [revJob, setRevJob] = useState(ex.refers_to_job_id ?? '');
  const [revNote, setRevNote] = useState(ex.revision_note ?? '');
  useEffect(() => {
    if (!revJob && openJobs[0]) setRevJob(openJobs[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.data]);

  const payTargets = useMemo(() => {
    const t: { value: string; label: string }[] = [];
    if (withPackage) t.push({ value: 'new', label: `${serviceLabel[service]} (baru)` });
    for (const p of packages) {
      t.push({ value: `p:${p.id}`, label: `${serviceLabel[p.service]}${p.due > 0 ? `, kurang ${rupiah(p.due)}` : ', lunas'}` });
    }
    jobs.forEach((j, i) => t.push({ value: `j:${i}`, label: `Video baru ${i + 1}: add-on ${addonLabel[j.addon]}` }));
    return t;
  }, [withPackage, service, packages, jobs]);

  useEffect(() => {
    if (payTargets.length === 0) return;
    if (!payTargets.some((t) => t.value === payTarget)) {
      const due = payTargets.find((t) => t.value === 'new') ?? payTargets.find((t) => t.label.includes('kurang')) ?? payTargets[0];
      setPayTarget(due.value);
    }
  }, [payTargets, payTarget]);

  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function updateJob(i: number, patch: Partial<JobDraft>) {
    setJobs((cur) => cur.map((j, k) => (k === i ? { ...j, ...patch } : j)));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setError(null);

    if (!customerId && !newName.trim()) {
      setError('Isi nama pelanggan, atau pilih pelanggan yang udah ada.');
      return;
    }
    const rawExisting = draft.kind === 'raw' && rawFor !== '';
    if (!withPackage && jobs.length === 0 && !withPayment && !withRevision && !rawExisting) {
      setError('Pilih minimal satu yang mau dicatat. Kalau chat ini bukan apa-apa, tekan Abaikan.');
      return;
    }
    if (withPayment && !toInt(payAmount)) {
      setError('Isi jumlah pembayaran.');
      return;
    }

    const body: ConfirmBody = {
      customer: customerId ? { id: customerId } : { name: newName.trim(), wa_number: newWa.trim() || undefined },
    };
    if (withPackage) body.package = { service, price: toInt(pkgPrice) };
    if (jobs.length) {
      body.jobs = jobs.map<ConfirmJob>((j) => ({
        package_id: j.packageChoice || undefined,
        title: j.title.trim() || undefined,
        addon: j.addon,
        addon_price: toInt(j.addonPrice),
        raw_received_at: j.rawIn ? localInputToIso(j.rawAt) : undefined,
        deadline_date: j.useChatDeadline && j.dDate ? j.dDate : undefined,
        deadline_time: j.useChatDeadline && j.dDate && j.dTime ? j.dTime : undefined,
      }));
    }
    if (withPayment) {
      body.payment = {
        amount: toInt(payAmount)!,
        paid_on: payOn,
        method: payMethod.trim() || undefined,
        media_id: mediaId || undefined,
        package_id: payTarget === 'new' ? 'new' : payTarget.startsWith('p:') ? payTarget.slice(2) : undefined,
        job_index: payTarget.startsWith('j:') ? Number(payTarget.slice(2)) : undefined,
      };
    }
    if (withRevision && revJob) {
      body.job_note = { job_id: revJob, note: revNote.trim() || 'Revisi', status: 'revision' };
    } else if (rawExisting) {
      body.job_note = { job_id: rawFor, note: 'Raw footage masuk', status: 'editing' };
    }

    setPending(true);
    try {
      await api<ConfirmResult>(`/drafts/${draft.id}/confirm`, { method: 'POST', idempotencyKey: key, body });
      // The confirm body has no field for a raw timestamp on an existing video, so it is set
      // right after. Setting the same timestamp twice is harmless.
      if (rawExisting && !(withRevision && revJob)) {
        await api(`/jobs/${rawFor}`, { method: 'PATCH', body: { raw_received_at: localInputToIso(rawAt) } });
      }
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <Sheet title={`Cek draft: ${draftKindLabel[draft.kind]}`} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <p>{draft.summary}</p>
        {draft.duplicate_hint && <p className="notice">{draft.duplicate_hint}</p>}
        {ex.requested_deadline_text && (
          <p className="small muted">Pelanggan minta: "{ex.requested_deadline_text}"</p>
        )}
        {draft.messages.length > 0 && <Chat messages={draft.messages} initial={3} />}

        <div className="sub-block">
          <h3>Pelanggan</h3>
          <label className="field">
            <span>Siapa</span>
            <select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
              <option value="">Pelanggan baru</option>
              {(customers.data ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.wa_number ? ` (${c.wa_number})` : ''}
                </option>
              ))}
            </select>
          </label>
          {!customerId && (
            <div className="field-row">
              <label className="field">
                <span>Nama</span>
                <input value={newName} onChange={(e) => setNewName(e.target.value)} required />
              </label>
              <label className="field">
                <span>
                  Nomor WA <span className="hint">(opsional)</span>
                </span>
                <input inputMode="tel" value={newWa} onChange={(e) => setNewWa(e.target.value)} placeholder="62812..." />
              </label>
            </div>
          )}
          {customerId && detail.data && (
            <p className="small muted">
              Sisa {detail.data.customer.videos_left} video di paket aktif
              {detail.data.customer.due > 0 ? `, kurang bayar ${rupiah(detail.data.customer.due)}` : ''}.
            </p>
          )}
        </div>

        <div className="sub-block">
          <label className="check">
            <input
              type="checkbox"
              checked={withPackage}
              onChange={(e) => {
                setWithPackage(e.target.checked);
                if (!e.target.checked) setJobs((cur) => cur.map((j) => (j.packageChoice === 'new' ? { ...j, packageChoice: usable[0]?.id ?? '' } : j)));
              }}
            />
            Jual paket baru
          </label>
          {withPackage && (
            <div className="field-row">
              <label className="field">
                <span>Paket</span>
                <select value={service} onChange={(e) => setService(e.target.value as Service)}>
                  <option value="pkg10">{serviceLabel.pkg10}</option>
                  <option value="pkg20">{serviceLabel.pkg20}</option>
                </select>
              </label>
              <label className="field">
                <span>
                  Harga <span className="hint">(kosong = harga di Atur)</span>
                </span>
                <input type="number" inputMode="numeric" min={0} value={pkgPrice} onChange={(e) => setPkgPrice(e.target.value)} />
              </label>
            </div>
          )}
        </div>

        {draft.kind === 'raw' && openJobs.length > 0 && (
          <div className="sub-block">
            <h3>Raw footage ini buat</h3>
            <label className="field">
              <span>Video</span>
              <select value={rawFor} onChange={(e) => setRawFor(e.target.value)}>
                {openJobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {jobTitle(j)}, {statusLabel[j.status]}
                  </option>
                ))}
                <option value="">Video baru (isi di bawah)</option>
              </select>
            </label>
            {rawFor && (
              <label className="field">
                <span>Raw masuk jam</span>
                <input type="datetime-local" value={rawAt} onChange={(e) => setRawAt(e.target.value)} required />
              </label>
            )}
          </div>
        )}

        <div className="sub-block">
          <div className="card-head">
            <h3>Video baru</h3>
            <button
              type="button"
              className="btn small"
              onClick={() => setJobs((cur) => [...cur, { ...makeJob(), packageChoice: withPackage ? 'new' : usable[0]?.id ?? '' }])}
            >
              Tambah video
            </button>
          </div>
          {jobs.length === 0 && <p className="small muted">Gak ada video baru dari chat ini.</p>}
          {jobs.map((j, i) => (
            <div key={i} className="form" style={{ gap: 10, paddingTop: i ? 12 : 0, borderTop: i ? '1px solid var(--line)' : undefined }}>
              <div className="card-head">
                <span style={{ fontWeight: 600 }}>Video {i + 1}</span>
                <button type="button" className="btn ghost small" onClick={() => setJobs((cur) => cur.filter((_, k) => k !== i))}>
                  Hapus
                </button>
              </div>
              <label className="field">
                <span>
                  Judul <span className="hint">(opsional)</span>
                </span>
                <input value={j.title} onChange={(e) => updateJob(i, { title: e.target.value })} />
              </label>
              <div className="field-row">
                <label className="field">
                  <span>Ambil dari</span>
                  <select value={j.packageChoice} onChange={(e) => updateJob(i, { packageChoice: e.target.value })}>
                    {withPackage && <option value="new">{serviceLabel[service]} (baru)</option>}
                    {usable.map((p) => (
                      <option key={p.id} value={p.id}>
                        {serviceLabel[p.service]}, sisa {p.videos_left}
                      </option>
                    ))}
                    <option value="">Tanpa paket (1 video)</option>
                  </select>
                </label>
                <label className="field">
                  <span>Add-on</span>
                  <select value={j.addon} onChange={(e) => updateJob(i, { addon: e.target.value as Addon })}>
                    {ADDONS.map((a) => (
                      <option key={a} value={a}>
                        {addonLabel[a]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="field">
                <span>
                  Harga add-on <span className="hint">(kosong = harga di Atur)</span>
                </span>
                <input type="number" inputMode="numeric" min={0} value={j.addonPrice} onChange={(e) => updateJob(i, { addonPrice: e.target.value })} />
              </label>
              <label className="check">
                <input type="checkbox" checked={j.rawIn} onChange={(e) => updateJob(i, { rawIn: e.target.checked })} />
                Raw udah masuk
              </label>
              {j.rawIn && (
                <label className="field">
                  <span>Raw masuk jam</span>
                  <input type="datetime-local" value={j.rawAt} onChange={(e) => updateJob(i, { rawAt: e.target.value })} required />
                </label>
              )}
              <label className="check">
                <input
                  type="checkbox"
                  checked={j.useChatDeadline}
                  onChange={(e) => updateJob(i, { useChatDeadline: e.target.checked })}
                />
                {ex.requested_deadline_date ? 'Pakai deadline yang diminta di chat' : 'Atur deadline sendiri'}
              </label>
              {j.useChatDeadline && (
                <>
                  <div className="field-row">
                    <label className="field">
                      <span>Tanggal deadline</span>
                      <input type="date" value={j.dDate} onChange={(e) => updateJob(i, { dDate: e.target.value })} required />
                    </label>
                    <label className="field">
                      <span>
                        Jam <span className="hint">(opsional)</span>
                      </span>
                      <input type="time" value={j.dTime} onChange={(e) => updateJob(i, { dTime: e.target.value })} />
                    </label>
                  </div>
                  <p className="small muted">
                    Deadline ini dipakai apa adanya, termasuk Sabtu dan Minggu. Tanpa centang ini, deadline dihitung dari
                    add-on setelah raw masuk.
                  </p>
                </>
              )}
            </div>
          ))}
        </div>

        <div className="sub-block">
          <label className="check">
            <input type="checkbox" checked={withPayment} onChange={(e) => setWithPayment(e.target.checked)} />
            Catat pembayaran
          </label>
          {withPayment && (
            <>
              {payTargets.length === 0 ? (
                <p className="form-error">Belum ada paket atau video buat pembayaran ini. Centang "Jual paket baru" atau tambah video.</p>
              ) : (
                <label className="field">
                  <span>Untuk</span>
                  <select value={payTarget} onChange={(e) => setPayTarget(e.target.value)}>
                    {payTargets.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className="field-row">
                <label className="field">
                  <span>Jumlah (Rp)</span>
                  <input type="number" inputMode="numeric" min={1} value={payAmount} onChange={(e) => setPayAmount(e.target.value)} />
                </label>
                <label className="field">
                  <span>Tanggal bayar</span>
                  <input type="date" value={payOn} onChange={(e) => setPayOn(e.target.value)} />
                </label>
              </div>
              <label className="field">
                <span>
                  Metode <span className="hint">(opsional)</span>
                </span>
                <input value={payMethod} onChange={(e) => setPayMethod(e.target.value)} placeholder="Misal: transfer BCA" />
              </label>
              {mediaId && <p className="small muted">Screenshot dari chat ikut disimpan sebagai bukti.</p>}
            </>
          )}
        </div>

        <div className="sub-block">
          <label className="check">
            <input type="checkbox" checked={withRevision} onChange={(e) => setWithRevision(e.target.checked)} />
            Catatan revisi
          </label>
          {withRevision &&
            (openJobs.length === 0 ? (
              <p className="small muted">Pelanggan ini belum punya video berjalan.</p>
            ) : (
              <>
                <label className="field">
                  <span>Video</span>
                  <select value={revJob} onChange={(e) => setRevJob(e.target.value)}>
                    {openJobs.map((j) => (
                      <option key={j.id} value={j.id}>
                        {jobTitle(j)}, {statusLabel[j.status]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Catatan</span>
                  <textarea value={revNote} onChange={(e) => setRevNote(e.target.value)} />
                </label>
              </>
            ))}
        </div>

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn primary block" disabled={pending || loadingPackages}>
          {pending ? 'Menyimpan...' : loadingPackages ? 'Ngambil paket pelanggan...' : 'Simpan semua'}
        </button>
      </form>
    </Sheet>
  );
}
