package domain

import (
	"testing"
	"time"
)

func at(s string) time.Time {
	t, err := time.ParseInLocation("2006-01-02 15:04", s, Jakarta)
	if err != nil {
		panic(err)
	}
	return t
}

func TestComputeDeadline(t *testing.T) {
	s := DefaultSettings()
	cases := []struct {
		name, addon, raw, wantDate, wantTime string
	}{
		// 2026-11-27 is a Friday.
		{"instant adds 4 hours", "instant", "2026-11-27 10:00", "2026-11-27", "14:00"},
		{"instant crosses midnight", "instant", "2026-11-27 22:30", "2026-11-28", "02:30"},
		{"same day before cutoff", "same_day", "2026-11-26 11:59", "2026-11-26", ""},
		{"same day exactly at cutoff", "same_day", "2026-11-26 12:00", "2026-11-26", ""},
		{"same day after cutoff goes to next working day", "same_day", "2026-11-26 12:01", "2026-11-27", ""},
		{"same day friday afternoon skips weekend", "same_day", "2026-11-27 15:00", "2026-11-30", ""},
		{"same day on saturday goes to monday", "same_day", "2026-11-28 09:00", "2026-11-30", ""},
		{"next day midweek", "next_day", "2026-11-25 18:00", "2026-11-26", ""},
		{"next day friday goes to monday", "next_day", "2026-11-27 09:00", "2026-11-30", ""},
		{"regular counts 3 working days", "regular", "2026-11-24 09:00", "2026-11-27", ""},
		{"regular from friday", "regular", "2026-11-27 09:00", "2026-12-02", ""},
		{"regular from sunday", "regular", "2026-11-29 09:00", "2026-12-02", ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			d := ComputeDeadline(c.addon, at(c.raw), s)
			if got := d.Date.Format("2006-01-02"); got != c.wantDate {
				t.Fatalf("date = %s, want %s", got, c.wantDate)
			}
			if d.Time != c.wantTime || d.HasTime != (c.wantTime != "") {
				t.Fatalf("time = %q (has %v), want %q", d.Time, d.HasTime, c.wantTime)
			}
		})
	}
}

func TestComputeDeadlineUsesJakartaForUTCInput(t *testing.T) {
	// 05:30 UTC is 12:30 WIB, after the same-day cutoff.
	raw := time.Date(2026, 11, 26, 5, 30, 0, 0, time.UTC)
	d := ComputeDeadline("same_day", raw, DefaultSettings())
	if got := d.Date.Format("2006-01-02"); got != "2026-11-27" {
		t.Fatalf("date = %s, want 2026-11-27", got)
	}
}

func TestExpiresOn(t *testing.T) {
	start := at("2026-11-27 00:00")
	if e, ok := ExpiresOn("pkg10", start); !ok || e.Format("2006-01-02") != "2026-12-27" {
		t.Fatalf("pkg10 = %v %v", e, ok)
	}
	if e, ok := ExpiresOn("pkg20", start); !ok || e.Format("2006-01-02") != "2027-01-27" {
		t.Fatalf("pkg20 = %v %v", e, ok)
	}
	if _, ok := ExpiresOn("single", start); ok {
		t.Fatal("single must not expire")
	}
}
