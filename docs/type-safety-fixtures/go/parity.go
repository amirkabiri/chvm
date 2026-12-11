package main

import (
	"bytes"
	v1 "encoding/json"
	"encoding/json/jsontext"
	v2 "encoding/json/v2"
	"errors"
	"fmt"
	"os"
)

type Record struct {
	Revision string `json:"revision"`
}
type Case struct {
	ID       string
	Registry string
	Want     struct {
		Kind     string
		Reason   string
		Revision string
	}
}

func asciiFold(s string) string {
	b := []byte(s)
	for i, c := range b {
		if c >= 'A' && c <= 'Z' {
			b[i] = c + 32
		}
	}
	return string(b)
}
func verify(raw []byte) (kind, detail string) {
	var entries map[string]map[string]v1.RawMessage
	if err := v2.Unmarshal(raw, &entries); err != nil {
		if errors.Is(err, jsontext.ErrDuplicateName) {
			return "invalid-registry", "duplicate-member"
		}
		return "invalid-registry", "malformed-json"
	}
	row := entries["108.0.5306.0"]
	if row == nil {
		return "invalid-registry", "missing-record"
	}
	for k := range row {
		if k != "revision" && asciiFold(k) == "revision" {
			return "invalid-registry", "required-field-spelling"
		}
	}
	var revision string
	field, ok := row["revision"]
	if !ok || bytes.Equal(field, []byte("null")) || v2.Unmarshal(field, &revision) != nil || revision == "" {
		return "invalid-registry", "required-field-spelling"
	}
	return "exact", revision
}
func main() {
	bs, err := os.ReadFile("../registry-parser-parity.json")
	if err != nil {
		panic(err)
	}
	var suite struct{ Fixtures []Case }
	if err = v1.Unmarshal(bs, &suite); err != nil {
		panic(err)
	}
	for _, c := range suite.Fixtures {
		b := []byte(c.Registry)
		var a, z map[string]Record
		aerr := v1.Unmarshal(b, &a)
		zerr := v2.Unmarshal(b, &z)
		kind, detail := verify(b)
		fmt.Printf("%s: v1=%q(error=%t) v2=%q(error=%t) checked=%s/%s\n", c.ID, a["108.0.5306.0"].Revision, aerr != nil, z["108.0.5306.0"].Revision, zerr != nil, kind, detail)
		want := c.Want.Reason
		if c.Want.Kind == "exact" {
			want = c.Want.Revision
		}
		if kind != c.Want.Kind || detail != want {
			panic(errors.New("unexpected result for " + c.ID))
		}
	}
}
