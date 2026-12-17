package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"
	_ "time/tzdata"
)

type option struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Hidden bool   `json:"hidden"`
}

type settings struct {
	Version   int      `json:"version"`
	Zone      string   `json:"zone"`
	Companies []option `json:"companies"`
	Platforms []option `json:"platforms"`
}

type contract struct {
	ID              string     `json:"id"`
	Version         int        `json:"version"`
	Company         string     `json:"company"`
	Platform        string     `json:"platform"`
	Date            string     `json:"date"`
	DeadlineTime    string     `json:"deadlineTime"`
	Number          string     `json:"number"`
	Subject         string     `json:"subject"`
	MedicalFacility string     `json:"lpu,omitempty"`
	Manager         string     `json:"manager"`
	Notes           string     `json:"notes"`
	Subjects        bool       `json:"subjects"`
	SignedAt        *time.Time `json:"signedAt"`
}

type registry struct {
	Settings  settings     `json:"settings"`
	Contracts []contract   `json:"contracts"`
	Checks    *dailyChecks `json:"checks,omitempty"`
}

// Store the new records in an object so older applications expecting an array
// fail to read the file before they can rewrite it and discard the LPU field.
const registrySchemaVersion = 2

type registryFile struct {
	SchemaVersion int               `json:"schemaVersion"`
	Settings      settings          `json:"settings"`
	Contracts     registryContracts `json:"contracts"`
}

type registryContracts struct {
	Entries []contract `json:"entries"`
}

func decodeRegistry(raw []byte, data *registry) error {
	var header struct {
		SchemaVersion int `json:"schemaVersion"`
	}
	if err := json.Unmarshal(raw, &header); err != nil {
		return err
	}
	switch header.SchemaVersion {
	case 0:
		return json.Unmarshal(raw, data)
	case registrySchemaVersion:
		var file registryFile
		if err := json.Unmarshal(raw, &file); err != nil {
			return err
		}
		if file.Contracts.Entries == nil {
			return errors.New("registry is missing its entries array")
		}
		*data = registry{Settings: file.Settings, Contracts: file.Contracts.Entries}
		return nil
	default:
		return fmt.Errorf("unsupported registry schema %d", header.SchemaVersion)
	}
}

type change struct {
	Action   string   `json:"action"`
	Contract contract `json:"contract"`
	Settings settings `json:"settings"`
}

type inputError string

func (e inputError) Error() string { return string(e) }

const conflict = inputError("Запись уже изменилась. Откройте актуальную версию и повторите действие.")
const defaultDeadlineTime = "23:59"

type store struct{ dir string }

func (s store) lock() (*os.File, error) {
	file, err := os.OpenFile(filepath.Join(s.dir, "registry.lock"), os.O_CREATE|os.O_RDWR, 0660)
	if err != nil {
		return nil, err
	}
	if err := lockFile(file); err != nil {
		file.Close()
		return nil, err
	}
	// Closing the handle releases the OS lock, including after process exit.
	return file, nil
}

func (s store) readRegistry() (registry, error) {
	data := registry{Settings: settings{Zone: "Europe/Moscow", Companies: []option{}, Platforms: []option{}}, Contracts: []contract{}}
	raw, err := os.ReadFile(filepath.Join(s.dir, "registry.json"))
	switch {
	case err == nil:
		if err := decodeRegistry(raw, &data); err != nil {
			return registry{}, fmt.Errorf("read registry: %w", err)
		}
	case !errors.Is(err, os.ErrNotExist):
		return registry{}, err
	}
	if data.Contracts == nil {
		data.Contracts = []contract{}
	}
	return data, nil
}

func (s store) access(edit func(*registry) error) (registry, error) {
	lock, err := s.lock()
	if err != nil {
		return registry{}, err
	}
	defer lock.Close()
	data, err := s.readRegistry()
	if err != nil {
		return registry{}, err
	}
	if edit != nil {
		if err := edit(&data); err != nil {
			return registry{}, err
		}
		snapshot := registryFile{
			SchemaVersion: registrySchemaVersion, Settings: data.Settings,
			Contracts: registryContracts{Entries: data.Contracts},
		}
		raw, err := json.MarshalIndent(snapshot, "", "  ")
		if err != nil {
			return registry{}, err
		}
		if err := atomicWrite(filepath.Join(s.dir, "registry.json"), strings.NewReader(string(raw))); err != nil {
			return registry{}, err
		}
	}
	checks, err := s.readDailyChecks(data.Settings.Zone, time.Now())
	if err != nil {
		log.Printf("read ETP checks: %v", err)
	} else {
		data.Checks = &checks
	}
	return data, nil
}

func atomicWrite(path string, source io.Reader) error {
	file, err := os.CreateTemp(filepath.Dir(path), ".contract-tracker-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	_, writeErr := io.Copy(file, source)
	if writeErr == nil {
		writeErr = file.Sync()
	}
	closeErr := file.Close()
	if writeErr != nil {
		return writeErr
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(file.Name(), path)
}

func (c change) apply(data *registry) error {
	if c.Action == "settings" {
		if c.Settings.Version != data.Settings.Version {
			return inputError("Настройки изменились на другом ПК. Откройте их заново.")
		}
		if err := validateSettings(c.Settings, data.Settings); err != nil {
			return err
		}
		c.Settings.Version++
		data.Settings = c.Settings
		return nil
	}

	next := c.Contract
	next.DeadlineTime = defaultDeadlineTime
	if c.Action == "create" {
		if err := validateContract(next, data.Settings, contract{}); err != nil {
			return err
		}
		next.ID = token(16)
		next.Version = 1
		next.SignedAt = nil
		data.Contracts = append(data.Contracts, next)
		return nil
	}
	for i, current := range data.Contracts {
		if current.ID != next.ID {
			continue
		}
		if current.Version != next.Version {
			return conflict
		}
		switch c.Action {
		case "edit":
			if err := validateContract(next, data.Settings, current); err != nil {
				return err
			}
			next.SignedAt = current.SignedAt
		case "sign":
			if current.SignedAt != nil {
				return conflict
			}
			now := time.Now().UTC()
			next = current
			next.SignedAt = &now
		case "restore":
			if current.SignedAt == nil {
				return conflict
			}
			next = current
			next.SignedAt = nil
		case "delete":
			data.Contracts = append(data.Contracts[:i], data.Contracts[i+1:]...)
			return nil
		default:
			return inputError("Неизвестное действие.")
		}
		next.Version++
		data.Contracts[i] = next
		return nil
	}
	return conflict
}

func validateContract(c contract, s settings, current contract) error {
	date, err := time.Parse("2006-01-02", c.Date)
	if err != nil || date.Year() < 1900 || date.Year() > 9999 {
		return inputError("Укажите дату подписания.")
	}
	if !hasOption(s.Companies, c.Company, current.Company) || !hasOption(s.Platforms, c.Platform, current.Platform) {
		return inputError("Выберите доступную организацию и ЭТП.")
	}
	if len(c.Number) > 1024 || len(c.Subject) > 4096 || len(c.MedicalFacility) > 2048 || len(c.Manager) > 1024 || len(c.Notes) > 32000 {
		return inputError("Сократите текст в карточке.")
	}
	return nil
}

func hasOption(options []option, id, previous string) bool {
	for _, o := range options {
		if o.ID == id && (!o.Hidden || id == previous) {
			return true
		}
	}
	return false
}

func validateSettings(next, previous settings) error {
	if next.Zone == "" || next.Zone == "Local" || strings.HasPrefix(next.Zone, "/") {
		return inputError("Выберите общий часовой пояс.")
	}
	if _, err := time.LoadLocation(next.Zone); err != nil {
		return inputError("Неизвестный часовой пояс.")
	}
	for _, lists := range [][2][]option{{next.Companies, previous.Companies}, {next.Platforms, previous.Platforms}} {
		ids := make(map[string]bool)
		names := make(map[string]bool)
		for _, o := range lists[0] {
			name := strings.ToLower(strings.TrimSpace(o.Name))
			if name == "" || len(o.Name) > 240 || o.ID == "" || len(o.ID) > 64 || ids[o.ID] || names[name] {
				return inputError("У организаций и площадок должны быть заполненные и уникальные названия в каждом справочнике.")
			}
			ids[o.ID], names[name] = true, true
		}
		for _, o := range lists[1] {
			if !ids[o.ID] {
				return inputError("Позиции справочника можно скрыть в настройках.")
			}
		}
	}
	return nil
}
