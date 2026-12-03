import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { addonLabel, rupiah, serviceLabel, waDigits, waDisplay } from '../lib/format';
import { currentSubscription, enablePush, pushSupport } from '../lib/push';
import type { Prices, Settings } from '../lib/types';
import { useLoad } from '../lib/useLoad';
import { ErrorBox, Loading } from '../components/States';

const PRICE_FIELDS: { key: keyof Prices; label: string }[] = [
  { key: 'single', label: serviceLabel.single },
  { key: 'pkg10', label: serviceLabel.pkg10 },
  { key: 'pkg20', label: serviceLabel.pkg20 },
  { key: 'regular', label: addonLabel.regular },
  { key: 'next_day', label: addonLabel.next_day },
  { key: 'same_day', label: addonLabel.same_day },
  { key: 'instant', label: addonLabel.instant },
];

// Older API responses may lack the monthly-client fields; fill them so the forms stay controlled.
function withDefaults(x: Settings): Settings {
  return {
    ...x,
    owner_numbers: x.owner_numbers ?? [],
    business_name: x.business_name ?? '',
    invoice_bank: x.invoice_bank ?? '',
    invoice_footer: x.invoice_footer ?? '',
  };
}

const numbersOf = (text: string) =>
  text
    .split('\n')
    .map((l) => waDigits(l))
    .filter(Boolean);

type SectionKey = 'harga' | 'deadline' | 'chat' | 'nomor' | 'invoice' | 'notifikasi' | 'password';

const TITLES: Record<SectionKey, string> = {
  harga: 'Harga paket dan add-on',
  deadline: 'Aturan deadline',
  chat: 'Chat WhatsApp',
  nomor: 'Nomor WA Sonia',
  invoice: 'Invoice klien bulanan',
  notifikasi: 'Notifikasi rekap harian',
  password: 'Ganti password',
};

// One line under each row: the current value, so Sonia sees what is set without opening it.
function summaries(s: Settings, pushOn: boolean | null): Record<SectionKey, { text: string; missing?: boolean }> {
  const priced = Object.values(s.prices).some((v) => v > 0);
  return {
    harga: priced
      ? { text: `Paket 10 ${rupiah(s.prices.pkg10)}, Instant +${rupiah(s.prices.instant)}` }
      : { text: 'Belum diisi, semua masih Rp0', missing: true },
    deadline: { text: `Instant ${s.instant_hours} jam, Same day sampai ${s.same_day_cutoff}` },
    chat: { text: `Dibaca setelah sepi ${s.quiet_minutes} menit` },
    nomor: s.owner_numbers.length
      ? { text: s.owner_numbers.map(waDisplay).join(', ') }
      : { text: 'Belum diisi', missing: true },
    invoice: s.business_name && s.invoice_bank
      ? { text: s.business_name }
      : { text: 'Nama usaha atau rekening belum diisi', missing: true },
    notifikasi: { text: pushOn === null ? 'Ngecek...' : pushOn ? 'Nyala di perangkat ini' : 'Mati di perangkat ini' },
    password: { text: 'Ubah password login kamu' },
  };
}

const GROUPS: { title: string; keys: SectionKey[] }[] = [
  { title: 'Order dan deadline', keys: ['harga', 'deadline', 'chat'] },
  { title: 'Klien bulanan', keys: ['nomor', 'invoice'] },
  { title: 'Perangkat dan akun', keys: ['notifikasi', 'password'] },
];

export function SettingsPage() {
  const { user, setUser } = useAuth();
  const settings = useLoad(() => api<Settings>('/settings'), []);
  const [pushOn, setPushOn] = useState<boolean | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    currentSubscription().then((sub) => setPushOn(!!sub)).catch(() => setPushOn(false));
  }, []);

  async function logout() {
    setLoggingOut(true);
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch {
      // Logging out locally is still right even if the request failed.
    }
    setUser(null);
  }

  const sum = settings.data ? summaries(withDefaults(settings.data), pushOn) : null;

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1>Atur</h1>
          <p className="sub">Masuk sebagai {user.name}</p>
        </div>
      </div>

      {settings.error && <ErrorBox message={settings.error} onRetry={settings.reload} />}
      {settings.loading && !settings.data && <Loading label="Ngambil pengaturan..." />}
      {sum &&
        GROUPS.map((g) => (
          <section className="set-group" key={g.title} aria-labelledby={`grp-${g.keys[0]}`}>
            <h2 id={`grp-${g.keys[0]}`} className="set-group-title">
              {g.title}
            </h2>
            <ul className="set-list">
              {g.keys.map((k) => (
                <li key={k}>
                  <Link to={`/atur/${k}`} className="set-row">
                    <span className="set-row-text">
                      <span className="set-row-title">{TITLES[k]}</span>
                      <span className={sum[k].missing ? 'set-row-sum missing' : 'set-row-sum'}>{sum[k].text}</span>
                    </span>
                    <svg className="set-chev" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                      <path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}

      <section className="set-group">
        <ul className="set-list">
          <li>
            <button type="button" className="set-row set-row-danger" onClick={logout} disabled={loggingOut}>
              <span className="set-row-title">{loggingOut ? 'Keluar...' : 'Keluar dari Onyah'}</span>
            </button>
          </li>
        </ul>
      </section>
    </main>
  );
}

function SectionShell({ title, intro, children }: { title: string; intro?: string; children: ReactNode }) {
  return (
    <main className="page">
      <Link to="/atur" className="back">
        Semua pengaturan
      </Link>
      <div className="page-head">
        <div>
          <h1>{title}</h1>
          {intro && <p className="sub">{intro}</p>}
        </div>
      </div>
      {children}
    </main>
  );
}

// A section form saves only its own fields: the API keeps every field the body leaves out.
function useSectionSave() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  async function save(body: Partial<Settings>, after?: (s: Settings) => void) {
    setPending(true);
    setError(null);
    setSaved(false);
    try {
      const s = withDefaults(await api<Settings>('/settings', { method: 'PUT', body }));
      after?.(s);
      setSaved(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPending(false);
    }
  }
  const touch = () => {
    setSaved(false);
    setError(null);
  };
  return { pending, error, saved, save, touch };
}

function SaveBar({ pending, error, saved }: { pending: boolean; error: string | null; saved: boolean }) {
  return (
    <>
      {error && (
        <p className="notice danger" role="alert">
          {error}
        </p>
      )}
      {saved && (
        <p className="notice success" role="status">
          Tersimpan.
        </p>
      )}
      <button type="submit" className="btn primary block" disabled={pending}>
        {pending ? 'Menyimpan...' : 'Simpan'}
      </button>
    </>
  );
}

function PricesForm({ initial }: { initial: Settings }) {
  const [prices, setPrices] = useState<Prices>(initial.prices);
  const st = useSectionSave();
  const set = (k: keyof Prices, v: string) => {
    st.touch();
    setPrices((cur) => ({ ...cur, [k]: v === '' ? 0 : Math.round(Number(v)) }));
  };
  const row = (f: { key: keyof Prices; label: string }) => (
    <label className="field" key={f.key}>
      <span>{f.label}</span>
      <input type="number" inputMode="numeric" min={0} value={prices[f.key] || ''} placeholder="0" onChange={(e) => set(f.key, e.target.value)} />
    </label>
  );
  return (
    <form className="card form-stack" onSubmit={(e: FormEvent) => { e.preventDefault(); st.save({ prices }, (s) => setPrices(s.prices)); }}>
      <h2 className="set-sub">Paket</h2>
      <div className="field-row">{PRICE_FIELDS.slice(0, 3).map(row)}</div>
      <h2 className="set-sub">Add-on per video</h2>
      <div className="field-row">{PRICE_FIELDS.slice(3).map(row)}</div>
      <p className="small muted">Harga ini jadi isian awal pas catat paket atau video baru. Paket dan video yang udah tercatat gak berubah.</p>
      <SaveBar {...st} />
    </form>
  );
}

function DeadlineForm({ initial }: { initial: Settings }) {
  const [v, setV] = useState({
    instant_hours: initial.instant_hours,
    same_day_cutoff: initial.same_day_cutoff,
    expiry_warning_days: initial.expiry_warning_days,
    end_of_day_note: initial.end_of_day_note,
  });
  const st = useSectionSave();
  const set = (patch: Partial<typeof v>) => {
    st.touch();
    setV((cur) => ({ ...cur, ...patch }));
  };
  return (
    <form className="card form-stack" onSubmit={(e: FormEvent) => { e.preventDefault(); st.save(v); }}>
      <label className="field">
        <span>Instant selesai berapa jam setelah raw masuk</span>
        <input type="number" inputMode="numeric" min={1} max={24} value={v.instant_hours} onChange={(e) => set({ instant_hours: Number(e.target.value) })} />
      </label>
      <label className="field">
        <span>Same day: raw paling telat masuk jam</span>
        <input type="time" value={v.same_day_cutoff} onChange={(e) => set({ same_day_cutoff: e.target.value })} />
      </label>
      <label className="field">
        <span>Ingatkan paket mau habis, berapa hari sebelumnya</span>
        <input type="number" inputMode="numeric" min={0} max={30} value={v.expiry_warning_days} onChange={(e) => set({ expiry_warning_days: Number(e.target.value) })} />
      </label>
      <label className="field">
        <span>Jam selesai kerja (catatan aja)</span>
        <input type="time" value={v.end_of_day_note} onChange={(e) => set({ end_of_day_note: e.target.value })} />
      </label>
      <p className="small muted">Reguler dihitung 3 hari kerja. Next day dan Same day juga lewati Sabtu dan Minggu.</p>
      <SaveBar {...st} />
    </form>
  );
}

function ChatForm({ initial }: { initial: Settings }) {
  const [quiet, setQuiet] = useState(initial.quiet_minutes);
  const st = useSectionSave();
  return (
    <form className="card form-stack" onSubmit={(e: FormEvent) => { e.preventDefault(); st.save({ quiet_minutes: quiet }); }}>
      <label className="field">
        <span>Tunggu chat sepi sebelum dibaca (menit)</span>
        <input type="number" inputMode="numeric" min={0} max={60} value={quiet} onChange={(e) => { st.touch(); setQuiet(Number(e.target.value)); }} />
      </label>
      <p className="small muted">
        Pesan yang dikirim beruntun dibaca jadi satu draft. Makin pendek, draft makin cepat muncul, tapi chat yang diketik pelan bisa kepecah jadi dua draft.
      </p>
      <SaveBar {...st} />
    </form>
  );
}

function OwnerForm({ initial }: { initial: Settings }) {
  // Kept as typed so a half-written line is not reformatted under the cursor; parsed on save.
  const [text, setText] = useState(initial.owner_numbers.join('\n'));
  const st = useSectionSave();
  return (
    <form className="card form-stack" onSubmit={(e: FormEvent) => { e.preventDefault(); st.save({ owner_numbers: numbersOf(text) }, (s) => setText(s.owner_numbers.join('\n'))); }}>
      <label className="field">
        <span>Nomor WA, satu per baris</span>
        <textarea rows={3} value={text} placeholder="62812..." onChange={(e) => { st.touch(); setText(e.target.value); }} />
      </label>
      <p className="small muted">
        Pesan dari nomor ini ke nomor bisnis dibaca jadi catatan klien bulanan, bukan order pelanggan. Invoice juga dikirim ke nomor ini. Awalan 0 otomatis jadi 62.
      </p>
      <SaveBar {...st} />
    </form>
  );
}

function InvoiceForm({ initial }: { initial: Settings }) {
  const [v, setV] = useState({ business_name: initial.business_name, invoice_bank: initial.invoice_bank, invoice_footer: initial.invoice_footer });
  const st = useSectionSave();
  const set = (patch: Partial<typeof v>) => {
    st.touch();
    setV((cur) => ({ ...cur, ...patch }));
  };
  return (
    <form className="card form-stack" onSubmit={(e: FormEvent) => { e.preventDefault(); st.save(v); }}>
      <label className="field">
        <span>Nama usaha, buat kop invoice</span>
        <input value={v.business_name} onChange={(e) => set({ business_name: e.target.value })} />
      </label>
      <label className="field">
        <span>Info pembayaran: bank, nomor rekening, atas nama</span>
        <textarea rows={3} value={v.invoice_bank} onChange={(e) => set({ invoice_bank: e.target.value })} />
      </label>
      <label className="field">
        <span>Catatan kaki invoice (opsional)</span>
        <textarea rows={2} value={v.invoice_footer} placeholder="Misalnya batas waktu pembayaran" onChange={(e) => set({ invoice_footer: e.target.value })} />
      </label>
      <p className="small muted">Muncul di setiap PDF invoice klien bulanan.</p>
      <SaveBar {...st} />
    </form>
  );
}

const INTROS: Partial<Record<SectionKey, string>> = {
  harga: 'Isian awal buat paket dan add-on pelanggan biasa.',
  deadline: 'Dipakai buat ngitung deadline otomatis setelah raw masuk.',
  chat: 'Kapan chat pelanggan dibaca jadi draft.',
  nomor: 'Nomor yang dianggap Sonia.',
  invoice: 'Data yang muncul di PDF invoice.',
};

export function SettingsSection() {
  const { section } = useParams();
  const navigate = useNavigate();
  const key = section as SectionKey;
  const settings = useLoad(() => api<Settings>('/settings'), []);
  useEffect(() => {
    if (!(key in TITLES)) navigate('/atur', { replace: true });
  }, [key, navigate]);
  if (!(key in TITLES)) return null;

  const needsSettings = key !== 'notifikasi' && key !== 'password';
  const s = settings.data ? withDefaults(settings.data) : null;
  return (
    <SectionShell title={TITLES[key]} intro={INTROS[key]}>
      {key === 'notifikasi' && <PushCard />}
      {key === 'password' && <PasswordCard />}
      {needsSettings && settings.error && <ErrorBox message={settings.error} onRetry={settings.reload} />}
      {needsSettings && settings.loading && !s && <Loading label="Ngambil pengaturan..." />}
      {needsSettings && s && key === 'harga' && <PricesForm initial={s} />}
      {needsSettings && s && key === 'deadline' && <DeadlineForm initial={s} />}
      {needsSettings && s && key === 'chat' && <ChatForm initial={s} />}
      {needsSettings && s && key === 'nomor' && <OwnerForm initial={s} />}
      {needsSettings && s && key === 'invoice' && <InvoiceForm initial={s} />}
    </SectionShell>
  );
}

function PushCard() {
  const support = pushSupport();
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<'enable' | 'test' | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    currentSubscription().then((s) => setOn(!!s)).catch(() => setOn(false));
  }, []);

  async function enable() {
    setBusy('enable');
    setMsg(null);
    try {
      await enablePush();
      setOn(true);
      setMsg({ ok: true, text: 'Notifikasi nyala. Rekap harian bakal masuk sekali sehari.' });
    } catch (e) {
      setMsg({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }

  async function test() {
    setBusy('test');
    setMsg(null);
    try {
      const r = await api<{ sent: number }>('/push/test', { method: 'POST' });
      setMsg(
        r.sent > 0
          ? { ok: true, text: `Notifikasi tes dikirim ke ${r.sent} perangkat.` }
          : { ok: false, text: 'Belum ada perangkat yang terdaftar. Nyalakan notifikasi dulu.' },
      );
    } catch (e) {
      setMsg({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card">
      {!support.ok && support.reason === 'ios-not-installed' && (
        <p className="notice">
          Di iPhone, notifikasi cuma jalan kalau Onyah udah ditambah ke Home Screen. Buka halaman ini di Safari, tap
          tombol Share, pilih "Add to Home Screen", lalu buka Onyah dari Home Screen dan nyalakan di sini.
        </p>
      )}
      {!support.ok && support.reason === 'unsupported' && (
        <p className="muted">Browser ini gak dukung notifikasi push.</p>
      )}
      {!support.ok && support.reason === 'denied' && (
        <p className="notice">Notifikasi diblokir. Nyalakan lagi lewat pengaturan browser atau Settings HP.</p>
      )}
      {support.ok && (
        <>
          <p className="small muted">
            {on ? 'Notifikasi udah nyala di perangkat ini.' : 'Rekap deadline, yang telat, dan yang belum bayar, dikirim sekali sehari.'}
          </p>
          <div className="btn-row">
            {!on && (
              <button type="button" className="btn primary" onClick={enable} disabled={busy !== null}>
                {busy === 'enable' ? 'Menyalakan...' : 'Nyalakan notifikasi'}
              </button>
            )}
            <button type="button" className="btn" onClick={test} disabled={busy !== null}>
              {busy === 'test' ? 'Mengirim...' : 'Kirim notifikasi tes'}
            </button>
          </div>
        </>
      )}
      {msg && (
        <p className={msg.ok ? 'ok-note' : 'form-error'} role={msg.ok ? 'status' : 'alert'}>
          {msg.text}
        </p>
      )}
    </section>
  );
}

function PasswordCard() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const longEnough = next.length >= 10;
  const matches = again.length > 0 && again === next;
  const ready = current.length > 0 && longEnough && matches && !pending;

  // Typing again hides the last result so an old message never sits next to new input.
  function edit(set: (v: string) => void) {
    return (e: React.ChangeEvent<HTMLInputElement>) => {
      set(e.target.value);
      setError(null);
      setDone(false);
    };
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setPending(true);
    setError(null);
    try {
      await api('/auth/password', { method: 'POST', body: { current_password: current, new_password: next } });
      setCurrent('');
      setNext('');
      setAgain('');
      setDone(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="card">
      <form className="form-stack" onSubmit={submit} noValidate>
        <label className="field">
          <span>Password lama</span>
          <input type="password" autoComplete="current-password" value={current} onChange={edit(setCurrent)} />
        </label>
        <div className="field">
          <label htmlFor="pw-new">Password baru</label>
          <input id="pw-new" type="password" autoComplete="new-password" value={next} onChange={edit(setNext)} aria-describedby="pw-len" />
          <span id="pw-len" className={next && !longEnough ? 'field-hint bad' : 'field-hint'}>
            {next ? (longEnough ? 'Panjangnya udah cukup.' : `${next.length} dari minimal 10 karakter.`) : 'Minimal 10 karakter.'}
          </span>
        </div>
        <div className="field">
          <label htmlFor="pw-again">Ulangi password baru</label>
          <input id="pw-again" type="password" autoComplete="new-password" value={again} onChange={edit(setAgain)} aria-describedby="pw-match" />
          <span id="pw-match" className={again && !matches ? 'field-hint bad' : 'field-hint'}>
            {again ? (matches ? 'Sama dengan password baru.' : 'Belum sama dengan password baru.') : 'Ketik ulang password baru.'}
          </span>
        </div>
        {error && (
          <p className="notice danger" role="alert">
            {error}
          </p>
        )}
        {done && (
          <p className="notice success" role="status">
            Password berhasil diganti. Pakai password baru ini pas login berikutnya.
          </p>
        )}
        <button type="submit" className="btn primary block" disabled={!ready}>
          {pending ? 'Menyimpan...' : 'Ganti password'}
        </button>
      </form>
    </section>
  );
}

