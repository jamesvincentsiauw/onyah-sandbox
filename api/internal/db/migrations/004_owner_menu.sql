-- WhatsApp list rows hold 24 characters, so each price item gets a short name for the tap menu.
ALTER TABLE client_rates ADD COLUMN short_label text NOT NULL DEFAULT '';

UPDATE client_rates r SET short_label = v.short FROM (VALUES
  ('daily', 'Konten Daily'),
  ('traveling', 'Konten Traveling'),
  ('gian_simple', 'gian.oey Simple Edit'),
  ('longform_cut', 'Longform (dipotong)'),
  ('longform_full', 'Longform (full Sonia)'),
  ('event', 'Visit rumah/event'),
  ('sde', 'SDE'),
  ('weekend_sde', 'Weekend SDE'),
  ('next_day', 'Next Day'),
  ('transport_home', 'Ongkos pulang')
) AS v(code, short)
WHERE r.code = v.code AND r.client_id = (SELECT id FROM clients WHERE name = 'Niaghania');

-- Where Sonia is in the tap menu: one open session per number, tied to the note being built.
CREATE TABLE owner_menu (
  wa_number    text PRIMARY KEY,
  note_id      uuid NOT NULL REFERENCES client_notes(id) ON DELETE CASCADE,
  client_id    uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  entry_date   date,
  pending_base text,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
