import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorMessage, newKey } from '../lib/api';
import { linesText, periodLabel } from '../lib/clients';
import { dateDay, dateTimeShort, rupiah } from '../lib/format';
import type { ClientNote, NoteConfirmResult } from '../lib/types';

export function confirmMessage(r: NoteConfirmResult): string {
  if (r.already_confirmed) return 'Catatan ini udah dicatat sebelumnya, gak ada yang dobel.';
  const x = r.result;
  const parts = [x.entries ? `${x.entries} item` : '', x.daily_charges ? `${x.daily_charges} ongkos harian` : ''].filter(Boolean);
  return `Tercatat buat ${x.client_name}: ${parts.join(' dan ')}, ${rupiah(x.total)}. Total periode ${periodLabel(x.period)} sekarang ${rupiah(x.period_total)}.`;
}

// The items a note will record, in the order they happened.
export function NoteLines({ note }: { note: ClientNote }) {
  const p = note.proposed;
  const rows = [
    ...p.entries.map((e, i) => ({
      key: `e${i}`, date: e.entry_date,
      title: e.lines.length ? linesText(e.lines) : e.base_code || 'Jenis belum jelas',
      desc: e.description, amount: e.amount, error: e.error,
    })),
    ...p.daily_charges.map((d, i) => ({
      key: `d${i}`, date: d.date, title: d.label || d.code, desc: '', amount: d.amount, error: d.error,
    })),
  ].sort((a, b) => a.date.localeCompare(b.date));

  if (rows.length === 0) return <p className="muted small">Belum ada item yang kebaca dari catatan ini. Buka Edit buat isi sendiri.</p>;

  return (
    <>
      <ul className="note-lines">
        {rows.map((r) => (
          <li key={r.key} className="note-line">
            <span className="when">{r.date ? dateDay(r.date) : 'Tanggal belum jelas'}</span>
            <span>
              <b>{r.title}</b>
              {r.desc && <span className="muted"> · {r.desc}</span>}
            </span>
            <span className="num">{r.error ? '' : rupiah(r.amount)}</span>
            {r.error && <span className="err">Belum bisa dihitung: {r.error}</span>}
          </li>
        ))}
      </ul>
      <div className="note-total">
        <span>Total catatan</span>
        <span className="num">{rupiah(p.total)}</span>
      </div>
    </>
  );
}

export function OriginalText({ text }: { text: string }) {
  if (!text.trim()) return null;
  return (
    <details className="orig">
      <summary>Lihat catatan asli</summary>
      <pre>{text}</pre>
    </details>
  );
}

// A pending note: Catat writes it, Edit opens the note editor, Abaikan drops it. The idempotency
// key is made when the card mounts, so a double tap or a retry records the items once.
export function ClientNoteCard({
  note, primary, showClient, onDone,
}: { note: ClientNote; primary: boolean; showClient?: boolean; onDone: (message: string) => void }) {
  const navigate = useNavigate();
  const [key] = useState(newKey);
  const [busy, setBusy] = useState<'confirm' | 'dismiss' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hasError = note.proposed.entries.some((e) => e.error);
  const empty = note.proposed.entries.length === 0 && note.proposed.daily_charges.length === 0;
  const noClient = !note.client_id;

  async function confirm() {
    setBusy('confirm');
    setError(null);
    try {
      const r = await api<NoteConfirmResult>(`/client-notes/${note.id}/confirm`, { method: 'POST', idempotencyKey: key });
      onDone(confirmMessage(r));
    } catch (e) {
      setError(errorMessage(e));
      setBusy(null);
    }
  }

  async function dismiss() {
    setBusy('dismiss');
    setError(null);
    try {
      await api<ClientNote>(`/client-notes/${note.id}/dismiss`, { method: 'POST' });
      onDone('Catatan diabaikan. Gak ada item yang dicatat.');
    } catch (e) {
      setError(errorMessage(e));
      setBusy(null);
    }
  }

  const blocked = hasError || empty || noClient;
  return (
    <article className="card">
      <div className="card-head">
        <h3>
          Catatan baru
          {showClient && <span className="muted small"> · {note.client_name ?? 'Klien belum dipilih'}</span>}
        </h3>
        <span className="small muted num">
          {note.source === 'whatsapp' ? 'WhatsApp' : 'Ditempel'}, {dateTimeShort(note.created_at)}
        </span>
      </div>
      {note.summary && <p>{note.summary}</p>}
      <NoteLines note={note} />
      {note.proposed.unclear && <p className="notice">{note.proposed.unclear}</p>}
      {blocked && (
        <p className="small muted">
          {noClient
            ? 'Kliennya belum dipilih. Buka Edit buat pilih klien.'
            : empty
              ? 'Belum ada item buat dicatat. Buka Edit buat isi.'
              : 'Ada item yang belum bisa dihitung. Buka Edit buat benerin dulu.'}
        </p>
      )}
      <OriginalText text={note.text} />
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="btn-row">
        <button type="button" className={primary && !blocked ? 'btn primary' : 'btn'} onClick={confirm} disabled={busy !== null || blocked}>
          {busy === 'confirm' ? 'Mencatat...' : 'Catat'}
        </button>
        <button type="button" className={primary && blocked ? 'btn primary' : 'btn'} onClick={() => navigate(`/klien/catatan/${note.id}`)} disabled={busy !== null}>
          Edit
        </button>
        <button type="button" className="btn ghost" onClick={dismiss} disabled={busy !== null}>
          {busy === 'dismiss' ? 'Mengabaikan...' : 'Abaikan'}
        </button>
      </div>
    </article>
  );
}
