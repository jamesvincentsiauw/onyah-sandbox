import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { rupiah } from '../lib/format';
import type { Customer } from '../lib/types';
import { useLoad } from '../lib/useLoad';
import { CustomerForm } from '../components/Forms';
import { Sheet } from '../components/Sheet';
import { Empty, ErrorBox, Loading } from '../components/States';

export function Customers() {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);

  const list = useLoad(() => api<Customer[]>(`/customers?q=${encodeURIComponent(query)}`), [query]);

  return (
    <main className="page">
      <div className="page-head">
        <h1>Pelanggan</h1>
        <button type="button" className="btn primary" onClick={() => setAdding(true)}>
          Tambah pelanggan
        </button>
      </div>

      <label className="field search">
        <span className="small muted">Cari nama atau nomor</span>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nama atau 62..." />
      </label>

      {list.error && <ErrorBox message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Loading label="Ngambil daftar pelanggan..." />}
      {list.data && list.data.length === 0 && (
        <Empty
          action={
            !query && (
              <button type="button" className="btn small" onClick={() => setAdding(true)}>
                Tambah pelanggan pertama
              </button>
            )
          }
        >
          {query ? `Gak ada pelanggan yang cocok dengan "${query}".` : 'Belum ada pelanggan. Pelanggan juga otomatis kebikin waktu kamu konfirmasi draft dari chat.'}
        </Empty>
      )}
      {list.data && list.data.length > 0 && (
        <ul className="list">
          {list.data.map((c) => (
            <li key={c.id}>
              <Link to={`/pelanggan/${c.id}`} className="list-link">
                <span className="grow">
                  <span className="ellipsis" style={{ display: 'block', fontWeight: 600 }}>
                    {c.name}
                  </span>
                  <span className="muted small num">{c.wa_number ?? 'Tanpa nomor WA'}</span>
                </span>
                <span className="right small num">
                  <span style={{ display: 'block' }}>sisa {c.videos_left} video</span>
                  {c.due > 0 ? <span style={{ color: 'var(--late)', fontWeight: 600 }}>kurang {rupiah(c.due)}</span> : <span className="muted">lunas</span>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {adding && (
        <Sheet title="Pelanggan baru" onClose={() => setAdding(false)}>
          <CustomerForm onDone={(c) => navigate(`/pelanggan/${c.id}`)} />
        </Sheet>
      )}
    </main>
  );
}
