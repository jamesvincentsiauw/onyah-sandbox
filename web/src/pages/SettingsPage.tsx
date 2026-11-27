import { useEffect, useState, type FormEvent } from 'react';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { addonLabel, serviceLabel } from '../lib/format';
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

function SettingsForm({ initial }: { initial: Settings }) {
  const [s, setS] = useState<Settings>(initial);
  const [pending, setPending] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setPending(true);
    setMsg(null);
    try {
      const saved = await api<Settings>('/settings', { method: 'PUT', body: s });
      setS(saved);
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
    </main>
  );
}
