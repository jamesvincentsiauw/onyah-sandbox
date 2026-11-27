import { useState, type FormEvent } from 'react';
import { api, errorMessage, newKey } from '../lib/api';
import type { Customer, Draft } from '../lib/types';
import { useLoad } from '../lib/useLoad';
import { Sheet } from './Sheet';

type Img = { mime: string; data_base64: string; preview: string; name: string };

// iPhone screenshots are several MB; the API sits behind a request size limit, so images are
// shrunk to at most 1600px on the long side and re-encoded as JPEG before upload.
async function shrink(file: File): Promise<Img> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`Gambar ${file.name} gak bisa dibuka.`));
      el.src = url;
    });
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
    return { mime: 'image/jpeg', data_base64: dataUrl.split(',')[1], preview: dataUrl, name: file.name };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function PasteSheet({ onClose, onCreated }: { onClose: () => void; onCreated: (d: Draft) => void }) {
  const customers = useLoad(() => api<Customer[]>('/customers?q='), []);
  const [key] = useState(newKey);
  const [text, setText] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [images, setImages] = useState<Img[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function addFiles(files: FileList | null) {
    if (!files) return;
    setError(null);
    try {
      const next = await Promise.all(Array.from(files).map(shrink));
      setImages((cur) => [...cur, ...next].slice(0, 4));
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    if (!text.trim() && images.length === 0) {
      setError('Tempel chat-nya dulu, atau tambahkan screenshot.');
      return;
    }
    setPending(true);
    setError(null);
    try {
      const draft = await api<Draft>('/drafts/paste', {
        method: 'POST',
        idempotencyKey: key,
        body: {
          text,
          customer_id: customerId || undefined,
          images: images.length ? images.map(({ mime, data_base64 }) => ({ mime, data_base64 })) : undefined,
        },
      });
      onCreated(draft);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <Sheet title="Tempel chat" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <p className="small muted">
          Copy chat dari WhatsApp lalu tempel di sini. Onyah bikin draft order, raw, atau pembayaran buat kamu cek dulu.
          Gak ada yang kesimpan sebelum kamu konfirmasi.
        </p>
        <label className="field">
          <span>Isi chat</span>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={8}
            placeholder="Tempel chat di sini"
            disabled={pending}
          />
        </label>
        <label className="field">
          <span>
            Pelanggan <span className="hint">(opsional, kalau udah tahu)</span>
          </span>
          <select value={customerId} onChange={(e) => setCustomerId(e.target.value)} disabled={pending}>
            <option value="">Biar ditebak dari chat</option>
            {(customers.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.wa_number ? ` (${c.wa_number})` : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>
            Screenshot <span className="hint">(opsional, misal bukti transfer, maks 4)</span>
          </span>
          <input type="file" accept="image/*" multiple onChange={(e) => addFiles(e.target.files)} disabled={pending || images.length >= 4} />
        </label>
        {images.length > 0 && (
          <div className="thumbs">
            {images.map((img, i) => (
              <button
                key={i}
                type="button"
                className="btn ghost"
                style={{ padding: 0, minHeight: 0 }}
                onClick={() => setImages((cur) => cur.filter((_, j) => j !== i))}
                aria-label={`Hapus ${img.name}`}
                title="Tap untuk hapus"
              >
                <img src={img.preview} alt="" />
              </button>
            ))}
          </div>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {pending && (
          <div className="loading-line" role="status">
            <span className="spinner" aria-hidden="true" />
            <span>Lagi dibaca. Biasanya butuh beberapa detik, jangan tutup dulu.</span>
          </div>
        )}
        <button type="submit" className="btn primary block" disabled={pending}>
          {pending ? 'Lagi dibaca...' : 'Bikin draft'}
        </button>
      </form>
    </Sheet>
  );
}
