// Command admin creates a login or resets its password:
//
//	go run ./cmd/admin -name Sonia -email sonia@example.com
//
// It prints a generated password once; there is no other way to read it back.
package main

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"flag"
	"fmt"
	"os"
	"strings"

	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/auth"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/config"
	"github.com/jamesvincentsiauw/onyah-sandbox/api/internal/db"
)

func main() {
	name := flag.String("name", "", "display name")
	email := flag.String("email", "", "login email")
	flag.Parse()
	if *name == "" || *email == "" {
		flag.Usage()
		os.Exit(2)
	}
	config.LoadDotEnv(".env")
	ctx := context.Background()
	pool, err := db.Open(ctx, config.Must("DATABASE_URL"))
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	defer pool.Close()

	buf := make([]byte, 12)
	rand.Read(buf)
	password := base64.RawURLEncoding.EncodeToString(buf)
	hash, err := auth.HashPassword(password)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	_, err = pool.Exec(ctx, `INSERT INTO users (name, email, password_hash) VALUES ($1, lower($2), $3)
		ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name, password_hash = EXCLUDED.password_hash`,
		*name, strings.TrimSpace(*email), hash)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Printf("%s\t%s\n", strings.ToLower(strings.TrimSpace(*email)), password)
}
