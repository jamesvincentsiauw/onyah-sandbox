import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { notifyDraftsChanged } from '../lib/drafts';
import { dateTimeShort, draftKindLabel } from '../lib/format';
import type { ConfirmBody, Conversation, Draft } from '../lib/types';
import { jobTitle } from '../lib/format';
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

function countdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

// Chats still inside the quiet window, so "Perlu dicek" never looks empty while a chat is on its way.
function WaitingList({ items, now }: { items: Waiting[]; now: number }) {
  return (
    <ul className="waiting">
      {items.map((w) => {
        const due = Date.parse(w.ready_at) <= now;
        const who = w.name || w.wa_number;
        return (
          <li key={w.wa_number} className="waiting-row" aria-label={`${w.messages} chat baru dari ${who}, jadi draft setelah chat sepi`}>
            <span>
              <b>{w.messages} chat baru</b> dari {who}
            </span>
            <span className="small muted num">
              {due ? 'Lagi dibaca jadi draft...' : `Jadi draft dalam ${countdown(Date.parse(w.ready_at) - now)}`}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

// A cancel only takes effect when Sonia taps it: the unsaved order is dismissed or the saved video deleted.
function CancelCard({ draft, onDone }: { draft: Draft; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(() => crypto.randomUUID());
  const who = draft.customer.name ?? draft.customer.wa_number ?? 'Pengirim belum dikenal';
  const target = draft.cancel_target;
  const pendingDraft = target?.draft && target.draft.status === 'pending' ? target.draft : null;
  const savedDraft = target?.draft && target.draft.status === 'confirmed' ? target.draft : null;
  const job = target?.job && target.job.status !== 'delivered' ? target.job : null;

  async function run(body: ConfirmBody | null) {
    setBusy(true);
    setError(null);
    try {
      if (body) {
        await api(`/drafts/${draft.id}/confirm`, { method: 'POST', body, idempotencyKey: key });
      } else {
        await api<Draft>(`/drafts/${draft.id}/dismiss`, { method: 'POST' });
      }
      onDone();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  let what: string;
  let action: { label: string; body: ConfirmBody } | null = null;
  if (pendingDraft) {
    what = `Order yang belum disimpan: ${pendingDraft.summary}`;
    action = { label: 'Batalin order itu', body: { customer: {}, cancel: { draft_id: pendingDraft.id } } };
  } else if (job) {
    what = `Video yang udah disimpan: ${jobTitle(job)}. Kalau dibatalin, videonya dihapus dan kuotanya balik.`;
    action = { label: 'Hapus video itu', body: { customer: { id: job.customer_id }, cancel: { job_id: job.id } } };
  } else if (savedDraft) {
    what = `Ordernya udah disimpan sebelumnya: ${savedDraft.summary}. Hapus videonya dari halaman pelanggan kalau memang batal.`;
  } else {
    what = 'Onyah gak yakin order mana yang dibatalin. Cek chat-nya dulu.';
  }

  return (
    <article className="card cancel-card">
      <div className="card-head">
        <h3>
          Kayaknya customer batal <span className="muted small">· {who}</span>
        </h3>
        <span className="small muted num">{dateTimeShort(draft.created_at)}</span>
      </div>
      <p>{draft.summary}</p>
      <p className="notice danger">{what}</p>
      {draft.messages.length > 0 && <Chat messages={draft.messages} initial={3} />}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="btn-row">
        {action ? (
          <button type="button" className="btn danger" onClick={() => run(action!.body)} disabled={busy}>
            {busy ? 'Menyimpan...' : action.label}
          </button>
        ) : (
          <button type="button" className="btn" onClick={() => run({ customer: {}, cancel: {} })} disabled={busy}>
            {busy ? 'Menyimpan...' : 'Udah dicek'}
          </button>
        )}
        <button type="button" className="btn ghost" onClick={() => run(null)} disabled={busy}>
          Bukan batal
        </button>
      </div>
    </article>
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
      {draft.cancelled_by && (
        <p className="notice danger">Customer kayaknya batalin order ini di chat berikutnya. Cek kartu batal di atas.</p>
      )}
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
      // The manual check skips the quiet window: Sonia tapping it means she wants the drafts now.
      const r = await api<{ processed: number }>(manual ? '/inbox/process?now=1' : '/inbox/process', { method: 'POST' });
      if (r.processed > 0) {
        setCheckNote(`${r.processed} percakapan baru dibaca.`);
        drafts.reload();
        if (tab === 'chats') chats.reload();
        notifyDraftsChanged();
      } else if (manual) {
        setCheckNote('Gak ada chat baru.');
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

  const hasWaiting = (waiting.data?.length ?? 0) > 0;
  useEffect(() => {
    if (!hasWaiting) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasWaiting]);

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
          {waiting.data && waiting.data.length > 0 && (
            <>
              <WaitingList items={waiting.data} now={now} />
              <p className="small muted">
                Chat dibaca setelah sepi beberapa menit, biar pesan beruntun jadi satu draft. Tap Cek chat baru
                kalau mau langsung dibaca sekarang.
              </p>
            </>
          )}
          {drafts.data && drafts.data.length === 0 && !(waiting.data && waiting.data.length > 0) && (
            <Empty>
              Semua draft udah dicek. Chat WhatsApp baru dibaca otomatis tiap Inbox dibuka, lalu muncul di sini jadi
              draft. Chat dari tempat lain bisa ditempel lewat Tempel chat.
            </Empty>
          )}
          {drafts.data?.map((d, i) => d.kind === 'cancel' ? (
            <CancelCard key={d.id} draft={d} onDone={draftsChanged} />
          ) : (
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
