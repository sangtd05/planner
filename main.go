package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/emersion/go-webdav/caldav"
	"github.com/emersion/go-webdav/carddav"
)

type config struct {
	Addr          string
	TrustedHeader string
	HtpasswdPath  string
}

func loadConfig() config {
	cfg := config{
		Addr:          envOr("PLANNER_ADDR", ":5232"),
		TrustedHeader: os.Getenv("PLANNER_TRUSTED_HEADER"),
		HtpasswdPath:  os.Getenv("PLANNER_HTPASSWD"),
	}
	return cfg
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func main() {
	cfg := loadConfig()
	dsn, err := resolveDSN()
	if err != nil {
		log.Fatal(err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	store, err := openStore(ctx, dsn)
	if err != nil {
		log.Fatalf("open store: %v", err)
	}
	defer store.Close()

	auth := &Authenticator{
		TrustedHeader: cfg.TrustedHeader,
		HtpasswdPath:  cfg.HtpasswdPath,
	}

	mux := newMux(store, auth)

	srv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		log.Printf("planner listening on %s", cfg.Addr)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("listen: %v", err)
		}
	}()

	<-ctx.Done()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
}

func newMux(store *Store, auth *Authenticator) http.Handler {
	cal := &calBackend{store: store}
	card := &cardBackend{store: store}
	calHandler := &davServer{
		store:   store,
		kind:    kindCalendar,
		handler: &caldav.Handler{Prefix: calPrefix, Backend: cal},
	}
	cardHandler := &davServer{
		store:   store,
		kind:    kindAddressbook,
		handler: &carddav.Handler{Prefix: cardPrefix, Backend: card},
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /ping", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintln(w, "Pong!")
	})
	mux.HandleFunc("/.well-known/caldav", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, calPrefix+"/", http.StatusMovedPermanently)
	})
	mux.HandleFunc("/.well-known/carddav", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, cardPrefix+"/", http.StatusMovedPermanently)
	})
	mux.Handle(calPrefix+"/_tasks/query", auth.middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		handleTaskQuery(store, w, r)
	})))
	mux.Handle(calPrefix+"/", auth.middleware(calHandler))
	mux.Handle(cardPrefix+"/", auth.middleware(cardHandler))
	return mux
}
