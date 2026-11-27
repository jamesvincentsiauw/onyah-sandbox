package server

import (
	"context"
	"time"

	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/domain"
)

const dateFmt = "2006-01-02"

type Customer struct {
	ID         string    `json:"id"`
	Name       string    `json:"name"`
	WANumber   *string   `json:"wa_number"`
	Notes      string    `json:"notes"`
	VideosLeft int       `json:"videos_left"`
	Due        int64     `json:"due"`
	CreatedAt  time.Time `json:"created_at"`
}

type Package struct {
	ID            string    `json:"id"`
	CustomerID    string    `json:"customer_id"`
	Service       string    `json:"service"`
	VideosTotal   int       `json:"videos_total"`
	VideosUsed    int       `json:"videos_used"`
	VideosLeft    int       `json:"videos_left"`
	Price         int64     `json:"price"`
	Paid          int64     `json:"paid"`
	Due           int64     `json:"due"`
	PaymentStatus string    `json:"payment_status"`
	StartsOn      *string   `json:"starts_on"`
	ExpiresOn     *string   `json:"expires_on"`
	Expired       bool      `json:"expired"`
	Notes         string    `json:"notes"`
	CreatedAt     time.Time `json:"created_at"`
}

type Job struct {
	ID                 string     `json:"id"`
	CustomerID         string     `json:"customer_id"`
	CustomerName       string     `json:"customer_name"`
	PackageID          string     `json:"package_id"`
	Title              string     `json:"title"`
	Addon              string     `json:"addon"`
	AddonPrice         int64      `json:"addon_price"`
	AddonPaid          int64      `json:"addon_paid"`
	RawReceivedAt      *time.Time `json:"raw_received_at"`
	DeadlineDate       *string    `json:"deadline_date"`
	DeadlineTime       *string    `json:"deadline_time"`
	DeadlineOverridden bool       `json:"deadline_overridden"`
	Status             string     `json:"status"`
	Overdue            bool       `json:"overdue"`
	Notes              string     `json:"notes"`
	CreatedAt          time.Time  `json:"created_at"`
	DeliveredAt        *time.Time `json:"delivered_at"`
}

type Payment struct {
	ID          string    `json:"id"`
	CustomerID  string    `json:"customer_id"`
	PackageID   *string   `json:"package_id"`
	JobID       *string   `json:"job_id"`
	Amount      int64     `json:"amount"`
	PaidOn      string    `json:"paid_on"`
	Method      string    `json:"method"`
	Notes       string    `json:"notes"`
	MediaID     *string   `json:"media_id"`
	DuplicateOf *string   `json:"duplicate_of"`
	CreatedAt   time.Time `json:"created_at"`
}

const packageSelect = `SELECT p.id, p.customer_id, p.service, p.videos_total,
	(SELECT count(*) FROM jobs j WHERE j.package_id = p.id)::int,
	p.price, COALESCE((SELECT sum(amount) FROM payments x WHERE x.package_id = p.id), 0)::bigint,
	to_char(p.starts_on, 'YYYY-MM-DD'), p.notes, p.created_at
	FROM packages p `

func (s *Server) packages(ctx context.Context, q querier, where string, args ...any) ([]Package, error) {
	rows, err := q.Query(ctx, packageSelect+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	today := domain.Today(s.Now())
	out := []Package{}
	for rows.Next() {
		var p Package
		if err := rows.Scan(&p.ID, &p.CustomerID, &p.Service, &p.VideosTotal, &p.VideosUsed,
			&p.Price, &p.Paid, &p.StartsOn, &p.Notes, &p.CreatedAt); err != nil {
			return nil, err
		}
		p.VideosLeft = max(p.VideosTotal-p.VideosUsed, 0)
		p.Due = p.Price - p.Paid
		switch {
		case p.Paid <= 0 && p.Price > 0:
			p.PaymentStatus = "unpaid"
		case p.Paid < p.Price:
			p.PaymentStatus = "partial"
		default:
			p.PaymentStatus = "paid"
		}
		if p.StartsOn != nil {
			start, err := time.ParseInLocation(dateFmt, *p.StartsOn, domain.Jakarta)
			if err == nil {
				if exp, ok := domain.ExpiresOn(p.Service, start); ok {
					e := exp.Format(dateFmt)
					p.ExpiresOn = &e
					p.Expired = today.After(exp)
				}
			}
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

const jobSelect = `SELECT j.id, j.customer_id, c.name, j.package_id, j.title, j.addon, j.addon_price,
	COALESCE((SELECT sum(amount) FROM payments x WHERE x.job_id = j.id), 0)::bigint,
	j.raw_received_at, to_char(j.deadline_date, 'YYYY-MM-DD'), to_char(j.deadline_time, 'HH24:MI'),
	j.deadline_overridden, j.status, j.notes, j.created_at, j.delivered_at
	FROM jobs j JOIN customers c ON c.id = j.customer_id `

func (s *Server) jobs(ctx context.Context, q querier, where string, args ...any) ([]Job, error) {
	rows, err := q.Query(ctx, jobSelect+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	now := s.Now().In(domain.Jakarta)
	today := now.Format(dateFmt)
	out := []Job{}
	for rows.Next() {
		var j Job
		if err := rows.Scan(&j.ID, &j.CustomerID, &j.CustomerName, &j.PackageID, &j.Title, &j.Addon, &j.AddonPrice,
			&j.AddonPaid, &j.RawReceivedAt, &j.DeadlineDate, &j.DeadlineTime, &j.DeadlineOverridden,
			&j.Status, &j.Notes, &j.CreatedAt, &j.DeliveredAt); err != nil {
			return nil, err
		}
		if j.Status != "delivered" && j.DeadlineDate != nil {
			d := *j.DeadlineDate
			j.Overdue = d < today || (d == today && j.DeadlineTime != nil && *j.DeadlineTime < now.Format("15:04"))
		}
		out = append(out, j)
	}
	return out, rows.Err()
}

const paymentSelect = `SELECT x.id, x.customer_id, x.package_id, x.job_id, x.amount, to_char(x.paid_on, 'YYYY-MM-DD'),
	x.method, x.notes, x.media_id,
	(SELECT y.id FROM payments y WHERE y.id <> x.id AND y.created_at < x.created_at AND (
		(x.media_id IS NOT NULL AND y.media_id = x.media_id) OR
		(y.customer_id = x.customer_id AND y.amount = x.amount AND y.paid_on = x.paid_on))
	 ORDER BY y.created_at LIMIT 1),
	x.created_at FROM payments x `

func (s *Server) payments(ctx context.Context, q querier, where string, args ...any) ([]Payment, error) {
	rows, err := q.Query(ctx, paymentSelect+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Payment{}
	for rows.Next() {
		var p Payment
		if err := rows.Scan(&p.ID, &p.CustomerID, &p.PackageID, &p.JobID, &p.Amount, &p.PaidOn,
			&p.Method, &p.Notes, &p.MediaID, &p.DuplicateOf, &p.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// customers aggregates quota left (unexpired packages) and money due per customer.
func (s *Server) customers(ctx context.Context, q querier, where string, args ...any) ([]Customer, error) {
	rows, err := q.Query(ctx, `SELECT id, name, wa_number, notes, created_at FROM customers `+where, args...)
	if err != nil {
		return nil, err
	}
	out := []Customer{}
	idx := map[string]int{}
	var ids []string
	for rows.Next() {
		var c Customer
		if err := rows.Scan(&c.ID, &c.Name, &c.WANumber, &c.Notes, &c.CreatedAt); err != nil {
			rows.Close()
			return nil, err
		}
		idx[c.ID] = len(out)
		ids = append(ids, c.ID)
		out = append(out, c)
	}
	rows.Close()
	if err := rows.Err(); err != nil || len(ids) == 0 {
		return out, err
	}
	pkgs, err := s.packages(ctx, q, `WHERE p.customer_id = ANY($1)`, ids)
	if err != nil {
		return nil, err
	}
	for _, p := range pkgs {
		c := &out[idx[p.CustomerID]]
		c.Due += p.Due
		if !p.Expired {
			c.VideosLeft += p.VideosLeft
		}
	}
	var jobDue []struct {
		customer string
		due      int64
	}
	jrows, err := q.Query(ctx, `SELECT j.customer_id, sum(j.addon_price - COALESCE((SELECT sum(amount) FROM payments x WHERE x.job_id = j.id), 0))::bigint
		FROM jobs j WHERE j.customer_id = ANY($1) GROUP BY j.customer_id`, ids)
	if err != nil {
		return nil, err
	}
	for jrows.Next() {
		var d struct {
			customer string
			due      int64
		}
		if err := jrows.Scan(&d.customer, &d.due); err != nil {
			jrows.Close()
			return nil, err
		}
		jobDue = append(jobDue, d)
	}
	jrows.Close()
	for _, d := range jobDue {
		out[idx[d.customer]].Due += d.due
	}
	return out, jrows.Err()
}
