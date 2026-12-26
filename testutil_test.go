package main

import (
	"encoding/json"
	"io"
	"regexp"
	"strings"
)

func newStringReader(s string) io.Reader { return strings.NewReader(s) }

var hrefRE = regexp.MustCompile(`<href[^>]*>([^<]+)</href>`)

func extractHrefs(xml string) []string {
	all := hrefRE.FindAllStringSubmatch(xml, -1)
	out := make([]string, 0, len(all))
	for _, m := range all {
		out = append(out, m[1])
	}
	return out
}

func parseBulkCounts(body []byte) (bulkResponse, error) {
	var r bulkResponse
	err := json.Unmarshal(body, &r)
	return r, err
}
