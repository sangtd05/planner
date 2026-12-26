package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestTaskStatusOf(t *testing.T) {
	cases := []struct {
		name string
		ics  string
		want string
	}{
		{
			name: "completed",
			ics:  "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:a\r\nSTATUS:COMPLETED\r\nEND:VTODO\r\nEND:VCALENDAR\r\n",
			want: "COMPLETED",
		},
		{
			name: "cancelled",
			ics:  "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:a\r\nSTATUS:CANCELLED\r\nEND:VTODO\r\nEND:VCALENDAR\r\n",
			want: "CANCELLED",
		},
		{
			name: "default needs action",
			ics:  "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:a\r\nSUMMARY:No status\r\nEND:VTODO\r\nEND:VCALENDAR\r\n",
			want: "NEEDS-ACTION",
		},
		{
			name: "completed property fallback",
			ics:  "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:a\r\nCOMPLETED:20260101T000000Z\r\nEND:VTODO\r\nEND:VCALENDAR\r\n",
			want: "COMPLETED",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cal := decodeTestCalendar(t, tc.ics)
			if got := taskStatusOf(cal); got != tc.want {
				t.Fatalf("taskStatusOf = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestTaskPageIntegration(t *testing.T) {
	dsn := os.Getenv("PLANNER_TEST_DSN")
	if dsn == "" {
		t.Skip("PLANNER_TEST_DSN not set")
	}
	ctx := context.Background()
	store, err := openStore(ctx, dsn)
	if err != nil {
		t.Fatalf("openStore: %v", err)
	}
	defer store.Close()
	ts := httptest.NewServer(newMux(store, &Authenticator{TrustedHeader: "X-Remote-User"}))
	defer ts.Close()

	user := fmt.Sprintf("tp%d", time.Now().UnixNano())
	req := func(method, path, body string, headers map[string]string) (int, string) {
		t.Helper()
		httpReq, err := http.NewRequest(method, ts.URL+path, strings.NewReader(body))
		if err != nil {
			t.Fatalf("request: %v", err)
		}
		httpReq.Header.Set("X-Remote-User", user)
		if body != "" {
			httpReq.Header.Set("Content-Type", "text/calendar; charset=utf-8")
		}
		for k, v := range headers {
			httpReq.Header.Set(k, v)
		}
		resp, err := http.DefaultClient.Do(httpReq)
		if err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
		defer resp.Body.Close()
		data, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(data)
	}

	home := fmt.Sprintf("/caldav/%s/calendars/", user)
	calPath := home + "tasks/"
	code, body := req("MKCOL", calPath, `<?xml version="1.0"?><d:mkcol xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Tasks</d:displayname><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop></d:set></d:mkcol>`, map[string]string{"Content-Type": "application/xml; charset=utf-8"})
	if code != 201 {
		t.Fatalf("mkcol: %d %s", code, body)
	}
	todo := func(uid, summary, status string, priority int, due string) string {
		return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//test//EN\r\nBEGIN:VTODO\r\nUID:" + uid +
			"\r\nDTSTAMP:20260101T000000Z\r\nSUMMARY:" + summary + "\r\nSTATUS:" + status +
			fmt.Sprintf("\r\nPRIORITY:%d\r\nDUE;VALUE=DATE:%s\r\nEND:VTODO\r\nEND:VCALENDAR\r\n", priority, due)
	}
	for i := 0; i < 30; i++ {
		ics := todo(fmt.Sprintf("c%02d", i), fmt.Sprintf("Done %02d", i), "COMPLETED", 5, "20260101")
		if code, body := req("PUT", calPath+fmt.Sprintf("c%02d.ics", i), ics, map[string]string{"If-None-Match": "*"}); code != 201 {
			t.Fatalf("put completed %d: %d %s", i, code, body)
		}
	}
	for i := 0; i < 2; i++ {
		ics := todo(fmt.Sprintf("o%d", i), fmt.Sprintf("Open %d", i), "IN-PROCESS", 1, "20260101")
		if code, body := req("PUT", calPath+fmt.Sprintf("o%d.ics", i), ics, map[string]string{"If-None-Match": "*"}); code != 201 {
			t.Fatalf("put open %d: %d %s", i, code, body)
		}
	}

	code, body = req("GET", "/caldav/_tasks/query?status=COMPLETED&limit=25&offset=0", "", nil)
	if code != 200 {
		t.Fatalf("query page 1: %d %s", code, body)
	}
	var page1 taskQueryResponse
	if err := json.Unmarshal([]byte(body), &page1); err != nil {
		t.Fatalf("decode page 1: %v %s", err, body)
	}
	if len(page1.Items) != 25 || page1.Total != 30 || !page1.HasMore {
		t.Fatalf("page 1: items=%d total=%d hasMore=%v", len(page1.Items), page1.Total, page1.HasMore)
	}
	code, body = req("GET", "/caldav/_tasks/query?status=COMPLETED&limit=25&offset=25", "", nil)
	if code != 200 {
		t.Fatalf("query page 2: %d %s", code, body)
	}
	var page2 taskQueryResponse
	if err := json.Unmarshal([]byte(body), &page2); err != nil {
		t.Fatalf("decode page 2: %v %s", err, body)
	}
	if len(page2.Items) != 5 || page2.Total != 30 || page2.HasMore {
		t.Fatalf("page 2: items=%d total=%d hasMore=%v", len(page2.Items), page2.Total, page2.HasMore)
	}

	reportBody := `<?xml version="1.0"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VTODO"/></c:comp-filter></c:filter></c:calendar-query>`
	code, body = req("REPORT", calPath, reportBody, map[string]string{
		"Content-Type":           "application/xml; charset=utf-8",
		"Depth":                  "1",
		"X-Planner-Task-Exclude": "COMPLETED",
	})
	if code != 207 {
		t.Fatalf("report exclude: %d %s", code, body)
	}
	if strings.Contains(body, "SUMMARY:Done") || !strings.Contains(body, "SUMMARY:Open") {
		t.Fatalf("report exclude status should keep only open tasks: %s", body)
	}
}
