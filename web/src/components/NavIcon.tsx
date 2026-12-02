export type NavIconName = 'today' | 'calendar' | 'inbox' | 'customers' | 'clients' | 'settings';

// Drawn for this app on a 24px grid; the active tab gets a soft fill so state does not rely on color alone.
export function NavIcon({ name, active }: { name: NavIconName; active: boolean }) {
  const fill = active ? 'currentColor' : 'none';
  return (
    <svg className="nav-icon" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {name === 'today' && (
        <>
          <circle cx="12" cy="12" r="4.2" fill={fill} fillOpacity="0.2" />
          <path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7" />
        </>
      )}
      {name === 'calendar' && (
        <>
          <rect x="3.5" y="5" width="17" height="15.5" rx="3" fill={fill} fillOpacity="0.2" />
          <path d="M3.5 10h17M8 3v4M16 3v4" />
          <path d="M8 14h.01M12 14h.01M16 14h.01M8 17.2h.01M12 17.2h.01" strokeWidth="2.4" />
        </>
      )}
      {name === 'inbox' && (
        <>
          <path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 3.5V17h0A2.5 2.5 0 0 1 4 14.5z"
            fill={fill} fillOpacity="0.2" />
          <path d="M8.5 9.5h7M8.5 12.8h4.5" />
        </>
      )}
      {name === 'customers' && (
        <>
          <circle cx="12" cy="8.5" r="3.8" fill={fill} fillOpacity="0.2" />
          <path d="M4.5 20.2c.9-3.7 3.9-5.7 7.5-5.7s6.6 2 7.5 5.7" />
        </>
      )}
      {name === 'clients' && (
        // A bill page with a repeat loop: the same client, billed again every period.
        <>
          <path d="M10.5 20.5H7A2.5 2.5 0 0 1 4.5 18V6A2.5 2.5 0 0 1 7 3.5h6A2.5 2.5 0 0 1 15.5 6v4" />
          <path d="M8 8h4.5M8 11.5h3" />
          <circle cx="16.5" cy="16.5" r="4" fill={fill} fillOpacity="0.2" stroke="none" />
          <path d="M20.5 16.5a4 4 0 1 1-1.17-2.83" />
          <path d="M19.6 11.2v2.7h-2.7" />
        </>
      )}
      {name === 'settings' && (
        <>
          <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
          <circle cx="15" cy="7" r="2.3" fill={fill} fillOpacity="0.2" />
          <circle cx="9" cy="17" r="2.3" fill={fill} fillOpacity="0.2" />
        </>
      )}
    </svg>
  );
}
