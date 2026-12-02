package domain

import "testing"

var niaghania = map[string]Rate{
	"daily":        {Code: "daily", Label: "Konten Daily", Kind: "base", Amount: 110000},
	"longform_cut": {Code: "longform_cut", Label: "Longform", Kind: "base", Amount: 400000},
	"event":        {Code: "event", Label: "Event", Kind: "base", Amount: 300000},
	"sde":          {Code: "sde", Label: "SDE", Kind: "addon", Amount: 40000},
	"weekend_sde":  {Code: "weekend_sde", Label: "Weekend SDE", Kind: "addon", Amount: 60000},
	"next_day":     {Code: "next_day", Label: "Next Day", Kind: "addon", Amount: 25000},
	"transport":    {Code: "transport", Label: "Ongkos pulang", Kind: "daily", Amount: 70000},
}

func TestPriceEntry(t *testing.T) {
	cases := []struct {
		name   string
		date   string
		base   string
		addons []string
		want   int64
		codes  string
	}{
		{"plain daily", "2026-12-02 10:00", "daily", nil, 110000, ""},
		{"weekday SDE", "2026-12-02 10:00", "daily", []string{"sde"}, 150000, "sde"},
		{"SDE on Saturday becomes weekend SDE", "2026-11-28 10:00", "daily", []string{"sde"}, 170000, "weekend_sde"},
		{"weekend SDE on a weekday goes back to SDE", "2026-12-02 10:00", "daily", []string{"weekend_sde"}, 150000, "sde"},
		{"both SDE codes count once", "2026-11-29 10:00", "daily", []string{"sde", "weekend_sde"}, 170000, "weekend_sde"},
		{"next day", "2026-12-02 10:00", "daily", []string{"next_day"}, 135000, "next_day"},
		{"event has no addon", "2026-12-02 10:00", "event", nil, 300000, ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			amt, lines, kept, err := PriceEntry(at(c.date), c.base, c.addons, niaghania)
			if err != nil {
				t.Fatal(err)
			}
			if amt != c.want {
				t.Fatalf("amount = %d, want %d (lines %+v)", amt, c.want, lines)
			}
			got := ""
			for i, k := range kept {
				if i > 0 {
					got += ","
				}
				got += k
			}
			if got != c.codes {
				t.Fatalf("addons = %q, want %q", got, c.codes)
			}
		})
	}
	if _, _, _, err := PriceEntry(at("2026-12-02 10:00"), "sde", nil, niaghania); err == nil {
		t.Fatal("an addon must not price as a base")
	}
	if _, _, _, err := PriceEntry(at("2026-12-02 10:00"), "daily", []string{"transport"}, niaghania); err == nil {
		t.Fatal("a daily charge must not be accepted as a video addon")
	}
}

func TestPeriodFor(t *testing.T) {
	cases := map[string][2]string{
		"2026-12-02 10:00": {"2026-11-24", "2026-12-23"},
		"2026-12-23 10:00": {"2026-11-24", "2026-12-23"},
		"2026-12-24 10:00": {"2026-12-24", "2027-01-23"},
		"2027-01-05 10:00": {"2026-12-24", "2027-01-23"},
	}
	for day, want := range cases {
		s, e := PeriodFor(at(day), 23)
		if s.Format("2006-01-02") != want[0] || e.Format("2006-01-02") != want[1] {
			t.Fatalf("%s -> %s..%s, want %s..%s", day, s.Format("2006-01-02"), e.Format("2006-01-02"), want[0], want[1])
		}
	}
}
