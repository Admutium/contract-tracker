package main

import (
	"errors"
	"os"
	"syscall"
	"time"
	"unsafe"
)

var (
	lockFileEx   = syscall.NewLazyDLL("kernel32.dll").NewProc("LockFileEx")
	shellExecute = syscall.NewLazyDLL("shell32.dll").NewProc("ShellExecuteW")
	messageBox   = syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW")
)

func lockFile(file *os.File) error {
	var offset syscall.Overlapped
	for range 30 {
		// Exclusive lock, fail immediately if held, over one byte at offset zero.
		ok, _, err := lockFileEx.Call(file.Fd(), 3, 0, 1, 0, uintptr(unsafe.Pointer(&offset)))
		if ok != 0 {
			return nil
		}
		if !errors.Is(err, syscall.Errno(33)) {
			return err
		}
		time.Sleep(50 * time.Millisecond)
	}
	return errors.New("registry lock timeout")
}

func openBrowser(url string) error {
	p, err := syscall.UTF16PtrFromString(url)
	if err != nil {
		return err
	}
	result, _, _ := shellExecute.Call(0, 0, uintptr(unsafe.Pointer(p)), 0, 0, 1)
	if result <= 32 {
		return errors.New("не удалось открыть браузер по умолчанию")
	}
	return nil
}

func showError(message string) {
	title, _ := syscall.UTF16PtrFromString("Сроки подписания")
	value, _ := syscall.UTF16PtrFromString(message)
	messageBox.Call(0, uintptr(unsafe.Pointer(value)), uintptr(unsafe.Pointer(title)), 0x10)
}
