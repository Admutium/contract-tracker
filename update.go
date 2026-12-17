package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

type release struct {
	Version string `json:"version"`
	SHA256  string `json:"sha256"`
}

const maxReleaseBytes = 150 << 20

func parseVersion(value string) ([3]int, error) {
	var result [3]int
	parts := strings.Split(value, ".")
	if len(parts) != len(result) {
		return result, errors.New("invalid version format")
	}
	for i, part := range parts {
		n, err := strconv.Atoi(part)
		if err != nil || n < 0 || strconv.Itoa(n) != part {
			return result, errors.New("invalid version component")
		}
		result[i] = n
	}
	return result, nil
}

func launchUpdate(root string) (bool, error) {
	cache, err := os.UserCacheDir()
	if err != nil {
		return false, err
	}
	path, err := prepareUpdate(root, filepath.Join(cache, "ContractTracker", "releases"), version)
	if err != nil || path == "" {
		return false, err
	}
	cmd := exec.Command(path, "-updated-worker", "-shared-dir", root)
	if err := cmd.Start(); err != nil {
		return false, err
	}
	cmd.Process.Release()
	return true, nil
}

func prepareUpdate(root, cache, current string) (string, error) {
	file, err := os.Open(filepath.Join(root, "updates", "release.json"))
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	defer file.Close()
	info, err := io.ReadAll(io.LimitReader(file, 8193))
	if err != nil {
		return "", err
	}
	if len(info) > 8192 {
		return "", errors.New("release manifest too large")
	}
	var next release
	if err := json.Unmarshal(info, &next); err != nil {
		return "", err
	}
	target, err := parseVersion(next.Version)
	if err != nil {
		return "", err
	}
	base, err := parseVersion(current)
	if err != nil {
		return "", err
	}
	newer := false
	for i, component := range target {
		if component == base[i] {
			continue
		}
		newer = component > base[i]
		break
	}
	if !newer {
		return "", nil
	}
	digest, err := hex.DecodeString(next.SHA256)
	if err != nil || len(digest) != sha256.Size {
		return "", errors.New("invalid SHA-256")
	}
	checksum := hex.EncodeToString(digest)
	destination := filepath.Join(cache, next.Version+"-"+checksum+".exe")
	if hash, err := hashFile(destination); err == nil && hash == checksum {
		return destination, nil
	}

	err = os.MkdirAll(cache, 0700)
	if err != nil {
		return "", err
	}
	source, err := os.Open(filepath.Join(root, "updates", "ContractTracker-"+next.Version+".exe"))
	if err != nil {
		return "", err
	}
	defer source.Close()
	stage, err := os.CreateTemp(cache, ".update-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(stage.Name())
	sum := sha256.New()
	count, copyErr := io.Copy(io.MultiWriter(stage, sum), io.LimitReader(source, maxReleaseBytes+1))
	if copyErr == nil {
		copyErr = stage.Sync()
	}
	closeErr := stage.Close()
	if copyErr != nil {
		return "", copyErr
	}
	if closeErr != nil {
		return "", closeErr
	}
	if count > maxReleaseBytes || hex.EncodeToString(sum.Sum(nil)) != checksum {
		return "", errors.New("release checksum mismatch or size limit exceeded")
	}
	if err := os.Rename(stage.Name(), destination); err != nil {
		// A second launcher may have cached and launched the same version concurrently.
		if hash, checkErr := hashFile(destination); checkErr != nil || hash != checksum {
			return "", err
		}
	}
	return destination, nil
}

func hashFile(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	sum := sha256.New()
	n, err := io.Copy(sum, io.LimitReader(file, maxReleaseBytes+1))
	if err != nil {
		return "", err
	}
	if n > maxReleaseBytes {
		return "", fmt.Errorf("release exceeds %d bytes", maxReleaseBytes)
	}
	return hex.EncodeToString(sum.Sum(nil)), nil
}
