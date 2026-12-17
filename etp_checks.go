package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"time"
)

type checkPair struct {
	Company  string `json:"company"`
	Platform string `json:"platform"`
}

type dailyChecks struct {
	Date  string      `json:"date"`
	Pairs []checkPair `json:"pairs"`
}

type checkChange struct {
	checkPair
	Date    string `json:"date"`
	Checked bool   `json:"checked"`
}

const checkDayChanged = inputError("Начался другой день проверки. Обновите отметки и повторите действие.")

func (s store) dailyChecksPath(date string) string {
	return filepath.Join(s.dir, "etp-checks", date+".json")
}

func (s store) readDailyChecks(zone string, now time.Time) (dailyChecks, error) {
	loc, err := time.LoadLocation(zone)
	if err != nil {
		return dailyChecks{}, err
	}
	date := now.In(loc).Format(time.DateOnly)
	checks := dailyChecks{Date: date, Pairs: []checkPair{}}
	raw, err := os.ReadFile(s.dailyChecksPath(date))
	if errors.Is(err, os.ErrNotExist) {
		return checks, nil
	}
	if err != nil {
		return dailyChecks{}, err
	}
	var saved []checkPair
	if err := json.Unmarshal(raw, &saved); err != nil || saved == nil {
		return dailyChecks{}, fmt.Errorf("invalid ETP checks for %s", date)
	}
	checks.Pairs = saved
	return checks, nil
}

func (s store) setCheck(command checkChange, now func() time.Time) (dailyChecks, error) {
	lock, err := s.lock()
	if err != nil {
		return dailyChecks{}, err
	}
	defer lock.Close()
	data, err := s.readRegistry()
	if err != nil {
		return dailyChecks{}, err
	}
	checks, err := s.readDailyChecks(data.Settings.Zone, now())
	if err != nil {
		return dailyChecks{}, err
	}
	if checks.Date != command.Date {
		return dailyChecks{}, checkDayChanged
	}
	if !hasOption(data.Settings.Companies, command.Company, "") || !hasOption(data.Settings.Platforms, command.Platform, "") {
		return dailyChecks{}, inputError("Выберите действующую организацию и ЭТП.")
	}
	index := slices.Index(checks.Pairs, command.checkPair)
	if (index >= 0) == command.Checked {
		return checks, nil
	}
	if command.Checked {
		checks.Pairs = append(checks.Pairs, command.checkPair)
	} else {
		checks.Pairs = slices.Delete(checks.Pairs, index, index+1)
	}
	path := s.dailyChecksPath(checks.Date)
	if err := os.Mkdir(filepath.Dir(path), 0770); err != nil && !errors.Is(err, os.ErrExist) {
		return dailyChecks{}, err
	}
	raw, err := json.Marshal(checks.Pairs)
	if err != nil {
		return dailyChecks{}, err
	}
	if err := atomicWrite(path, bytes.NewReader(raw)); err != nil {
		return dailyChecks{}, err
	}
	return checks, nil
}
