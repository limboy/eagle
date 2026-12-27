package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// names lists the images of a folder by their paths in it.
func names(f *folderState) string {
	var out []string
	for _, img := range f.images {
		out = append(out, strings.TrimPrefix(img.Dir+"/"+img.Name, "/"))
	}
	slices.Sort(out)
	return strings.Join(out, " ")
}

func (l *Library) named(f *folderState, name string) *Image {
	return f.images[shortHash(filepath.Join(f.Path, name))]
}

func TestSyncTakesInOnlyChanges(t *testing.T) {
	l, root, f := testLibrary(t)
	j := string(testJPEG(t, 8, 6))
	if err := os.MkdirAll(filepath.Join(root, "sub", "deep"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, n := range []string{"a.jpg", "b.jpg", "sub/c.jpg", "sub/deep/d.jpg", ".hidden.jpg", "notes.md"} {
		write(t, filepath.Join(root, n), j)
	}
	check := func(what, want string) {
		t.Helper()
		if got := names(f); got != want {
			t.Errorf("%s: %q, want %q", what, got, want)
		}
		if f.Count != len(f.images) || len(l.images) != len(f.images) {
			t.Errorf("%s: count %d, %d in the library, %d in the folder", what, f.Count, len(l.images), len(f.images))
		}
	}
	l.sync(f, "")
	check("first listing", "a.jpg b.jpg sub/c.jpg sub/deep/d.jpg")
	a, b := l.named(f, "a.jpg"), l.named(f, "b.jpg")

	l.sync(f, "")
	if l.named(f, "a.jpg") != a {
		t.Error("an unchanged image was replaced")
	}

	write(t, filepath.Join(root, "b.jpg"), string(testJPEG(t, 30, 20)))
	write(t, filepath.Join(root, "e.jpg"), j)
	l.sync(f, "b.jpg", "e.jpg")
	check("written and created", "a.jpg b.jpg e.jpg sub/c.jpg sub/deep/d.jpg")
	if got := l.named(f, "b.jpg"); got == b || got.Width != 30 {
		t.Errorf("the changed image is %d wide", got.Width)
	}
	if l.named(f, "a.jpg") != a {
		t.Error("an image nothing happened to was replaced")
	}

	if err := os.Rename(filepath.Join(root, "sub"), filepath.Join(root, "new")); err != nil {
		t.Fatal(err)
	}
	l.sync(f, "new", "sub")
	check("folder renamed", "a.jpg b.jpg e.jpg new/c.jpg new/deep/d.jpg")

	if err := os.RemoveAll(filepath.Join(root, "new")); err != nil {
		t.Fatal(err)
	}
	l.sync(f, "new")
	check("folder removed", "a.jpg b.jpg e.jpg")

	if err := os.RemoveAll(root); err != nil {
		t.Fatal(err)
	}
	l.sync(f, "")
	check("folder gone", "")
	if !f.Missing {
		t.Error("the folder isn't marked missing")
	}
}

func TestSyncFollowsSidecars(t *testing.T) {
	l, root, f := testLibrary(t)
	write(t, filepath.Join(root, "a.jpg"), string(testJPEG(t, 8, 6)))
	write(t, filepath.Join(root, "b.jpg"), string(testJPEG(t, 8, 6)))
	l.sync(f, "")
	b := l.named(f, "b.jpg")
	l.SetRating([]string{shortHash(filepath.Join(root, "a.jpg"))}, 3)

	step := func(want string) {
		t.Helper()
		if a := l.named(f, "a.jpg"); a.Caption != want || a.Rating != 3 {
			t.Errorf("caption %q, rating %d; want %q, 3", a.Caption, a.Rating, want)
		}
	}
	note, post := filepath.Join(root, "a.txt"), filepath.Join(root, "a.jpg.json")
	write(t, note, "a note")
	l.sync(f, "a.txt")
	step("a note")
	write(t, note, "a longer note")
	l.sync(f, "a.txt")
	step("a longer note")
	write(t, post, `{"content": "the post"}`)
	l.sync(f, "a.jpg.json")
	step("the post") // it goes before the note
	if err := os.Remove(post); err != nil {
		t.Fatal(err)
	}
	l.sync(f, "a.jpg.json")
	step("a longer note")
	if err := os.Remove(note); err != nil {
		t.Fatal(err)
	}
	l.sync(f, "a.txt")
	step("")
	if l.named(f, "b.jpg") != b {
		t.Error("another image was replaced")
	}
}

func TestSyncLinkedFolder(t *testing.T) {
	root := t.TempDir()
	write(t, filepath.Join(root, "a.jpg"), string(testJPEG(t, 8, 6)))
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(root, link); err != nil {
		t.Skip(err)
	}
	l, f := libraryOf(t, link)
	l.sync(f, "")
	if got := names(f); got != "a.jpg" || f.images[shortHash(filepath.Join(link, "a.jpg"))] == nil {
		t.Errorf("got %q", got)
	}
}

func TestTopmost(t *testing.T) {
	got := topmost([]string{"a/b.jpg", "a", "ab/c.jpg", "a/x/y.jpg", "a"})
	slices.Sort(got)
	if !slices.Equal(got, []string{"a", "ab/c.jpg"}) {
		t.Errorf("got %q", got)
	}
	if got := topmost([]string{"a", "."}); !slices.Equal(got, []string{""}) {
		t.Errorf("with the whole folder: %q", got)
	}
}

// Downloaders give files the date of the post they are from.
func TestAddedIsNotModified(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.jpg")
	write(t, path, "x")
	old := time.Now().AddDate(-3, 0, 0)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	got, ok := addedTime(path)
	if !ok {
		t.Skip("this disk doesn't keep when files were added")
	}
	if d := time.Since(got); d < -time.Minute || d > time.Minute {
		t.Errorf("added %v ago, want just now", d)
	}
}

// The whole of it: files that change on disk while the folder is followed.
func TestFollow(t *testing.T) {
	parent := t.TempDir()
	root := filepath.Join(parent, "pics")
	if err := os.Mkdir(root, 0o755); err != nil {
		t.Fatal(err)
	}
	j := string(testJPEG(t, 8, 6))
	write(t, filepath.Join(root, "a.jpg"), j)
	l, f := libraryOf(t, root)
	go l.follow(f)
	is := func(want string) {
		t.Helper()
		until(t, l, want, func() bool { return names(f) == want })
	}
	is("a.jpg")

	if err := os.Mkdir(filepath.Join(root, "sub"), 0o755); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(root, "sub", "b.jpg"), j)
	write(t, filepath.Join(root, "sub", "b.jpg.json"), `{"content": "hello"}`)
	is("a.jpg sub/b.jpg")
	until(t, l, "the caption", func() bool { return l.named(f, "sub/b.jpg").Caption == "hello" })

	if err := os.Rename(filepath.Join(root, "a.jpg"), filepath.Join(root, "A.jpg")); err != nil {
		t.Fatal(err)
	}
	is("A.jpg sub/b.jpg")

	// The disk goes away and comes back.
	if err := os.Rename(root, root+"-away"); err != nil {
		t.Fatal(err)
	}
	until(t, l, "the folder to be missing", func() bool { return f.Missing && len(f.images) == 0 })
	if err := os.Rename(root+"-away", root); err != nil {
		t.Fatal(err)
	}
	is("A.jpg sub/b.jpg")
}

// Conversions of images the user has flipped past aren't started.
func TestDroppedPreviewIsNotMade(t *testing.T) {
	l := newLibrary()
	l.cacheDir = t.TempDir()
	l.images["x"] = &Image{ID: "x", Path: "/none.heic", Kind: KindHEIC, Version: "abcd"}
	for range cap(l.previews) {
		l.previews <- struct{}{}
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		mediaHandler{l}.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(ctx, http.MethodGet, "/full/x", nil))
		close(done)
	}()
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("still waiting")
	}
}
