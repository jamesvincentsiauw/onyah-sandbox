import { useEffect, useState } from 'react';
import { NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { api, onUnauthorized } from './lib/api';
import { AuthContext } from './lib/auth';
import { onDraftsChanged } from './lib/drafts';
import type { Draft, User } from './lib/types';
import { Loading } from './components/States';
import { NavIcon, type NavIconName } from './components/NavIcon';
import { Login } from './pages/Login';
import { Today } from './pages/Today';
import { Calendar } from './pages/Calendar';
import { Inbox } from './pages/Inbox';
import { Customers } from './pages/Customers';
import { CustomerPage } from './pages/CustomerPage';
import { JobPage } from './pages/JobPage';
import { SettingsPage, SettingsSection } from './pages/SettingsPage';
import { Clients } from './pages/Clients';
import { ClientPage } from './pages/ClientPage';
import { ClientNotePage } from './pages/ClientNotePage';

// Pending draft count for the Inbox tab. Refreshed on every route change and whenever a page
// reports that drafts changed. A failed fetch keeps the last known count instead of flashing 0.
function usePendingDrafts(enabled: boolean): number {
  const { pathname } = useLocation();
  const [count, setCount] = useState(0);
  const [tick, setTick] = useState(0);

  useEffect(() => (enabled ? onDraftsChanged(() => setTick((t) => t + 1)) : undefined), [enabled]);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    api<Draft[]>('/drafts?status=pending')
      .then((d) => {
        if (live) setCount(d.length);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [enabled, pathname, tick]);

  return count;
}

const NAV: { to: string; label: string; end: boolean; icon: NavIconName }[] = [
  { to: '/', label: 'Hari ini', end: true, icon: 'today' },
  { to: '/kalender', label: 'Kalender', end: false, icon: 'calendar' },
  { to: '/inbox', label: 'Inbox', end: false, icon: 'inbox' },
  { to: '/pelanggan', label: 'Pelanggan', end: false, icon: 'customers' },
  { to: '/klien', label: 'Klien bulanan', end: false, icon: 'clients' },
  { to: '/atur', label: 'Atur', end: false, icon: 'settings' },
];

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [checking, setChecking] = useState(true);
  const [sessionMsg, setSessionMsg] = useState<string | null>(null);
  const pending = usePendingDrafts(user !== null);

  useEffect(() => {
    onUnauthorized(() => {
      setUser(null);
      setSessionMsg('Sesi kamu habis. Masuk lagi ya.');
    });
    api<{ user: User }>('/auth/me')
      .then((r) => setUser(r.user))
      .catch(() => setUser(null))
      .finally(() => setChecking(false));
  }, []);

  if (checking) {
    return (
      <main className="page">
        <Loading label="Membuka Onyah..." />
      </main>
    );
  }

  if (!user) {
    return (
      <Login
        notice={sessionMsg}
        onLoggedIn={(u) => {
          setSessionMsg(null);
          setUser(u);
        }}
      />
    );
  }

  return (
    <AuthContext.Provider value={{ user, setUser }}>
      <div className="shell">
        <nav className="nav" aria-label="Menu utama">
          <ul>
            {NAV.map((n) => (
              <li key={n.to}>
                <NavLink
                  to={n.to}
                  end={n.end}
                  className={({ isActive }) => (isActive ? 'active' : undefined)}
                  aria-label={n.to === '/inbox' && pending > 0 ? `Inbox, ${pending} draft perlu dicek` : undefined}
                >
                  {({ isActive }) => (
                    <>
                      <NavIcon name={n.icon} active={isActive} />
                      <span className="nav-label">{n.label}</span>
                      {n.to === '/inbox' && pending > 0 && (
                        <span className="nav-badge num" aria-hidden="true">
                          {pending > 99 ? '99+' : pending}
                        </span>
                      )}
                    </>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <Routes>
          <Route path="/" element={<Today />} />
          <Route path="/kalender" element={<Calendar />} />
          <Route path="/inbox" element={<Inbox />} />
          <Route path="/pelanggan" element={<Customers />} />
          <Route path="/pelanggan/:id" element={<CustomerPage />} />
          <Route path="/pelanggan/:cid/video/:jid" element={<JobPage />} />
          <Route path="/klien" element={<Clients />} />
          <Route path="/klien/:id" element={<ClientPage />} />
          <Route path="/klien/catatan/:id" element={<ClientNotePage />} />
          <Route path="/atur" element={<SettingsPage />} />
          <Route path="/atur/:section" element={<SettingsSection />} />
          <Route
            path="*"
            element={
              <main className="page">
                <h1>Halaman tidak ada</h1>
                <NavLink to="/">Balik ke Hari ini</NavLink>
              </main>
            }
          />
        </Routes>
      </div>
    </AuthContext.Provider>
  );
}
