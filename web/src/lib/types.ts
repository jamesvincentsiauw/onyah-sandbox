// Mirrors docs/API.md. Keep the two in sync.

export type Service = 'single' | 'pkg10' | 'pkg20';
export type Addon = 'instant' | 'same_day' | 'next_day' | 'regular';
export type JobStatus = 'waiting_raw' | 'editing' | 'revision' | 'preview_sent' | 'delivered';
export type PaymentStatus = 'unpaid' | 'partial' | 'paid';
export type DraftKind = 'order' | 'raw' | 'payment' | 'revision' | 'cancel' | 'other';
export type DraftStatus = 'pending' | 'confirmed' | 'dismissed';

export type User = { id: string; name: string; email: string };

export type Prices = {
  single: number; pkg10: number; pkg20: number;
  instant: number; same_day: number; next_day: number; regular: number;
};

export type Settings = {
  prices: Prices;
  instant_hours: number;
  same_day_cutoff: string;
  expiry_warning_days: number;
  quiet_minutes: number;
  end_of_day_note: string;
};

export type Customer = {
  id: string; name: string; wa_number: string | null; notes: string;
  videos_left: number; due: number; created_at: string;
};

export type Package = {
  id: string; customer_id: string; service: Service;
  videos_total: number; videos_used: number; videos_left: number;
  price: number; paid: number; due: number; payment_status: PaymentStatus;
  starts_on: string | null; expires_on: string | null;
  expired: boolean; notes: string; created_at: string;
};

export type Job = {
  id: string; customer_id: string; customer_name: string; package_id: string;
  title: string; addon: Addon; addon_price: number; addon_paid: number;
  raw_received_at: string | null;
  deadline_date: string | null; deadline_time: string | null;
  deadline_overridden: boolean;
  status: JobStatus;
  overdue: boolean; notes: string; created_at: string; delivered_at: string | null;
};

export type Payment = {
  id: string; customer_id: string; package_id: string | null; job_id: string | null;
  amount: number; paid_on: string; method: string; notes: string;
  media_id: string | null; duplicate_of: string | null; created_at: string;
};

export type MediaKind = 'image' | 'video' | 'audio' | 'document' | 'sticker';

export type Message = {
  id: string; direction: 'in' | 'out'; text: string; sent_at: string;
  media: { id: string | null; mime: string; kind: MediaKind } | null;
};

export type Draft = {
  id: string; source: 'paste' | 'whatsapp'; kind: DraftKind; status: DraftStatus;
  summary: string;
  customer: { id: string | null; name: string | null; wa_number: string | null };
  extracted: {
    service: Service | null;
    addon: Addon | null;
    video_count: number | null;
    requested_deadline_text: string | null;
    requested_deadline_date: string | null; // YYYY-MM-DD resolved from the chat
    requested_deadline_time: string | null; // HH:MM
    payment_amount: number | null; payment_bank: string | null; payment_date: string | null;
    revision_note: string | null;
    refers_to_job_id: string | null;
    refers_to_draft_id: string | null;
  };
  duplicate_hint: string | null;
  // Set on a pending draft that a later chat seems to cancel.
  cancelled_by: { draft_id: string; summary: string; created_at: string } | null;
  // Set on a cancel draft: what it cancels, if Onyah could tell.
  cancel_target: {
    draft: { id: string; kind: DraftKind; status: DraftStatus; summary: string } | null;
    job: Job | null;
  } | null;
  messages: Message[];
  model: string; created_at: string;
};

export type CustomerDetail = {
  customer: Customer; packages: Package[]; jobs: Job[]; payments: Payment[];
};

export type Recap = {
  date: string;
  overdue: Job[]; due_today: Job[]; due_tomorrow: Job[];
  waiting_raw: Job[]; preview_waiting_payment: Job[];
  unpaid: { customer_id: string; customer_name: string; due: number }[];
  expiring: { package: Package; customer_name: string; days_left: number }[];
  pending_drafts: number;
};

export type Conversation = {
  customer: { id: string | null; name: string | null; wa_number: string | null };
  messages: Message[];
};

export type ConfirmJob = {
  package_id?: string; title?: string; addon: Addon; addon_price?: number;
  raw_received_at?: string; deadline_date?: string; deadline_time?: string; notes?: string;
};

export type ConfirmBody = {
  customer: { id: string } | { name: string; wa_number?: string } | Record<string, never>;
  package?: { service: Service; price?: number; notes?: string };
  jobs?: ConfirmJob[];
  payment?: {
    package_id?: string; job_index?: number; amount: number; paid_on: string;
    method?: string; notes?: string; media_id?: string;
  };
  job_note?: { job_id: string; note: string; status?: JobStatus };
  cancel?: { draft_id?: string; job_id?: string };
};

export type ConfirmResult = {
  draft: Draft;
  created: { customer_id: string; package_id?: string; job_ids: string[]; payment_id?: string };
};
