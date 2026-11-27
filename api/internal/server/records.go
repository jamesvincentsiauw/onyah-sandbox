package server

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/domain"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/whatsapp"
)

type customerIn struct {
	Name     string  `json:"name"`
	WANumber *string `json:"wa_number"`
	Notes    *string `json:"notes"`
}

func (s *Server) insertCustomer(ctx context.Context, tx pgx.Tx, in customerIn) (string, error) {
	name := strings.TrimSpace(in.Name)
	if name == "" {
		return "", badRequest("Nama pelanggan wajib diisi")
	}
	var number *string
	if in.WANumber != nil && strings.TrimSpace(*in.WANumber) != "" {
		n := whatsapp.NormalizeNumber(*in.WANumber)
		number = &n
	}
	notes := ""
	if in.Notes != nil {
		notes = *in.Notes
	}
	var id string
	err := tx.QueryRow(ctx, `INSERT INTO customers (name, wa_number, notes) VALUES ($1, $2, $3) RETURNING id`,
		name, number, notes).Scan(&id)
	if isUnique(err) {
		return "", apiErr(http.StatusConflict, "wa_number_taken", "Nomor WhatsApp ini sudah dipakai pelanggan lain")
	}
	return id, err
}

type packageIn struct {
	CustomerID string  `json:"customer_id"`
	Service    string  `json:"service"`
	Price      *int64  `json:"price"`
	StartsOn   *string `json:"starts_on"`
	Notes      *string `json:"notes"`
}

func (s *Server) insertPackage(ctx context.Context, tx pgx.Tx, st domain.Settings, in packageIn) (string, error) {
	if !domain.ValidService(in.Service) {
		return "", badRequest("Jenis paket tidak dikenal")
	}
	price := st.Prices.Service(in.Service)
	if in.Price != nil {
		if *in.Price < 0 {
			return "", badRequest("Harga tidak boleh negatif")
		}
		price = *in.Price
	}
	if err := checkDate(in.StartsOn); err != nil {
		return "", err
	}
	notes := ""
	if in.Notes != nil {
		notes = *in.Notes
	}
	var id string
	err := tx.QueryRow(ctx, `INSERT INTO packages (customer_id, service, videos_total, price, starts_on, notes)
		VALUES ($1, $2, $3, $4, $5::date, $6) RETURNING id`,
		in.CustomerID, in.Service, domain.VideosFor(in.Service), price, emptyNil(in.StartsOn), notes).Scan(&id)
	if isFK(err) {
		return "", apiErr(http.StatusNotFound, "customer_not_found", "Pelanggan tidak ditemukan")
	}
	return id, err
}

type jobIn struct {
	CustomerID    string     `json:"customer_id"`
	PackageID     *string    `json:"package_id"`
	Title         *string    `json:"title"`
	Addon         string     `json:"addon"`
	AddonPrice    *int64     `json:"addon_price"`
	RawReceivedAt *time.Time `json:"raw_received_at"`
	DeadlineDate  *string    `json:"deadline_date"`
	DeadlineTime  *string    `json:"deadline_time"`
	Notes         *string    `json:"notes"`
}

func (s *Server) insertJob(ctx context.Context, tx pgx.Tx, st domain.Settings, in jobIn) (string, error) {
	if !domain.ValidAddon(in.Addon) {
		return "", badRequest("Add-on tidak dikenal")
	}
	if err := checkDate(in.DeadlineDate); err != nil {
		return "", err
	}
	if err := checkTime(in.DeadlineTime); err != nil {
		return "", err
	}
	var exists bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM customers WHERE id = $1)`, in.CustomerID).Scan(&exists); err != nil {
		return "", err
	}
	if !exists {
		return "", apiErr(http.StatusNotFound, "customer_not_found", "Pelanggan tidak ditemukan")
	}

	packageID := ""
	if in.PackageID != nil {
		packageID = *in.PackageID
	}
	if packageID == "" {
		id, err := s.insertPackage(ctx, tx, st, packageIn{CustomerID: in.CustomerID, Service: "single"})
		if err != nil {
			return "", err
		}
		packageID = id
	} else {
		// Row lock serializes concurrent jobs on one package so the quota check cannot race.
		var owner, service string
		var total int
		var startsOn *time.Time
		err := tx.QueryRow(ctx, `SELECT customer_id, service, videos_total, starts_on FROM packages WHERE id = $1 FOR UPDATE`,
			packageID).Scan(&owner, &service, &total, &startsOn)
		if errors.Is(err, pgx.ErrNoRows) || owner != in.CustomerID {
			return "", apiErr(http.StatusNotFound, "package_not_found", "Paket tidak ditemukan untuk pelanggan ini")
		}
		if err != nil {
			return "", err
		}
		if startsOn != nil {
			if exp, ok := domain.ExpiresOn(service, *startsOn); ok && domain.Today(s.Now()).After(exp) {
				return "", apiErr(http.StatusConflict, "package_expired", "Paket ini sudah lewat masa berlakunya")
			}
		}
		var used int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM jobs WHERE package_id = $1`, packageID).Scan(&used); err != nil {
			return "", err
		}
		if used >= total {
			return "", apiErr(http.StatusConflict, "quota_exhausted", "Kuota paket ini sudah habis")
		}
	}

	addonPrice := st.Prices.Addon(in.Addon)
	if in.AddonPrice != nil {
		if *in.AddonPrice < 0 {
			return "", badRequest("Harga add-on tidak boleh negatif")
		}
		addonPrice = *in.AddonPrice
	}
	status := "waiting_raw"
	if in.RawReceivedAt != nil {
		status = "editing"
	}
	dDate, dTime, overridden := deadlineFor(in.Addon, in.RawReceivedAt, in.DeadlineDate, in.DeadlineTime, st)

	var id string
	err := tx.QueryRow(ctx, `INSERT INTO jobs (customer_id, package_id, title, addon, addon_price, raw_received_at,
		deadline_date, deadline_time, deadline_overridden, status, notes)
		VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8::time, $9, $10, $11) RETURNING id`,
		in.CustomerID, packageID, deref(in.Title), in.Addon, addonPrice, in.RawReceivedAt,
		dDate, dTime, overridden, status, deref(in.Notes)).Scan(&id)
	return id, err
}

// deadlineFor returns the manual deadline when one is given, else the computed one once raw arrived.
func deadlineFor(addon string, raw *time.Time, date, tm *string, st domain.Settings) (*string, *string, bool) {
	if date != nil && *date != "" {
		return date, emptyNil(tm), true
	}
	if raw == nil {
		return nil, nil, false
	}
	d := domain.ComputeDeadline(addon, *raw, st)
	ds := d.Date.Format(dateFmt)
	if d.HasTime {
		t := d.Time
		return &ds, &t, false
	}
	return &ds, nil, false
}

type paymentIn struct {
	CustomerID string  `json:"customer_id"`
	PackageID  *string `json:"package_id"`
	JobID      *string `json:"job_id"`
	Amount     int64   `json:"amount"`
	PaidOn     string  `json:"paid_on"`
	Method     *string `json:"method"`
	Notes      *string `json:"notes"`
	MediaID    *string `json:"media_id"`
}

func (s *Server) insertPayment(ctx context.Context, tx pgx.Tx, in paymentIn) (string, error) {
	pkg, job := deref(in.PackageID), deref(in.JobID)
	if (pkg == "") == (job == "") {
		return "", badRequest("Pilih salah satu: paket atau video yang dibayar")
	}
	if in.Amount <= 0 {
		return "", badRequest("Jumlah pembayaran harus lebih dari 0")
	}
	if err := checkDate(&in.PaidOn); err != nil || in.PaidOn == "" {
		return "", badRequest("Tanggal bayar wajib diisi (YYYY-MM-DD)")
	}
	var owner string
	if pkg != "" {
		err := tx.QueryRow(ctx, `SELECT customer_id FROM packages WHERE id = $1 FOR UPDATE`, pkg).Scan(&owner)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && owner != in.CustomerID) {
			return "", apiErr(http.StatusNotFound, "package_not_found", "Paket tidak ditemukan untuk pelanggan ini")
		}
		if err != nil {
			return "", err
		}
	} else {
		err := tx.QueryRow(ctx, `SELECT customer_id FROM jobs WHERE id = $1`, job).Scan(&owner)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && owner != in.CustomerID) {
			return "", apiErr(http.StatusNotFound, "job_not_found", "Video tidak ditemukan untuk pelanggan ini")
		}
		if err != nil {
			return "", err
		}
	}
	var id string
	err := tx.QueryRow(ctx, `INSERT INTO payments (customer_id, package_id, job_id, amount, paid_on, method, notes, media_id)
		VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8) RETURNING id`,
		in.CustomerID, emptyNil(in.PackageID), emptyNil(in.JobID), in.Amount, in.PaidOn,
		deref(in.Method), deref(in.Notes), emptyNil(in.MediaID)).Scan(&id)
	if err != nil {
		if isFK(err) {
			return "", apiErr(http.StatusNotFound, "media_not_found", "Bukti transfer tidak ditemukan")
		}
		return "", err
	}
	if pkg != "" {
		// Validity runs from the first payment date unless Sonia set a start date herself.
		if _, err := tx.Exec(ctx, `UPDATE packages SET starts_on = $2::date WHERE id = $1 AND starts_on IS NULL`, pkg, in.PaidOn); err != nil {
			return "", err
		}
	}
	return id, nil
}

func deref(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func emptyNil(p *string) *string {
	if p == nil || *p == "" {
		return nil
	}
	return p
}

func checkDate(p *string) error {
	if p == nil || *p == "" {
		return nil
	}
	if _, err := time.Parse(dateFmt, *p); err != nil {
		return badRequest("Format tanggal harus YYYY-MM-DD")
	}
	return nil
}

func checkTime(p *string) error {
	if p == nil || *p == "" {
		return nil
	}
	if _, err := time.Parse("15:04", *p); err != nil {
		return badRequest("Format jam harus JJ:MM")
	}
	return nil
}

func isUnique(err error) bool {
	var pe *pgconn.PgError
	return errors.As(err, &pe) && pe.Code == "23505"
}

func isFK(err error) bool {
	var pe *pgconn.PgError
	return errors.As(err, &pe) && pe.Code == "23503"
}

func isBadUUID(err error) bool {
	var pe *pgconn.PgError
	return errors.As(err, &pe) && pe.Code == "22P02"
}
