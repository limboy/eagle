package main

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

// Following a folder: listing its images, watching it, and taking in only
// what changed.

// folderState is a folder of the library and what was found in it.
type folderState struct {
	Folder
	// ctx ends when the folder is taken out of the library.
	ctx    context.Context
	cancel context.CancelFunc

	// syncMu is held while the folder is being compared with the disk. The
	// images and sidecars change only then; images also needs Library.mu, for
	// those that read it at other times.
	syncMu   sync.Mutex
	images   map[string]*Image
	sidecars map[string]string // the stamp of each sidecar, by path

	reported time.Time // when pages were last told how indexing is going
	listed   bool      // true once the folder has completed a full listing
}

func newFolderState(id, path string) *folderState {
	ctx, cancel := context.WithCancel(context.Background())
	return &folderState{
		// Until it is listed, it counts as being indexed.
		Folder:   Folder{ID: id, Name: filepath.Base(path), Path: path, Indexing: &Progress{}},
		ctx:      ctx,
		cancel:   cancel,
		images:   map[string]*Image{},
		sidecars: map[string]string{},
	}
}

var skipDirExt = map[string]bool{".app": true, ".photoslibrary": true, ".photolibrary": true, ".aplibrary": true, ".lrdata": true, ".bundle": true}

const (
	// A missing folder is looked for again this often, so that it comes back
	// with its disk.
	missingRetry = 5 * time.Second
	// A folder that can't be watched, as on some network disks, is listed
	// again this often instead.
	unwatchedRetry = time.Minute
	// maxWatched is how many files and folders a watch follows.
	maxWatched = 1 << 20
)

// follow lists a folder's images, then keeps them up to date until the folder
// is taken out of the library.
func (l *Library) follow(f *folderState) {
	for {
		l.sync(f, "")
		l.watch(f)
		if f.ctx.Err() != nil {
			return
		}
		// The watch ended, as it does when the folder goes away.
		l.sync(f, "")
		l.mu.Lock()
		wait := unwatchedRetry
		if f.Missing {
			wait = missingRetry
		}
		l.mu.Unlock()
		select {
		case <-f.ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

// watch takes in the changes of a folder until it can't be watched any more.
func (l *Library) watch(f *folderState) {
	w, err := mygo.WatchFiles(f.ctx, f.Path, mygo.FileWatchOptions{
		Recursive:  true,
		Debounce:   400 * time.Millisecond,
		MaxEntries: maxWatched,
		Ignore: func(p string, isDir bool) bool {
			base := p[strings.LastIndexByte(p, '/')+1:]
			if strings.HasPrefix(base, ".") {
				return true
			}
			ext := strings.ToLower(filepath.Ext(base))
			if isDir {
				return skipDirExt[ext]
			}
			_, ok := kindByExt[ext]
			return !ok && !isSidecar(base)
		},
	})
	if err != nil {
		if f.ctx.Err() == nil && !errors.Is(err, fs.ErrNotExist) {
			log.Printf("eagle: not watching %s: %v", f.Path, err)
		}
		return
	}
	defer w.Close()
	// What changed after the folder was listed and before it was watched.
	l.sync(f, "")
	for {
		events, err := w.Next(f.ctx)
		if err != nil {
			return
		}
		var rels []string
		for _, e := range events {
			rels = append(rels, e.Path)
			if e.OldPath != "" {
				rels = append(rels, e.OldPath)
			}
		}
		l.sync(f, recased(rels)...)
	}
}

// recased adds the folder of paths that differ only by case, as after renaming
// a.jpg to A.jpg: most disks find the file by its old name too, so only
// listing its folder tells which name it has now.
func recased(rels []string) []string {
	seen := map[string]string{}
	out := rels
	for _, r := range rels {
		low := strings.ToLower(r)
		if other, ok := seen[low]; ok && other != r {
			out = append(out, filepath.ToSlash(filepath.Dir(r)))
		}
		seen[low] = r
	}
	return out
}

// found is an image file on disk.
type found struct {
	path, rel string
	size      int64
	mod       time.Time
	kind      Kind
}

// listing is what listFiles found: images, and the stamps of sidecars.
type listing struct {
	files    []found
	sidecars map[string]string
}

// listFiles lists the images and sidecars at rels, paths relative to root that
// may be files, folders or gone. It fails only when root itself can't be read.
func listFiles(ctx context.Context, root string, rels []string) (listing, error) {
	out := listing{sidecars: map[string]string{}}
	for _, rel := range rels {
		start := filepath.Join(root, filepath.FromSlash(rel))
		if rel == "" {
			// The slash follows a link the user added as a folder.
			start = strings.TrimSuffix(root, string(filepath.Separator)) + string(filepath.Separator)
		}
		err := filepath.WalkDir(start, func(p string, d fs.DirEntry, err error) error {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if err != nil {
				if p == start && rel == "" {
					return err
				}
				return nil
			}
			if p == start && rel == "" {
				return nil
			}
			name := d.Name()
			ext := strings.ToLower(filepath.Ext(name))
			if d.IsDir() {
				if strings.HasPrefix(name, ".") || skipDirExt[ext] {
					return filepath.SkipDir
				}
				return nil
			}
			kind, isImage := kindByExt[ext]
			if strings.HasPrefix(name, ".") || !d.Type().IsRegular() || !isImage && !isSidecar(name) {
				return nil
			}
			info, err := d.Info()
			if err != nil {
				return nil
			}
			if !isImage {
				out.sidecars[p] = stamp(p, info)
				return nil
			}
			r, err := filepath.Rel(root, p)
			if err != nil {
				return nil
			}
			out.files = append(out.files, found{path: p, rel: filepath.ToSlash(r), size: info.Size(), mod: info.ModTime(), kind: kind})
			return nil
		})
		if err != nil {
			return listing{}, err
		}
	}
	return out, nil
}

// stamp changes whenever the file does.
func stamp(path string, info fs.FileInfo) string {
	return version(path, info.Size(), info.ModTime())
}

func version(path string, size int64, mod time.Time) string {
	return shortHash(fmt.Sprintf("%s|%d|%d", path, size, mod.UnixNano()))
}

// topmost cleans the paths of changes, and leaves out those inside others.
// "" is the whole folder.
func topmost(rels []string) []string {
	set := map[string]bool{}
	for _, r := range rels {
		if r == "" || r == "." {
			return []string{""}
		}
		set[r] = true
	}
	var out []string
	for r := range set {
		if !insideAny(set, filepath.ToSlash(filepath.Dir(r))) {
			out = append(out, r)
		}
	}
	return out
}

// insideAny tells whether rel is one of set, or in a folder that is.
func insideAny(set map[string]bool, rel string) bool {
	for {
		if set[rel] {
			return true
		}
		i := strings.LastIndexByte(rel, '/')
		if i < 0 {
			return set[""]
		}
		rel = rel[:i]
	}
}

// sync compares the files at rels, paths relative to the folder, with what is
// known of them, "" being all of it. It sends pages the images that are new,
// changed or gone, and indexes those that need it.
func (l *Library) sync(f *folderState, rels ...string) {
	f.syncMu.Lock()
	defer f.syncMu.Unlock()
	rels = topmost(rels)
	list, listErr := listFiles(f.ctx, f.Path, rels)
	if f.ctx.Err() != nil {
		return
	}
	set := map[string]bool{}
	for _, r := range rels {
		set[r] = true
	}
	looked := func(path string) bool { // whether path was among what was listed
		rel, err := filepath.Rel(f.Path, path)
		return err == nil && insideAny(set, filepath.ToSlash(rel))
	}

	captions := false // whether a sidecar changed
	for p := range f.sidecars {
		if _, ok := list.sidecars[p]; !ok && looked(p) {
			delete(f.sidecars, p)
			captions = true
		}
	}
	for p, s := range list.sidecars {
		if f.sidecars[p] != s {
			f.sidecars[p] = s
			captions = true
		}
	}

	var changed []*Image
	there := make(map[string]bool, len(list.files))
	for _, file := range list.files {
		id := shortHash(file.path)
		there[id] = true
		v := version(file.path, file.size, file.mod)
		if old := f.images[id]; old != nil && old.Version == v {
			continue
		}
		dir := filepath.ToSlash(filepath.Dir(file.rel))
		if dir == "." {
			dir = ""
		}
		changed = append(changed, &Image{
			ID: id, Folder: f.ID, Dir: dir, Name: filepath.Base(file.path), Path: file.path, Kind: file.kind,
			Size: file.size, Modified: file.mod.UnixMilli(), Added: file.mod.UnixMilli(), Version: v,
			Palette: []string{}, Weights: []float64{}, Colors: []string{}, Tags: []string{},
		})
	}
	fresh := len(changed)
	replaced := map[string]bool{}
	for _, img := range changed {
		replaced[img.ID] = true
	}
	var gone []string
	for id, img := range f.images {
		switch {
		case !there[id] && looked(img.Path):
			gone = append(gone, id)
		case captions && !replaced[id] && f.sidecarOf(img.Path) != img.sidecar:
			l.mu.Lock()
			cp := *img
			l.mu.Unlock()
			changed = append(changed, &cp)
		}
	}

	todo := l.read(f, changed, fresh)
	if f.ctx.Err() != nil {
		return
	}

	l.mu.Lock()
	if l.folder(f.ID) != f {
		l.mu.Unlock()
		return
	}
	before := f.Folder
	firstListed := false
	if len(rels) == 1 && rels[0] == "" {
		firstListed = !f.listed
		f.listed = true
	}
	for _, id := range gone {
		delete(f.images, id)
		delete(l.images, id)
	}
	replacedVersion := false
	for _, img := range changed {
		if old := f.images[img.ID]; old != nil && old.Version != img.Version {
			replacedVersion = true
		}
		// Read only now, so a rating given or a palette found while the folder
		// was being listed isn't lost.
		if m := l.meta[img.ID]; m != nil {
			img.Rating, img.Favorite = m.Rating, m.Favorite
			img.Tags = append([]string{}, m.Tags...)
		} else {
			img.Rating, img.Favorite, img.Tags = 0, false, []string{}
		}
		if c := l.cache[img.Version]; c != nil && len(img.Palette) == 0 {
			l.applyCache(img, c)
		}
		f.images[img.ID] = img
		l.images[img.ID] = img
	}
	f.Count = len(f.images)
	f.Missing = listErr != nil
	if len(gone) > 0 || len(changed) > 0 || firstListed || before.Missing != f.Missing {
		l.imageGen++
	}
	if len(gone) > 0 || replacedVersion || firstListed || (before.Missing && !f.Missing) {
		l.schedulePruneLocked()
	}
	switch {
	case len(todo) > 0 && f.Indexing != nil:
		f.Indexing.Total += len(todo)
	case len(todo) > 0:
		f.Indexing = &Progress{Total: len(todo)}
	case f.Indexing != nil && f.Indexing.Total == 0:
		f.Indexing = nil
	}
	told := before.Count == f.Count && before.Missing == f.Missing && before.Indexing == f.Indexing && len(todo) == 0
	folders := l.foldersLocked()
	l.mu.Unlock()

	if len(changed)+len(gone) > 0 {
		l.sendImages(f, changed, gone)
	}
	if !told {
		_ = FoldersChanged.Broadcast(folders)
	}
	if len(todo) > 0 {
		go l.index(f, todo)
	}
}

// sidecarOf returns the stamp of the sidecar of the image at path, "" when it
// has none. Call it with syncMu held.
func (f *folderState) sidecarOf(path string) string {
	if p := sidecarFor(path, f.sidecars); p != "" {
		return f.sidecars[p]
	}
	return ""
}

// read fills in what the files of images say, a few at a time: their captions
// and, for the first fresh ones, whose files changed too, when they were added
// and their size. It returns those still to be indexed.
func (l *Library) read(f *folderState, images []*Image, fresh int) []*Image {
	index := make([]bool, len(images))
	sem := make(chan struct{}, 8)
	var wg sync.WaitGroup
	for i, img := range images {
		if f.ctx.Err() != nil {
			break
		}
		sidecar := sidecarFor(img.Path, f.sidecars)
		img.sidecar = f.sidecars[sidecar]
		sem <- struct{}{}
		wg.Go(func() {
			defer func() { <-sem }()
			var s Sidecar
			if sidecar != "" {
				s = readSidecar(sidecar)
			}
			img.Caption, img.Author, img.Link = s.Caption, s.Author, s.Link

			l.mu.Lock()
			c := l.cache[img.Version]
			if c != nil {
				l.applyCache(img, c)
			}
			l.mu.Unlock()
			if i < fresh {
				if t, ok := addedTime(img.Path); ok {
					img.Added = t.UnixMilli()
				}
				if c == nil && goDecodable[img.Kind] { // others get their size while indexed
					if w, h, err := readDimensions(img.Path, img.Kind); err == nil {
						img.Width, img.Height = w, h
					}
				}
			}
			index[i] = c == nil || c.V < cacheVersion || img.Width == 0 || len(img.Palette) == 0 || (!useOriginalThumb(img) && !fileExists(l.thumbPath(img)))
		})
	}
	wg.Wait()
	var todo []*Image
	for i, img := range images {
		if index[i] {
			todo = append(todo, img)
		}
	}
	return todo
}

// sendImages sends pages the images of a folder that changed and the IDs of
// those gone. Encoding many takes a while; when the user rates or tags
// something meanwhile, the list is already old when it arrives, so it is sent
// again.
func (l *Library) sendImages(f *folderState, images []*Image, gone []string) {
	list := make([]Image, len(images))
	for f.ctx.Err() == nil {
		l.mu.Lock()
		edits := l.edits
		for i, img := range images {
			list[i] = *img
		}
		l.mu.Unlock()
		_ = ImagesChanged.Broadcast(FolderImages{Folder: f.ID, Images: list, Gone: gone})
		l.mu.Lock()
		done := l.edits == edits
		l.mu.Unlock()
		if done {
			return
		}
	}
}

// index makes thumbnails and palettes of images, a few at a time.
func (l *Library) index(f *folderState, todo []*Image) {
	for _, img := range todo {
		select {
		case <-f.ctx.Done():
			return
		case l.work <- struct{}{}:
		}
		go func() {
			defer func() { <-l.work }()
			l.indexOne(img)
			l.indexed(f)
		}()
	}
}

// indexed counts an image of a folder as indexed, and tells pages now and then.
func (l *Library) indexed(f *folderState) {
	l.mu.Lock()
	p := f.Indexing
	if p == nil {
		l.mu.Unlock()
		return
	}
	p.Done++
	finished := p.Done >= p.Total
	if finished {
		f.Indexing = nil
	}
	report := finished || time.Since(f.reported) > 200*time.Millisecond
	if report {
		f.reported = time.Now()
	}
	l.mu.Unlock()
	if finished {
		l.flushUpdates()
		l.saveCache()
	}
	if report && f.ctx.Err() == nil {
		l.broadcastFolders()
	}
}

func (l *Library) indexOne(img *Image) {
	// The file may have changed again, or be gone, since it was queued.
	current := func() bool { return l.images[img.ID] == img }
	l.mu.Lock()
	if !current() {
		l.mu.Unlock()
		return
	}
	cp := *img
	old := l.cache[cp.Version]
	l.mu.Unlock()

	var thumb string
	src := cp.Path
	if !useOriginalThumb(&cp) {
		var err error
		thumb, err = l.ensureThumb(&cp)
		if err != nil {
			return
		}
		src = thumb
	}
	w, h := cp.Width, cp.Height
	if dw, dh, err := displayedDimensions(cp.Path, cp.Kind, thumb); err == nil {
		w, h = dw, dh
	}
	c := &cached{V: cacheVersion, W: w, H: h}
	if old != nil && len(old.Palette) > 0 {
		c.Palette, c.Weights = old.Palette, old.Weights
	} else {
		file, err := os.Open(src)
		if err != nil {
			return
		}
		palette, err := extractPalette(file)
		file.Close()
		if err != nil && thumb == "" {
			// Original couldn't be decoded by Go (e.g. animated WebP); fall back to a JPEG thumbnail.
			if t, terr := l.ensureThumb(&cp); terr == nil {
				if tf, oerr := os.Open(t); oerr == nil {
					palette, _ = extractPalette(tf)
					tf.Close()
				}
			}
		}
		for _, s := range palette {
			c.Palette = append(c.Palette, s.Hex)
			c.Weights = append(c.Weights, s.Weight)
		}
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if !current() {
		return
	}
	if img.Width != c.W || img.Height != c.H {
		l.imageGen++
	}
	l.cache[img.Version] = c
	l.applyCache(img, c)
	l.queueUpdate(ImageUpdate{ID: img.ID, Width: img.Width, Height: img.Height, Palette: img.Palette, Weights: img.Weights, Colors: img.Colors})
}
