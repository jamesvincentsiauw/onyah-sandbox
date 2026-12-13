import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorMessage, newKey } from '../lib/api';
import { linesText, periodLabel } from '../lib/clients';
import { dateDay, dateTimeShort, rupiah } from '../lib/format';
import type { ClientNote, NoteConfirmResult } from '../lib/types';

export function confirmMessage(r: NoteConfirmResult): string {
  if (r.already_confirmed) return 'Catatan ini udah dicatat sebelumnya, gak ada yang dobel.';
  const x = r.result;
  const added = [x.entries ? `${x.entries} item` : '', x.daily_charges ? `${x.daily_charges} ongkos harian` : ''].filter(Boolean);
  const parts = [
    added.length ? `tercatat ${added.join(' dan ')}, ${rupiah(x.total)}` : '',
    x.changed ? `${x.changed} item diubah` : '',
    x.removed ? `${x.removed} item dihapus` : '',
  ].filter(Boolean);
  let text = `Beres buat ${x.client_name}: ${parts.join(', ')}. Total periode ${periodLabel(x.period)} sekarang ${rupiah(x.period_total)}.`;
  if (x.invoice_sent) text += ' Invoice periode itu udah pernah dikirim, bikin dan kirim ulang biar angkanya ikut berubah.';
  return text;
}

const changesOf = (note: ClientNote) => note.proposed.changes ?? [];

// What the note does: adds items, changes recorded ones, or both. Drives the button label.
export function noteAction(adds: boolean, changes: boolean): { label: string; busy: string } {
  if (adds && changes) return { label: 'Simpan', busy: 'Menyimpan...' };
  if (changes) return { label: 'Ya, ubah', busy: 'Mengubah...' };
  return { label: 'Catat', busy: 'Mencatat...' };
}

export const noteHasChanges = (note: ClientNote) => changesOf(note).length > 0;
export const noteChangeError = (note: ClientNote) => changesOf(note).some((c) => c.error);

const signed = (v: number) => (v > 0 ? '+' : '') + rupiah(v);

// Changes to items that are already recorded, asked for in the WhatsApp chat.
export function ChangeLines({ note }: { note: ClientNote }) {
  const changes = changesOf(note);
  if (changes.length === 0) return null;
  return (
    <>
      <h4 className="change-head">Ubah item yang udah tercatat</h4>
      <ul className="note-lines">
        {changes.map((c, i) => (
          <li key={i} className="note-line">
            <span className="when">{c.op === 'delete' ? 'Hapus' : 'Ubah'}</span>
            <span>
              <s className="muted">{c.old}</s>
              {c.op === 'update' && !c.error && (
                <>
                  <br />
                  <b>{c.lines?.length ? linesText(c.lines) : c.base_code}</b>
                  {c.entry_date && <span className="muted"> · {dateDay(c.entry_date)}</span>}
                </>
              )}
            </span>
            <span className="num">{c.op === 'delete' || c.error ? '' : rupiah(c.amount)}</span>
            {c.error && <span className="err">Belum bisa dihitung: {c.error}</span>}
          </li>
        ))}
      </ul>
      <div className="note-total">
        <span>Tagihan berubah</span>
        <span className="num">{signed(note.proposed.delta ?? 0)}</span>
      </div>
    </>
  );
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

  if (rows.length === 0) {
    if (noteHasChanges(note)) return <ChangeLines note={note} />;
    return <p className="muted small">Belum ada item yang kebaca dari catatan ini. Buka Edit buat isi sendiri.</p>;
  }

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
      <ChangeLines note={note} />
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
  const hasError = note.proposed.entries.some((e) => e.error) || noteChangeError(note);
  const empty = note.proposed.entries.length === 0 && note.proposed.daily_charges.length === 0 && !noteHasChanges(note);
  const action = noteAction(note.proposed.entries.length > 0 || note.proposed.daily_charges.length > 0, noteHasChanges(note));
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
          {busy === 'confirm' ? action.busy : action.label}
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
