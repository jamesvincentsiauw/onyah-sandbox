import { useState } from 'react';
import { dateTimeShort } from '../lib/format';
import type { Message } from '../lib/types';

const MEDIA_LABEL: Record<string, string> = {
  video: 'Video',
  audio: 'Voice note',
  document: 'Dokumen',
  sticker: 'Stiker',
  image: 'Gambar',
};

function Bubble({ m }: { m: Message }) {
  return (
    <div className={'bubble' + (m.direction === 'out' ? ' out' : '')}>
      {m.media?.kind === 'image' && m.media.id && (
        <a href={`/api/media/${m.media.id}`} target="_blank" rel="noreferrer">
          <img src={`/api/media/${m.media.id}`} alt="Gambar dari chat" loading="lazy" />
        </a>
      )}
      {m.media && (m.media.kind !== 'image' || !m.media.id) && (
        <span className="media-note">
          {MEDIA_LABEL[m.media.kind] ?? 'File'}
          {m.media.id ? '' : ' (file gak disimpan di app, cek di WhatsApp)'}
        </span>
      )}
      {m.text && <span>{m.text}</span>}
      <time dateTime={m.sent_at}>
        {m.direction === 'out' ? 'Kamu, ' : ''}
        {dateTimeShort(m.sent_at)}
      </time>
    </div>
  );
}

export function Chat({ messages, initial = 4 }: { messages: Message[]; initial?: number }) {
  const [all, setAll] = useState(false);
  const hidden = Math.max(0, messages.length - initial);
  const shown = all ? messages : messages.slice(hidden);
  return (
    <div className="chat">
      {hidden > 0 && !all && (
        <button type="button" className="btn ghost small" onClick={() => setAll(true)} style={{ alignSelf: 'flex-start' }}>
          Lihat {hidden} pesan sebelumnya
        </button>
      )}
      {shown.map((m) => (
        <Bubble key={m.id} m={m} />
      ))}
    </div>
  );
}
