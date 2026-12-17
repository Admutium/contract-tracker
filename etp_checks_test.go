package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func TestETPChecksAreSharedAndRestartAtMidnight(t *testing.T) {
	s := store{dir: t.TempDir()}
	config := sampleSettings()
	config.Companies = append(config.Companies, option{ID: "second", Name: "Другая организация"})
	config.Platforms = append(config.Platforms, option{ID: "hidden", Name: "Скрытая ЭТП", Hidden: true})
	if _, err := s.access(change{Action: "settings", Settings: config}.apply); err != nil {
		t.Fatal(err)
	}
	registryPath := filepath.Join(s.dir, "registry.json")
	before, err := os.ReadFile(registryPath)
	if err != nil {
		t.Fatal(err)
	}

	evening := func() time.Time { return time.Date(2026, 12, 17, 20, 59, 59, 0, time.UTC) }
	midnight := func() time.Time { return evening().Add(time.Second) }
	first := checkChange{checkPair: checkPair{Company: "company", Platform: "platform"}, Date: "2026-12-17", Checked: true}
	second := checkChange{checkPair: checkPair{Company: "second", Platform: "platform"}, Date: first.Date, Checked: true}

	var wg sync.WaitGroup
	for _, cmd := range []checkChange{first, second, first} {
		wg.Go(func() {
			if _, err := (store{dir: s.dir}).setCheck(cmd, evening); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()

	checks, err := s.readDailyChecks(config.Zone, evening())
	if err != nil || checks.Date != "2026-12-17" || len(checks.Pairs) != 2 {
		t.Fatalf("expected two distinct checks from concurrent requests, got %+v (%v)", checks, err)
	}
	first.Checked = false
	checks, err = s.setCheck(first, evening)
	if err != nil || len(checks.Pairs) != 1 || checks.Pairs[0] != second.checkPair {
		t.Fatalf("unchecking one pair removed another pair: %+v (%v)", checks, err)
	}

	checks, err = s.readDailyChecks(config.Zone, midnight())
	if err != nil || checks.Date != "2026-12-18" || len(checks.Pairs) != 0 {
		t.Fatalf("expected a fresh day, got %+v (%v)", checks, err)
	}
	if _, err := s.setCheck(second, midnight); !errors.Is(err, checkDayChanged) {
		t.Fatalf("accepted a stale date: %v", err)
	}
	second.Date = "2026-12-18"
	if _, err := s.setCheck(second, midnight); err != nil {
		t.Fatal(err)
	}
	second.Platform = "hidden"
	if _, err := s.setCheck(second, midnight); err == nil {
		t.Fatal("accepted a hidden platform")
	}
	after, err := os.ReadFile(registryPath)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("daily checks must leave contract storage untouched")
	}
}
