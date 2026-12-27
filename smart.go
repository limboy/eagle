package main

import (
	"crypto/rand"
	"errors"
	"slices"
	"strings"
)

// SmartFolder is a saved search: it shows the images that match its rule,
// whichever they are at the time. Pages do the matching.
type SmartFolder struct {
	ID   string    `json:"id"`
	Name string    `json:"name"`
	Rule SmartRule `json:"rule"`
}

// SmartRule is what the images of a smart folder have in common: where they
// are, and the filters that were on when it was saved. An empty condition
// lets every image through.
type SmartRule struct {
	Scope     SmartScope `json:"scope"`
	Query     string     `json:"query"`
	Colors    []string   `json:"colors"`
	Kinds     []Kind     `json:"kinds"`
	Shapes    []string   `json:"shapes"`
	MinRes    int        `json:"minRes"`
	MinRating int        `json:"minRating"`
	// Date is a range up to now, such as "week", and DateBy the date it is
	// about, "added" or "modified".
	Date   string `json:"date"`
	DateBy string `json:"dateBy"`
}

// SmartScope is the part of the library a smart folder looks in: "all",
// "recent", "favorites", "untagged", "folder" with its ID and subfolder, or
// "tag".
type SmartScope struct {
	Kind   string `json:"kind"`
	Folder string `json:"folder"`
	Dir    string `json:"dir"`
	Tag    string `json:"tag"`
}

// SaveSmartFolder adds a smart folder, or replaces the one with its ID. It
// returns it as it was saved, with the ID of a new one.
func (l *Library) SaveSmartFolder(s SmartFolder) (SmartFolder, error) {
	s.Name = strings.TrimSpace(s.Name)
	if s.Name == "" {
		return SmartFolder{}, errors.New("a smart folder needs a name")
	}
	if s.ID == "" {
		s.ID = rand.Text()
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if i := l.smartIndex(s.ID); i >= 0 {
		l.smart[i] = s
	} else {
		l.smart = append(l.smart, s)
	}
	l.saveLocked()
	return s, nil
}

// RemoveSmartFolder removes a smart folder. Its images stay in the library.
func (l *Library) RemoveSmartFolder(id string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	i := l.smartIndex(id)
	if i < 0 {
		return errors.New("no such smart folder")
	}
	l.smart = slices.Delete(l.smart, i, i+1)
	l.saveLocked()
	return nil
}

func (l *Library) smartIndex(id string) int {
	return slices.IndexFunc(l.smart, func(s SmartFolder) bool { return s.ID == id })
}
