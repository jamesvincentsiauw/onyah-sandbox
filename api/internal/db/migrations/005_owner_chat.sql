-- Sonia's messages that only needed a reply (thanks, a question about totals) are read once and
-- never belong to a note, so they are marked done instead.
ALTER TABLE wa_messages ADD COLUMN owner_done boolean NOT NULL DEFAULT false;

-- A draft Sonia corrected in the chat is replaced by a new draft; buttons on the old summary then
-- point her to the newer one.
ALTER TABLE client_notes ADD COLUMN replaced_by uuid REFERENCES client_notes (id);
