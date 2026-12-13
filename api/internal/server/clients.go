package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/classify"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/domain"
)

type Client struct {
	ID         string    `json:"id"`
	Name       string    `json:"name"`
	InvoiceDay int       `json:"invoice_day"`
	Notes      string    `json:"notes"`
	CreatedAt  time.Time `json:"created_at"`
}

type ClientEntry struct {
	ID          string             `json:"id"`
	EntryDate   string             `json:"entry_date"`
	BaseCode    string             `json:"base_code"`
	AddonCodes  []string           `json:"addon_codes"`
	Description string             `json:"description"`
	Amount      int64              `json:"amount"`
	Lines       []domain.PriceLine `json:"lines"`
	NoteID      *string            `json:"note_id"`
	CreatedAt   time.Time          `json:"created_at"`
}

type DailyCharge struct {
	Date   string  `json:"date"`
	Code   string  `json:"code"`
	Label  string  `json:"label"`
	Amount int64   `json:"amount"`
	NoteID *string `json:"note_id"`
}

type ClientInvoice struct {
	ID          string     `json:"id"`
	Number      string     `json:"number"`
	PeriodStart string     `json:"period_start"`
	PeriodEnd   string     `json:"period_end"`
	Total       int64      `json:"total"`
	CreatedAt   time.Time  `json:"created_at"`
	SentAt      *time.Time `json:"sent_at"`
}

type Period struct {
	Start string `json:"start"`
	End   string `json:"end"`
}

func (s *Server) oneClient(ctx context.Context, q querier, id string) (Client, error) {
	var c Client
	err := q.QueryRow(ctx, `SELECT id, name, invoice_day, notes, created_at FROM clients WHERE id = $1`, id).
		Scan(&c.ID, &c.Name, &c.InvoiceDay, &c.Notes, &c.CreatedAt)
	return c, err
}

func (s *Server) clientRates(ctx context.Context, q querier, clientID string, activeOnly bool) ([]domain.Rate, error) {
	rows, err := q.Query(ctx, `SELECT code, label, short_label, kind, amount, sort, active FROM client_rates
		WHERE client_id = $1 AND (NOT $2 OR active) ORDER BY sort, code`, clientID, activeOnly)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []domain.Rate{}
	for rows.Next() {
		var r domain.Rate
		if err := rows.Scan(&r.Code, &r.Label, &r.ShortLabel, &r.Kind, &r.Amount, &r.Sort, &r.Active); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func rateMap(rates []domain.Rate) map[string]domain.Rate {
	m := map[string]domain.Rate{}
	for _, r := range rates {
		m[r.Code] = r
	}
	return m
}

func (s *Server) clientEntries(ctx context.Context, q querier, clientID string, start, end time.Time) ([]ClientEntry, []DailyCharge, error) {
	rows, err := q.Query(ctx, `SELECT id, to_char(entry_date, 'YYYY-MM-DD'), base_code, addon_codes, description, amount, lines, note_id, created_at
		FROM client_entries WHERE client_id = $1 AND entry_date BETWEEN $2 AND $3 ORDER BY entry_date, created_at`, clientID, start, end)
	if err != nil {
		return nil, nil, err
	}
	entries := []ClientEntry{}
	for rows.Next() {
		var e ClientEntry
		var lines []byte
		if err := rows.Scan(&e.ID, &e.EntryDate, &e.BaseCode, &e.AddonCodes, &e.Description, &e.Amount, &lines, &e.NoteID, &e.CreatedAt); err != nil {
			rows.Close()
			return nil, nil, err
		}
		json.Unmarshal(lines, &e.Lines)
		entries = append(entries, e)
	}
	rows.Close()
	drows, err := q.Query(ctx, `SELECT to_char(charge_date, 'YYYY-MM-DD'), code, label, amount, note_id FROM client_daily_charges
		WHERE client_id = $1 AND charge_date BETWEEN $2 AND $3 ORDER BY charge_date, code`, clientID, start, end)
	if err != nil {
		return nil, nil, err
	}
	defer drows.Close()
	daily := []DailyCharge{}
	for drows.Next() {
		var d DailyCharge
		if err := drows.Scan(&d.Date, &d.Code, &d.Label, &d.Amount, &d.NoteID); err != nil {
			return nil, nil, err
		}
		daily = append(daily, d)
	}
	return entries, daily, drows.Err()
}

func sumPeriod(entries []ClientEntry, daily []DailyCharge) int64 {
	var t int64
	for _, e := range entries {
		t += e.Amount
	}
	for _, d := range daily {
		t += d.Amount
	}
	return t
}

func (s *Server) listClients(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	rows, err := s.DB.Query(ctx, `SELECT id, name, invoice_day, notes, created_at FROM clients ORDER BY lower(name)`)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	var cs []Client
	for rows.Next() {
		var c Client
		if err := rows.Scan(&c.ID, &c.Name, &c.InvoiceDay, &c.Notes, &c.CreatedAt); err != nil {
			rows.Close()
			s.fail(w, r, err)
			return
		}
		cs = append(cs, c)
	}
	rows.Close()
	type row struct {
		Client
		Period  Period `json:"period"`
		Total   int64  `json:"total"`
		Entries int    `json:"entries"`
	}
	out := []row{}
	today := domain.Today(s.Now())
	for _, c := range cs {
		start, end := domain.PeriodFor(today, c.InvoiceDay)
		es, ds, err := s.clientEntries(ctx, s.DB, c.ID, start, end)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		out = append(out, row{Client: c, Period: Period{start.Format(dateFmt), end.Format(dateFmt)}, Total: sumPeriod(es, ds), Entries: len(es)})
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) createClient(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name       string `json:"name"`
		InvoiceDay int    `json:"invoice_day"`
		Notes      string `json:"notes"`
	}
	if err := decode(r, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	if strings.TrimSpace(in.Name) == "" {
		s.fail(w, r, badRequest("Nama klien wajib diisi"))
		return
	}
	if in.InvoiceDay == 0 {
		in.InvoiceDay = 23
	}
	if in.InvoiceDay < 1 || in.InvoiceDay > 28 {
		s.fail(w, r, badRequest("Tanggal invoice harus 1 sampai 28"))
		return
	}
	s.idempotent(w, r, "clients.create", func(ctx context.Context, tx pgx.Tx) (int, any, error) {
		var id string
		if err := tx.QueryRow(ctx, `INSERT INTO clients (name, invoice_day, notes) VALUES ($1, $2, $3) RETURNING id`,
			strings.TrimSpace(in.Name), in.InvoiceDay, in.Notes).Scan(&id); err != nil {
			return 0, nil, err
		}
		c, err := s.oneClient(ctx, tx, id)
		return http.StatusCreated, c, err
	})
}

func (s *Server) patchClient(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name       *string `json:"name"`
		InvoiceDay *int    `json:"invoice_day"`
		Notes      *string `json:"notes"`
	}
	if err := decode(r, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	if in.InvoiceDay != nil && (*in.InvoiceDay < 1 || *in.InvoiceDay > 28) {
		s.fail(w, r, badRequest("Tanggal invoice harus 1 sampai 28"))
		return
	}
	if in.Name != nil && strings.TrimSpace(*in.Name) == "" {
		s.fail(w, r, badRequest("Nama klien wajib diisi"))
		return
	}
	ctx, id := r.Context(), r.PathValue("id")
	tag, err := s.DB.Exec(ctx, `UPDATE clients SET name = COALESCE($2, name), invoice_day = COALESCE($3, invoice_day),
		notes = COALESCE($4, notes) WHERE id = $1`, id, trimPtr(in.Name), in.InvoiceDay, in.Notes)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		s.fail(w, r, errNotFound)
		return
	}
	c, err := s.oneClient(ctx, s.DB, id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

// getClient returns one billing period: ?end=YYYY-MM-DD picks the period ending that day, default the current one.
func (s *Server) getClient(w http.ResponseWriter, r *http.Request) {
	ctx, id := r.Context(), r.PathValue("id")
	c, err := s.oneClient(ctx, s.DB, id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	day := domain.Today(s.Now())
	if e := r.URL.Query().Get("end"); e != "" {
		t, err := time.ParseInLocation(dateFmt, e, domain.Jakarta)
		if err != nil {
			s.fail(w, r, badRequest("Format tanggal harus YYYY-MM-DD"))
			return
		}
		day = t
	}
	start, end := domain.PeriodFor(day, c.InvoiceDay)
	rates, err := s.clientRates(ctx, s.DB, id, false)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	entries, daily, err := s.clientEntries(ctx, s.DB, id, start, end)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	var inv *ClientInvoice
	x, err := s.invoiceFor(ctx, s.DB, `WHERE client_id = $1 AND period_end = $2`, id, end)
	if err == nil {
		inv = &x
	} else if !errors.Is(err, pgx.ErrNoRows) {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"client": c, "rates": rates, "period": Period{start.Format(dateFmt), end.Format(dateFmt)},
		"entries": entries, "daily_charges": daily, "total": sumPeriod(entries, daily), "invoice": inv,
	})
}

func (s *Server) putRates(w http.ResponseWriter, r *http.Request) {
	var in []domain.Rate
	if err := decode(r, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	seen := map[string]bool{}
	for i, rt := range in {
		code := strings.TrimSpace(strings.ToLower(rt.Code))
		if code == "" || strings.TrimSpace(rt.Label) == "" {
			s.fail(w, r, badRequest("Kode dan nama item wajib diisi"))
			return
		}
		if rt.Kind != "base" && rt.Kind != "addon" && rt.Kind != "daily" {
			s.fail(w, r, badRequest("Jenis item harus base, addon, atau daily"))
			return
		}
		if rt.Amount < 0 {
			s.fail(w, r, badRequest("Harga tidak boleh negatif"))
			return
		}
		if seen[code] {
			s.fail(w, r, badRequest("Kode item "+code+" dobel"))
			return
		}
		seen[code] = true
		in[i].Code = code
	}
	ctx, id := r.Context(), r.PathValue("id")
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if _, err := s.oneClient(ctx, tx, id); err != nil {
			return err
		}
		// Rates missing from the new list are turned off, not deleted, so past entries keep their codes readable.
		if _, err := tx.Exec(ctx, `UPDATE client_rates SET active = false WHERE client_id = $1`, id); err != nil {
			return err
		}
		for _, rt := range in {
			// An empty short label keeps the stored one, so an editor that does not know the field cannot wipe it.
			if _, err := tx.Exec(ctx, `INSERT INTO client_rates (client_id, code, label, short_label, kind, amount, sort, active)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
				ON CONFLICT (client_id, code) DO UPDATE SET label = EXCLUDED.label, kind = EXCLUDED.kind,
				short_label = COALESCE(NULLIF(EXCLUDED.short_label, ''), client_rates.short_label),
				amount = EXCLUDED.amount, sort = EXCLUDED.sort, active = EXCLUDED.active`,
				id, rt.Code, strings.TrimSpace(rt.Label), strings.TrimSpace(rt.ShortLabel), rt.Kind, rt.Amount, rt.Sort, rt.Active); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		s.fail(w, r, err)
		return
	}
	rates, err := s.clientRates(ctx, s.DB, id, false)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, rates)
}

type entryIn struct {
	EntryDate   string   `json:"entry_date"`
	BaseCode    string   `json:"base_code"`
	AddonCodes  []string `json:"addon_codes"`
	Description string   `json:"description"`
}

func (s *Server) insertEntry(ctx context.Context, tx pgx.Tx, clientID string, rates map[string]domain.Rate, in entryIn, noteID *string) (ClientEntry, error) {
	d, err := time.ParseInLocation(dateFmt, in.EntryDate, domain.Jakarta)
	if err != nil {
		return ClientEntry{}, badRequest("Tanggal item harus YYYY-MM-DD")
	}
	amount, lines, addons, err := domain.PriceEntry(d, in.BaseCode, in.AddonCodes, rates)
	if err != nil {
		return ClientEntry{}, badRequest(err.Error())
	}
	lb, _ := json.Marshal(lines)
	e := ClientEntry{EntryDate: in.EntryDate, BaseCode: in.BaseCode, AddonCodes: addons, Description: strings.TrimSpace(in.Description),
		Amount: amount, Lines: lines, NoteID: noteID}
	err = tx.QueryRow(ctx, `INSERT INTO client_entries (client_id, entry_date, base_code, addon_codes, description, amount, lines, note_id)
		VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8) RETURNING id, created_at`,
		clientID, in.EntryDate, in.BaseCode, addons, e.Description, amount, lb, noteID).Scan(&e.ID, &e.CreatedAt)
	return e, err
}

func (s *Server) insertDaily(ctx context.Context, tx pgx.Tx, clientID string, rates map[string]domain.Rate, date, code string, noteID *string) (bool, error) {
	if _, err := time.Parse(dateFmt, date); err != nil {
		return false, badRequest("Tanggal harus YYYY-MM-DD")
	}
	rt, ok := rates[code]
	if !ok || rt.Kind != "daily" {
		return false, badRequest(fmt.Sprintf("Biaya harian %q tidak ada di price list", code))
	}
	tag, err := tx.Exec(ctx, `INSERT INTO client_daily_charges (client_id, charge_date, code, label, amount, note_id)
		VALUES ($1, $2::date, $3, $4, $5, $6) ON CONFLICT DO NOTHING`, clientID, date, code, rt.Label, rt.Amount, noteID)
	return tag.RowsAffected() == 1, err
}

func (s *Server) createEntry(w http.ResponseWriter, r *http.Request) {
	var in entryIn
	if err := decode(r, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	id := r.PathValue("id")
	s.idempotent(w, r, "client_entries.create", func(ctx context.Context, tx pgx.Tx) (int, any, error) {
		rates, err := s.clientRates(ctx, tx, id, true)
		if err != nil {
			return 0, nil, err
		}
		e, err := s.insertEntry(ctx, tx, id, rateMap(rates), in, nil)
		return http.StatusCreated, e, err
	})
}

func (s *Server) deleteEntry(w http.ResponseWriter, r *http.Request) {
	tag, err := s.DB.Exec(r.Context(), `DELETE FROM client_entries WHERE id = $1`, r.PathValue("id"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		s.fail(w, r, errNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) addDaily(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Date string `json:"date"`
		Code string `json:"code"`
	}
	if err := decode(r, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	ctx, id := r.Context(), r.PathValue("id")
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		rates, err := s.clientRates(ctx, tx, id, true)
		if err != nil {
			return err
		}
		_, err = s.insertDaily(ctx, tx, id, rateMap(rates), in.Date, in.Code, nil)
		return err
	})
	if err != nil {
		s.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) deleteDaily(w http.ResponseWriter, r *http.Request) {
	tag, err := s.DB.Exec(r.Context(), `DELETE FROM client_daily_charges WHERE client_id = $1 AND charge_date = $2::date AND code = $3`,
		r.PathValue("id"), r.PathValue("date"), r.PathValue("code"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		s.fail(w, r, errNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---- Notes forwarded or pasted by Sonia ----

type ProposedEntry struct {
	EntryDate   string             `json:"entry_date"`
	BaseCode    string             `json:"base_code"`
	AddonCodes  []string           `json:"addon_codes"`
	Description string             `json:"description"`
	Amount      int64              `json:"amount"`
	Lines       []domain.PriceLine `json:"lines"`
	Error       string             `json:"error,omitempty"`
}

type ProposedDaily struct {
	Date   string `json:"date"`
	Code   string `json:"code"`
	Label  string `json:"label"`
	Amount int64  `json:"amount"`
	Error  string `json:"error,omitempty"`
}

// ProposedChange edits or removes an item that is already recorded. Old and OldAmount describe the
// item when the draft was made, so Sonia sees what changes.
type ProposedChange struct {
	Op          string             `json:"op"`     // update or delete
	Target      string             `json:"target"` // entry or daily
	EntryID     string             `json:"entry_id,omitempty"`
	ChargeDate  string             `json:"charge_date,omitempty"`
	ChargeCode  string             `json:"charge_code,omitempty"`
	Old         string             `json:"old"`
	OldAmount   int64              `json:"old_amount"`
	EntryDate   string             `json:"entry_date,omitempty"`
	BaseCode    string             `json:"base_code,omitempty"`
	AddonCodes  []string           `json:"addon_codes,omitempty"`
	Description string             `json:"description,omitempty"`
	Amount      int64              `json:"amount"`
	Lines       []domain.PriceLine `json:"lines,omitempty"`
	Error       string             `json:"error,omitempty"`
}

type Proposal struct {
	Entries      []ProposedEntry  `json:"entries"`
	DailyCharges []ProposedDaily  `json:"daily_charges"`
	Changes      []ProposedChange `json:"changes"`
	Total        int64            `json:"total"`
	// Delta is how much the changes move the bill: new amounts minus old ones.
	Delta   int64   `json:"delta"`
	Unclear *string `json:"unclear"`
}

func (p *Proposal) empty() bool {
	return len(p.Entries) == 0 && len(p.DailyCharges) == 0 && len(p.Changes) == 0
}

type ClientNote struct {
	ID         string     `json:"id"`
	ClientID   *string    `json:"client_id"`
	ClientName *string    `json:"client_name"`
	Source     string     `json:"source"`
	Text       string     `json:"text"`
	Status     string     `json:"status"`
	Summary    string     `json:"summary"`
	Proposed   Proposal   `json:"proposed"`
	CreatedAt  time.Time  `json:"created_at"`
	DecidedAt  *time.Time `json:"decided_at"`
}

// price fills amounts and per-item errors from the client's current price list.
func price(p *Proposal, rates map[string]domain.Rate) {
	p.Total = 0
	for i := range p.Entries {
		e := &p.Entries[i]
		e.Error = ""
		d, err := time.ParseInLocation(dateFmt, e.EntryDate, domain.Jakarta)
		if err != nil {
			e.Error = "Tanggal tidak valid"
			e.Amount, e.Lines = 0, nil
			continue
		}
		amt, lines, addons, err := domain.PriceEntry(d, e.BaseCode, e.AddonCodes, rates)
		if err != nil {
			e.Error = err.Error()
			e.Amount, e.Lines = 0, nil
			continue
		}
		e.Amount, e.Lines, e.AddonCodes = amt, lines, addons
		p.Total += amt
	}
	seen := map[string]bool{}
	for i := range p.DailyCharges {
		d := &p.DailyCharges[i]
		d.Error = ""
		rt, ok := rates[d.Code]
		if _, err := time.Parse(dateFmt, d.Date); err != nil || !ok || rt.Kind != "daily" {
			d.Error = "Biaya harian tidak dikenal"
			d.Amount = 0
			continue
		}
		d.Label, d.Amount = rt.Label, rt.Amount
		key := d.Date + "/" + d.Code
		if seen[key] {
			d.Error = "Sudah dihitung untuk hari ini"
			d.Amount = 0
			continue
		}
		seen[key] = true
		p.Total += d.Amount
	}
	p.Delta = 0
	for i := range p.Changes {
		c := &p.Changes[i]
		c.Error = ""
		c.Amount, c.Lines = 0, nil
		if c.Op == "delete" {
			p.Delta -= c.OldAmount
			continue
		}
		d, err := time.ParseInLocation(dateFmt, c.EntryDate, domain.Jakarta)
		if err != nil {
			c.Error = "Tanggal tidak valid"
			continue
		}
		amt, lines, addons, err := domain.PriceEntry(d, c.BaseCode, c.AddonCodes, rates)
		if err != nil {
			c.Error = err.Error()
			continue
		}
		c.Amount, c.Lines, c.AddonCodes = amt, lines, addons
		p.Delta += amt - c.OldAmount
	}
}

func (s *Server) notes(ctx context.Context, q querier, where string, args ...any) ([]ClientNote, error) {
	rows, err := q.Query(ctx, `SELECT n.id, n.client_id, c.name, n.source, n.text, n.status, n.summary, n.proposed, n.created_at, n.decided_at
		FROM client_notes n LEFT JOIN clients c ON c.id = n.client_id `+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ClientNote{}
	for rows.Next() {
		var n ClientNote
		var prop []byte
		if err := rows.Scan(&n.ID, &n.ClientID, &n.ClientName, &n.Source, &n.Text, &n.Status, &n.Summary, &prop, &n.CreatedAt, &n.DecidedAt); err != nil {
			return nil, err
		}
		json.Unmarshal(prop, &n.Proposed)
		if n.Proposed.Entries == nil {
			n.Proposed.Entries = []ProposedEntry{}
		}
		if n.Proposed.DailyCharges == nil {
			n.Proposed.DailyCharges = []ProposedDaily{}
		}
		if n.Proposed.Changes == nil {
			n.Proposed.Changes = []ProposedChange{}
		}
		out = append(out, n)
	}
	return out, rows.Err()
}

func (s *Server) oneNote(ctx context.Context, q querier, id string) (ClientNote, error) {
	ns, err := s.notes(ctx, q, `WHERE n.id = $1`, id)
	if err != nil {
		return ClientNote{}, err
	}
	if len(ns) == 0 {
		return ClientNote{}, errNotFound
	}
	return ns[0], nil
}

func (s *Server) noteClients(ctx context.Context, q querier) ([]classify.NoteClient, map[string]map[string]domain.Rate, error) {
	rows, err := q.Query(ctx, `SELECT id, name FROM clients ORDER BY created_at`)
	if err != nil {
		return nil, nil, err
	}
	var out []classify.NoteClient
	for rows.Next() {
		var c classify.NoteClient
		if err := rows.Scan(&c.ID, &c.Name); err != nil {
			rows.Close()
			return nil, nil, err
		}
		out = append(out, c)
	}
	rows.Close()
	maps := map[string]map[string]domain.Rate{}
	for i := range out {
		rates, err := s.clientRates(ctx, q, out[i].ID, true)
		if err != nil {
			return nil, nil, err
		}
		maps[out[i].ID] = rateMap(rates)
		for _, r := range rates {
			out[i].Rates = append(out[i].Rates, classify.NoteRate{Code: r.Code, Label: r.Label, Kind: r.Kind, Amount: r.Amount})
		}
	}
	return out, maps, nil
}

// readNote runs the model over Sonia's notes and stores a pending note with priced proposals.
func (s *Server) readNote(ctx context.Context, tx pgx.Tx, source string, msgs []classify.Msg, messageIDs []string) (ClientNote, error) {
	clients, maps, err := s.noteClients(ctx, tx)
	if err != nil {
		return ClientNote{}, err
	}
	if len(clients) == 0 {
		return ClientNote{}, apiErr(http.StatusConflict, "no_clients", "Belum ada klien bulanan")
	}
	res, _, err := s.Classifier.ParseNote(ctx, msgs, clients, s.Now())
	if err != nil {
		s.Log.Error("parse note", "err", err)
		return ClientNote{}, apiErr(http.StatusBadGateway, "classify_failed", "Gagal membaca catatan, coba lagi sebentar lagi")
	}
	clientID := ""
	if res.ClientID != nil && maps[*res.ClientID] != nil {
		clientID = *res.ClientID
	} else if len(clients) == 1 {
		clientID = clients[0].ID
	}
	p := Proposal{Entries: expandEntries(res.Entries), Changes: []ProposedChange{}, Unclear: res.Unclear}
	for _, d := range res.DailyCharges {
		p.DailyCharges = append(p.DailyCharges, ProposedDaily{Date: d.Date, Code: d.Code})
	}
	if clientID != "" {
		price(&p, maps[clientID])
	}
	if p.DailyCharges == nil {
		p.DailyCharges = []ProposedDaily{}
	}
	pb, _ := json.Marshal(p)
	var texts []string
	for _, m := range msgs {
		texts = append(texts, strings.TrimSpace(m.Text))
	}
	if messageIDs == nil {
		messageIDs = []string{}
	}
	var id string
	err = tx.QueryRow(ctx, `INSERT INTO client_notes (client_id, source, text, message_ids, summary, proposed, model)
		VALUES (NULLIF($1, '')::uuid, $2, $3, $4, $5, $6, $7) RETURNING id`,
		clientID, source, strings.Join(texts, "\n\n"), messageIDs, res.Summary, pb, s.Classifier.Model).Scan(&id)
	if err != nil {
		return ClientNote{}, err
	}
	return s.oneNote(ctx, tx, id)
}

func (s *Server) listNotes(w http.ResponseWriter, r *http.Request) {
	status := r.URL.Query().Get("status")
	if status == "" {
		status = "pending"
	}
	if status == "pending" {
		s.sweepOwner(r.Context())
	}
	ns, err := s.notes(r.Context(), s.DB, `WHERE n.status = $1 ORDER BY n.created_at DESC LIMIT 100`, status)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, ns)
}

func (s *Server) getNote(w http.ResponseWriter, r *http.Request) {
	n, err := s.oneNote(r.Context(), s.DB, r.PathValue("id"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, n)
}

func (s *Server) pasteNote(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Text string `json:"text"`
	}
	if err := decode(r, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	if strings.TrimSpace(in.Text) == "" {
		s.fail(w, r, badRequest("Tulis atau tempel catatannya dulu"))
		return
	}
	s.idempotent(w, r, "client_notes.paste", func(ctx context.Context, tx pgx.Tx) (int, any, error) {
		n, err := s.readNote(ctx, tx, "paste", []classify.Msg{{Direction: "out", Text: in.Text, SentAt: s.Now()}}, nil)
		return http.StatusCreated, n, err
	})
}

// putNote replaces the proposal after Sonia edits it; prices are recomputed from the price list.
func (s *Server) putNote(w http.ResponseWriter, r *http.Request) {
	var in struct {
		ClientID     string          `json:"client_id"`
		Entries      []ProposedEntry `json:"entries"`
		DailyCharges []ProposedDaily `json:"daily_charges"`
	}
	if err := decode(r, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	ctx, id := r.Context(), r.PathValue("id")
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var status string
		if err := tx.QueryRow(ctx, `SELECT status FROM client_notes WHERE id = $1 FOR UPDATE`, id).Scan(&status); err != nil {
			return err
		}
		if status != "pending" {
			return apiErr(http.StatusConflict, "note_not_pending", "Catatan ini sudah diproses")
		}
		rates, err := s.clientRates(ctx, tx, in.ClientID, true)
		if err != nil {
			return err
		}
		if len(rates) == 0 {
			return badRequest("Pilih klien dulu")
		}
		var prev Proposal
		var pb []byte
		tx.QueryRow(ctx, `SELECT proposed FROM client_notes WHERE id = $1`, id).Scan(&pb)
		json.Unmarshal(pb, &prev)
		p := Proposal{Entries: in.Entries, DailyCharges: in.DailyCharges, Changes: prev.Changes, Unclear: prev.Unclear}
		if p.Entries == nil {
			p.Entries = []ProposedEntry{}
		}
		if p.DailyCharges == nil {
			p.DailyCharges = []ProposedDaily{}
		}
		price(&p, rateMap(rates))
		nb, _ := json.Marshal(p)
		_, err = tx.Exec(ctx, `UPDATE client_notes SET client_id = $2, proposed = $3 WHERE id = $1`, id, in.ClientID, nb)
		return err
	})
	if err != nil {
		s.fail(w, r, err)
		return
	}
	n, err := s.oneNote(ctx, s.DB, id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, n)
}

type noteResult struct {
	Entries     int    `json:"entries"`
	Daily       int    `json:"daily_charges"`
	Changed     int    `json:"changed"`
	Removed     int    `json:"removed"`
	Total       int64  `json:"total"`
	PeriodTotal int64  `json:"period_total"`
	Period      Period `json:"period"`
	ClientName  string `json:"client_name"`
	// InvoiceSent is true when an item landed in a period whose invoice was already sent.
	InvoiceSent bool `json:"invoice_sent"`
}

// confirmNoteTx writes a pending note's items. A note that was already confirmed returns
// already=true and changes nothing, so a second tap in WhatsApp or the app is harmless.
func (s *Server) confirmNoteTx(ctx context.Context, tx pgx.Tx, id string) (noteResult, bool, error) {
	var status string
	var clientID *string
	var pb []byte
	if err := tx.QueryRow(ctx, `SELECT status, client_id, proposed FROM client_notes WHERE id = $1 FOR UPDATE`, id).Scan(&status, &clientID, &pb); err != nil {
		return noteResult{}, false, err
	}
	if status == "confirmed" {
		return noteResult{}, true, nil
	}
	if status != "pending" {
		return noteResult{}, false, apiErr(http.StatusConflict, "note_not_pending", "Catatan ini sudah diabaikan")
	}
	if clientID == nil {
		return noteResult{}, false, badRequest("Pilih klien untuk catatan ini dulu")
	}
	c, err := s.oneClient(ctx, tx, *clientID)
	if err != nil {
		return noteResult{}, false, err
	}
	rates, err := s.clientRates(ctx, tx, c.ID, true)
	if err != nil {
		return noteResult{}, false, err
	}
	rm := rateMap(rates)
	var p Proposal
	json.Unmarshal(pb, &p)
	price(&p, rm)
	res := noteResult{ClientName: c.Name}
	touched := map[string]bool{}
	for _, ch := range p.Changes {
		if ch.Error != "" {
			return noteResult{}, false, badRequest("Ada perubahan yang belum valid: " + ch.Error)
		}
		date, err := s.applyChange(ctx, tx, c.ID, rm, ch)
		if err != nil {
			return noteResult{}, false, err
		}
		touched[date] = true
		if ch.Op == "update" {
			touched[ch.EntryDate] = true
			res.Changed++
		} else {
			res.Removed++
		}
	}
	for _, e := range p.Entries {
		if e.Error != "" {
			return noteResult{}, false, badRequest("Ada item yang belum valid: " + e.Error)
		}
		if _, err := s.insertEntry(ctx, tx, c.ID, rm, entryIn{EntryDate: e.EntryDate, BaseCode: e.BaseCode, AddonCodes: e.AddonCodes, Description: e.Description}, &id); err != nil {
			return noteResult{}, false, err
		}
		res.Entries++
		res.Total += e.Amount
		touched[e.EntryDate] = true
	}
	for _, d := range p.DailyCharges {
		if d.Error != "" {
			continue
		}
		added, err := s.insertDaily(ctx, tx, c.ID, rm, d.Date, d.Code, &id)
		if err != nil {
			return noteResult{}, false, err
		}
		if added {
			res.Daily++
			res.Total += d.Amount
			touched[d.Date] = true
		}
	}
	if res.Entries == 0 && res.Daily == 0 && res.Changed == 0 && res.Removed == 0 {
		return noteResult{}, false, badRequest("Catatan ini belum punya item untuk dicatat")
	}
	sent, err := s.refreshInvoices(ctx, tx, c.ID, touched)
	if err != nil {
		return noteResult{}, false, err
	}
	res.InvoiceSent = sent
	if _, err := tx.Exec(ctx, `UPDATE client_notes SET status = 'confirmed', decided_at = now() WHERE id = $1`, id); err != nil {
		return noteResult{}, false, err
	}
	start, end := domain.PeriodFor(domain.Today(s.Now()), c.InvoiceDay)
	es, ds, err := s.clientEntries(ctx, tx, c.ID, start, end)
	if err != nil {
		return noteResult{}, false, err
	}
	res.PeriodTotal = sumPeriod(es, ds)
	res.Period = Period{start.Format(dateFmt), end.Format(dateFmt)}
	return res, false, nil
}

func (s *Server) confirmNote(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	s.idempotent(w, r, "client_notes.confirm", func(ctx context.Context, tx pgx.Tx) (int, any, error) {
		res, already, err := s.confirmNoteTx(ctx, tx, id)
		if err != nil {
			return 0, nil, err
		}
		n, err := s.oneNote(ctx, tx, id)
		return http.StatusOK, map[string]any{"note": n, "result": res, "already_confirmed": already}, err
	})
}

func (s *Server) dismissNote(w http.ResponseWriter, r *http.Request) {
	ctx, id := r.Context(), r.PathValue("id")
	tag, err := s.DB.Exec(ctx, `UPDATE client_notes SET status = 'dismissed', decided_at = now() WHERE id = $1 AND status = 'pending'`, id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	n, err := s.oneNote(ctx, s.DB, id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 && n.Status != "dismissed" {
		s.fail(w, r, apiErr(http.StatusConflict, "note_not_pending", "Catatan ini sudah diproses"))
		return
	}
	writeJSON(w, http.StatusOK, n)
}

var monthsID = []string{"Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"}

func shortDate(ymd string) string {
	t, err := time.Parse(dateFmt, ymd)
	if err != nil {
		return ymd
	}
	return fmt.Sprintf("%d %s", t.Day(), monthsID[t.Month()-1])
}

func rupiah(v int64) string {
	neg := v < 0
	if neg {
		v = -v
	}
	s := fmt.Sprintf("%d", v)
	var out []byte
	for i, c := range []byte(s) {
		if i > 0 && (len(s)-i)%3 == 0 {
			out = append(out, '.')
		}
		out = append(out, c)
	}
	if neg {
		return "-Rp" + string(out)
	}
	return "Rp" + string(out)
}
