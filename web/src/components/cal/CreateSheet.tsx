import { useEffect, useState, type FormEvent } from 'react';
import { api, errorMessage, newKey } from '../../lib/api';
import { addonLabel, serviceLabel } from '../../lib/format';
import { deadlineLabel } from '../../lib/calendar';
import type { Addon, Customer, CustomerDetail, Job } from '../../lib/types';
import { useLoad } from '../../lib/useLoad';
import { usablePackages } from '../Forms';
import { Sheet } from '../Sheet';
import { ErrorBox, Loading } from '../States';

type Props = {
  date: string;
  time: string | null;
  onClose: () => void;
  onCreated: (job: Job) => void;
};

const ADDONS: Addon[] = ['regular', 'next_day', 'same_day', 'instant'];

export function CreateSheet({ date, time, onClose, onCreated }: Props) {
  // One key per opened sheet, reused on retry, so a double tap or retry never creates twice.
  const [key] = useState(newKey);
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [packageId, setPackageId] = useState('');
  const [addon, setAddon] = useState<Addon>('regular');
  const [title, setTitle] = useState('');
  const [dDate, setDDate] = useState(date);
  const [dTime, setDTime] = useState(time ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(query.trim()), 250);
    return () => window.clearTimeout(t);
  }, [query]);

  const customers = useLoad(
    () => (customer ? Promise.resolve([] as Customer[]) : api<Customer[]>(`/customers?q=${encodeURIComponent(debounced)}`)),
    [debounced, customer?.id],
  );
  const detail = useLoad(
    () => (customer ? api<CustomerDetail>(`/customers/${customer.id}`) : Promise.resolve(null)),
    [customer?.id],
  );
  const usable = usablePackages(detail.data?.packages ?? []);

  // Default to the customer's first package with videos left, else a single paid video.
  useEffect(() => {
    if (detail.data) setPackageId(usablePackages(detail.data.packages)[0]?.id ?? '');
  }, [detail.data]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    if (!customer) {
      setError('Pilih pelanggan dulu.');
      return;
    }
    setPending(true);
    setError(null);
    try {
      const job = await api<Job>('/jobs', {
        method: 'POST',
        idempotencyKey: key,
        body: {
          customer_id: customer.id,
          package_id: packageId || undefined,
          title: title.trim(),
          addon,
          deadline_date: dDate,
          deadline_time: dTime || undefined,
        },
      });
      onCreated(job);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }

  const results = (customers.data ?? []).slice(0, 6);

  return (
    <Sheet title="Catat video" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <p className="ok-note">Deadline: {deadlineLabel(dDate, dTime || null)}. Dicatat sebagai deadline manual.</p>

        {customer ? (
          <div className="picked">
            <div className="grow">
              <div className="picked-label">Pelanggan</div>
              <div className="picked-name ellipsis">{customer.name}</div>
            </div>
            <button type="button" className="btn small" onClick={() => setCustomer(null)}>
              Ganti
            </button>
          </div>
        ) : (
          <div className="field">
            <label htmlFor="cs-q">
              <span>Pelanggan</span>
            </label>
            <input
              id="cs-q"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Cari nama pelanggan"
              autoComplete="off"
            />
            {customers.loading && <Loading label="Nyari pelanggan..." />}
            {customers.error && <ErrorBox message={customers.error} onRetry={customers.reload} />}
            {!customers.loading && !customers.error && results.length === 0 && (
              <p className="muted small">
                {debounced ? `Gak ada pelanggan dengan nama "${debounced}".` : 'Belum ada pelanggan. Tambah dulu di menu Pelanggan.'}
              </p>
            )}
            {results.length > 0 && (
              <ul className="list" aria-label="Hasil pencarian pelanggan">
                {results.map((c) => (
                  <li key={c.id}>
                    <button type="button" className="list-link" onClick={() => { setCustomer(c); setError(null); }}>
                      <span className="grow ellipsis">{c.name}</span>
                      <span className="muted small num">{c.videos_left > 0 ? `sisa ${c.videos_left} video` : 'tanpa paket'}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {customer && (
          <label className="field">
            <span>Ambil dari</span>
            {detail.loading ? (
              <Loading label="Ngambil paket..." />
            ) : detail.error ? (
              <ErrorBox message={detail.error} onRetry={detail.reload} />
            ) : (
              <select value={packageId} onChange={(e) => setPackageId(e.target.value)}>
                {usable.map((p) => (
                  <option key={p.id} value={p.id}>
                    {serviceLabel[p.service]}, sisa {p.videos_left}
                  </option>
                ))}
                <option value="">Tanpa paket (bayar per video)</option>
              </select>
            )}
          </label>
        )}

        <label className="field">
          <span>Add-on</span>
          <select value={addon} onChange={(e) => setAddon(e.target.value as Addon)}>
            {ADDONS.map((a) => (
              <option key={a} value={a}>
                {addonLabel[a]}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span>
            Judul video <span className="hint">(opsional)</span>
          </span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Misal: Reels promo Desember" />
        </label>

        <div className="field-row">
          <label className="field">
            <span>Tanggal</span>
            <input type="date" value={dDate} onChange={(e) => setDDate(e.target.value)} required />
          </label>
          <label className="field">
            <span>
              Jam <span className="hint">(opsional)</span>
            </span>
            <input type="time" value={dTime} onChange={(e) => setDTime(e.target.value)} />
          </label>
        </div>

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn primary block" disabled={pending}>
          {pending ? 'Menyimpan...' : 'Simpan video'}
        </button>
      </form>
    </Sheet>
  );
}
