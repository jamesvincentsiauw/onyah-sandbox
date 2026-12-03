package server

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"io"
	"net/http"
	"strings"

	webpush "github.com/SherClockHolmes/webpush-go"

	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/domain"
)

func (s *Server) pushPublicKey(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"key": s.Cfg.VAPIDPublicKey})
}

func (s *Server) pushSubscribe(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Endpoint       string `json:"endpoint"`
		ExpirationTime *int64 `json:"expirationTime"`
		Keys           struct {
			P256dh string `json:"p256dh"`
			Auth   string `json:"auth"`
		} `json:"keys"`
	}
	if err := decode(r, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	if !strings.HasPrefix(in.Endpoint, "https://") || in.Keys.P256dh == "" || in.Keys.Auth == "" {
		s.fail(w, r, badRequest("Data langganan notifikasi tidak lengkap"))
		return
	}
	_, err := s.DB.Exec(r.Context(), `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1, $2, $3, $4)
		ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth`,
		userID(r), in.Endpoint, in.Keys.P256dh, in.Keys.Auth)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type pushMsg struct {
	Title string `json:"title"`
	Body  string `json:"body"`
	URL   string `json:"url"`
}

// sendPush delivers to every subscription (optionally one user's) and drops ones the push service
// reports as gone.
func (s *Server) sendPush(ctx context.Context, onlyUser string, msg pushMsg) (int, error) {
	if s.Cfg.VAPIDPrivateKey == "" {
		return 0, nil
	}
	rows, err := s.DB.Query(ctx, `SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE $1 = '' OR user_id::text = $1`, onlyUser)
	if err != nil {
		return 0, err
	}
	type sub struct{ id, endpoint, p256dh, auth string }
	var subs []sub
	for rows.Next() {
		var x sub
		if err := rows.Scan(&x.id, &x.endpoint, &x.p256dh, &x.auth); err != nil {
			rows.Close()
			return 0, err
		}
		subs = append(subs, x)
	}
	rows.Close()
	payload, _ := json.Marshal(msg)
	subject := s.Cfg.VAPIDSubject
	if subject == "" {
		subject = "mailto:admin@example.invalid"
	}
	sent := 0
	for _, x := range subs {
		resp, err := webpush.SendNotificationWithContext(ctx, payload, &webpush.Subscription{
			Endpoint: x.endpoint, Keys: webpush.Keys{P256dh: x.p256dh, Auth: x.auth},
		}, &webpush.Options{
			Subscriber: subject, VAPIDPublicKey: s.Cfg.VAPIDPublicKey, VAPIDPrivateKey: s.Cfg.VAPIDPrivateKey,
			TTL: 12 * 60 * 60, Urgency: webpush.UrgencyNormal,
		})
		if err != nil {
			s.Log.Warn("push send", "err", err)
			continue
		}
		io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
		switch {
		case resp.StatusCode == http.StatusGone || resp.StatusCode == http.StatusNotFound:
			s.DB.Exec(ctx, `DELETE FROM push_subscriptions WHERE id = $1`, x.id)
		case resp.StatusCode >= 200 && resp.StatusCode < 300:
			sent++
		default:
			s.Log.Warn("push rejected", "status", resp.StatusCode)
		}
	}
	return sent, nil
}

func (s *Server) pushTest(w http.ResponseWriter, r *http.Request) {
	rc, err := s.buildRecap(r.Context())
	if err != nil {
		s.fail(w, r, err)
		return
	}
	title, body := recapText(rc)
	n, err := s.sendPush(r.Context(), userID(r), pushMsg{Title: title + " (tes)", Body: body, URL: "/"})
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]int{"sent": n})
}

// cronDaily classifies quiet chats, then sends the recap push once per business date.
func (s *Server) cronDaily(w http.ResponseWriter, r *http.Request) {
	want := "Bearer " + s.Cfg.CronSecret
	if s.Cfg.CronSecret == "" || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte(want)) != 1 {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	ctx := r.Context()
	s.sweepOwner(ctx)
	processed, err := s.processQuiet(ctx, 50)
	if err != nil {
		s.Log.Error("cron process", "err", err)
	}
	day := domain.Today(s.Now()).Format(dateFmt)
	tag, err := s.DB.Exec(ctx, `INSERT INTO recap_pushes (day) VALUES ($1::date) ON CONFLICT DO NOTHING`, day)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	sent := 0
	if tag.RowsAffected() == 1 {
		rc, err := s.buildRecap(ctx)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		title, body := recapText(rc)
		if sent, err = s.sendPush(ctx, "", pushMsg{Title: title, Body: body, URL: "/"}); err != nil {
			s.Log.Error("cron push", "err", err)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"processed": processed, "day": day, "pushed": sent})
}
