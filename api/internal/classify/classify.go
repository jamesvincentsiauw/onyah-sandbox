package classify

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/anthropics/anthropic-sdk-go/v2"
)

type Image struct {
	Mime  string
	Bytes []byte
}

type Msg struct {
	Direction string // "in" from the customer, "out" from Sonia
	Text      string
	SentAt    time.Time
	Image     *Image
	Note      string // e.g. "[video]" when media was not downloaded
}

type Request struct {
	Messages []Msg
	// Context is plain text about the known customer: open packages, videos left, undelivered jobs with ids.
	Context string
	Today   time.Time
}

type Extracted struct {
	Service               *string `json:"service"`
	Addon                 *string `json:"addon"`
	VideoCount            *int    `json:"video_count"`
	RequestedDeadlineText *string `json:"requested_deadline_text"`
	RequestedDeadlineDate *string `json:"requested_deadline_date"`
	RequestedDeadlineTime *string `json:"requested_deadline_time"`
	PaymentAmount         *int64  `json:"payment_amount"`
	PaymentBank           *string `json:"payment_bank"`
	PaymentDate           *string `json:"payment_date"`
	RevisionNote          *string `json:"revision_note"`
	RefersToJobID         *string `json:"refers_to_job_id"`
	RefersToDraftID       *string `json:"refers_to_draft_id"`
}

type Result struct {
	Kind         string    `json:"kind"`
	Summary      string    `json:"summary"`
	CustomerName *string   `json:"customer_name"`
	Extracted    Extracted `json:"extracted"`
}

type Usage struct {
	InputTokens, OutputTokens int64
	Model                     string
	Duration                  time.Duration
}

type Classifier struct {
	Client anthropic.Client
	Model  string
}

const system = `You read WhatsApp chats between Sonia, who runs a video editing service in Indonesia, and one customer. Classify what the chat asks Sonia to record, and extract fields. You never reply to the customer.

Services: "single" (1 video), "pkg10" (package of 10 videos, valid 1 month), "pkg20" (package of 20 videos, valid 2 months).
Add-ons set the turnaround of one video: "instant" (2 to 4 hours), "same_day", "next_day", "regular" (3 working days).

kind:
- "order": the customer buys a package or asks for a new video to be edited.
- "raw": the customer sends raw footage (video files or Drive/cloud links) for a video.
- "payment": a transfer proof or a statement that they paid.
- "revision": changes requested on a video already edited.
- "cancel": the customer takes back something asked earlier: cancels an order, a video, or says to ignore a previous request ("eh cancel yang terakhir", "gak jadi deh").
- "other": questions, price checks, small talk, anything that needs no record.

Rules:
- Messages marked [Sonia] are Sonia's own replies; use them as evidence (a price she confirms, an order she accepts), not as the customer's request.
- If several things happen, pick the one that needs a record most, in this order: cancel, payment, order, raw, revision, other, and still fill every field you can see.
- Only fill a field when the chat states it. Never guess prices, amounts or dates. Use null otherwise.
- requested_deadline_date and requested_deadline_time: when the customer asks for the video by a specific day or hour, resolve it against today's date in Asia/Jakarta ("nanti malam jam 11" is today 23:00, "besok sore jam 4" is tomorrow 16:00, "Senin" is the coming Monday with no time). Date as YYYY-MM-DD, time as 24-hour HH:MM. Null when the chat gives no day or hour, or when it is too vague ("secepatnya", "kapan aja").
- payment_amount is an integer in rupiah ("500rb" is 500000, "1,5jt" is 1500000). payment_date is YYYY-MM-DD.
- refers_to_job_id: when the chat is about a video listed in the customer context (for example "yang kemarin udah?"), copy that job id; never invent one.
- refers_to_draft_id: when the chat cancels or changes a request that is still an unsaved draft listed in the context, copy that draft id; never invent one. For a cancel, fill refers_to_draft_id or refers_to_job_id when the context lets you tell which one; prefer the most recent matching one when the customer says "yang terakhir".
- summary: one short Indonesian sentence for Sonia saying what to record.`

var schema = map[string]any{
	"type":                 "object",
	"additionalProperties": false,
	"required":             []string{"kind", "summary", "customer_name", "extracted"},
	"properties": map[string]any{
		"kind":          map[string]any{"type": "string", "enum": []string{"order", "raw", "payment", "revision", "cancel", "other"}},
		"summary":       map[string]any{"type": "string"},
		"customer_name": map[string]any{"type": []string{"string", "null"}},
		"extracted": map[string]any{
			"type":                 "object",
			"additionalProperties": false,
			"required": []string{"service", "addon", "video_count", "requested_deadline_text", "requested_deadline_date", "requested_deadline_time", "payment_amount",
				"payment_bank", "payment_date", "revision_note", "refers_to_job_id", "refers_to_draft_id"},
			"properties": map[string]any{
				"service":                 nullableEnum("single", "pkg10", "pkg20"),
				"addon":                   nullableEnum("instant", "same_day", "next_day", "regular"),
				"video_count":             map[string]any{"type": []string{"integer", "null"}},
				"requested_deadline_text": map[string]any{"type": []string{"string", "null"}},
				"requested_deadline_date": map[string]any{"type": []string{"string", "null"}},
				"requested_deadline_time": map[string]any{"type": []string{"string", "null"}},
				"payment_amount":          map[string]any{"type": []string{"integer", "null"}},
				"payment_bank":            map[string]any{"type": []string{"string", "null"}},
				"payment_date":            map[string]any{"type": []string{"string", "null"}},
				"revision_note":           map[string]any{"type": []string{"string", "null"}},
				"refers_to_job_id":        map[string]any{"type": []string{"string", "null"}},
				"refers_to_draft_id":      map[string]any{"type": []string{"string", "null"}},
			},
		},
	},
}

func nullableEnum(values ...string) map[string]any {
	return map[string]any{"anyOf": []any{
		map[string]any{"type": "string", "enum": values},
		map[string]any{"type": "null"},
	}}
}

var supportedImage = map[string]bool{"image/jpeg": true, "image/png": true, "image/gif": true, "image/webp": true}

func (c *Classifier) Classify(ctx context.Context, req Request) (Result, Usage, error) {
	var blocks []anthropic.BetaContentBlockParamUnion
	var transcript strings.Builder
	fmt.Fprintf(&transcript, "Now is %s (Asia/Jakarta).\n\n", req.Today.In(jakarta).Format("Monday 2006-01-02 15:04"))
	if req.Context != "" {
		fmt.Fprintf(&transcript, "Customer context:\n%s\n\n", req.Context)
	}
	transcript.WriteString("Chat, oldest first:\n")
	for _, m := range req.Messages {
		who := "[Customer]"
		if m.Direction == "out" {
			who = "[Sonia]"
		}
		line := strings.TrimSpace(m.Text + " " + m.Note)
		if m.Image != nil {
			line = strings.TrimSpace(line + " [image attached below]")
		}
		stamp := ""
		if !m.SentAt.IsZero() {
			stamp = m.SentAt.In(jakarta).Format("2006-01-02 15:04") + " "
		}
		fmt.Fprintf(&transcript, "%s%s %s\n", stamp, who, line)
	}
	blocks = append(blocks, anthropic.NewBetaTextBlock(transcript.String()))
	for _, m := range req.Messages {
		if m.Image == nil || !supportedImage[m.Image.Mime] {
			continue
		}
		blocks = append(blocks, anthropic.NewBetaImageBlock(anthropic.BetaBase64ImageSourceParam{
			Data:      base64.StdEncoding.EncodeToString(m.Image.Bytes),
			MediaType: anthropic.BetaBase64ImageSourceMediaType(m.Image.Mime),
		}))
	}

	params := anthropic.BetaMessageNewParams{
		Model:     anthropic.Model(c.Model),
		MaxTokens: 8000,
		System:    []anthropic.BetaTextBlockParam{{Text: system}},
		Messages:  []anthropic.BetaMessageParam{anthropic.NewBetaUserMessage(blocks...)},
		OutputConfig: anthropic.BetaOutputConfigParam{
			Effort: "low",
			Format: anthropic.BetaJSONOutputFormatParam{Schema: schema},
		},
	}
	// Server-side refusal fallback exists for the Opus/Sonnet/Fable line, not for Haiku.
	if !strings.Contains(c.Model, "haiku") {
		params.Betas = []anthropic.AnthropicBeta{anthropic.AnthropicBetaServerSideFallback2026_07_01}
		params.Fallbacks = anthropic.BetaFallbacksParamOfDefault()
	}

	start := time.Now()
	resp, err := c.Client.Beta.Messages.New(ctx, params)
	if err != nil {
		return Result{}, Usage{}, err
	}
	usage := Usage{
		InputTokens: resp.Usage.InputTokens, OutputTokens: resp.Usage.OutputTokens,
		Model: string(resp.Model), Duration: time.Since(start),
	}
	if resp.StopReason == anthropic.BetaStopReasonRefusal {
		return Result{}, usage, errors.New("model declined to classify this chat")
	}
	var text string
	for _, b := range resp.Content {
		if t, ok := b.AsAny().(anthropic.BetaTextBlock); ok {
			text += t.Text
		}
	}
	var out Result
	if err := json.Unmarshal([]byte(text), &out); err != nil {
		return Result{}, usage, fmt.Errorf("parse model output (stop %s): %w", resp.StopReason, err)
	}
	// Drop a requested deadline the model wrote in the wrong format instead of passing it on.
	if d := out.Extracted.RequestedDeadlineDate; d != nil {
		if _, err := time.Parse("2006-01-02", *d); err != nil {
			out.Extracted.RequestedDeadlineDate, out.Extracted.RequestedDeadlineTime = nil, nil
		}
	}
	if t := out.Extracted.RequestedDeadlineTime; t != nil {
		if _, err := time.Parse("15:04", *t); err != nil || out.Extracted.RequestedDeadlineDate == nil {
			out.Extracted.RequestedDeadlineTime = nil
		}
	}
	out.Summary = cleanText(out.Summary)
	return out, usage, nil
}

var jakarta = func() *time.Location {
	if l, err := time.LoadLocation("Asia/Jakarta"); err == nil {
		return l
	}
	return time.FixedZone("WIB", 7*60*60)
}()

// cleanText removes zero-width characters, collapses spaces and trims stray quotes or braces
// the model sometimes leaves around a sentence.
func cleanText(v string) string {
	v = strings.Map(func(r rune) rune {
		switch r {
		case '\u200b', '\u200c', '\u200d', '\u2060', '\ufeff':
			return -1
		}
		return r
	}, v)
	v = strings.Join(strings.Fields(v), " ")
	return strings.Trim(v, `"'}`)
}
