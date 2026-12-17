package main

import (
	"errors"
	"net"
	"net/http"
	"os"
	"os/exec"
	"sync/atomic"
	"syscall"
	"time"
)

func lockFile(file *os.File) error {
	for range 30 {
		err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if !errors.Is(err, syscall.EWOULDBLOCK) {
			return err
		}
		time.Sleep(50 * time.Millisecond)
	}
	return errors.New("registry lock timeout")
}

func runDesktop(server *http.Server, listener net.Listener, url string, lastUse *atomic.Int64) error {
	if err := exec.Command("xdg-open", url).Start(); err != nil {
		return err
	}
	return serveUntilIdle(server, listener, lastUse)
}

func showError(message string) { os.Stderr.WriteString(message + "\n") }
