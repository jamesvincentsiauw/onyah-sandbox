package main

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/anthropics/anthropic-sdk-go/v2"

	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/auth"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/classify"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/config"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/db"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/server"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/whatsapp"
)

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	config.LoadDotEnv(".env")

	pool, err := db.Open(context.Background(), config.Must("DATABASE_URL"))
	if err != nil {
		log.Error("database", "err", err)
		os.Exit(1)
	}
	// Vercel sets VERCEL=1; locally the cookie must work over plain http.
	sessions, err := auth.NewSessions(config.Must("SESSION_SECRET"), os.Getenv("VERCEL") == "1")
	if err != nil {
		log.Error("sessions", "err", err)
		os.Exit(1)
	}
	model := os.Getenv("CLAUDE_MODEL")
	if model == "" {
		model = "claude-opus-5-5"
	}
	if v := os.Getenv("WHATSAPP_GRAPH_BASE"); v != "" {
		whatsapp.GraphBase = v
	}
	waClient := &whatsapp.Client{Token: os.Getenv("WHATSAPP_ACCESS_TOKEN"), HTTP: &http.Client{Timeout: 30 * time.Second}}
	appURL := os.Getenv("APP_URL")
	if appURL == "" {
		appURL = "https://onyah-sandbox.vercel.app"
	}
	srv := &server.Server{
		DB:         pool,
		Sessions:   sessions,
		Classifier: &classify.Classifier{Client: anthropic.NewClient(), Model: model},
		WA:         waClient,
		Send:       &whatsapp.Sender{Client: *waClient, PhoneNumberID: os.Getenv("WHATSAPP_PHONE_NUMBER_ID")},
		Cfg: server.Config{
			VerifyToken:     os.Getenv("WHATSAPP_VERIFY_TOKEN"),
			AppSecret:       os.Getenv("META_APP_SECRET"),
			CronSecret:      os.Getenv("CRON_SECRET"),
			VAPIDPublicKey:  os.Getenv("VAPID_PUBLIC_KEY"),
			VAPIDPrivateKey: os.Getenv("VAPID_PRIVATE_KEY"),
			VAPIDSubject:    os.Getenv("VAPID_SUBJECT"),
			AppURL:          appURL,
			InvoiceTemplate: os.Getenv("WHATSAPP_INVOICE_TEMPLATE"),
			TemplateLang:    envOr("WHATSAPP_TEMPLATE_LANG", "id"),
		},
		Now: time.Now,
		Log: log,
	}
	port := strings.TrimSpace(os.Getenv("PORT"))
	if port == "" {
		port = "8080"
	}
	hs := &http.Server{
		Addr:              ":" + port,
		Handler:           srv.Routes(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	log.Info("listening", "port", port, "model", model)
	if err := hs.ListenAndServe(); err != nil {
		log.Error("server", "err", err)
		os.Exit(1)
	}
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}
