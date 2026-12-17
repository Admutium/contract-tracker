package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"sync"
	"time"
)

type autoCloseOptions struct {
	Enabled bool `json:"enabled"`
	Minutes int  `json:"minutes"`
}

type autoClose struct {
	path string

	mu         sync.Mutex
	options    autoCloseOptions
	lastActive time.Time
}

func loadAutoClose(path string, now time.Time) *autoClose {
	timer := &autoClose{
		path: path, options: autoCloseOptions{Enabled: true, Minutes: 30}, lastActive: now,
	}
	if path == "" {
		return timer
	}
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return timer
	}
	if err != nil {
		log.Printf("read auto-close settings: %v", err)
		return timer
	}
	var saved autoCloseOptions
	if err := json.Unmarshal(raw, &saved); err != nil || saved.Minutes < 1 {
		log.Print("invalid auto-close settings, using defaults")
		return timer
	}
	timer.options = saved
	return timer
}

func (a *autoClose) current() autoCloseOptions {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.options
}

func (a *autoClose) save(options autoCloseOptions) error {
	if options.Minutes < 1 {
		return inputError("Укажите целое число минут больше нуля.")
	}
	if a.path == "" {
		return errors.New("user configuration directory unavailable")
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := os.MkdirAll(filepath.Dir(a.path), 0700); err != nil {
		return err
	}
	raw, err := json.Marshal(options)
	if err != nil {
		return err
	}
	if err := atomicWrite(a.path, bytes.NewReader(raw)); err != nil {
		return err
	}
	a.options = options
	a.lastActive = time.Now()
	return nil
}

func (a *autoClose) touch() {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.lastActive = time.Now()
}

func (a *autoClose) expired(now time.Time) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.options.Enabled && now.Sub(a.lastActive).Minutes() >= float64(a.options.Minutes)
}

func (a *autoClose) wait(stop <-chan struct{}) bool {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case now := <-ticker.C:
			if a.expired(now) {
				return true
			}
		case <-stop:
			return false
		}
	}
}
