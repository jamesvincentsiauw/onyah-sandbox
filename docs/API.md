# Onyah Sandbox API contract

The Go API (`api/`) and the web PWA (`web/`) both follow this file. Product rules live in the PRD:
https://claude.ai/artifact/R149sXMDQ5jz9WQYttbkYE

## Conventions

- Base path `/api`. JSON in and out. The web calls it same-origin: in production the web project
  rewrites `/api/*` to the API project, locally Vite proxies `/api` to `http://localhost:8080`.
- Auth: `POST /api/auth/login` sets an HttpOnly session cookie (`onyah_session`). Every other endpoint
  except the webhook and cron returns `401` without it.
- Money: integer rupiah (`150000`), no decimals.
- Dates: `YYYY-MM-DD`. Times of day: `HH:MM`. Timestamps: RFC 3339 with offset. Business timezone is
  `Asia/Jakarta`; "today" and working days are computed there. Working days are Monday to Friday.
- Errors: `{"error": {"code": "quota_exhausted", "message": "Paket ini sudah habis kuotanya"}}` with a
  4xx/5xx status. `message` is Indonesian and safe to show to Sonia as is.
- Idempotency: every `POST` that creates something takes an `Idempotency-Key` header (a UUID the web
  generates when the form or draft opens, and reuses on retry). A repeated key returns the first
  response with the same status. A missing key on those endpoints returns `400 idempotency_key_required`.

## Enums

| Name | Values |
| --- | --- |
| service | `single` (1 video, no expiry), `pkg10` (10 videos, 1 month), `pkg20` (20 videos, 2 months) |
| addon | `instant`, `same_day`, `next_day`, `regular` |
| job status | `waiting_raw`, `editing`, `revision`, `preview_sent` (preview sent, waiting for payment), `delivered` |
| package payment status | `unpaid`, `partial`, `paid` |
| draft kind | `order`, `raw`, `payment`, `revision`, `cancel`, `other` |
| draft status | `pending`, `confirmed`, `dismissed` |

## Shapes

```ts
type User = { id: string; name: string; email: string };

type Settings = {
  prices: { single: number; pkg10: number; pkg20: number;
            instant: number; same_day: number; next_day: number; regular: number };
  instant_hours: number;        // default 4
  same_day_cutoff: string;      // "12:00"
  expiry_warning_days: number;  // default 3
  end_of_day_note: string;      // "19:00", a note only, never used in deadline math
  quiet_minutes: number;        // default 3; a chat must be silent this long before it is classified
};

type Customer = {
  id: string; name: string; wa_number: string | null; notes: string;
  videos_left: number;          // across active, unexpired packages
  due: number;                  // billed minus paid, all purchases and add-ons
  created_at: string;
};

type Package = {
  id: string; customer_id: string; service: "single" | "pkg10" | "pkg20";
  videos_total: number; videos_used: number; videos_left: number;
  price: number; paid: number; due: number; payment_status: "unpaid" | "partial" | "paid";
  starts_on: string | null;     // set from the first payment date unless edited
  expires_on: string | null;    // starts_on + validity; null for single or before payment
  expired: boolean; notes: string; created_at: string;
};

type Job = {
  id: string; customer_id: string; customer_name: string; package_id: string;
  title: string; addon: "instant" | "same_day" | "next_day" | "regular";
  addon_price: number; addon_paid: number;
  raw_received_at: string | null;
  deadline_date: string | null; deadline_time: string | null;  // null until raw arrives
  deadline_overridden: boolean;
  status: "waiting_raw" | "editing" | "revision" | "preview_sent" | "delivered";
  overdue: boolean; notes: string; created_at: string; delivered_at: string | null;
};

type Payment = {
  id: string; customer_id: string; package_id: string | null; job_id: string | null;
  amount: number; paid_on: string; method: string; notes: string;
  media_id: string | null;      // transfer screenshot, GET /api/media/{id}
  duplicate_of: string | null;  // set when the same screenshot or same amount+day+customer exists
  created_at: string;
};

type Message = {
  id: string; direction: "in" | "out"; text: string; sent_at: string;
  media: { id: string | null; mime: string; kind: "image" | "video" | "audio" | "document" | "sticker" } | null;
};

type Draft = {
  id: string; source: "paste" | "whatsapp"; kind: DraftKind; status: DraftStatus;
  summary: string;              // one Indonesian sentence from the model
  customer: { id: string | null; name: string | null; wa_number: string | null };
  extracted: {
    service: "single" | "pkg10" | "pkg20" | null;
    addon: "instant" | "same_day" | "next_day" | "regular" | null;
    video_count: number | null;
    requested_deadline_text: string | null;
    payment_amount: number | null; payment_bank: string | null; payment_date: string | null;
    revision_note: string | null;
    refers_to_job_id: string | null;   // an existing job this chat is about
    refers_to_draft_id: string | null; // an unsaved draft this chat is about (a cancel points here)
  };
  duplicate_hint: string | null;       // e.g. "Order serupa dari pelanggan ini 20 menit lalu"
  cancelled_by: { draft_id: string; summary: string; created_at: string } | null; // a pending cancel points at this draft
  cancel_target: { draft: { id: string; kind: DraftKind; status: DraftStatus; summary: string } | null; job: Job | null } | null; // on cancel drafts
  messages: Message[];
  model: string; created_at: string;
};
```

## Endpoints

### Auth

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| POST | `/api/auth/login` | `{email, password}` | `{user: User}`, sets cookie; `401 invalid_credentials` |
| POST | `/api/auth/logout` | | `204` |
| GET | `/api/auth/me` | | `{user: User}` or `401` |
| POST | `/api/auth/password` | `{current_password, new_password}` | `204`; `400 wrong_password`; new password at least 10 characters |

### Settings

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| GET | `/api/settings` | | `Settings` |
| PUT | `/api/settings` | `Settings` | `Settings` |

### Customers

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| GET | `/api/customers?q=` | | `Customer[]` sorted by name |
| POST | `/api/customers` | `{name, wa_number?, notes?}` | `201 Customer`; `409 wa_number_taken` |
| GET | `/api/customers/{id}` | | `{customer: Customer, packages: Package[], jobs: Job[], payments: Payment[]}` (newest first) |
| PATCH | `/api/customers/{id}` | `{name?, wa_number?, notes?}` | `Customer` |

### Packages

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| POST | `/api/packages` | `{customer_id, service, price?, starts_on?, notes?}` (price defaults to settings) | `201 Package` |
| PATCH | `/api/packages/{id}` | `{price?, starts_on?, notes?}` | `Package` |

### Jobs

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| GET | `/api/jobs?from=&to=&status=` | dates filter on `deadline_date`; without from/to returns undelivered jobs | `Job[]` sorted by deadline |
| POST | `/api/jobs` | `{customer_id, package_id?, title?, addon, addon_price?, raw_received_at?, deadline_date?, deadline_time?, notes?}` | `201 Job` |
| PATCH | `/api/jobs/{id}` | `{title?, addon?, addon_price?, raw_received_at?, deadline_date?, deadline_time?, reset_deadline?, status?, notes?}` | `Job` |
| DELETE | `/api/jobs/{id}` | | `204`; `409 job_delivered` |

Job rules:

- Without `package_id` the API creates a `single` package for the customer at the settings price and
  links the job to it.
- With `package_id`, the package must belong to the customer, must not be expired, and must have a video
  left, else `409 quota_exhausted` or `409 package_expired`. Quota used is counted from linked jobs, so a
  job never takes more than one video.
- `addon_price` defaults to the settings price for the add-on (`regular` usually 0).
- Deadline: when `raw_received_at` is set and no manual date was sent, the API computes it:
  `instant` = raw + `instant_hours` (date and time); `same_day` = raw date if raw arrives on a working day
  by `same_day_cutoff`, else the next working day; `next_day` = next working day; `regular` = 3 working
  days after the raw date. Sending `deadline_date` (and optional `deadline_time`) sets
  `deadline_overridden = true`; weekends are allowed there. `reset_deadline: true` goes back to the
  computed value.
- Setting `raw_received_at` on a `waiting_raw` job moves it to `editing`. `delivered` sets `delivered_at`.

### Payments

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| POST | `/api/payments` | `{customer_id, package_id?, job_id?, amount, paid_on, method?, notes?, media_id?}` (exactly one of package_id / job_id) | `201 Payment` |
| DELETE | `/api/payments/{id}` | | `204` |

A payment on a package with no `starts_on` sets `starts_on = paid_on`. A `job_id` payment pays that
job's add-on.

### Recap

| Method | Path | Response |
| --- | --- | --- |
| GET | `/api/recap` | see below |

```ts
type Recap = {
  date: string;                       // today in Asia/Jakarta
  overdue: Job[]; due_today: Job[]; due_tomorrow: Job[];
  waiting_raw: Job[]; preview_waiting_payment: Job[];
  unpaid: { customer_id: string; customer_name: string; due: number }[];
  expiring: { package: Package; customer_name: string; days_left: number }[];
  pending_drafts: number;
};
```

### Drafts and inbox

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| POST | `/api/drafts/paste` | `{text, customer_id?, images?: [{mime, data_base64}]}` | `201 Draft` (runs the model, takes several seconds) |
| GET | `/api/drafts?status=pending` | | `Draft[]` newest first |
| POST | `/api/drafts/{id}/confirm` | `ConfirmBody` | `{draft: Draft, created: {customer_id, package_id?, job_ids: string[], payment_id?}}`; `409 draft_not_pending` |
| POST | `/api/drafts/{id}/dismiss` | | `Draft` |
| POST | `/api/inbox/process?now=&number=` | | `{processed: number}`: classifies WhatsApp bursts that went quiet; `now=1` skips the quiet window, `number` limits it to one chat |
| GET | `/api/inbox/messages?limit=50` | | `{customer: {id, name, wa_number}, messages: Message[]}[]` latest conversations first |
| GET | `/api/inbox/waiting` | | `{wa_number, customer_id, name, messages, last_at, ready_at}[]`: chats not read into a draft yet; `ready_at` = last message + `quiet_minutes` |
| GET | `/api/media/{id}` | | the image bytes with its content type |

```ts
type ConfirmBody = {
  customer: { id: string } | { name: string; wa_number?: string };
  package?: { service: "single" | "pkg10" | "pkg20"; price?: number; notes?: string };
  jobs?: { package_id?: string | "new"; title?: string; addon: Addon; addon_price?: number;
           raw_received_at?: string; deadline_date?: string; deadline_time?: string; notes?: string }[];
  payment?: { package_id?: string | "new"; job_index?: number; amount: number; paid_on: string;
              method?: string; notes?: string; media_id?: string };
  job_note?: { job_id: string; note: string; status?: JobStatus };
  cancel?: { draft_id?: string; job_id?: string }; // dismiss that unsaved draft, or delete that undelivered job
};
```

A cancel confirm may send `customer: {}`. Cancelling a draft that was already saved returns `409 draft_already_saved`.

`"new"` points at the package created in the same confirm. Everything in one confirm runs in one
transaction; the draft moves from `pending` to `confirmed` in the same transaction, so a second tap
returns the stored result instead of creating records twice.

### Push

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| GET | `/api/push/public-key` | | `{key}` (VAPID public key) |
| POST | `/api/push/subscribe` | `{endpoint, keys: {p256dh, auth}}` | `204` |
| POST | `/api/push/test` | | `{sent: number}` |

### Not called by the web

| Method | Path | Caller |
| --- | --- | --- |
| GET, POST | `/api/webhooks/whatsapp` | Meta (verify challenge, then signed message events) |
| GET | `/api/cron/daily` | Vercel Cron with `Authorization: Bearer $CRON_SECRET`: classifies quiet bursts, sends the daily recap push once per date |
| GET | `/api/health` | anyone, `{ok: true}` |

## Klien bulanan (monthly clients)

Separate from customers, jobs and the order Inbox. A monthly client (Niaghania) has a price list; Sonia logs
videos and events as they happen and bills once a month on the client's `invoice_day` (24): the period runs
from the day after the previous invoice day through the invoice day (25 Nov to 24 Dec). Invoices are made
and sent from the app; nothing sends them on a schedule.

Messages from `settings.owner_numbers` (Sonia's own WhatsApp) never become customer drafts. The API reads
them as a chat turn about monthly clients, with her open drafts (pending WhatsApp notes from the last 48 hours)
and recorded items from the last 45 days as context, and does one of three things:

- **Draft:** new work, a correction or answer to an open draft, or a change to recorded items. A corrected
  draft becomes a new note; the old one is dismissed with `replaced_by` set, and its buttons answer that a
  newer summary exists. The reply lists the items and total plus buttons Catat (or "Ya, ubah" for changes
  only, "Simpan" for both) / Edit / Abaikan. Edit links to `/klien/catatan/{noteId}` in the web app.
- **Question:** when an item or the target of a change is ambiguous, the draft is saved without buttons and
  the bot asks one question; her answer revises that draft.
- **Invoice:** "minta invoice" makes or refreshes the invoice for the open period (or the one that just closed,
  when she says so or the open one is still empty) and sends the PDF to her chat as a plain document, which
  works because she just messaged. It refuses, saying what is missing, while `business_name` or
  `invoice_bank` is empty.
- **Reply:** thanks, greetings or a question about totals get a short answer and no note; only a bare
  acknowledgement gets none. Those messages are marked `owner_done`.

Nothing is written until she taps the first button. Confirming applies changes to recorded items and
recomputes the total of any invoice whose period they touch.

### Shapes

```ts
type Rate = { code: string; label: string; short_label: string; kind: "base" | "addon" | "daily"; amount: number; sort: number; active: boolean };
// short_label (max 24 characters) names the item in the WhatsApp tap menu; an empty value on PUT keeps the stored one.
// base = the video or event itself; addon = added to one video (SDE, Next Day); daily = once per day (ongkos pulang).
// "sde" on a Saturday or Sunday is priced as "weekend_sde" automatically.

type PriceLine = { code: string; label: string; amount: number };

type MonthlyClient = { id: string; name: string; invoice_day: number; notes: string; created_at: string };

type ClientEntry = {
  id: string; entry_date: string; base_code: string; addon_codes: string[]; description: string;
  amount: number; lines: PriceLine[]; note_id: string | null; created_at: string;
};  // amount and lines are frozen when saved

type DailyCharge = { date: string; code: string; label: string; amount: number; note_id: string | null };

type ClientInvoice = {
  id: string; number: string; period_start: string; period_end: string; total: number;
  created_at: string; sent_at: string | null;
};

type ClientNote = {
  id: string; client_id: string | null; client_name: string | null; source: "whatsapp" | "paste";
  text: string; status: "pending" | "confirmed" | "dismissed"; summary: string;
  proposed: {
    entries: { entry_date: string; base_code: string; addon_codes: string[]; description: string;
               amount: number; lines: PriceLine[]; error?: string }[];
    daily_charges: { date: string; code: string; label: string; amount: number; error?: string }[];
    // From the WhatsApp chat only: edits or removals of items already recorded. old/old_amount describe the
    // item when the draft was made.
    changes: { op: "update" | "delete"; target: "entry" | "daily"; old: string; old_amount: number;
               entry_date?: string; base_code?: string; addon_codes?: string[]; description?: string;
               amount: number; lines?: PriceLine[]; error?: string }[];
    total: number;   // new items only
    delta: number;   // what the changes add to or take off the bill
    unclear: string | null;  // also the question the WhatsApp chat asked
  };
  created_at: string; decided_at: string | null;
};
```

Settings gain `owner_numbers: string[]`, `business_name`, `invoice_bank` (multi-line: bank, account number,
name), `invoice_footer`.

### Endpoints

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| GET | `/api/clients` | | `(MonthlyClient & {period: {start, end}, total, entries})[]` for the current period |
| POST | `/api/clients` | `{name, invoice_day?, notes?}` + Idempotency-Key | `201 MonthlyClient` |
| PATCH | `/api/clients/{id}` | `{name?, invoice_day?, notes?}` | `MonthlyClient` |
| GET | `/api/clients/{id}?end=YYYY-MM-DD` | | `{client, rates: Rate[], period: {start, end}, entries: ClientEntry[], daily_charges: DailyCharge[], total, invoice: ClientInvoice \| null}`; `end` picks the period containing that day, default today |
| PUT | `/api/clients/{id}/rates` | `Rate[]` (full list; rates left out are turned off) | `Rate[]` |
| POST | `/api/clients/{id}/entries` | `{entry_date, base_code, addon_codes, description}` + Idempotency-Key | `201 ClientEntry` |
| DELETE | `/api/client-entries/{id}` | | `204` |
| POST | `/api/clients/{id}/daily` | `{date, code}` | `204` (once per day and code) |
| DELETE | `/api/clients/{id}/daily/{date}/{code}` | | `204` |
| POST | `/api/clients/{id}/invoices` | `{period_end?}` | `ClientInvoice` (same number on repeat; total refreshed); `409 empty_period` |
| GET | `/api/client-invoices/{id}/pdf` | | `application/pdf` |
| POST | `/api/client-invoices/{id}/send` | | `{sent}`; `409 window_closed` when Sonia has not messaged the business number in 24 hours and no invoice template is configured (`WHATSAPP_INVOICE_TEMPLATE`, off by default because Meta blocks templates without a payment method) |
| GET | `/api/client-notes?status=pending` | | `ClientNote[]` newest first |
| POST | `/api/client-notes/paste` | `{text}` + Idempotency-Key | `201 ClientNote` (runs the model) |
| GET | `/api/client-notes/{id}` | | `ClientNote` |
| PUT | `/api/client-notes/{id}` | `{client_id, entries, daily_charges}` (amounts are recomputed; `changes` from the chat are kept) | `ClientNote`; `409 note_not_pending` |
| POST | `/api/client-notes/{id}/confirm` | + Idempotency-Key | `{note, result: {entries, daily_charges, changed, removed, total, period_total, period, client_name, invoice_sent}, already_confirmed}`; `409 change_target_gone` when an item to change was deleted meanwhile |
| POST | `/api/client-notes/{id}/dismiss` | | `ClientNote` |

### WhatsApp tap menu

Sonia sends `+` (or `menu`, `catat`) to the business number. The API answers with buttons for the date
(today, yesterday, two days ago), a list of the client's base and daily items, buttons for add-ons
(Weekend SDE is never offered; SDE becomes it on Saturday and Sunday), then Tambah lagi / Selesai / Batal.
Selesai sends the usual summary with Catat / Edit / Abaikan. Taps carry ids starting with `mk:`; the open
session lives in `owner_menu` and closes after 2 idle hours.
