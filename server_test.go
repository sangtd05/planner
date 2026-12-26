package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"
)

const testEventICS = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//test//EN\r\n" +
	"BEGIN:VEVENT\r\nUID:ev1\r\nDTSTAMP:20261226T100000Z\r\nDTSTART:20261227T090000Z\r\nDTEND:20261227T100000Z\r\nSUMMARY:Event One\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"

const testContactVCF = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:card1\r\nFN:Jane Doe\r\nN:Doe;Jane;;;\r\nEMAIL:jane@example.com\r\nEND:VCARD\r\n"

var syncTokenRE = regexp.MustCompile(`<sync-token[^>]*>([^<]+)</sync-token>`)

func TestServerIntegration(t *testing.T) {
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

	user := fmt.Sprintf("ut%d", time.Now().UnixNano())

	do := func(method, path, body string, headers map[string]string) (int, string, http.Header) {
		t.Helper()
		req, err := http.NewRequest(method, ts.URL+path, strings.NewReader(body))
		if err != nil {
			t.Fatalf("new request %s %s: %v", method, path, err)
		}
		req.Header.Set("X-Remote-User", user)
		if body != "" && method != http.MethodPut {
			req.Header.Set("Content-Type", "application/xml; charset=utf-8")
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
		data, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		return resp.StatusCode, string(data), resp.Header
	}
	expect := func(label string, got, want int, body string) {
		t.Helper()
		if got != want {
			t.Fatalf("%s: status %d, want %d; body: %s", label, got, want, body)
		}
	}

	// Calendar discovery.
	code, body, _ := do("PROPFIND", "/caldav/", `<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>`, map[string]string{"Depth": "0"})
	expect("caldav root", code, 207, body)
	principal := fmt.Sprintf("/caldav/%s/", user)
	if !strings.Contains(body, principal) {
		t.Fatalf("principal %s missing in %s", principal, body)
	}
	code, body, _ = do("PROPFIND", principal, `<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>`, map[string]string{"Depth": "0"})
	expect("calendar-home-set", code, 207, body)
	home := fmt.Sprintf("/caldav/%s/calendars/", user)
	if !strings.Contains(body, home) {
		t.Fatalf("home %s missing in %s", home, body)
	}

	calPath := home + "default-calendar/"
	code, body, _ = do("MKCOL", calPath, `<?xml version="1.0"?><d:mkcol xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Default</d:displayname></d:prop></d:set></d:mkcol>`, nil)
	expect("mkcol calendar", code, 201, body)

	// Calendar object lifecycle.
	code, body, hdr := do("PUT", calPath+"ev1.ics", testEventICS, map[string]string{"Content-Type": "text/calendar; charset=utf-8", "If-None-Match": "*"})
	expect("put event", code, 201, body)
	if hdr.Get("ETag") == "" {
		t.Fatal("PUT event returned no ETag")
	}
	code, body, _ = do("PUT", calPath+"ev1.ics", testEventICS, map[string]string{"Content-Type": "text/calendar; charset=utf-8", "If-None-Match": "*"})
	expect("put duplicate if-none-match", code, 412, body)
	code, body, _ = do("GET", calPath+"ev1.ics", "", nil)
	expect("get event", code, 200, body)
	if !strings.Contains(body, "SUMMARY:Event One") {
		t.Fatalf("GET event body: %s", body)
	}
	code, body, _ = do("REPORT", calPath, `<?xml version="1.0"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="20261227T000000Z" end="20261228T000000Z"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`, map[string]string{"Depth": "1"})
	expect("calendar-query", code, 207, body)
	if !strings.Contains(body, "ev1.ics") {
		t.Fatalf("calendar-query missing object: %s", body)
	}

	// PROPPATCH/PROPFIND collection metadata + change markers.
	code, body, _ = do("PROPPATCH", calPath, `<?xml version="1.0"?><d:propertyupdate xmlns:d="DAV:" xmlns:x="http://apple.com/ns/ical/"><d:set><d:prop><d:displayname>Renamed</d:displayname><x:calendar-color>#112233</x:calendar-color></d:prop></d:set></d:propertyupdate>`, nil)
	expect("proppatch calendar", code, 207, body)
	code, body, _ = do("PROPFIND", calPath, `<d:propfind xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/" xmlns:x="http://apple.com/ns/ical/"><d:prop><d:displayname/><x:calendar-color/><d:sync-token/><cs:getctag/></d:prop></d:propfind>`, map[string]string{"Depth": "0"})
	expect("propfind calendar", code, 207, body)
	for _, want := range []string{"Renamed", "#112233", "getctag", "<sync-token"} {
		if !strings.Contains(body, want) {
			t.Fatalf("propfind calendar missing %q: %s", want, body)
		}
	}

	// User settings dead property on the principal.
	code, body, _ = do("PROPPATCH", principal, `<?xml version="1.0"?><d:propertyupdate xmlns:d="DAV:" xmlns:x="urn:x-planner"><d:set><d:prop><x:settings>{"weekStart":"monday"}</x:settings></d:prop></d:set></d:propertyupdate>`, nil)
	expect("proppatch settings", code, 207, body)
	code, body, _ = do("PROPFIND", principal, `<d:propfind xmlns:d="DAV:" xmlns:x="urn:x-planner"><d:prop><x:settings/></d:prop></d:propfind>`, map[string]string{"Depth": "0"})
	expect("propfind settings", code, 207, body)
	if !strings.Contains(body, `{"weekStart":"monday"}`) || !strings.Contains(body, "HTTP/1.1 200 OK") {
		t.Fatalf("settings propfind: %s", body)
	}

	// Sync-collection with tombstone.
	code, body, _ = do("PROPFIND", calPath, `<d:propfind xmlns:d="DAV:"><d:prop><d:sync-token/></d:prop></d:propfind>`, map[string]string{"Depth": "0"})
	expect("sync token propfind", code, 207, body)
	m := syncTokenRE.FindStringSubmatch(body)
	if len(m) < 2 {
		t.Fatalf("no sync-token in %s", body)
	}
	tokenBefore := m[1]
	code, body, _ = do("DELETE", calPath+"ev1.ics", "", nil)
	expect("delete event", code, 204, body)
	code, body, _ = do("REPORT", calPath, fmt.Sprintf(`<?xml version="1.0"?><d:sync-collection xmlns:d="DAV:"><d:sync-token>%s</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>`, tokenBefore), map[string]string{"Depth": "1"})
	expect("sync-collection", code, 207, body)
	if !strings.Contains(body, calPath+"ev1.ics") || !strings.Contains(body, "404 Not Found") || !strings.Contains(body, "<sync-token") {
		t.Fatalf("sync-collection tombstone missing: %s", body)
	}

	// MOVE event to another resource name.
	code, body, _ = do("PUT", calPath+"evm.ics", strings.ReplaceAll(testEventICS, "UID:ev1", "UID:evm"), map[string]string{"Content-Type": "text/calendar; charset=utf-8"})
	expect("put move event", code, 201, body)
	code, body, _ = do("MOVE", calPath+"evm.ics", "", map[string]string{"Destination": ts.URL + calPath + "moved.ics"})
	expect("move event", code, 201, body)
	code, body, _ = do("GET", calPath+"evm.ics", "", nil)
	expect("old event gone", code, 404, body)
	code, body, _ = do("GET", calPath+"moved.ics", "", nil)
	expect("moved event present", code, 200, body)

	// Bulk import with one created, one existing (duplicate in the batch), one invalid item.
	bulkItem := "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//test//EN\r\nBEGIN:VEVENT\r\nUID:bulk1\r\nDTSTAMP:20261226T100000Z\r\nDTSTART:20261228T090000Z\r\nDTEND:20261228T100000Z\r\nSUMMARY:Bulk One\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
	bulkBody, _ := json.Marshal(bulkRequest{Items: []string{
		bulkItem,
		bulkItem,
		"not an ics",
	}})
	code, body, _ = do("POST", calPath, string(bulkBody), map[string]string{"Content-Type": bulkImportContentType})
	expect("bulk import", code, 200, body)
	counts, err := parseBulkCounts([]byte(body))
	if err != nil {
		t.Fatalf("bulk import json: %v body=%s", err, body)
	}
	if counts.Created != 1 || counts.Exists != 1 || counts.Failed != 1 {
		t.Fatalf("bulk counts %+v body=%s", counts, body)
	}

	// MKCALENDAR + collection deletion.
	mkPath := home + "mk-one/"
	code, body, _ = do("MKCALENDAR", mkPath, `<?xml version="1.0"?><c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:displayname>MK One</d:displayname></d:prop></d:set></c:mkcalendar>`, nil)
	expect("mkcalendar", code, 201, body)
	code, body, _ = do("DELETE", mkPath, "", nil)
	expect("delete calendar", code, 204, body)
	code, body, _ = do("DELETE", calPath, "", nil)
	expect("delete default calendar", code, 204, body)
	code, body, _ = do("PROPFIND", home, `<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>`, map[string]string{"Depth": "1"})
	expect("propfind home after delete", code, 207, body)
	if strings.Contains(body, calPath) {
		t.Fatalf("deleted calendar still listed: %s", body)
	}

	// CardDAV flow.
	cardPrincipal := fmt.Sprintf("/carddav/%s/", user)
	code, body, _ = do("PROPFIND", "/carddav/", `<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>`, map[string]string{"Depth": "0"})
	expect("carddav root", code, 207, body)
	code, body, _ = do("PROPFIND", cardPrincipal, `<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav"><d:prop><c:addressbook-home-set/></d:prop></d:propfind>`, map[string]string{"Depth": "0"})
	expect("carddav homeset", code, 207, body)
	cardHome := fmt.Sprintf("/carddav/%s/addressbooks/", user)
	if !strings.Contains(body, cardHome) {
		t.Fatalf("carddav home missing in %s", body)
	}
	bookPath := cardHome + "default-contacts/"
	code, body, _ = do("MKCOL", bookPath, `<?xml version="1.0"?><d:mkcol xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav"><d:set><d:prop><d:resourcetype><d:collection/><card:addressbook/></d:resourcetype><d:displayname>Contacts</d:displayname></d:prop></d:set></d:mkcol>`, nil)
	expect("mkcol addressbook", code, 201, body)
	code, body, _ = do("PUT", bookPath+"card1.vcf", testContactVCF, map[string]string{"Content-Type": "text/vcard; charset=utf-8"})
	expect("put contact", code, 201, body)
	code, body, _ = do("REPORT", bookPath, `<?xml version="1.0"?><card:addressbook-query xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav"><d:prop><d:getetag/><card:address-data/></d:prop></card:addressbook-query>`, map[string]string{"Depth": "1"})
	expect("addressbook-query", code, 207, body)
	if !strings.Contains(body, "FN:Jane Doe") {
		t.Fatalf("addressbook query missing contact: %s", body)
	}
	code, body, _ = do("PROPFIND", bookPath, `<d:propfind xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav" xmlns:cs="http://calendarserver.org/ns/"><d:prop><d:displayname/><d:sync-token/><cs:getctag/><card:addressbook-description/></d:prop></d:propfind>`, map[string]string{"Depth": "0"})
	expect("propfind addressbook", code, 207, body)
	if !strings.Contains(body, "Contacts") || !strings.Contains(body, "<sync-token") || !strings.Contains(body, "getctag") {
		t.Fatalf("addressbook propfind: %s", body)
	}
	code, body, _ = do("DELETE", bookPath, "", nil)
	expect("delete addressbook", code, 204, body)
}
