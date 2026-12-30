package main

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func testPNG(t testing.TB, img image.Image) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestUseOriginalThumb(t *testing.T) {
	cases := []struct {
		name string
		img  Image
		want bool
	}{
		{"small jpg", Image{Kind: KindJPG, Width: 512, Height: 384, Size: 50 << 10}, true},
		{"small png", Image{Kind: KindPNG, Width: 200, Height: 200, Size: 10 << 10}, true},
		{"small webp", Image{Kind: KindWEBP, Width: 400, Height: 300, Size: 40 << 10}, true},
		{"gif excluded", Image{Kind: KindGIF, Width: 200, Height: 200, Size: 10 << 10}, false},
		{"heic excluded", Image{Kind: KindHEIC, Width: 200, Height: 200, Size: 10 << 10}, false},
		{"too wide", Image{Kind: KindJPG, Width: thumbSize + 1, Height: 300, Size: 50 << 10}, false},
		{"too tall", Image{Kind: KindJPG, Width: 300, Height: thumbSize + 1, Size: 50 << 10}, false},
		{"too many bytes", Image{Kind: KindPNG, Width: 400, Height: 400, Size: thumbMaxOriginalBytes + 1}, false},
		{"unknown dims", Image{Kind: KindJPG, Width: 0, Height: 0, Size: 10 << 10}, false},
	}
	for _, tc := range cases {
		if got := useOriginalThumb(&tc.img); got != tc.want {
			t.Errorf("%s: got %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestExtractPaletteTransparentPNG(t *testing.T) {
	img := image.NewNRGBA(image.Rect(0, 0, 20, 20))
	// Fill 25% with solid red; leave 75% fully transparent.
	for y := 0; y < 10; y++ {
		for x := 0; x < 10; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: 220, G: 30, B: 30, A: 255})
		}
	}
	sw, err := extractPalette(bytes.NewReader(testPNG(t, img)))
	if err != nil {
		t.Fatal(err)
	}
	if len(sw) != 1 || colorFamily(sw[0].Hex) != "red" {
		t.Errorf("palette = %+v, want single red swatch", sw)
	}

	// All-transparent PNG should return empty palette without error.
	empty := image.NewNRGBA(image.Rect(0, 0, 10, 10))
	sw, err = extractPalette(bytes.NewReader(testPNG(t, empty)))
	if err != nil || len(sw) != 0 {
		t.Errorf("empty transparent png: got %+v, %v", sw, err)
	}
}

func TestSmallOriginalSkipsThumbAndLargeUsesThumb(t *testing.T) {
	l, root, f := testLibrary(t)
	smallPath := filepath.Join(root, "small.png")
	largePath := filepath.Join(root, "large.jpg")

	smallImg := image.NewRGBA(image.Rect(0, 0, 120, 80))
	for y := 0; y < 80; y++ {
		for x := 0; x < 120; x++ {
			smallImg.Set(x, y, color.RGBA{R: 40, G: 120, B: 220, A: 255})
		}
	}
	smallBytes := testPNG(t, smallImg)
	if err := os.WriteFile(smallPath, smallBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(largePath, testJPEG(t, 1200, 800), 0o644); err != nil {
		t.Fatal(err)
	}

	l.sync(f, "")
	small := l.named(f, "small.png")
	large := l.named(f, "large.jpg")
	until(t, l, "indexing to finish", func() bool {
		return f.Indexing == nil && len(small.Palette) > 0 && len(large.Palette) > 0
	})

	if fileExists(l.thumbPath(small)) {
		t.Errorf("small PNG should not have a cached thumbnail at %s", l.thumbPath(small))
	}
	if !fileExists(l.thumbPath(large)) {
		t.Errorf("large JPG should have a cached thumbnail at %s", l.thumbPath(large))
	}

	// Verify the large thumbnail was scaled to <= thumbSize.
	w, h, err := readDimensions(l.thumbPath(large), KindJPG)
	if err != nil {
		t.Fatal(err)
	}
	if w != thumbSize || h > thumbSize {
		t.Errorf("large thumb dims = %d×%d, want longest edge %d", w, h, thumbSize)
	}

	// mediaHandler serves the original PNG bytes directly for small.png.
	rec := httptest.NewRecorder()
	mediaHandler{l}.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/thumb/"+small.ID, nil))
	if rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), smallBytes) {
		t.Errorf("small thumb response: status=%d len=%d, want original %d bytes", rec.Code, rec.Body.Len(), len(smallBytes))
	}
}

func TestPruneCacheOrphansAndRedundantThumbs(t *testing.T) {
	l, root, f := testLibrary(t)
	smallPath := filepath.Join(root, "small.jpg")
	largePath := filepath.Join(root, "large.jpg")
	if err := os.WriteFile(smallPath, testJPEG(t, 200, 150), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(largePath, testJPEG(t, 900, 600), 0o644); err != nil {
		t.Fatal(err)
	}

	l.sync(f, "")
	small := l.named(f, "small.jpg")
	large := l.named(f, "large.jpg")
	until(t, l, "indexing to finish", func() bool {
		return f.Indexing == nil && l.cache[small.Version] != nil && l.cache[large.Version] != nil
	})

	// Seed a redundant thumb for the small original, plus dead thumb/preview/index/tmp files.
	redundantThumb := l.thumbPath(small)
	orphanThumb := filepath.Join(l.cacheDir, "thumbs", "zz", "zzdeadbeef.jpg")
	orphanPreview := filepath.Join(l.cacheDir, "previews", "zzdeadbeef.jpg")
	staleTmp := filepath.Join(l.cacheDir, "thumbs", "zz", "zzstale.jpg.tmp.jpg")
	freshTmp := filepath.Join(l.cacheDir, "thumbs", "yy", "yyfresh.jpg.tmp.jpg")
	for _, p := range []string{redundantThumb, orphanThumb, orphanPreview, staleTmp, freshTmp} {
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		write(t, p, "dummy")
	}
	oldTime := time.Now().Add(-10 * time.Minute)
	if err := os.Chtimes(staleTmp, oldTime, oldTime); err != nil {
		t.Fatal(err)
	}
	l.mu.Lock()
	l.cache["zzdeadbeef"] = &cached{V: cacheVersion, W: 100, H: 100}
	l.mu.Unlock()

	l.pruneCache()

	if fileExists(redundantThumb) {
		t.Error("redundant thumb for small original was not pruned")
	}
	if fileExists(orphanThumb) {
		t.Error("orphan thumb was not pruned")
	}
	if fileExists(orphanPreview) {
		t.Error("orphan preview was not pruned")
	}
	if fileExists(staleTmp) {
		t.Error("stale tmp file was not pruned")
	}
	if !fileExists(freshTmp) {
		t.Error("fresh tmp file was wrongly pruned")
	}
	if fileExists(filepath.Join(l.cacheDir, "thumbs", "zz")) {
		t.Error("empty shard directory was not removed")
	}
	if !fileExists(l.thumbPath(large)) {
		t.Error("live large thumb was wrongly pruned")
	}
	l.mu.Lock()
	_, hasOrphan := l.cache["zzdeadbeef"]
	_, hasLive := l.cache[large.Version]
	l.mu.Unlock()
	if hasOrphan || !hasLive {
		t.Errorf("cache map after prune: hasOrphan=%v hasLive=%v", hasOrphan, hasLive)
	}

	// Removing the folder should allow pruning its remaining cache files.
	if err := l.RemoveFolder(f.ID); err != nil {
		t.Fatal(err)
	}
	l.pruneCache()
	if fileExists(l.thumbPath(large)) {
		t.Error("removed folder thumb was not pruned")
	}
	l.mu.Lock()
	nCache := len(l.cache)
	l.mu.Unlock()
	if nCache != 0 {
		t.Errorf("expected empty cache map after removing only folder, got %d", nCache)
	}
}

func TestPruneSkipsOrphansWhenFolderOfflineOrUnlisted(t *testing.T) {
	l, root, f := testLibrary(t)
	// Add a second folder that hasn't been listed yet.
	other := newFolderState("other", filepath.Join(t.TempDir(), "other"))
	l.folders = append(l.folders, other)

	if err := os.WriteFile(filepath.Join(root, "a.jpg"), testJPEG(t, 800, 600), 0o644); err != nil {
		t.Fatal(err)
	}
	l.sync(f, "")

	orphanThumb := filepath.Join(l.cacheDir, "thumbs", "aa", "aaoffline.jpg")
	if err := os.MkdirAll(filepath.Dir(orphanThumb), 0o755); err != nil {
		t.Fatal(err)
	}
	write(t, orphanThumb, "keep")
	l.mu.Lock()
	l.cache["aaoffline"] = &cached{V: cacheVersion, W: 10, H: 10}
	l.mu.Unlock()

	// Unlisted second folder blocks orphan pruning.
	l.pruneCache()
	if !fileExists(orphanThumb) {
		t.Fatal("pruned while another folder was still unlisted")
	}

	// Marking the second folder listed but missing (ejected disk) still blocks orphan pruning.
	l.mu.Lock()
	other.listed = true
	other.Missing = true
	l.mu.Unlock()
	l.pruneCache()
	if !fileExists(orphanThumb) {
		t.Fatal("pruned while another folder was offline/missing")
	}

	// Once all folders are listed and online, pruning proceeds.
	l.mu.Lock()
	other.Missing = false
	l.mu.Unlock()
	l.pruneCache()
	if fileExists(orphanThumb) {
		t.Fatal("orphan was not pruned once all folders were listed and online")
	}
}

func TestPreviewLRUCapAndTouch(t *testing.T) {
	l := newLibrary()
	l.cacheDir = t.TempDir()
	l.maxPreviewBytes = 100

	dir := filepath.Join(l.cacheDir, "previews")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	data := bytes.Repeat([]byte("x"), 45)
	p1 := filepath.Join(dir, "v1.jpg")
	p2 := filepath.Join(dir, "v2.jpg")
	p3 := filepath.Join(dir, "v3.jpg")
	for _, p := range []string{p1, p2, p3} {
		if err := os.WriteFile(p, data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Now()
	_ = os.Chtimes(p1, now.Add(-30*time.Minute), now.Add(-30*time.Minute))
	_ = os.Chtimes(p2, now.Add(-20*time.Minute), now.Add(-20*time.Minute))
	_ = os.Chtimes(p3, now.Add(-10*time.Minute), now.Add(-10*time.Minute))

	// Serve v1 via mediaHandler so its mtime is touched and it becomes newest.
	l.images["id1"] = &Image{ID: "id1", Kind: KindHEIC, Version: "v1"}
	rec := httptest.NewRecorder()
	mediaHandler{l}.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/full/id1", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}

	// Total is 135 bytes > 100 cap; v2 (now oldest) should be evicted, v1 and v3 kept (90 bytes).
	l.trimPreviews()

	if !fileExists(p1) {
		t.Error("recently accessed preview v1 was evicted")
	}
	if fileExists(p2) {
		t.Error("oldest preview v2 was not evicted")
	}
	if !fileExists(p3) {
		t.Error("recent preview v3 was evicted")
	}
}
