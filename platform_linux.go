package main

import (
	"errors"
	"os"
	"os/exec"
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

func openBrowser(url string) error { return exec.Command("xdg-open", url).Start() }
func showError(message string)     { os.Stderr.WriteString(message + "\n") }
