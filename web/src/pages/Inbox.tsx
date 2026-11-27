import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { notifyDraftsChanged } from '../lib/drafts';
import { dateTimeShort, draftKindLabel } from '../lib/format';
import type { Conversation, Draft } from '../lib/types';
import { useLoad } from '../lib/useLoad';
import { Chat } from '../components/Chat';
import { ConfirmSheet } from '../components/ConfirmSheet';
import { PasteSheet } from '../components/PasteSheet';
import { Empty, ErrorBox, Loading } from '../components/States';

type Tab = 'drafts' | 'chats';

type Waiting = {
  wa_number: string; customer_id: string | null; name: string;
  messages: number; last_at: string; ready_at: string;
};

const clock = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' });

// Chats still inside the quiet window, so "Perlu dicek" never looks empty while a chat is on its way.
function WaitingList({ items, now }: { items: Waiting[]; now: number }) {
  return (
    <ul className="waiting" aria-live="polite">
      {items.map((w) => {
        const due = Date.parse(w.ready_at) <= now;
        const who = w.name || w.wa_number;
        return (
          <li key={w.wa_number} className="waiting-row">
            <span>
              <b>{w.messages} chat baru</b> dari {who}
            </span>
            <span className="small muted num">
              {due ? 'Lagi dibaca...' : `Dibaca jam ${clock.format(new Date(w.ready_at)).replace('.', ':')}`}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function DraftCard({
  draft, primary, onOpen, onDismissed,
}: { draft: Draft; primary: boolean; onOpen: () => void; onDismissed: () => void }) {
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
        <button type="button" className={primary ? 'btn primary' : 'btn'} onClick={onOpen} disabled={busy}>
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
  const waiting = useLoad(() => api<Waiting[]>('/inbox/waiting'), []);
  const [now, setNow] = useState(() => Date.now());
  const checkingRef = useRef(false);

  // Read WhatsApp chats that went quiet. Runs once when Inbox opens and again on "Cek chat baru";
  // the automatic run only speaks up when it found something or failed.
  async function checkNew(manual: boolean) {
    if (checkingRef.current) return;
    checkingRef.current = true;
    setChecking(true);
    if (manual) setCheckNote(null);
    try {
      const r = await api<{ processed: number }>('/inbox/process', { method: 'POST' });
      if (r.processed > 0) {
        setCheckNote(`${r.processed} percakapan baru dibaca.`);
        drafts.reload();
        if (tab === 'chats') chats.reload();
        notifyDraftsChanged();
      } else if (manual) {
        setCheckNote('Gak ada chat baru yang perlu dibaca.');
      }
    } catch (e) {
      setCheckNote(`Chat baru gagal dibaca. ${errorMessage(e)}`);
    } finally {
      checkingRef.current = false;
      setChecking(false);
      waiting.reload();
    }
  }

  // Poll the waiting list so a chat that arrives while Inbox is open shows up without a refresh.
  useEffect(() => {
    const id = window.setInterval(() => {
      setNow(Date.now());
      waiting.reload();
    }, 20000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // When the earliest waiting chat finishes its quiet window, read it right away.
  const nextReady = waiting.data?.reduce<number | null>((min, w) => {
    const t = Date.parse(w.ready_at);
    return min === null || t < min ? t : min;
  }, null) ?? null;
  useEffect(() => {
    if (nextReady === null) return;
    const id = window.setTimeout(() => {
      setNow(Date.now());
      checkNew(false);
    }, Math.max(0, nextReady - Date.now()) + 1500);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nextReady]);

  useEffect(() => {
    checkNew(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function draftsChanged() {
    drafts.reload();
    notifyDraftsChanged();
  }

  // One glowing button per screen: the next draft to check, or "Tempel chat" when none is shown.
  const draftsShown = tab === 'drafts' && (drafts.data?.length ?? 0) > 0;

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1>Inbox</h1>
          <p className="sub">Draft dari chat. Gak ada yang tersimpan sebelum kamu cek.</p>
        </div>
        <button type="button" className={draftsShown ? 'btn' : 'btn primary'} onClick={() => setPasting(true)}>
          Tempel chat
        </button>
      </div>

      <div className="inbox-bar">
        <div className="seg" role="group" aria-label="Isi inbox">
          <button type="button" aria-pressed={tab === 'drafts'} onClick={() => setTab('drafts')}>
            Perlu dicek{drafts.data ? ` (${drafts.data.length})` : ''}
          </button>
          <button type="button" aria-pressed={tab === 'chats'} onClick={() => setTab('chats')}>
            Semua chat
          </button>
        </div>
        <button type="button" className="btn ghost small" onClick={() => checkNew(true)} disabled={checking}>
          {checking ? 'Membaca chat...' : 'Cek chat baru'}
        </button>
      </div>
      {checkNote && <p className="ok-note" role="status">{checkNote}</p>}

      {tab === 'drafts' && (
        <>
          {drafts.error && <ErrorBox message={drafts.error} onRetry={drafts.reload} />}
          {drafts.loading && !drafts.data && <Loading label="Ngambil draft..." />}
          {waiting.data && waiting.data.length > 0 && <WaitingList items={waiting.data} now={now} />}
          {drafts.data && drafts.data.length === 0 && !(waiting.data && waiting.data.length > 0) && (
            <Empty>
              Semua draft udah dicek. Chat WhatsApp baru dibaca otomatis tiap Inbox dibuka, lalu muncul di sini jadi
              draft. Chat dari tempat lain bisa ditempel lewat Tempel chat.
            </Empty>
          )}
          {drafts.data?.map((d, i) => (
            <DraftCard
              key={d.id}
              draft={d}
              primary={i === 0}
              onOpen={() => setConfirming(d)}
              onDismissed={draftsChanged}
            />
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
                    <Link className="tap-link" to={`/pelanggan/${c.customer.id}`}>{c.customer.name ?? c.customer.wa_number}</Link>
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
            draftsChanged();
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
            draftsChanged();
          }}
        />
      )}
    </main>
  );
}
