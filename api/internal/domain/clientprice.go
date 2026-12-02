package domain

import (
	"fmt"
	"time"
)

type Rate struct {
	Code  string `json:"code"`
	Label string `json:"label"`
	// ShortLabel fits a WhatsApp list row (24 characters); empty falls back to Label.
	ShortLabel string `json:"short_label"`
	Kind       string `json:"kind"` // base, addon, daily
	Amount     int64  `json:"amount"`
	Sort       int    `json:"sort"`
	Active     bool   `json:"active"`
}

type PriceLine struct {
	Code   string `json:"code"`
	Label  string `json:"label"`
	Amount int64  `json:"amount"`
}

// The SDE pair: one is charged on weekdays, the other replaces it on Saturday and Sunday.
const (
	addonSDE        = "sde"
	addonWeekendSDE = "weekend_sde"
)

// PriceEntry prices one video or event. SDE becomes Weekend SDE on a weekend date and back on a
// weekday, so the note only has to say "SDE".
func PriceEntry(date time.Time, base string, addons []string, rates map[string]Rate) (int64, []PriceLine, []string, error) {
	b, ok := rates[base]
	if !ok || b.Kind != "base" {
		return 0, nil, nil, fmt.Errorf("jenis %q tidak ada di price list", base)
	}
	lines := []PriceLine{{Code: b.Code, Label: b.Label, Amount: b.Amount}}
	total := b.Amount
	seen := map[string]bool{}
	var kept []string
	for _, code := range addons {
		if code == addonSDE || code == addonWeekendSDE {
			code = addonSDE
			if !IsWorkingDay(date) {
				if _, ok := rates[addonWeekendSDE]; ok {
					code = addonWeekendSDE
				}
			}
		}
		if seen[code] {
			continue
		}
		a, ok := rates[code]
		if !ok || a.Kind != "addon" {
			return 0, nil, nil, fmt.Errorf("tambahan %q tidak ada di price list", code)
		}
		seen[code] = true
		kept = append(kept, code)
		lines = append(lines, PriceLine{Code: a.Code, Label: a.Label, Amount: a.Amount})
		total += a.Amount
	}
	if kept == nil {
		kept = []string{}
	}
	return total, lines, kept, nil
}

// PeriodFor returns the billing period that contains day for a client billed on invoiceDay:
// from the day after the previous invoice day through the next invoice day, inclusive.
func PeriodFor(day time.Time, invoiceDay int) (time.Time, time.Time) {
	end := time.Date(day.Year(), day.Month(), invoiceDay, 0, 0, 0, 0, Jakarta)
	if day.Day() > invoiceDay {
		end = end.AddDate(0, 1, 0)
	}
	start := end.AddDate(0, -1, 1)
	return start, end
}
