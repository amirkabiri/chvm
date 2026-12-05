// Read-only research prototype, not part of the production CLI.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

type revision string
type installedRecord struct {
	revision revision
	path     string
}
type result struct {
	SchemaVersion  int      `json:"schemaVersion"`
	Provider       string   `json:"provider"`
	VersionLabel   string   `json:"versionLabel"`
	Revision       revision `json:"revision"`
	ExecutablePath string   `json:"executablePath"`
}

var dotted = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$`)
var numeric = regexp.MustCompile(`^[1-9][0-9]*$`)

func within(root, child string) bool {
	rel, err := filepath.Rel(root, child)
	return err == nil && rel != "." && rel != ".." && !filepath.IsAbs(rel) && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}
func selected(label string, raw any) (installedRecord, error) {
	rec, _ := raw.(map[string]any)
	rev, _ := rec["revision"].(string)
	path, _ := rec["path"].(string)
	if !numeric.MatchString(rev) || path == "" || (!dotted.MatchString(label) && label != rev) {
		return installedRecord{}, errors.New("The installed Chromium record is invalid.")
	}
	return installedRecord{revision(rev), path}, nil
}
func readRegistry(home string) (any, error) {
	var raw any = map[string]any{}
	data, err := os.ReadFile(filepath.Join(home, "installed.json"))
	if errors.Is(err, fs.ErrNotExist) {
		return raw, nil
	}
	if err != nil || json.Unmarshal(data, &raw) != nil {
		return nil, errors.New("Could not read the installed Chromium registry.")
	}
	return raw, nil
}
func locate(query, home string, mac bool) (result, error) {
	var empty result
	raw, err := readRegistry(home)
	if err != nil {
		return empty, err
	}
	if !numeric.MatchString(query) && !dotted.MatchString(query) {
		return empty, errors.New("Provide an exact installed Chromium revision or full four-part catalog version.")
	}
	registry, ok := raw.(map[string]any)
	if !ok {
		return empty, errors.New("Invalid installed Chromium registry.")
	}
	label, count := "", 0
	for k, v := range registry {
		candidate, _ := v.(map[string]any)
		rev, _ := candidate["revision"].(string)
		if (dotted.MatchString(query) && k == query) || (numeric.MatchString(query) && rev == query) {
			label, count = k, count+1
		}
	}
	if count == 0 {
		return empty, errors.New("No installed Chromium snapshot matches the requested selector.")
	}
	if count > 1 {
		return empty, errors.New("Multiple installations record this revision. Select an exact catalog version instead.")
	}
	entry, err := selected(label, registry[label])
	if err != nil {
		return empty, err
	}
	root := filepath.Join(home, "installs")
	canonicalRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return empty, errors.New("The Chromium installs directory is missing or unreadable.")
	}
	storedPath, err := filepath.Abs(entry.path)
	if err != nil || (!within(root, storedPath) && !within(canonicalRoot, storedPath)) {
		return empty, errors.New("The installed Chromium path is outside the chvm installs directory.")
	}
	dir, err := filepath.EvalSymlinks(storedPath)
	if err != nil {
		return empty, errors.New("The installed Chromium directory is missing or unreadable.")
	}
	if !within(canonicalRoot, dir) {
		return empty, errors.New("The installed Chromium path is outside the chvm installs directory.")
	}
	candidates := []string{"chrome.exe", filepath.Join("chrome-win", "chrome.exe")}
	if mac {
		candidates = []string{filepath.Join("Contents", "MacOS", "Chromium")}
	}
	for _, c := range candidates {
		path, err := filepath.EvalSymlinks(filepath.Join(dir, c))
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return empty, errors.New("The installed Chromium executable is not accessible.")
		}
		if !within(dir, path) || strings.ContainsAny(path, "\r\n") {
			return empty, errors.New("The installed Chromium executable path is unsafe.")
		}
		info, err := os.Stat(path)
		if err != nil {
			return empty, errors.New("The installed Chromium executable is not accessible.")
		}
		if !info.Mode().IsRegular() {
			return empty, errors.New("The installed Chromium executable path is not a file.")
		}
		if mac && info.Mode().Perm()&0111 == 0 {
			return empty, errors.New("The installed Chromium executable is not accessible.")
		}
		return result{1, "chromium-snapshot", label, entry.revision, path}, nil
	}
	return empty, errors.New("The installed Chromium executable is missing.")
}
func fail(e error) { fmt.Fprintln(os.Stderr, "Error:", e); os.Exit(1) }
func main() {
	mac := runtime.GOOS == "darwin" && runtime.GOARCH == "arm64" || runtime.GOOS == "linux" && os.Getenv("CHVM_LOCATOR_SIMULATE_MAC") == "1"
	win := runtime.GOOS == "windows" && runtime.GOARCH == "amd64"
	if !mac && !win {
		fail(errors.New("Managed Chromium snapshots support only macOS Apple Silicon and Windows x64."))
	}
	if len(os.Args) != 4 || os.Args[1] != "which" || os.Args[3] != "--json" {
		fail(errors.New("Prototype only supports which <selector> --json."))
	}
	home := os.Getenv("CHVM_HOME")
	if !filepath.IsAbs(home) {
		fail(errors.New("Prototype requires absolute CHVM_HOME."))
	}
	value, err := locate(os.Args[2], filepath.Clean(home), mac)
	if err != nil {
		fail(err)
	}
	if err := json.NewEncoder(os.Stdout).Encode(value); err != nil {
		fail(err)
	}
}
