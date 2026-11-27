package server

import (
	"context"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/domain"
)

type unpaidRow struct {
	CustomerID   string `json:"customer_id"`
	CustomerName string `json:"customer_name"`
	Due          int64  `json:"due"`
}

type expiringRow struct {
	Package      Package `json:"package"`
	CustomerName string  `json:"customer_name"`
	DaysLeft     int     `json:"days_left"`
}

type Recap struct {
	Date                  string        `json:"date"`
	Overdue               []Job         `json:"overdue"`
	DueToday              []Job         `json:"due_today"`
	DueTomorrow           []Job         `json:"due_tomorrow"`
	WaitingRaw            []Job         `json:"waiting_raw"`
	PreviewWaitingPayment []Job         `json:"preview_waiting_payment"`
	Unpaid                []unpaidRow   `json:"unpaid"`
	Expiring              []expiringRow `json:"expiring"`
	PendingDrafts         int           `json:"pending_drafts"`
}

func (s *Server) buildRecap(ctx context.Context) (Recap, error) {
	st, err := s.settings(ctx, s.DB)
	if err != nil {
		return Recap{}, err
	}
	today := domain.Today(s.Now())
	todayS, tomorrowS := today.Format(dateFmt), today.AddDate(0, 0, 1).Format(dateFmt)
	rc := Recap{Date: todayS, Overdue: []Job{}, DueToday: []Job{}, DueTomorrow: []Job{}, WaitingRaw: []Job{},
		PreviewWaitingPayment: []Job{}, Unpaid: []unpaidRow{}, Expiring: []expiringRow{}}

	jobs, err := s.jobs(ctx, s.DB, `WHERE j.status <> 'delivered' ORDER BY j.deadline_date NULLS LAST, j.deadline_time NULLS LAST, j.created_at`)
	if err != nil {
		return rc, err
	}
	for _, j := range jobs {
		switch {
		case j.Overdue:
			rc.Overdue = append(rc.Overdue, j)
		case j.DeadlineDate != nil && *j.DeadlineDate == todayS:
			rc.DueToday = append(rc.DueToday, j)
		case j.DeadlineDate != nil && *j.DeadlineDate == tomorrowS:
			rc.DueTomorrow = append(rc.DueTomorrow, j)
		}
		if j.Status == "waiting_raw" {
			rc.WaitingRaw = append(rc.WaitingRaw, j)
		}
		if j.Status == "preview_sent" {
			rc.PreviewWaitingPayment = append(rc.PreviewWaitingPayment, j)
		}
	}

	cs, err := s.customers(ctx, s.DB, `ORDER BY lower(name)`)
	if err != nil {
		return rc, err
	}
	names := map[string]string{}
	for _, c := range cs {
		names[c.ID] = c.Name
		if c.Due > 0 {
			rc.Unpaid = append(rc.Unpaid, unpaidRow{CustomerID: c.ID, CustomerName: c.Name, Due: c.Due})
		}
	}
	sort.Slice(rc.Unpaid, func(a, b int) bool { return rc.Unpaid[a].Due > rc.Unpaid[b].Due })

	pkgs, err := s.packages(ctx, s.DB, `WHERE p.service <> 'single' AND p.starts_on IS NOT NULL ORDER BY p.starts_on`)
	if err != nil {
		return rc, err
	}
	for _, p := range pkgs {
		if p.ExpiresOn == nil || p.Expired {
			continue
		}
		exp, _ := time.ParseInLocation(dateFmt, *p.ExpiresOn, domain.Jakarta)
		days := int(exp.Sub(today).Hours() / 24)
		if days <= st.ExpiryWarningDays {
			rc.Expiring = append(rc.Expiring, expiringRow{Package: p, CustomerName: names[p.CustomerID], DaysLeft: days})
		}
	}

	if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM drafts WHERE status = 'pending'`).Scan(&rc.PendingDrafts); err != nil {
		return rc, err
	}
	return rc, nil
}

func (s *Server) recap(w http.ResponseWriter, r *http.Request) {
	rc, err := s.buildRecap(r.Context())
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, rc)
}

// recapText is the push notification body; it names counts only, never customer details.
func recapText(rc Recap) (string, string) {
	var parts []string
	add := func(n int, label string) {
		if n > 0 {
			parts = append(parts, fmt.Sprintf("%d %s", n, label))
		}
	}
	add(len(rc.Overdue), "telat")
	add(len(rc.DueToday), "deadline hari ini")
	add(len(rc.DueTomorrow), "deadline besok")
	add(len(rc.PreviewWaitingPayment), "preview nunggu bayar")
	add(len(rc.Unpaid), "pelanggan belum lunas")
	add(len(rc.Expiring), "paket mau habis")
	add(rc.PendingDrafts, "draft belum dicek")
	if len(parts) == 0 {
		return "Rekap hari ini", "Tidak ada deadline atau tagihan hari ini."
	}
	return "Rekap hari ini", strings.Join(parts, ", ") + "."
}
