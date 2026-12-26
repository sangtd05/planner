package main

import (
	"bytes"
	"encoding/xml"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

func syncToken(kind, user, collID string, seq uint64) string {
	return syncTokenPfx + kind + ":" + user + ":" + collID + ":" + strconv.FormatUint(seq, 10)
}

type syncCollectionRequest struct {
	XMLName   xml.Name          `xml:"sync-collection"`
	SyncToken string            `xml:"sync-token"`
	SyncLevel string            `xml:"sync-level"`
	Prop      *xmlPropContainer `xml:"prop"`
	Limit     *struct{}         `xml:"limit"`
}

func (d *davServer) handleSyncReport(w http.ResponseWriter, r *http.Request) bool {
	body, err := io.ReadAll(io.LimitReader(r.Body, 8<<20))
	if err != nil {
		return false
	}
	r.Body = io.NopCloser(bytes.NewReader(body))

	dec := xml.NewDecoder(bytes.NewReader(body))
	rootLocal := ""
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		if se, ok := tok.(xml.StartElement); ok {
			rootLocal = se.Name.Local
			break
		}
	}
	if !strings.EqualFold(rootLocal, "sync-collection") {
		r.Body = io.NopCloser(bytes.NewReader(body))
		return false
	}

	user := userFromContext(r.Context())
	dp, ok := d.parsePath(r.URL.Path, user)
	if !ok || dp.resource != "" {
		http.Error(w, "invalid collection path", http.StatusForbidden)
		return true
	}
	coll, err := d.store.getCollection(r.Context(), user, d.kind, dp.collID)
	if errors.Is(err, errNotFound) {
		http.Error(w, "collection not found", http.StatusNotFound)
		return true
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return true
	}

	var req syncCollectionRequest
	if err := xml.Unmarshal(body, &req); err != nil {
		http.Error(w, "bad sync-collection request", http.StatusBadRequest)
		return true
	}

	prefix := syncTokenPfx + d.kind + ":" + user + ":" + coll.ID + ":"
	var since uint64
	initial := strings.TrimSpace(req.SyncToken) == ""
	if !initial {
		token := strings.TrimSpace(req.SyncToken)
		if !strings.HasPrefix(token, prefix) {
			w.Header().Set("Content-Type", "application/xml; charset=utf-8")
			w.WriteHeader(http.StatusForbidden)
			_, _ = io.WriteString(w, `<?xml version="1.0" encoding="utf-8"?><error xmlns="DAV:"><valid-sync-token/></error>`)
			return true
		}
		n, err := strconv.ParseUint(strings.TrimPrefix(token, prefix), 10, 64)
		if err != nil {
			w.Header().Set("Content-Type", "application/xml; charset=utf-8")
			w.WriteHeader(http.StatusForbidden)
			_, _ = io.WriteString(w, `<?xml version="1.0" encoding="utf-8"?><error xmlns="DAV:"><valid-sync-token/></error>`)
			return true
		}
		since = n
	}

	var objects []Object
	var tombstones []string
	if initial {
		objects, err = d.store.listObjects(r.Context(), user, d.kind, dp.collID)
	} else {
		objects, err = d.store.listObjectsSince(r.Context(), user, d.kind, dp.collID, since)
		if err == nil {
			tombstones, err = d.store.listTombstonesSince(r.Context(), user, d.kind, dp.collID, since)
		}
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return true
	}

	wanted := map[string]bool{"getetag": true}
	if req.Prop != nil {
		for _, p := range req.Prop.Props {
			wanted[strings.ToLower(p.XMLName.Local)] = true
		}
	}

	collPath := d.collPath(user, coll.ID)
	var b strings.Builder
	b.WriteString(`<?xml version="1.0" encoding="utf-8"?>`)
	b.WriteString(`<multistatus xmlns="DAV:">`)
	for i := range objects {
		obj := &objects[i]
		href := (&url.URL{Path: collPath + obj.Resource}).EscapedPath()
		b.WriteString(`<response><href>`)
		b.WriteString(escapeXMLText(href))
		b.WriteString(`</href><propstat><prop>`)
		if wanted["getetag"] {
			b.WriteString(`<getetag xmlns="DAV:">` + escapeXMLText(`"`+obj.ETag+`"`) + `</getetag>`)
		}
		if d.kind == kindCalendar && wanted["calendar-data"] {
			b.WriteString(`<calendar-data xmlns="` + nsCalDAV + `">` + escapeXMLText(string(obj.Data)) + `</calendar-data>`)
		}
		if d.kind == kindAddressbook && wanted["address-data"] {
			b.WriteString(`<address-data xmlns="` + nsCardDAV + `">` + escapeXMLText(string(obj.Data)) + `</address-data>`)
		}
		if wanted["getcontentlength"] {
			b.WriteString(`<getcontentlength xmlns="DAV:">` + strconv.FormatInt(obj.Size, 10) + `</getcontentlength>`)
		}
		if wanted["getlastmodified"] {
			b.WriteString(`<getlastmodified xmlns="DAV:">` + escapeXMLText(obj.ModTime.UTC().Format(http.TimeFormat)) + `</getlastmodified>`)
		}
		if wanted["getcontenttype"] {
			ct := "text/calendar"
			if d.kind == kindAddressbook {
				ct = "text/vcard"
			}
			b.WriteString(`<getcontenttype xmlns="DAV:">` + ct + `</getcontenttype>`)
		}
		b.WriteString(`</prop><status>HTTP/1.1 200 OK</status></propstat></response>`)
	}
	for _, res := range tombstones {
		href := (&url.URL{Path: collPath + res}).EscapedPath()
		b.WriteString(`<response><href>`)
		b.WriteString(escapeXMLText(href))
		b.WriteString(`</href><status>HTTP/1.1 404 Not Found</status></response>`)
	}
	b.WriteString(`<sync-token>`)
	b.WriteString(escapeXMLText(syncToken(d.kind, user, coll.ID, coll.Ctag)))
	b.WriteString(`</sync-token></multistatus>`)

	w.Header().Set("Content-Type", "application/xml; charset=utf-8")
	w.WriteHeader(http.StatusMultiStatus)
	_, _ = io.WriteString(w, b.String())
	return true
}
