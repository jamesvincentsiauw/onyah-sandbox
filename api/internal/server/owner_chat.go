package server

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/classify"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/domain"
)

// How far back the chat reader looks: drafts Sonia may still be correcting, and recorded items she
// may ask to change.
const (
	draftWindow    = 48 * time.Hour
	maxDrafts      = 3
	recordedDays   = 45
	maxRecorded    = 60
	maxRecordedDay = 30
)

type itemRef struct {
	clientID string
	entry    *ClientEntry
	daily    *DailyCharge
}

type ownerScope struct {
	ctx     classify.OwnerContext
	rates   map[string]map[string]domain.Rate
	drafts  map[string]ClientNote
	items   map[string]itemRef
	clients map[string]string // id to name
}

func expandEntries(es []classify.NoteEntry) []ProposedEntry {
	out := []ProposedEntry{}
	for _, e := range es {
		n := min(max(e.Quantity, 1), 50)
		for range n {
			out = append(out, ProposedEntry{EntryDate: e.Date, BaseCode: e.BaseCode, AddonCodes: e.AddonCodes, Description: e.Description})
		}
	}
	return out
}

// ownerScope gathers what the chat reader needs to tell new work from corrections.
func (s *Server) ownerScope(ctx context.Context, tx pgx.Tx) (ownerScope, error) {
	clients, rates, err := s.noteClients(ctx, tx)
	if err != nil {
		return ownerScope{}, err
	}
	sc := ownerScope{rates: rates, drafts: map[string]ClientNote{}, items: map[string]itemRef{}, clients: map[string]string{}}
	sc.ctx.Clients = clients
	today := domain.Today(s.Now())
	for _, c := range clients {
		sc.clients[c.ID] = c.Name
		cl, err := s.oneClient(ctx, tx, c.ID)
		if err != nil {
			return ownerScope{}, err
		}
		start, end := domain.PeriodFor(today, cl.InvoiceDay)
		pstart, pend := domain.PeriodFor(start.AddDate(0, 0, -1), cl.InvoiceDay)
		for _, per := range []struct {
			name       string
			start, end time.Time
		}{{"current", start, end}, {"previous", pstart, pend}} {
			es, ds, err := s.clientEntries(ctx, tx, c.ID, per.start, per.end)
			if err != nil {
				return ownerScope{}, err
			}
			sc.ctx.Periods = append(sc.ctx.Periods, fmt.Sprintf("%s, %s period %s to %s: %d videos or events and %d daily charges recorded, total %s (open drafts not included)",
				c.Name, per.name, per.start.Format(dateFmt), per.end.Format(dateFmt), len(es), len(ds), rupiah(sumPeriod(es, ds))))
		}
	}

	drafts, err := s.notes(ctx, tx, `WHERE n.status = 'pending' AND n.source = 'whatsapp' AND n.created_at > now() - $1::interval
		AND NOT EXISTS (SELECT 1 FROM owner_menu m WHERE m.note_id = n.id) ORDER BY n.created_at DESC LIMIT $2`,
		fmt.Sprintf("%d seconds", int(draftWindow.Seconds())), maxDrafts)
	if err != nil {
		return ownerScope{}, err
	}
	for i, n := range drafts {
		ref := fmt.Sprintf("D%d", i+1)
		sc.drafts[ref] = n
		d := classify.TurnDraft{Ref: ref, Client: deref(n.ClientName), CreatedAt: n.CreatedAt, Text: n.Text, Lines: proposalLines(n.Proposed)}
		if n.Proposed.Unclear != nil {
			d.Question = *n.Proposed.Unclear
		}
		sc.ctx.Drafts = append(sc.ctx.Drafts, d)
	}

	since := today.AddDate(0, 0, -recordedDays)
	rows, err := tx.Query(ctx, `SELECT e.id, e.client_id, to_char(e.entry_date, 'YYYY-MM-DD'), e.base_code, e.addon_codes, e.description, e.amount, e.lines
		FROM client_entries e WHERE e.entry_date >= $1 ORDER BY e.entry_date DESC, e.created_at DESC LIMIT $2`, since, maxRecorded)
	if err != nil {
		return ownerScope{}, err
	}
	n := 0
	for rows.Next() {
		var e ClientEntry
		var clientID string
		var lines []byte
		if err := rows.Scan(&e.ID, &clientID, &e.EntryDate, &e.BaseCode, &e.AddonCodes, &e.Description, &e.Amount, &lines); err != nil {
			rows.Close()
			return ownerScope{}, err
		}
		json.Unmarshal(lines, &e.Lines)
		n++
		ref := fmt.Sprintf("R%d", n)
		sc.items[ref] = itemRef{clientID: clientID, entry: &e}
		sc.ctx.Recorded = append(sc.ctx.Recorded, classify.TurnItem{Ref: ref, Line: fmt.Sprintf("%s, %s, base_code %s, addon_codes [%s], description %q: %s, %s",
			e.EntryDate, sc.clients[clientID], e.BaseCode, strings.Join(e.AddonCodes, ", "), e.Description, itemLabel(e.BaseCode, e.Lines, ""), rupiah(e.Amount))})
	}
	rows.Close()

	drows, err := tx.Query(ctx, `SELECT client_id, to_char(charge_date, 'YYYY-MM-DD'), code, label, amount FROM client_daily_charges
		WHERE charge_date >= $1 ORDER BY charge_date DESC, code LIMIT $2`, since, maxRecordedDay)
	if err != nil {
		return ownerScope{}, err
	}
	defer drows.Close()
	n = 0
	for drows.Next() {
		var d DailyCharge
		var clientID string
		if err := drows.Scan(&clientID, &d.Date, &d.Code, &d.Label, &d.Amount); err != nil {
			return ownerScope{}, err
		}
		n++
		ref := fmt.Sprintf("H%d", n)
		sc.items[ref] = itemRef{clientID: clientID, daily: &d}
		sc.ctx.Recorded = append(sc.ctx.Recorded, classify.TurnItem{Ref: ref, Line: fmt.Sprintf("%s, %s, daily %s: %s, %s",
			d.Date, sc.clients[clientID], d.Code, d.Label, rupiah(d.Amount))})
	}
	return sc, drows.Err()
}

// ownerOutcome is what to send Sonia once the transaction commits.
type ownerOutcome struct {
	note     *ClientNote
	question string
	reply    string
	// invoiceClient is set when she asked for an invoice; invoicePrev picks the period that just closed.
	invoiceClient string
	invoicePrev   bool
}

// applyTurn turns the chat reader's answer into a draft, a replacement for an open draft, or a
// plain reply. ids are Sonia's new messages; they end up in the draft or marked done.
func (s *Server) applyTurn(ctx context.Context, tx pgx.Tx, sc ownerScope, t classify.OwnerTurn, texts, ids []string) (ownerOutcome, error) {
	if t.Action == "invoice" {
		clientID := ""
		switch {
		case t.ClientID != nil && sc.rates[*t.ClientID] != nil:
			clientID = *t.ClientID
		case len(sc.ctx.Clients) == 1:
			clientID = sc.ctx.Clients[0].ID
		}
		_, err := tx.Exec(ctx, `UPDATE wa_messages SET owner_done = true WHERE id = ANY($1)`, ids)
		if clientID == "" {
			return ownerOutcome{reply: "Invoice buat klien yang mana?"}, err
		}
		return ownerOutcome{invoiceClient: clientID, invoicePrev: t.InvoicePeriod == "previous"}, err
	}
	var old *ClientNote
	if t.DraftRef != nil {
		if n, ok := sc.drafts[*t.DraftRef]; ok {
			old = &n
		}
	}
	clientID := ""
	switch {
	case t.ClientID != nil && sc.rates[*t.ClientID] != nil:
		clientID = *t.ClientID
	case old != nil && old.ClientID != nil:
		clientID = *old.ClientID
	case len(sc.ctx.Clients) == 1:
		clientID = sc.ctx.Clients[0].ID
	}
	p := Proposal{Entries: expandEntries(t.Entries), DailyCharges: []ProposedDaily{}, Changes: []ProposedChange{}, Unclear: t.Question}
	for _, d := range t.DailyCharges {
		p.DailyCharges = append(p.DailyCharges, ProposedDaily{Date: d.Date, Code: d.Code})
	}
	// noop is set when the reader proposed a change that leaves the item as it is.
	noop := false
	for _, c := range t.Changes {
		ref, ok := sc.items[c.Ref]
		if !ok {
			continue
		}
		if clientID == "" {
			clientID = ref.clientID
		}
		if ref.clientID != clientID {
			continue
		}
		if ref.daily != nil {
			// Daily charges are only removed; a different one is added through daily_charges.
			p.Changes = append(p.Changes, ProposedChange{Op: "delete", Target: "daily", ChargeDate: ref.daily.Date, ChargeCode: ref.daily.Code,
				Old: fmt.Sprintf("%s, %s: %s", shortDate(ref.daily.Date), ref.daily.Label, rupiah(ref.daily.Amount)), OldAmount: ref.daily.Amount})
			continue
		}
		e := ref.entry
		ch := ProposedChange{Op: c.Op, Target: "entry", EntryID: e.ID, Old: entryLine(*e), OldAmount: e.Amount}
		if c.Op == "update" {
			ch.EntryDate, ch.BaseCode, ch.AddonCodes, ch.Description = c.Date, c.BaseCode, c.AddonCodes, c.Description
			if ch.EntryDate == "" {
				ch.EntryDate = e.EntryDate
			}
			if ch.BaseCode == "" {
				ch.BaseCode = e.BaseCode
			}
			if strings.TrimSpace(ch.Description) == "" {
				ch.Description = e.Description
			}
			if ch.EntryDate == e.EntryDate && ch.BaseCode == e.BaseCode && sameCodes(ch.AddonCodes, e.AddonCodes) && ch.Description == e.Description {
				noop = true
				continue
			}
		} else {
			ch.Op = "delete"
		}
		p.Changes = append(p.Changes, ch)
	}
	if clientID != "" {
		price(&p, sc.rates[clientID])
	}
	if noop && p.empty() && t.Question == nil {
		_, err := tx.Exec(ctx, `UPDATE wa_messages SET owner_done = true WHERE id = ANY($1)`, ids)
		return ownerOutcome{reply: "Aku belum nangkep item itu mau diubah jadi apa. Sebutin itemnya, misalnya \"longform yang tgl 13 jadi cut to cut\"."}, err
	}

	// Emptying an open draft ("yang tadi gak jadi") cancels it.
	if t.Action == "draft" && old != nil && p.empty() && t.Question == nil {
		if _, err := tx.Exec(ctx, `UPDATE client_notes SET status = 'dismissed', decided_at = now() WHERE id = $1 AND status = 'pending'`, old.ID); err != nil {
			return ownerOutcome{}, err
		}
		if _, err := tx.Exec(ctx, `UPDATE wa_messages SET client_note_id = $1 WHERE id = ANY($2)`, old.ID, ids); err != nil {
			return ownerOutcome{}, err
		}
		reply := t.Reply
		if reply == "" {
			reply = "Oke, catatan tadi dibatalin. Gak ada yang dicatat."
		}
		return ownerOutcome{reply: reply}, nil
	}
	if t.Action != "draft" || (p.empty() && t.Question == nil) {
		_, err := tx.Exec(ctx, `UPDATE wa_messages SET owner_done = true WHERE id = ANY($1)`, ids)
		reply := t.Reply
		if t.Action == "draft" && reply == "" {
			reply = "Aku belum nemu item yang bisa dicatat dari pesan itu. Coba tulis lagi, misalnya \"Nia daily 2 SDE\"."
		}
		return ownerOutcome{reply: reply}, err
	}

	text := strings.Join(texts, "\n\n")
	msgIDs := append([]string{}, ids...)
	if old != nil {
		text = old.Text + "\n\n" + text
		var prevIDs []string
		if err := tx.QueryRow(ctx, `SELECT message_ids FROM client_notes WHERE id = $1`, old.ID).Scan(&prevIDs); err != nil {
			return ownerOutcome{}, err
		}
		msgIDs = append(prevIDs, msgIDs...)
	}
	pb, _ := json.Marshal(p)
	var id string
	if err := tx.QueryRow(ctx, `INSERT INTO client_notes (client_id, source, text, message_ids, summary, proposed, model)
		VALUES (NULLIF($1, '')::uuid, 'whatsapp', $2, $3, $4, $5, $6) RETURNING id`,
		clientID, text, msgIDs, t.Summary, pb, s.Classifier.Model).Scan(&id); err != nil {
		return ownerOutcome{}, err
	}
	if old != nil {
		if _, err := tx.Exec(ctx, `UPDATE client_notes SET status = 'dismissed', decided_at = now(), replaced_by = $2
			WHERE id = $1 AND status = 'pending'`, old.ID, id); err != nil {
			return ownerOutcome{}, err
		}
		if _, err := tx.Exec(ctx, `UPDATE wa_messages SET client_note_id = $2 WHERE client_note_id = $1`, old.ID, id); err != nil {
			return ownerOutcome{}, err
		}
	}
	if _, err := tx.Exec(ctx, `UPDATE wa_messages SET client_note_id = $1 WHERE id = ANY($2)`, id, ids); err != nil {
		return ownerOutcome{}, err
	}
	n, err := s.oneNote(ctx, tx, id)
	if err != nil {
		return ownerOutcome{}, err
	}
	out := ownerOutcome{note: &n}
	if t.Question != nil {
		out.question = *t.Question
	}
	return out, nil
}

// draftButtons words the question and first button by what the draft does.
func draftButtons(n ClientNote) (string, string) {
	adds := len(n.Proposed.Entries) > 0 || len(n.Proposed.DailyCharges) > 0
	switch {
	case adds && len(n.Proposed.Changes) > 0:
		return "Simpan semuanya?", "Simpan"
	case len(n.Proposed.Changes) > 0:
		return "Terapkan perubahan ini?", "Ya, ubah"
	}
	return "Catat sekarang?", "Catat"
}

func sameCodes(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	seen := map[string]int{}
	for _, x := range a {
		seen[x]++
	}
	for _, x := range b {
		if seen[x] == 0 {
			return false
		}
		seen[x]--
	}
	return true
}
