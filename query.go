package main

import (
	"strings"
	"time"

	"github.com/emersion/go-ical"
	"github.com/emersion/go-vcard"
	"github.com/emersion/go-webdav/caldav"
	"github.com/emersion/go-webdav/carddav"
)

func matchCalendarQuery(cal *ical.Calendar, f *caldav.CompFilter) bool {
	if f == nil {
		return true
	}
	for _, cf := range f.Comps {
		present := false
		for _, child := range cal.Children {
			if matchComponent(child, &cf) {
				present = true
				break
			}
		}
		if cf.IsNotDefined {
			if present {
				return false
			}
		} else if !present {
			return false
		}
	}
	return true
}

func matchComponent(c *ical.Component, cf *caldav.CompFilter) bool {
	if cf.IsNotDefined {
		return false
	}
	if cf.Name != "" && !strings.EqualFold(c.Name, cf.Name) {
		return false
	}
	if !cf.Start.IsZero() || !cf.End.IsZero() {
		if !componentInRange(c, cf.Start, cf.End) {
			return false
		}
	}
	for i := range cf.Props {
		if !matchProp(c, &cf.Props[i]) {
			return false
		}
	}
	for _, sub := range cf.Comps {
		present := false
		for _, child := range c.Children {
			if matchComponent(child, &sub) {
				present = true
				break
			}
		}
		if sub.IsNotDefined {
			if present {
				return false
			}
		} else if !present {
			return false
		}
	}
	return true
}

func matchProp(c *ical.Component, pf *caldav.PropFilter) bool {
	props := c.Props.Values(pf.Name)
	exists := len(props) > 0
	if pf.IsNotDefined {
		return !exists
	}
	if !exists {
		return false
	}
	if pf.TextMatch != nil {
		needle := strings.ToLower(pf.TextMatch.Text)
		found := false
		for i := range props {
			if strings.Contains(strings.ToLower(props[i].Value), needle) {
				found = true
				break
			}
		}
		if pf.TextMatch.NegateCondition {
			found = !found
		}
		if !found {
			return false
		}
	}
	for i := range pf.ParamFilter {
		param := &pf.ParamFilter[i]
		values := props[0].Params.Values(param.Name)
		exists := len(values) > 0
		if param.IsNotDefined {
			if exists {
				return false
			}
			continue
		}
		if !exists {
			return false
		}
		if param.TextMatch != nil {
			needle := strings.ToLower(param.TextMatch.Text)
			found := false
			for _, v := range values {
				if strings.Contains(strings.ToLower(v), needle) {
					found = true
					break
				}
			}
			if param.TextMatch.NegateCondition {
				found = !found
			}
			if !found {
				return false
			}
		}
	}
	return true
}

func propStartTime(c *ical.Component, names ...string) time.Time {
	for _, name := range names {
		prop := c.Props.Get(name)
		if prop == nil {
			continue
		}
		t, err := prop.DateTime(time.UTC)
		if err == nil {
			return t
		}
	}
	return time.Time{}
}

func componentSpan(c *ical.Component) (time.Time, time.Time) {
	var startProp, endProp string
	switch c.Name {
	case ical.CompEvent:
		startProp, endProp = ical.PropDateTimeStart, ical.PropDateTimeEnd
	case ical.CompToDo:
		startProp, endProp = ical.PropDateTimeStart, ical.PropDue
	default:
		return time.Time{}, time.Time{}
	}
	t0 := propStartTime(c, startProp)
	t1 := propStartTime(c, endProp)
	if t1.IsZero() && !t0.IsZero() {
		if durProp := c.Props.Get(ical.PropDuration); durProp != nil {
			if dur, err := durProp.Duration(); err == nil {
				t1 = t0.Add(dur)
			}
		}
	}
	if t1.IsZero() {
		t1 = t0
	}
	return t0, t1
}

func componentInRange(c *ical.Component, start, end time.Time) bool {
	t0, t1 := componentSpan(c)
	if t0.IsZero() {
		return true
	}
	recurring := c.Props.Get(ical.PropRecurrenceRule) != nil || c.Props.Get("RDATE") != nil
	if recurring {
		if end.IsZero() {
			return true
		}
		if !start.IsZero() && t0.Before(start) {
			return true
		}
		return t0.Before(end)
	}
	if t0.Equal(t1) {
		if !start.IsZero() && t0.Before(start) {
			return false
		}
		if !end.IsZero() && !t0.Before(end) {
			return false
		}
		return true
	}
	if !end.IsZero() && !t0.Before(end) {
		return false
	}
	if !start.IsZero() && !t1.After(start) {
		return false
	}
	return true
}

func matchAddressQuery(card vcard.Card, q *carddav.AddressBookQuery) bool {
	if q == nil || len(q.PropFilters) == 0 {
		return true
	}
	all := q.FilterTest == carddav.FilterAllOf
	for i := range q.PropFilters {
		pf := &q.PropFilters[i]
		matched := matchAddressProp(card, pf)
		if all && !matched {
			return false
		}
		if !all && matched {
			return true
		}
	}
	return all
}

func matchAddressProp(card vcard.Card, pf *carddav.PropFilter) bool {
	fields := card[strings.ToUpper(pf.Name)]
	exists := len(fields) > 0
	if pf.IsNotDefined {
		return !exists
	}
	if !exists {
		return false
	}
	if len(pf.TextMatches) > 0 {
		for i := range pf.TextMatches {
			tm := &pf.TextMatches[i]
			if !matchText(fields, tm) {
				return false
			}
		}
	}
	for i := range pf.Params {
		param := &pf.Params[i]
		values := paramValues(fields, param.Name)
		exists := len(values) > 0
		if param.IsNotDefined {
			if exists {
				return false
			}
			continue
		}
		if !exists {
			return false
		}
		if param.TextMatch != nil {
			if !matchTextValues(values, param.TextMatch) {
				return false
			}
		}
	}
	return true
}

func paramValues(fields []*vcard.Field, name string) []string {
	var out []string
	for _, f := range fields {
		out = append(out, f.Params[strings.ToUpper(name)]...)
	}
	return out
}

func matchText(fields []*vcard.Field, tm *carddav.TextMatch) bool {
	values := make([]string, 0, len(fields))
	for _, f := range fields {
		values = append(values, f.Value)
	}
	return matchTextValues(values, tm)
}

func matchTextValues(values []string, tm *carddav.TextMatch) bool {
	needle := strings.ToLower(tm.Text)
	found := false
	for _, v := range values {
		v = strings.ToLower(v)
		var ok bool
		switch tm.MatchType {
		case carddav.MatchEquals:
			ok = v == needle
		case carddav.MatchStartsWith:
			ok = strings.HasPrefix(v, needle)
		case carddav.MatchEndsWith:
			ok = strings.HasSuffix(v, needle)
		default:
			ok = strings.Contains(v, needle)
		}
		if ok {
			found = true
			break
		}
	}
	if tm.NegateCondition {
		return !found
	}
	return found
}
