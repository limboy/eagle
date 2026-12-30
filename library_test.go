package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// testLibrary is a library of one folder, root, that isn't listed yet.
func testLibrary(t *testing.T) (l *Library, root string, f *folderState) {
	t.Helper()
	root = t.TempDir()
	l, f = libraryOf(t, root)
	return l, root, f
}

func libraryOf(t *testing.T, root string) (*Library, *folderState) {
	t.Helper()
	l := newLibrary()
	l.cacheDir = t.TempDir()
	f := newFolderState(folderID(root), root)
	l.folders = []*folderState{f}
	t.Cleanup(func() {
		f.cancel()
		// Wait for the images being indexed, which write to the cache.
		for range cap(l.work) {
			l.work <- struct{}{}
		}
		l.mu.Lock()
		if l.pruneTimer != nil {
			l.pruneTimer.Stop()
		}
		if l.previewTrimTimer != nil {
			l.previewTrimTimer.Stop()
		}
		if l.cacheTimer != nil {
			l.cacheTimer.Stop()
		}
		if l.saveTimer != nil {
			l.saveTimer.Stop()
		}
		l.mu.Unlock()
	})
	return l, f
}

// until waits for ok, which is called with the library locked.
func until(t *testing.T, l *Library, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		l.mu.Lock()
		done := ok()
		l.mu.Unlock()
		if done {
			return
		}
		if time.Now().After(end) {
			t.Fatalf("waited too long for: %s", what)
		}
	}
}

func write(t *testing.T, path, text string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

func read(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestRestoreKeepsNewFile(t *testing.T) {
	l, root, _ := testLibrary(t)
	original, trashed := filepath.Join(root, "a.jpg"), filepath.Join(t.TempDir(), "a.jpg")
	write(t, trashed, "old")
	write(t, original, "new")
	l.trashed["x"] = trashedFile{original: original, trashed: trashed}

	if err := l.Restore([]string{"x"}); err == nil {
		t.Error("no error though another file is in the way")
	}
	if got := read(t, original); got != "new" {
		t.Errorf("the new file was replaced: %q", got)
	}
	if got := read(t, trashed); got != "old" {
		t.Errorf("the trashed file changed: %q", got)
	}

	// With the file out of the way, it can still be undone.
	if err := os.Remove(original); err != nil {
		t.Fatal(err)
	}
	if err := l.Restore([]string{"x"}); err != nil {
		t.Fatal(err)
	}
	if got := read(t, original); got != "old" {
		t.Errorf("restored %q", got)
	}
}

func TestTrashReportsWhatMoved(t *testing.T) {
	l := newLibrary()
	l.images["a"] = &Image{ID: "a", Path: "/a.jpg"}
	l.images["b"] = &Image{ID: "b", Path: "/b.jpg"}
	got := l.trash([]string{"a", "b"}, func(p string) (string, error) {
		if p == "/b.jpg" {
			return "", errors.New("locked")
		}
		return "/trash" + p, nil
	})
	if len(got.Moved) != 1 || got.Moved[0] != "a" || got.Problem != "locked" {
		t.Errorf("trash = %+v", got)
	}
	if l.trashed["a"].trashed != "/trash/a.jpg" {
		t.Errorf("the moved image can't be undone: %+v", l.trashed)
	}
}

func TestLoadLibrary(t *testing.T) {
	const good = `{"folders":[{"id":"f","path":"/f"}],"meta":{"i":{"rating":5}}}`

	t.Run("new", func(t *testing.T) {
		s, notice, readOnly := loadLibrary(t.TempDir())
		if len(s.Folders) != 0 || notice != "" || readOnly {
			t.Errorf("got %+v, %q, %v", s, notice, readOnly)
		}
	})
	t.Run("good", func(t *testing.T) {
		dir := t.TempDir()
		write(t, filepath.Join(dir, "library.json"), good)
		s, notice, _ := loadLibrary(dir)
		if len(s.Folders) != 1 || s.Meta["i"].Rating != 5 || notice != "" {
			t.Errorf("got %+v, %q", s, notice)
		}
	})
	for _, damaged := range []string{"", good[:40]} {
		t.Run(fmt.Sprintf("damaged at %d bytes", len(damaged)), func(t *testing.T) {
			dir := t.TempDir()
			write(t, filepath.Join(dir, "library.json"), damaged)
			write(t, filepath.Join(dir, "library.json.bak"), good)
			s, notice, readOnly := loadLibrary(dir)
			if len(s.Folders) != 1 || s.Meta["i"] == nil || notice == "" || readOnly {
				t.Errorf("got %+v, %q, %v", s, notice, readOnly)
			}
			aside, _ := filepath.Glob(filepath.Join(dir, "library.damaged-*.json"))
			if len(aside) != 1 || read(t, aside[0]) != damaged {
				t.Errorf("the damaged file wasn't kept: %v", aside)
			}
		})
	}
	t.Run("unreadable", func(t *testing.T) {
		dir := t.TempDir()
		// A directory in its place can't be read as a file.
		if err := os.Mkdir(filepath.Join(dir, "library.json"), 0o755); err != nil {
			t.Fatal(err)
		}
		if _, notice, readOnly := loadLibrary(dir); notice == "" || !readOnly {
			t.Errorf("got %q, %v", notice, readOnly)
		}
	})
}

func TestSaveKeepsBackup(t *testing.T) {
	l, _, _ := testLibrary(t)
	l.dataDir = t.TempDir()
	l.images["i"] = &Image{ID: "i"}
	path := filepath.Join(l.dataDir, "library.json")
	write(t, path, "before")
	l.SetRating([]string{"i"}, 4)
	for end := time.Now().Add(5 * time.Second); read(t, path) == "before"; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("not saved")
		}
	}
	if got := read(t, path+".bak"); got != "before" {
		t.Errorf("backup = %q", got)
	}
	if s, _, _ := loadLibrary(l.dataDir); s.Meta["i"] == nil || s.Meta["i"].Rating != 4 {
		t.Errorf("saved %+v", s)
	}
}

// A rating given while the folder is being listed must not disappear.
func TestRatingDuringSync(t *testing.T) {
	root := t.TempDir()
	j := string(testJPEG(t, 4, 4))
	for i := range 1500 {
		write(t, filepath.Join(root, fmt.Sprintf("%04d.jpg", i)), j)
	}
	path := filepath.Join(root, "0000.jpg")
	id := shortHash(path)
	for ms := 1; ms < 30; ms += 2 {
		l, f := libraryOf(t, root)
		// Known in an older version, so it is read again.
		img := &Image{ID: id, Folder: f.ID, Path: path}
		l.images[id], f.images[id] = img, img
		done := make(chan struct{})
		go func() { l.sync(f, ""); close(done) }()
		time.Sleep(time.Duration(ms) * time.Millisecond)
		l.SetRating([]string{id}, 5)
		<-done
		f.cancel()
		l.mu.Lock()
		if got := l.images[id].Rating; got != 5 || l.images[id] == img {
			t.Errorf("rated %d ms into the listing: shown as %d", ms, got)
		}
		l.mu.Unlock()
	}
}

// Sizes indexed before orientation was read right are read again, without
// finding the palette anew.
func TestOldIndexSizesAreReadAgain(t *testing.T) {
	l, root, f := testLibrary(t)
	path := filepath.Join(root, "a.jpg")
	write(t, path, string(turnedJPEG(t, 5000)))
	st, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	v := stamp(path, st)
	l.cache[v] = &cached{W: 400, H: 300, Palette: []string{"#123456"}, Weights: []float64{1}}
	l.sync(f, "")
	until(t, l, "the size to be read again", func() bool { return l.cache[v].V == cacheVersion })
	l.mu.Lock()
	defer l.mu.Unlock()
	img := l.images[shortHash(path)]
	if img.Width != 300 || img.Height != 400 || len(img.Palette) != 1 || img.Palette[0] != "#123456" {
		t.Errorf("got %d×%d %v", img.Width, img.Height, img.Palette)
	}
}
