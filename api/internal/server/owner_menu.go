package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/domain"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/whatsapp"
)

// The tap menu lets Sonia log work without typing: "+" starts it, and every later step is a list
// row or a reply button whose id starts with "mk:".

func isMenuTrigger(text string) bool {
	switch strings.ToLower(strings.TrimSpace(text)) {
	case "+", "menu", "catat":
		return true
	}
	return false
}

// menuIdle is how long an unfinished menu stays open before "+" starts a fresh one.
const menuIdle = 2 * time.Hour

func (s *Server) startMenu(ctx context.Context, number, messageID string) {
	clients, _, err := s.noteClients(ctx, s.DB)
	if err != nil || len(clients) == 0 {
		s.reply(ctx, number, "Belum ada klien bulanan di Onyah.")
		return
	}
	if len(clients) > 1 {
		var rows []whatsapp.ListRow
		for _, c := range clients {
			rows = append(rows, whatsapp.ListRow{ID: "mk:client:" + c.ID, Title: c.Name})
		}
		if _, err := s.Send.SendList(ctx, number, "Catat buat klien yang mana?", "Pilih klien", rows); err != nil {
			s.Log.Error("menu list", "err", err)
		}
		s.DB.Exec(ctx, `UPDATE wa_messages SET client_note_id = NULL WHERE id = $1`, messageID)
		return
	}
	s.openMenu(ctx, number, clients[0].ID, messageID)
}

// openMenu starts a new note for the client and asks for the date.
func (s *Server) openMenu(ctx context.Context, number, clientID, messageID string) {
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		// An open, unfinished menu note is dropped so only one session exists per number.
		if _, err := tx.Exec(ctx, `UPDATE client_notes SET status = 'dismissed', decided_at = now()
			WHERE id = (SELECT note_id FROM owner_menu WHERE wa_number = $1) AND status = 'pending'
			AND proposed->'entries' = '[]'::jsonb AND proposed->'daily_charges' = '[]'::jsonb`, number); err != nil {
			return err
		}
		var noteID string
		if err := tx.QueryRow(ctx, `INSERT INTO client_notes (client_id, source, text, summary, proposed, model)
			VALUES ($1, 'whatsapp', 'Lewat menu WhatsApp', 'Dicatat lewat menu WhatsApp', '{"entries":[],"daily_charges":[],"total":0,"unclear":null}', 'menu')
			RETURNING id`, clientID).Scan(&noteID); err != nil {
			return err
		}
		if messageID != "" {
			if _, err := tx.Exec(ctx, `UPDATE wa_messages SET client_note_id = $2 WHERE id = $1`, messageID, noteID); err != nil {
				return err
			}
		}
		_, err := tx.Exec(ctx, `INSERT INTO owner_menu (wa_number, note_id, client_id) VALUES ($1, $2, $3)
			ON CONFLICT (wa_number) DO UPDATE SET note_id = EXCLUDED.note_id, client_id = EXCLUDED.client_id,
			entry_date = NULL, pending_base = NULL, updated_at = now()`, number, noteID, clientID)
		return err
	})
	if err != nil {
		s.Log.Error("menu open", "err", err)
		s.reply(ctx, number, "Menu gagal dibuka. Coba kirim + lagi.")
		return
	}
	s.askDate(ctx, number)
}

func (s *Server) askDate(ctx context.Context, number string) {
	today := domain.Today(s.Now())
	label := func(d time.Time) string { return shortDate(d.Format(dateFmt)) }
	s.sendButtons(ctx, number, "Catat buat tanggal berapa?", []whatsapp.Button{
		{ID: "mk:date:0", Title: "Hari ini, " + label(today)},
		{ID: "mk:date:1", Title: "Kemarin, " + label(today.AddDate(0, 0, -1))},
		{ID: "mk:date:2", Title: label(today.AddDate(0, 0, -2))},
	})
}

type menuSession struct {
	noteID, clientID string
	date             *time.Time
	pendingBase      *string
	updated          time.Time
}

func (s *Server) menuSession(ctx context.Context, q querier, number string) (menuSession, error) {
	var m menuSession
	err := q.QueryRow(ctx, `SELECT note_id, client_id, entry_date, pending_base, updated_at FROM owner_menu WHERE wa_number = $1`, number).
		Scan(&m.noteID, &m.clientID, &m.date, &m.pendingBase, &m.updated)
	return m, err
}

// menuAction handles one tap in the menu.
func (s *Server) menuAction(ctx context.Context, number, id string) {
	parts := strings.SplitN(strings.TrimPrefix(id, "mk:"), ":", 2)
	action, arg := parts[0], ""
	if len(parts) == 2 {
		arg = parts[1]
	}
	if action == "client" {
		s.openMenu(ctx, number, arg, "")
		return
	}
	m, err := s.menuSession(ctx, s.DB, number)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && s.Now().Sub(m.updated) > menuIdle) {
		s.reply(ctx, number, "Menu ini udah ditutup. Kirim + buat mulai lagi.")
		return
	}
	if err != nil {
		s.Log.Error("menu session", "err", err)
		return
	}
	var status string
	if err := s.DB.QueryRow(ctx, `SELECT status FROM client_notes WHERE id = $1`, m.noteID).Scan(&status); err != nil || status != "pending" {
		s.reply(ctx, number, "Catatan ini udah diproses. Kirim + buat mulai catatan baru.")
		return
	}
	rates, err := s.clientRates(ctx, s.DB, m.clientID, true)
	if err != nil {
		s.Log.Error("menu rates", "err", err)
		return
	}
	rm := rateMap(rates)

	switch action {
	case "date":
		days := map[string]int{"0": 0, "1": 1, "2": 2}[arg]
		d := domain.Today(s.Now()).AddDate(0, 0, -days)
		s.DB.Exec(ctx, `UPDATE owner_menu SET entry_date = $2, pending_base = NULL, updated_at = now() WHERE wa_number = $1`, number, d)
		s.askItem(ctx, number, rates, d)
	case "base":
		if _, ok := rm[arg]; !ok || m.date == nil {
			s.askDate(ctx, number)
			return
		}
		s.DB.Exec(ctx, `UPDATE owner_menu SET pending_base = $2, updated_at = now() WHERE wa_number = $1`, number, arg)
		s.askAddon(ctx, number, rates, rm[arg])
	case "addon":
		if m.pendingBase == nil || m.date == nil {
			s.askItem(ctx, number, rates, deref2(m.date, domain.Today(s.Now())))
			return
		}
		var addons []string
		if arg != "none" {
			addons = []string{arg}
		}
		s.addToNote(ctx, number, m, rm, func(p *Proposal) string {
			p.Entries = append(p.Entries, ProposedEntry{EntryDate: m.date.Format(dateFmt), BaseCode: *m.pendingBase, AddonCodes: addons})
			return ""
		})
	case "daily":
		if m.date == nil {
			s.askDate(ctx, number)
			return
		}
		s.addToNote(ctx, number, m, rm, func(p *Proposal) string {
			for _, d := range p.DailyCharges {
				if d.Date == m.date.Format(dateFmt) && d.Code == arg {
					return "Ongkos ini udah ada buat tanggal itu, dihitung sekali sehari."
				}
			}
			p.DailyCharges = append(p.DailyCharges, ProposedDaily{Date: m.date.Format(dateFmt), Code: arg})
			return ""
		})
	case "more":
		s.askItem(ctx, number, rates, deref2(m.date, domain.Today(s.Now())))
	case "day":
		s.askDate(ctx, number)
	case "done":
		n, err := s.oneNote(ctx, s.DB, m.noteID)
		if err != nil {
			s.Log.Error("menu done", "err", err)
			return
		}
		if len(n.Proposed.Entries) == 0 && len(n.Proposed.DailyCharges) == 0 {
			s.reply(ctx, number, "Belum ada item. Pilih item dulu, atau kirim + buat mulai lagi.")
			return
		}
		s.DB.Exec(ctx, `DELETE FROM owner_menu WHERE wa_number = $1`, number)
		s.sendButtons(ctx, number, noteMessage(n)+"\n\nCatat sekarang?", []whatsapp.Button{
			{ID: "note:confirm:" + n.ID, Title: "Catat"},
			{ID: "note:edit:" + n.ID, Title: "Edit"},
			{ID: "note:dismiss:" + n.ID, Title: "Abaikan"},
		})
	case "cancel":
		s.DB.Exec(ctx, `UPDATE client_notes SET status = 'dismissed', decided_at = now() WHERE id = $1 AND status = 'pending'`, m.noteID)
		s.DB.Exec(ctx, `DELETE FROM owner_menu WHERE wa_number = $1`, number)
		s.reply(ctx, number, "Oke, dibatalin. Gak ada yang dicatat.")
	}
}

func deref2(t *time.Time, def time.Time) time.Time {
	if t == nil {
		return def
	}
	return *t
}

func label(r domain.Rate) string {
	if r.ShortLabel != "" {
		return r.ShortLabel
	}
	return r.Label
}

func (s *Server) askItem(ctx context.Context, number string, rates []domain.Rate, day time.Time) {
	var rows []whatsapp.ListRow
	for _, r := range rates {
		switch r.Kind {
		case "base":
			rows = append(rows, whatsapp.ListRow{ID: "mk:base:" + r.Code, Title: label(r), Description: rupiah(r.Amount)})
		case "daily":
			rows = append(rows, whatsapp.ListRow{ID: "mk:daily:" + r.Code, Title: label(r), Description: rupiah(r.Amount) + ", sekali per hari"})
		}
	}
	// WhatsApp lists hold at most 10 rows; the last row switches the date.
	if len(rows) > 9 {
		rows = rows[:9]
	}
	rows = append(rows, whatsapp.ListRow{ID: "mk:day", Title: "Ganti tanggal"})
	if _, err := s.Send.SendList(ctx, number, fmt.Sprintf("Pilih item buat %s.", longDate(day.Format(dateFmt))), "Pilih item", rows); err != nil {
		s.Log.Error("menu list", "err", err)
	}
}

// askAddon offers the video's add-ons as buttons. Weekend SDE is left out: the price rule turns SDE
// into Weekend SDE on Saturday and Sunday.
func (s *Server) askAddon(ctx context.Context, number string, rates []domain.Rate, base domain.Rate) {
	var buttons []whatsapp.Button
	for _, r := range rates {
		if r.Kind != "addon" || r.Code == "weekend_sde" {
			continue
		}
		if len(buttons) == 2 {
			break
		}
		buttons = append(buttons, whatsapp.Button{ID: "mk:addon:" + r.Code, Title: fmt.Sprintf("%s +%s", label(r), shortRupiah(r.Amount))})
	}
	buttons = append(buttons, whatsapp.Button{ID: "mk:addon:none", Title: "Tanpa tambahan"})
	s.sendButtons(ctx, number, fmt.Sprintf("%s (%s). Pakai tambahan?", label(base), rupiah(base.Amount)), buttons)
}

func shortRupiah(v int64) string {
	if v%1000 == 0 {
		return fmt.Sprintf("%drb", v/1000)
	}
	return rupiah(v)
}

// addToNote changes the menu note's proposal, prices it and tells Sonia the running total.
func (s *Server) addToNote(ctx context.Context, number string, m menuSession, rm map[string]domain.Rate, change func(*Proposal) string) {
	var msg string
	var p Proposal
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var pb []byte
		if err := tx.QueryRow(ctx, `SELECT proposed FROM client_notes WHERE id = $1 FOR UPDATE`, m.noteID).Scan(&pb); err != nil {
			return err
		}
		json.Unmarshal(pb, &p)
		entries, daily := len(p.Entries), len(p.DailyCharges)
		if warn := change(&p); warn != "" {
			msg = warn
			return nil
		}
		price(&p, rm)
		// Name what was just added: the new daily charge if one appeared, else the new video.
		switch {
		case len(p.DailyCharges) > daily:
			d := p.DailyCharges[len(p.DailyCharges)-1]
			msg = d.Label + ": " + rupiah(d.Amount)
		case len(p.Entries) > entries:
			e := p.Entries[len(p.Entries)-1]
			var names []string
			for _, l := range e.Lines {
				names = append(names, l.Label)
			}
			msg = strings.Join(names, " + ") + ": " + rupiah(e.Amount)
			if e.Error != "" {
				msg = e.BaseCode + ": " + e.Error
			}
		}
		msg = fmt.Sprintf("Ditambah %s\nTotal sementara %s.", msg, rupiah(p.Total))
		nb, _ := json.Marshal(p)
		if _, err := tx.Exec(ctx, `UPDATE client_notes SET proposed = $2 WHERE id = $1`, m.noteID, nb); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE owner_menu SET pending_base = NULL, updated_at = now() WHERE wa_number = $1`, number)
		return err
	})
	if err != nil {
		s.Log.Error("menu add", "err", err)
		s.reply(ctx, number, "Gagal nambah item. Coba pilih lagi.")
		return
	}
	s.sendButtons(ctx, number, msg, []whatsapp.Button{
		{ID: "mk:more", Title: "Tambah lagi"},
		{ID: "mk:done", Title: "Selesai"},
		{ID: "mk:cancel", Title: "Batal"},
	})
}

func (s *Server) sendButtons(ctx context.Context, number, body string, b []whatsapp.Button) {
	if _, err := s.Send.SendButtons(ctx, number, body, b); err != nil {
		s.Log.Error("menu buttons", "err", err)
	}
}
