// Command compare runs the same chats through two Claude models and prints what each extracted,
// with tokens, time and estimated cost, to pick the classifier model on real data:
//
//	go run ./cmd/compare -dir testdata/chats
//
// Each .txt file is one chat. Lines starting with "Sonia:" are Sonia's replies; other lines are the customer.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/anthropics/anthropic-sdk-go/v2"

	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/classify"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/config"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/domain"
)

// USD per million tokens, input and output, from the Anthropic price list as of 2026-11.
var prices = map[string][2]float64{
	"claude-opus-5-5":  {4.00, 20.00},
	"claude-haiku-5-5": {0.10, 0.50},
}

func main() {
	dir := flag.String("dir", "testdata/chats", "folder of .txt chats")
	models := flag.String("models", "claude-opus-5-5,claude-haiku-5-5", "comma separated model ids")
	flag.Parse()
	config.LoadDotEnv(".env")

	files, _ := filepath.Glob(filepath.Join(*dir, "*.txt"))
	sort.Strings(files)
	if len(files) == 0 {
		fmt.Fprintln(os.Stderr, "no .txt chats in", *dir)
		os.Exit(1)
	}
	client := anthropic.NewClient()
	ctx := context.Background()
	tw := tabwriter.NewWriter(os.Stdout, 0, 2, 2, ' ', 0)
	fmt.Fprintln(tw, "chat\tmodel\tkind\textracted\tin/out tokens\tseconds\tUSD")
	totals := map[string]float64{}
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		req := classify.Request{Messages: parse(string(b)), Today: domain.Today(time.Now())}
		for _, m := range strings.Split(*models, ",") {
			c := &classify.Classifier{Client: client, Model: strings.TrimSpace(m)}
			res, u, err := c.Classify(ctx, req)
			if err != nil {
				fmt.Fprintf(tw, "%s\t%s\terror\t%v\t\t\t\n", filepath.Base(f), c.Model, err)
				continue
			}
			p := prices[c.Model]
			usd := float64(u.InputTokens)/1e6*p[0] + float64(u.OutputTokens)/1e6*p[1]
			totals[c.Model] += usd
			fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%d/%d\t%.1f\t%.5f\n", filepath.Base(f), c.Model, res.Kind,
				compact(res.Extracted), u.InputTokens, u.OutputTokens, u.Duration.Seconds(), usd)
		}
	}
	tw.Flush()
	for m, v := range totals {
		fmt.Printf("%s total: $%.5f for %d chats\n", m, v, len(files))
	}
}

func parse(text string) []classify.Msg {
	var out []classify.Msg
	for _, line := range strings.Split(strings.TrimSpace(text), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if rest, ok := strings.CutPrefix(line, "Sonia:"); ok {
			out = append(out, classify.Msg{Direction: "out", Text: strings.TrimSpace(rest)})
			continue
		}
		out = append(out, classify.Msg{Direction: "in", Text: line})
	}
	return out
}

func compact(e classify.Extracted) string {
	b, _ := json.Marshal(e)
	var m map[string]any
	json.Unmarshal(b, &m)
	var parts []string
	for k, v := range m {
		if v != nil {
			parts = append(parts, fmt.Sprintf("%s=%v", k, v))
		}
	}
	sort.Strings(parts)
	return strings.Join(parts, " ")
}
