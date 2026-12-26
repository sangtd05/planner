package main

import (
	"bytes"
	"errors"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/emersion/go-ical"
)

type taskQueryItem struct {
	Href     string `json:"href"`
	Calendar string `json:"calendar"`
	ETag     string `json:"etag"`
	ICS      string `json:"ics"`
}

type taskQueryResponse struct {
	Items   []taskQueryItem `json:"items"`
	Total   int             `json:"total"`
	HasMore bool            `json:"hasMore"`
}

type storedTask struct {
	item     taskQueryItem
	status   string
	title    string
	uid      string
	due      time.Time
	priority int
}

var taskStatuses = map[string]bool{
	"NEEDS-ACTION": true,
	"IN-PROCESS":   true,
	"COMPLETED":    true,
	"CANCELLED":    true,
}

func masterVtodo(cal *ical.Calendar) *ical.Component {
	if cal == nil || cal.Component == nil {
		return nil
	}
	var fallback *ical.Component
	for _, child := range cal.Children {
		if !strings.EqualFold(child.Name, ical.CompToDo) {
			continue
		}
		if child.Props.Get("RECURRENCE-ID") == nil {
			return child
		}
		if fallback == nil {
			fallback = child
		}
	}
	return fallback
}

func taskStatusOf(cal *ical.Calendar) string {
	vtodo := masterVtodo(cal)
	if vtodo == nil {
		return ""
	}
	raw, err := vtodo.Props.Text(ical.PropStatus)
	if err == nil {
		status := strings.ToUpper(strings.TrimSpace(raw))
		if taskStatuses[status] {
			return status
		}
	}
	if vtodo.Props.Get("COMPLETED") != nil {
		return "COMPLETED"
	}
	return "NEEDS-ACTION"
}

func priorityRank(p int) int {
	if p >= 1 && p <= 9 {
		return p
	}
	return 10
}

func handleTaskQuery(store *Store, w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	user := userFromContext(r.Context())
	if user == "" {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	status := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("status")))
	if !taskStatuses[status] {
		http.Error(w, "invalid status", http.StatusBadRequest)
		return
	}
	limit := 25
	if raw := r.URL.Query().Get("limit"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			limit = n
		}
	}
	if limit > 200 {
		limit = 200
	}
	offset := 0
	if raw := r.URL.Query().Get("offset"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 0 {
			offset = n
		}
	}

	colls, err := store.listCollections(r.Context(), user, kindCalendar)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	var matched []storedTask
	for _, coll := range colls {
		allowed := coll.ComponentList()
		if len(allowed) > 0 {
			ok := false
			for _, comp := range allowed {
				if strings.EqualFold(comp, ical.CompToDo) {
					ok = true
					break
				}
			}
			if !ok {
				continue
			}
		}
		rows, err := store.listObjects(r.Context(), user, kindCalendar, coll.ID)
		if err != nil {
			if errors.Is(err, errNotFound) {
				continue
			}
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		base := calCollPath(user, coll.ID)
		for _, row := range rows {
			cal, err := ical.NewDecoder(bytes.NewReader(row.Data)).Decode()
			if err != nil {
				continue
			}
			if taskStatusOf(cal) != status {
				continue
			}
			vtodo := masterVtodo(cal)
			title, _ := vtodo.Props.Text(ical.PropSummary)
			priority := 0
			if raw, err := vtodo.Props.Text(ical.PropPriority); err == nil {
				priority, _ = strconv.Atoi(strings.TrimSpace(raw))
			}
			var due time.Time
			if prop := vtodo.Props.Get(ical.PropDue); prop != nil {
				if parsed, err := prop.DateTime(time.UTC); err == nil {
					due = parsed
				}
			}
			matched = append(matched, storedTask{
				item: taskQueryItem{
					Href:     base + row.Resource,
					Calendar: base,
					ETag:     `"` + row.ETag + `"`,
					ICS:      string(row.Data),
				},
				status:   status,
				title:    title,
				uid:      row.UID,
				due:      due,
				priority: priority,
			})
		}
	}

	sort.SliceStable(matched, func(i, j int) bool {
		a, b := matched[i], matched[j]
		if !a.due.Equal(b.due) {
			if a.due.IsZero() {
				return false
			}
			if b.due.IsZero() {
				return true
			}
			return a.due.Before(b.due)
		}
		pa, pb := priorityRank(a.priority), priorityRank(b.priority)
		if pa != pb {
			return pa < pb
		}
		ta, tb := strings.ToLower(a.title), strings.ToLower(b.title)
		if ta != tb {
			return ta < tb
		}
		return a.uid < b.uid
	})

	total := len(matched)
	if offset > total {
		offset = total
	}
	end := offset + limit
	if end > total {
		end = total
	}
	items := make([]taskQueryItem, 0, end-offset)
	for _, task := range matched[offset:end] {
		items = append(items, task.item)
	}
	writeJSON(w, http.StatusOK, taskQueryResponse{
		Items:   items,
		Total:   total,
		HasMore: end < total,
	})
}
