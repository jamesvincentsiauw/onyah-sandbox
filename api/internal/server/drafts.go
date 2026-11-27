package server

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/classify"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/domain"
)

type DraftCustomer struct {
	ID       *string `json:"id"`
	Name     *string `json:"name"`
	WANumber *string `json:"wa_number"`
}

type MessageMedia struct {
	ID   *string `json:"id"`
	Mime string  `json:"mime"`
	Kind string  `json:"kind"`
}

type Message struct {
	ID        string        `json:"id"`
	Direction string        `json:"direction"`
	Text      string        `json:"text"`
	SentAt    time.Time     `json:"sent_at"`
	Media     *MessageMedia `json:"media"`
}

type Draft struct {
	ID            string             `json:"id"`
	Source        string             `json:"source"`
	Kind          string             `json:"kind"`
	Status        string             `json:"status"`
	Summary       string             `json:"summary"`
	Customer      DraftCustomer      `json:"customer"`
	Extracted     classify.Extracted `json:"extracted"`
	DuplicateHint *string            `json:"duplicate_hint"`
	Messages      []Message          `json:"messages"`
	Model         string             `json:"model"`
	CreatedAt     time.Time          `json:"created_at"`
	Result        *json.RawMessage   `json:"result,omitempty"`
	// CancelledBy is set on a pending draft that a later pending cancel draft points at.
	CancelledBy *CancelRef `json:"cancelled_by"`
	// CancelTarget is set on a cancel draft: the unsaved draft or the saved video it cancels.
	CancelTarget *CancelTarget `json:"cancel_target"`
}

type CancelRef struct {
	DraftID   string    `json:"draft_id"`
	Summary   string    `json:"summary"`
	CreatedAt time.Time `json:"created_at"`
}

type CancelTarget struct {
	Draft *struct {
		ID      string `json:"id"`
		Kind    string `json:"kind"`
		Status  string `json:"status"`
		Summary string `json:"summary"`
	} `json:"draft"`
	Job *Job `json:"job"`
}

func (s *Server) drafts(ctx context.Context, q querier, where string, args ...any) ([]Draft, error) {
	rows, err := q.Query(ctx, `SELECT d.id, d.source, d.kind, d.status, d.summary, d.customer_id,
		COALESCE(c.name, d.customer_name), COALESCE(c.wa_number, d.wa_number), d.extracted, d.duplicate_hint,
		d.pasted_text, d.media_ids, d.burst_key, d.model, d.created_at, d.result
		FROM drafts d LEFT JOIN customers c ON c.id = d.customer_id `+where, args...)
	if err != nil {
		return nil, err
	}
	type extra struct {
		pasted   *string
		mediaIDs []string
		burst    *string
	}
	out := []Draft{}
	var extras []extra
	for rows.Next() {
		var d Draft
		var e extra
		var ext []byte
		var result []byte
		if err := rows.Scan(&d.ID, &d.Source, &d.Kind, &d.Status, &d.Summary, &d.Customer.ID, &d.Customer.Name,
			&d.Customer.WANumber, &ext, &d.DuplicateHint, &e.pasted, &e.mediaIDs, &e.burst, &d.Model, &d.CreatedAt, &result); err != nil {
			rows.Close()
			return nil, err
		}
		json.Unmarshal(ext, &d.Extracted)
		if result != nil {
			raw := json.RawMessage(result)
			d.Result = &raw
		}
		out = append(out, d)
		extras = append(extras, e)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range out {
		e := extras[i]
		if e.burst != nil {
			msgs, err := s.messages(ctx, q, `WHERE burst_id = $1::uuid ORDER BY sent_at`, *e.burst)
			if err != nil {
				return nil, err
			}
			out[i].Messages = msgs
			continue
		}
		msg := Message{ID: out[i].ID, Direction: "in", Text: deref(e.pasted), SentAt: out[i].CreatedAt}
		out[i].Messages = []Message{msg}
		for _, mid := range e.mediaIDs {
			id := mid
			out[i].Messages = append(out[i].Messages, Message{ID: mid, Direction: "in", SentAt: out[i].CreatedAt,
				Media: &MessageMedia{ID: &id, Mime: "image", Kind: "image"}})
		}
	}
	if err := s.linkCancels(ctx, q, out); err != nil {
		return nil, err
	}
	return out, nil
}

// linkCancels fills both sides of a cancel: the target a cancel draft points at, and a warning on
// a pending draft that a pending cancel draft points at.
func (s *Server) linkCancels(ctx context.Context, q querier, ds []Draft) error {
	for i := range ds {
		d := &ds[i]
		if d.Kind == "cancel" {
			t := &CancelTarget{}
			if id := d.Extracted.RefersToDraftID; id != nil && *id != "" {
				var x struct {
					ID      string `json:"id"`
					Kind    string `json:"kind"`
					Status  string `json:"status"`
					Summary string `json:"summary"`
				}
				err := q.QueryRow(ctx, `SELECT id, kind, status, summary FROM drafts WHERE id::text = $1`, *id).Scan(&x.ID, &x.Kind, &x.Status, &x.Summary)
				if err == nil {
					t.Draft = &x
				} else if !errors.Is(err, pgx.ErrNoRows) {
					return err
				}
			}
			if id := d.Extracted.RefersToJobID; id != nil && *id != "" {
				js, err := s.jobs(ctx, q, `WHERE j.id::text = $1`, *id)
				if err != nil {
					return err
				}
				if len(js) == 1 {
					t.Job = &js[0]
				}
			}
			if t.Draft != nil || t.Job != nil {
				d.CancelTarget = t
			}
			continue
		}
		if d.Status != "pending" {
			continue
		}
		var c CancelRef
		err := q.QueryRow(ctx, `SELECT id, summary, created_at FROM drafts WHERE kind = 'cancel' AND status = 'pending'
			AND extracted->>'refers_to_draft_id' = $1 ORDER BY created_at DESC LIMIT 1`, d.ID).Scan(&c.DraftID, &c.Summary, &c.CreatedAt)
		if err == nil {
			d.CancelledBy = &c
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
	}
	return nil
}

// sanitizeRefs drops ids the model returned that do not belong to this customer or chat, and for a
// cancel with no target falls back to the newest unsaved order or raw draft from the same chat.
func (s *Server) sanitizeRefs(ctx context.Context, q querier, ex *classify.Extracted, kind, customerID, number, selfID string) error {
	if id := ex.RefersToJobID; id != nil {
		var ok bool
		err := q.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM jobs WHERE id::text = $1 AND customer_id::text = $2)`, *id, customerID).Scan(&ok)
		if err != nil {
			return err
		}
		if !ok {
			ex.RefersToJobID = nil
		}
	}
	if id := ex.RefersToDraftID; id != nil {
		var ok bool
		err := q.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM drafts WHERE id::text = $1 AND id::text <> $4 AND status = 'pending'
			AND (($2 <> '' AND customer_id::text = $2) OR ($3 <> '' AND wa_number = $3)))`, *id, customerID, number, selfID).Scan(&ok)
		if err != nil {
			return err
		}
		if !ok {
			ex.RefersToDraftID = nil
		}
	}
	if kind == "cancel" && ex.RefersToDraftID == nil && ex.RefersToJobID == nil && (customerID != "" || number != "") {
		var id string
		err := q.QueryRow(ctx, `SELECT id FROM drafts WHERE status = 'pending' AND kind IN ('order', 'raw') AND id::text <> $3
			AND (($1 <> '' AND customer_id::text = $1) OR ($2 <> '' AND wa_number = $2)) ORDER BY created_at DESC LIMIT 1`,
			customerID, number, selfID).Scan(&id)
		if err == nil {
			ex.RefersToDraftID = &id
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
	}
	return nil
}

func (s *Server) messages(ctx context.Context, q querier, where string, args ...any) ([]Message, error) {
	rows, err := q.Query(ctx, `SELECT id, direction, kind, body, wa_media_id, media_mime, media_id, sent_at FROM wa_messages `+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Message{}
	for rows.Next() {
		var m Message
		var kind string
		var waMedia, mime, mediaID *string
		if err := rows.Scan(&m.ID, &m.Direction, &kind, &m.Text, &waMedia, &mime, &mediaID, &m.SentAt); err != nil {
			return nil, err
		}
		if waMedia != nil {
			m.Media = &MessageMedia{ID: mediaID, Mime: deref(mime), Kind: kind}
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func (s *Server) oneDraft(ctx context.Context, q querier, id string) (Draft, error) {
	ds, err := s.drafts(ctx, q, `WHERE d.id = $1`, id)
	if err != nil {
		return Draft{}, err
	}
	if len(ds) == 0 {
		return Draft{}, errNotFound
	}
	return ds[0], nil
}

func (s *Server) listDrafts(w http.ResponseWriter, r *http.Request) {
	status := r.URL.Query().Get("status")
	if status == "" {
		status = "pending"
	}
	ds, err := s.drafts(r.Context(), s.DB, `WHERE d.status = $1 ORDER BY d.created_at DESC LIMIT 100`, status)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, ds)
}

// storeMedia keeps one row per image content hash, so the same screenshot sent twice is one media row.
func storeMedia(ctx context.Context, q querier, mime string, b []byte) (string, string, error) {
	sum := sha256.Sum256(b)
	hash := hex.EncodeToString(sum[:])
	var id string
	err := q.QueryRow(ctx, `INSERT INTO media (sha256, mime, bytes) VALUES ($1, $2, $3)
		ON CONFLICT (sha256) DO UPDATE SET sha256 = EXCLUDED.sha256 RETURNING id`, hash, mime, b).Scan(&id)
	return id, hash, err
}

// customerContext lists what the model may refer to: open packages and undelivered jobs with their ids.
func (s *Server) customerContext(ctx context.Context, q querier, customerID, number string) (string, error) {
	var b strings.Builder
	if customerID != "" || number != "" {
		rows, err := q.Query(ctx, `SELECT id, kind, summary, created_at FROM drafts WHERE status = 'pending' AND kind <> 'cancel'
			AND (($1 <> '' AND customer_id::text = $1) OR ($2 <> '' AND wa_number = $2)) ORDER BY created_at DESC LIMIT 5`, customerID, number)
		if err != nil {
			return "", err
		}
		for rows.Next() {
			var id, kind, summary string
			var at time.Time
			if err := rows.Scan(&id, &kind, &summary, &at); err != nil {
				rows.Close()
				return "", err
			}
			fmt.Fprintf(&b, "Unsaved draft id %s (%s, %s): %s\n", id, kind, at.In(domain.Jakarta).Format("2006-01-02 15:04"), summary)
		}
		rows.Close()
	}
	if customerID == "" {
		return b.String(), nil
	}
	c, err := s.oneCustomer(ctx, q, customerID)
	if err != nil {
		return "", err
	}
	fmt.Fprintf(&b, "Known customer: %s.\n", c.Name)
	pkgs, err := s.packages(ctx, q, `WHERE p.customer_id = $1 ORDER BY p.created_at DESC LIMIT 5`, customerID)
	if err != nil {
		return "", err
	}
	for _, p := range pkgs {
		if p.Expired || p.VideosLeft == 0 {
			continue
		}
		fmt.Fprintf(&b, "Open package %s: %d videos left, payment %s.\n", p.Service, p.VideosLeft, p.PaymentStatus)
	}
	jobs, err := s.jobs(ctx, q, `WHERE j.customer_id = $1 AND j.status <> 'delivered' ORDER BY j.created_at DESC LIMIT 10`, customerID)
	if err != nil {
		return "", err
	}
	for _, j := range jobs {
		fmt.Fprintf(&b, "Job id %s: %q, add-on %s, status %s, created %s.\n", j.ID, j.Title, j.Addon, j.Status,
			j.CreatedAt.In(domain.Jakarta).Format("2006-01-02"))
	}
	return b.String(), nil
}

// duplicateHint flags a likely business duplicate: the same customer placing a similar draft recently,
// or the same transfer screenshot already used.
func duplicateHint(ctx context.Context, q querier, kind, customerID, number string, mediaHashes []string, excludeID string) (*string, error) {
	if len(mediaHashes) > 0 {
		var n int
		err := q.QueryRow(ctx, `SELECT count(*) FROM payments x JOIN media m ON m.id = x.media_id WHERE m.sha256 = ANY($1)`, mediaHashes).Scan(&n)
		if err != nil {
			return nil, err
		}
		if n > 0 {
			h := "Gambar ini sudah pernah dicatat sebagai bukti transfer"
			return &h, nil
		}
	}
	if kind != "order" && kind != "payment" {
		return nil, nil
	}
	if customerID == "" && number == "" {
		return nil, nil
	}
	var created *time.Time
	err := q.QueryRow(ctx, `SELECT max(created_at) FROM drafts WHERE kind = $1 AND status <> 'dismissed'
		AND id::text <> $4 AND created_at > now() - interval '2 hours'
		AND (($2 <> '' AND customer_id::text = $2) OR ($3 <> '' AND wa_number = $3))`, kind, customerID, number, excludeID).Scan(&created)
	if err != nil || created == nil {
		return nil, err
	}
	label := "Order"
	if kind == "payment" {
		label = "Pembayaran"
	}
	mins := int(time.Since(*created).Minutes())
	h := fmt.Sprintf("%s serupa dari pelanggan ini %d menit lalu, cek apakah dobel", label, mins)
	return &h, nil
}

func (s *Server) pasteDraft(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Text       string  `json:"text"`
		CustomerID *string `json:"customer_id"`
		Images     []struct {
			Mime       string `json:"mime"`
			DataBase64 string `json:"data_base64"`
		} `json:"images"`
	}
	if err := decode(r, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	if strings.TrimSpace(in.Text) == "" && len(in.Images) == 0 {
		s.fail(w, r, badRequest("Tempel chat atau tambahkan screenshot dulu"))
		return
	}
	if len(in.Images) > 5 {
		s.fail(w, r, badRequest("Maksimal 5 gambar"))
		return
	}
	s.idempotent(w, r, "drafts.paste", func(ctx context.Context, tx pgx.Tx) (int, any, error) {
		var msgs []classify.Msg
		if t := strings.TrimSpace(in.Text); t != "" {
			msgs = append(msgs, classify.Msg{Direction: "in", Text: "(pasted chat, may contain both sides)\n" + t})
		}
		mediaIDs, hashes := []string{}, []string{}
		for _, img := range in.Images {
			b, err := base64.StdEncoding.DecodeString(img.DataBase64)
			if err != nil {
				return 0, nil, badRequest("Gambar tidak valid")
			}
			if len(b) > 5<<20 {
				return 0, nil, badRequest("Gambar maksimal 5 MB")
			}
			id, hash, err := storeMedia(ctx, tx, img.Mime, b)
			if err != nil {
				return 0, nil, err
			}
			mediaIDs, hashes = append(mediaIDs, id), append(hashes, hash)
			msgs = append(msgs, classify.Msg{Direction: "in", Image: &classify.Image{Mime: img.Mime, Bytes: b}})
		}
		custID := deref(in.CustomerID)
		cctx, err := s.customerContext(ctx, tx, custID, "")
		if err != nil {
			return 0, nil, err
		}
		res, _, err := s.Classifier.Classify(ctx, classify.Request{Messages: msgs, Context: cctx, Today: domain.Today(s.Now())})
		if err != nil {
			s.Log.Error("classify paste", "err", err)
			return 0, nil, apiErr(http.StatusBadGateway, "classify_failed", "Gagal membaca chat, coba lagi sebentar lagi")
		}
		if err := s.sanitizeRefs(ctx, tx, &res.Extracted, res.Kind, custID, "", ""); err != nil {
			return 0, nil, err
		}
		hint, err := duplicateHint(ctx, tx, res.Kind, custID, "", hashes, "")
		if err != nil {
			return 0, nil, err
		}
		ext, _ := json.Marshal(res.Extracted)
		var id string
		err = tx.QueryRow(ctx, `INSERT INTO drafts (source, kind, summary, customer_id, customer_name, extracted,
			duplicate_hint, pasted_text, media_ids, model) VALUES ('paste', $1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
			res.Kind, res.Summary, emptyNil(in.CustomerID), res.CustomerName, ext, hint, in.Text, mediaIDs, s.Classifier.Model).Scan(&id)
		if err != nil {
			if isFK(err) {
				return 0, nil, apiErr(http.StatusNotFound, "customer_not_found", "Pelanggan tidak ditemukan")
			}
			return 0, nil, err
		}
		d, err := s.oneDraft(ctx, tx, id)
		return http.StatusCreated, d, err
	})
}

type confirmBody struct {
	Customer struct {
		ID       *string `json:"id"`
		Name     *string `json:"name"`
		WANumber *string `json:"wa_number"`
	} `json:"customer"`
	Package *struct {
		Service string  `json:"service"`
		Price   *int64  `json:"price"`
		Notes   *string `json:"notes"`
	} `json:"package"`
	Jobs []struct {
		PackageID     *string    `json:"package_id"`
		Title         *string    `json:"title"`
		Addon         string     `json:"addon"`
		AddonPrice    *int64     `json:"addon_price"`
		RawReceivedAt *time.Time `json:"raw_received_at"`
		DeadlineDate  *string    `json:"deadline_date"`
		DeadlineTime  *string    `json:"deadline_time"`
		Notes         *string    `json:"notes"`
	} `json:"jobs"`
	Payment *struct {
		PackageID *string `json:"package_id"`
		JobIndex  *int    `json:"job_index"`
		Amount    int64   `json:"amount"`
		PaidOn    string  `json:"paid_on"`
		Method    *string `json:"method"`
		Notes     *string `json:"notes"`
		MediaID   *string `json:"media_id"`
	} `json:"payment"`
	Cancel *struct {
		DraftID *string `json:"draft_id"`
		JobID   *string `json:"job_id"`
	} `json:"cancel"`
	JobNote *struct {
		JobID  string  `json:"job_id"`
		Note   string  `json:"note"`
		Status *string `json:"status"`
	} `json:"job_note"`
}

type confirmResult struct {
	CustomerID string   `json:"customer_id"`
	PackageID  *string  `json:"package_id,omitempty"`
	JobIDs     []string `json:"job_ids"`
	PaymentID  *string  `json:"payment_id,omitempty"`
	// Set when Sonia accepted a cancel draft.
	CancelledDraftID *string `json:"cancelled_draft_id,omitempty"`
	DeletedJobID     *string `json:"deleted_job_id,omitempty"`
}

func (s *Server) confirmDraft(w http.ResponseWriter, r *http.Request) {
	var in confirmBody
	if err := decode(r, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	draftID := r.PathValue("id")
	s.idempotent(w, r, "drafts.confirm", func(ctx context.Context, tx pgx.Tx) (int, any, error) {
		var status, number string
		var stored []byte
		err := tx.QueryRow(ctx, `SELECT status, COALESCE(wa_number, ''), result FROM drafts WHERE id = $1 FOR UPDATE`, draftID).Scan(&status, &number, &stored)
		if err != nil {
			return 0, nil, err
		}
		// A second tap with a new key still finds the draft confirmed and gets the first result back.
		if status == "confirmed" && stored != nil {
			d, err := s.oneDraft(ctx, tx, draftID)
			return http.StatusOK, map[string]any{"draft": d, "created": json.RawMessage(stored)}, err
		}
		if status != "pending" {
			return 0, nil, apiErr(http.StatusConflict, "draft_not_pending", "Draft ini sudah diproses")
		}
		st, err := s.settings(ctx, tx)
		if err != nil {
			return 0, nil, err
		}

		res := confirmResult{JobIDs: []string{}}
		switch {
		case in.Customer.ID != nil && *in.Customer.ID != "":
			res.CustomerID = *in.Customer.ID
		case in.Customer.Name != nil:
			wa := in.Customer.WANumber
			if (wa == nil || *wa == "") && number != "" {
				wa = &number
			}
			id, err := s.insertCustomer(ctx, tx, customerIn{Name: *in.Customer.Name, WANumber: wa})
			if err != nil {
				return 0, nil, err
			}
			res.CustomerID = id
		case in.Cancel != nil:
			// A cancel of an unsaved draft needs no customer record.
		default:
			return 0, nil, badRequest("Pilih atau isi pelanggan dulu")
		}
		// Link the WhatsApp number to an existing customer that has none yet.
		if number != "" && res.CustomerID != "" {
			if _, err := tx.Exec(ctx, `UPDATE customers SET wa_number = $2 WHERE id = $1 AND wa_number IS NULL
				AND NOT EXISTS (SELECT 1 FROM customers WHERE wa_number = $2)`, res.CustomerID, number); err != nil {
				return 0, nil, err
			}
		}

		resolvePkg := func(p *string) (*string, error) {
			if p != nil && *p == "new" {
				if res.PackageID == nil {
					return nil, badRequest("Paket baru belum diisi")
				}
				return res.PackageID, nil
			}
			return p, nil
		}
		if in.Package != nil {
			id, err := s.insertPackage(ctx, tx, st, packageIn{CustomerID: res.CustomerID, Service: in.Package.Service,
				Price: in.Package.Price, Notes: in.Package.Notes})
			if err != nil {
				return 0, nil, err
			}
			res.PackageID = &id
		}
		for _, j := range in.Jobs {
			pkg, err := resolvePkg(j.PackageID)
			if err != nil {
				return 0, nil, err
			}
			id, err := s.insertJob(ctx, tx, st, jobIn{CustomerID: res.CustomerID, PackageID: pkg, Title: j.Title,
				Addon: j.Addon, AddonPrice: j.AddonPrice, RawReceivedAt: j.RawReceivedAt, DeadlineDate: j.DeadlineDate,
				DeadlineTime: j.DeadlineTime, Notes: j.Notes})
			if err != nil {
				return 0, nil, err
			}
			res.JobIDs = append(res.JobIDs, id)
		}
		if p := in.Payment; p != nil {
			pin := paymentIn{CustomerID: res.CustomerID, Amount: p.Amount, PaidOn: p.PaidOn, Method: p.Method,
				Notes: p.Notes, MediaID: p.MediaID}
			if p.JobIndex != nil {
				if *p.JobIndex < 0 || *p.JobIndex >= len(res.JobIDs) {
					return 0, nil, badRequest("Video untuk pembayaran tidak ditemukan")
				}
				pin.JobID = &res.JobIDs[*p.JobIndex]
			} else {
				pkg, err := resolvePkg(p.PackageID)
				if err != nil {
					return 0, nil, err
				}
				pin.PackageID = pkg
			}
			id, err := s.insertPayment(ctx, tx, pin)
			if err != nil {
				return 0, nil, err
			}
			res.PaymentID = &id
		}
		if n := in.JobNote; n != nil {
			if n.Status != nil && !domain.ValidJobStatus(*n.Status) {
				return 0, nil, badRequest("Status tidak dikenal")
			}
			tag, err := tx.Exec(ctx, `UPDATE jobs SET notes = CASE WHEN notes = '' THEN $2 ELSE notes || E'\n' || $2 END,
				status = COALESCE($3, status) WHERE id = $1 AND customer_id = $4`, n.JobID, strings.TrimSpace(n.Note), n.Status, res.CustomerID)
			if err != nil {
				return 0, nil, err
			}
			if tag.RowsAffected() == 0 {
				return 0, nil, apiErr(http.StatusNotFound, "job_not_found", "Video tidak ditemukan untuk pelanggan ini")
			}
		}

		if c := in.Cancel; c != nil {
			if err := s.applyCancel(ctx, tx, draftID, c.DraftID, c.JobID, &res); err != nil {
				return 0, nil, err
			}
		}

		resJSON, _ := json.Marshal(res)
		if _, err := tx.Exec(ctx, `UPDATE drafts SET status = 'confirmed', customer_id = COALESCE(NULLIF($2, '')::uuid, customer_id),
			result = $3, decided_at = now() WHERE id = $1`, draftID, res.CustomerID, resJSON); err != nil {
			return 0, nil, err
		}
		d, err := s.oneDraft(ctx, tx, draftID)
		return http.StatusOK, map[string]any{"draft": d, "created": res}, err
	})
}

func (s *Server) dismissDraft(w http.ResponseWriter, r *http.Request) {
	ctx, id := r.Context(), r.PathValue("id")
	tag, err := s.DB.Exec(ctx, `UPDATE drafts SET status = 'dismissed', decided_at = now() WHERE id = $1 AND status = 'pending'`, id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	d, err := s.oneDraft(ctx, s.DB, id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 && d.Status != "dismissed" {
		s.fail(w, r, apiErr(http.StatusConflict, "draft_not_pending", "Draft ini sudah diproses"))
		return
	}
	writeJSON(w, http.StatusOK, d)
}

var errNoBurst = errors.New("no burst ready")

// applyCancel carries out a cancel Sonia accepted: the unsaved draft is dismissed, or the saved video
// is deleted with the same rules as DELETE /api/jobs/{id}.
func (s *Server) applyCancel(ctx context.Context, tx pgx.Tx, selfID string, draftID, jobID *string, res *confirmResult) error {
	if id := deref(draftID); id != "" {
		if id == selfID {
			return badRequest("Draft batal tidak bisa membatalkan dirinya sendiri")
		}
		var status string
		if err := tx.QueryRow(ctx, `SELECT status FROM drafts WHERE id = $1 FOR UPDATE`, id).Scan(&status); err != nil {
			return err
		}
		switch status {
		case "pending":
			if _, err := tx.Exec(ctx, `UPDATE drafts SET status = 'dismissed', decided_at = now() WHERE id = $1`, id); err != nil {
				return err
			}
			res.CancelledDraftID = &id
		case "confirmed":
			return apiErr(http.StatusConflict, "draft_already_saved", "Order itu udah disimpan. Pilih videonya untuk dihapus")
		}
	}
	if id := deref(jobID); id != "" {
		var status, pkg string
		err := tx.QueryRow(ctx, `SELECT status, package_id FROM jobs WHERE id = $1 FOR UPDATE`, id).Scan(&status, &pkg)
		if err != nil {
			return err
		}
		if status == "delivered" {
			return apiErr(http.StatusConflict, "job_delivered", "Video yang sudah dikirim tidak bisa dihapus")
		}
		if _, err := tx.Exec(ctx, `DELETE FROM jobs WHERE id = $1`, id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM packages p WHERE p.id = $1 AND p.service = 'single'
			AND NOT EXISTS (SELECT 1 FROM jobs WHERE package_id = p.id)
			AND NOT EXISTS (SELECT 1 FROM payments WHERE package_id = p.id)`, pkg); err != nil {
			return err
		}
		res.DeletedJobID = &id
	}
	return nil
}
