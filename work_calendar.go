package main

import "time"

type deadlineRecommendation struct {
	Date        string `json:"date"`
	WorkingDays int    `json:"workingDays"`
}

// Federal five-day workweek. Only exceptions to Monday–Friday are listed.
// Sources and confirmation for each covered year are recorded in the README.
var russianWorkweekExceptions = map[int]map[string]bool{
	2026: {
		"01-01": false, "01-02": false, "01-05": false, "01-06": false,
		"01-07": false, "01-08": false, "01-09": false, "02-23": false,
		"03-09": false, "05-01": false, "05-11": false, "06-12": false,
		"11-04": false, "12-31": false,
	},
	2027: {
		"01-01": false, "01-04": false, "01-05": false, "01-06": false,
		"01-07": false, "01-08": false, "02-20": true, "02-22": false,
		"02-23": false, "03-08": false, "05-03": false, "05-10": false,
		"06-14": false, "11-04": false, "11-05": false, "12-31": false,
	},
}

func recommendDeadline(now time.Time, zone string) *deadlineRecommendation {
	location, err := time.LoadLocation(zone)
	if err != nil {
		return nil
	}
	local := now.In(location)
	days := 4
	if local.Hour() >= 12 {
		days = 5
	}
	// Count civil dates in UTC to avoid time-zone transitions affecting date arithmetic.
	date := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, time.UTC)
	for left := days; left > 0; {
		date = date.AddDate(0, 0, 1)
		exceptions, knownYear := russianWorkweekExceptions[date.Year()]
		if !knownYear {
			return nil
		}
		working, overridden := exceptions[date.Format("01-02")]
		if !overridden {
			working = date.Weekday() != time.Saturday && date.Weekday() != time.Sunday
		}
		if working {
			left--
		}
	}
	return &deadlineRecommendation{Date: date.Format(time.DateOnly), WorkingDays: days}
}
