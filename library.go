package main

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

// Folder is a folder the user added to the library. Its images stay where
// they are: Eagle only indexes them.
type Folder struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Path string `json:"path"`
	// Count is how many images the folder holds, its subfolders included.
	Count int `json:"count"`
	// Indexing tells how far thumbnails and palettes have come while the
	// folder is being indexed, and is null otherwise.
	Indexing *Progress `json:"indexing"`
	// Missing is true when the folder can't be read, as when its disk is
	// ejected.
	Missing bool `json:"missing"`
}

// Progress counts the images of a folder indexed so far.
type Progress struct {
	Done  int `json:"done"`
	Total int `json:"total"`
}

// Image is an image file in one of the library's folders.
type Image struct {
	ID     string `json:"id"`
	Folder string `json:"folder"`
	// Dir is the image's subfolder in its folder, separated by slashes,
	// and "" for images at the top of the folder.
	Dir  string `json:"dir"`
	Name string `json:"name"`
	Path string `json:"path"`
	Kind Kind   `json:"kind"`
	// Width and Height are the displayed size, 0 until they are known.
	Width  int   `json:"width"`
	Height int   `json:"height"`
	Size   int64 `json:"size"`
	// Modified is the file's modification time, in Unix milliseconds.
	Modified int64 `json:"modified"`
	// Added is when the file was put in its folder, in Unix milliseconds, or
	// Modified on disks that don't keep it.
	Added   int64     `json:"added"`
	Palette []string  `json:"palette"`
	Weights []float64 `json:"weights"`
	// Colors are the color families of the palette, for the color filter.
	Colors   []string `json:"colors"`
	Rating   int      `json:"rating"`
	Favorite bool     `json:"favorite"`
	Tags     []string `json:"tags"`
	// Caption, Author and Link come from the image's sidecar file, such
	// as the metadata gallery-dl saves with a tweet's images; "" without one.
	Caption string `json:"caption"`
	Author  string `json:"author"`
	Link    string `json:"link"`
	// Version changes whenever the file does; image URLs carry it so the
	// page never shows a stale thumbnail.
	Version string `json:"version"`

	sidecar string // the stamp of the sidecar Caption is from
}

// ImageUpdate is what indexing learned about an image after the folder was
// listed: its size, for formats only ImageIO reads, and its palette.
type ImageUpdate struct {
	ID      string    `json:"id"`
	Width   int       `json:"width"`
	Height  int       `json:"height"`
	Palette []string  `json:"palette"`
	Weights []float64 `json:"weights"`
	Colors  []string  `json:"colors"`
}

// FolderImages is what changed in a folder: the images that are new or
// changed, and the IDs of those gone.
type FolderImages struct {
	Folder string   `json:"folder"`
	Images []Image  `json:"images"`
	Gone   []string `json:"gone"`
}

// Snapshot is the whole library.
type Snapshot struct {
	Folders []Folder      `json:"folders"`
	Smart   []SmartFolder `json:"smart"`
	Images  []Image       `json:"images"`
}

// FoldersChanged is sent when folders are added, removed, recounted or make
// progress indexing.
var FoldersChanged = mygo.NewEvent[[]Folder]("folders")

// ImagesChanged is sent when a folder is first listed, with all its images,
// and when files in it change, with only those.
var ImagesChanged = mygo.NewEvent[FolderImages]("images")

// ImagesUpdated is sent in batches while a folder is indexed.
var ImagesUpdated = mygo.NewEvent[[]ImageUpdate]("imageUpdates")

// FolderRemoved is sent with the ID of a folder taken out of the library,
// whose images go with it.
var FolderRemoved = mygo.NewEvent[string]("folderRemoved")

type meta struct {
	Rating   int      `json:"rating,omitempty"`
	Favorite bool     `json:"favorite,omitempty"`
	Tags     []string `json:"tags,omitempty"`
}

// cacheVersion marks index entries whose size is right. Entries of version 0
// may have width and height swapped for images turned by their orientation;
// their sizes are read again, their palettes kept.
const cacheVersion = 1

type cached struct {
	V       int       `json:"v,omitempty"`
	W       int       `json:"w"`
	H       int       `json:"h"`
	Palette []string  `json:"p,omitempty"`
	Weights []float64 `json:"wt,omitempty"`
}

type savedFolder struct {
	ID   string `json:"id"`
	Path string `json:"path"`
}

type savedLibrary struct {
	Folders []savedFolder    `json:"folders"`
	Smart   []SmartFolder    `json:"smart,omitempty"`
	Meta    map[string]*meta `json:"meta"`
}

type trashedFile struct {
	original string
	trashed  string
	folder   string
}

// Library is the user's image library: the folders they added, the images
// in them and what they said about each, its rating, tags and whether it
// is a favorite. Pages call its methods through src/mygo.ts.
type Library struct {
	mu       sync.Mutex
	dataDir  string
	cacheDir string
	folders  []*folderState
	smart    []SmartFolder
	images   map[string]*Image
	meta     map[string]*meta
	cache    map[string]*cached
	trashed  map[string]trashedFile
	pending  map[string]chan struct{}

	// edits counts changes to ratings, favorites and tags, so a scan can tell
	// whether the list it sent was overtaken by one.
	edits int
	// imageGen changes whenever the set of live images, folders, or their
	// dimensions changes, so cache pruning detects concurrent updates.
	imageGen uint64

	// notice tells the user about trouble reading the saved library, and
	// readOnly keeps a library file that couldn't be read from being replaced.
	notice   string
	readOnly bool

	// saveMu keeps two saves from writing the same file at once. It is taken
	// before mu.
	saveMu           sync.Mutex
	saveTimer        *time.Timer
	cacheTimer       *time.Timer
	pruneMu          sync.Mutex
	pruneTimer       *time.Timer
	previewTrimTimer *time.Timer
	maxPreviewBytes  int64
	// work limits how many images indexing converts at once, and onDemand
	// how many thumbnails pages wait for, which go ahead of indexing.
	// previews limits how many images are converted for the viewer.
	work     chan struct{}
	onDemand chan struct{}
	previews chan struct{}

	updMu   sync.Mutex
	updates []ImageUpdate
	updTime *time.Timer
}

func newLibrary() *Library {
	n := min(max(runtime.NumCPU()-2, 2), 6)
	return &Library{
		images:          map[string]*Image{},
		meta:            map[string]*meta{},
		cache:           map[string]*cached{},
		trashed:         map[string]trashedFile{},
		pending:         map[string]chan struct{}{},
		work:            make(chan struct{}, n),
		onDemand:        make(chan struct{}, 3),
		previews:        make(chan struct{}, 2),
		maxPreviewBytes: defaultMaxPreviewBytes,
	}
}

// start loads the library and indexes its folders. It runs once the app is
// ready, never while `mygo generate` builds the app.
func (l *Library) start() {
	data, err := mygo.App.Path(mygo.PathUserData)
	if err != nil {
		log.Printf("eagle: user data: %v", err)
		data = os.TempDir()
	}
	cache, err := mygo.App.Path(mygo.PathCache)
	if err != nil {
		cache = filepath.Join(data, "Cache")
	}
	l.dataDir, l.cacheDir = data, cache
	_ = os.MkdirAll(data, 0o755)
	_ = os.MkdirAll(cache, 0o755)

	saved, notice, readOnly := loadLibrary(data)
	if notice != "" {
		log.Printf("eagle: %s", notice)
	}
	if b, err := os.ReadFile(filepath.Join(cache, "index.json")); err == nil {
		_ = json.Unmarshal(b, &l.cache)
	}
	l.mu.Lock()
	l.notice, l.readOnly = notice, readOnly
	if saved.Meta != nil {
		l.meta = saved.Meta
	}
	l.smart = saved.Smart
	for _, f := range saved.Folders {
		l.folders = append(l.folders, newFolderState(f.ID, f.Path))
	}
	folders := append([]*folderState(nil), l.folders...)
	l.mu.Unlock()
	if len(folders) == 0 {
		l.schedulePrune()
	}
	for _, f := range folders {
		go l.follow(f)
	}
}

// loadLibrary reads the library saved in dir. A damaged file is set aside,
// never replaced, and the backup of the save before it is used instead; notice
// then tells the user what happened. readOnly is true when the file is there
// but can't be read or set aside, so saving must not replace it.
func loadLibrary(dir string) (saved savedLibrary, notice string, readOnly bool) {
	path := filepath.Join(dir, "library.json")
	b, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return savedLibrary{}, "", false
	}
	if err != nil {
		return savedLibrary{}, fmt.Sprintf("Your library couldn't be read (%v). Changes won't be saved until Eagle can read it again.", err), true
	}
	if err := json.Unmarshal(b, &saved); err == nil {
		return saved, "", false
	}
	aside := filepath.Join(dir, "library.damaged-"+time.Now().Format("20060102-150405")+".json")
	if err := os.Rename(path, aside); err != nil {
		return savedLibrary{}, fmt.Sprintf("Your library is damaged and couldn't be set aside (%v). Changes won't be saved.", err), true
	}
	var backup savedLibrary
	if b, err := os.ReadFile(path + ".bak"); err == nil && json.Unmarshal(b, &backup) == nil {
		return backup, fmt.Sprintf("Your library file was damaged, so Eagle opened its last backup. The most recent change may be missing. The damaged file was kept as %s.", filepath.Base(aside)), false
	}
	return savedLibrary{}, fmt.Sprintf("Your library file was damaged and there was no backup, so Eagle started a new library. The damaged file was kept as %s.", filepath.Base(aside)), false
}

// ---- pages call these ----

// Snapshot returns the library as it is now.
func (l *Library) Snapshot() Snapshot {
	l.mu.Lock()
	defer l.mu.Unlock()
	s := Snapshot{Folders: l.foldersLocked(), Smart: slices.Clone(l.smart), Images: make([]Image, 0, len(l.images))}
	for _, f := range l.folders {
		for _, img := range f.images {
			s.Images = append(s.Images, *img)
		}
	}
	return s
}

// AddFolder asks the user for folders and adds them to the library. It
// returns those added, none when the user canceled.
func (l *Library) AddFolder(ctx context.Context) ([]Folder, error) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent:      mygo.CallerWindow(ctx),
		Title:       "Add Folders",
		Message:     "Choose folders of images. They are indexed where they are; nothing is copied or moved.",
		ButtonLabel: "Add",
		Directory:   true,
		Multiple:    true,
	})
	if err != nil || len(paths) == 0 {
		return nil, err
	}
	return l.AddPaths(paths)
}

// AddPaths adds folders dropped on the window, or the folders of dropped
// files.
func (l *Library) AddPaths(paths []string) ([]Folder, error) {
	var added []Folder
	var errs []error
	for _, p := range paths {
		abs, err := filepath.Abs(p)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		st, err := os.Stat(abs)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		if !st.IsDir() {
			abs = filepath.Dir(abs)
		}
		f, err := l.addFolder(abs)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		added = append(added, f)
	}
	if len(added) == 0 && len(errs) > 0 {
		return nil, errors.Join(errs...)
	}
	return added, nil
}

// RemoveFolder takes a folder out of the library. Its files stay on disk.
func (l *Library) RemoveFolder(id string) error {
	l.mu.Lock()
	idx := -1
	for i, f := range l.folders {
		if f.ID == id {
			idx = i
		}
	}
	if idx < 0 {
		l.mu.Unlock()
		return errors.New("no such folder")
	}
	f := l.folders[idx]
	f.cancel()
	for imgID := range f.images {
		delete(l.images, imgID)
	}
	l.folders = append(l.folders[:idx], l.folders[idx+1:]...)
	l.imageGen++
	folders := l.foldersLocked()
	l.saveLocked()
	l.schedulePruneLocked()
	l.mu.Unlock()
	_ = FolderRemoved.Broadcast(id)
	_ = FoldersChanged.Broadcast(folders)
	return nil
}

// Rescan compares a folder with the disk again and takes in what changed.
func (l *Library) Rescan(id string) {
	l.mu.Lock()
	f := l.folder(id)
	l.mu.Unlock()
	if f != nil {
		go l.sync(f, "")
	}
}

// syncPaths takes in changes Eagle itself made to files, without waiting for
// the watch to notice them. paths are by folder ID.
func (l *Library) syncPaths(paths map[string][]string) {
	for id, list := range paths {
		l.mu.Lock()
		f := l.folder(id)
		l.mu.Unlock()
		if f == nil {
			continue
		}
		var rels []string
		for _, p := range list {
			if rel, err := filepath.Rel(f.Path, p); err == nil {
				rels = append(rels, filepath.ToSlash(rel))
			}
		}
		go l.sync(f, rels...)
	}
}

// SetRating rates images from 0, unrated, to 5 stars.
func (l *Library) SetRating(ids []string, rating int) {
	rating = min(max(rating, 0), 5)
	l.editMeta(ids, func(m *meta, img *Image) { m.Rating = rating; img.Rating = rating })
}

// SetFavorite marks images as favorites, or not.
func (l *Library) SetFavorite(ids []string, favorite bool) {
	l.editMeta(ids, func(m *meta, img *Image) { m.Favorite = favorite; img.Favorite = favorite })
}

// AddTag tags images.
func (l *Library) AddTag(ids []string, tag string) {
	tag = strings.TrimSpace(strings.ToLower(tag))
	if tag == "" {
		return
	}
	l.editMeta(ids, func(m *meta, img *Image) {
		for _, t := range m.Tags {
			if t == tag {
				return
			}
		}
		m.Tags = append(m.Tags, tag)
		img.Tags = append([]string(nil), m.Tags...)
	})
}

// RemoveTag removes a tag from images.
func (l *Library) RemoveTag(ids []string, tag string) {
	l.editMeta(ids, func(m *meta, img *Image) {
		out := m.Tags[:0]
		for _, t := range m.Tags {
			if t != tag {
				out = append(out, t)
			}
		}
		m.Tags = out
		img.Tags = append([]string(nil), out...)
	})
}

// Reveal shows an image in Finder.
func (l *Library) Reveal(id string) error {
	p, err := l.pathOf(id)
	if err != nil {
		return err
	}
	mygo.Shell.ShowItemInFolder(p)
	return nil
}

// OpenFolder opens one of the library's folders in Finder, or its subfolder
// dir when it isn't "".
func (l *Library) OpenFolder(id, dir string) error {
	l.mu.Lock()
	f := l.folder(id)
	l.mu.Unlock()
	if f == nil {
		return errors.New("no such folder")
	}
	path, err := subfolder(f.Path, dir)
	if err != nil {
		return err
	}
	return mygo.Shell.OpenPath(path)
}

// subfolder returns the path of dir, separated by slashes, in root.
func subfolder(root, dir string) (string, error) {
	if dir == "" {
		return root, nil
	}
	dir = filepath.FromSlash(dir)
	if !filepath.IsLocal(dir) {
		return "", errors.New("no such folder")
	}
	return filepath.Join(root, dir), nil
}

// OpenExternally opens an image in the app the system opens it with.
func (l *Library) OpenExternally(id string) error {
	p, err := l.pathOf(id)
	if err != nil {
		return err
	}
	return mygo.Shell.OpenPath(p)
}

// OpenLink opens a web link, such as an image's source, in the browser.
func (l *Library) OpenLink(url string) error {
	if !isWebLink(url) {
		return errors.New("only web links can be opened")
	}
	return mygo.Shell.OpenExternal(url)
}

// Copy puts the files of images on the clipboard, to paste in Finder or in
// another app.
func (l *Library) Copy(ids []string) error {
	var paths []string
	for _, id := range ids {
		if p, err := l.pathOf(id); err == nil {
			paths = append(paths, p)
		}
	}
	if len(paths) == 0 {
		return errors.New("no such image")
	}
	return mygo.Clipboard.WriteFiles(paths...)
}

// QuickLook shows an image in the Quick Look panel.
func (l *Library) QuickLook(id string) error {
	p, err := l.pathOf(id)
	if err != nil {
		return err
	}
	return mygo.Shell.PreviewItem(p)
}

// Trashed is what Trash did: the IDs of the images moved, and why others
// weren't, "" when all were.
type Trashed struct {
	Moved   []string `json:"moved"`
	Problem string   `json:"problem"`
}

// Trash moves images to the Trash after the user confirms. Restore puts
// those moved back.
func (l *Library) Trash(ctx context.Context, ids []string) (Trashed, error) {
	if len(ids) == 0 {
		return Trashed{}, nil
	}
	msg := "Move 1 image to the Trash?"
	if len(ids) > 1 {
		msg = fmt.Sprintf("Move %d images to the Trash?", len(ids))
	}
	res, err := mygo.Dialog.Message(mygo.MessageOptions{
		Parent:             mygo.CallerWindow(ctx),
		Type:               mygo.MessageWarning,
		Message:            msg,
		Detail:             "The files are moved to the Trash in Finder. You can undo this right after.",
		Buttons:            []string{"Move to Trash", "Cancel"},
		DefaultButton:      0,
		CancelButton:       1,
		DestructiveButtons: []int{0},
	})
	if err != nil || res.Button != 0 {
		return Trashed{}, err
	}
	return l.trash(ids, mygo.Shell.TrashItemResult), nil
}

// trash moves images to the Trash with move, which returns where a file
// landed. Images that can't be moved don't hide the ones that were: those
// must stay undoable.
func (l *Library) trash(ids []string, move func(string) (string, error)) Trashed {
	var moved []string
	touched := map[string][]string{}
	var errs []error
	for _, id := range ids {
		l.mu.Lock()
		img := l.images[id]
		l.mu.Unlock()
		if img == nil {
			continue
		}
		where, err := move(img.Path)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		l.mu.Lock()
		l.trashed[id] = trashedFile{original: img.Path, trashed: where, folder: img.Folder}
		l.mu.Unlock()
		moved = append(moved, id)
		touched[img.Folder] = append(touched[img.Folder], img.Path)
	}
	l.syncPaths(touched)
	t := Trashed{Moved: moved}
	if err := errors.Join(errs...); err != nil {
		t.Problem = err.Error()
	}
	return t
}

// Restore puts images Trash moved back where they were. It never replaces a
// file that has taken an image's place since: that image stays in the Trash.
func (l *Library) Restore(ids []string) error {
	var errs []error
	touched := map[string][]string{}
	for _, id := range ids {
		l.mu.Lock()
		t, ok := l.trashed[id]
		l.mu.Unlock()
		if !ok || t.trashed == "" {
			continue
		}
		if _, err := os.Lstat(t.original); err == nil {
			errs = append(errs, fmt.Errorf("%s stays in the Trash: another file with its name is in its folder now", filepath.Base(t.original)))
			continue
		} else if !errors.Is(err, fs.ErrNotExist) {
			errs = append(errs, err)
			continue
		}
		if err := os.Rename(t.trashed, t.original); err != nil {
			errs = append(errs, err)
			continue
		}
		l.mu.Lock()
		delete(l.trashed, id)
		l.mu.Unlock()
		touched[t.folder] = append(touched[t.folder], t.original)
	}
	l.syncPaths(touched)
	return errors.Join(errs...)
}

// ---- folders ----

func folderID(path string) string { return shortHash(path) }

func shortHash(s string) string {
	sum := sha1.Sum([]byte(s))
	return hex.EncodeToString(sum[:8])
}

func (l *Library) addFolder(path string) (Folder, error) {
	path = filepath.Clean(path)
	l.mu.Lock()
	var absorbed []string
	for _, f := range l.folders {
		if f.Path == path || strings.HasPrefix(path, f.Path+string(filepath.Separator)) {
			l.mu.Unlock()
			return Folder{}, fmt.Errorf("%s is already in the library, in %s", filepath.Base(path), f.Name)
		}
		if strings.HasPrefix(f.Path, path+string(filepath.Separator)) {
			absorbed = append(absorbed, f.ID)
		}
	}
	l.mu.Unlock()
	// A folder that holds folders already in the library takes their place.
	for _, id := range absorbed {
		_ = l.RemoveFolder(id)
	}
	f := newFolderState(folderID(path), path)
	l.mu.Lock()
	l.folders = append(l.folders, f)
	l.imageGen++
	l.saveLocked()
	folders := l.foldersLocked()
	l.mu.Unlock()
	_ = FoldersChanged.Broadcast(folders)
	go l.follow(f)
	return folders[len(folders)-1], nil
}

func (l *Library) folder(id string) *folderState {
	for _, f := range l.folders {
		if f.ID == id {
			return f
		}
	}
	return nil
}

func (l *Library) foldersLocked() []Folder {
	out := make([]Folder, len(l.folders))
	for i, f := range l.folders {
		out[i] = f.Folder
		if f.Indexing != nil {
			p := *f.Indexing
			out[i].Indexing = &p
		}
	}
	return out
}

func (l *Library) broadcastFolders() {
	l.mu.Lock()
	folders := l.foldersLocked()
	l.mu.Unlock()
	_ = FoldersChanged.Broadcast(folders)
}

func (l *Library) applyCache(img *Image, c *cached) {
	if c.W > 0 {
		img.Width, img.Height = c.W, c.H
	}
	if len(c.Palette) > 0 {
		img.Palette = c.Palette
		img.Weights = c.Weights
		sw := make([]Swatch, len(c.Palette))
		for i := range c.Palette {
			sw[i] = Swatch{Hex: c.Palette[i]}
			if i < len(c.Weights) {
				sw[i].Weight = c.Weights[i]
			}
		}
		img.Colors = colorFamilies(sw)
	}
}

func (l *Library) queueUpdate(u ImageUpdate) {
	l.updMu.Lock()
	l.updates = append(l.updates, u)
	if l.updTime == nil {
		l.updTime = time.AfterFunc(250*time.Millisecond, l.flushUpdates)
	}
	l.updMu.Unlock()
}

func (l *Library) flushUpdates() {
	l.updMu.Lock()
	batch := l.updates
	l.updates = nil
	if l.updTime != nil {
		l.updTime.Stop()
		l.updTime = nil
	}
	l.updMu.Unlock()
	if len(batch) > 0 {
		_ = ImagesUpdated.Broadcast(batch)
	}
}

// ---- metadata ----

func (l *Library) editMeta(ids []string, fn func(*meta, *Image)) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, id := range ids {
		img := l.images[id]
		if img == nil {
			continue
		}
		m := l.meta[id]
		if m == nil {
			m = &meta{}
			l.meta[id] = m
		}
		fn(m, img)
		if m.Rating == 0 && !m.Favorite && len(m.Tags) == 0 {
			delete(l.meta, id)
		}
	}
	l.edits++
	l.saveLocked()
}

func (l *Library) pathOf(id string) (string, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	img := l.images[id]
	if img == nil {
		return "", errors.New("no such image")
	}
	return img.Path, nil
}

func (l *Library) saveLocked() {
	if l.dataDir == "" || l.readOnly {
		return
	}
	if l.saveTimer != nil {
		l.saveTimer.Stop()
	}
	l.saveTimer = time.AfterFunc(300*time.Millisecond, func() {
		l.saveMu.Lock()
		defer l.saveMu.Unlock()
		l.mu.Lock()
		s := savedLibrary{Meta: l.meta, Smart: l.smart}
		for _, f := range l.folders {
			s.Folders = append(s.Folders, savedFolder{ID: f.ID, Path: f.Path})
		}
		b, err := json.MarshalIndent(s, "", "  ")
		l.mu.Unlock()
		if err == nil {
			path := filepath.Join(l.dataDir, "library.json")
			// Keep the save before this one, for loadLibrary.
			if old, err := os.ReadFile(path); err == nil {
				writeFileAtomic(path+".bak", old)
			}
			writeFileAtomic(path, b)
		}
	})
}

func (l *Library) saveCache() {
	l.mu.Lock()
	if l.cacheTimer != nil {
		l.cacheTimer.Stop()
	}
	l.cacheTimer = time.AfterFunc(time.Second, func() {
		l.saveMu.Lock()
		defer l.saveMu.Unlock()
		l.mu.Lock()
		b, err := json.Marshal(l.cache)
		l.mu.Unlock()
		if err == nil {
			writeFileAtomic(filepath.Join(l.cacheDir, "index.json"), b)
		}
	})
	l.mu.Unlock()
}

// writeFileAtomic replaces the file at path with b, all of it or, when
// something goes wrong, none of it.
func writeFileAtomic(path string, b []byte) {
	tmp := path + ".tmp"
	if err := writeSynced(tmp, b); err != nil {
		log.Printf("eagle: save %s: %v", path, err)
		return
	}
	if err := os.Rename(tmp, path); err != nil {
		log.Printf("eagle: save %s: %v", path, err)
	}
}

// writeSynced writes a file and waits until it is on disk, so a crash right
// after can't leave it empty under its final name.
func writeSynced(path string, b []byte) error {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	_, err = f.Write(b)
	return errors.Join(err, f.Sync(), f.Close())
}

func fileExists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

// ---- thumbnails and previews ----

func (l *Library) thumbPath(img *Image) string {
	return filepath.Join(l.cacheDir, "thumbs", img.Version[:2], img.Version+".jpg")
}

func (l *Library) previewPath(img *Image) string {
	return filepath.Join(l.cacheDir, "previews", img.Version+".jpg")
}

// ensureThumb returns the thumbnail of img, making it first if needed. Two
// callers asking for the same one wait for the same work.
func (l *Library) ensureThumb(img *Image) (string, error) {
	return l.ensure(l.thumbPath(img), img, thumbSize, thumbQuality)
}

func (l *Library) ensure(dst string, img *Image, size, quality int) (string, error) {
	if fileExists(dst) {
		return dst, nil
	}
	l.mu.Lock()
	if ch, ok := l.pending[dst]; ok {
		l.mu.Unlock()
		<-ch
		if fileExists(dst) {
			return dst, nil
		}
		return "", errors.New("could not make a thumbnail")
	}
	ch := make(chan struct{})
	l.pending[dst] = ch
	l.mu.Unlock()
	err := makeJPEG(img.Path, dst, img.Kind, size, quality)
	l.mu.Lock()
	delete(l.pending, dst)
	l.mu.Unlock()
	close(ch)
	if err != nil {
		return "", err
	}
	return dst, nil
}

// acquire takes a place in sem, or returns false when ctx ends first.
func acquire(ctx context.Context, sem chan struct{}) bool {
	select {
	case <-ctx.Done():
		return false
	case sem <- struct{}{}:
	}
	if ctx.Err() != nil {
		<-sem
		return false
	}
	return true
}

// mediaHandler serves the eagle: scheme: eagle://localhost/thumb/<id> is an
// image's thumbnail and eagle://localhost/full/<id> the image itself, or a
// large JPEG preview of formats pages can't show. It is its own type, as
// every exported method of Library is callable from pages.
type mediaHandler struct{ l *Library }

func (h mediaHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	l := h.l
	what, id, _ := strings.Cut(strings.Trim(r.URL.Path, "/"), "/")
	l.mu.Lock()
	img := l.images[id]
	var cp Image
	if img != nil {
		cp = *img
	}
	l.mu.Unlock()
	if img == nil {
		http.NotFound(w, r)
		return
	}
	var file string
	var err error
	touchPreview := false
	switch what {
	case "thumb":
		if useOriginalThumb(&cp) {
			file = cp.Path
		} else if file = l.thumbPath(&cp); !fileExists(file) {
			// A few at a time, so scrolling a large folder doesn't start
			// hundreds of conversions.
			if !acquire(r.Context(), l.onDemand) {
				return
			}
			file, err = l.ensureThumb(&cp)
			<-l.onDemand
		}
	case "full":
		if webSafe[cp.Kind] {
			file = cp.Path
		} else if file = l.previewPath(&cp); !fileExists(file) {
			// Pages drop the requests of images the user has flipped past;
			// those still waiting aren't converted.
			if !acquire(r.Context(), l.previews) {
				return
			}
			file, err = l.ensure(file, &cp, previewSize, previewQuality)
			<-l.previews
			if err == nil {
				l.scheduleTrimPreviews()
			}
		} else {
			touchPreview = true
		}
	default:
		http.NotFound(w, r)
		return
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	f, err := os.Open(file)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if touchPreview && time.Since(st.ModTime()) >= previewTouchInterval {
		now := time.Now()
		_ = os.Chtimes(file, now, now)
	}
	w.Header().Set("Cache-Control", "max-age=31536000, immutable")
	http.ServeContent(w, r, filepath.Base(file), st.ModTime(), f)
}
