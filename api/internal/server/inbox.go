package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/classify"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/whatsapp"
)

func (s *Server) webhookVerify(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if q.Get("hub.mode") == "subscribe" && s.Cfg.VerifyToken != "" && q.Get("hub.verify_token") == s.Cfg.VerifyToken {
		w.Header().Set("Content-Type", "text/plain")
		io.WriteString(w, q.Get("hub.challenge"))
		return
	}
	w.WriteHeader(http.StatusForbidden)
}

// webhookReceive only stores messages and answers fast. Meta redelivers on any non-2xx, and the
// unique wamid makes a redelivery a no-op.
func (s *Server) webhookReceive(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(io.LimitReader(r.Body, 2<<20))
	if err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	if !whatsapp.VerifySignature(s.Cfg.AppSecret, body, r.Header.Get("X-Hub-Signature-256")) {
		s.Log.Warn("webhook signature rejected")
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	msgs, err := whatsapp.Parse(body)
	if err != nil {
		s.Log.Error("webhook parse", "err", err)
		w.WriteHeader(http.StatusOK)
		return
	}
	ctx := r.Context()
	st, err := s.settings(ctx, s.DB)
	if err != nil {
		s.Log.Error("webhook settings", "err", err)
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	var owner []whatsapp.Message
	for _, m := range msgs {
		tag, err := s.DB.Exec(ctx, `INSERT INTO wa_messages (wamid, wa_number, contact_name, direction, kind, body,
			wa_media_id, media_mime, sent_at, raw) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
			ON CONFLICT (wamid) DO NOTHING`,
			m.WAMID, m.Number, m.ContactName, m.Direction, m.Kind, m.Body, emptyNil(&m.MediaID), emptyNil(&m.MediaMime), m.SentAt, m.Raw)
		if err != nil {
			s.Log.Error("store webhook message", "wamid", m.WAMID, "err", err)
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		// A redelivered message is already stored and was handled the first time.
		if st.IsOwner(m.Number) && tag.RowsAffected() == 1 {
			owner = append(owner, m)
		}
	}
	if len(owner) > 0 && s.Send != nil {
		// Vercel can freeze the function once the response is sent, so Sonia's note is read and
		// answered before replying to Meta. A slow reply only makes Meta redeliver, which is a no-op.
		work, cancel := context.WithTimeout(context.WithoutCancel(ctx), 60*time.Second)
		defer cancel()
		s.handleOwner(work, owner)
	}
	w.WriteHeader(http.StatusOK)
}

// processQuiet classifies chats that went quiet. Each number is handled in its own transaction with
// SKIP LOCKED, so two runs at once never classify the same messages twice.
func (s *Server) processQuiet(ctx context.Context, limit int) (int, error) {
	return s.processPending(ctx, limit, false, "")
}

// processPending reads unread chats into drafts. force skips the quiet window (Sonia tapped
// "Baca sekarang"); number limits it to one chat.
func (s *Server) processPending(ctx context.Context, limit int, force bool, number string) (int, error) {
	st, err := s.settings(ctx, s.DB)
	if err != nil {
		return 0, err
	}
	cutoff := s.Now().Add(-time.Duration(st.QuietMinutes) * time.Minute)
	if force {
		cutoff = s.Now().Add(time.Minute)
	}
	// Sonia's own numbers carry notes for monthly clients, never customer orders.
	rows, err := s.DB.Query(ctx, `SELECT wa_number FROM wa_messages WHERE burst_id IS NULL AND ($3 = '' OR wa_number = $3)
		AND NOT (wa_number = ANY($4)) GROUP BY wa_number HAVING max(sent_at) < $1 ORDER BY min(sent_at) LIMIT $2`,
		cutoff, limit, number, st.OwnerNumbers)
	if err != nil {
		return 0, err
	}
	numbers, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return 0, err
	}
	done := 0
	for _, n := range numbers {
		if err := s.processNumber(ctx, n); err != nil {
			if errors.Is(err, errNoBurst) {
				continue
			}
			s.Log.Error("process burst", "number", n, "err", err)
			continue
		}
		done++
	}
	return done, nil
}

type burstMsg struct {
	id, direction, kind, body, contact string
	waMedia, mime, mediaID             *string
	sentAt                             time.Time
}

func (s *Server) processNumber(ctx context.Context, number string) error {
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	rows, err := tx.Query(ctx, `SELECT id, direction, kind, body, contact_name, wa_media_id, media_mime, media_id, sent_at
		FROM wa_messages WHERE wa_number = $1 AND burst_id IS NULL ORDER BY sent_at FOR UPDATE SKIP LOCKED`, number)
	if err != nil {
		return err
	}
	var burst []burstMsg
	for rows.Next() {
		var m burstMsg
		if err := rows.Scan(&m.id, &m.direction, &m.kind, &m.body, &m.contact, &m.waMedia, &m.mime, &m.mediaID, &m.sentAt); err != nil {
			rows.Close()
			return err
		}
		burst = append(burst, m)
	}
	rows.Close()
	if len(burst) == 0 {
		return errNoBurst
	}

	var earlier []classify.Msg
	erows, err := tx.Query(ctx, `SELECT direction, body, kind, sent_at FROM wa_messages
		WHERE wa_number = $1 AND burst_id IS NOT NULL AND sent_at > $2 ORDER BY sent_at DESC LIMIT 10`,
		number, burst[0].sentAt.Add(-48*time.Hour))
	if err != nil {
		return err
	}
	for erows.Next() {
		var m classify.Msg
		var kind string
		if err := erows.Scan(&m.Direction, &m.Text, &kind, &m.SentAt); err != nil {
			erows.Close()
			return err
		}
		m.Note = "(earlier, already handled)"
		if kind != "text" {
			m.Note = fmt.Sprintf("[%s] (earlier, already handled)", kind)
		}
		earlier = append([]classify.Msg{m}, earlier...)
	}
	erows.Close()

	var msgs []classify.Msg
	mediaIDs, hashes := []string{}, []string{}
	contact := ""
	for _, m := range burst {
		if m.contact != "" {
			contact = m.contact
		}
		cm := classify.Msg{Direction: m.direction, Text: m.body, SentAt: m.sentAt}
		if m.waMedia != nil {
			if m.kind == "image" {
				id, hash, img, err := s.ensureImage(ctx, tx, m)
				if err != nil {
					s.Log.Warn("image download failed", "message", m.id, "err", err)
					cm.Note = "[image could not be downloaded]"
				} else {
					mediaIDs, hashes = append(mediaIDs, id), append(hashes, hash)
					cm.Image = img
				}
			} else {
				cm.Note = "[" + m.kind + "]"
			}
		}
		msgs = append(msgs, cm)
	}

	var customerID string
	err = tx.QueryRow(ctx, `SELECT id FROM customers WHERE wa_number = $1`, number).Scan(&customerID)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	cctx, err := s.customerContext(ctx, tx, customerID, number)
	if err != nil {
		return err
	}
	res, _, err := s.Classifier.Classify(ctx, classify.Request{Messages: append(earlier, msgs...), Context: cctx, Today: s.Now()})
	if err != nil {
		return err
	}

	var burstID string
	if err := tx.QueryRow(ctx, `SELECT gen_random_uuid()::text`).Scan(&burstID); err != nil {
		return err
	}
	ids := make([]string, len(burst))
	for i, m := range burst {
		ids[i] = m.id
	}
	if _, err := tx.Exec(ctx, `UPDATE wa_messages SET burst_id = $1 WHERE id = ANY($2)`, burstID, ids); err != nil {
		return err
	}
	if res.Kind != "other" {
		name := res.CustomerName
		if name == nil && contact != "" {
			name = &contact
		}
		if err := s.sanitizeRefs(ctx, tx, &res.Extracted, res.Kind, customerID, number, ""); err != nil {
			return err
		}
		hint, err := duplicateHint(ctx, tx, res.Kind, customerID, number, hashes, "")
		if err != nil {
			return err
		}
		ext, _ := json.Marshal(res.Extracted)
		if _, err := tx.Exec(ctx, `INSERT INTO drafts (source, burst_key, kind, summary, customer_id, customer_name, wa_number,
			extracted, duplicate_hint, media_ids, model) VALUES ('whatsapp', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
			ON CONFLICT (burst_key) DO NOTHING`,
			burstID, res.Kind, res.Summary, emptyNil(&customerID), name, number, ext, hint, mediaIDs, s.Classifier.Model); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

// ensureImage returns the stored copy of a WhatsApp image, downloading it the first time.
func (s *Server) ensureImage(ctx context.Context, tx pgx.Tx, m burstMsg) (string, string, *classify.Image, error) {
	if m.mediaID != nil {
		var mime, hash string
		var b []byte
		if err := tx.QueryRow(ctx, `SELECT mime, sha256, bytes FROM media WHERE id = $1`, *m.mediaID).Scan(&mime, &hash, &b); err != nil {
			return "", "", nil, err
		}
		return *m.mediaID, hash, &classify.Image{Mime: mime, Bytes: b}, nil
	}
	if s.WA == nil || s.WA.Token == "" {
		return "", "", nil, errors.New("WHATSAPP_ACCESS_TOKEN not set")
	}
	b, mime, err := s.WA.DownloadImage(ctx, *m.waMedia)
	if err != nil {
		return "", "", nil, err
	}
	id, hash, err := storeMedia(ctx, tx, mime, b)
	if err != nil {
		return "", "", nil, err
	}
	if _, err := tx.Exec(ctx, `UPDATE wa_messages SET media_id = $2 WHERE id = $1`, m.id, id); err != nil {
		return "", "", nil, err
	}
	return id, hash, &classify.Image{Mime: mime, Bytes: b}, nil
}

func (s *Server) processInbox(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	n, err := s.processPending(r.Context(), 10, q.Get("now") == "1", q.Get("number"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"processed": n})
}

func (s *Server) inboxMessages(w http.ResponseWriter, r *http.Request) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	ctx := r.Context()
	st, err := s.settings(ctx, s.DB)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	rows, err := s.DB.Query(ctx, `SELECT m.wa_number, c.id, COALESCE(c.name, (SELECT contact_name FROM wa_messages x
		WHERE x.wa_number = m.wa_number AND contact_name <> '' ORDER BY sent_at DESC LIMIT 1), '')
		FROM wa_messages m LEFT JOIN customers c ON c.wa_number = m.wa_number
		WHERE NOT (m.wa_number = ANY($1))
		GROUP BY m.wa_number, c.id, c.name ORDER BY max(m.sent_at) DESC LIMIT 30`, st.OwnerNumbers)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	type convo struct {
		Customer struct {
			ID       *string `json:"id"`
			Name     string  `json:"name"`
			WANumber string  `json:"wa_number"`
		} `json:"customer"`
		Messages []Message `json:"messages"`
	}
	var out []convo
	for rows.Next() {
		var c convo
		if err := rows.Scan(&c.Customer.WANumber, &c.Customer.ID, &c.Customer.Name); err != nil {
			rows.Close()
			s.fail(w, r, err)
			return
		}
		out = append(out, c)
	}
	rows.Close()
	per := max(limit/max(len(out), 1), 10)
	for i := range out {
		msgs, err := s.messages(ctx, s.DB, `WHERE wa_number = $1 ORDER BY sent_at DESC LIMIT $2`, out[i].Customer.WANumber, per)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		for a, b := 0, len(msgs)-1; a < b; a, b = a+1, b-1 {
			msgs[a], msgs[b] = msgs[b], msgs[a]
		}
		out[i].Messages = msgs
	}
	if out == nil {
		out = []convo{}
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) media(w http.ResponseWriter, r *http.Request) {
	var mime string
	var b []byte
	if err := s.DB.QueryRow(r.Context(), `SELECT mime, bytes FROM media WHERE id = $1`, r.PathValue("id")).Scan(&mime, &b); err != nil {
		s.fail(w, r, err)
		return
	}
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Cache-Control", "private, max-age=86400")
	w.Write(b)
}

// inboxWaiting lists chats with messages not yet read into a draft, and when each one will be read.
func (s *Server) inboxWaiting(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	st, err := s.settings(ctx, s.DB)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	quiet := time.Duration(st.QuietMinutes) * time.Minute
	rows, err := s.DB.Query(ctx, `SELECT m.wa_number, c.id, COALESCE(c.name, NULLIF(max(m.contact_name), ''), ''),
		count(*)::int, max(m.sent_at)
		FROM wa_messages m LEFT JOIN customers c ON c.wa_number = m.wa_number
		WHERE m.burst_id IS NULL AND NOT (m.wa_number = ANY($1)) GROUP BY m.wa_number, c.id, c.name ORDER BY max(m.sent_at)`, st.OwnerNumbers)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	defer rows.Close()
	type waiting struct {
		WANumber   string    `json:"wa_number"`
		CustomerID *string   `json:"customer_id"`
		Name       string    `json:"name"`
		Messages   int       `json:"messages"`
		LastAt     time.Time `json:"last_at"`
		ReadyAt    time.Time `json:"ready_at"`
	}
	out := []waiting{}
	for rows.Next() {
		var x waiting
		if err := rows.Scan(&x.WANumber, &x.CustomerID, &x.Name, &x.Messages, &x.LastAt); err != nil {
			s.fail(w, r, err)
			return
		}
		x.ReadyAt = x.LastAt.Add(quiet)
		out = append(out, x)
	}
	if err := rows.Err(); err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}
