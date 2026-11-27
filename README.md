# Onyah Sandbox

Order, payment and deadline tracker for a small video editing service that sells through WhatsApp.
It keeps one record per order and payment, puts every video deadline on a calendar, and turns incoming
WhatsApp chats into drafts that the owner confirms with one tap. It never replies to customers.

- `api/`: Go API (net/http, pgx, Postgres), runs as a Go server on Vercel Functions.
- `web/`: Vite + React + TypeScript PWA, installable on iPhone, with web push for the daily recap.
- `docs/API.md`: the contract both sides follow.

## How a chat becomes a record

1. Meta sends each WhatsApp message to `POST /api/webhooks/whatsapp`. The API checks the
   `X-Hub-Signature-256` header and stores the message. The unique WhatsApp message id makes a redelivery a no-op.
2. Once a chat has been quiet for 3 minutes, its messages form one burst. Bursts are classified when the
   inbox opens and by the daily cron, in a transaction with `FOR UPDATE SKIP LOCKED`, so two runs never
   classify the same messages.
3. Claude reads the burst (text and transfer screenshots) with structured output and returns a kind
   (order, raw footage, payment, revision, other) plus extracted fields. "Other" stays in the inbox.
4. The owner confirms or edits the draft. The confirm writes the customer, package, jobs and payment in one
   transaction and moves the draft from pending to confirmed, so a double tap returns the first result.

Package quota is never a stored counter: videos used is the count of jobs linked to the package, so a
retried write cannot take a video twice. Every create endpoint takes an `Idempotency-Key`.

## Deadline rules

| Add-on | Deadline from raw footage received |
| --- | --- |
| Instant | + 4 hours (setting) |
| Same day | same date if a working day and by 12:00, else next working day |
| Next day | next working day |
| Regular | 3 working days |

Weekends do not count. A manual date on the job overrides the rule. Tests: `api/internal/domain/domain_test.go`.

## Run locally

```sh
cp api/.env.example api/.env        # fill in the values
cp web/.env.example web/.env.local
cd api && go run ./cmd/migrate && go run ./cmd/admin -name Sonia -email sonia@example.com
go run ./cmd/api                    # :8080
cd ../web && npm install && npm run dev   # :5173, proxies /api to :8080
```

`go test ./...` runs the unit tests. `go run ./cmd/compare` runs the chats in `api/testdata/chats`
through two Claude models and prints what each extracted, with tokens and cost.

## Deploy

Two Vercel projects: `api/` (framework `go`, daily cron in `api/vercel.json`) and `web/` (Vite, rewrites
`/api/*` to the API so the session cookie stays same-origin). Postgres comes from Neon on the Vercel Marketplace.
