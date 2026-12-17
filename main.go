package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"time"
)

//go:embed ui/*
var assets embed.FS

var version = "1.5.0"

func token(size int) string {
	value := make([]byte, size)
	rand.Read(value)
	return hex.EncodeToString(value)
}

func main() {
	if err := run(); err != nil {
		showError(err.Error())
	}
}

func run() error {
	shared := flag.String("shared-dir", "", "каталог с общим реестром")
	headless := flag.Bool("headless", false, "вывести адрес и не открывать браузер")
	worker := flag.Bool("updated-worker", false, "запустить локальную копию обновления")
	flag.Parse()
	if *shared == "" {
		exe, err := os.Executable()
		if err != nil {
			return err
		}
		*shared = filepath.Dir(exe)
	}
	root, err := filepath.Abs(*shared)
	if err != nil {
		return err
	}

	var updateNotice string
	if runtime.GOOS == "windows" && !*worker && !*headless {
		started, err := launchUpdate(root)
		if started {
			return nil
		}
		if err != nil {
			updateNotice = "Обновление недоступно. Запущена версия " + version + "."
		}
	}

	dataDir := filepath.Join(root, "data")
	// The UI still opens when the share is unavailable so it can show the error and retry.
	s := store{dir: dataDir}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer listener.Close()
	key := token(32)
	settingsPath := ""
	if configDir, err := os.UserConfigDir(); err == nil {
		settingsPath = filepath.Join(configDir, "ContractTracker", "auto-close.json")
	}
	timer := loadAutoClose(settingsPath, time.Now())
	handler := webHandler(s, listener.Addr().String(), key, updateNotice, timer)
	server := &http.Server{Handler: handler, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 15 * time.Second, IdleTimeout: 30 * time.Second}
	stop := make(chan struct{})
	monitorDone := make(chan struct{})
	go func() {
		defer close(monitorDone)
		if timer.wait(stop) {
			shutdownHTTP(server)
		}
	}()
	defer func() {
		close(stop)
		<-monitorDone
	}()
	url := "http://" + listener.Addr().String() + "/#" + key
	if !*headless {
		return runDesktop(server, listener, url, timer.touch)
	}
	fmt.Println(url)
	return serveHTTP(server, listener)
}

func shutdownHTTP(server *http.Server) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := server.Shutdown(ctx); err != nil {
		server.Close()
	}
}

func serveHTTP(server *http.Server, listener net.Listener) error {
	err := server.Serve(listener)
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

func webHandler(s store, host, key, updateNotice string, timer *autoClose) http.Handler {
	files, _ := fs.Sub(assets, "ui")
	static := http.FileServer(http.FS(files))

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != host {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		switch r.URL.Path {
		case "/api/registry", "/api/activity", "/api/auto-close", "/api/etp-checks":
		default:
			switch r.URL.Path {
			case "/", "/app.js", "/style.css", "/contract-tracker.ico":
				static.ServeHTTP(w, r)
			default:
				http.NotFound(w, r)
			}
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+key)) != 1 {
			writeError(w, 403, "Откройте программу через исполняемый файл.")
			return
		}
		switch r.URL.Path {
		case "/api/activity":
			if r.Method != http.MethodPost {
				writeError(w, 405, "Неизвестный метод запроса.")
				return
			}
			timer.touch()
			w.WriteHeader(http.StatusNoContent)
			return
		case "/api/auto-close":
			saveAutoClose(w, r, timer)
			return
		}
		// Mkdir creates only data, so a missing network root cannot become a separate registry.
		if err := os.Mkdir(s.dir, 0770); err != nil && !errors.Is(err, os.ErrExist) {
			writeError(w, 503, "Общая папка недоступна. Проверьте подключение и права доступа.")
			return
		}
		if r.URL.Path == "/api/etp-checks" {
			saveETPCheck(w, r, s, timer)
			return
		}
		var edit func(*registry) error
		switch r.Method {
		case http.MethodGet:
		case http.MethodPost:
			var command change
			if !decodeBody(w, r, 2<<20, &command) {
				writeError(w, 400, "Не удалось прочитать изменения.")
				return
			}
			timer.touch()
			edit = command.apply
		default:
			writeError(w, 405, "Неизвестный метод запроса.")
			return
		}
		data, err := s.access(edit)
		var invalid inputError
		switch {
		case err == conflict:
			writeError(w, 409, err.Error())
		case errors.As(err, &invalid):
			writeError(w, 400, invalid.Error())
		case err != nil:
			log.Print(err)
			writeError(w, 503, "Не удалось открыть или сохранить общий реестр. Проверьте доступ к папке и повторите попытку.")
		default:
			json.NewEncoder(w).Encode(struct {
				registry
				Version             string                  `json:"version"`
				Notice              string                  `json:"notice"`
				DefaultDeadlineTime string                  `json:"defaultDeadlineTime"`
				AutoClose           autoCloseOptions        `json:"autoClose"`
				Recommendation      *deadlineRecommendation `json:"recommendation"`
			}{data, version, updateNotice, defaultDeadlineTime, timer.current(), recommendDeadline(time.Now(), data.Settings.Zone)})
		}
	})
}

func decodeBody(w http.ResponseWriter, r *http.Request, maxBytes int64, destination any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	return decoder.Decode(destination) == nil && decoder.Decode(new(any)) == io.EOF
}

func saveETPCheck(w http.ResponseWriter, r *http.Request, s store, timer *autoClose) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "Неизвестный метод запроса.")
		return
	}
	var command checkChange
	if !decodeBody(w, r, 4096, &command) {
		writeError(w, 400, "Не удалось прочитать отметку о проверке.")
		return
	}
	timer.touch()
	checks, err := s.setCheck(command, time.Now)
	var invalid inputError
	switch {
	case err == checkDayChanged:
		writeError(w, 409, err.Error())
	case errors.As(err, &invalid):
		writeError(w, 400, err.Error())
	case err != nil:
		log.Printf("save ETP check: %v", err)
		writeError(w, 503, "Не удалось сохранить отметку. Проверьте доступ к общей папке.")
	default:
		json.NewEncoder(w).Encode(checks)
	}
}

func saveAutoClose(w http.ResponseWriter, r *http.Request, timer *autoClose) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "Неизвестный метод запроса.")
		return
	}
	var options autoCloseOptions
	if !decodeBody(w, r, 4096, &options) {
		writeError(w, 400, "Не удалось прочитать настройки таймера.")
		return
	}
	var invalid inputError
	if err := timer.save(options); errors.As(err, &invalid) {
		writeError(w, 400, err.Error())
	} else if err != nil {
		log.Printf("save auto-close settings: %v", err)
		writeError(w, 503, "Не удалось сохранить таймер в личных настройках.")
	} else {
		json.NewEncoder(w).Encode(options)
	}
}

func writeError(w http.ResponseWriter, code int, message string) {
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(map[string]string{"error": message})
}
