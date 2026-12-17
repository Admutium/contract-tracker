package main

import (
	"errors"
	"sync"
	"testing"
)

func sampleSettings() settings {
	return settings{
		Zone:      "Europe/Moscow",
		Companies: []option{{ID: "company", Name: "Организация"}},
		Platforms: []option{{ID: "platform", Name: "ЭТП"}},
	}
}

func TestRegistryConcurrentWritesAndStaleEdit(t *testing.T) {
	s := store{dir: t.TempDir()}
	if _, err := s.access(change{Action: "settings", Settings: sampleSettings()}.apply); err != nil {
		t.Fatal(err)
	}
	draft := contract{Company: "company", Platform: "platform", Date: "2026-03-18"}
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			if _, err := s.access(change{Action: "create", Contract: draft}.apply); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()

	result, err := s.access(nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Contracts) != 8 {
		t.Fatalf("got %d contracts", len(result.Contracts))
	}
	original := result.Contracts[0]
	signed, err := s.access(change{Action: "sign", Contract: original}.apply)
	if err != nil || signed.Contracts[0].SignedAt == nil {
		t.Fatalf("sign failed: %v", err)
	}
	if _, err := s.access(change{Action: "edit", Contract: original}.apply); !errors.Is(err, conflict) {
		t.Fatalf("stale edit got %v", err)
	}
	restored, err := s.access(change{Action: "restore", Contract: signed.Contracts[0]}.apply)
	if err != nil || restored.Contracts[0].SignedAt != nil || restored.Contracts[0].Date != original.Date {
		t.Fatalf("restore failed: %v", err)
	}
}

func TestHiddenOptionStaysUsableOnExistingContract(t *testing.T) {
	s := sampleSettings()
	s.Companies[0].Hidden = true
	record := contract{Company: "company", Platform: "platform", Date: "2026-03-18"}
	if err := validateContract(record, s, contract{}); err == nil {
		t.Fatal("accepted hidden choice for new record")
	}
	if err := validateContract(record, s, record); err != nil {
		t.Fatal(err)
	}
}

func TestContractSavesDeadlineAt2359(t *testing.T) {
	data := registry{Settings: sampleSettings()}
	entry := contract{Company: "company", Platform: "platform", Date: "2026-03-18", DeadlineTime: "14:00"}
	if err := (change{Action: "create", Contract: entry}).apply(&data); err != nil {
		t.Fatal(err)
	}
	saved := data.Contracts[0]
	if saved.DeadlineTime != "23:59" || saved.Date != entry.Date {
		t.Fatalf("unexpected saved deadline: %s %s", saved.Date, saved.DeadlineTime)
	}

	saved.DeadlineTime = "01:00"
	saved.Date = "2026-03-19"
	if err := (change{Action: "edit", Contract: saved}).apply(&data); err != nil {
		t.Fatal(err)
	}
	if updated := data.Contracts[0]; updated.DeadlineTime != "23:59" || updated.Date != saved.Date {
		t.Fatalf("unexpected updated deadline: %s %s", updated.Date, updated.DeadlineTime)
	}
}
