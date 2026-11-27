import { useEffect, useState } from 'react';
import { NavLink, Route, Routes } from 'react-router-dom';
import { api, onUnauthorized } from './lib/api';
import { AuthContext } from './lib/auth';
import type { User } from './lib/types';
import { Loading } from './components/States';
import { Login } from './pages/Login';
import { Today } from './pages/Today';
import { Calendar } from './pages/Calendar';
import { Inbox } from './pages/Inbox';
import { Customers } from './pages/Customers';
import { CustomerPage } from './pages/CustomerPage';
import { JobPage } from './pages/JobPage';
import { SettingsPage } from './pages/SettingsPage';

const NAV = [
  { to: '/', label: 'Hari ini', end: true },
  { to: '/kalender', label: 'Kalender', end: false },
  { to: '/inbox', label: 'Inbox', end: false },
  { to: '/pelanggan', label: 'Pelanggan', end: false },
  { to: '/atur', label: 'Atur', end: false },
];

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [checking, setChecking] = useState(true);
  const [sessionMsg, setSessionMsg] = useState<string | null>(null);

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
                <NavLink to={n.to} end={n.end} className={({ isActive }) => (isActive ? 'active' : undefined)}>
                  {n.label}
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
          <Route path="/atur" element={<SettingsPage />} />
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
