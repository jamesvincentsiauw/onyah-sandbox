import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { VIEWS, viewLabel, type View } from '../../lib/calendar';

// Compact menu for the five views. Arrow keys move inside it, Escape closes it and returns focus.
export function ViewMenu({ view, onChange }: { view: View; onChange: (v: View) => void }) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (!open) return;
    items.current[VIEWS.findIndex((v) => v.id === view)]?.focus();
    const onDown = (e: Event) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  function close(refocus: boolean) {
    setOpen(false);
    if (refocus) btn.current?.focus();
  }

  function onMenuKey(e: KeyboardEvent) {
    const i = items.current.indexOf(document.activeElement as HTMLButtonElement);
    const n = VIEWS.length;
    const go = (k: number) => {
      e.preventDefault();
      items.current[(k + n) % n]?.focus();
    };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(n - 1);
    else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === 'Tab') close(false);
  }

  return (
    <div className="cal-viewmenu" ref={wrap}>
      <button
        ref={btn}
        type="button"
        className="btn small cal-viewbtn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Tampilan: ${viewLabel(view)}`}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        {viewLabel(view)}
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div className="cal-menu" role="menu" id={menuId} aria-label="Pilih tampilan" onKeyDown={onMenuKey}>
          {VIEWS.map((v, i) => (
            <button
              key={v.id}
              ref={(el) => {
                items.current[i] = el;
              }}
              type="button"
              role="menuitemradio"
              aria-checked={v.id === view}
              tabIndex={-1}
              onClick={() => {
                onChange(v.id);
                close(true);
              }}
            >
              {v.label}
              {v.id === view && (
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M3.5 8.5 6.5 11.5 12.5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
