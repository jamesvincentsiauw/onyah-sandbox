import { useEffect, useState, type FormEvent } from 'react';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { addonLabel, serviceLabel, waDigits } from '../lib/format';
import { currentSubscription, enablePush, pushSupport } from '../lib/push';
import type { Prices, Settings } from '../lib/types';
import { useLoad } from '../lib/useLoad';
import { ErrorBox, Loading } from '../components/States';

const PRICE_FIELDS: { key: keyof Prices; label: string }[] = [
  { key: 'single', label: serviceLabel.single },
  { key: 'pkg10', label: serviceLabel.pkg10 },
  { key: 'pkg20', label: serviceLabel.pkg20 },
  { key: 'regular', label: `Add-on ${addonLabel.regular}` },
  { key: 'next_day', label: `Add-on ${addonLabel.next_day}` },
  { key: 'same_day', label: `Add-on ${addonLabel.same_day}` },
  { key: 'instant', label: `Add-on ${addonLabel.instant}` },
];

// Older API responses may lack the monthly-client fields; fill them so the form stays controlled.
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

function SettingsForm({ initial }: { initial: Settings }) {
  const [s, setS] = useState<Settings>(() => withDefaults(initial));
  // Kept as typed so a half-written line is not reformatted under the cursor; parsed on save.
  const [ownerText, setOwnerText] = useState(() => withDefaults(initial).owner_numbers.join('\n'));
  const [pending, setPending] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setPending(true);
    setMsg(null);
    try {
      const saved = withDefaults(await api<Settings>('/settings', { method: 'PUT', body: { ...s, owner_numbers: numbersOf(ownerText) } }));
      setS(saved);
      setOwnerText(saved.owner_numbers.join('\n'));
      setMsg({ ok: true, text: 'Pengaturan disimpan.' });
    } catch (err) {
      setMsg({ ok: false, text: errorMessage(err) });
    } finally {
      setPending(false);
    }
  }

  const setPrice = (k: keyof Prices, v: string) =>
    setS((cur) => ({ ...cur, prices: { ...cur.prices, [k]: v === '' ? 0 : Math.round(Number(v)) } }));

  return (
    <form className="form card" onSubmit={submit}>
      <h2>Harga</h2>
      <div className="field-row">
        {PRICE_FIELDS.map((f) => (
          <label className="field" key={f.key}>
            <span>{f.label}</span>
            <input type="number" inputMode="numeric" min={0} value={s.prices[f.key]} onChange={(e) => setPrice(f.key, e.target.value)} />
          </label>
        ))}
      </div>

      <h2 style={{ marginTop: 8 }}>Aturan deadline</h2>
      <div className="field-row">
        <label className="field">
          <span>Instant (jam setelah raw masuk)</span>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={24}
            value={s.instant_hours}
            onChange={(e) => setS({ ...s, instant_hours: Number(e.target.value) })}
          />
        </label>
        <label className="field">
          <span>Batas raw buat Same day</span>
          <input type="time" value={s.same_day_cutoff} onChange={(e) => setS({ ...s, same_day_cutoff: e.target.value })} />
        </label>
        <label className="field">
          <span>Ingatkan paket habis (hari sebelumnya)</span>
          <input
            type="number"
            inputMode="numeric"
            min={0}
            max={30}
            value={s.expiry_warning_days}
            onChange={(e) => setS({ ...s, expiry_warning_days: Number(e.target.value) })}
          />
        </label>
        <label className="field">
          <span>
            Jam selesai kerja <span className="hint">(catatan aja)</span>
          </span>
          <input type="time" value={s.end_of_day_note} onChange={(e) => setS({ ...s, end_of_day_note: e.target.value })} />
        </label>
      </div>
      <p className="small muted">Reguler dihitung 3 hari kerja. Next day dan Same day juga lewati Sabtu dan Minggu.</p>

      <h2 style={{ marginTop: 8 }}>Chat WhatsApp</h2>
      <label className="field">
        <span>Tunggu chat sepi sebelum dibaca (menit)</span>
        <input
          type="number"
          inputMode="numeric"
          min={0}
          max={60}
          value={s.quiet_minutes}
          onChange={(e) => setS({ ...s, quiet_minutes: Number(e.target.value) })}
        />
      </label>
      <p className="small muted">
        Pesan yang dikirim beruntun dibaca jadi satu draft. Makin pendek, draft makin cepat muncul, tapi chat yang
        diketik pelan bisa kepecah jadi dua draft.
      </p>

      <h2 style={{ marginTop: 8 }}>Klien bulanan dan invoice</h2>
      <label className="field">
        <span>
          Nomor WA Sonia <span className="hint">(satu nomor per baris, format 62...)</span>
        </span>
        <textarea
          rows={2}
          value={ownerText}
          onChange={(e) => setOwnerText(e.target.value)}
          placeholder="62812..."
        />
      </label>
      <p className="small muted">
        Pesan dari nomor ini ke nomor bisnis dibaca jadi catatan klien bulanan, bukan order pelanggan. Invoice juga
        dikirim ke nomor ini.
      </p>
      <label className="field">
        <span>
          Nama usaha <span className="hint">(muncul di kepala invoice)</span>
        </span>
        <input value={s.business_name} onChange={(e) => setS({ ...s, business_name: e.target.value })} />
      </label>
      <label className="field">
        <span>
          Info pembayaran <span className="hint">(bank, nomor rekening, atas nama)</span>
        </span>
        <textarea rows={3} value={s.invoice_bank} onChange={(e) => setS({ ...s, invoice_bank: e.target.value })} />
      </label>
      <label className="field">
        <span>
          Catatan kaki invoice <span className="hint">(opsional)</span>
        </span>
        <textarea rows={2} value={s.invoice_footer} onChange={(e) => setS({ ...s, invoice_footer: e.target.value })} />
      </label>

      {msg && (
        <p className={msg.ok ? 'ok-note' : 'form-error'} role={msg.ok ? 'status' : 'alert'}>
          {msg.text}
        </p>
      )}
      <button type="submit" className="btn primary" disabled={pending}>
        {pending ? 'Menyimpan...' : 'Simpan pengaturan'}
      </button>
    </form>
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
      <h2>Notifikasi rekap harian</h2>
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
              // Not primary: "Simpan pengaturan" is this screen's one glowing button.
              <button type="button" className="btn" onClick={enable} disabled={busy !== null}>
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
      <h2>Ganti password</h2>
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
        <button type="submit" className="btn block" disabled={!ready}>
          {pending ? 'Menyimpan...' : 'Ganti password'}
        </button>
      </form>
    </section>
  );
}

export function SettingsPage() {
  const { user, setUser } = useAuth();
  const settings = useLoad(() => api<Settings>('/settings'), []);
  const [loggingOut, setLoggingOut] = useState(false);

  async function logout() {
    setLoggingOut(true);
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch {
      // Logging out locally is still right even if the request failed.
    }
    setUser(null);
  }

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1>Atur</h1>
          <p className="sub">Masuk sebagai {user.name}</p>
        </div>
        <button type="button" className="btn dark" onClick={logout} disabled={loggingOut}>
          {loggingOut ? 'Keluar...' : 'Keluar'}
        </button>
      </div>

      <PushCard />

      {settings.error && <ErrorBox message={settings.error} onRetry={settings.reload} />}
      {settings.loading && !settings.data && <Loading label="Ngambil pengaturan..." />}
      {settings.data && <SettingsForm initial={settings.data} />}

      <PasswordCard />
    </main>
  );
}
