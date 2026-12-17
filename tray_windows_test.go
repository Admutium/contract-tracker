package main

import (
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"testing"
	"time"
	"unsafe"
)

var (
	findWindow               = user32.NewProc("FindWindowW")
	getWindowThreadProcessID = user32.NewProc("GetWindowThreadProcessId")
)

func findWindowOfClass(class string) uintptr {
	name := utf16Literal(class)
	window, _, _ := findWindow.Call(uintptr(unsafe.Pointer(name)), 0)
	return window
}

func TestExecutableHasTrayIcon(t *testing.T) {
	module, _, _ := getModuleHandle.Call(0)
	if icon, _, err := loadIcon.Call(module, 1); icon == 0 {
		t.Fatalf("load embedded Windows icon: %v", err)
	}
}

func TestWindowsTrayOpensAndExits(t *testing.T) {
	if findWindowOfClass("Shell_TrayWnd") == 0 {
		t.Skip("Explorer's notification area is unavailable in this Windows session")
	}
	t.Run("tray exit", func(t *testing.T) { testWindowsTrayExit(t, false) })
	t.Run("local server shutdown", func(t *testing.T) { testWindowsTrayExit(t, true) })
}

func testWindowsTrayExit(t *testing.T, stopServer bool) {
	t.Helper()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, "ok")
	})}
	opened := make(chan struct{}, 2)
	finished := make(chan error, 1)
	go func() {
		finished <- runTray(server, listener, func() { opened <- struct{}{} })
	}()
	defer server.Close()

	awaitOpen := func() {
		t.Helper()
		select {
		case <-opened:
		case err := <-finished:
			t.Fatalf("tray stopped before opening the registry: %v", err)
		case <-time.After(5 * time.Second):
			t.Fatal("tray did not open the registry")
		}
	}
	awaitOpen()
	window := findWindowOfClass("ContractTrackerTray")
	var owner uint32
	getWindowThreadProcessID.Call(window, uintptr(unsafe.Pointer(&owner)))
	if window == 0 || owner != uint32(os.Getpid()) {
		t.Fatal("did not find the tray window belonging to the test process")
	}

	client := &http.Client{Timeout: 2 * time.Second}
	url := "http://" + listener.Addr().String()
	response, err := client.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	body, err := io.ReadAll(response.Body)
	response.Body.Close()
	if err != nil || string(body) != "ok" {
		t.Fatalf("local UI returned %q (%v)", body, err)
	}
	if ok, _, err := postMessage.Call(window, trayMessage, 0, ninSelect); ok == 0 {
		t.Fatalf("send tray activation: %v", err)
	}
	awaitOpen()
	if stopServer {
		shutdownHTTP(server)
	} else if ok, _, err := postMessage.Call(window, wmClose, 0, 0); ok == 0 {
		t.Fatalf("send tray exit: %v", err)
	}
	select {
	case err := <-finished:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(7 * time.Second):
		t.Fatal("closing the tray did not stop the local UI")
	}
	if response, err := client.Get(url); err == nil {
		response.Body.Close()
		t.Fatal("local UI still responds after tray exit")
	}
}
