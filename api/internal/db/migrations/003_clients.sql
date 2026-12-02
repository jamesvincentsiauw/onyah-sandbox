-- Monthly clients (like Niaghania): each video or event is logged as it happens and billed on a set day.
CREATE TABLE clients (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  invoice_day int  NOT NULL DEFAULT 23 CHECK (invoice_day BETWEEN 1 AND 28),
  notes       text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- A client's price list. kind: base (the video or event itself), addon (added to a video),
-- daily (charged once per day it applies, like transport home).
CREATE TABLE client_rates (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id  uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  code       text NOT NULL,
  label      text NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('base', 'addon', 'daily')),
  amount     bigint NOT NULL CHECK (amount >= 0),
  sort       int NOT NULL DEFAULT 0,
  active     boolean NOT NULL DEFAULT true,
  UNIQUE (client_id, code)
);

-- Notes Sonia forwards from WhatsApp (or pastes), read into proposed entries she confirms.
CREATE TABLE client_notes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id   uuid REFERENCES clients(id) ON DELETE SET NULL,
  source      text NOT NULL CHECK (source IN ('whatsapp', 'paste')),
  text        text NOT NULL,
  message_ids uuid[] NOT NULL DEFAULT '{}',
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'dismissed')),
  summary     text NOT NULL DEFAULT '',
  proposed    jsonb NOT NULL DEFAULT '[]',
  model       text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  decided_at  timestamptz
);
CREATE INDEX client_notes_status_idx ON client_notes (status, created_at DESC);

-- One row per billable item. Amount and breakdown are frozen when saved, so a later price
-- change never rewrites an old invoice.
CREATE TABLE client_entries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id   uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  entry_date  date NOT NULL,
  base_code   text NOT NULL,
  addon_codes text[] NOT NULL DEFAULT '{}',
  description text NOT NULL DEFAULT '',
  amount      bigint NOT NULL,
  lines       jsonb NOT NULL,
  note_id     uuid REFERENCES client_notes(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX client_entries_period_idx ON client_entries (client_id, entry_date);

-- A daily charge (transport home) exists at most once per client and day.
CREATE TABLE client_daily_charges (
  client_id  uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  charge_date date NOT NULL,
  code       text NOT NULL,
  label      text NOT NULL,
  amount     bigint NOT NULL,
  note_id    uuid REFERENCES client_notes(id) ON DELETE SET NULL,
  PRIMARY KEY (client_id, charge_date, code)
);

-- One invoice per client and period; making it again returns the same number.
CREATE TABLE client_invoices (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id    uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  number       text NOT NULL UNIQUE,
  period_start date NOT NULL,
  period_end   date NOT NULL,
  total        bigint NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  sent_at      timestamptz,
  UNIQUE (client_id, period_end)
);

ALTER TABLE wa_messages ADD COLUMN client_note_id uuid REFERENCES client_notes(id) ON DELETE SET NULL;

-- Niaghania's price list as given by Sonia on 2026-12-02.
WITH c AS (INSERT INTO clients (name, invoice_day) VALUES ('Niaghania', 23) RETURNING id)
INSERT INTO client_rates (client_id, code, label, kind, amount, sort)
SELECT c.id, r.code, r.label, r.kind, r.amount, r.sort FROM c, (VALUES
  ('daily',          'Konten Daily @niaghania',                         'base',  110000, 10),
  ('traveling',      'Konten Traveling',                                'base',  110000, 20),
  ('gian_simple',    'Konten @gian.oey Simple Editing',                 'base',   50000, 30),
  ('longform_cut',   'Longform YouTube 15-30 menit (dipotong Niaghania)', 'base', 400000, 40),
  ('longform_full',  'Longform YouTube 15-30 menit (full Sonia)',       'base',  600000, 50),
  ('event',          'Visit rumah/event untuk brainstorm dan shooting', 'base',  300000, 60),
  ('sde',            'SDE (same day edit)',                             'addon',  40000, 70),
  ('weekend_sde',    'Weekend SDE',                                     'addon',  60000, 80),
  ('next_day',       'Next Day',                                        'addon',  25000, 90),
  ('transport_home', 'Ongkos pulang (gak langsung balik ke GS)',        'daily',  70000, 100)
) AS r(code, label, kind, amount, sort);
