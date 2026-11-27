import { useState, type FormEvent, type ReactNode } from 'react';
import { api, errorMessage, newKey } from '../lib/api';
import {
  addonLabel, jobTitle, localInputToIso, nowLocalInput, rupiah, serviceLabel, todayYmd,
} from '../lib/format';
import type { Addon, Customer, Job, Package, Payment, Service, Settings } from '../lib/types';
import { useLoad } from '../lib/useLoad';

// Shared submit plumbing: one idempotency key per form open, a pending flag that disables the
// button, and the API's own error message shown as is.
function useSubmit<T>(run: (key: string) => Promise<T>, onDone: (r: T) => void) {
  const [key] = useState(newKey);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      onDone(await run(key));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }
  return { submit, pending, error };
}

function useSettings() {
  return useLoad(() => api<Settings>('/settings'), []);
}

function Submit({ pending, label, error }: { pending: boolean; label: string; error: string | null }) {
  return (
    <>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn primary block" disabled={pending}>
        {pending ? 'Menyimpan...' : label}
      </button>
    </>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>
        {label} {hint && <span className="hint">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

const toInt = (v: string) => (v.trim() === '' ? undefined : Math.round(Number(v)));

export function CustomerForm({ customer, onDone }: { customer?: Customer; onDone: (c: Customer) => void }) {
  const [name, setName] = useState(customer?.name ?? '');
  const [wa, setWa] = useState(customer?.wa_number ?? '');
  const [notes, setNotes] = useState(customer?.notes ?? '');
  const { submit, pending, error } = useSubmit(
    (key) => {
      const body = { name: name.trim(), wa_number: wa.trim() || undefined, notes };
      return customer
        ? api<Customer>(`/customers/${customer.id}`, { method: 'PATCH', body })
        : api<Customer>('/customers', { method: 'POST', body, idempotencyKey: key });
    },
    onDone,
  );
  return (
    <form className="form" onSubmit={submit}>
      <Field label="Nama">
        <input required value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
      </Field>
      <Field label="Nomor WhatsApp" hint="(opsional, format 62...)">
        <input inputMode="tel" value={wa} onChange={(e) => setWa(e.target.value)} placeholder="62812..." />
      </Field>
      <Field label="Catatan" hint="(opsional)">
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <Submit pending={pending} error={error} label={customer ? 'Simpan perubahan' : 'Simpan pelanggan'} />
    </form>
  );
}

export function PackageForm({ customerId, onDone }: { customerId: string; onDone: (p: Package) => void }) {
  const settings = useSettings();
  const [service, setService] = useState<Service>('pkg10');
  const [price, setPrice] = useState('');
  const [startsOn, setStartsOn] = useState('');
  const [notes, setNotes] = useState('');
  const { submit, pending, error } = useSubmit(
    (key) =>
      api<Package>('/packages', {
        method: 'POST',
        idempotencyKey: key,
        body: { customer_id: customerId, service, price: toInt(price), starts_on: startsOn || undefined, notes },
      }),
    onDone,
  );
  const defaultPrice = settings.data?.prices[service];
  return (
    <form className="form" onSubmit={submit}>
      <Field label="Layanan">
        <select value={service} onChange={(e) => setService(e.target.value as Service)}>
          {(['pkg10', 'pkg20', 'single'] as Service[]).map((s) => (
            <option key={s} value={s}>
              {serviceLabel[s]}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Harga" hint={defaultPrice !== undefined ? `(kosongkan untuk ${rupiah(defaultPrice)})` : '(kosongkan untuk harga di Atur)'}>
        <input type="number" inputMode="numeric" min={0} value={price} onChange={(e) => setPrice(e.target.value)} />
      </Field>
      {service !== 'single' && (
        <Field label="Mulai berlaku" hint="(kosongkan: mulai dari tanggal bayar pertama)">
          <input type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
        </Field>
      )}
      <Field label="Catatan" hint="(opsional)">
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <Submit pending={pending} error={error} label="Simpan paket" />
    </form>
  );
}

export function usablePackages(packages: Package[]) {
  return packages.filter((p) => !p.expired && p.videos_left > 0 && p.service !== 'single');
}

export function JobForm({
  customerId, packages, onDone,
}: { customerId: string; packages: Package[]; onDone: (j: Job) => void }) {
  const settings = useSettings();
  const usable = usablePackages(packages);
  const [title, setTitle] = useState('');
  const [packageId, setPackageId] = useState(usable[0]?.id ?? '');
  const [addon, setAddon] = useState<Addon>('regular');
  const [addonPrice, setAddonPrice] = useState('');
  const [rawIn, setRawIn] = useState(false);
  const [rawAt, setRawAt] = useState(nowLocalInput);
  const [manual, setManual] = useState(false);
  const [deadlineDate, setDeadlineDate] = useState(todayYmd);
  const [deadlineTime, setDeadlineTime] = useState('');
  const [notes, setNotes] = useState('');
  const { submit, pending, error } = useSubmit(
    (key) =>
      api<Job>('/jobs', {
        method: 'POST',
        idempotencyKey: key,
        body: {
          customer_id: customerId,
          package_id: packageId || undefined,
          title: title.trim(),
          addon,
          addon_price: toInt(addonPrice),
          raw_received_at: rawIn ? localInputToIso(rawAt) : undefined,
          deadline_date: manual ? deadlineDate : undefined,
          deadline_time: manual && deadlineTime ? deadlineTime : undefined,
          notes,
        },
      }),
    onDone,
  );
  const addonDefault = settings.data?.prices[addon];
  return (
    <form className="form" onSubmit={submit}>
      <Field label="Judul video" hint="(opsional)">
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Misal: Reels promo Desember" />
      </Field>
      <Field label="Ambil dari">
        <select value={packageId} onChange={(e) => setPackageId(e.target.value)}>
          {usable.map((p) => (
            <option key={p.id} value={p.id}>
              {serviceLabel[p.service]}, sisa {p.videos_left}
            </option>
          ))}
          <option value="">Tanpa paket (bayar per video)</option>
        </select>
      </Field>
      <div className="field-row">
        <Field label="Add-on">
          <select value={addon} onChange={(e) => setAddon(e.target.value as Addon)}>
            {(['regular', 'next_day', 'same_day', 'instant'] as Addon[]).map((a) => (
              <option key={a} value={a}>
                {addonLabel[a]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Harga add-on" hint={addonDefault !== undefined ? `(${rupiah(addonDefault)})` : undefined}>
          <input type="number" inputMode="numeric" min={0} value={addonPrice} onChange={(e) => setAddonPrice(e.target.value)} placeholder="Default" />
        </Field>
      </div>
      <label className="check">
        <input type="checkbox" checked={rawIn} onChange={(e) => setRawIn(e.target.checked)} />
        Raw footage udah masuk
      </label>
      {rawIn && (
        <Field label="Raw masuk jam">
          <input type="datetime-local" value={rawAt} onChange={(e) => setRawAt(e.target.value)} required />
        </Field>
      )}
      <label className="check">
        <input type="checkbox" checked={manual} onChange={(e) => setManual(e.target.checked)} />
        Atur deadline sendiri
      </label>
      {manual ? (
        <div className="field-row">
          <Field label="Tanggal">
            <input type="date" value={deadlineDate} onChange={(e) => setDeadlineDate(e.target.value)} required />
          </Field>
          <Field label="Jam" hint="(opsional)">
            <input type="time" value={deadlineTime} onChange={(e) => setDeadlineTime(e.target.value)} />
          </Field>
        </div>
      ) : (
        <p className="ok-note">Deadline dihitung otomatis dari add-on begitu raw masuk.</p>
      )}
      <Field label="Catatan" hint="(opsional)">
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <Submit pending={pending} error={error} label="Simpan video" />
    </form>
  );
}

type Target = `p:${string}` | `j:${string}`;

export function PaymentForm({
  customerId, packages, jobs, preset, onDone,
}: {
  customerId: string; packages: Package[]; jobs: Job[]; preset?: Target; onDone: (p: Payment) => void;
}) {
  const addonJobs = jobs.filter((j) => j.addon_price > 0);
  const firstDue: Target | undefined =
    preset ??
    (packages.find((p) => p.due > 0) ? `p:${packages.find((p) => p.due > 0)!.id}` : undefined) ??
    (addonJobs.find((j) => j.addon_price > j.addon_paid) ? `j:${addonJobs.find((j) => j.addon_price > j.addon_paid)!.id}` : undefined);
  const [target, setTarget] = useState<string>(firstDue ?? (packages[0] ? `p:${packages[0].id}` : addonJobs[0] ? `j:${addonJobs[0].id}` : ''));
  const dueOf = (t: string) => {
    if (t.startsWith('p:')) return packages.find((p) => p.id === t.slice(2))?.due ?? 0;
    const j = jobs.find((x) => x.id === t.slice(2));
    return j ? Math.max(0, j.addon_price - j.addon_paid) : 0;
  };
  const [amount, setAmount] = useState(() => String(dueOf(target) || ''));
  const [paidOn, setPaidOn] = useState(todayYmd);
  const [method, setMethod] = useState('');
  const [notes, setNotes] = useState('');
  const { submit, pending, error } = useSubmit(
    (key) =>
      api<Payment>('/payments', {
        method: 'POST',
        idempotencyKey: key,
        body: {
          customer_id: customerId,
          package_id: target.startsWith('p:') ? target.slice(2) : undefined,
          job_id: target.startsWith('j:') ? target.slice(2) : undefined,
          amount: toInt(amount) ?? 0,
          paid_on: paidOn,
          method: method.trim(),
          notes,
        },
      }),
    onDone,
  );

  if (!target) {
    return <p className="muted">Belum ada paket atau add-on yang bisa dibayar. Tambah paket atau video dulu.</p>;
  }

  return (
    <form className="form" onSubmit={submit}>
      <Field label="Untuk">
        <select
          value={target}
          onChange={(e) => {
            setTarget(e.target.value);
            const due = dueOf(e.target.value);
            setAmount(due ? String(due) : '');
          }}
        >
          {packages.map((p) => (
            <option key={p.id} value={`p:${p.id}`}>
              {serviceLabel[p.service]}{p.due > 0 ? `, kurang ${rupiah(p.due)}` : ', lunas'}
            </option>
          ))}
          {addonJobs.map((j) => (
            <option key={j.id} value={`j:${j.id}`}>
              Add-on {addonLabel[j.addon]}: {jobTitle(j)}
              {j.addon_price > j.addon_paid ? `, kurang ${rupiah(j.addon_price - j.addon_paid)}` : ', lunas'}
            </option>
          ))}
        </select>
      </Field>
      <div className="field-row">
        <Field label="Jumlah (Rp)">
          <input type="number" inputMode="numeric" min={1} required value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label="Tanggal bayar">
          <input type="date" required value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
        </Field>
      </div>
      <Field label="Metode" hint="(opsional)">
        <input value={method} onChange={(e) => setMethod(e.target.value)} placeholder="Misal: transfer BCA" />
      </Field>
      <Field label="Catatan" hint="(opsional)">
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <Submit pending={pending} error={error} label="Simpan pembayaran" />
    </form>
  );
}
