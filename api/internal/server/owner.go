package server

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/classify"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/whatsapp"
)

// ownerSettle is how long to wait after Sonia's last forwarded message before reading the batch,
// so forwarding five messages at once gives one note and one reply.
const ownerSettle = 3 * time.Second

// handleOwner reacts to Sonia's own messages: button taps act on a note, anything else becomes
// a note for a monthly client once she stops forwarding.
func (s *Server) handleOwner(ctx context.Context, msgs []whatsapp.Message) {
	var notes []whatsapp.Message
	for _, m := range msgs {
		if m.Direction != "in" {
			continue
		}
		if strings.HasPrefix(m.ButtonID, "mk:") {
			s.menuAction(ctx, m.Number, m.ButtonID)
			continue
		}
		if m.ButtonID != "" {
			s.handleOwnerButton(ctx, m)
			continue
		}
		notes = append(notes, m)
	}
	if len(notes) == 0 {
		return
	}
	if len(notes) == 1 && notes[0].Kind == "text" && isMenuTrigger(notes[0].Body) {
		var id string
		if err := s.DB.QueryRow(ctx, `SELECT id FROM wa_messages WHERE wamid = $1`, notes[0].WAMID).Scan(&id); err != nil {
			s.Log.Error("menu trigger", "err", err)
			return
		}
		s.startMenu(ctx, notes[0].Number, id)
		return
	}
	time.Sleep(ownerSettle)
	s.readOwnerBatch(ctx, notes[0].Number, true, time.Hour)
}

// readOwnerBatch reads Sonia's messages that are not handled yet as one chat turn: a new draft, a
// corrected draft, a change to recorded items, or just a reply. settle skips the run when a newer
// message just arrived, because that message's own webhook will read the batch.
func (s *Server) readOwnerBatch(ctx context.Context, number string, settle bool, within time.Duration) bool {
	var out ownerOutcome
	read := false
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		// One reader per owner number at a time; a later webhook finds the messages already taken.
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('owner-notes:' || $1))`, number); err != nil {
			return err
		}
		if settle {
			var newer bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM wa_messages WHERE wa_number = $1 AND direction = 'in'
				AND client_note_id IS NULL AND NOT owner_done AND kind <> 'interactive' AND created_at > now() - $2::interval)`,
				number, fmt.Sprintf("%d milliseconds", (ownerSettle/2).Milliseconds())).Scan(&newer); err != nil {
				return err
			}
			if newer {
				return nil
			}
		}
		rows, err := tx.Query(ctx, `SELECT id, body, kind, sent_at FROM wa_messages WHERE wa_number = $1 AND direction = 'in'
			AND client_note_id IS NULL AND NOT owner_done AND kind <> 'interactive' AND sent_at > now() - $2::interval ORDER BY sent_at FOR UPDATE`,
			number, fmt.Sprintf("%d seconds", int(within.Seconds())))
		if err != nil {
			return err
		}
		var ids, texts []string
		var cm []classify.Msg
		for rows.Next() {
			var id, body, kind string
			var at time.Time
			if err := rows.Scan(&id, &body, &kind, &at); err != nil {
				rows.Close()
				return err
			}
			if kind != "text" && strings.TrimSpace(body) == "" {
				body = "[" + kind + "]"
			}
			ids = append(ids, id)
			texts = append(texts, strings.TrimSpace(body))
			cm = append(cm, classify.Msg{Direction: "out", Text: body, SentAt: at})
		}
		rows.Close()
		if len(ids) == 0 {
			return nil
		}
		sc, err := s.ownerScope(ctx, tx)
		if err != nil {
			return err
		}
		if len(sc.ctx.Clients) == 0 {
			return apiErr(http.StatusConflict, "no_clients", "Belum ada klien bulanan")
		}
		turn, _, err := s.Classifier.ParseOwnerTurn(ctx, cm, sc.ctx, s.Now())
		if err != nil {
			return err
		}
		var refs []string
		for _, c := range turn.Changes {
			refs = append(refs, c.Op+" "+c.Ref)
		}
		s.Log.Info("owner turn", "action", turn.Action, "draft_ref", deref(turn.DraftRef), "entries", len(turn.Entries),
			"daily", len(turn.DailyCharges), "changes", refs, "question", turn.Question != nil)
		out, err = s.applyTurn(ctx, tx, sc, turn, texts, ids)
		read = err == nil
		return err
	})
	if err != nil {
		s.Log.Error("owner chat", "err", err)
		s.reply(ctx, number, "Pesan tadi gagal kebaca. Coba kirim lagi sebentar lagi, atau tempel di menu Klien bulanan.")
		return false
	}
	switch {
	case !read:
		return false
	case out.note != nil && out.question != "":
		s.reply(ctx, number, out.question)
	case out.note != nil:
		ask, button := draftButtons(*out.note)
		if _, err := s.Send.SendButtons(ctx, number, noteMessage(*out.note)+"\n\n"+ask, []whatsapp.Button{
			{ID: "note:confirm:" + out.note.ID, Title: button},
			{ID: "note:edit:" + out.note.ID, Title: "Edit"},
			{ID: "note:dismiss:" + out.note.ID, Title: "Abaikan"},
		}); err != nil {
			s.Log.Error("owner reply", "err", err)
		}
	case out.invoiceClient != "":
		s.sendInvoiceChat(ctx, number, out.invoiceClient, out.invoicePrev)
	case out.reply != "":
		s.reply(ctx, number, out.reply)
	}
	return read
}

// ownerSweepAge is how old an unread owner message must be before the sweep picks it up, so a
// webhook still settling is never raced.
const ownerSweepAge = time.Minute

// sweepOwner reads Sonia's messages that a webhook stored but never turned into a note, for
// example when a run was cut short. It looks back two hours only, so old messages never surprise her.
func (s *Server) sweepOwner(ctx context.Context) int {
	if s.Send == nil {
		return 0
	}
	st, err := s.settings(ctx, s.DB)
	if err != nil || len(st.OwnerNumbers) == 0 {
		return 0
	}
	rows, err := s.DB.Query(ctx, `SELECT wa_number FROM wa_messages WHERE wa_number = ANY($1) AND direction = 'in'
		AND client_note_id IS NULL AND NOT owner_done AND kind <> 'interactive' AND sent_at > now() - interval '2 hours'
		GROUP BY wa_number HAVING max(created_at) < now() - $2::interval`,
		st.OwnerNumbers, fmt.Sprintf("%d seconds", int(ownerSweepAge.Seconds())))
	if err != nil {
		s.Log.Error("owner sweep", "err", err)
		return 0
	}
	numbers, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return 0
	}
	n := 0
	for _, num := range numbers {
		if s.readOwnerBatch(ctx, num, false, 2*time.Hour) {
			n++
		}
	}
	return n
}

func (s *Server) handleOwnerButton(ctx context.Context, m whatsapp.Message) {
	parts := strings.SplitN(m.ButtonID, ":", 3)
	if len(parts) != 3 || parts[0] != "note" {
		return
	}
	action, id := parts[1], parts[2]
	var newer *string
	if err := s.DB.QueryRow(ctx, `SELECT replaced_by FROM client_notes WHERE id = $1`, id).Scan(&newer); err == nil && newer != nil && action != "edit" {
		s.reply(ctx, m.Number, "Ringkasan itu udah diganti sama yang lebih baru. Pakai tombol di pesan paling bawah ya.")
		return
	}
	switch action {
	case "confirm":
		var res noteResult
		var already bool
		err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
			var err error
			res, already, err = s.confirmNoteTx(ctx, tx, id)
			return err
		})
		var ae *APIError
		switch {
		case already:
			s.reply(ctx, m.Number, "Catatan ini udah tercatat sebelumnya.")
		case errors.As(err, &ae):
			s.reply(ctx, m.Number, ae.Message+". Buka catatannya di Onyah buat dibenerin: "+s.noteURL(id))
		case err != nil:
			s.Log.Error("owner confirm", "err", err)
			s.reply(ctx, m.Number, "Gagal nyatet. Coba tap Catat lagi sebentar lagi.")
		default:
			s.reply(ctx, m.Number, confirmText(res))
		}
	case "edit":
		if _, err := s.Send.SendLink(ctx, m.Number, "Buka catatan ini di Onyah, ubah itemnya, lalu tap Catat di sana.", "Buka catatan", s.noteURL(id)); err != nil {
			s.Log.Error("owner edit link", "err", err)
			s.reply(ctx, m.Number, "Buka catatan ini di Onyah: "+s.noteURL(id))
		}
	case "dismiss":
		tag, err := s.DB.Exec(ctx, `UPDATE client_notes SET status = 'dismissed', decided_at = now() WHERE id = $1 AND status = 'pending'`, id)
		if err != nil {
			s.Log.Error("owner dismiss", "err", err)
			return
		}
		if tag.RowsAffected() == 1 {
			s.reply(ctx, m.Number, "Oke, catatan itu diabaikan.")
		} else {
			s.reply(ctx, m.Number, "Catatan itu udah diproses sebelumnya.")
		}
	}
}

func (s *Server) noteURL(id string) string {
	return strings.TrimRight(s.Cfg.AppURL, "/") + "/klien/catatan/" + id
}

func (s *Server) reply(ctx context.Context, to, text string) {
	if s.Send == nil {
		return
	}
	if _, err := s.Send.SendText(ctx, to, text); err != nil {
		s.Log.Error("owner reply", "err", err)
	}
}

// confirmText tells Sonia what a confirmed draft did and where the period total stands.
func confirmText(res noteResult) string {
	var done []string
	if n := res.Entries + res.Daily; n > 0 {
		done = append(done, fmt.Sprintf("tercatat %d item, %s", n, rupiah(res.Total)))
	}
	if res.Changed > 0 {
		done = append(done, fmt.Sprintf("%d item udah diubah", res.Changed))
	}
	if res.Removed > 0 {
		done = append(done, fmt.Sprintf("%d item udah dihapus", res.Removed))
	}
	msg := fmt.Sprintf("Beres buat %s: %s. Total periode %s s.d. %s sekarang %s.", res.ClientName, strings.Join(done, ", "),
		shortDate(res.Period.Start), shortDate(res.Period.End), rupiah(res.PeriodTotal))
	if res.InvoiceSent {
		msg += " Invoice periode itu udah pernah dikirim, jadi bikin dan kirim ulang dari app biar angkanya ikut berubah."
	}
	return msg
}
