package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"runtime"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"
)

const (
	trayMessage       = 0x8001 // WM_APP + 1
	trayServerStopped = 0x8002
	wmClose           = 0x0010
	wmDestroy         = 0x0002
	wmNull            = 0x0000
	wmContextMenu     = 0x007b
	wmLeftUp          = 0x0202
	wmRightUp         = 0x0205
	ninSelect         = 0x0400
	ninKeySelect      = 0x0401

	nimAdd        = 0
	nimDelete     = 2
	nimSetVersion = 4
	notifyVersion = 4

	trayOpen = 1
	trayExit = 2
)

var (
	user32              = syscall.NewLazyDLL("user32.dll")
	getModuleHandle     = syscall.NewLazyDLL("kernel32.dll").NewProc("GetModuleHandleW")
	shellNotifyIcon     = syscall.NewLazyDLL("shell32.dll").NewProc("Shell_NotifyIconW")
	registerWindowClass = user32.NewProc("RegisterClassW")
	unregisterClass     = user32.NewProc("UnregisterClassW")
	registerWindowMsg   = user32.NewProc("RegisterWindowMessageW")
	createWindow        = user32.NewProc("CreateWindowExW")
	defWindowProc       = user32.NewProc("DefWindowProcW")
	destroyWindow       = user32.NewProc("DestroyWindow")
	loadIcon            = user32.NewProc("LoadIconW")
	getMessage          = user32.NewProc("GetMessageW")
	translateMessage    = user32.NewProc("TranslateMessage")
	dispatchMessage     = user32.NewProc("DispatchMessageW")
	postQuitMessage     = user32.NewProc("PostQuitMessage")
	postMessage         = user32.NewProc("PostMessageW")
	createPopupMenu     = user32.NewProc("CreatePopupMenu")
	appendMenu          = user32.NewProc("AppendMenuW")
	destroyMenu         = user32.NewProc("DestroyMenu")
	trackPopupMenu      = user32.NewProc("TrackPopupMenu")
	getCursorPosition   = user32.NewProc("GetCursorPos")
	setForegroundWindow = user32.NewProc("SetForegroundWindow")
)

type windowClass struct {
	style       uint32
	windowProc  uintptr
	classExtra  int32
	windowExtra int32
	instance    uintptr
	icon        uintptr
	cursor      uintptr
	background  uintptr
	menuName    *uint16
	className   *uint16
}

type point struct {
	x int32
	y int32
}

type windowMessage struct {
	window  uintptr
	message uint32
	wParam  uintptr
	lParam  uintptr
	time    uint32
	point   point
	private uint32
}

// notifyIconData matches NOTIFYICONDATAW. The full structure is supported on Windows 10 and later.
type notifyIconData struct {
	size        uint32
	window      uintptr
	id          uint32
	flags       uint32
	callback    uint32
	icon        uintptr
	tip         [128]uint16
	state       uint32
	stateMask   uint32
	info        [256]uint16
	version     uint32
	infoTitle   [64]uint16
	infoFlags   uint32
	guid        [16]byte
	balloonIcon uintptr
}

func utf16Literal(text string) *uint16 {
	value, _ := syscall.UTF16PtrFromString(text)
	return value
}

func (icon *notifyIconData) notify(action uintptr) bool {
	ok, _, _ := shellNotifyIcon.Call(action, uintptr(unsafe.Pointer(icon)))
	return ok != 0
}

func (icon *notifyIconData) add() (added, modern bool) {
	if !icon.notify(nimAdd) {
		return false, false
	}
	icon.version = notifyVersion
	return true, icon.notify(nimSetVersion)
}

func showTrayMenu(window, menu uintptr, position point) uintptr {
	// Give the menu focus so a click outside dismisses it. WM_NULL lets Windows
	// discard the previous tracking state before the next menu open.
	setForegroundWindow.Call(window)
	const returnCommand = 0x100
	const nonotify = 0x80
	const rightButton = 0x02
	command, _, _ := trackPopupMenu.Call(menu, returnCommand|nonotify|rightButton,
		uintptr(position.x), uintptr(position.y), 0, window, 0)
	postMessage.Call(window, wmNull, 0, 0)
	return command
}

func runDesktop(server *http.Server, listener net.Listener, url string, _ *atomic.Int64) error {
	return runTray(server, listener, func() {
		if err := openBrowser(url); err != nil {
			showError(err.Error())
		}
	})
}

func runTray(server *http.Server, listener net.Listener, openRegistry func()) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	module, _, err := getModuleHandle.Call(0)
	if module == 0 {
		return fmt.Errorf("не удалось открыть ресурсы приложения: %w", err)
	}
	iconHandle, _, err := loadIcon.Call(module, 1)
	if iconHandle == 0 {
		return fmt.Errorf("не удалось загрузить значок приложения: %w", err)
	}
	restartMessageName := utf16Literal("TaskbarCreated")
	taskbarCreated, _, err := registerWindowMsg.Call(uintptr(unsafe.Pointer(restartMessageName)))
	if taskbarCreated == 0 {
		return fmt.Errorf("не удалось зарегистрировать сообщения панели задач: %w", err)
	}

	menu, _, err := createPopupMenu.Call()
	if menu == 0 {
		return fmt.Errorf("не удалось создать меню значка: %w", err)
	}
	defer destroyMenu.Call(menu)
	for _, item := range []struct {
		id   uintptr
		text string
	}{{trayOpen, "Открыть реестр"}, {trayExit, "Выход"}} {
		label := utf16Literal(item.text)
		if ok, _, err := appendMenu.Call(menu, 0, item.id, uintptr(unsafe.Pointer(label))); ok == 0 {
			return fmt.Errorf("не удалось настроить меню значка: %w", err)
		}
	}

	var icon notifyIconData
	var added, modern bool
	windowProc := syscall.NewCallback(func(window uintptr, message uint32, wParam, lParam uintptr) uintptr {
		switch message {
		case uint32(taskbarCreated):
			if icon.window != 0 {
				added, modern = icon.add()
			}
			return 0
		case trayMessage:
			event := uint32(lParam) & 0xffff
			switch {
			case event == ninSelect || event == ninKeySelect || (!modern && event == wmLeftUp):
				openRegistry()
			case event == wmContextMenu || (!modern && event == wmRightUp):
				var position point
				if modern {
					position = point{x: int32(int16(wParam)), y: int32(int16(wParam >> 16))}
				} else {
					getCursorPosition.Call(uintptr(unsafe.Pointer(&position)))
				}
				switch showTrayMenu(window, menu, position) {
				case trayOpen:
					openRegistry()
				case trayExit:
					postMessage.Call(window, wmClose, 0, 0)
				}
			}
			return 0
		case trayServerStopped:
			postMessage.Call(window, wmClose, 0, 0)
			return 0
		case wmDestroy:
			if added {
				icon.notify(nimDelete)
			}
			icon.window = 0
			postQuitMessage.Call(0)
			return 0
		default:
			result, _, _ := defWindowProc.Call(window, uintptr(message), wParam, lParam)
			return result
		}
	})
	name := utf16Literal("ContractTrackerTray")
	class := windowClass{windowProc: windowProc, instance: module, icon: iconHandle, className: name}
	if atom, _, err := registerWindowClass.Call(uintptr(unsafe.Pointer(&class))); atom == 0 {
		return fmt.Errorf("не удалось зарегистрировать окно трея: %w", err)
	}
	defer unregisterClass.Call(uintptr(unsafe.Pointer(name)), module)
	window, _, err := createWindow.Call(0, uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(name)),
		0, 0, 0, 0, 0, 0, 0, module, 0)
	if window == 0 {
		return fmt.Errorf("не удалось создать окно трея: %w", err)
	}

	const notificationFlags = 0x1 | 0x2 | 0x4 | 0x80 // callback, icon, tooltip, show tooltip in version 4
	icon = notifyIconData{size: uint32(unsafe.Sizeof(icon)), window: window, id: 1,
		flags: notificationFlags, callback: trayMessage, icon: iconHandle}
	tip, _ := syscall.UTF16FromString("Сроки подписания")
	copy(icon.tip[:], tip)
	added, modern = icon.add()
	if !added {
		destroyWindow.Call(window)
		return errors.New("не удалось добавить значок в область уведомлений Windows")
	}

	served := make(chan error, 1)
	go func() {
		err := serveHTTP(server, listener)
		served <- err
		if err != nil {
			postMessage.Call(window, trayServerStopped, 0, 0)
		}
	}()
	openRegistry()
	loopErr := dispatchTrayMessages()
	if icon.window != 0 {
		destroyWindow.Call(window)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := server.Shutdown(ctx); err != nil {
		server.Close()
	}
	return errors.Join(loopErr, <-served)
}

func dispatchTrayMessages() error {
	var message windowMessage
	for {
		result, _, err := getMessage.Call(uintptr(unsafe.Pointer(&message)), 0, 0, 0)
		switch int32(result) {
		case -1:
			return fmt.Errorf("ошибка обработки событий трея: %w", err)
		case 0:
			return nil
		default:
			translateMessage.Call(uintptr(unsafe.Pointer(&message)))
			dispatchMessage.Call(uintptr(unsafe.Pointer(&message)))
		}
	}
}
