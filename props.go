package main

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"
)

const (
	nsDAV        = "DAV:"
	nsCalDAV     = "urn:ietf:params:xml:ns:caldav"
	nsCardDAV    = "urn:ietf:params:xml:ns:carddav"
	nsCalServer  = "http://calendarserver.org/ns/"
	nsApple      = "http://apple.com/ns/ical/"
	syncTokenPfx = "urn:planner:sync:"
)

type davServer struct {
	store   *Store
	kind    string
	handler http.Handler
}

func (d *davServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodPost:
		if isBulkImport(r) {
			if d.kind == kindCalendar {
				(&calBackend{store: d.store}).handleBulkImport(w, r)
			} else {
				(&cardBackend{store: d.store}).handleBulkImport(w, r)
			}
			return
		}
	case http.MethodPatch:
	case "PROPPATCH":
		d.handleProppatch(w, r)
		return
	case "PROPFIND":
		d.handlePropfind(w, r)
		return
	case "REPORT":
		if d.kind == kindCalendar {
			if exclude := strings.ToUpper(strings.TrimSpace(r.Header.Get("X-Planner-Task-Exclude"))); exclude != "" {
				r = r.WithContext(context.WithValue(r.Context(), taskExcludeKey, exclude))
			}
		}
		if d.handleSyncReport(w, r) {
			return
		}
	case "MKCALENDAR":
		if d.kind == kindCalendar {
			d.handleMkcalendar(w, r)
			return
		}
	case "MOVE", "COPY":
		d.handleMoveCopy(w, r)
		return
	}
	d.handler.ServeHTTP(w, r)
}

func (d *davServer) parsePath(p, user string) (davPath, bool) {
	if d.kind == kindCalendar {
		return parseCalDAVPath(p, user)
	}
	return parseCardDAVPath(p, user)
}

func (d *davServer) principalPath(user string) string {
	if d.kind == kindCalendar {
		return calPrincipalPath(user)
	}
	return cardPrincipalPath(user)
}

func (d *davServer) collPath(user, id string) string {
	if d.kind == kindCalendar {
		return calCollPath(user, id)
	}
	return cardCollPath(user, id)
}

func normalizeDeadPath(p string) (string, bool) {
	p = strings.TrimSpace(p)
	if p == "" || !strings.HasPrefix(p, "/") {
		return "", false
	}
	clean := path.Clean(p)
	if clean == "/" {
		return "/", false
	}
	return clean + "/", true
}

type xmlProp struct {
	XMLName xml.Name
	Value   string `xml:",chardata"`
	Inner   string `xml:",innerxml"`
}

type xmlPropContainer struct {
	Props []xmlProp `xml:",any"`
}

type xmlPropstat struct {
	Prop   xmlPropContainer `xml:"prop"`
	Status string           `xml:"status"`
}

type xmlMsResponse struct {
	Href      string `xml:"href"`
	Propstats []struct {
		Prop struct {
			Inner string `xml:",innerxml"`
		} `xml:"prop"`
		Status string `xml:"status"`
	} `xml:"propstat"`
	Status string `xml:"status"`
}

type xmlMultistatus struct {
	XMLName   xml.Name        `xml:"multistatus"`
	Responses []xmlMsResponse `xml:"response"`
}

type xmlPropertyUpdate struct {
	XMLName xml.Name `xml:"propertyupdate"`
	Set     []struct {
		Prop xmlPropContainer `xml:"prop"`
	} `xml:"set"`
	Remove []struct {
		Prop xmlPropContainer `xml:"prop"`
	} `xml:"remove"`
}

func escapeXMLText(s string) string {
	var b bytes.Buffer
	_ = xml.EscapeText(&b, []byte(s))
	return b.String()
}

func escapeXMLAttr(s string) string {
	b := escapeXMLText(s)
	b = strings.ReplaceAll(b, `&#34;`, "&quot;")
	return strings.ReplaceAll(b, `&#39;`, "&apos;")
}

func propKeySpaceLocal(p xmlProp) (string, string) {
	return p.XMLName.Space, p.XMLName.Local
}

func isProp(p xmlProp, space, local string) bool {
	return p.XMLName.Space == space && strings.EqualFold(p.XMLName.Local, local)
}

func buildPropstatXML(props []xmlProp, status string) string {
	var b strings.Builder
	b.WriteString("<propstat><prop>")
	for _, p := range props {
		b.WriteString(propEmptyXML(p.XMLName.Space, p.XMLName.Local))
	}
	b.WriteString("</prop><status>")
	b.WriteString(escapeXMLText(status))
	b.WriteString("</status></propstat>")
	return b.String()
}

func propEmptyXML(space, local string) string {
	if space == "" {
		return "<" + local + "/>"
	}
	return "<" + local + ` xmlns="` + escapeXMLAttr(space) + `"/>`
}

func (d *davServer) handleProppatch(w http.ResponseWriter, r *http.Request) {
	user := userFromContext(r.Context())
	if user == "" {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 4<<20))
	if err != nil {
		http.Error(w, "bad body", http.StatusBadRequest)
		return
	}
	var update xmlPropertyUpdate
	if err := xml.Unmarshal(body, &update); err != nil {
		http.Error(w, "bad propertyupdate", http.StatusBadRequest)
		return
	}

	deadPath, ok := normalizeDeadPath(r.URL.Path)
	if !ok {
		http.Error(w, "bad path", http.StatusForbidden)
		return
	}

	dp, isColl := d.parsePath(r.URL.Path, user)
	isPrincipal := r.URL.Path == d.principalPath(user)
	isCollection := isColl && dp.resource == ""

	var coll *Collection
	if isCollection {
		coll, err = d.store.getCollection(r.Context(), user, d.kind, dp.collID)
		if errors.Is(err, errNotFound) {
			http.Error(w, "collection not found", http.StatusNotFound)
			return
		}
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
	} else if !isPrincipal {
		http.Error(w, "properties can only be set on collections or the principal", http.StatusForbidden)
		return
	}

	var sets []deadProp
	var removes []deadPropKey
	var requested []xmlProp
	collChanged := false

	apply := func(remove bool, prop xmlProp) {
		requested = append(requested, prop)
		local := strings.ToLower(prop.XMLName.Local)
		if isCollection {
			switch local {
			case "displayname":
				if !remove {
					coll.Name = strings.TrimSpace(prop.Value)
				}
				collChanged = true
				return
			case "calendar-color":
				if remove {
					coll.Color = ""
				} else {
					coll.Color = strings.TrimSpace(prop.Value)
				}
				collChanged = true
				return
			case "calendar-description", "addressbook-description":
				if !remove {
					coll.Description = prop.Value
				} else {
					coll.Description = ""
				}
				collChanged = true
				return
			}
		}
		if remove {
			removes = append(removes, deadPropKey{Space: prop.XMLName.Space, Local: prop.XMLName.Local})
		} else {
			raw := prop.Inner
			if raw == "" {
				raw = escapeXMLText(prop.Value)
			}
			sets = append(sets, deadProp{Space: prop.XMLName.Space, Local: prop.XMLName.Local, Raw: raw})
		}
	}

	for _, set := range update.Set {
		for _, p := range set.Prop.Props {
			apply(false, p)
		}
	}
	for _, rem := range update.Remove {
		for _, p := range rem.Prop.Props {
			apply(true, p)
		}
	}

	if collChanged {
		if err := d.store.updateCollection(r.Context(), *coll); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
	}
	if len(sets) > 0 || len(removes) > 0 {
		if err := d.store.setDeadProps(r.Context(), user, deadPath, sets, removes); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
	}

	href := (&url.URL{Path: r.URL.Path}).EscapedPath()
	var b strings.Builder
	b.WriteString(`<?xml version="1.0" encoding="utf-8"?>`)
	b.WriteString(`<d:multistatus xmlns:d="DAV:"><d:response><d:href>`)
	b.WriteString(escapeXMLText(href))
	b.WriteString(`</d:href>`)
	if len(requested) > 0 {
		b.WriteString(buildPropstatXML(requested, "HTTP/1.1 200 OK"))
	} else {
		b.WriteString(`<d:propstat><d:prop/><d:status>HTTP/1.1 200 OK</d:status></d:propstat>`)
	}
	b.WriteString(`</d:response></d:multistatus>`)
	w.Header().Set("Content-Type", "application/xml; charset=utf-8")
	w.WriteHeader(http.StatusMultiStatus)
	_, _ = io.WriteString(w, b.String())
}

type xmlPropfindReq struct {
	XMLName  xml.Name         `xml:"propfind"`
	Prop     xmlPropContainer `xml:"prop"`
	AllProp  *struct{}        `xml:"allprop"`
	PropName *struct{}        `xml:"prop-name"`
}

func (d *davServer) handlePropfind(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(io.LimitReader(r.Body, 4<<20))
	r.Body = io.NopCloser(bytes.NewReader(body))

	var req xmlPropfindReq
	if len(bytes.TrimSpace(body)) == 0 {
		req.AllProp = &struct{}{}
	} else {
		_ = xml.Unmarshal(body, &req)
	}

	rec := httptest.NewRecorder()
	d.handler.ServeHTTP(rec, r)

	respBody := rec.Body.Bytes()
	contentType := rec.Header().Get("Content-Type")
	if rec.Code != http.StatusMultiStatus || len(respBody) == 0 {
		copyRecorderToResponse(w, rec)
		return
	}

	additions, addedLocals, ok := d.propfindAdditions(r, &req)
	if !ok || len(additions) == 0 {
		copyRecorderToResponse(w, rec)
		return
	}

	updated, err := injectPropfindProps(respBody, r.URL.Path, additions, addedLocals)
	if err != nil {
		copyRecorderToResponse(w, rec)
		return
	}
	for k, vals := range rec.Header() {
		if strings.EqualFold(k, "Content-Length") {
			continue
		}
		w.Header()[k] = vals
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(updated)))
	w.Header().Set("Content-Type", contentType)
	w.WriteHeader(rec.Code)
	_, _ = w.Write(updated)
}

func copyRecorderToResponse(w http.ResponseWriter, rec *httptest.ResponseRecorder) {
	for k, vals := range rec.Header() {
		w.Header()[k] = vals
	}
	w.WriteHeader(rec.Code)
	_, _ = w.Write(rec.Body.Bytes())
}

func (d *davServer) propfindAdditions(r *http.Request, req *xmlPropfindReq) ([]string, map[string]bool, bool) {
	user := userFromContext(r.Context())
	if user == "" {
		return nil, nil, false
	}
	allProp := req != nil && req.AllProp != nil
	requested := map[[2]string]bool{}
	if req != nil {
		for _, p := range req.Prop.Props {
			requested[[2]string{p.XMLName.Space, p.XMLName.Local}] = true
		}
	}
	wants := func(space, local string) bool {
		if allProp {
			return true
		}
		if requested[[2]string{space, local}] {
			return true
		}
		for k := range requested {
			if strings.EqualFold(k[1], local) && k[0] == space {
				return true
			}
		}
		return false
	}

	deadPath, ok := normalizeDeadPath(r.URL.Path)
	if !ok {
		return nil, nil, false
	}
	deadProps, err := d.store.getDeadProps(r.Context(), user, deadPath)
	if err != nil {
		return nil, nil, false
	}

	var extras []string
	addedLocals := map[string]bool{}
	dp, isColl := d.parsePath(r.URL.Path, user)
	if isColl && dp.resource == "" {
		coll, err := d.store.getCollection(r.Context(), user, d.kind, dp.collID)
		if err != nil {
			return nil, nil, false
		}
		if wants(nsCalServer, "getctag") {
			extras = append(extras, `<getctag xmlns="`+nsCalServer+`">`+strconv.FormatUint(coll.Ctag, 10)+`</getctag>`)
			addedLocals["getctag"] = true
		}
		if wants(nsDAV, "sync-token") {
			extras = append(extras, `<sync-token xmlns="`+nsDAV+`">`+escapeXMLText(syncToken(d.kind, user, coll.ID, coll.Ctag))+`</sync-token>`)
			addedLocals["sync-token"] = true
		}
	}
	for _, p := range deadProps {
		if allProp || requested[[2]string{p.Space, p.Local}] || wants(p.Space, p.Local) {
			extras = append(extras, `<`+p.Local+` xmlns="`+escapeXMLAttr(p.Space)+`">`+p.Raw+`</`+p.Local+`>`)
			addedLocals[strings.ToLower(p.Local)] = true
		}
	}
	return extras, addedLocals, true
}

func propOnlyContains(raw string, locals map[string]bool) bool {
	dec := xml.NewDecoder(strings.NewReader("<root>" + raw + "</root>"))
	found := false
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		se, ok := tok.(xml.StartElement)
		if !ok || se.Name.Local == "root" {
			continue
		}
		found = true
		if !locals[strings.ToLower(se.Name.Local)] {
			return false
		}
	}
	return found
}

func injectPropfindProps(body []byte, reqPath string, additions []string, addedLocals map[string]bool) ([]byte, error) {
	var ms xmlMultistatus
	if err := xml.Unmarshal(body, &ms); err != nil {
		return nil, err
	}
	if len(ms.Responses) == 0 {
		return nil, errors.New("empty multistatus")
	}
	joined := strings.Join(additions, "")
	target := reqPath
	var out bytes.Buffer
	out.WriteString(`<?xml version="1.0" encoding="UTF-8"?>`)
	out.WriteString(`<multistatus xmlns="DAV:">`)
	for _, resp := range ms.Responses {
		href := resp.Href
		matched := href == target || strings.TrimSuffix(href, "/") == strings.TrimSuffix(target, "/")
		if strings.HasPrefix(href, "http") {
			if u, err := url.Parse(href); err == nil &&
				(u.Path == target || strings.TrimSuffix(u.Path, "/") == strings.TrimSuffix(target, "/")) {
				matched = true
			}
		}
		out.WriteString(`<response><href>`)
		out.WriteString(escapeXMLText(href))
		out.WriteString(`</href>`)
		injected := false
		for _, ps := range resp.Propstats {
			status := strings.TrimSpace(ps.Status)
			isOK := strings.Contains(status, " 200 ")
			if !isOK && propOnlyContains(ps.Prop.Inner, addedLocals) {
				continue
			}
			out.WriteString(`<propstat><prop>`)
			out.WriteString(ps.Prop.Inner)
			if matched && isOK && !injected {
				out.WriteString(joined)
				injected = true
			}
			out.WriteString(`</prop><status>`)
			out.WriteString(escapeXMLText(status))
			out.WriteString(`</status></propstat>`)
		}
		if matched && !injected {
			out.WriteString(`<propstat><prop>`)
			out.WriteString(joined)
			out.WriteString(`</prop><status>HTTP/1.1 200 OK</status></propstat>`)
		}
		if resp.Status != "" {
			out.WriteString(`<status>`)
			out.WriteString(escapeXMLText(resp.Status))
			out.WriteString(`</status>`)
		}
		out.WriteString(`</response>`)
	}
	out.WriteString(`</multistatus>`)
	return out.Bytes(), nil
}

func (d *davServer) handleMkcalendar(w http.ResponseWriter, r *http.Request) {
	user := userFromContext(r.Context())
	dp, ok := parseCalDAVPath(r.URL.Path, user)
	if !ok || dp.resource != "" {
		http.Error(w, "invalid calendar path", http.StatusForbidden)
		return
	}
	if _, err := d.store.getCollection(r.Context(), user, kindCalendar, dp.collID); err == nil {
		http.Error(w, "already exists", http.StatusMethodNotAllowed)
		return
	}
	body, _ := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	var setProps xmlPropContainer
	if len(bytes.TrimSpace(body)) > 0 {
		var mk struct {
			Set []struct {
				Prop xmlPropContainer `xml:"prop"`
			} `xml:"set"`
		}
		if err := xml.Unmarshal(body, &mk); err == nil {
			for _, s := range mk.Set {
				setProps.Props = append(setProps.Props, s.Prop.Props...)
			}
		}
	}
	coll := Collection{
		User:       user,
		Kind:       kindCalendar,
		ID:         dp.collID,
		Name:       dp.collID,
		Components: "VEVENT,VTODO",
	}
	for _, p := range setProps.Props {
		switch strings.ToLower(p.XMLName.Local) {
		case "displayname":
			if v := strings.TrimSpace(p.Value); v != "" {
				coll.Name = v
			}
		case "calendar-color":
			coll.Color = strings.TrimSpace(p.Value)
		case "calendar-description":
			coll.Description = p.Value
		}
	}
	if err := d.store.createCollection(r.Context(), coll); err != nil {
		if errors.Is(err, errExists) {
			http.Error(w, "already exists", http.StatusMethodNotAllowed)
			return
		}
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusCreated)
}

func (d *davServer) handleMoveCopy(w http.ResponseWriter, r *http.Request) {
	user := userFromContext(r.Context())
	src, ok := d.parsePath(r.URL.Path, user)
	if !ok || src.resource == "" {
		http.Error(w, "MOVE/COPY only supported for objects", http.StatusNotImplemented)
		return
	}
	destHeader := r.Header.Get("Destination")
	if destHeader == "" {
		http.Error(w, "missing Destination", http.StatusBadRequest)
		return
	}
	u, err := url.Parse(destHeader)
	if err != nil {
		http.Error(w, "bad Destination", http.StatusBadRequest)
		return
	}
	destPath := u.Path
	if destPath == "" && strings.HasPrefix(destHeader, "/") {
		destPath = destHeader
	}
	if unescaped, err := url.PathUnescape(destPath); err == nil {
		destPath = unescaped
	}
	dest, ok := d.parsePath(destPath, user)
	if !ok || dest.resource == "" {
		http.Error(w, "invalid destination", http.StatusBadRequest)
		return
	}
	srcObj, err := d.store.getObject(r.Context(), user, d.kind, src.collID, src.resource)
	if errors.Is(err, errNotFound) {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if _, err := d.store.getCollection(r.Context(), user, d.kind, dest.collID); err != nil {
		if errors.Is(err, errNotFound) {
			http.Error(w, "destination collection not found", http.StatusConflict)
			return
		}
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	_, destErr := d.store.getObject(r.Context(), user, d.kind, dest.collID, dest.resource)
	destExists := destErr == nil
	if destExists && strings.EqualFold(r.Header.Get("Overwrite"), "F") {
		http.Error(w, "destination exists", http.StatusPreconditionFailed)
		return
	}
	if destErr != nil && !errors.Is(destErr, errNotFound) {
		http.Error(w, destErr.Error(), http.StatusInternalServerError)
		return
	}
	samePlace := src.collID == dest.collID && src.resource == dest.resource
	if r.Method == "MOVE" && !samePlace {
		if err := d.store.deleteObject(r.Context(), user, d.kind, src.collID, src.resource); err != nil && !errors.Is(err, errNotFound) {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
	}
	if !samePlace {
		conflict, err := d.store.uidConflict(r.Context(), user, d.kind, dest.collID, srcObj.UID, dest.resource)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		if conflict {
			http.Error(w, "uid conflict", http.StatusConflict)
			return
		}
		now := time.Now().UTC().Truncate(time.Microsecond)
		if err := d.store.putObject(r.Context(), user, d.kind, dest.collID, dest.resource, srcObj.UID, srcObj.ETag, now, srcObj.Data); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
	}
	if destExists {
		w.WriteHeader(http.StatusNoContent)
	} else {
		w.WriteHeader(http.StatusCreated)
	}
}
