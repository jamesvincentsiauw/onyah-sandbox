package classify

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/anthropics/anthropic-sdk-go/v2"
)

type NoteRate struct {
	Code, Label, Kind string
	Amount            int64
}

type NoteClient struct {
	ID, Name string
	Rates    []NoteRate
}

type NoteEntry struct {
	Date        string   `json:"date"`
	BaseCode    string   `json:"base_code"`
	AddonCodes  []string `json:"addon_codes"`
	Quantity    int      `json:"quantity"`
	Description string   `json:"description"`
}

type NoteDaily struct {
	Date string `json:"date"`
	Code string `json:"code"`
}

type NoteResult struct {
	ClientID     *string     `json:"client_id"`
	Summary      string      `json:"summary"`
	Entries      []NoteEntry `json:"entries"`
	DailyCharges []NoteDaily `json:"daily_charges"`
	Unclear      *string     `json:"unclear"`
}

const noteSystem = `Sonia runs a video editing service in Indonesia. She forwards you her own notes about work done for monthly clients (clients billed once a month from a price list). Turn the notes into billable entries. You never talk to the client.

Rules:
- Use only codes from the price list given. "base" codes are the video or event itself, "addon" codes are added to one video, "daily" codes are charged at most once per day.
- One entry per video or event. "2 video daily SDE" is one entry with quantity 2.
- SDE means same day edit: use the "sde" code even on weekends; the app converts it to the weekend price by date.
- Dates are YYYY-MM-DD. Resolve "hari ini", "kemarin", weekday names and "tgl 5" against the current date given. If a note has no date, use the date the note was sent.
- description: a few words from the note that identify the item (topic, location, title). Empty if none.
- "Cut" in Sonia's notes is about who chose the scenes. "no cut", "gak perlu cut", "udah cut", "cut to cut" and "tinggal edit" mean the client already cut the footage and Sonia only edits it: use the item the client cut (for example "dipotong Niaghania"). "raw", "dari raw", "full", "pilih scene" and "Sonia yang potong" mean Sonia cuts from raw footage: use the full item.
- If the note does not say which price item applies (for example "longform" without saying who cut it), pick nothing for that item and explain in unclear.
- client_id: the client the notes are about, from the list. When only one client exists, use it.
- summary: one short Indonesian sentence for Sonia listing what will be recorded.
- unclear: one short Indonesian sentence about anything you could not record, or null.`

func noteSchema(clients []NoteClient) map[string]any {
	var base, addon, daily, ids []string
	for _, c := range clients {
		ids = append(ids, c.ID)
		for _, r := range c.Rates {
			switch r.Kind {
			case "base":
				base = append(base, r.Code)
			case "addon":
				addon = append(addon, r.Code)
			case "daily":
				daily = append(daily, r.Code)
			}
		}
	}
	enumOr := func(vals []string) map[string]any {
		if len(vals) == 0 {
			return map[string]any{"type": "string"}
		}
		return map[string]any{"type": "string", "enum": uniq(vals)}
	}
	return map[string]any{
		"type": "object", "additionalProperties": false,
		"required": []string{"client_id", "summary", "entries", "daily_charges", "unclear"},
		"properties": map[string]any{
			"client_id": map[string]any{"anyOf": []any{enumOr(ids), map[string]any{"type": "null"}}},
			"summary":   map[string]any{"type": "string"},
			"unclear":   map[string]any{"type": []string{"string", "null"}},
			"entries": map[string]any{"type": "array", "items": map[string]any{
				"type": "object", "additionalProperties": false,
				"required": []string{"date", "base_code", "addon_codes", "quantity", "description"},
				"properties": map[string]any{
					"date":        map[string]any{"type": "string"},
					"base_code":   enumOr(base),
					"addon_codes": map[string]any{"type": "array", "items": enumOr(addon)},
					"quantity":    map[string]any{"type": "integer"},
					"description": map[string]any{"type": "string"},
				},
			}},
			"daily_charges": map[string]any{"type": "array", "items": map[string]any{
				"type": "object", "additionalProperties": false,
				"required": []string{"date", "code"},
				"properties": map[string]any{
					"date": map[string]any{"type": "string"},
					"code": enumOr(daily),
				},
			}},
		},
	}
}

func uniq(v []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, x := range v {
		if !seen[x] {
			seen[x] = true
			out = append(out, x)
		}
	}
	return out
}

// ParseNote reads Sonia's notes into entries priced from the clients' lists.
func (c *Classifier) ParseNote(ctx context.Context, notes []Msg, clients []NoteClient, now time.Time) (NoteResult, Usage, error) {
	var b strings.Builder
	fmt.Fprintf(&b, "Now is %s (Asia/Jakarta).\n\nClients and price lists:\n", now.In(jakarta).Format("Monday 2006-01-02 15:04"))
	for _, cl := range clients {
		fmt.Fprintf(&b, "- client_id %s: %s\n", cl.ID, cl.Name)
		for _, r := range cl.Rates {
			fmt.Fprintf(&b, "    %s (%s): %s, Rp%d\n", r.Code, r.Kind, r.Label, r.Amount)
		}
	}
	b.WriteString("\nNotes, oldest first:\n")
	for _, m := range notes {
		fmt.Fprintf(&b, "[sent %s] %s\n", m.SentAt.In(jakarta).Format("2006-01-02 15:04"), strings.TrimSpace(m.Text))
	}
	params := anthropic.BetaMessageNewParams{
		Model:     anthropic.Model(c.Model),
		MaxTokens: 8000,
		System:    []anthropic.BetaTextBlockParam{{Text: noteSystem}},
		Messages:  []anthropic.BetaMessageParam{anthropic.NewBetaUserMessage(anthropic.NewBetaTextBlock(b.String()))},
		OutputConfig: anthropic.BetaOutputConfigParam{
			Effort: "low",
			Format: anthropic.BetaJSONOutputFormatParam{Schema: noteSchema(clients)},
		},
	}
	if !strings.Contains(c.Model, "haiku") {
		params.Betas = []anthropic.AnthropicBeta{anthropic.AnthropicBetaServerSideFallback2026_07_01}
		params.Fallbacks = anthropic.BetaFallbacksParamOfDefault()
	}
	start := time.Now()
	resp, err := c.Client.Beta.Messages.New(ctx, params)
	if err != nil {
		return NoteResult{}, Usage{}, err
	}
	usage := Usage{InputTokens: resp.Usage.InputTokens, OutputTokens: resp.Usage.OutputTokens, Model: string(resp.Model), Duration: time.Since(start)}
	if resp.StopReason == anthropic.BetaStopReasonRefusal {
		return NoteResult{}, usage, errors.New("model declined to read this note")
	}
	var text string
	for _, blk := range resp.Content {
		if t, ok := blk.AsAny().(anthropic.BetaTextBlock); ok {
			text += t.Text
		}
	}
	var out NoteResult
	if err := json.Unmarshal([]byte(text), &out); err != nil {
		return NoteResult{}, usage, fmt.Errorf("parse note output (stop %s): %w", resp.StopReason, err)
	}
	out.Summary = cleanText(out.Summary)
	if out.Unclear != nil {
		u := cleanText(*out.Unclear)
		out.Unclear = &u
	}
	return out, usage, nil
}
