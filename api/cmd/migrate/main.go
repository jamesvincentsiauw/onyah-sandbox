// Command migrate applies pending database migrations: go run ./cmd/migrate
package main

import (
	"context"
	"fmt"
	"os"

	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/config"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/db"
)

func main() {
	config.LoadDotEnv(".env")
	ctx := context.Background()
	pool, err := db.Open(ctx, config.Must("DATABASE_URL"))
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	defer pool.Close()
	applied, err := db.Migrate(ctx, pool)
	if err != nil {
		fmt.Fprintln(os.Stderr, "migrate:", err)
		os.Exit(1)
	}
	if len(applied) == 0 {
		fmt.Println("database is up to date")
		return
	}
	for _, v := range applied {
		fmt.Println("applied", v)
	}
}
