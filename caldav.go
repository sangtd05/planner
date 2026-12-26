package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/emersion/go-ical"
	"github.com/emersion/go-webdav"
	"github.com/emersion/go-webdav/caldav"
)

const calPrefix = "/caldav"

var (
	safeSegmentRE  = regexp.MustCompile(`^[A-Za-z0-9._@-]{1,100}$`)
	safeResourceRE = regexp.MustCompile(`^[A-Za-z0-9._@-]{1,255}$`)
)

func validSegment(s string) bool {
	return safeSegmentRE.MatchString(s) && s != "." && s != ".."
}

func validResource(s string) bool {
	return safeResourceRE.MatchString(s) && s != "." && s != ".." && !strings.Contains(s, "/")
}

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func resourceNameForUID(uid, suffix string) string {
	if validSegment(uid) {
		return uid + suffix
	}
	return sha256Hex([]byte(uid)) + suffix
}

type calBackend struct {
	store *Store
}

type davPath struct {
	user     string
	collID   string
	resource string
}

func parseCalDAVPath(p, user string) (davPath, bool) {
	parts := strings.Split(strings.Trim(p, "/"), "/")
	if len(parts) < 4 || len(parts) > 5 || parts[0] != "caldav" || parts[2] != "calendars" {
		return davPath{}, false
	}
	if parts[1] != user || !validSegment(parts[3]) {
		return davPath{}, false
	}
	out := davPath{user: user, collID: parts[3]}
	if len(parts) == 5 {
		if !validResource(parts[4]) {
			return davPath{}, false
		}
		out.resource = parts[4]
	}
	return out, true
}

func calPrincipalPath(user string) string { return calPrefix + "/" + user + "/" }
func calHomePath(user string) string      { return calPrefix + "/" + user + "/calendars/" }
func calCollPath(user, id string) string  { return calPrefix + "/" + user + "/calendars/" + id + "/" }

func (b *calBackend) CurrentUserPrincipal(ctx context.Context) (string, error) {
	user := userFromContext(ctx)
	if user == "" {
		return "", webdav.NewHTTPError(401, errors.New("no user"))
	}
	return calPrincipalPath(user), nil
}

func (b *calBackend) CalendarHomeSetPath(ctx context.Context) (string, error) {
	user := userFromContext(ctx)
	if user == "" {
		return "", webdav.NewHTTPError(401, errors.New("no user"))
	}
	return calHomePath(user), nil
}

func (b *calBackend) calendarFromCollection(c Collection) caldav.Calendar {
	return caldav.Calendar{
		Path:                  calCollPath(c.User, c.ID),
		Name:                  c.Name,
		Description:           c.Description,
		Color:                 c.Color,
		SupportedComponentSet: c.ComponentList(),
	}
}

func (b *calBackend) ListCalendars(ctx context.Context) ([]caldav.Calendar, error) {
	user := userFromContext(ctx)
	colls, err := b.store.listCollections(ctx, user, kindCalendar)
	if err != nil {
		return nil, err
	}
	out := make([]caldav.Calendar, 0, len(colls))
	for _, c := range colls {
		out = append(out, b.calendarFromCollection(c))
	}
	return out, nil
}

func (b *calBackend) GetCalendar(ctx context.Context, path string) (*caldav.Calendar, error) {
	user := userFromContext(ctx)
	dp, ok := parseCalDAVPath(path, user)
	if !ok || dp.resource != "" {
		return nil, webdav.NewHTTPError(404, errNotFound)
	}
	c, err := b.store.getCollection(ctx, user, kindCalendar, dp.collID)
	if errors.Is(err, errNotFound) {
		return nil, webdav.NewHTTPError(404, errNotFound)
	}
	if err != nil {
		return nil, err
	}
	cal := b.calendarFromCollection(*c)
	return &cal, nil
}

func (b *calBackend) CreateCalendar(ctx context.Context, calendar *caldav.Calendar) error {
	user := userFromContext(ctx)
	dp, ok := parseCalDAVPath(calendar.Path, user)
	if !ok || dp.resource != "" {
		return webdav.NewHTTPError(403, errors.New("invalid calendar path"))
	}
	name := calendar.Name
	if name == "" {
		name = dp.collID
	}
	components := calendar.SupportedComponentSet
	if len(components) == 0 {
		components = []string{ical.CompEvent, ical.CompToDo}
	}
	err := b.store.createCollection(ctx, Collection{
		User:        user,
		Kind:        kindCalendar,
		ID:          dp.collID,
		Name:        name,
		Description: calendar.Description,
		Color:       calendar.Color,
		Components:  strings.Join(components, ","),
	})
	if errors.Is(err, errExists) {
		return webdav.NewHTTPError(405, err)
	}
	return err
}

func decodeCalendarObject(row Object, path string) (*caldav.CalendarObject, error) {
	cal, err := ical.NewDecoder(bytes.NewReader(row.Data)).Decode()
	if err != nil {
		return nil, err
	}
	return &caldav.CalendarObject{
		Path:          path,
		ModTime:       row.ModTime,
		ContentLength: int64(len(row.Data)),
		ETag:          row.ETag,
		Data:          cal,
	}, nil
}

func (b *calBackend) GetCalendarObject(ctx context.Context, path string, req *caldav.CalendarCompRequest) (*caldav.CalendarObject, error) {
	user := userFromContext(ctx)
	dp, ok := parseCalDAVPath(path, user)
	if !ok || dp.resource == "" {
		return nil, webdav.NewHTTPError(404, errNotFound)
	}
	row, err := b.store.getObject(ctx, user, kindCalendar, dp.collID, dp.resource)
	if errors.Is(err, errNotFound) {
		return nil, webdav.NewHTTPError(404, errNotFound)
	}
	if err != nil {
		return nil, err
	}
	return decodeCalendarObject(*row, path)
}

func (b *calBackend) ListCalendarObjects(ctx context.Context, path string, req *caldav.CalendarCompRequest) ([]caldav.CalendarObject, error) {
	user := userFromContext(ctx)
	dp, ok := parseCalDAVPath(path, user)
	if !ok || dp.resource != "" {
		return nil, webdav.NewHTTPError(404, errNotFound)
	}
	if _, err := b.store.getCollection(ctx, user, kindCalendar, dp.collID); err != nil {
		if errors.Is(err, errNotFound) {
			return nil, webdav.NewHTTPError(404, errNotFound)
		}
		return nil, err
	}
	rows, err := b.store.listObjects(ctx, user, kindCalendar, dp.collID)
	if err != nil {
		return nil, err
	}
	base := calCollPath(user, dp.collID)
	out := make([]caldav.CalendarObject, 0, len(rows))
	for _, row := range rows {
		co, err := decodeCalendarObject(row, base+row.Resource)
		if err != nil {
			continue
		}
		out = append(out, *co)
	}
	return out, nil
}

func (b *calBackend) QueryCalendarObjects(ctx context.Context, path string, query *caldav.CalendarQuery) ([]caldav.CalendarObject, error) {
	all, err := b.ListCalendarObjects(ctx, path, nil)
	if err != nil {
		return nil, err
	}
	if query == nil {
		return all, nil
	}
	exclude, _ := ctx.Value(taskExcludeKey).(string)
	out := make([]caldav.CalendarObject, 0, len(all))
	for i := range all {
		if !matchCalendarQuery(all[i].Data, &query.CompFilter) {
			continue
		}
		if exclude != "" && taskStatusOf(all[i].Data) == exclude {
			continue
		}
		out = append(out, all[i])
	}
	return out, nil
}

func checkObjectPreconditions(existing *Object, opts *caldav.PutCalendarObjectOptions) bool {
	if opts == nil {
		return true
	}
	if opts.IfNoneMatch.IsSet() {
		if existing != nil {
			if opts.IfNoneMatch.IsWildcard() {
				return false
			}
			if match, err := opts.IfNoneMatch.MatchETag(existing.ETag); err == nil && match {
				return false
			}
		}
	}
	if opts.IfMatch.IsSet() {
		if existing == nil {
			return false
		}
		if !opts.IfMatch.IsWildcard() {
			match, err := opts.IfMatch.MatchETag(existing.ETag)
			if err != nil || !match {
				return false
			}
		}
	}
	return true
}

func (b *calBackend) PutCalendarObject(ctx context.Context, path string, calendar *ical.Calendar, opts *caldav.PutCalendarObjectOptions) (*caldav.CalendarObject, error) {
	user := userFromContext(ctx)
	dp, ok := parseCalDAVPath(path, user)
	if !ok || dp.resource == "" {
		return nil, webdav.NewHTTPError(403, errors.New("invalid calendar object path"))
	}
	coll, err := b.store.getCollection(ctx, user, kindCalendar, dp.collID)
	if errors.Is(err, errNotFound) {
		return nil, webdav.NewHTTPError(404, errNotFound)
	}
	if err != nil {
		return nil, err
	}
	eventType, uid, err := caldav.ValidateCalendarObject(calendar)
	if err != nil {
		return nil, webdav.NewHTTPError(400, err)
	}
	allowed := coll.ComponentList()
	if len(allowed) > 0 && eventType != "" {
		ok := false
		for _, comp := range allowed {
			if strings.EqualFold(comp, eventType) {
				ok = true
				break
			}
		}
		if !ok {
			return nil, webdav.NewHTTPError(403, errors.New("component not supported by calendar"))
		}
	}

	var existing *Object
	existing, err = b.store.getObject(ctx, user, kindCalendar, dp.collID, dp.resource)
	if errors.Is(err, errNotFound) {
		existing = nil
	} else if err != nil {
		return nil, err
	}
	if !checkObjectPreconditions(existing, opts) {
		return nil, webdav.NewHTTPError(412, errors.New("precondition failed"))
	}
	conflict, err := b.store.uidConflict(ctx, user, kindCalendar, dp.collID, uid, dp.resource)
	if err != nil {
		return nil, err
	}
	if conflict {
		return nil, webdav.NewHTTPError(409, errors.New("uid conflict"))
	}

	var buf bytes.Buffer
	if err := ical.NewEncoder(&buf).Encode(calendar); err != nil {
		return nil, webdav.NewHTTPError(400, err)
	}
	data := buf.Bytes()
	etag := sha256Hex(data)
	now := time.Now().UTC().Truncate(time.Microsecond)
	if err := b.store.putObject(ctx, user, kindCalendar, dp.collID, dp.resource, uid, etag, now, data); err != nil {
		if errors.Is(err, errNotFound) {
			return nil, webdav.NewHTTPError(404, errNotFound)
		}
		return nil, err
	}
	return &caldav.CalendarObject{
		Path:          path,
		ModTime:       now,
		ContentLength: int64(len(data)),
		ETag:          etag,
		Data:          calendar,
	}, nil
}

func (b *calBackend) DeleteCalendarObject(ctx context.Context, path string) error {
	user := userFromContext(ctx)
	dp, ok := parseCalDAVPath(path, user)
	if !ok {
		return webdav.NewHTTPError(404, errNotFound)
	}
	if dp.resource == "" {
		err := b.store.deleteCollection(ctx, user, kindCalendar, dp.collID)
		if errors.Is(err, errNotFound) {
			return webdav.NewHTTPError(404, errNotFound)
		}
		return err
	}
	err := b.store.deleteObject(ctx, user, kindCalendar, dp.collID, dp.resource)
	if errors.Is(err, errNotFound) {
		return webdav.NewHTTPError(404, errNotFound)
	}
	return err
}
