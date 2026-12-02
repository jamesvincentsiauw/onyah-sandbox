package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/auth"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/domain"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/whatsapp"
)

type User struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Email string `json:"email"`
}

func (s *Server) login(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := decode(r, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	var u User
	var hash string
	err := s.DB.QueryRow(r.Context(), `SELECT id, name, email, password_hash FROM users WHERE lower(email) = lower($1)`,
		strings.TrimSpace(in.Email)).Scan(&u.ID, &u.Name, &u.Email, &hash)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !auth.CheckPassword(hash, in.Password)) {
		writeErr(w, apiErr(http.StatusUnauthorized, "invalid_credentials", "Email atau password salah"))
		return
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.Sessions.Issue(w, u.ID, s.Now())
	writeJSON(w, http.StatusOK, map[string]User{"user": u})
}

func (s *Server) logout(w http.ResponseWriter, r *http.Request) {
	s.Sessions.Clear(w)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) me(w http.ResponseWriter, r *http.Request) {
	var u User
	err := s.DB.QueryRow(r.Context(), `SELECT id, name, email FROM users WHERE id = $1`, userID(r)).Scan(&u.ID, &u.Name, &u.Email)
	if errors.Is(err, pgx.ErrNoRows) {
		s.Sessions.Clear(w)
		writeErr(w, apiErr(http.StatusUnauthorized, "unauthorized", "Silakan login dulu"))
		return
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]User{"user": u})
}

func (s *Server) settings(ctx context.Context, q querier) (domain.Settings, error) {
	st := domain.DefaultSettings()
	var raw []byte
	err := q.QueryRow(ctx, `SELECT data FROM settings WHERE id = 1`).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return st, nil
	}
	if err != nil {
		return st, err
	}
	return st, json.Unmarshal(raw, &st)
}

func (s *Server) getSettings(w http.ResponseWriter, r *http.Request) {
	st, err := s.settings(r.Context(), s.DB)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (s *Server) putSettings(w http.ResponseWriter, r *http.Request) {
	// Decode over the stored settings so a client that omits a newer field keeps its value.
	st, err := s.settings(r.Context(), s.DB)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if err := decode(r, &st); err != nil {
		s.fail(w, r, err)
		return
	}
	for i, n := range st.OwnerNumbers {
		st.OwnerNumbers[i] = whatsapp.NormalizeNumber(n)
	}
	if err := st.Validate(); err != nil {
		s.fail(w, r, badRequest(err.Error()))
		return
	}
	b, _ := json.Marshal(st)
	if _, err := s.DB.Exec(r.Context(), `INSERT INTO settings (id, data) VALUES (1, $1)
		ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`, b); err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

// changePassword lets a signed-in user set a new password after proving the current one.
func (s *Server) changePassword(w http.ResponseWriter, r *http.Request) {
	var in struct {
		CurrentPassword string `json:"current_password"`
		NewPassword     string `json:"new_password"`
	}
	if err := decode(r, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	ctx := r.Context()
	var hash string
	if err := s.DB.QueryRow(ctx, `SELECT password_hash FROM users WHERE id = $1`, userID(r)).Scan(&hash); err != nil {
		s.fail(w, r, err)
		return
	}
	if !auth.CheckPassword(hash, in.CurrentPassword) {
		writeErr(w, apiErr(http.StatusBadRequest, "wrong_password", "Password lama salah"))
		return
	}
	if in.NewPassword == in.CurrentPassword {
		writeErr(w, badRequest("Password baru harus beda dari yang lama"))
		return
	}
	newHash, err := auth.HashPassword(in.NewPassword)
	if err != nil {
		writeErr(w, badRequest("Password baru minimal 10 karakter"))
		return
	}
	if _, err := s.DB.Exec(ctx, `UPDATE users SET password_hash = $2 WHERE id = $1`, userID(r), newHash); err != nil {
		s.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
