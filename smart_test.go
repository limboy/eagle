package main

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestSmartFolders(t *testing.T) {
	l, _, _ := testLibrary(t)
	l.dataDir = t.TempDir()
	if _, err := l.SaveSmartFolder(SmartFolder{Name: "  "}); err == nil {
		t.Error("saved without a name")
	}
	rule := SmartRule{
		Scope: SmartScope{Kind: "folder", Folder: "f", Dir: "a/b"},
		Query: "sun", Colors: []string{"red"}, Kinds: []Kind{KindJPG}, Shapes: []string{"square"},
		MinRes: 1920, MinRating: 3, Date: "week", DateBy: "added",
	}
	a, err := l.SaveSmartFolder(SmartFolder{Name: " Red ", Rule: rule})
	if err != nil || a.ID == "" || a.Name != "Red" {
		t.Fatalf("saved %+v, %v", a, err)
	}
	b, _ := l.SaveSmartFolder(SmartFolder{Name: "Other"})
	if b.ID == a.ID {
		t.Error("two smart folders with one ID")
	}
	a.Name = "Redder"
	if _, err := l.SaveSmartFolder(a); err != nil {
		t.Fatal(err)
	}
	if err := l.RemoveSmartFolder(b.ID); err != nil {
		t.Fatal(err)
	}
	if err := l.RemoveSmartFolder(b.ID); err == nil {
		t.Error("removed twice")
	}
	if got := l.Snapshot().Smart; len(got) != 1 || !reflect.DeepEqual(got[0], a) {
		t.Errorf("snapshot has %+v", got)
	}

	// Undo of a removal keeps the ID.
	if back, _ := l.SaveSmartFolder(b); back.ID != b.ID || len(l.smart) != 2 {
		t.Errorf("put back as %+v, %d in all", back, len(l.smart))
	}

	path := filepath.Join(l.dataDir, "library.json")
	for end := time.Now().Add(5 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		if b, _ := os.ReadFile(path); strings.Contains(string(b), "Redder") {
			break
		}
		if time.Now().After(end) {
			t.Fatal("not saved")
		}
	}
	saved, _, _ := loadLibrary(l.dataDir)
	if len(saved.Smart) != 2 || !reflect.DeepEqual(saved.Smart[0], a) {
		t.Errorf("read back %+v", saved.Smart)
	}
}

func TestSubfolder(t *testing.T) {
	if got, err := subfolder("/r", "a/b"); err != nil || got != "/r/a/b" {
		t.Errorf("got %q, %v", got, err)
	}
	for _, dir := range []string{"..", "a/../../x", "/etc"} {
		if got, err := subfolder("/r", dir); err == nil {
			t.Errorf("%q gave %q", dir, got)
		}
	}
}
