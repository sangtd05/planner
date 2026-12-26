package main

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"strings"
)

// resolveDSN builds the MySQL driver DSN from PLANNER_DB (a mysql:// URL like
// the other services in the deployment) or from PLANNER_DSN (driver format).
func resolveDSN() (string, error) {
	if raw := strings.TrimSpace(os.Getenv("PLANNER_DB")); raw != "" {
		return mysqlURLToDSN(raw)
	}
	if dsn := strings.TrimSpace(os.Getenv("PLANNER_DSN")); dsn != "" {
		return dsn, nil
	}
	return "", errors.New("PLANNER_DB is required")
}

func mysqlURLToDSN(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("parse PLANNER_DB: %w", err)
	}
	if u.Scheme != "mysql" && u.Scheme != "mariadb" {
		return "", fmt.Errorf("PLANNER_DB: unsupported scheme %q", u.Scheme)
	}
	if u.Host == "" {
		return "", errors.New("PLANNER_DB: missing host")
	}
	db := strings.TrimPrefix(u.Path, "/")
	if db == "" || strings.Contains(db, "/") {
		return "", errors.New("PLANNER_DB: missing database name")
	}
	host := u.Host
	if !strings.Contains(host, ":") {
		host += ":3306"
	}
	user := ""
	pass := ""
	if u.User != nil {
		user = u.User.Username()
		pass, _ = u.User.Password()
	}
	q := u.Query()
	if q.Get("parseTime") == "" {
		q.Set("parseTime", "true")
	}
	if q.Get("charset") == "" {
		q.Set("charset", "utf8mb4")
	}
	if q.Get("loc") == "" {
		q.Set("loc", "UTC")
	}
	auth := user
	if pass != "" {
		auth += ":" + pass
	}
	return fmt.Sprintf("%s@tcp(%s)/%s?%s", auth, host, db, q.Encode()), nil
}
