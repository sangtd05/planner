package main

import (
	"context"
	"crypto/subtle"
	"errors"
	"net/http"
	"os"
	"regexp"
	"strings"

	"golang.org/x/crypto/bcrypt"
)

type ctxKey int

const (
	userKey        ctxKey = 0
	taskExcludeKey ctxKey = 1
)

var safeUserRE = regexp.MustCompile(`^[A-Za-z0-9._@-]{1,190}$`)

type Authenticator struct {
	TrustedHeader string
	HtpasswdPath  string
}

func (a *Authenticator) loadHtpasswd() (map[string]string, error) {
	if a.HtpasswdPath == "" {
		return nil, nil
	}
	data, err := os.ReadFile(a.HtpasswdPath)
	if err != nil {
		return nil, err
	}
	users := make(map[string]string)
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		name, hash, ok := strings.Cut(line, ":")
		if !ok || name == "" || hash == "" {
			continue
		}
		users[name] = hash
	}
	return users, nil
}

func (a *Authenticator) user(r *http.Request) (string, error) {
	if a.TrustedHeader != "" {
		if u := strings.TrimSpace(r.Header.Get(a.TrustedHeader)); u != "" {
			if !safeUserRE.MatchString(u) {
				return "", errors.New("invalid trusted user")
			}
			return u, nil
		}
	}
	users, err := a.loadHtpasswd()
	if err != nil {
		return "", err
	}
	if len(users) > 0 {
		name, password, ok := r.BasicAuth()
		if ok {
			if hash, exists := users[name]; exists && checkPassword(hash, password) {
				if !safeUserRE.MatchString(name) {
					return "", errors.New("invalid user")
				}
				return name, nil
			}
		}
	}
	return "", errors.New("unauthorized")
}

func checkPassword(hash, password string) bool {
	normalized := strings.Replace(hash, "$2y$", "$2b$", 1)
	if strings.HasPrefix(normalized, "$2a$") || strings.HasPrefix(normalized, "$2b$") {
		return bcrypt.CompareHashAndPassword([]byte(normalized), []byte(password)) == nil
	}
	return subtle.ConstantTimeCompare([]byte(hash), []byte(password)) == 1
}

func (a *Authenticator) middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodOptions {
			next.ServeHTTP(w, r)
			return
		}
		user, err := a.user(r)
		if err != nil {
			w.Header().Set("WWW-Authenticate", `Basic realm="planner", charset="UTF-8"`)
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
		ctx := context.WithValue(r.Context(), userKey, user)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func userFromContext(ctx context.Context) string {
	u, _ := ctx.Value(userKey).(string)
	return u
}
