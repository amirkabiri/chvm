package domain

import (
    "errors"
    "regexp"
)

var (
    decimal = regexp.MustCompile(`^[1-9][0-9]*$`)
    dotted  = regexp.MustCompile(`^[0-9]+(\.[0-9]+){3}$`)
)

type Revision struct{ value string }
type CatalogLabel struct{ value string }

func ParseRevision(raw any) (Revision, error) {
    s, ok := raw.(string)
    if !ok || !decimal.MatchString(s) { return Revision{}, errors.New("bad revision") }
    return Revision{value: s}, nil
}
func ParseCatalogLabel(raw any) (CatalogLabel, error) {
    s, ok := raw.(string)
    if !ok || !dotted.MatchString(s) { return CatalogLabel{}, errors.New("bad label") }
    return CatalogLabel{value: s}, nil
}

type Managed struct{ provider string }
type Observed struct{}
func Snapshot() Managed { return Managed{provider: "snapshot"} }

func Locate(revision Revision, cap Managed) (string, error) {
    if revision.value == "" || cap.provider != "snapshot" { return "", errors.New("zero or invalid domain value") }
    return cap.provider + ":" + revision.value, nil
}

type Provider uint8
const (
    SnapshotProvider Provider = iota + 1
    SystemProvider
)
func Describe(provider Provider) string {
    switch provider {
    case SnapshotProvider: return "managed"
    case SystemProvider: return "observed"
    }
    return "unhandled"
}
