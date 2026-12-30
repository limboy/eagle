package main

import (
	"cmp"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const (
	// defaultMaxPreviewBytes caps on-demand viewer previews in previews/.
	defaultMaxPreviewBytes = 256 << 20
	// staleTempAge is how old a .tmp.jpg file must be before pruning removes it.
	staleTempAge = 5 * time.Minute
	// previewTouchInterval avoids rewriting mtime on repeated hits to a preview.
	previewTouchInterval = time.Minute
	// pruneDelay coalesces bursts of file changes before walking the cache.
	pruneDelay = 2 * time.Second
)

// canPruneLocked reports whether every folder in the library has completed its
// initial listing and is currently reachable. While any folder is still being
// listed or is on an offline disk, orphan pruning is skipped so cached files
// aren't wiped prematurely.
func (l *Library) canPruneLocked() bool {
	for _, f := range l.folders {
		if !f.listed || f.Missing {
			return false
		}
	}
	return true
}

func (l *Library) schedulePrune() {
	l.mu.Lock()
	l.schedulePruneLocked()
	l.mu.Unlock()
}

func (l *Library) schedulePruneLocked() {
	if l.cacheDir == "" {
		return
	}
	if l.pruneTimer != nil {
		l.pruneTimer.Stop()
	}
	l.pruneTimer = time.AfterFunc(pruneDelay, l.pruneCache)
}

func (l *Library) scheduleTrimPreviews() {
	l.mu.Lock()
	if l.cacheDir == "" {
		l.mu.Unlock()
		return
	}
	if l.previewTrimTimer != nil {
		l.previewTrimTimer.Stop()
	}
	l.previewTrimTimer = time.AfterFunc(time.Second, l.trimPreviews)
	l.mu.Unlock()
}

// pruneCache removes orphaned cache entries and files, and caps previews/ to
// maxPreviewBytes.
func (l *Library) pruneCache() {
	if l.cacheDir == "" {
		return
	}
	l.pruneMu.Lock()
	defer l.pruneMu.Unlock()

	l.pruneOrphansLocked()
	l.trimPreviewsLocked()
}

func (l *Library) trimPreviews() {
	if l.cacheDir == "" {
		return
	}
	l.pruneMu.Lock()
	defer l.pruneMu.Unlock()

	l.trimPreviewsLocked()
}

type liveCacheSet struct {
	gen      uint64
	versions map[string]bool
	thumbs   map[string]bool
	previews map[string]bool
}

func (l *Library) liveCacheLocked() (liveCacheSet, bool) {
	if !l.canPruneLocked() {
		return liveCacheSet{}, false
	}
	s := liveCacheSet{
		gen:      l.imageGen,
		versions: make(map[string]bool, len(l.images)),
		thumbs:   make(map[string]bool, len(l.images)),
		previews: make(map[string]bool, len(l.images)),
	}
	for _, img := range l.images {
		s.versions[img.Version] = true
		if !useOriginalThumb(img) {
			s.thumbs[img.Version] = true
		}
		if !webSafe[img.Kind] {
			s.previews[img.Version] = true
		}
	}
	return s, true
}

func (l *Library) pruneOrphansLocked() {
	l.mu.Lock()
	live, ok := l.liveCacheLocked()
	if !ok {
		l.mu.Unlock()
		return
	}
	cacheDirty := false
	for v := range l.cache {
		if !live.versions[v] {
			delete(l.cache, v)
			cacheDirty = true
		}
	}
	l.mu.Unlock()
	if cacheDirty {
		l.saveCache()
	}

	if !l.pruneDirLocked(filepath.Join(l.cacheDir, "thumbs"), &live, func(s *liveCacheSet, v string) bool { return s.thumbs[v] }, true) {
		return
	}
	l.pruneDirLocked(filepath.Join(l.cacheDir, "previews"), &live, func(s *liveCacheSet, v string) bool { return s.previews[v] }, false)
}

// pruneDirLocked deletes orphaned .jpg files and stale .tmp.jpg files under dir.
// It returns false if pruning had to abort because a folder went missing or a
// new unlisted folder was added mid-walk.
func (l *Library) pruneDirLocked(dir string, live *liveCacheSet, keep func(*liveCacheSet, string) bool, cleanEmptySubdirs bool) bool {
	touchedDirs := map[string]bool{}
	aborted := false
	_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		name := d.Name()
		if strings.HasSuffix(name, ".tmp.jpg") {
			info, err := d.Info()
			if err != nil || time.Since(info.ModTime()) < staleTempAge {
				return nil
			}
			base := strings.TrimSuffix(p, ".tmp.jpg")
			l.mu.Lock()
			busy := l.pending[base] != nil
			l.mu.Unlock()
			if !busy && os.Remove(p) == nil && cleanEmptySubdirs {
				touchedDirs[filepath.Dir(p)] = true
			}
			return nil
		}
		if !strings.HasSuffix(name, ".jpg") {
			return nil
		}
		v := strings.TrimSuffix(name, ".jpg")
		if keep(live, v) {
			return nil
		}
		// Re-verify under mu so files added after the initial snapshot aren't
		// removed, and abort if a folder became offline or unlisted.
		l.mu.Lock()
		if l.imageGen != live.gen {
			next, ok := l.liveCacheLocked()
			if !ok {
				l.mu.Unlock()
				aborted = true
				return fs.SkipAll
			}
			*live = next
		}
		shouldRemove := !keep(live, v) && l.pending[p] == nil
		l.mu.Unlock()
		if shouldRemove && os.Remove(p) == nil && cleanEmptySubdirs {
			touchedDirs[filepath.Dir(p)] = true
		}
		return nil
	})
	if cleanEmptySubdirs {
		for sub := range touchedDirs {
			if sub != dir {
				_ = os.Remove(sub) // succeeds only if the shard directory is empty
			}
		}
	}
	return !aborted
}

func (l *Library) trimPreviewsLocked() {
	maxBytes := l.maxPreviewBytes
	if maxBytes <= 0 {
		return
	}
	dir := filepath.Join(l.cacheDir, "previews")
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	type item struct {
		path string
		size int64
		mod  time.Time
	}
	var items []item
	var total int64
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if !strings.HasSuffix(name, ".jpg") || strings.HasSuffix(name, ".tmp.jpg") {
			continue
		}
		info, err := e.Info()
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		total += info.Size()
		items = append(items, item{
			path: filepath.Join(dir, name),
			size: info.Size(),
			mod:  info.ModTime(),
		})
	}
	if total <= maxBytes {
		return
	}
	slices.SortFunc(items, func(a, b item) int {
		if c := a.mod.Compare(b.mod); c != 0 {
			return c
		}
		return cmp.Compare(a.path, b.path)
	})
	for _, it := range items {
		if total <= maxBytes {
			break
		}
		l.mu.Lock()
		busy := l.pending[it.path] != nil
		l.mu.Unlock()
		if busy {
			continue
		}
		if err := os.Remove(it.path); err == nil || os.IsNotExist(err) {
			total -= it.size
		}
	}
}
