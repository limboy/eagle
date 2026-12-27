//go:build !darwin

package main

import "time"

// addedTime is known on macOS only.
func addedTime(string) (time.Time, bool) { return time.Time{}, false }
