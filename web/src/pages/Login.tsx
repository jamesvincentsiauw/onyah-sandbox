import { useState, type FormEvent } from 'react';
import { api, errorMessage } from '../lib/api';
import type { User } from '../lib/types';

type Props = { onLoggedIn: (u: User) => void; notice: string | null };

export function Login({ onLoggedIn, notice }: Props) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      const r = await api<{ user: User }>('/auth/login', { method: 'POST', body: { email, password } });
      onLoggedIn(r.user);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="page" style={{ maxWidth: 420, paddingTop: 'calc(48px + var(--safe-top))' }}>
      <div>
        <h1>Onyah</h1>
        <p className="muted" style={{ marginTop: 6 }}>
          Order, pembayaran, dan deadline edit video.
        </p>
      </div>
      {notice && <p className="notice">{notice}</p>}
      <form className="form" onSubmit={submit}>
        <label className="field">
          <span>Email</span>
          <input
            type="email"
            autoComplete="username"
            inputMode="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="email@example.com"
          />
        </label>
        <label className="field">
          <span>Password</span>
          <input
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn primary block" disabled={pending}>
          {pending ? 'Masuk...' : 'Masuk'}
        </button>
      </form>
    </main>
  );
}
