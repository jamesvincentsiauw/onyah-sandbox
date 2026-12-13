import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, errorMessage, newKey } from '../lib/api';
import { activeOf, priceEntry } from '../lib/clients';
import { dateTimeShort, rupiah, todayYmd } from '../lib/format';
import type { ClientDetail, ClientNote, ClientSummary, NoteConfirmResult, PriceLine, Rate } from '../lib/types';
import { useLoad } from '../lib/useLoad';
import { ChangeLines, confirmMessage, noteAction, noteChangeError, noteHasChanges, NoteLines } from '../components/ClientNoteCard';
import { AddonChecks } from '../components/ClientSheets';
import { ErrorBox, Loading } from '../components/States';

// Server-priced fields (amount, lines, error) are cleared when a row is edited, so a stale price
// is never shown next to changed inputs; the row then shows a local estimate until saved.
type Row = {
  k: string; entry_date: string; base_code: string; addon_codes: string[]; description: string;
  amount?: number; lines?: PriceLine[]; error?: string;
};
type DayRow = { k: string; date: string; code: string; amount?: number; error?: string };

let seq = 0;
const k = () => `r${++seq}`;

function rowsOf(n: ClientNote): { rows: Row[]; days: DayRow[] } {
  return {
    rows: n.proposed.entries.map((e) => ({
      k: k(), entry_date: e.entry_date, base_code: e.base_code, addon_codes: e.addon_codes ?? [], description: e.description,
      amount: e.amount, lines: e.lines, error: e.error,
    })),
    days: n.proposed.daily_charges.map((d) => ({ k: k(), date: d.date, code: d.code, amount: d.amount, error: d.error })),
  };
}

function CodeOptions({ rates, value }: { rates: Rate[]; value: string }) {
  return (
    <>
      {!rates.some((r) => r.code === value) && <option value={value}>{value ? `${value} (gak ada di price list)` : 'Pilih jenis'}</option>}
      {rates.map((r) => (
        <option key={r.code} value={r.code}>
          {r.label}, {rupiah(r.amount)}
        </option>
      ))}
    </>
  );
}

function Editor({ initial, onNote }: { initial: ClientNote; onNote: (n: ClientNote, message?: string) => void }) {
  const clients = useLoad(() => api<ClientSummary[]>('/clients'), []);
  const [clientId, setClientId] = useState(initial.client_id ?? '');
  const detail = useLoad(
    () => (clientId ? api<ClientDetail>(`/clients/${clientId}`) : Promise.resolve(null)),
    [clientId],
  );
  const rates = detail.data?.rates ?? [];
  const [{ rows, days }, setState] = useState(() => rowsOf(initial));
  const [total, setTotal] = useState(initial.proposed.total);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<null | 'save' | 'confirm' | 'dismiss'>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [key] = useState(newKey);

  const bases = activeOf(rates, 'base');
  const dailyRates = activeOf(rates, 'daily');
  const hasErrors = rows.some((r) => r.error) || days.some((d) => d.error) || noteChangeError(initial);
  const empty = rows.length === 0 && days.length === 0 && !noteHasChanges(initial);
  const action = noteAction(rows.length > 0 || days.length > 0, noteHasChanges(initial));

  const setRow = (key: string, patch: Partial<Row>) => {
    setState((s) => ({ ...s, rows: s.rows.map((r) => (r.k === key ? { ...r, ...patch, amount: undefined, lines: undefined, error: undefined } : r)) }));
    setDirty(true);
  };
  const setDay = (key: string, patch: Partial<DayRow>) => {
    setState((s) => ({ ...s, days: s.days.map((d) => (d.k === key ? { ...d, ...patch, amount: undefined, error: undefined } : d)) }));
    setDirty(true);
  };

  async function save() {
    setBusy('save');
    setMsg(null);
    try {
      const n = await api<ClientNote>(`/client-notes/${initial.id}`, {
        method: 'PUT',
        body: {
          client_id: clientId,
          entries: rows.map((r) => ({ entry_date: r.entry_date, base_code: r.base_code, addon_codes: r.addon_codes, description: r.description.trim() })),
          daily_charges: days.map((d) => ({ date: d.date, code: d.code })),
        },
      });
      setState(rowsOf(n));
      setTotal(n.proposed.total);
      setDirty(false);
      onNote(n);
      setMsg({ ok: true, text: `Perubahan disimpan. Total catatan ${rupiah(n.proposed.total)}.` });
    } catch (e) {
      setMsg({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }

  async function confirm() {
    setBusy('confirm');
    setMsg(null);
    try {
      const r = await api<NoteConfirmResult>(`/client-notes/${initial.id}/confirm`, { method: 'POST', idempotencyKey: key });
      onNote({ ...r.note, status: 'confirmed' }, confirmMessage(r));
    } catch (e) {
      setMsg({ ok: false, text: errorMessage(e) });
      setBusy(null);
    }
  }

  async function dismiss() {
    setBusy('dismiss');
    setMsg(null);
    try {
      onNote(await api<ClientNote>(`/client-notes/${initial.id}/dismiss`, { method: 'POST' }), 'Catatan diabaikan. Gak ada item yang dicatat.');
    } catch (e) {
      setMsg({ ok: false, text: errorMessage(e) });
      setBusy(null);
    }
  }

  const lastDate = rows[rows.length - 1]?.entry_date ?? days[days.length - 1]?.date ?? todayYmd();
  const blockReason = dirty
    ? 'Simpan perubahan dulu, baru bisa dicatat.'
    : !clientId
      ? 'Pilih kliennya dulu.'
      : empty
        ? 'Tambah minimal satu item atau ongkos harian.'
        : hasErrors
          ? 'Benerin item yang belum bisa dihitung dulu.'
          : null;

  return (
    <>
      <section className="card">
        <label className="field">
          <span>Klien</span>
          <select
            value={clientId}
            onChange={(e) => {
              setClientId(e.target.value);
              setDirty(true);
            }}
          >
            {!clientId && <option value="">Pilih klien</option>}
            {(clients.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        {clients.error && <p className="form-error">Daftar klien gagal dimuat: {clients.error}</p>}
        {detail.error && <p className="form-error">Price list gagal dimuat: {detail.error}</p>}
        {clientId && detail.loading && <Loading label="Ngambil price list..." />}
      </section>

      <section className="section" aria-labelledby="rows-h">
        <h2 id="rows-h">Item</h2>
        {rows.length === 0 && <p className="small muted">Belum ada item video atau event.</p>}
        {rows.map((r, i) => {
          const est = priceEntry(r.entry_date, r.base_code, r.addon_codes, rates);
          return (
            <div key={r.k} className="sub-block edit-row">
              <div className="edit-row-head">
                <h3>Item {i + 1}</h3>
                <button
                  type="button"
                  className="btn ghost small"
                  aria-label={`Hapus baris item ${i + 1}`}
                  onClick={() => {
                    setState((s) => ({ ...s, rows: s.rows.filter((x) => x.k !== r.k) }));
                    setDirty(true);
                  }}
                >
                  Hapus baris
                </button>
              </div>
              <div className="field-row">
                <label className="field">
                  <span>Tanggal</span>
                  <input type="date" required value={r.entry_date} onChange={(e) => setRow(r.k, { entry_date: e.target.value })} />
                </label>
                <label className="field">
                  <span>Jenis</span>
                  <select value={r.base_code} onChange={(e) => setRow(r.k, { base_code: e.target.value })}>
                    <CodeOptions rates={bases} value={r.base_code} />
                  </select>
                </label>
              </div>
              <AddonChecks rates={rates} date={r.entry_date} value={r.addon_codes} onChange={(v) => setRow(r.k, { addon_codes: v })} />
              <label className="field">
                <span>
                  Keterangan <span className="hint">(opsional)</span>
                </span>
                <input value={r.description} onChange={(e) => setRow(r.k, { description: e.target.value })} />
              </label>
              {r.error ? (
                <p className="form-error">Belum bisa dihitung: {r.error}</p>
              ) : r.amount !== undefined ? (
                <p className="small">
                  Harga <b className="num">{rupiah(r.amount)}</b>
                </p>
              ) : est.error ? (
                <p className="form-error">{est.error}</p>
              ) : (
                <p className="small muted">
                  Perkiraan <span className="num">{rupiah(est.total)}</span>, dihitung ulang waktu disimpan
                </p>
              )}
            </div>
          );
        })}
        <button
          type="button"
          className="btn"
          onClick={() => {
            setState((s) => ({ ...s, rows: [...s.rows, { k: k(), entry_date: lastDate, base_code: bases[0]?.code ?? '', addon_codes: [], description: '' }] }));
            setDirty(true);
          }}
        >
          Tambah baris item
        </button>
      </section>

      <section className="section" aria-labelledby="days-h">
        <h2 id="days-h">Ongkos harian</h2>
        {days.length === 0 && <p className="small muted">Belum ada ongkos harian di catatan ini.</p>}
        {days.map((d, i) => (
          <div key={d.k} className="sub-block edit-row">
            <div className="edit-row-head">
              <h3>Ongkos {i + 1}</h3>
              <button
                type="button"
                className="btn ghost small"
                aria-label={`Hapus ongkos harian ${i + 1}`}
                onClick={() => {
                  setState((s) => ({ ...s, days: s.days.filter((x) => x.k !== d.k) }));
                  setDirty(true);
                }}
              >
                Hapus baris
              </button>
            </div>
            <div className="field-row">
              <label className="field">
                <span>Tanggal</span>
                <input type="date" required value={d.date} onChange={(e) => setDay(d.k, { date: e.target.value })} />
              </label>
              <label className="field">
                <span>Ongkos</span>
                <select value={d.code} onChange={(e) => setDay(d.k, { code: e.target.value })}>
                  <CodeOptions rates={dailyRates} value={d.code} />
                </select>
              </label>
            </div>
            {d.error ? (
              <p className="form-error">Belum bisa dihitung: {d.error}</p>
            ) : d.amount !== undefined ? (
              <p className="small">
                Harga <b className="num">{rupiah(d.amount)}</b>
              </p>
            ) : (
              <p className="small muted">Harga dihitung waktu disimpan</p>
            )}
          </div>
        ))}
        {dailyRates.length > 0 && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              setState((s) => ({ ...s, days: [...s.days, { k: k(), date: lastDate, code: dailyRates[0].code }] }));
              setDirty(true);
            }}
          >
            Tambah ongkos harian
          </button>
        )}
      </section>

      {noteHasChanges(initial) && (
        <section className="card">
          <ChangeLines note={initial} />
          <p className="small muted">Perubahan ini dari chat WhatsApp. Kalau salah, abaikan catatan ini lalu chat lagi.</p>
        </section>
      )}

      {(rows.length > 0 || days.length > 0 || !noteHasChanges(initial)) && (
        <section className="card total-card" aria-live="polite">
          <span className="small muted">{dirty ? 'Total terakhir disimpan' : 'Total catatan'}</span>
          <span className="big-total">{rupiah(total)}</span>
          {dirty && <span className="small">Ada perubahan yang belum disimpan. Simpan dulu buat hitung ulang totalnya.</span>}
        </section>
      )}

      <div role="status" aria-live="polite">
        {msg && <p className={msg.ok ? 'ok-note' : 'form-error'}>{msg.text}</p>}
      </div>

      <div className="action-stack">
        {dirty ? (
          <button type="button" className="btn primary block" onClick={save} disabled={busy !== null || !clientId}>
            {busy === 'save' ? 'Menyimpan...' : 'Simpan perubahan'}
          </button>
        ) : (
          <button type="button" className="btn primary block" onClick={confirm} disabled={busy !== null || !!blockReason}>
            {busy === 'confirm' ? action.busy : action.label}
          </button>
        )}
        {blockReason && !dirty && <p className="small muted">{blockReason}</p>}
        <button type="button" className="btn ghost" onClick={dismiss} disabled={busy !== null}>
          {busy === 'dismiss' ? 'Mengabaikan...' : 'Abaikan catatan ini'}
        </button>
      </div>
    </>
  );
}

export function ClientNotePage() {
  const { id = '' } = useParams();
  const load = useLoad(() => api<ClientNote>(`/client-notes/${id}`), [id]);
  const [note, setNote] = useState<ClientNote | null>(null);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);
  useEffect(() => setNote(load.data), [load.data]);

  const n = note;
  const clientLink = n?.client_id ? `/klien/${n.client_id}` : '/klien';
  const clientName = n?.client_name ?? 'klien';

  return (
    <main className="page">
      <Link to={clientLink} className="back">
        {n?.client_id ? `Balik ke ${clientName}` : 'Semua klien bulanan'}
      </Link>

      {load.error && (
        <ErrorBox
          message={
            load.error.includes('tidak ditemukan') || load.error.includes('not found')
              ? 'Catatan ini gak ketemu. Mungkin link-nya kepotong; buka lagi dari tombol Edit di WhatsApp.'
              : load.error
          }
          onRetry={load.reload}
        />
      )}
      {load.loading && !n && <Loading label="Ngambil catatan..." />}

      {n && (
        <>
          <div className="page-head">
            <div style={{ minWidth: 0 }}>
              <h1>Edit catatan</h1>
              <p className="sub">
                {n.source === 'whatsapp' ? 'Dari WhatsApp' : 'Ditempel'}, {dateTimeShort(n.created_at)}
              </p>
            </div>
          </div>
          {n.summary && <p>{n.summary}</p>}
          {n.status === 'pending' && n.proposed.unclear && <p className="notice">{n.proposed.unclear}</p>}

          {n.status === 'pending' ? (
            <Editor
              initial={n}
              onNote={(x, message) => {
                setNote(x);
                if (message) setDoneMsg(message);
              }}
            />
          ) : (
            <section className="card">
              <p className={n.status === 'confirmed' ? 'ok-note' : 'notice'} role="status">
                {doneMsg ??
                  (n.status === 'confirmed'
                    ? `Catatan ini udah dicatat${n.decided_at ? ` ${dateTimeShort(n.decided_at)}` : ''}. Gak bisa diedit lagi; ubah itemnya dari halaman klien.`
                    : `Catatan ini udah diabaikan${n.decided_at ? ` ${dateTimeShort(n.decided_at)}` : ''}. Gak ada item yang dicatat.`)}
              </p>
              <NoteLines note={n} />
              <Link to={clientLink} className="btn">
                {n.client_id ? `Buka halaman ${clientName}` : 'Buka daftar klien bulanan'}
              </Link>
            </section>
          )}

          <section className="section">
            <h2>Catatan asli</h2>
            <pre className="orig-text">{n.text}</pre>
          </section>
        </>
      )}
    </main>
  );
}
