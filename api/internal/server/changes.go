package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/domain"
)

var errChangeGone = apiErr(http.StatusConflict, "change_target_gone", "Item yang mau diubah udah gak ada, mungkin udah dihapus")

// applyChange edits or removes one recorded item and returns the date it was recorded on.
func (s *Server) applyChange(ctx context.Context, tx pgx.Tx, clientID string, rates map[string]domain.Rate, ch ProposedChange) (string, error) {
	if ch.Target == "daily" {
		tag, err := tx.Exec(ctx, `DELETE FROM client_daily_charges WHERE client_id = $1 AND charge_date = $2::date AND code = $3`,
			clientID, ch.ChargeDate, ch.ChargeCode)
		if err != nil {
			return "", err
		}
		if tag.RowsAffected() == 0 {
			return "", errChangeGone
		}
		return ch.ChargeDate, nil
	}
	var oldDate, owner string
	err := tx.QueryRow(ctx, `SELECT to_char(entry_date, 'YYYY-MM-DD'), client_id FROM client_entries WHERE id = $1 FOR UPDATE`, ch.EntryID).
		Scan(&oldDate, &owner)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", errChangeGone
	}
	if err != nil {
		return "", err
	}
	if owner != clientID {
		return "", badRequest("Item itu punya klien lain")
	}
	if ch.Op == "delete" {
		_, err := tx.Exec(ctx, `DELETE FROM client_entries WHERE id = $1`, ch.EntryID)
		return oldDate, err
	}
	d, err := time.ParseInLocation(dateFmt, ch.EntryDate, domain.Jakarta)
	if err != nil {
		return "", badRequest("Tanggal item harus YYYY-MM-DD")
	}
	amount, lines, addons, err := domain.PriceEntry(d, ch.BaseCode, ch.AddonCodes, rates)
	if err != nil {
		return "", badRequest(err.Error())
	}
	lb, _ := json.Marshal(lines)
	_, err = tx.Exec(ctx, `UPDATE client_entries SET entry_date = $2::date, base_code = $3, addon_codes = $4, description = $5,
		amount = $6, lines = $7 WHERE id = $1`, ch.EntryID, ch.EntryDate, ch.BaseCode, addons, strings.TrimSpace(ch.Description), amount, lb)
	return oldDate, err
}

// refreshInvoices recomputes the total of every invoice whose period holds one of the dates, and
// reports whether any of them was already sent to Sonia.
func (s *Server) refreshInvoices(ctx context.Context, tx pgx.Tx, clientID string, dates map[string]bool) (bool, error) {
	rows, err := tx.Query(ctx, `SELECT id, period_start, period_end, sent_at IS NOT NULL FROM client_invoices WHERE client_id = $1`, clientID)
	if err != nil {
		return false, err
	}
	type inv struct {
		id         string
		start, end time.Time
		sent       bool
	}
	var invs []inv
	for rows.Next() {
		var x inv
		if err := rows.Scan(&x.id, &x.start, &x.end, &x.sent); err != nil {
			rows.Close()
			return false, err
		}
		invs = append(invs, x)
	}
	rows.Close()
	sent := false
	for _, x := range invs {
		hit := false
		for d := range dates {
			if d >= x.start.Format(dateFmt) && d <= x.end.Format(dateFmt) {
				hit = true
				break
			}
		}
		if !hit {
			continue
		}
		es, ds, err := s.clientEntries(ctx, tx, clientID, x.start, x.end)
		if err != nil {
			return false, err
		}
		if _, err := tx.Exec(ctx, `UPDATE client_invoices SET total = $2 WHERE id = $1`, x.id, sumPeriod(es, ds)); err != nil {
			return false, err
		}
		sent = sent || x.sent
	}
	return sent, nil
}

// itemLabel names a priced item from its lines, falling back to the code.
func itemLabel(code string, lines []domain.PriceLine, desc string) string {
	label := code
	if len(lines) > 0 {
		var parts []string
		for _, l := range lines {
			parts = append(parts, l.Label)
		}
		label = strings.Join(parts, " + ")
	}
	if desc != "" {
		label += " (" + desc + ")"
	}
	return label
}

func entryLine(e ClientEntry) string {
	return fmt.Sprintf("%s, %s: %s", shortDate(e.EntryDate), itemLabel(e.BaseCode, e.Lines, e.Description), rupiah(e.Amount))
}

// proposalLines lists what a draft records and changes, oldest date first, one line each.
func proposalLines(p Proposal) []string {
	type line struct {
		date, text string
	}
	var ls []line
	for _, e := range p.Entries {
		amt := rupiah(e.Amount)
		if e.Error != "" {
			amt = "belum jelas: " + e.Error
		}
		ls = append(ls, line{e.EntryDate, fmt.Sprintf("%s, %s: %s", shortDate(e.EntryDate), itemLabel(e.BaseCode, e.Lines, e.Description), amt)})
	}
	for _, d := range p.DailyCharges {
		if d.Error != "" {
			continue
		}
		ls = append(ls, line{d.Date, fmt.Sprintf("%s, %s: %s", shortDate(d.Date), d.Label, rupiah(d.Amount))})
	}
	sort.SliceStable(ls, func(i, j int) bool { return ls[i].date < ls[j].date })
	out := make([]string, 0, len(ls)+len(p.Changes))
	for _, l := range ls {
		out = append(out, l.text)
	}
	for _, c := range p.Changes {
		switch {
		case c.Op == "delete":
			out = append(out, "Hapus "+c.Old)
		case c.Error != "":
			out = append(out, "Ubah "+c.Old+", belum jelas: "+c.Error)
		default:
			out = append(out, fmt.Sprintf("Ubah %s jadi %s, %s: %s", c.Old, shortDate(c.EntryDate), itemLabel(c.BaseCode, c.Lines, c.Description), rupiah(c.Amount)))
		}
	}
	return out
}

func signedRupiah(v int64) string {
	if v > 0 {
		return "+" + rupiah(v)
	}
	return rupiah(v)
}

// noteMessage is the WhatsApp reply listing what a note will record or change.
func noteMessage(n ClientNote) string {
	var b strings.Builder
	name := "klien"
	if n.ClientName != nil {
		name = *n.ClientName
	}
	fmt.Fprintf(&b, "Catatan buat %s:\n", name)
	ls := proposalLines(n.Proposed)
	for _, l := range ls {
		b.WriteString("- " + l + "\n")
	}
	if len(ls) == 0 {
		b.WriteString("Belum ada item yang kebaca.\n")
	}
	if len(n.Proposed.Entries) > 0 || len(n.Proposed.DailyCharges) > 0 || len(n.Proposed.Changes) == 0 {
		fmt.Fprintf(&b, "Total: %s\n", rupiah(n.Proposed.Total))
	}
	if len(n.Proposed.Changes) > 0 {
		fmt.Fprintf(&b, "Tagihan berubah %s\n", signedRupiah(n.Proposed.Delta))
	}
	if n.Proposed.Unclear != nil && *n.Proposed.Unclear != "" {
		b.WriteString("\nCatatan: " + *n.Proposed.Unclear + "\n")
	}
	return strings.TrimSpace(b.String())
}
