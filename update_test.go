package main

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestPrepareUpdate(t *testing.T) {
	root, cache := t.TempDir(), t.TempDir()
	updates := filepath.Join(root, "updates")
	if err := os.Mkdir(updates, 0700); err != nil {
		t.Fatal(err)
	}
	binary := []byte("exercise verified-copy path")
	source := filepath.Join(updates, "ContractTracker-1.10.0.exe")
	if err := os.WriteFile(source, binary, 0600); err != nil {
		t.Fatal(err)
	}
	manifest := filepath.Join(updates, "release.json")
	if err := os.WriteFile(manifest, fmt.Appendf(nil, `{"version":"1.10.0","sha256":"%x"}`, sha256.Sum256(binary)), 0600); err != nil {
		t.Fatal(err)
	}

	if path, err := prepareUpdate(root, cache, "1.11.0"); err != nil || path != "" {
		t.Fatalf("unexpected downgrade: %s (%v)", path, err)
	}
	if err := os.WriteFile(source, []byte("broken"), 0600); err != nil {
		t.Fatal(err)
	}
	if path, err := prepareUpdate(root, cache, "1.9.0"); err == nil || path != "" {
		t.Fatalf("corrupted update accepted: %s (%v)", path, err)
	}
	if err := os.WriteFile(source, binary, 0600); err != nil {
		t.Fatal(err)
	}
	path, err := prepareUpdate(root, cache, "1.9.0")
	if err != nil || path == "" {
		t.Fatalf("update not prepared: %s (%v)", path, err)
	}
	if copied, err := os.ReadFile(path); err != nil || string(copied) != string(binary) {
		t.Fatalf("wrong cached binary: %q (%v)", copied, err)
	}
}
