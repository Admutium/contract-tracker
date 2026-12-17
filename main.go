package main

import (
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
	"sync/atomic"
	"time"
)

//go:embed ui/*
var assets embed.FS

var version = "1.2.0"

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
	var lastUse atomic.Int64
	lastUse.Store(time.Now().Unix())
	handler := webHandler(s, listener.Addr().String(), key, updateNotice, &lastUse)
	server := &http.Server{Handler: handler, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 15 * time.Second, IdleTimeout: 30 * time.Second}
	url := "http://" + listener.Addr().String() + "/#" + key
	if !*headless {
		return runDesktop(server, listener, url, &lastUse)
	}
	fmt.Println(url)
	return serveUntilIdle(server, listener, &lastUse)
}

func serveUntilIdle(server *http.Server, listener net.Listener, lastUse *atomic.Int64) error {
	done := make(chan struct{})
	defer close(done)
	go func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			select {
			case now := <-ticker.C:
				if now.Sub(time.Unix(lastUse.Load(), 0)) > 30*time.Minute {
					server.Close()
					return
				}
			case <-done:
				return
			}
		}
	}()
	return serveHTTP(server, listener)
}

func serveHTTP(server *http.Server, listener net.Listener) error {
	err := server.Serve(listener)
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

func webHandler(s store, host, key, updateNotice string, lastUse *atomic.Int64) http.Handler {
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
		if r.URL.Path != "/api/registry" {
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
		lastUse.Store(time.Now().Unix())
		var edit func(*registry) error
		switch r.Method {
		case http.MethodGet:
		case http.MethodPost:
			r.Body = http.MaxBytesReader(w, r.Body, 2<<20)
			var command change
			decoder := json.NewDecoder(r.Body)
			decoder.DisallowUnknownFields()
			if err := decoder.Decode(&command); err != nil || decoder.Decode(new(any)) != io.EOF {
				writeError(w, 400, "Не удалось прочитать изменения.")
				return
			}
			edit = command.apply
		default:
			writeError(w, 405, "Неизвестный метод запроса.")
			return
		}
		// Mkdir creates only data, so a missing network root cannot become a separate registry.
		if err := os.Mkdir(s.dir, 0770); err != nil && !errors.Is(err, os.ErrExist) {
			writeError(w, 503, "Общая папка недоступна. Проверьте подключение и права доступа.")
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
				Version             string `json:"version"`
				Notice              string `json:"notice"`
				DefaultDeadlineTime string `json:"defaultDeadlineTime"`
			}{data, version, updateNotice, defaultDeadlineTime})
		}
	})
}

func writeError(w http.ResponseWriter, code int, message string) {
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(map[string]string{"error": message})
}
