package main

import (
	"net/url"
	"strings"
	"testing"
)

func TestMySQLURLToDSN(t *testing.T) {
	dsn, err := mysqlURLToDSN("mysql://ocrss:secret@ocrss-mysql-dev:3306/planner")
	if err != nil {
		t.Fatal(err)
	}
	wantPrefix := "ocrss:secret@tcp(ocrss-mysql-dev:3306)/planner?"
	if !strings.HasPrefix(dsn, wantPrefix) {
		t.Fatalf("dsn = %q, want prefix %q", dsn, wantPrefix)
	}
	q, err := url.ParseQuery(strings.SplitN(dsn, "?", 2)[1])
	if err != nil {
		t.Fatal(err)
	}
	for k, v := range map[string]string{"parseTime": "true", "charset": "utf8mb4", "loc": "UTC"} {
		if q.Get(k) != v {
			t.Fatalf("param %s = %q, want %q (dsn=%s)", k, q.Get(k), v, dsn)
		}
	}
	if dsn, err := mysqlURLToDSN("mysql://user@db/planner"); err != nil || !strings.HasPrefix(dsn, "user@tcp(db:3306)/planner?") {
		t.Fatalf("default port dsn = %q err=%v", dsn, err)
	}
	if _, err := mysqlURLToDSN("postgres://u:p@db/planner"); err == nil {
		t.Fatal("unsupported scheme must fail")
	}
	if _, err := mysqlURLToDSN("mysql://u:p@db/"); err == nil {
		t.Fatal("missing database must fail")
	}
}
