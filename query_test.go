package main

import (
	"encoding/xml"
	"testing"
	"time"

	"github.com/emersion/go-ical"
	"github.com/emersion/go-vcard"
	"github.com/emersion/go-webdav/caldav"
	"github.com/emersion/go-webdav/carddav"
)

func decodeTestCalendar(t *testing.T, raw string) *ical.Calendar {
	t.Helper()
	cal, err := ical.NewDecoder(newStringReader(raw)).Decode()
	if err != nil {
		t.Fatalf("decode calendar: %v", err)
	}
	return cal
}

func TestParseCalDAVPath(t *testing.T) {
	dp, ok := parseCalDAVPath("/caldav/alice/calendars/work/", "alice")
	if !ok || dp.collID != "work" || dp.resource != "" {
		t.Fatalf("collection path: %+v ok=%v", dp, ok)
	}
	dp, ok = parseCalDAVPath("/caldav/alice/calendars/work/ev.ics", "alice")
	if !ok || dp.resource != "ev.ics" {
		t.Fatalf("object path: %+v ok=%v", dp, ok)
	}
	if _, ok := parseCalDAVPath("/caldav/bob/calendars/work/", "alice"); ok {
		t.Fatal("foreign user must be rejected")
	}
	if _, ok := parseCalDAVPath("/caldav/alice/calendars/work/..", "alice"); ok {
		t.Fatal("unsafe resource must be rejected")
	}
	if _, ok := parseCardDAVPath("/carddav/alice/addressbooks/people/card-1.vcf", "alice"); !ok {
		t.Fatal("carddav object path should parse")
	}
}

func TestResourceNameForUID(t *testing.T) {
	if got := resourceNameForUID("abc-123", ".ics"); got != "abc-123.ics" {
		t.Fatalf("safe uid: %q", got)
	}
	got := resourceNameForUID("abc 123/456", ".ics")
	if len(got) != 64+len(".ics") {
		t.Fatalf("unsafe uid should be hashed, got %q", got)
	}
}

func TestMatchCalendarQueryTimeRange(t *testing.T) {
	raw := "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//test//EN\r\n" +
		"BEGIN:VEVENT\r\nUID:a\r\nDTSTAMP:20260101T000000Z\r\nDTSTART:20261227T090000Z\r\nDTEND:20261227T100000Z\r\nSUMMARY:In range\r\nEND:VEVENT\r\n" +
		"BEGIN:VEVENT\r\nUID:b\r\nDTSTAMP:20260101T000000Z\r\nDTSTART:20250101T090000Z\r\nDTEND:20250101T100000Z\r\nSUMMARY:Old\r\nEND:VEVENT\r\n" +
		"END:VCALENDAR\r\n"
	cal := decodeTestCalendar(t, raw)
	start := time.Date(2026, 12, 27, 0, 0, 0, 0, time.UTC)
	end := time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC)
	filter := caldav.CompFilter{
		Name: "VCALENDAR",
		Comps: []caldav.CompFilter{{
			Name:  "VEVENT",
			Start: start,
			End:   end,
		}},
	}
	if !matchCalendarQuery(cal, &filter) {
		t.Fatal("event in range should match")
	}
	filter.Comps[0].Start = time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)
	filter.Comps[0].End = time.Date(2025, 1, 2, 0, 0, 0, 0, time.UTC)
	if !matchCalendarQuery(cal, &filter) {
		t.Fatal("old event should match its own range")
	}
	filter.Comps[0].Start = time.Date(2030, 1, 1, 0, 0, 0, 0, time.UTC)
	filter.Comps[0].End = time.Date(2030, 1, 2, 0, 0, 0, 0, time.UTC)
	if matchCalendarQuery(cal, &filter) {
		t.Fatal("no event in 2030")
	}
	filter.Comps[0].Start = time.Time{}
	filter.Comps[0].End = time.Time{}
	filter.Comps[0].Props = []caldav.PropFilter{{Name: "SUMMARY", TextMatch: &caldav.TextMatch{Text: "range"}}}
	if !matchCalendarQuery(cal, &filter) {
		t.Fatal("summary text-match should match")
	}
	if cal2 := decodeTestCalendar(t, "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//t//EN\r\nBEGIN:VTODO\r\nUID:t\r\nDTSTAMP:20260101T000000Z\r\nEND:VTODO\r\nEND:VCALENDAR\r\n"); matchCalendarQuery(cal2, &filter) {
		t.Fatal("VTODO must not match VEVENT filter")
	}
}

func TestMatchCalendarQueryRecurring(t *testing.T) {
	raw := "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//test//EN\r\n" +
		"BEGIN:VEVENT\r\nUID:r\r\nDTSTAMP:20200101T000000Z\r\nDTSTART:20200101T090000Z\r\nDTEND:20200101T100000Z\r\nRRULE:FREQ=YEARLY\r\nSUMMARY:Recurring\r\nEND:VEVENT\r\n" +
		"END:VCALENDAR\r\n"
	cal := decodeTestCalendar(t, raw)
	filter := caldav.CompFilter{Name: "VCALENDAR", Comps: []caldav.CompFilter{{
		Name:  "VEVENT",
		Start: time.Date(2030, 1, 1, 0, 0, 0, 0, time.UTC),
		End:   time.Date(2030, 1, 2, 0, 0, 0, 0, time.UTC),
	}}}
	if !matchCalendarQuery(cal, &filter) {
		t.Fatal("recurring event should match a future window")
	}
}

func TestMatchAddressQuery(t *testing.T) {
	card, err := vcard.NewDecoder(newStringReader("BEGIN:VCARD\r\nVERSION:3.0\r\nUID:c1\r\nFN:Jane Doe\r\nEMAIL:jane@example.com\r\nEND:VCARD\r\n")).Decode()
	if err != nil {
		t.Fatal(err)
	}
	q := &carddav.AddressBookQuery{
		FilterTest: carddav.FilterAllOf,
		PropFilters: []carddav.PropFilter{
			{Name: "EMAIL", TextMatches: []carddav.TextMatch{{Text: "jane", MatchType: carddav.MatchContains}}},
			{Name: "NICKNAME", IsNotDefined: true},
		},
	}
	if !matchAddressQuery(card, q) {
		t.Fatal("expected match")
	}
	q.PropFilters[0].TextMatches[0].Text = "bob"
	if matchAddressQuery(card, q) {
		t.Fatal("expected mismatch")
	}
}

func TestCheckObjectPreconditions(t *testing.T) {
	existing := &Object{ETag: "abc"}
	if checkObjectPreconditions(existing, &caldav.PutCalendarObjectOptions{IfNoneMatch: "*"}) {
		t.Fatal("If-None-Match * must fail on existing object")
	}
	if !checkObjectPreconditions(nil, &caldav.PutCalendarObjectOptions{IfNoneMatch: "*"}) {
		t.Fatal("If-None-Match * must pass when absent")
	}
	if !checkObjectPreconditions(existing, &caldav.PutCalendarObjectOptions{IfMatch: `"abc"`}) {
		t.Fatal("matching If-Match must pass")
	}
	if checkObjectPreconditions(existing, &caldav.PutCalendarObjectOptions{IfMatch: `"other"`}) {
		t.Fatal("mismatching If-Match must fail")
	}
}

func TestPropOnlyContains(t *testing.T) {
	raw := `<settings xmlns="urn:x-planner"></settings>`
	if !propOnlyContains(raw, map[string]bool{"settings": true}) {
		t.Fatal("expected only settings")
	}
	if propOnlyContains(raw, map[string]bool{"other": true}) {
		t.Fatal("unexpected match")
	}
	raw2 := `<displayname></displayname><settings></settings>`
	if propOnlyContains(raw2, map[string]bool{"settings": true}) {
		t.Fatal("mixed propstat must not be dropped")
	}
}

func TestInjectPropfindPropsDropsEmptyAddedPropstat(t *testing.T) {
	body := `<?xml version="1.0"?><multistatus xmlns="DAV:"><response><href>/caldav/u/</href>` +
		`<propstat><prop><settings xmlns="urn:x-planner"></settings></prop><status>HTTP/1.1 404 Not Found</status></propstat>` +
		`</response></multistatus>`
	out, err := injectPropfindProps([]byte(body), "/caldav/u/", []string{`<settings xmlns="urn:x-planner">{}</settings>`}, map[string]bool{"settings": true})
	if err != nil {
		t.Fatal(err)
	}
	var ms struct {
		XMLName   xml.Name `xml:"multistatus"`
		Responses []struct {
			Href      string `xml:"href"`
			Propstats []struct {
				Status string `xml:"status"`
			} `xml:"propstat"`
		} `xml:"response"`
	}
	if err := xml.Unmarshal(out, &ms); err != nil {
		t.Fatalf("invalid output xml: %v\n%s", err, out)
	}
	if len(ms.Responses) != 1 || len(ms.Responses[0].Propstats) != 1 {
		t.Fatalf("expected one 200 propstat, got %s", out)
	}
	if ms.Responses[0].Propstats[0].Status != "HTTP/1.1 200 OK" {
		t.Fatalf("unexpected status: %+v", ms.Responses[0].Propstats[0])
	}
}
