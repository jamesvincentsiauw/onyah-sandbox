package whatsapp

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"strconv"
	"strings"
	"time"
)

// GraphBase is the Graph API root; local tests point it at a fake server.
var GraphBase = "https://graph.facebook.com"

// maxImageBytes keeps screenshots in Postgres small; videos are never downloaded.
const maxImageBytes = 5 << 20

// VerifySignature checks Meta's X-Hub-Signature-256 header against the raw request body.
func VerifySignature(appSecret string, body []byte, header string) bool {
	sig, ok := strings.CutPrefix(header, "sha256=")
	if !ok || appSecret == "" {
		return false
	}
	want, err := hex.DecodeString(sig)
	if err != nil {
		return false
	}
	m := hmac.New(sha256.New, []byte(appSecret))
	m.Write(body)
	return hmac.Equal(m.Sum(nil), want)
}

type Message struct {
	WAMID       string
	Number      string // the customer's number, digits only
	ContactName string
	Direction   string // "in" from the customer, "out" sent by Sonia from the WA Business app
	Kind        string
	Body        string
	MediaID     string
	MediaMime   string
	SentAt      time.Time
	Raw         json.RawMessage
	// ButtonID is set when the message is a tap on one of our reply buttons.
	ButtonID  string
	Forwarded bool
}

type payload struct {
	Entry []struct {
		Changes []struct {
			Field string          `json:"field"`
			Value json.RawMessage `json:"value"`
		} `json:"changes"`
	} `json:"entry"`
}

type rawMessage struct {
	ID        string `json:"id"`
	From      string `json:"from"`
	To        string `json:"to"`
	Timestamp string `json:"timestamp"`
	Type      string `json:"type"`
	Text      *struct {
		Body string `json:"body"`
	} `json:"text"`
	Image    *mediaPart `json:"image"`
	Video    *mediaPart `json:"video"`
	Document *mediaPart `json:"document"`
	Audio    *mediaPart `json:"audio"`
	Sticker  *mediaPart `json:"sticker"`
	Button   *struct {
		Text string `json:"text"`
	} `json:"button"`
	Interactive *struct {
		Type        string `json:"type"`
		ButtonReply *struct {
			ID    string `json:"id"`
			Title string `json:"title"`
		} `json:"button_reply"`
		ListReply *struct {
			ID    string `json:"id"`
			Title string `json:"title"`
		} `json:"list_reply"`
	} `json:"interactive"`
	Context *struct {
		Forwarded bool `json:"forwarded"`
	} `json:"context"`
}

type mediaPart struct {
	ID       string `json:"id"`
	MimeType string `json:"mime_type"`
	Caption  string `json:"caption"`
	Filename string `json:"filename"`
}

type messagesValue struct {
	Contacts []struct {
		WaID    string `json:"wa_id"`
		Profile struct {
			Name string `json:"name"`
		} `json:"profile"`
	} `json:"contacts"`
	Messages      []json.RawMessage `json:"messages"`
	MessageEchoes []json.RawMessage `json:"message_echoes"`
}

// Parse extracts customer messages ("messages" field) and Sonia's own replies from the WA Business
// app ("smb_message_echoes", sent only for coexistence numbers). Status updates are ignored.
func Parse(body []byte) ([]Message, error) {
	var p payload
	if err := json.Unmarshal(body, &p); err != nil {
		return nil, err
	}
	var out []Message
	for _, e := range p.Entry {
		for _, c := range e.Changes {
			if c.Field != "messages" && c.Field != "smb_message_echoes" {
				continue
			}
			var v messagesValue
			if err := json.Unmarshal(c.Value, &v); err != nil {
				return nil, err
			}
			names := map[string]string{}
			for _, ct := range v.Contacts {
				names[ct.WaID] = ct.Profile.Name
			}
			for _, raw := range v.Messages {
				if m, ok := convert(raw, "in", names); ok {
					out = append(out, m)
				}
			}
			for _, raw := range v.MessageEchoes {
				if m, ok := convert(raw, "out", names); ok {
					out = append(out, m)
				}
			}
		}
	}
	return out, nil
}

func convert(raw json.RawMessage, direction string, names map[string]string) (Message, bool) {
	var r rawMessage
	if err := json.Unmarshal(raw, &r); err != nil || r.ID == "" {
		return Message{}, false
	}
	number := r.From
	if direction == "out" {
		number = r.To
	}
	secs, _ := strconv.ParseInt(r.Timestamp, 10, 64)
	sent := time.Unix(secs, 0)
	if secs == 0 {
		sent = time.Now()
	}
	m := Message{
		WAMID: r.ID, Number: digits(number), ContactName: names[number],
		Direction: direction, Kind: r.Type, SentAt: sent, Raw: raw,
	}
	var media *mediaPart
	switch r.Type {
	case "text":
		if r.Text != nil {
			m.Body = r.Text.Body
		}
	case "image":
		media = r.Image
	case "video":
		media = r.Video
	case "document":
		media = r.Document
	case "audio":
		media = r.Audio
	case "sticker":
		media = r.Sticker
	case "button":
		if r.Button != nil {
			m.Body = r.Button.Text
		}
	case "interactive":
		if r.Interactive != nil && r.Interactive.ButtonReply != nil {
			m.ButtonID = r.Interactive.ButtonReply.ID
			m.Body = r.Interactive.ButtonReply.Title
		}
		if r.Interactive != nil && r.Interactive.ListReply != nil {
			m.ButtonID = r.Interactive.ListReply.ID
			m.Body = r.Interactive.ListReply.Title
		}
	}
	m.Forwarded = r.Context != nil && r.Context.Forwarded
	if media != nil {
		m.MediaID, m.MediaMime = media.ID, media.MimeType
		m.Body = strings.TrimSpace(media.Caption + " " + media.Filename)
	}
	return m, true
}

func digits(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// NormalizeNumber turns local formats like 0812-xxx or +62 812 into 62812xxx, matching wa_id.
func NormalizeNumber(s string) string {
	d := digits(s)
	if strings.HasPrefix(d, "0") {
		d = "62" + d[1:]
	}
	return d
}

type Client struct {
	Token string
	HTTP  *http.Client
}

// DownloadImage fetches an image by media ID. Media URLs from Meta expire, so callers store the bytes.
func (c *Client) DownloadImage(ctx context.Context, mediaID string) ([]byte, string, error) {
	var meta struct {
		URL      string `json:"url"`
		MimeType string `json:"mime_type"`
		FileSize int64  `json:"file_size"`
	}
	if err := c.getJSON(ctx, GraphBase+"/"+mediaID, &meta); err != nil {
		return nil, "", err
	}
	if meta.FileSize > maxImageBytes {
		return nil, "", fmt.Errorf("media %s is %d bytes, over the limit", mediaID, meta.FileSize)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, meta.URL, nil)
	if err != nil {
		return nil, "", err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, "", fmt.Errorf("media download status %d", resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, maxImageBytes+1))
	if err != nil {
		return nil, "", err
	}
	if len(b) > maxImageBytes {
		return nil, "", fmt.Errorf("media %s over the limit", mediaID)
	}
	return b, meta.MimeType, nil
}

func (c *Client) getJSON(ctx context.Context, url string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("graph %s: status %d: %s", url, resp.StatusCode, b)
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

// Sender sends messages from the business number. Free-form messages only reach a number that wrote
// to the business in the last 24 hours; outside that window Meta rejects them (error 131047).
type Sender struct {
	Client
	PhoneNumberID string
}

type Button struct {
	ID    string
	Title string // max 20 characters
}

var ErrWindowClosed = fmt.Errorf("whatsapp: 24 hour window closed")

func (s *Sender) send(ctx context.Context, payload map[string]any) (string, error) {
	payload["messaging_product"] = "whatsapp"
	b, _ := json.Marshal(payload)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, GraphBase+"/"+s.PhoneNumberID+"/messages", bytes.NewReader(b))
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+s.Token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := s.HTTP.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	var out struct {
		Messages []struct {
			ID string `json:"id"`
		} `json:"messages"`
		Error *struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	json.NewDecoder(io.LimitReader(resp.Body, 1<<16)).Decode(&out)
	if out.Error != nil {
		if out.Error.Code == 131047 {
			return "", ErrWindowClosed
		}
		return "", fmt.Errorf("whatsapp send: %d %s", out.Error.Code, out.Error.Message)
	}
	if resp.StatusCode != http.StatusOK || len(out.Messages) == 0 {
		return "", fmt.Errorf("whatsapp send: status %d", resp.StatusCode)
	}
	return out.Messages[0].ID, nil
}

func (s *Sender) SendText(ctx context.Context, to, body string) (string, error) {
	return s.send(ctx, map[string]any{"to": to, "type": "text", "text": map[string]any{"body": body}})
}

// SendButtons sends up to three reply buttons under a text body (max 1024 characters).
func (s *Sender) SendButtons(ctx context.Context, to, body string, buttons []Button) (string, error) {
	var bs []map[string]any
	for _, b := range buttons {
		bs = append(bs, map[string]any{"type": "reply", "reply": map[string]any{"id": b.ID, "title": clip(b.Title, 20)}})
	}
	if len(body) > 1024 {
		body = body[:1000] + "..."
	}
	return s.send(ctx, map[string]any{"to": to, "type": "interactive", "interactive": map[string]any{
		"type": "button", "body": map[string]any{"text": body}, "action": map[string]any{"buttons": bs},
	}})
}

type ListRow struct {
	ID          string
	Title       string // max 24 characters
	Description string // max 72 characters
}

// SendList sends a list message: one button that opens up to 10 rows.
func (s *Sender) SendList(ctx context.Context, to, body, button string, rows []ListRow) (string, error) {
	var rs []map[string]any
	for _, r := range rows {
		row := map[string]any{"id": r.ID, "title": clip(r.Title, 24)}
		if r.Description != "" {
			row["description"] = clip(r.Description, 72)
		}
		rs = append(rs, row)
	}
	return s.send(ctx, map[string]any{"to": to, "type": "interactive", "interactive": map[string]any{
		"type": "list", "body": map[string]any{"text": body},
		"action": map[string]any{"button": clip(button, 20), "sections": []map[string]any{{"title": "Item", "rows": rs}}},
	}})
}

func clip(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n-1]) + "."
}

// SendLink sends a text with one button that opens a URL.
func (s *Sender) SendLink(ctx context.Context, to, body, label, url string) (string, error) {
	return s.send(ctx, map[string]any{"to": to, "type": "interactive", "interactive": map[string]any{
		"type": "cta_url", "body": map[string]any{"text": body},
		"action": map[string]any{"name": "cta_url", "parameters": map[string]any{"display_text": label, "url": url}},
	}})
}

// SendDocument uploads a file and sends it as a document message.
func (s *Sender) SendDocument(ctx context.Context, to string, data []byte, mime, filename, caption string) (string, error) {
	id, err := s.upload(ctx, data, mime, filename)
	if err != nil {
		return "", err
	}
	return s.send(ctx, map[string]any{"to": to, "type": "document", "document": map[string]any{
		"id": id, "filename": filename, "caption": caption,
	}})
}

// SendTemplateDocument sends an approved template whose header is a document. Templates reach a
// number at any time, outside the 24 hour window.
func (s *Sender) SendTemplateDocument(ctx context.Context, to, name, lang string, data []byte, filename string, body []string) (string, error) {
	id, err := s.upload(ctx, data, "application/pdf", filename)
	if err != nil {
		return "", err
	}
	var params []map[string]any
	for _, v := range body {
		params = append(params, map[string]any{"type": "text", "text": v})
	}
	return s.send(ctx, map[string]any{"to": to, "type": "template", "template": map[string]any{
		"name": name, "language": map[string]any{"code": lang},
		"components": []map[string]any{
			{"type": "header", "parameters": []map[string]any{{"type": "document", "document": map[string]any{"id": id, "filename": filename}}}},
			{"type": "body", "parameters": params},
		},
	}})
}

func (s *Sender) upload(ctx context.Context, data []byte, mime, filename string) (string, error) {
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	w.WriteField("messaging_product", "whatsapp")
	h := textproto.MIMEHeader{}
	h.Set("Content-Disposition", fmt.Sprintf(`form-data; name="file"; filename="%s"`, filename))
	h.Set("Content-Type", mime)
	part, err := w.CreatePart(h)
	if err != nil {
		return "", err
	}
	part.Write(data)
	w.Close()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, GraphBase+"/"+s.PhoneNumberID+"/media", &buf)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+s.Token)
	req.Header.Set("Content-Type", w.FormDataContentType())
	resp, err := s.HTTP.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	var up struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&up); err != nil || up.ID == "" {
		return "", fmt.Errorf("whatsapp media upload: status %d", resp.StatusCode)
	}
	return up.ID, nil
}
