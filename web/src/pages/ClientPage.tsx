import { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError, errorMessage } from '../lib/api';
import { isWeekend, linesText, periodLabel } from '../lib/clients';
import { addDays, dateLong, dateShort, dateTimeShort, dayNum, monthShort, rupiah, todayYmd, weekdayShort } from '../lib/format';
import type { ClientDetail, ClientEntry, ClientInvoice, ClientNote, DailyCharge } from '../lib/types';
import { useLoad } from '../lib/useLoad';
import { ClientNoteCard } from '../components/ClientNoteCard';
import { DailySheet, DeleteItemSheet, EntrySheet, PasteNoteSheet, RatesSheet } from '../components/ClientSheets';
import { Empty, ErrorBox, Loading } from '../components/States';

type Open = null | 'entry' | 'daily' | 'paste' | 'rates';
type Doomed = { kind: 'entry'; entry: ClientEntry } | { kind: 'daily'; charge: DailyCharge };
type Msg = { ok: boolean; text: string } | null;

function Chevron({ dir }: { dir: 'left' | 'right' }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
      strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={dir === 'left' ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7'} />
    </svg>
  );
}

function StatusLine({ msg }: { msg: Msg }) {
  return (
    <div role="status" aria-live="polite">
      {msg && <p className={msg.ok ? 'ok-note' : 'form-error'}>{msg.text}</p>}
    </div>
  );
}

// Entries and daily charges merged per day, newest day first: Sonia logs as she goes, so the
// day she is adding to is the one she wants to see without scrolling.
function byDay(d: ClientDetail) {
  const days = new Map<string, { entries: ClientEntry[]; daily: DailyCharge[] }>();
  const slot = (date: string) => {
    let s = days.get(date);
    if (!s) days.set(date, (s = { entries: [], daily: [] }));
    return s;
  };
  d.entries.forEach((e) => slot(e.entry_date).entries.push(e));
  d.daily_charges.forEach((c) => slot(c.date).daily.push(c));
  return [...days.entries()].sort((a, b) => b[0].localeCompare(a[0]));
}

async function fetchPdf(inv: ClientInvoice): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(`/api/client-invoices/${inv.id}/pdf`, { credentials: 'same-origin' });
  } catch {
    throw new Error('Tidak bisa terhubung ke server. Cek koneksi internet, lalu coba lagi.');
  }
  if (!res.ok) {
    let message = 'PDF invoice gagal diambil. Coba lagi sebentar.';
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      message = body.error?.message ?? message;
    } catch {
      // Not JSON; keep the default message.
    }
    throw new Error(message);
  }
  return res.blob();
}

function InvoiceCard({
  clientId, detail, primary, onChanged,
}: { clientId: string; detail: ClientDetail; primary: boolean; onChanged: () => void }) {
  const inv = detail.invoice;
  const stale = !!inv && inv.total !== detail.total;
  const empty = detail.entries.length === 0 && detail.daily_charges.length === 0;
  const [busy, setBusy] = useState<null | 'make' | 'open' | 'share' | 'send'>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const cache = useRef<Blob | null>(null);
  const urls = useRef<string[]>([]);

  // Any reload of the period may change the PDF, so the cached copy goes with it.
  useEffect(() => {
    cache.current = null;
    setFallbackUrl(null);
  }, [detail]);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);
  // An old "sent" or "ready" line is misleading once the invoice no longer matches the period.
  useEffect(() => {
    if (stale) setMsg(null);
  }, [stale]);

  async function pdf(): Promise<Blob> {
    if (!cache.current && inv) cache.current = await fetchPdf(inv);
    return cache.current!;
  }

  async function make() {
    setBusy('make');
    setMsg(null);
    try {
      const made = await api<ClientInvoice>(`/clients/${clientId}/invoices`, { method: 'POST', body: { period_end: detail.period.end } });
      setMsg({ ok: true, text: `Invoice ${made.number} siap, total ${rupiah(made.total)}.` });
      onChanged();
    } catch (e) {
      setMsg({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }

  async function open() {
    if (!inv) return;
    setMsg(null);
    // Opened inside the tap so the browser does not treat it as a popup; filled once the PDF arrives.
    const win = cache.current ? null : window.open('', '_blank');
    setBusy('open');
    try {
      const url = URL.createObjectURL(await pdf());
      urls.current.push(url);
      if (win) win.location.href = url;
      else if (!window.open(url, '_blank')) setFallbackUrl(url);
    } catch (e) {
      win?.close();
      setMsg({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }

  async function share() {
    if (!inv) return;
    setMsg(null);
    setBusy('share');
    try {
      const file = new File([await pdf()], `${inv.number}.pdf`, { type: 'application/pdf' });
      if (navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: inv.number });
        } catch (e) {
          if (e instanceof DOMException && e.name === 'AbortError') return;
          if (e instanceof DOMException && e.name === 'NotAllowedError') {
            setMsg({ ok: true, text: 'PDF udah siap. Tap Bagikan sekali lagi buat buka menu share.' });
            return;
          }
          throw e;
        }
      } else {
        const url = URL.createObjectURL(file);
        urls.current.push(url);
        const a = document.createElement('a');
        a.href = url;
        a.download = file.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setMsg({ ok: true, text: `Browser ini gak bisa share file, jadi PDF-nya diunduh: ${file.name}.` });
      }
    } catch (e) {
      setMsg({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }

  async function send() {
    if (!inv) return;
    setMsg(null);
    setBusy('send');
    try {
      const r = await api<{ sent: number }>(`/client-invoices/${inv.id}/send`, { method: 'POST' });
      setMsg({ ok: true, text: r.sent > 1 ? `Invoice dikirim ke ${r.sent} nomor WA Sonia.` : 'Invoice dikirim ke WA Sonia.' });
      onChanged();
    } catch (e) {
      // window_closed carries its own instructions from the API; show it word for word.
      setMsg({ ok: false, text: e instanceof ApiError ? e.message : errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card" aria-labelledby="inv-h">
      <div className="card-head">
        <h2 id="inv-h">Invoice</h2>
        {inv && <span className="small muted num">{inv.number}</span>}
      </div>

      {!inv && (
        <>
          <p className="small muted">
            {empty
              ? 'Invoice bisa dibikin setelah ada item di periode ini.'
              : `Belum ada invoice buat periode ini. Total yang bakal ditagih ${rupiah(detail.total)}.`}
          </p>
          <button type="button" className={primary ? 'btn primary' : 'btn'} onClick={make} disabled={busy !== null || empty}>
            {busy === 'make' ? 'Bikin invoice...' : 'Bikin invoice'}
          </button>
        </>
      )}

      {inv && (
        <>
          <dl className="kv">
            <dt>Total invoice</dt>
            <dd>{rupiah(inv.total)}</dd>
            <dt>Dibikin</dt>
            <dd>{dateTimeShort(inv.created_at)}</dd>
            <dt>WA Sonia</dt>
            <dd>{inv.sent_at ? `Terakhir dikirim ${dateTimeShort(inv.sent_at)}` : 'Belum dikirim'}</dd>
          </dl>
          {stale ? (
            <>
              <p className="notice">
                Item periode ini berubah setelah invoice dibikin: invoice {rupiah(inv.total)}, periode sekarang{' '}
                {rupiah(detail.total)}. Bikin ulang dulu supaya totalnya sama, nomornya tetap.
              </p>
              <button type="button" className={primary ? 'btn primary' : 'btn'} onClick={make} disabled={busy !== null}>
                {busy === 'make' ? 'Bikin ulang...' : 'Bikin ulang'}
              </button>
            </>
          ) : (
            <div className="action-stack">
              <button type="button" className="btn" onClick={send} disabled={busy !== null}>
                {busy === 'send' ? 'Mengirim...' : 'Kirim ke WA Sonia'}
              </button>
              <div className="btn-pair">
                <button type="button" className="btn" onClick={open} disabled={busy !== null}>
                  {busy === 'open' ? 'Ngambil PDF...' : 'Buka PDF'}
                </button>
                <button type="button" className="btn" onClick={share} disabled={busy !== null}>
                  {busy === 'share' ? 'Ngambil PDF...' : 'Bagikan'}
                </button>
              </div>
            </div>
          )}
          {fallbackUrl && (
            <a className="tap-link" href={fallbackUrl} target="_blank" rel="noreferrer">
              Browser nahan tab baru. Tap di sini buat buka {inv.number}.pdf
            </a>
          )}
        </>
      )}
      <StatusLine msg={msg} />
    </section>
  );
}

export function ClientPage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const end = params.get('end') ?? '';
  const detail = useLoad(() => api<ClientDetail>(`/clients/${id}${end ? `?end=${end}` : ''}`), [id, end]);
  const notes = useLoad(() => api<ClientNote[]>('/client-notes?status=pending'), [id]);
  const [open, setOpen] = useState<Open>(null);
  const [doomed, setDoomed] = useState<Doomed | null>(null);
  const [msg, setMsg] = useState<Msg>(null);

  const d = detail.data;
  const today = todayYmd();
  const isCurrent = !!d && d.period.start <= today && today <= d.period.end;
  const mine = (notes.data ?? []).filter((n) => n.client_id === id);
  const hasRates = !!d && d.rates.some((r) => r.active);
  const count = d ? d.entries.length : 0;
  const dailyCount = d ? d.daily_charges.length : 0;

  // One glowing button per screen: a pending note first, then adding items in the running
  // period, otherwise the invoice.
  const primary: 'note' | 'add' | 'invoice' = mine.length > 0 ? 'note' : isCurrent && hasRates ? 'add' : 'invoice';

  const goto = (endDay: string | null) => {
    setMsg(null);
    setParams(endDay ? { end: endDay } : {}, { replace: true });
  };

  const changed = (text?: string) => {
    setOpen(null);
    if (text) setMsg({ ok: true, text });
    detail.reload();
    notes.reload();
  };

  async function remove(x: Doomed) {
    if (x.kind === 'entry') await api(`/client-entries/${x.entry.id}`, { method: 'DELETE' });
    else await api(`/clients/${id}/daily/${x.charge.date}/${encodeURIComponent(x.charge.code)}`, { method: 'DELETE' });
    setDoomed(null);
    changed('Item dihapus.');
  }

  return (
    <main className="page">
      <Link to="/klien" className="back">
        Semua klien bulanan
      </Link>

      {detail.error && <ErrorBox message={detail.error} onRetry={detail.reload} />}
      {detail.loading && !d && <Loading label="Ngambil data periode..." />}

      {d && (
        <>
          <div className="page-head">
            <div style={{ minWidth: 0 }}>
              <h1 className="ellipsis">{d.client.name}</h1>
              <p className="sub">Invoice tiap tanggal {d.client.invoice_day}</p>
            </div>
            <button type="button" className="btn" onClick={() => setOpen('rates')}>
              Price list
            </button>
          </div>

          <section className="section" aria-label="Periode tagihan">
            <div className="period-bar">
              <button type="button" className="icon-btn" aria-label="Periode sebelumnya" onClick={() => goto(addDays(d.period.start, -1))}>
                <Chevron dir="left" />
              </button>
              <p className="period-label num">
                <small>{isCurrent ? 'Periode sekarang' : 'Periode'}</small>
                {periodLabel(d.period)}
              </p>
              <button
                type="button"
                className="icon-btn"
                aria-label="Periode berikutnya"
                onClick={() => goto(addDays(d.period.end, 1))}
                disabled={isCurrent || d.period.end > today}
              >
                <Chevron dir="right" />
              </button>
            </div>
            {!isCurrent && (
              <button type="button" className="btn small" onClick={() => goto(null)} style={{ alignSelf: 'center' }}>
                Balik ke periode sekarang
              </button>
            )}
            {detail.loading && <Loading label="Ngambil periode..." />}

            <div className="card total-card">
              <span className="small muted">{isCurrent ? 'Total sejauh ini' : 'Total periode ini'}</span>
              <span className="big-total">{rupiah(d.total)}</span>
              <span className="small muted">
                {count} item{dailyCount > 0 ? `, ${dailyCount} ongkos harian` : ''}
              </span>
            </div>
          </section>

          <StatusLine msg={msg} />

          {notes.error && <p className="form-error">Catatan yang nunggu dicek gagal dimuat: {notes.error}</p>}
          {mine.length > 0 && (
            <section className="section">
              <div className="section-head">
                <h2>Catatan nunggu dicek</h2>
                <span className="count">{mine.length}</span>
              </div>
              {mine.map((n, i) => (
                <ClientNoteCard key={n.id} note={n} primary={i === 0} onDone={(t) => changed(t)} />
              ))}
            </section>
          )}

          {!hasRates ? (
            <Empty
              action={
                <button type="button" className="btn small" onClick={() => setOpen('rates')}>
                  Isi price list
                </button>
              }
            >
              Price list klien ini belum ada yang aktif, jadi item belum bisa dihitung harganya.
            </Empty>
          ) : (
            <div className="btn-row">
              <button type="button" className={primary === 'add' ? 'btn primary' : 'btn'} onClick={() => setOpen('entry')}>
                Tambah item
              </button>
              <button type="button" className="btn" onClick={() => setOpen('daily')}>
                Tambah ongkos harian
              </button>
              <button type="button" className="btn" onClick={() => setOpen('paste')}>
                Tempel catatan
              </button>
            </div>
          )}

          <section className="section" aria-labelledby="items-h">
            <h2 id="items-h">Item periode ini</h2>
            {count + dailyCount === 0 ? (
              <Empty>
                {isCurrent
                  ? 'Belum ada item di periode ini. Tambah item, tempel catatan, atau forward catatan dari WhatsApp kamu.'
                  : 'Gak ada item di periode ini.'}
              </Empty>
            ) : (
              <ul className="day-groups">
                {byDay(d).map(([date, g]) => {
                  const sub = g.entries.reduce((s, e) => s + e.amount, 0) + g.daily.reduce((s, c) => s + c.amount, 0);
                  return (
                    <li key={date} className="day-group" aria-label={dateLong(date)}>
                      <div className={'day-date' + (isWeekend(date) ? ' weekend' : '')} aria-hidden="true">
                        <span className="wd">{weekdayShort(date)}</span>
                        <span className="dn">{dayNum(date)}</span>
                        <span className="wd">{monthShort(date)}</span>
                      </div>
                      <ul className="items">
                        {g.entries.map((e) => {
                          const title = e.lines.length ? linesText(e.lines) : e.base_code;
                          return (
                            <li key={e.id} className="item-row">
                              <span className="item-main">
                                <span className="item-title">{title}</span>
                                {e.description && <span className="item-desc">{e.description}</span>}
                              </span>
                              <span className="item-amt">{rupiah(e.amount)}</span>
                              <button
                                type="button"
                                className="btn ghost small"
                                aria-label={`Hapus ${title}, ${dateShort(date)}`}
                                onClick={() => setDoomed({ kind: 'entry', entry: e })}
                              >
                                Hapus
                              </button>
                            </li>
                          );
                        })}
                        {g.daily.map((c) => (
                          <li key={c.code} className="item-row">
                            <span className="item-main">
                              <span className="item-title">{c.label}</span>
                              <span className="item-desc">Ongkos harian, sekali per hari</span>
                            </span>
                            <span className="item-amt">{rupiah(c.amount)}</span>
                            <button
                              type="button"
                              className="btn ghost small"
                              aria-label={`Hapus ${c.label}, ${dateShort(date)}`}
                              onClick={() => setDoomed({ kind: 'daily', charge: c })}
                            >
                              Hapus
                            </button>
                          </li>
                        ))}
                        {g.entries.length + g.daily.length > 1 && (
                          <li className="day-sum">
                            <span>Subtotal {dateShort(date)}</span>
                            <span className="num">{rupiah(sub)}</span>
                          </li>
                        )}
                      </ul>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <InvoiceCard clientId={id} detail={d} primary={primary === 'invoice'} onChanged={() => detail.reload()} />
        </>
      )}

      {d && open === 'entry' && (
        <EntrySheet clientId={id} rates={d.rates} onClose={() => setOpen(null)} onSaved={(e) => changed(`Item ${linesText(e.lines)} disimpan, ${rupiah(e.amount)}.`)} />
      )}
      {d && open === 'daily' && (
        <DailySheet clientId={id} rates={d.rates} onClose={() => setOpen(null)} onSaved={() => changed('Ongkos harian disimpan.')} />
      )}
      {d && open === 'rates' && (
        <RatesSheet clientId={id} rates={d.rates} onClose={() => setOpen(null)} onSaved={() => changed('Price list disimpan. Item yang udah ada gak berubah.')} />
      )}
      {open === 'paste' && (
        <PasteNoteSheet
          onClose={() => {
            setOpen(null);
            notes.reload();
          }}
          onDone={(t) => changed(t)}
        />
      )}
      {doomed && (
        <DeleteItemSheet
          title="Hapus item?"
          what={
            doomed.kind === 'entry'
              ? `${doomed.entry.lines.length ? linesText(doomed.entry.lines) : doomed.entry.base_code}, ${dateLong(doomed.entry.entry_date)}, ${rupiah(doomed.entry.amount)}. Total periode berkurang segitu.`
              : `${doomed.charge.label}, ${dateLong(doomed.charge.date)}, ${rupiah(doomed.charge.amount)}. Total periode berkurang segitu.`
          }
          onClose={() => setDoomed(null)}
          onConfirm={() => remove(doomed)}
        />
      )}
    </main>
  );
}
