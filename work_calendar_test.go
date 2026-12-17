package main

import (
	"testing"
	"time"
)

func TestRecommendedDeadline(t *testing.T) {
	cases := []struct {
		name, now, zone, date string
		days                  int
	}{
		{"before noon", "2026-11-02T08:59:59Z", "Europe/Moscow", "2026-11-09", 4},
		{"at noon", "2026-11-02T09:00:00Z", "Europe/Moscow", "2026-11-10", 5},
		{"noon depends on registry zone", "2026-11-02T09:00:00Z", "Europe/Kaliningrad", "2026-11-09", 4},
		{"rescheduled Saturday and holidays", "2027-02-18T07:00:00Z", "Europe/Moscow", "2027-02-25", 4},
		{"across New Year", "2026-12-29T07:00:00Z", "Europe/Moscow", "2027-01-13", 4},
		{"weekends", "2026-12-20T07:00:00Z", "Europe/Moscow", "2026-12-24", 4},
		{"uncovered future year", "2027-12-29T07:00:00Z", "Europe/Moscow", "", 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			now, err := time.Parse(time.RFC3339, tc.now)
			if err != nil {
				t.Fatal(err)
			}
			recommendation := recommendDeadline(now, tc.zone)
			if tc.date == "" {
				if recommendation != nil {
					t.Fatalf("unexpected recommendation: %+v", recommendation)
				}
			} else if recommendation == nil || *recommendation != (deadlineRecommendation{Date: tc.date, WorkingDays: tc.days}) {
				t.Fatalf("got %+v, want %s in %d working days", recommendation, tc.date, tc.days)
			}
		})
	}
}
