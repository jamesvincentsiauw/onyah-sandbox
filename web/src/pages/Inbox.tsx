import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { dateTimeShort, draftKindLabel } from '../lib/format';
import type { Conversation, Draft } from '../lib/types';
import { useLoad } from '../lib/useLoad';
import { Chat } from '../components/Chat';
import { ConfirmSheet } from '../components/ConfirmSheet';
import { PasteSheet } from '../components/PasteSheet';
import { Empty, ErrorBox, Loading } from '../components/States';

type Tab = 'drafts' | 'chats';

function DraftCard({
  draft, onOpen, onDismissed,
}: { draft: Draft; onOpen: () => void; onDismissed: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const who = draft.customer.name ?? draft.customer.wa_number ?? 'Pengirim belum dikenal';

  async function dismiss() {
    setBusy(true);
    setError(null);
    try {
      await api<Draft>(`/drafts/${draft.id}/dismiss`, { method: 'POST' });
      onDismissed();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <article className="card">
      <div className="card-head">
        <h3>
          {draftKindLabel[draft.kind]} <span className="muted small">· {who}</span>
        </h3>
        <span className="small muted num">
          {draft.source === 'whatsapp' ? 'WhatsApp' : 'Ditempel'}, {dateTimeShort(draft.created_at)}
        </span>
      </div>
      <p>{draft.summary}</p>
      {draft.duplicate_hint && <p className="notice">{draft.duplicate_hint}</p>}
      {draft.messages.length > 0 && <Chat messages={draft.messages} initial={3} />}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="btn-row">
        <button type="button" className="btn primary" onClick={onOpen} disabled={busy}>
          Cek dan simpan
        </button>
        <button type="button" className="btn ghost" onClick={dismiss} disabled={busy}>
          {busy ? 'Mengabaikan...' : 'Abaikan'}
        </button>
      </div>
    </article>
  );
}

export function Inbox() {
  const [tab, setTab] = useState<Tab>('drafts');
  const drafts = useLoad(() => api<Draft[]>('/drafts?status=pending'), []);
  const chats = useLoad(
    () => (tab === 'chats' ? api<Conversation[]>('/inbox/messages?limit=50') : Promise.resolve(null)),
    [tab],
  );
  const [pasting, setPasting] = useState(false);
  const [confirming, setConfirming] = useState<Draft | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkNote, setCheckNote] = useState<string | null>(null);

  async function checkNew() {
    setChecking(true);
    setCheckNote(null);
    try {
      const r = await api<{ processed: number }>('/inbox/process', { method: 'POST' });
      setCheckNote(r.processed > 0 ? `${r.processed} percakapan baru dibaca.` : 'Gak ada chat baru yang perlu dibaca.');
      drafts.reload();
      if (tab === 'chats') chats.reload();
    } catch (e) {
      setCheckNote(errorMessage(e));
    } finally {
      setChecking(false);
    }
  }

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1>Inbox</h1>
          <p className="sub">Draft dari chat. Gak ada yang tersimpan sebelum kamu cek.</p>
        </div>
        <div className="btn-row">
          <button type="button" className="btn primary" onClick={() => setPasting(true)}>
            Tempel chat
          </button>
          <button type="button" className="btn" onClick={checkNew} disabled={checking}>
            {checking ? 'Membaca...' : 'Cek chat baru'}
          </button>
        </div>
      </div>
      {checkNote && <p className="ok-note" role="status">{checkNote}</p>}

      <div className="seg" role="group" aria-label="Isi inbox" style={{ alignSelf: 'flex-start' }}>
        <button type="button" aria-pressed={tab === 'drafts'} onClick={() => setTab('drafts')}>
          Perlu dicek{drafts.data ? ` (${drafts.data.length})` : ''}
        </button>
        <button type="button" aria-pressed={tab === 'chats'} onClick={() => setTab('chats')}>
          Semua chat
        </button>
      </div>

      {tab === 'drafts' && (
        <>
          {drafts.error && <ErrorBox message={drafts.error} onRetry={drafts.reload} />}
          {drafts.loading && !drafts.data && <Loading label="Ngambil draft..." />}
          {drafts.data && drafts.data.length === 0 && (
            <Empty
              action={
                <button type="button" className="btn small" onClick={() => setPasting(true)}>
                  Tempel chat
                </button>
              }
            >
              Semua draft udah dicek. Chat WhatsApp baru muncul di sini setelah dibaca, atau tempel chat sendiri.
            </Empty>
          )}
          {drafts.data?.map((d) => (
            <DraftCard key={d.id} draft={d} onOpen={() => setConfirming(d)} onDismissed={drafts.reload} />
          ))}
        </>
      )}

      {tab === 'chats' && (
        <>
          {chats.error && <ErrorBox message={chats.error} onRetry={chats.reload} />}
          {chats.loading && !chats.data && <Loading label="Ngambil chat..." />}
          {chats.data && chats.data.length === 0 && (
            <Empty>Belum ada chat WhatsApp yang masuk ke Onyah.</Empty>
          )}
          {chats.data?.map((c, i) => (
            <article className="card" key={(c.customer.id ?? c.customer.wa_number ?? '') + i}>
              <div className="card-head">
                <h3>
                  {c.customer.id ? (
                    <Link to={`/pelanggan/${c.customer.id}`}>{c.customer.name ?? c.customer.wa_number}</Link>
                  ) : (
                    c.customer.name ?? c.customer.wa_number ?? 'Pengirim belum dikenal'
                  )}
                </h3>
                {c.customer.wa_number && <span className="small muted num">{c.customer.wa_number}</span>}
              </div>
              <Chat messages={c.messages} initial={5} />
            </article>
          ))}
        </>
      )}

      {pasting && (
        <PasteSheet
          onClose={() => setPasting(false)}
          onCreated={(d) => {
            setPasting(false);
            drafts.reload();
            setConfirming(d);
          }}
        />
      )}
      {confirming && (
        <ConfirmSheet
          draft={confirming}
          onClose={() => setConfirming(null)}
          onDone={() => {
            setConfirming(null);
            drafts.reload();
          }}
        />
      )}
    </main>
  );
}
