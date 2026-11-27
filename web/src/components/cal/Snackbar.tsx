import { useEffect, useRef } from 'react';

export type Snack = { id: number; text: string; action?: { label: string; run: () => void } };

const SHOW_MS = 6000;

// One message at a time at the bottom of the screen. The timer pauses while the pointer or
// keyboard focus is on it, so there is time to reach "Urungkan".
export function Snackbar({ snack, onClose }: { snack: Snack | null; onClose: () => void }) {
  const timer = useRef(0);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const start = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => closeRef.current(), SHOW_MS);
  };
  const pause = () => window.clearTimeout(timer.current);

  useEffect(() => {
    if (snack) start();
    return pause;
  }, [snack?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="snack-slot" role="status" aria-live="polite">
      {snack && (
        <div className="snack" onMouseEnter={pause} onMouseLeave={start} onFocus={pause} onBlur={start}>
          <span className="grow">{snack.text}</span>
          {snack.action && (
            <button
              type="button"
              onClick={() => {
                snack.action!.run();
                onClose();
              }}
            >
              {snack.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
