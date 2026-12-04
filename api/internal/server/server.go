package server

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/auth"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/classify"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/whatsapp"
)

type Config struct {
	VerifyToken     string
	AppSecret       string
	CronSecret      string
	VAPIDPublicKey  string
	VAPIDPrivateKey string
	VAPIDSubject    string
	AppURL          string
	// InvoiceTemplate is empty unless the WABA has a working payment method: Meta blocks
	// business-initiated templates without one, so invoices then go only inside the 24 hour window.
	InvoiceTemplate string
	TemplateLang    string
}

type Server struct {
	DB         *pgxpool.Pool
	Sessions   *auth.Sessions
	Classifier *classify.Classifier
	WA         *whatsapp.Client
	Send       *whatsapp.Sender
	Cfg        Config
	Now        func() time.Time
	Log        *slog.Logger
}

type ctxKey struct{}

func (s *Server) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	})

	mux.HandleFunc("POST /api/auth/login", s.login)
	mux.HandleFunc("POST /api/auth/logout", s.logout)
	mux.HandleFunc("GET /api/auth/me", s.authed(s.me))
	mux.HandleFunc("POST /api/auth/password", s.authed(s.changePassword))

	mux.HandleFunc("GET /api/settings", s.authed(s.getSettings))
	mux.HandleFunc("PUT /api/settings", s.authed(s.putSettings))

	mux.HandleFunc("GET /api/customers", s.authed(s.listCustomers))
	mux.HandleFunc("POST /api/customers", s.authed(s.createCustomer))
	mux.HandleFunc("GET /api/customers/{id}", s.authed(s.getCustomer))
	mux.HandleFunc("PATCH /api/customers/{id}", s.authed(s.patchCustomer))

	mux.HandleFunc("POST /api/packages", s.authed(s.createPackage))
	mux.HandleFunc("PATCH /api/packages/{id}", s.authed(s.patchPackage))

	mux.HandleFunc("GET /api/jobs", s.authed(s.listJobs))
	mux.HandleFunc("POST /api/jobs", s.authed(s.createJob))
	mux.HandleFunc("PATCH /api/jobs/{id}", s.authed(s.patchJob))
	mux.HandleFunc("DELETE /api/jobs/{id}", s.authed(s.deleteJob))

	mux.HandleFunc("POST /api/payments", s.authed(s.createPayment))
	mux.HandleFunc("DELETE /api/payments/{id}", s.authed(s.deletePayment))

	mux.HandleFunc("GET /api/recap", s.authed(s.recap))

	mux.HandleFunc("POST /api/drafts/paste", s.authed(s.pasteDraft))
	mux.HandleFunc("GET /api/drafts", s.authed(s.listDrafts))
	mux.HandleFunc("POST /api/drafts/{id}/confirm", s.authed(s.confirmDraft))
	mux.HandleFunc("POST /api/drafts/{id}/dismiss", s.authed(s.dismissDraft))

	mux.HandleFunc("POST /api/inbox/process", s.authed(s.processInbox))
	mux.HandleFunc("GET /api/inbox/messages", s.authed(s.inboxMessages))
	mux.HandleFunc("GET /api/inbox/waiting", s.authed(s.inboxWaiting))
	mux.HandleFunc("GET /api/media/{id}", s.authed(s.media))

	mux.HandleFunc("GET /api/push/public-key", s.authed(s.pushPublicKey))
	mux.HandleFunc("POST /api/push/subscribe", s.authed(s.pushSubscribe))
	mux.HandleFunc("POST /api/push/test", s.authed(s.pushTest))

	mux.HandleFunc("GET /api/clients", s.authed(s.listClients))
	mux.HandleFunc("POST /api/clients", s.authed(s.createClient))
	mux.HandleFunc("GET /api/clients/{id}", s.authed(s.getClient))
	mux.HandleFunc("PATCH /api/clients/{id}", s.authed(s.patchClient))
	mux.HandleFunc("PUT /api/clients/{id}/rates", s.authed(s.putRates))
	mux.HandleFunc("POST /api/clients/{id}/entries", s.authed(s.createEntry))
	mux.HandleFunc("POST /api/clients/{id}/daily", s.authed(s.addDaily))
	mux.HandleFunc("DELETE /api/clients/{id}/daily/{date}/{code}", s.authed(s.deleteDaily))
	mux.HandleFunc("POST /api/clients/{id}/invoices", s.authed(s.createInvoice))
	mux.HandleFunc("DELETE /api/client-entries/{id}", s.authed(s.deleteEntry))
	mux.HandleFunc("GET /api/client-invoices/{id}/pdf", s.authed(s.getInvoicePDF))
	mux.HandleFunc("POST /api/client-invoices/{id}/send", s.authed(s.sendInvoice))
	mux.HandleFunc("GET /api/client-notes", s.authed(s.listNotes))
	mux.HandleFunc("POST /api/client-notes/paste", s.authed(s.pasteNote))
	mux.HandleFunc("GET /api/client-notes/{id}", s.authed(s.getNote))
	mux.HandleFunc("PUT /api/client-notes/{id}", s.authed(s.putNote))
	mux.HandleFunc("POST /api/client-notes/{id}/confirm", s.authed(s.confirmNote))
	mux.HandleFunc("POST /api/client-notes/{id}/dismiss", s.authed(s.dismissNote))

	mux.HandleFunc("GET /api/webhooks/whatsapp", s.webhookVerify)
	mux.HandleFunc("POST /api/webhooks/whatsapp", s.webhookReceive)
	mux.HandleFunc("GET /api/cron/daily", s.cronDaily)
	mux.HandleFunc("GET /api/cron/invoices", s.cronInvoices)

	return s.recoverer(mux)
}

func (s *Server) recoverer(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if v := recover(); v != nil {
				s.Log.Error("panic", "path", r.URL.Path, "panic", v)
				writeErr(w, errInternal)
			}
		}()
		next.ServeHTTP(w, r)
	})
}

func (s *Server) authed(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := s.Sessions.UserID(r, s.Now())
		if !ok {
			writeErr(w, apiErr(http.StatusUnauthorized, "unauthorized", "Silakan login dulu"))
			return
		}
		h(w, r.WithContext(context.WithValue(r.Context(), ctxKey{}, id)))
	}
}

func userID(r *http.Request) string {
	id, _ := r.Context().Value(ctxKey{}).(string)
	return id
}

type APIError struct {
	Status  int
	Code    string
	Message string
}

func (e *APIError) Error() string { return e.Code + ": " + e.Message }

func apiErr(status int, code, msg string) *APIError {
	return &APIError{Status: status, Code: code, Message: msg}
}

var (
	errInternal = apiErr(http.StatusInternalServerError, "internal", "Ada error di server, coba lagi")
	errNotFound = apiErr(http.StatusNotFound, "not_found", "Data tidak ditemukan")
)

func badRequest(msg string) *APIError { return apiErr(http.StatusBadRequest, "bad_request", msg) }

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, err *APIError) {
	writeJSON(w, err.Status, map[string]any{"error": map[string]string{"code": err.Code, "message": err.Message}})
}

// fail maps any error to a response, logging the ones that are not expected API errors.
func (s *Server) fail(w http.ResponseWriter, r *http.Request, err error) {
	var ae *APIError
	if errors.As(err, &ae) {
		writeErr(w, ae)
		return
	}
	if errors.Is(err, pgx.ErrNoRows) || isBadUUID(err) {
		writeErr(w, errNotFound)
		return
	}
	s.Log.Error("request failed", "method", r.Method, "path", r.URL.Path, "err", err)
	writeErr(w, errInternal)
}

func decode(r *http.Request, v any) error {
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 25<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return badRequest("Format data tidak valid: " + err.Error())
	}
	return nil
}

// idempotent runs fn in one transaction keyed by the Idempotency-Key header. A repeated key returns
// the stored response; the advisory lock makes a concurrent duplicate wait for the first to finish.
func (s *Server) idempotent(w http.ResponseWriter, r *http.Request, route string, fn func(ctx context.Context, tx pgx.Tx) (int, any, error)) {
	key := r.Header.Get("Idempotency-Key")
	if key == "" || len(key) > 200 {
		writeErr(w, apiErr(http.StatusBadRequest, "idempotency_key_required", "Idempotency-Key wajib diisi"))
		return
	}
	ctx := r.Context()
	tx, err := s.DB.Begin(ctx)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext($1))`, key); err != nil {
		s.fail(w, r, err)
		return
	}
	var status int
	var stored []byte
	var storedRoute string
	err = tx.QueryRow(ctx, `SELECT route, status, body FROM idempotency WHERE key = $1`, key).Scan(&storedRoute, &status, &stored)
	if err == nil {
		if storedRoute != route {
			writeErr(w, apiErr(http.StatusConflict, "idempotency_key_reused", "Idempotency-Key sudah dipakai untuk aksi lain"))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Idempotent-Replay", "true")
		w.WriteHeader(status)
		w.Write(stored)
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		s.fail(w, r, err)
		return
	}
	status, body, err := fn(ctx, tx)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	b, err := json.Marshal(body)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if _, err := tx.Exec(ctx, `INSERT INTO idempotency (key, route, status, body) VALUES ($1, $2, $3, $4)`, key, route, status, b); err != nil {
		s.fail(w, r, err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		s.fail(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	w.Write(b)
}

// querier is satisfied by both the pool and a transaction.
type querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}
