CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE settings (
  id         int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  data       jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE customers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  wa_number  text UNIQUE,
  notes      text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE packages (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id  uuid NOT NULL REFERENCES customers(id),
  service      text NOT NULL CHECK (service IN ('single', 'pkg10', 'pkg20')),
  videos_total int  NOT NULL CHECK (videos_total > 0),
  price        bigint NOT NULL CHECK (price >= 0),
  starts_on    date,
  notes        text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX packages_customer_idx ON packages (customer_id);

-- Quota used is count(jobs) per package, never a stored counter, so a retried write cannot take a video twice.
CREATE TABLE jobs (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id         uuid NOT NULL REFERENCES customers(id),
  package_id          uuid NOT NULL REFERENCES packages(id),
  title               text NOT NULL DEFAULT '',
  addon               text NOT NULL CHECK (addon IN ('instant', 'same_day', 'next_day', 'regular')),
  addon_price         bigint NOT NULL DEFAULT 0 CHECK (addon_price >= 0),
  raw_received_at     timestamptz,
  deadline_date       date,
  deadline_time       time,
  deadline_overridden boolean NOT NULL DEFAULT false,
  status              text NOT NULL DEFAULT 'waiting_raw'
                      CHECK (status IN ('waiting_raw', 'editing', 'revision', 'preview_sent', 'delivered')),
  notes               text NOT NULL DEFAULT '',
  created_at          timestamptz NOT NULL DEFAULT now(),
  delivered_at        timestamptz
);
CREATE INDEX jobs_package_idx ON jobs (package_id);
CREATE INDEX jobs_deadline_idx ON jobs (deadline_date) WHERE status <> 'delivered';

CREATE TABLE media (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sha256     text NOT NULL UNIQUE,
  mime       text NOT NULL,
  bytes      bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE payments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  package_id  uuid REFERENCES packages(id),
  job_id      uuid REFERENCES jobs(id) ON DELETE CASCADE,
  amount      bigint NOT NULL CHECK (amount > 0),
  paid_on     date NOT NULL,
  method      text NOT NULL DEFAULT '',
  notes       text NOT NULL DEFAULT '',
  media_id    uuid REFERENCES media(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((package_id IS NULL) <> (job_id IS NULL))
);
CREATE INDEX payments_customer_idx ON payments (customer_id);

-- One stored response per Idempotency-Key; a replay returns it instead of writing again.
CREATE TABLE idempotency (
  key        text PRIMARY KEY,
  route      text NOT NULL,
  status     int  NOT NULL,
  body       jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE wa_messages (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wamid        text NOT NULL UNIQUE,
  wa_number    text NOT NULL,
  contact_name text NOT NULL DEFAULT '',
  direction    text NOT NULL CHECK (direction IN ('in', 'out')),
  kind         text NOT NULL,
  body         text NOT NULL DEFAULT '',
  wa_media_id  text,
  media_mime   text,
  media_id     uuid REFERENCES media(id),
  sent_at      timestamptz NOT NULL,
  burst_id     uuid,
  raw          jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX wa_messages_number_idx ON wa_messages (wa_number, sent_at);
CREATE INDEX wa_messages_unburst_idx ON wa_messages (wa_number) WHERE burst_id IS NULL;

CREATE TABLE drafts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source         text NOT NULL CHECK (source IN ('paste', 'whatsapp')),
  burst_key      text UNIQUE,
  kind           text NOT NULL CHECK (kind IN ('order', 'raw', 'payment', 'revision', 'other')),
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'dismissed')),
  summary        text NOT NULL DEFAULT '',
  customer_id    uuid REFERENCES customers(id),
  customer_name  text,
  wa_number      text,
  extracted      jsonb NOT NULL DEFAULT '{}',
  duplicate_hint text,
  pasted_text    text,
  media_ids      uuid[] NOT NULL DEFAULT '{}',
  model          text NOT NULL DEFAULT '',
  result         jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  decided_at     timestamptz
);
CREATE INDEX drafts_status_idx ON drafts (status, created_at DESC);

CREATE TABLE push_subscriptions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint   text NOT NULL UNIQUE,
  p256dh     text NOT NULL,
  auth       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One row per business date makes a retried cron run send the recap push at most once.
CREATE TABLE recap_pushes (
  day     date PRIMARY KEY,
  sent_at timestamptz NOT NULL DEFAULT now()
);
