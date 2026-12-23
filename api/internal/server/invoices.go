package server

import (
	"bytes"
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/go-pdf/fpdf"
	"github.com/jackc/pgx/v5"

	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/domain"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/whatsapp"
)

func (s *Server) invoiceFor(ctx context.Context, q querier, where string, args ...any) (ClientInvoice, error) {
	var inv ClientInvoice
	err := q.QueryRow(ctx, `SELECT id, number, to_char(period_start, 'YYYY-MM-DD'), to_char(period_end, 'YYYY-MM-DD'), total, created_at, sent_at
		FROM client_invoices `+where, args...).Scan(&inv.ID, &inv.Number, &inv.PeriodStart, &inv.PeriodEnd, &inv.Total, &inv.CreatedAt, &inv.SentAt)
	return inv, err
}

var nonAlnum = regexp.MustCompile(`[^A-Z0-9]+`)

// createInvoice makes (or refreshes) the invoice for the period ending on periodEnd. The number is
// stable per client and period, so pressing the button twice gives the same invoice.
func (s *Server) createInvoice(w http.ResponseWriter, r *http.Request) {
	var in struct {
		PeriodEnd string `json:"period_end"`
	}
	if err := decode(r, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	ctx, id := r.Context(), r.PathValue("id")
	day := domain.Today(s.Now())
	if in.PeriodEnd != "" {
		t, err := time.ParseInLocation(dateFmt, in.PeriodEnd, domain.Jakarta)
		if err != nil {
			s.fail(w, r, badRequest("Format tanggal harus YYYY-MM-DD"))
			return
		}
		day = t
	}
	var inv ClientInvoice
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var err error
		inv, err = s.createInvoiceTx(ctx, tx, id, day)
		return err
	})
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, inv)
}

func (s *Server) createInvoiceTx(ctx context.Context, tx pgx.Tx, id string, day time.Time) (ClientInvoice, error) {
	var inv ClientInvoice
	err := func() error {
		c, err := s.oneClient(ctx, tx, id)
		if err != nil {
			return err
		}
		start, end := domain.PeriodFor(day, c.InvoiceDay)
		es, ds, err := s.clientEntries(ctx, tx, id, start, end)
		if err != nil {
			return err
		}
		if len(es) == 0 && len(ds) == 0 {
			return apiErr(http.StatusConflict, "empty_period", "Belum ada item di periode ini")
		}
		slug := strings.Trim(nonAlnum.ReplaceAllString(strings.ToUpper(c.Name), "-"), "-")
		number := fmt.Sprintf("INV-%s-%s", slug, end.Format("200601"))
		total := sumPeriod(es, ds)
		// The number is per month, so when the invoice day changed mid-month the earlier invoice for
		// that month takes the new period and counts as unsent again.
		tag, err := tx.Exec(ctx, `UPDATE client_invoices SET period_start = $3, period_end = $4, total = $5,
			sent_at = CASE WHEN period_start = $3 AND period_end = $4 THEN sent_at END
			WHERE client_id = $1 AND number = $2`, id, number, start, end, total)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			if _, err := tx.Exec(ctx, `INSERT INTO client_invoices (client_id, number, period_start, period_end, total)
				VALUES ($1, $2, $3, $4, $5) ON CONFLICT (client_id, period_end) DO UPDATE SET total = EXCLUDED.total`,
				id, number, start, end, total); err != nil {
				return err
			}
		}
		inv, err = s.invoiceFor(ctx, tx, `WHERE client_id = $1 AND period_end = $2`, id, end)
		return err
	}()
	return inv, err
}

func (s *Server) invoicePDF(ctx context.Context, invID string) (ClientInvoice, []byte, string, error) {
	inv, err := s.invoiceFor(ctx, s.DB, `WHERE id = $1`, invID)
	if err != nil {
		return inv, nil, "", err
	}
	var clientID string
	if err := s.DB.QueryRow(ctx, `SELECT client_id FROM client_invoices WHERE id = $1`, invID).Scan(&clientID); err != nil {
		return inv, nil, "", err
	}
	c, err := s.oneClient(ctx, s.DB, clientID)
	if err != nil {
		return inv, nil, "", err
	}
	start, _ := time.ParseInLocation(dateFmt, inv.PeriodStart, domain.Jakarta)
	end, _ := time.ParseInLocation(dateFmt, inv.PeriodEnd, domain.Jakarta)
	es, ds, err := s.clientEntries(ctx, s.DB, clientID, start, end)
	if err != nil {
		return inv, nil, "", err
	}
	st, err := s.settings(ctx, s.DB)
	if err != nil {
		return inv, nil, "", err
	}
	b, err := renderInvoice(inv, c, es, ds, st, s.Now())
	return inv, b, inv.Number + ".pdf", err
}

func (s *Server) getInvoicePDF(w http.ResponseWriter, r *http.Request) {
	_, b, name, err := s.invoicePDF(r.Context(), r.PathValue("id"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "application/pdf")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`inline; filename="%s"`, name))
	w.Header().Set("Cache-Control", "private, no-store")
	w.Write(b)
}

// sendInvoice delivers the PDF and a short report to Sonia's numbers. WhatsApp allows this only
// within 24 hours of Sonia's last message to the business number.
func (s *Server) sendInvoice(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	inv, b, name, err := s.invoicePDF(ctx, r.PathValue("id"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	st, err := s.settings(ctx, s.DB)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if len(st.OwnerNumbers) == 0 {
		s.fail(w, r, badRequest("Isi nomor WA Sonia di menu Atur dulu"))
		return
	}
	if s.Send == nil || s.Send.PhoneNumberID == "" {
		s.fail(w, r, apiErr(http.StatusServiceUnavailable, "whatsapp_off", "WhatsApp belum disambungkan"))
		return
	}
	sent, err := s.deliverInvoice(ctx, inv, b, name, st.OwnerNumbers)
	if err != nil {
		if errors.Is(err, whatsapp.ErrWindowClosed) {
			s.fail(w, r, apiErr(http.StatusConflict, "window_closed",
				"WhatsApp cuma bisa kirim PDF kalau Sonia chat nomor bisnis dalam 24 jam terakhir. Kirim chat apa aja ke nomor bisnis, lalu coba lagi, atau pakai tombol Bagikan."))
			return
		}
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"sent": sent})
}

// deliverInvoice sends the PDF as a plain document inside the 24 hour window, and through the
// approved template otherwise when one is configured.
func (s *Server) deliverInvoice(ctx context.Context, inv ClientInvoice, pdf []byte, name string, to []string) (int, error) {
	caption := fmt.Sprintf("Invoice %s\nPeriode %s s.d. %s\nTotal %s", inv.Number, shortDate(inv.PeriodStart), shortDate(inv.PeriodEnd), rupiah(inv.Total))
	period := fmt.Sprintf("%s s.d. %s", shortDate(inv.PeriodStart), shortDate(inv.PeriodEnd))
	sent := 0
	for _, n := range to {
		// Meta may accept a free-form message outside the window and drop it later, so pick the
		// route from Sonia's last message instead of waiting for an error.
		var last *time.Time
		if err := s.DB.QueryRow(ctx, `SELECT max(sent_at) FROM wa_messages WHERE wa_number = $1 AND direction = 'in'`, n).Scan(&last); err != nil {
			return sent, err
		}
		open := last != nil && s.Now().Sub(*last) < 23*time.Hour
		var err error
		switch {
		case open:
			_, err = s.Send.SendDocument(ctx, n, pdf, "application/pdf", name, caption)
		case s.Cfg.InvoiceTemplate != "":
			_, err = s.Send.SendTemplateDocument(ctx, n, s.Cfg.InvoiceTemplate, s.Cfg.TemplateLang, pdf, name,
				[]string{inv.Number, period, rupiah(inv.Total)})
			if err != nil {
				s.Log.Error("invoice template", "err", err)
				err = whatsapp.ErrWindowClosed
			}
		default:
			err = whatsapp.ErrWindowClosed
		}
		if err != nil {
			return sent, err
		}
		sent++
	}
	s.DB.Exec(ctx, `UPDATE client_invoices SET sent_at = now() WHERE id = $1`, inv.ID)
	return sent, nil
}

// cronInvoices makes today's invoices and sends them to Sonia once. It is not scheduled in
// vercel.json: invoices are made from the app, so this only runs when called with the cron secret.
func (s *Server) cronInvoices(w http.ResponseWriter, r *http.Request) {
	want := "Bearer " + s.Cfg.CronSecret
	if s.Cfg.CronSecret == "" || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte(want)) != 1 {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	ctx := r.Context()
	today := domain.Today(s.Now())
	st, err := s.settings(ctx, s.DB)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	rows, err := s.DB.Query(ctx, `SELECT id FROM clients WHERE invoice_day = $1`, today.Day())
	if err != nil {
		s.fail(w, r, err)
		return
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		s.fail(w, r, err)
		return
	}
	type result struct {
		Client string `json:"client"`
		Number string `json:"number,omitempty"`
		Status string `json:"status"`
	}
	out := []result{}
	for _, id := range ids {
		var inv ClientInvoice
		err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
			var err error
			inv, err = s.createInvoiceTx(ctx, tx, id, today)
			return err
		})
		var ae *APIError
		switch {
		case errors.As(err, &ae) && ae.Code == "empty_period":
			out = append(out, result{Client: id, Status: "empty"})
			continue
		case err != nil:
			s.Log.Error("cron invoice", "client", id, "err", err)
			out = append(out, result{Client: id, Status: "error"})
			continue
		case inv.SentAt != nil:
			out = append(out, result{Client: id, Number: inv.Number, Status: "already_sent"})
			continue
		}
		_, pdf, name, err := s.invoicePDF(ctx, inv.ID)
		if err == nil {
			_, err = s.deliverInvoice(ctx, inv, pdf, name, st.OwnerNumbers)
		}
		if err != nil {
			s.Log.Error("cron invoice send", "client", id, "err", err)
			out = append(out, result{Client: id, Number: inv.Number, Status: "send_failed"})
			continue
		}
		out = append(out, result{Client: id, Number: inv.Number, Status: "sent"})
	}
	writeJSON(w, http.StatusOK, map[string]any{"day": today.Format(dateFmt), "clients": out})
}

// latin keeps the PDF's core font readable: it covers Latin-1 only.
func latin(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch {
		case r == '–' || r == '—':
			b.WriteRune('-')
		case r == '‘' || r == '’':
			b.WriteRune('\'')
		case r == '“' || r == '”':
			b.WriteRune('"')
		case r < 256:
			b.WriteRune(r)
		}
	}
	return b.String()
}

func renderInvoice(inv ClientInvoice, c Client, es []ClientEntry, ds []DailyCharge, st domain.Settings, now time.Time) ([]byte, error) {
	pdf := fpdf.New("P", "mm", "A4", "")
	pdf.SetMargins(18, 18, 18)
	pdf.SetAutoPageBreak(true, 18)
	pdf.AddPage()
	tr := pdf.UnicodeTranslatorFromDescriptor("")
	txt := func(s string) string { return tr(latin(s)) }

	business := st.BusinessName
	if strings.TrimSpace(business) == "" {
		business = "Sonia"
	}
	pdf.SetFont("Helvetica", "B", 18)
	pdf.CellFormat(0, 9, txt(business), "", 1, "L", false, 0, "")
	pdf.SetFont("Helvetica", "", 10)
	pdf.SetTextColor(90, 90, 90)
	pdf.CellFormat(0, 6, txt("Invoice "+inv.Number), "", 1, "L", false, 0, "")
	pdf.Ln(4)

	pdf.SetTextColor(20, 20, 20)
	kv := func(k, v string) {
		pdf.SetFont("Helvetica", "", 10)
		pdf.CellFormat(35, 6, txt(k), "", 0, "L", false, 0, "")
		pdf.SetFont("Helvetica", "B", 10)
		pdf.CellFormat(0, 6, txt(v), "", 1, "L", false, 0, "")
	}
	kv("Untuk", c.Name)
	kv("Periode", fmt.Sprintf("%s s.d. %s", longDate(inv.PeriodStart), longDate(inv.PeriodEnd)))
	kv("Tanggal invoice", longDate(now.In(domain.Jakarta).Format(dateFmt)))
	pdf.Ln(5)

	widths := []float64{26, 112, 36}
	pdf.SetFillColor(246, 232, 240)
	pdf.SetFont("Helvetica", "B", 10)
	for i, h := range []string{"Tanggal", "Item", "Jumlah"} {
		align := "L"
		if i == 2 {
			align = "R"
		}
		pdf.CellFormat(widths[i], 8, txt(h), "B", 0, align, true, 0, "")
	}
	pdf.Ln(-1)
	pdf.SetFont("Helvetica", "", 10)
	row := func(date, item string, amount int64) {
		lines := pdf.SplitText(txt(item), widths[1]-2)
		h := float64(len(lines)) * 5.5
		if h < 7 {
			h = 7
		}
		x, y := pdf.GetXY()
		if y+h > 279 {
			pdf.AddPage()
			x, y = pdf.GetXY()
		}
		pdf.CellFormat(widths[0], h, txt(shortDate(date)), "B", 0, "L", false, 0, "")
		pdf.SetXY(x+widths[0], y)
		lineH := 5.5
		if len(lines) == 1 {
			lineH = h
		}
		pdf.MultiCell(widths[1], lineH, strings.Join(lines, "\n"), "", "L", false)
		pdf.SetXY(x+widths[0], y)
		pdf.CellFormat(widths[1], h, "", "B", 0, "L", false, 0, "")
		pdf.CellFormat(widths[2], h, txt(rupiah(amount)), "B", 1, "R", false, 0, "")
	}
	type item struct {
		date, text string
		amount     int64
	}
	var items []item
	for _, e := range es {
		var parts []string
		for _, l := range e.Lines {
			parts = append(parts, fmt.Sprintf("%s %s", l.Label, rupiah(l.Amount)))
		}
		text := strings.Join(parts, " + ")
		if e.Description != "" {
			text = e.Description + ": " + text
		}
		items = append(items, item{e.EntryDate, text, e.Amount})
	}
	for _, d := range ds {
		items = append(items, item{d.Date, d.Label, d.Amount})
	}
	for i := 1; i < len(items); i++ {
		for j := i; j > 0 && items[j].date < items[j-1].date; j-- {
			items[j], items[j-1] = items[j-1], items[j]
		}
	}
	for _, it := range items {
		row(it.date, it.text, it.amount)
	}
	pdf.SetFont("Helvetica", "B", 12)
	pdf.CellFormat(widths[0]+widths[1], 10, txt("Total"), "", 0, "R", false, 0, "")
	pdf.CellFormat(widths[2], 10, txt(rupiah(inv.Total)), "", 1, "R", false, 0, "")
	pdf.Ln(6)

	if strings.TrimSpace(st.InvoiceBank) != "" {
		pdf.SetFont("Helvetica", "B", 10)
		pdf.CellFormat(0, 6, txt("Pembayaran"), "", 1, "L", false, 0, "")
		pdf.SetFont("Helvetica", "", 10)
		pdf.MultiCell(0, 5.5, txt(st.InvoiceBank), "", "L", false)
		pdf.Ln(3)
	}
	if strings.TrimSpace(st.InvoiceFooter) != "" {
		pdf.SetFont("Helvetica", "", 9)
		pdf.SetTextColor(90, 90, 90)
		pdf.MultiCell(0, 5, txt(st.InvoiceFooter), "", "L", false)
	}
	var buf bytes.Buffer
	if err := pdf.Output(&buf); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

var monthsLong = []string{"Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"}

func longDate(ymd string) string {
	t, err := time.Parse(dateFmt, ymd)
	if err != nil {
		return ymd
	}
	return fmt.Sprintf("%d %s %d", t.Day(), monthsLong[t.Month()-1], t.Year())
}

// sendInvoiceChat makes or refreshes a client's invoice and sends the PDF to Sonia in the chat she
// asked from. It refuses while the business name or bank details are missing, since an invoice
// without them cannot be forwarded to the client.
func (s *Server) sendInvoiceChat(ctx context.Context, number, clientID string, previous bool) {
	st, err := s.settings(ctx, s.DB)
	if err != nil {
		s.Log.Error("invoice chat settings", "err", err)
		s.reply(ctx, number, "Invoice gagal dibikin. Coba minta lagi sebentar lagi.")
		return
	}
	var missing []string
	if strings.TrimSpace(st.BusinessName) == "" {
		missing = append(missing, "nama usaha")
	}
	if strings.TrimSpace(st.InvoiceBank) == "" {
		missing = append(missing, "info rekening")
	}
	if len(missing) > 0 {
		s.reply(ctx, number, "Invoice belum bisa dikirim: "+strings.Join(missing, " dan ")+
			" di Onyah masih kosong. Isi dulu di Atur, Invoice klien bulanan, terus minta invoice lagi di sini.")
		return
	}
	c, err := s.oneClient(ctx, s.DB, clientID)
	if err != nil {
		s.Log.Error("invoice chat client", "err", err)
		s.reply(ctx, number, "Invoice gagal dibikin. Coba minta lagi sebentar lagi.")
		return
	}
	today := domain.Today(s.Now())
	start, end := domain.PeriodFor(today, c.InvoiceDay)
	_, prevEnd := domain.PeriodFor(start.AddDate(0, 0, -1), c.InvoiceDay)
	if !previous {
		// Right after the invoice day the new period is empty, so "minta invoice" means the one that just closed.
		es, ds, err := s.clientEntries(ctx, s.DB, clientID, start, end)
		previous = err == nil && len(es) == 0 && len(ds) == 0
	}
	if previous {
		end = prevEnd
	}
	var inv ClientInvoice
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var err error
		inv, err = s.createInvoiceTx(ctx, tx, clientID, end)
		return err
	})
	var ae *APIError
	if errors.As(err, &ae) && ae.Code == "empty_period" {
		start, _ := domain.PeriodFor(end, c.InvoiceDay)
		s.reply(ctx, number, fmt.Sprintf("Belum ada item buat %s di periode %s s.d. %s, jadi belum ada yang bisa ditagih.",
			c.Name, shortDate(start.Format(dateFmt)), shortDate(end.Format(dateFmt))))
		return
	}
	if err != nil {
		s.Log.Error("invoice chat create", "err", err)
		s.reply(ctx, number, "Invoice gagal dibikin. Coba minta lagi sebentar lagi.")
		return
	}
	_, pdf, name, err := s.invoicePDF(ctx, inv.ID)
	if err == nil {
		_, err = s.deliverInvoice(ctx, inv, pdf, name, []string{number})
	}
	if err != nil {
		s.Log.Error("invoice chat send", "err", err)
		s.reply(ctx, number, "Invoice udah dibikin tapi PDF-nya gagal kekirim. Buka Klien bulanan di Onyah buat unduh atau kirim dari sana.")
		return
	}
	if !today.After(end) {
		s.reply(ctx, number, fmt.Sprintf("Periode ini masih jalan sampai %s. Kalau ada kerjaan lagi sebelum itu, catat dulu lalu minta invoice lagi, nomornya tetap sama.",
			shortDate(end.Format(dateFmt))))
	}
}
