import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { periodLabel } from '../lib/clients';
import { rupiah } from '../lib/format';
import type { ClientNote, ClientSummary } from '../lib/types';
import { useLoad } from '../lib/useLoad';
import { NewClientSheet } from '../components/ClientSheets';
import { Empty, ErrorBox, Loading } from '../components/States';

export function Clients() {
  const navigate = useNavigate();
  const list = useLoad(() => api<ClientSummary[]>('/clients'), []);
  const notes = useLoad(() => api<ClientNote[]>('/client-notes?status=pending'), []);
  const [adding, setAdding] = useState(false);

  const pendingFor = (id: string) => (notes.data ?? []).filter((n) => n.client_id === id).length;
  const orphans = (notes.data ?? []).filter((n) => !n.client_id);

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <h1>Klien bulanan</h1>
          <p className="sub">Item dicatat tiap hari, ditagih sekali sebulan.</p>
        </div>
        <button type="button" className="btn primary" onClick={() => setAdding(true)}>
          Tambah klien
        </button>
      </div>

      {notes.error && <p className="form-error">Catatan yang nunggu dicek gagal dimuat: {notes.error}</p>}
      {orphans.length > 0 && (
        <section className="section">
          <h2>Catatan belum ada kliennya</h2>
          <ul className="list">
            {orphans.map((n) => (
              <li key={n.id}>
                <Link to={`/klien/catatan/${n.id}`} className="list-link">
                  <span className="grow">
                    <span className="ellipsis" style={{ display: 'block', fontWeight: 600 }}>
                      {n.summary || 'Catatan tanpa ringkasan'}
                    </span>
                    <span className="small muted">Pilih kliennya dulu sebelum dicatat</span>
                  </span>
                  <span className="small" style={{ color: 'var(--accent-strong)', fontWeight: 600 }}>
                    Cek
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {list.error && <ErrorBox message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Loading label="Ngambil daftar klien bulanan..." />}
      {list.data && list.data.length === 0 && (
        <Empty
          action={
            <button type="button" className="btn small" onClick={() => setAdding(true)}>
              Tambah klien pertama
            </button>
          }
        >
          Belum ada klien bulanan. Tambah kliennya dulu, lalu isi price list di halaman klien.
        </Empty>
      )}
      {list.data && list.data.length > 0 && (
        <ul className="list">
          {list.data.map((c) => {
            const pending = pendingFor(c.id);
            return (
              <li key={c.id}>
                <Link
                  to={`/klien/${c.id}`}
                  className="list-link"
                  aria-label={`${c.name}, periode ${periodLabel(c.period)}, ${c.entries} item, ${rupiah(c.total)}${pending ? `, ${pending} catatan nunggu dicek` : ''}`}
                >
                  <span className="grow">
                    <span className="ellipsis" style={{ display: 'block', fontWeight: 600 }}>
                      {c.name}
                    </span>
                    <span className="small muted">Periode {periodLabel(c.period)}</span>
                    {pending > 0 && (
                      <span className="small" style={{ display: 'block', color: 'var(--accent-strong)', fontWeight: 600 }}>
                        {pending} catatan nunggu dicek
                      </span>
                    )}
                  </span>
                  <span className="right num">
                    <span style={{ display: 'block', fontWeight: 650 }}>{rupiah(c.total)}</span>
                    <span className="small muted">{c.entries} item</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      {adding && <NewClientSheet onClose={() => setAdding(false)} onSaved={(c) => navigate(`/klien/${c.id}`)} />}
    </main>
  );
}
