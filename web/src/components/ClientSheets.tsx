import { useState, type FormEvent, type ReactNode } from 'react';
import { api, errorMessage, newKey } from '../lib/api';
import { activeOf, addonChoices, addonLabelOn, priceEntry, type Preview } from '../lib/clients';
import { rupiah, todayYmd } from '../lib/format';
import type { ClientEntry, ClientNote, MonthlyClient, Rate, RateKind } from '../lib/types';
import { ClientNoteCard } from './ClientNoteCard';
import { Sheet } from './Sheet';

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

function FormError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p className="form-error" role="alert">
      {error}
    </p>
  );
}

// One submit at a time, the API's own message on failure.
function useBusy() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(fn: () => Promise<void>) {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPending(false);
    }
  }
  return { pending, error, run };
}

export function PricePreview({ preview }: { preview: Preview }) {
  if (preview.error) return <p className="form-error">{preview.error}</p>;
  return (
    <div className="price-preview" aria-live="polite">
      {preview.lines.map((l) => (
        <div className="row" key={l.code}>
          <span>{l.label}</span>
          <span className="num">{rupiah(l.amount)}</span>
        </div>
      ))}
      <div className="row sum">
        <span>Harga item ini</span>
        <span className="num">{rupiah(preview.total)}</span>
      </div>
    </div>
  );
}

// Addon checkboxes; SDE says "Weekend SDE" with that price when the date is a Saturday or Sunday.
export function AddonChecks({
  rates, date, value, onChange, disabled,
}: { rates: Rate[]; date: string; value: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  const choices = addonChoices(rates);
  if (choices.length === 0) return <p className="small muted">Belum ada tambahan aktif di price list.</p>;
  const has = (code: string) => value.includes(code) || (code === 'sde' && value.includes('weekend_sde'));
  return (
    <fieldset className="checks" style={{ border: 0, padding: 0, margin: 0 }}>
      <legend className="small" style={{ fontWeight: 600, padding: 0, marginBottom: 2 }}>
        Tambahan
      </legend>
      {choices.map((r) => {
        const shown = addonLabelOn(r, date, rates);
        return (
          <label className="check" key={r.code}>
            <input
              type="checkbox"
              checked={has(r.code)}
              disabled={disabled}
              onChange={(e) =>
                onChange(
                  e.target.checked
                    ? [...value.filter((c) => c !== r.code), r.code]
                    : value.filter((c) => c !== r.code && !(r.code === 'sde' && c === 'weekend_sde')),
                )
              }
            />
            {shown.label}
            <span className="num">+{rupiah(shown.amount)}</span>
          </label>
        );
      })}
    </fieldset>
  );
}

export function EntrySheet({
  clientId, rates, onClose, onSaved,
}: { clientId: string; rates: Rate[]; onClose: () => void; onSaved: (e: ClientEntry) => void }) {
  const bases = activeOf(rates, 'base');
  const [key] = useState(newKey);
  const [date, setDate] = useState(todayYmd);
  const [base, setBase] = useState(bases[0]?.code ?? '');
  const [addons, setAddons] = useState<string[]>([]);
  const [desc, setDesc] = useState('');
  const { pending, error, run } = useBusy();
  const preview = priceEntry(date, base, addons, rates);

  function submit(e: FormEvent) {
    e.preventDefault();
    run(async () => {
      const saved = await api<ClientEntry>(`/clients/${clientId}/entries`, {
        method: 'POST',
        idempotencyKey: key,
        body: { entry_date: date, base_code: base, addon_codes: addons, description: desc.trim() },
      });
      onSaved(saved);
    });
  }

  return (
    <Sheet title="Tambah item" onClose={onClose}>
      {bases.length === 0 ? (
        <p className="muted">Price list klien ini belum punya jenis video atau event yang aktif. Isi dulu lewat tombol Price list.</p>
      ) : (
        <form className="form" onSubmit={submit}>
          <Field label="Tanggal">
            <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Jenis">
            <select value={base} onChange={(e) => setBase(e.target.value)}>
              {bases.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.label}, {rupiah(r.amount)}
                </option>
              ))}
            </select>
          </Field>
          <AddonChecks rates={rates} date={date} value={addons} onChange={setAddons} />
          <Field label="Keterangan" hint="(opsional, muncul di invoice)">
            <input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Misal: review skincare" />
          </Field>
          <PricePreview preview={preview} />
          <FormError error={error} />
          <button type="submit" className="btn primary block" disabled={pending || !!preview.error}>
            {pending ? 'Menyimpan...' : 'Simpan item'}
          </button>
        </form>
      )}
    </Sheet>
  );
}

export function DailySheet({
  clientId, rates, onClose, onSaved,
}: { clientId: string; rates: Rate[]; onClose: () => void; onSaved: () => void }) {
  const daily = activeOf(rates, 'daily');
  const [date, setDate] = useState(todayYmd);
  const [code, setCode] = useState(daily[0]?.code ?? '');
  const { pending, error, run } = useBusy();

  function submit(e: FormEvent) {
    e.preventDefault();
    run(async () => {
      await api(`/clients/${clientId}/daily`, { method: 'POST', body: { date, code } });
      onSaved();
    });
  }

  return (
    <Sheet title="Tambah ongkos harian" onClose={onClose}>
      {daily.length === 0 ? (
        <p className="muted">Belum ada ongkos harian aktif di price list. Tambah lewat tombol Price list, jenisnya "Harian".</p>
      ) : (
        <form className="form" onSubmit={submit}>
          <p className="small muted">Ongkos harian dihitung sekali per hari, walau ada beberapa video di hari itu.</p>
          <Field label="Tanggal">
            <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Ongkos">
            <select value={code} onChange={(e) => setCode(e.target.value)}>
              {daily.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.label}, {rupiah(r.amount)}
                </option>
              ))}
            </select>
          </Field>
          <FormError error={error} />
          <button type="submit" className="btn primary block" disabled={pending}>
            {pending ? 'Menyimpan...' : 'Simpan ongkos'}
          </button>
        </form>
      )}
    </Sheet>
  );
}

export function PasteNoteSheet({ onClose, onDone }: { onClose: () => void; onDone: (message: string) => void }) {
  const [key] = useState(newKey);
  const [text, setText] = useState('');
  const [note, setNote] = useState<ClientNote | null>(null);
  const { pending, error, run } = useBusy();

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    run(async () => {
      setNote(await api<ClientNote>('/client-notes/paste', { method: 'POST', idempotencyKey: key, body: { text } }));
    });
  }

  return (
    <Sheet title="Tempel catatan" onClose={onClose}>
      {note ? (
        <>
          <p className="small muted">Udah dibaca. Cek itemnya, lalu Catat kalau sudah benar.</p>
          <ClientNoteCard note={note} primary showClient onDone={onDone} />
        </>
      ) : (
        <form className="form" onSubmit={submit}>
          <p className="small muted">
            Tempel catatan kerja kamu, misal "2 des daily 2 video, 1 pakai SDE, ongkos pulang". Onyah ubah jadi item
            dengan harga dari price list. Belum ada yang kesimpan sebelum kamu tap Catat.
          </p>
          <Field label="Catatan">
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={7} disabled={pending} required />
          </Field>
          <FormError error={error} />
          {pending && (
            <div className="loading-line" role="status">
              <span className="spinner" aria-hidden="true" />
              <span>Lagi dibaca. Biasanya butuh beberapa detik, jangan tutup dulu.</span>
            </div>
          )}
          <button type="submit" className="btn primary block" disabled={pending || !text.trim()}>
            {pending ? 'Lagi dibaca...' : 'Baca catatan'}
          </button>
        </form>
      )}
    </Sheet>
  );
}

const KIND_LABEL: Record<RateKind, string> = { base: 'Jenis video atau event', addon: 'Tambahan per video', daily: 'Harian' };

export function RatesSheet({
  clientId, rates, onClose, onSaved,
}: { clientId: string; rates: Rate[]; onClose: () => void; onSaved: (r: Rate[]) => void }) {
  const [list, setList] = useState<Rate[]>(() => [...rates].sort((a, b) => a.sort - b.sort));
  const [adding, setAdding] = useState(false);
  const [nCode, setNCode] = useState('');
  const [nLabel, setNLabel] = useState('');
  const [nKind, setNKind] = useState<RateKind>('base');
  const [nAmount, setNAmount] = useState('');
  const [addError, setAddError] = useState<string | null>(null);
  const { pending, error, run } = useBusy();

  const update = (code: string, patch: Partial<Rate>) =>
    setList((cur) => cur.map((r) => (r.code === code ? { ...r, ...patch } : r)));

  function addItem() {
    const code = nCode.trim().toLowerCase().replace(/\s+/g, '_');
    if (!code || !nLabel.trim() || nAmount.trim() === '') {
      setAddError('Isi kode, nama, dan harga dulu.');
      return;
    }
    if (list.some((r) => r.code === code)) {
      setAddError(`Kode ${code} udah ada di price list.`);
      return;
    }
    const sort = list.reduce((m, r) => Math.max(m, r.sort), 0) + 10;
    setList((cur) => [...cur, { code, label: nLabel.trim(), kind: nKind, amount: Math.round(Number(nAmount)), sort, active: true }]);
    setNCode('');
    setNLabel('');
    setNAmount('');
    setAddError(null);
    setAdding(false);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    run(async () => {
      onSaved(await api<Rate[]>(`/clients/${clientId}/rates`, { method: 'PUT', body: list }));
    });
  }

  return (
    <Sheet title="Price list" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <p className="notice">
          Ganti harga cuma berlaku buat item baru. Item yang udah disimpan tetap pakai harga waktu dicatat.
        </p>
        <p className="small muted">Item nonaktif gak muncul di pilihan Tambah item dan gak dipakai buat baca catatan.</p>
        {(['base', 'addon', 'daily'] as RateKind[]).map((kind) => {
          const rows = list.filter((r) => r.kind === kind);
          if (rows.length === 0) return null;
          return (
            <section key={kind} className="sub-block">
              <h3>{KIND_LABEL[kind]}</h3>
              {kind === 'addon' && rows.some((r) => r.code === 'weekend_sde') && (
                <p className="small muted">Weekend SDE dipakai otomatis buat SDE di hari Sabtu dan Minggu.</p>
              )}
              <ul className="rate-list">
                {rows.map((r) => (
                  <li key={r.code} className={'rate-row' + (r.active ? '' : ' off')}>
                    <span className="rate-code">Kode {r.code}</span>
                    <label className="field rate-label">
                      <span className="sr-only">Nama {r.code}</span>
                      <input value={r.label} required onChange={(e) => update(r.code, { label: e.target.value })} />
                    </label>
                    <label className="field">
                      <span className="sr-only">Harga {r.label}</span>
                      <input
                        type="number"
                        inputMode="numeric"
                        min={0}
                        required
                        value={r.amount}
                        onChange={(e) => update(r.code, { amount: e.target.value === '' ? 0 : Math.round(Number(e.target.value)) })}
                      />
                    </label>
                    <label className="check">
                      <input type="checkbox" checked={r.active} onChange={(e) => update(r.code, { active: e.target.checked })} />
                      {r.active ? 'Aktif' : 'Nonaktif'}
                    </label>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        {list.length === 0 && <p className="muted">Price list masih kosong. Tambah item pertama di bawah.</p>}

        {adding ? (
          <section className="sub-block">
            <h3>Item baru</h3>
            <div className="field-row">
              <Field label="Kode" hint="(huruf kecil, tanpa spasi)">
                <input value={nCode} onChange={(e) => setNCode(e.target.value)} placeholder="misal podcast" autoCapitalize="none" />
              </Field>
              <Field label="Jenis">
                <select value={nKind} onChange={(e) => setNKind(e.target.value as RateKind)}>
                  <option value="base">Video atau event</option>
                  <option value="addon">Tambahan per video</option>
                  <option value="daily">Harian</option>
                </select>
              </Field>
            </div>
            <div className="field-row">
              <Field label="Nama di invoice">
                <input value={nLabel} onChange={(e) => setNLabel(e.target.value)} />
              </Field>
              <Field label="Harga (Rp)">
                <input type="number" inputMode="numeric" min={0} value={nAmount} onChange={(e) => setNAmount(e.target.value)} />
              </Field>
            </div>
            <FormError error={addError} />
            <div className="btn-row">
              <button type="button" className="btn" onClick={addItem}>
                Masukkan ke daftar
              </button>
              <button type="button" className="btn ghost" onClick={() => setAdding(false)}>
                Batal
              </button>
            </div>
          </section>
        ) : (
          <button type="button" className="btn" onClick={() => setAdding(true)}>
            Tambah item ke price list
          </button>
        )}

        <FormError error={error} />
        <button type="submit" className="btn primary block" disabled={pending}>
          {pending ? 'Menyimpan...' : 'Simpan price list'}
        </button>
      </form>
    </Sheet>
  );
}

export function NewClientSheet({ onClose, onSaved }: { onClose: () => void; onSaved: (c: MonthlyClient) => void }) {
  const [key] = useState(newKey);
  const [name, setName] = useState('');
  const [day, setDay] = useState('23');
  const { pending, error, run } = useBusy();

  function submit(e: FormEvent) {
    e.preventDefault();
    run(async () => {
      onSaved(
        await api<MonthlyClient>('/clients', {
          method: 'POST',
          idempotencyKey: key,
          body: { name: name.trim(), invoice_day: Number(day) },
        }),
      );
    });
  }

  return (
    <Sheet title="Klien bulanan baru" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <Field label="Nama klien">
          <input required value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        </Field>
        <Field label="Tanggal invoice" hint="(tiap bulan, 1 sampai 28)">
          <input type="number" inputMode="numeric" min={1} max={28} required value={day} onChange={(e) => setDay(e.target.value)} />
        </Field>
        <p className="small muted">
          Periode tagihan mulai sehari setelah tanggal invoice bulan lalu, sampai tanggal invoice bulan ini. Price list diisi
          di halaman klien setelah ini.
        </p>
        <FormError error={error} />
        <button type="submit" className="btn primary block" disabled={pending}>
          {pending ? 'Menyimpan...' : 'Simpan klien'}
        </button>
      </form>
    </Sheet>
  );
}

export function DeleteItemSheet({
  title, what, onClose, onConfirm,
}: { title: string; what: string; onClose: () => void; onConfirm: () => Promise<void> }) {
  const { pending, error, run } = useBusy();
  return (
    <Sheet title={title} onClose={onClose}>
      <p>{what}</p>
      <FormError error={error} />
      <div className="btn-pair">
        <button type="button" className="btn" onClick={onClose} disabled={pending}>
          Batal
        </button>
        <button type="button" className="btn danger" onClick={() => run(onConfirm)} disabled={pending}>
          {pending ? 'Menghapus...' : 'Hapus'}
        </button>
      </div>
    </Sheet>
  );
}
