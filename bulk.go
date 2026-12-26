package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/emersion/go-ical"
	"github.com/emersion/go-vcard"
	"github.com/emersion/go-webdav/caldav"
)

const bulkImportContentType = "application/vnd.planner.bulk-import+json"

type bulkRequest struct {
	Items []string `json:"items"`
}

type bulkResponse struct {
	Created int `json:"created"`
	Exists  int `json:"exists"`
	Failed  int `json:"failed"`
}

func isBulkImport(r *http.Request) bool {
	ct := r.Header.Get("Content-Type")
	if i := strings.IndexByte(ct, ';'); i >= 0 {
		ct = ct[:i]
	}
	return r.Method == http.MethodPost && strings.EqualFold(strings.TrimSpace(ct), bulkImportContentType)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (b *calBackend) handleBulkImport(w http.ResponseWriter, r *http.Request) {
	user := userFromContext(r.Context())
	dp, ok := parseCalDAVPath(r.URL.Path, user)
	if !ok || dp.resource != "" {
		http.Error(w, "bad collection path", http.StatusBadRequest)
		return
	}
	if _, err := b.store.getCollection(r.Context(), user, kindCalendar, dp.collID); err != nil {
		if errors.Is(err, errNotFound) {
			http.Error(w, "collection not found", http.StatusNotFound)
			return
		}
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 64<<20))
	if err != nil {
		http.Error(w, "bad body", http.StatusBadRequest)
		return
	}
	var req bulkRequest
	if err := json.Unmarshal(body, &req); err != nil || req.Items == nil {
		http.Error(w, "bad json", http.StatusBadRequest)
		return
	}

	resp := bulkResponse{}
	for _, item := range req.Items {
		cal, err := ical.NewDecoder(strings.NewReader(item)).Decode()
		if err != nil {
			resp.Failed++
			continue
		}
		_, uid, err := caldav.ValidateCalendarObject(cal)
		if err != nil || uid == "" {
			resp.Failed++
			continue
		}
		resource := resourceNameForUID(uid, ".ics")
		if !validResource(resource) {
			resp.Failed++
			continue
		}
		if _, err := b.store.getObject(r.Context(), user, kindCalendar, dp.collID, resource); err == nil {
			resp.Exists++
			continue
		} else if !errors.Is(err, errNotFound) {
			resp.Failed++
			continue
		}
		conflict, err := b.store.uidConflict(r.Context(), user, kindCalendar, dp.collID, uid, resource)
		if err != nil || conflict {
			resp.Failed++
			continue
		}
		var buf bytes.Buffer
		if err := ical.NewEncoder(&buf).Encode(cal); err != nil {
			resp.Failed++
			continue
		}
		data := buf.Bytes()
		now := time.Now().UTC().Truncate(time.Microsecond)
		if err := b.store.putObject(r.Context(), user, kindCalendar, dp.collID, resource, uid, sha256Hex(data), now, data); err != nil {
			resp.Failed++
			continue
		}
		resp.Created++
	}
	writeJSON(w, http.StatusOK, resp)
}

func (b *cardBackend) handleBulkImport(w http.ResponseWriter, r *http.Request) {
	user := userFromContext(r.Context())
	dp, ok := parseCardDAVPath(r.URL.Path, user)
	if !ok || dp.resource != "" {
		http.Error(w, "bad collection path", http.StatusBadRequest)
		return
	}
	if _, err := b.store.getCollection(r.Context(), user, kindAddressbook, dp.collID); err != nil {
		if errors.Is(err, errNotFound) {
			http.Error(w, "collection not found", http.StatusNotFound)
			return
		}
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 64<<20))
	if err != nil {
		http.Error(w, "bad body", http.StatusBadRequest)
		return
	}
	var req bulkRequest
	if err := json.Unmarshal(body, &req); err != nil || req.Items == nil {
		http.Error(w, "bad json", http.StatusBadRequest)
		return
	}

	resp := bulkResponse{}
	for _, item := range req.Items {
		card, err := vcard.NewDecoder(strings.NewReader(item)).Decode()
		if err != nil {
			resp.Failed++
			continue
		}
		uid := card.Value(vcard.FieldUID)
		if uid == "" {
			resp.Failed++
			continue
		}
		resource := resourceNameForUID(uid, ".vcf")
		if !validResource(resource) {
			resp.Failed++
			continue
		}
		if _, err := b.store.getObject(r.Context(), user, kindAddressbook, dp.collID, resource); err == nil {
			resp.Exists++
			continue
		} else if !errors.Is(err, errNotFound) {
			resp.Failed++
			continue
		}
		conflict, err := b.store.uidConflict(r.Context(), user, kindAddressbook, dp.collID, uid, resource)
		if err != nil || conflict {
			resp.Failed++
			continue
		}
		var buf bytes.Buffer
		if err := vcard.NewEncoder(&buf).Encode(card); err != nil {
			resp.Failed++
			continue
		}
		data := buf.Bytes()
		now := time.Now().UTC().Truncate(time.Microsecond)
		if err := b.store.putObject(r.Context(), user, kindAddressbook, dp.collID, resource, uid, sha256Hex(data), now, data); err != nil {
			resp.Failed++
			continue
		}
		resp.Created++
	}
	writeJSON(w, http.StatusOK, resp)
}
