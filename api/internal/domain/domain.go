package domain

import (
	"fmt"
	"time"
)

var Jakarta = mustLoad("Asia/Jakarta")

func mustLoad(name string) *time.Location {
	loc, err := time.LoadLocation(name)
	if err != nil {
		// tzdata may be missing on a minimal runtime; Jakarta has no DST, so a fixed zone is exact.
		return time.FixedZone("WIB", 7*60*60)
	}
	return loc
}

type Prices struct {
	Single  int64 `json:"single"`
	Pkg10   int64 `json:"pkg10"`
	Pkg20   int64 `json:"pkg20"`
	Instant int64 `json:"instant"`
	SameDay int64 `json:"same_day"`
	NextDay int64 `json:"next_day"`
	Regular int64 `json:"regular"`
}

type Settings struct {
	Prices            Prices `json:"prices"`
	InstantHours      int    `json:"instant_hours"`
	SameDayCutoff     string `json:"same_day_cutoff"`
	ExpiryWarningDays int    `json:"expiry_warning_days"`
	EndOfDayNote      string `json:"end_of_day_note"`
	// QuietMinutes is how long a chat must be silent before its messages are read as one burst.
	QuietMinutes int `json:"quiet_minutes"`
	// OwnerNumbers are Sonia's own WhatsApp numbers: their messages are notes for monthly clients,
	// not customer orders, and invoices are sent to them.
	OwnerNumbers  []string `json:"owner_numbers"`
	BusinessName  string   `json:"business_name"`
	InvoiceBank   string   `json:"invoice_bank"`
	InvoiceFooter string   `json:"invoice_footer"`
}

func DefaultSettings() Settings {
	return Settings{InstantHours: 4, SameDayCutoff: "12:00", ExpiryWarningDays: 3, EndOfDayNote: "19:00", QuietMinutes: 3,
		OwnerNumbers: []string{"6281319873140"}}
}

func (s Settings) Validate() error {
	if s.InstantHours < 1 || s.InstantHours > 24 {
		return fmt.Errorf("instant_hours harus 1 sampai 24")
	}
	if _, err := time.Parse("15:04", s.SameDayCutoff); err != nil {
		return fmt.Errorf("same_day_cutoff harus format JJ:MM")
	}
	if len(s.OwnerNumbers) > 5 {
		return fmt.Errorf("nomor pemilik maksimal 5")
	}
	if s.QuietMinutes < 0 || s.QuietMinutes > 60 {
		return fmt.Errorf("quiet_minutes harus 0 sampai 60")
	}
	if s.ExpiryWarningDays < 0 || s.ExpiryWarningDays > 60 {
		return fmt.Errorf("expiry_warning_days harus 0 sampai 60")
	}
	p := s.Prices
	for _, v := range []int64{p.Single, p.Pkg10, p.Pkg20, p.Instant, p.SameDay, p.NextDay, p.Regular} {
		if v < 0 {
			return fmt.Errorf("harga tidak boleh negatif")
		}
	}
	return nil
}

func (p Prices) Service(service string) int64 {
	switch service {
	case "pkg10":
		return p.Pkg10
	case "pkg20":
		return p.Pkg20
	default:
		return p.Single
	}
}

func (p Prices) Addon(addon string) int64 {
	switch addon {
	case "instant":
		return p.Instant
	case "same_day":
		return p.SameDay
	case "next_day":
		return p.NextDay
	default:
		return p.Regular
	}
}

func ValidService(s string) bool { return s == "single" || s == "pkg10" || s == "pkg20" }

func ValidAddon(a string) bool {
	return a == "instant" || a == "same_day" || a == "next_day" || a == "regular"
}

func ValidJobStatus(s string) bool {
	switch s {
	case "waiting_raw", "editing", "revision", "preview_sent", "delivered":
		return true
	}
	return false
}

// VideosFor returns the quota of a service.
func VideosFor(service string) int {
	switch service {
	case "pkg10":
		return 10
	case "pkg20":
		return 20
	default:
		return 1
	}
}

// ExpiresOn applies the validity period from the payment date; single videos never expire.
func ExpiresOn(service string, startsOn time.Time) (time.Time, bool) {
	switch service {
	case "pkg10":
		return startsOn.AddDate(0, 1, 0), true
	case "pkg20":
		return startsOn.AddDate(0, 2, 0), true
	}
	return time.Time{}, false
}

func IsWorkingDay(d time.Time) bool {
	wd := d.Weekday()
	return wd != time.Saturday && wd != time.Sunday
}

func NextWorkingDay(d time.Time) time.Time {
	d = d.AddDate(0, 0, 1)
	for !IsWorkingDay(d) {
		d = d.AddDate(0, 0, 1)
	}
	return d
}

// Deadline is a business date with an optional hour; only Instant has an hour by default.
type Deadline struct {
	Date    time.Time
	Time    string
	HasTime bool
}

// ComputeDeadline applies the PRD rules to the moment the raw footage arrived.
func ComputeDeadline(addon string, raw time.Time, s Settings) Deadline {
	local := raw.In(Jakarta)
	day := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, Jakarta)
	switch addon {
	case "instant":
		due := local.Add(time.Duration(s.InstantHours) * time.Hour)
		return Deadline{
			Date:    time.Date(due.Year(), due.Month(), due.Day(), 0, 0, 0, 0, Jakarta),
			Time:    due.Format("15:04"),
			HasTime: true,
		}
	case "same_day":
		cutoff, err := time.Parse("15:04", s.SameDayCutoff)
		if err != nil {
			cutoff, _ = time.Parse("15:04", "12:00")
		}
		cutoffAt := day.Add(time.Duration(cutoff.Hour())*time.Hour + time.Duration(cutoff.Minute())*time.Minute)
		if IsWorkingDay(day) && !local.After(cutoffAt) {
			return Deadline{Date: day}
		}
		return Deadline{Date: NextWorkingDay(day)}
	case "next_day":
		return Deadline{Date: NextWorkingDay(day)}
	default:
		d := day
		for i := 0; i < 3; i++ {
			d = NextWorkingDay(d)
		}
		return Deadline{Date: d}
	}
}

// Today returns the current business date in Jakarta at midnight.
func Today(now time.Time) time.Time {
	l := now.In(Jakarta)
	return time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, Jakarta)
}

// IsOwner reports whether a WhatsApp number (digits) is one of Sonia's own numbers.
func (s Settings) IsOwner(number string) bool {
	for _, n := range s.OwnerNumbers {
		if n == number {
			return true
		}
	}
	return false
}
