package server

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/domain"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/whatsapp"
)

func (s *Server) listCustomers(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	cs, err := s.customers(r.Context(), s.DB, `WHERE $1 = '' OR name ILIKE '%' || $1 || '%' OR wa_number LIKE '%' || $1 || '%' ORDER BY lower(name)`, q)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, cs)
}

func (s *Server) oneCustomer(ctx context.Context, q querier, id string) (Customer, error) {
	cs, err := s.customers(ctx, q, `WHERE id = $1`, id)
	if err != nil {
		return Customer{}, err
	}
	if len(cs) == 0 {
		return Customer{}, errNotFound
	}
	return cs[0], nil
}

func (s *Server) createCustomer(w http.ResponseWriter, r *http.Request) {
	var in customerIn
	if err := decode(r, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	s.idempotent(w, r, "customers.create", func(ctx context.Context, tx pgx.Tx) (int, any, error) {
		id, err := s.insertCustomer(ctx, tx, in)
		if err != nil {
			return 0, nil, err
		}
		c, err := s.oneCustomer(ctx, tx, id)
		return http.StatusCreated, c, err
	})
}

func (s *Server) getCustomer(w http.ResponseWriter, r *http.Request) {
	ctx, id := r.Context(), r.PathValue("id")
	c, err := s.oneCustomer(ctx, s.DB, id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	pkgs, err := s.packages(ctx, s.DB, `WHERE p.customer_id = $1 ORDER BY p.created_at DESC`, id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	jobs, err := s.jobs(ctx, s.DB, `WHERE j.customer_id = $1 ORDER BY j.created_at DESC`, id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	pays, err := s.payments(ctx, s.DB, `WHERE x.customer_id = $1 ORDER BY x.paid_on DESC, x.created_at DESC`, id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"customer": c, "packages": pkgs, "jobs": jobs, "payments": pays})
}

func (s *Server) patchCustomer(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name     *string `json:"name"`
		WANumber *string `json:"wa_number"`
		Notes    *string `json:"notes"`
	}
	if err := decode(r, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	ctx, id := r.Context(), r.PathValue("id")
	if in.Name != nil && strings.TrimSpace(*in.Name) == "" {
		s.fail(w, r, badRequest("Nama pelanggan wajib diisi"))
		return
	}
	var number *string
	clearNumber := false
	if in.WANumber != nil {
		if strings.TrimSpace(*in.WANumber) == "" {
			clearNumber = true
		} else {
			n := whatsapp.NormalizeNumber(*in.WANumber)
			number = &n
		}
	}
	tag, err := s.DB.Exec(ctx, `UPDATE customers SET
		name = COALESCE($2, name),
		wa_number = CASE WHEN $4 THEN NULL ELSE COALESCE($3, wa_number) END,
		notes = COALESCE($5, notes) WHERE id = $1`, id, trimPtr(in.Name), number, clearNumber, in.Notes)
	if isUnique(err) {
		s.fail(w, r, apiErr(http.StatusConflict, "wa_number_taken", "Nomor WhatsApp ini sudah dipakai pelanggan lain"))
		return
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		s.fail(w, r, errNotFound)
		return
	}
	c, err := s.oneCustomer(ctx, s.DB, id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (s *Server) onePackage(ctx context.Context, q querier, id string) (Package, error) {
	ps, err := s.packages(ctx, q, `WHERE p.id = $1`, id)
	if err != nil {
		return Package{}, err
	}
	if len(ps) == 0 {
		return Package{}, errNotFound
	}
	return ps[0], nil
}

func (s *Server) createPackage(w http.ResponseWriter, r *http.Request) {
	var in packageIn
	if err := decode(r, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	s.idempotent(w, r, "packages.create", func(ctx context.Context, tx pgx.Tx) (int, any, error) {
		st, err := s.settings(ctx, tx)
		if err != nil {
			return 0, nil, err
		}
		id, err := s.insertPackage(ctx, tx, st, in)
		if err != nil {
			return 0, nil, err
		}
		p, err := s.onePackage(ctx, tx, id)
		return http.StatusCreated, p, err
	})
}

func (s *Server) patchPackage(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Price    *int64  `json:"price"`
		StartsOn *string `json:"starts_on"`
		Notes    *string `json:"notes"`
	}
	if err := decode(r, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	if in.Price != nil && *in.Price < 0 {
		s.fail(w, r, badRequest("Harga tidak boleh negatif"))
		return
	}
	if err := checkDate(in.StartsOn); err != nil {
		s.fail(w, r, err)
		return
	}
	ctx, id := r.Context(), r.PathValue("id")
	clearStart := in.StartsOn != nil && *in.StartsOn == ""
	tag, err := s.DB.Exec(ctx, `UPDATE packages SET price = COALESCE($2, price),
		starts_on = CASE WHEN $4 THEN NULL ELSE COALESCE($3::date, starts_on) END,
		notes = COALESCE($5, notes) WHERE id = $1`, id, in.Price, emptyNil(in.StartsOn), clearStart, in.Notes)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		s.fail(w, r, errNotFound)
		return
	}
	p, err := s.onePackage(ctx, s.DB, id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, p)
}

func (s *Server) oneJob(ctx context.Context, q querier, id string) (Job, error) {
	js, err := s.jobs(ctx, q, `WHERE j.id = $1`, id)
	if err != nil {
		return Job{}, err
	}
	if len(js) == 0 {
		return Job{}, errNotFound
	}
	return js[0], nil
}

func (s *Server) listJobs(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	from, to, status := q.Get("from"), q.Get("to"), q.Get("status")
	if checkDate(&from) != nil || checkDate(&to) != nil {
		s.fail(w, r, badRequest("Format tanggal harus YYYY-MM-DD"))
		return
	}
	var where string
	var args []any
	if from == "" && to == "" {
		where = `WHERE j.status <> 'delivered'`
	} else {
		where = `WHERE ($1 = '' OR j.deadline_date >= $1::date) AND ($2 = '' OR j.deadline_date <= $2::date)`
		args = []any{from, to}
	}
	if status != "" {
		args = append(args, status)
		where += ` AND j.status = $` + itoa(len(args))
	}
	js, err := s.jobs(r.Context(), s.DB, where+` ORDER BY j.deadline_date NULLS LAST, j.deadline_time NULLS LAST, j.created_at`, args...)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, js)
}

func (s *Server) createJob(w http.ResponseWriter, r *http.Request) {
	var in jobIn
	if err := decode(r, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	s.idempotent(w, r, "jobs.create", func(ctx context.Context, tx pgx.Tx) (int, any, error) {
		st, err := s.settings(ctx, tx)
		if err != nil {
			return 0, nil, err
		}
		id, err := s.insertJob(ctx, tx, st, in)
		if err != nil {
			return 0, nil, err
		}
		j, err := s.oneJob(ctx, tx, id)
		return http.StatusCreated, j, err
	})
}

func (s *Server) patchJob(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Title         *string    `json:"title"`
		Addon         *string    `json:"addon"`
		AddonPrice    *int64     `json:"addon_price"`
		RawReceivedAt *time.Time `json:"raw_received_at"`
		DeadlineDate  *string    `json:"deadline_date"`
		DeadlineTime  *string    `json:"deadline_time"`
		ResetDeadline bool       `json:"reset_deadline"`
		Status        *string    `json:"status"`
		Notes         *string    `json:"notes"`
	}
	if err := decode(r, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	if in.Addon != nil && !domain.ValidAddon(*in.Addon) {
		s.fail(w, r, badRequest("Add-on tidak dikenal"))
		return
	}
	if in.Status != nil && !domain.ValidJobStatus(*in.Status) {
		s.fail(w, r, badRequest("Status tidak dikenal"))
		return
	}
	if in.AddonPrice != nil && *in.AddonPrice < 0 {
		s.fail(w, r, badRequest("Harga add-on tidak boleh negatif"))
		return
	}
	if err := checkDate(in.DeadlineDate); err != nil {
		s.fail(w, r, err)
		return
	}
	if err := checkTime(in.DeadlineTime); err != nil {
		s.fail(w, r, err)
		return
	}
	ctx, id := r.Context(), r.PathValue("id")
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		st, err := s.settings(ctx, tx)
		if err != nil {
			return err
		}
		var addon, status string
		var raw *time.Time
		var dDate, dTime *string
		var overridden bool
		err = tx.QueryRow(ctx, `SELECT addon, raw_received_at, to_char(deadline_date, 'YYYY-MM-DD'), to_char(deadline_time, 'HH24:MI'),
			deadline_overridden, status FROM jobs WHERE id = $1 FOR UPDATE`, id).Scan(&addon, &raw, &dDate, &dTime, &overridden, &status)
		if err != nil {
			return err
		}
		if in.Addon != nil {
			addon = *in.Addon
		}
		if in.RawReceivedAt != nil {
			raw = in.RawReceivedAt
			if status == "waiting_raw" {
				status = "editing"
			}
		}
		switch {
		case in.DeadlineDate != nil && *in.DeadlineDate != "":
			dDate, dTime, overridden = in.DeadlineDate, emptyNil(in.DeadlineTime), true
		case in.DeadlineTime != nil && overridden:
			dTime = emptyNil(in.DeadlineTime)
		case in.ResetDeadline || !overridden:
			dDate, dTime, overridden = deadlineFor(addon, raw, nil, nil, st)
		}
		if in.Status != nil {
			status = *in.Status
		}
		_, err = tx.Exec(ctx, `UPDATE jobs SET title = COALESCE($2, title), addon = $3, addon_price = COALESCE($4, addon_price),
			raw_received_at = $5, deadline_date = $6::date, deadline_time = $7::time, deadline_overridden = $8,
			status = $9, notes = COALESCE($10, notes),
			delivered_at = CASE WHEN $9 = 'delivered' THEN COALESCE(delivered_at, now()) ELSE NULL END
			WHERE id = $1`, id, in.Title, addon, in.AddonPrice, raw, dDate, dTime, overridden, status, in.Notes)
		return err
	})
	if err != nil {
		s.fail(w, r, err)
		return
	}
	j, err := s.oneJob(ctx, s.DB, id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, j)
}

func (s *Server) deleteJob(w http.ResponseWriter, r *http.Request) {
	ctx, id := r.Context(), r.PathValue("id")
	var status string
	err := s.DB.QueryRow(ctx, `SELECT status FROM jobs WHERE id = $1`, id).Scan(&status)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if status == "delivered" {
		s.fail(w, r, apiErr(http.StatusConflict, "job_delivered", "Video yang sudah dikirim tidak bisa dihapus"))
		return
	}
	// A single-video package exists only for its job, so it goes with it.
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var pkg string
		if err := tx.QueryRow(ctx, `DELETE FROM jobs WHERE id = $1 RETURNING package_id`, id).Scan(&pkg); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `DELETE FROM packages p WHERE p.id = $1 AND p.service = 'single'
			AND NOT EXISTS (SELECT 1 FROM jobs WHERE package_id = p.id)
			AND NOT EXISTS (SELECT 1 FROM payments WHERE package_id = p.id)`, pkg)
		return err
	})
	if err != nil {
		s.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) createPayment(w http.ResponseWriter, r *http.Request) {
	var in paymentIn
	if err := decode(r, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	s.idempotent(w, r, "payments.create", func(ctx context.Context, tx pgx.Tx) (int, any, error) {
		id, err := s.insertPayment(ctx, tx, in)
		if err != nil {
			return 0, nil, err
		}
		ps, err := s.payments(ctx, tx, `WHERE x.id = $1`, id)
		if err != nil || len(ps) == 0 {
			return 0, nil, errors.Join(err, errNotFound)
		}
		return http.StatusCreated, ps[0], nil
	})
}

func (s *Server) deletePayment(w http.ResponseWriter, r *http.Request) {
	tag, err := s.DB.Exec(r.Context(), `DELETE FROM payments WHERE id = $1`, r.PathValue("id"))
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

func trimPtr(p *string) *string {
	if p == nil {
		return nil
	}
	t := strings.TrimSpace(*p)
	return &t
}

func itoa(n int) string {
	if n < 10 {
		return string(rune('0' + n))
	}
	return itoa(n/10) + string(rune('0'+n%10))
}
