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

// TurnDraft is an unconfirmed summary Sonia can still correct in the chat.
type TurnDraft struct {
	Ref       string // D1, D2, ...
	Client    string
	CreatedAt time.Time
	Text      string   // her messages that made it
	Lines     []string // what it will record or change, one line each
	Question  string   // what we last asked her about it, if anything
}

// TurnItem is something already recorded that Sonia may ask to change.
type TurnItem struct {
	Ref  string // R1.. for videos and events, H1.. for daily charges
	Line string
}

type OwnerContext struct {
	Clients  []NoteClient
	Drafts   []TurnDraft
	Recorded []TurnItem
	Periods  []string // one line per client: current period and its total so far
}

type TurnChange struct {
	Ref         string   `json:"ref"`
	Op          string   `json:"op"` // update or delete
	Date        string   `json:"date"`
	BaseCode    string   `json:"base_code"`
	AddonCodes  []string `json:"addon_codes"`
	Description string   `json:"description"`
}

type OwnerTurn struct {
	Action       string       `json:"action"` // draft, invoice or reply
	DraftRef     *string      `json:"draft_ref"`
	ClientID     *string      `json:"client_id"`
	Entries      []NoteEntry  `json:"entries"`
	DailyCharges []NoteDaily  `json:"daily_charges"`
	Changes      []TurnChange `json:"changes"`
	Question     *string      `json:"question"`
	Summary      string       `json:"summary"`
	Reply        string       `json:"reply"`
	// InvoicePeriod is which invoice she asked for: current or previous.
	InvoicePeriod string `json:"invoice_period"`
}

const ownerSystem = `Sonia runs a video editing service in Indonesia. She chats with you on WhatsApp to log work for monthly clients (billed once a month from a price list) and to fix what she logged. Nothing is saved until she taps a button under your summary, so you only prepare drafts. You never talk to clients.

Each turn you get the price lists, her open drafts (D#), items already recorded (R# videos and events, H# daily charges), the current period totals, and her new messages. Choose one action.

action "draft": her messages add work, fix an open draft, answer a question you asked about a draft, or change or remove recorded items.
- To fix or answer an open draft, set draft_ref to it and give the draft's complete new content: entries, daily_charges and changes, carrying over every item she did not touch. Corrections like "harusnya 400", "yang tadi pakai SDE", "tgl 12 bukan 13", "iya cut to cut" or "yang kedua hapus" are about the most recent open draft unless she clearly means a recorded item.
- New work that has nothing to do with an open draft is a new draft: draft_ref null. A message listing work ("Nia daily 2 SDE", "longform 1") is new work even when similar items are already recorded that day, because she edits several videos a day. Treat it as a fix to a recorded item only when she says so ("salah", "harusnya", "ganti", "bukan", "yang tadi", "hapus").
- To change a recorded item use changes with its ref. op "update" gives the item's complete new values: copy date, base_code, addon_codes and description she did not change.
- Prices come only from the price list. When she says an item should cost a different amount ("harusnya 400"), switch it to the price item with that amount (with its add-ons); if no item fits, ask instead. op "delete" removes it; leave date, base_code and description empty and addon_codes []. Daily charges (H#) can only be deleted; to add one use daily_charges.
- When something needed is missing or ambiguous (which price item, which date, which recorded item she means), set question to one short question and still fill in everything you are sure of. Never guess an item.
- summary: one short sentence of what the draft records or changes.

action "invoice": she asks for an invoice to be made or sent ("minta invoice", "kirim invoice", "invoice bulan ini"). The app makes the PDF and sends it to her; you only pick client_id and invoice_period. invoice_period "current" is the period that is still open; "previous" is the one that just closed, for when she says "bulan lalu" or asks within a few days after the invoice day while the current period has hardly started. Leave entries, daily_charges and changes empty and reply empty.

action "reply": nothing to record, change or send, for example "ok", "makasih", a greeting, or a question about what is recorded or the totals. reply is a short answer that uses only the numbers given to you. Leave reply empty only for a bare acknowledgement such as "ok", "sip" or "makasih"; anything that asks for something gets an answer, and if it is something you cannot do, say so and point her to the Onyah app. Leave entries, daily_charges and changes empty.

Write question, summary and reply in casual Indonesian as a helpful assistant ("kamu" for Sonia, "udah", "gak"), no emoji. Never show refs like D1, R3 or H2 to her; name items by date and what they are.

Pricing rules:
` + noteRules

func ownerSchema(ctx OwnerContext) map[string]any {
	s := noteSchema(ctx.Clients)
	props := s["properties"].(map[string]any)
	refs := func(vals []string) map[string]any {
		if len(vals) == 0 {
			return map[string]any{"type": "null"}
		}
		return map[string]any{"anyOf": []any{map[string]any{"type": "string", "enum": vals}, map[string]any{"type": "null"}}}
	}
	var drafts, items []string
	for _, d := range ctx.Drafts {
		drafts = append(drafts, d.Ref)
	}
	for _, it := range ctx.Recorded {
		items = append(items, it.Ref)
	}
	entry := props["entries"].(map[string]any)["items"].(map[string]any)["properties"].(map[string]any)
	itemRef := map[string]any{"type": "string"}
	if len(items) > 0 {
		itemRef = map[string]any{"type": "string", "enum": items}
	}
	props["action"] = map[string]any{"type": "string", "enum": []string{"draft", "invoice", "reply"}}
	props["invoice_period"] = map[string]any{"type": "string", "enum": []string{"current", "previous"}}
	props["draft_ref"] = refs(drafts)
	props["question"] = map[string]any{"type": []string{"string", "null"}}
	props["reply"] = map[string]any{"type": "string"}
	props["changes"] = map[string]any{"type": "array", "items": map[string]any{
		"type": "object", "additionalProperties": false,
		"required": []string{"ref", "op", "date", "base_code", "addon_codes", "description"},
		"properties": map[string]any{
			"ref":         itemRef,
			"op":          map[string]any{"type": "string", "enum": []string{"update", "delete"}},
			"date":        map[string]any{"type": "string"},
			"base_code":   withEmpty(entry["base_code"]),
			"addon_codes": entry["addon_codes"],
			"description": map[string]any{"type": "string"},
		},
	}}
	delete(props, "unclear")
	s["required"] = []string{"action", "draft_ref", "client_id", "entries", "daily_charges", "changes", "question", "summary", "reply", "invoice_period"}
	return s
}

// ParseOwnerTurn reads Sonia's new chat messages against her open drafts and recorded items.
func (c *Classifier) ParseOwnerTurn(ctx context.Context, msgs []Msg, oc OwnerContext, now time.Time) (OwnerTurn, Usage, error) {
	var b strings.Builder
	fmt.Fprintf(&b, "Now is %s (Asia/Jakarta).\n\nClients and price lists:\n", now.In(jakarta).Format("Monday 2006-01-02 15:04"))
	for _, cl := range oc.Clients {
		fmt.Fprintf(&b, "- client_id %s: %s\n", cl.ID, cl.Name)
		for _, r := range cl.Rates {
			fmt.Fprintf(&b, "    %s (%s): %s, Rp%d\n", r.Code, r.Kind, r.Label, r.Amount)
		}
	}
	b.WriteString("\nBilling periods:\n")
	for _, p := range oc.Periods {
		b.WriteString("- " + p + "\n")
	}
	b.WriteString("\nOpen drafts, newest first:\n")
	if len(oc.Drafts) == 0 {
		b.WriteString("(none)\n")
	}
	for _, d := range oc.Drafts {
		fmt.Fprintf(&b, "%s, %s, made %s from: %q\n", d.Ref, d.Client, d.CreatedAt.In(jakarta).Format("2006-01-02 15:04"), d.Text)
		for _, l := range d.Lines {
			b.WriteString("    " + l + "\n")
		}
		if d.Question != "" {
			fmt.Fprintf(&b, "    You asked her: %s\n", d.Question)
		}
	}
	b.WriteString("\nRecorded items, newest first:\n")
	if len(oc.Recorded) == 0 {
		b.WriteString("(none)\n")
	}
	for _, it := range oc.Recorded {
		fmt.Fprintf(&b, "%s: %s\n", it.Ref, it.Line)
	}
	b.WriteString("\nHer new messages, oldest first:\n")
	for _, m := range msgs {
		fmt.Fprintf(&b, "[sent %s] %s\n", m.SentAt.In(jakarta).Format("2006-01-02 15:04"), strings.TrimSpace(m.Text))
	}
	var out OwnerTurn
	usage, err := c.structured(ctx, ownerSystem, b.String(), ownerSchema(oc), &out)
	if err != nil {
		return OwnerTurn{}, usage, err
	}
	out.Summary = cleanText(out.Summary)
	out.Reply = cleanText(out.Reply)
	if out.Question != nil {
		q := cleanText(*out.Question)
		out.Question = &q
		if q == "" {
			out.Question = nil
		}
	}
	return out, usage, nil
}

// structured sends one user message and decodes the JSON answer that follows schema.
func (c *Classifier) structured(ctx context.Context, system, user string, schema map[string]any, out any) (Usage, error) {
	params := anthropic.BetaMessageNewParams{
		Model:     anthropic.Model(c.Model),
		MaxTokens: 8000,
		System:    []anthropic.BetaTextBlockParam{{Text: system}},
		Messages:  []anthropic.BetaMessageParam{anthropic.NewBetaUserMessage(anthropic.NewBetaTextBlock(user))},
		OutputConfig: anthropic.BetaOutputConfigParam{
			Effort: "low",
			Format: anthropic.BetaJSONOutputFormatParam{Schema: schema},
		},
	}
	if !strings.Contains(c.Model, "haiku") {
		params.Betas = []anthropic.AnthropicBeta{anthropic.AnthropicBetaServerSideFallback2026_07_01}
		params.Fallbacks = anthropic.BetaFallbacksParamOfDefault()
	}
	start := time.Now()
	resp, err := c.Client.Beta.Messages.New(ctx, params)
	if err != nil {
		return Usage{}, err
	}
	usage := Usage{InputTokens: resp.Usage.InputTokens, OutputTokens: resp.Usage.OutputTokens, Model: string(resp.Model), Duration: time.Since(start)}
	if resp.StopReason == anthropic.BetaStopReasonRefusal {
		return usage, errors.New("model declined to read this message")
	}
	var text string
	for _, blk := range resp.Content {
		if t, ok := blk.AsAny().(anthropic.BetaTextBlock); ok {
			text += t.Text
		}
	}
	if err := json.Unmarshal([]byte(text), out); err != nil {
		return usage, fmt.Errorf("parse output (stop %s): %w", resp.StopReason, err)
	}
	return usage, nil
}

// withEmpty lets an enum string also be "", which a delete uses for fields it leaves out.
func withEmpty(schema any) map[string]any {
	m := schema.(map[string]any)
	vals, ok := m["enum"].([]string)
	if !ok {
		return m
	}
	return map[string]any{"type": "string", "enum": append(append([]string{}, vals...), "")}
}
