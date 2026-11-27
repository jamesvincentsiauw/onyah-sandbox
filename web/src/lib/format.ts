import type { Addon, DraftKind, Job, JobStatus, PaymentStatus, Service } from './types';

const TZ = 'Asia/Jakarta';

const rupiahFmt = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });

export function rupiah(n: number): string {
  return `Rp ${rupiahFmt.format(n)}`;
}

// Today as YYYY-MM-DD in the business timezone, whatever the phone's timezone is.
export function todayYmd(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
}

// A YYYY-MM-DD string is a calendar date, not an instant. Parsing it at UTC noon and
// formatting in UTC keeps the day from shifting in any timezone.
function ymdToDate(ymd: string): Date {
  return new Date(`${ymd}T12:00:00Z`);
}

export function addDays(ymd: string, days: number): string {
  const d = ymdToDate(ymd);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function weekday(ymd: string): number {
  // 0 = Monday ... 6 = Sunday
  return (ymdToDate(ymd).getUTCDay() + 6) % 7;
}

export function startOfWeek(ymd: string): string {
  return addDays(ymd, -weekday(ymd));
}

export function startOfMonth(ymd: string): string {
  return ymd.slice(0, 8) + '01';
}

export function addMonths(ymd: string, n: number): string {
  const d = ymdToDate(startOfMonth(ymd));
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}

export function daysInMonth(ymd: string): number {
  const d = ymdToDate(startOfMonth(ymd));
  d.setUTCMonth(d.getUTCMonth() + 1, 0);
  return d.getUTCDate();
}

function fmt(ymd: string, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat('id-ID', { ...opts, timeZone: 'UTC' }).format(ymdToDate(ymd));
}

export const dateLong = (ymd: string) => fmt(ymd, { weekday: 'long', day: 'numeric', month: 'long' });
export const dateShort = (ymd: string) => fmt(ymd, { day: 'numeric', month: 'short' });
export const dateDay = (ymd: string) => fmt(ymd, { weekday: 'short', day: 'numeric', month: 'short' });
export const monthYear = (ymd: string) => fmt(ymd, { month: 'long', year: 'numeric' });
export const weekdayShort = (ymd: string) => fmt(ymd, { weekday: 'short' });

export function timeOf(iso: string): string {
  return new Intl.DateTimeFormat('id-ID', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false })
    .format(new Date(iso))
    .replace('.', ':');
}

export function dateTimeShort(iso: string): string {
  const d = new Date(iso);
  const day = new Intl.DateTimeFormat('id-ID', { timeZone: TZ, day: 'numeric', month: 'short' }).format(d);
  return `${day}, ${timeOf(iso)}`;
}

// Value for <input type="datetime-local"> in Jakarta time, and back to RFC 3339.
export function isoToLocalInput(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  const hour = get('hour') === '24' ? '00' : get('hour');
  return `${get('year')}-${get('month')}-${get('day')}T${hour}:${get('minute')}`;
}

export function localInputToIso(value: string): string {
  return `${value}:00+07:00`;
}

export function nowLocalInput(): string {
  return isoToLocalInput(new Date().toISOString());
}

export const serviceLabel: Record<Service, string> = {
  single: '1 video',
  pkg10: 'Paket 10 video',
  pkg20: 'Paket 20 video',
};

export const addonLabel: Record<Addon, string> = {
  instant: 'Instant',
  same_day: 'Same day',
  next_day: 'Next day',
  regular: 'Reguler',
};

export const statusLabel: Record<JobStatus, string> = {
  waiting_raw: 'Nunggu raw',
  editing: 'Lagi diedit',
  revision: 'Revisi',
  preview_sent: 'Preview terkirim, nunggu bayar',
  delivered: 'Selesai',
};

export const paymentStatusLabel: Record<PaymentStatus, string> = {
  unpaid: 'Belum bayar',
  partial: 'Bayar sebagian',
  paid: 'Lunas',
};

export const draftKindLabel: Record<DraftKind, string> = {
  order: 'Order',
  raw: 'Raw masuk',
  payment: 'Bukti bayar',
  revision: 'Revisi',
  cancel: 'Kayaknya customer batal',
  other: 'Lainnya',
};

export type Urgency = 'late' | 'today' | 'later' | 'none';

export function urgencyOf(job: Job, today: string): Urgency {
  if (job.status === 'delivered') return 'none';
  if (job.overdue) return 'late';
  if (job.deadline_date === today) return 'today';
  return job.deadline_date ? 'later' : 'none';
}

// Calendar date of an instant in the business timezone.
export function ymdOf(iso: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(iso));
}

// Untitled videos are named from fields they always have, so two of them still read apart.
export function jobTitle(job: Job): string {
  return job.title.trim() || `Video ${addonLabel[job.addon]}, ${dateShort(ymdOf(job.created_at))}`;
}

// Short status names for the stepper, where five labels share one row.
export const statusStep: Record<JobStatus, string> = {
  waiting_raw: 'Nunggu raw',
  editing: 'Diedit',
  revision: 'Revisi',
  preview_sent: 'Preview terkirim',
  delivered: 'Selesai',
};

// WhatsApp numbers are stored as digits ("6281282282499"); a local "0812..." is read as +62.
export function waDigits(raw: string): string {
  const d = raw.replace(/\D/g, '');
  return d.startsWith('0') ? '62' + d.slice(1) : d;
}

export function waDisplay(raw: string): string {
  const d = waDigits(raw);
  if (!d.startsWith('62') || d.length < 9) return d ? '+' + d : raw;
  const rest = d.slice(2);
  const head = rest.slice(0, 3);
  const tail = rest.slice(3);
  const groups = tail.length > 4 ? [tail.slice(0, -4), tail.slice(-4)] : [tail];
  return `+62 ${[head, ...groups].filter(Boolean).join('-')}`;
}

export const monthShort = (ymd: string) => fmt(ymd, { month: 'short' });
export const dayNum = (ymd: string) => Number(ymd.slice(8, 10));
