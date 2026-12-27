<p align="center">
  <img src="resources/icon.png" width="128" height="128" alt="Eagle icon">
</p>

<h1 align="center">Eagle</h1>

<p align="center">A fast, quiet image viewer for macOS.<br>Add your folders, then browse, filter and look closer, without copying a single file.</p>

![Eagle showing a library of paintings and prints, with smart folders and nested folders in the sidebar and a painting's caption, palette and tags in the inspector](docs/screenshot.webp)

## What it does

Eagle indexes folders where they are. Nothing is imported, copied or moved, and new files show up as soon as they land in a folder you've added. To add one, press ⌘O or drag it from Finder into the window. Hidden files, apps and photo libraries inside a folder are skipped.

- **Library.** Browse in a justified layout that keeps each image's shape, or in an even grid. Images are grouped by the date they were added, newest first (or sorted by date modified, name, size or dimensions), and the thumbnail size is adjustable. Large libraries stay smooth because only what's on screen is drawn.
- **Sidebar.** All Images, Recent (added in the last 30 days), Favorites and Untagged; your smart folders; each folder you've added, with its subfolders as a tree (⌥-click an arrow to open or close everything inside it); and your tags. Drag its edge to make it wider or narrower, or double-click the edge for the usual width.
- **Smart folders.** Choose filters or search, then click **Save…** in the filter bar (or press ⌥⌘N) to keep them as a smart folder. It covers the part of the library you were looking at, and stays up to date as images come in. Right-click one to edit its filters, rename or delete it; deleting one leaves its images where they are.
- **Filters.** Filter by colour, file type, shape (landscape, portrait, square, panorama), resolution, rating and date. Search matches file names, captions, authors, tags and folder names as you type. Every image gets a five-colour palette when it's indexed, which is what colour filtering uses.
- **Inspector.** For one image: its caption, palette, rating, favourite, tags and file details. For several: their shared palette, and rating and tagging for all of them at once. With nothing selected: a summary of what's in view.
- **Viewer.** Full-window viewing with fit and 1:1 zoom, pinch or double-click to zoom, drag to pan, a filmstrip and an info panel.
- **Captions.** A text file saved next to an image becomes its caption. See [Captions from sidecar files](#captions-from-sidecar-files).
- **File handling.** Copy images to paste them in Finder or another app, Quick Look, Show in Finder, Open with the default app, and Move to Trash with Undo.

| Filter by colour | Look closer |
| --- | --- |
| ![The library filtered to images with blue in them, with Save… in the filter bar to keep the filter as a smart folder](docs/filter.webp) | ![A landscape painting in the viewer, with zoom controls and a filmstrip](docs/viewer.webp) |

<sub>The artworks shown are in the public domain, from [The Met's Open Access collection](https://metmuseum.github.io/).</sub>

Supported formats are JPEG, PNG, GIF, WebP, HEIC, TIFF, BMP, AVIF, JPEG XL and camera RAW (ARW, CR2, CR3, NEF, RAF, DNG, ORF, RW2, PEF, SRW). Formats a web view can't show are converted to JPEG previews with macOS's `sips`.

## Captions from sidecar files

An image file holds only pixels, so an image saved from X (Twitter) or another site arrives without the post's text. Eagle reads that text from a sidecar file, a file saved next to the image with the same name, and shows it in the inspector and the viewer's info panel. Search covers it too.

For each image, Eagle uses the first of these it finds:

| Sidecar | What it is |
| --- | --- |
| `photo.jpg.json` | Metadata written by [gallery-dl](https://github.com/mikf/gallery-dl) with `--write-metadata` |
| `photo.json` | The same, saved without the image's extension |
| `photo.jpg.txt` or `photo.txt` | A plain-text note, shown as it is |

For posts from X, Eagle also shows the author (for example "NASA (@nasa)") and a **View on X** button that opens the post in your browser. For other sites gallery-dl supports, it shows the post's text and author and, when the metadata has one, a link to the post. HTML in captions is shown as plain text, and links in a caption can be clicked.

To save posts from X with their text, have gallery-dl write the metadata next to each image. X needs you to be signed in, so pass the cookies from a browser where you are:

```bash
gallery-dl --write-metadata --cookies-from-browser safari -d ~/Pictures/X "https://x.com/USER/status/ID"
```

Replace the address with the post's, and `~/Pictures/X` with a folder you've added to Eagle (gallery-dl saves into subfolders of it, which Eagle sees too). Use `chrome` or `firefox` in place of `safari` for those browsers.

The images appear with their captions as soon as they're downloaded, at the top: gallery-dl gives files the date of their post, but Eagle goes by when they were added. Sidecars are only read, never changed; edit or delete one and Eagle picks up the change. Files larger than 1 MB are ignored, and captions longer than 5,000 characters are cut.

## Keyboard

| Keys | Action |
| --- | --- |
| ⌘O | Add a folder |
| ⌘F | Search |
| ← → ↑ ↓ | Move between images; with ⇧, extend the selection |
| ⌘A / Esc | Select all / clear the selection |
| Space, Return or ⌘↓ | Open in the viewer |
| 1–5 / 0 | Rate / clear the rating |
| F | Favourite |
| ⌘C | Copy the selected images |
| ⌘Y | Quick Look |
| ⇧⌘R | Show in Finder |
| ⌘⌫ | Move to Trash |
| ⌘1 / ⌘2 | Justified / grid layout |
| ⌘= / ⌘− | Larger / smaller thumbnails |
| ⇧⌘F | Show or hide the filter bar |
| ⌥⌘N | Save the search and filters as a smart folder |
| ⌘I | Show or hide the inspector |

In the viewer: ← → move between images, + − zoom, 0 fits the image to the window, 1 shows it at actual size, I toggles the info panel, F marks a favourite, ⌘C copies the image on show, ⌘⌫ moves it to the Trash, and Esc or Space closes it.

⌘-click or ⇧-click a colour swatch to filter by several colours at once.

## Install

Download the disk image of the [latest release](https://github.com/limboy/eagle/releases/latest), open it and drag Eagle to Applications. Releases are signed with a Developer ID and notarized, and Eagle updates itself: it checks for a new version in the background, and **Eagle › Check for Updates…** checks now.

### From source

Building Eagle needs macOS, [Go](https://go.dev) 1.27 or later and [Bun](https://bun.sh).

```bash
bun run install:app
```

This builds Eagle for your Mac, installs it in `/Applications` (or `~/Applications` if `/Applications` isn't writable), replacing any copy already there, and opens it. Run it again after pulling changes to update. To install without opening, pass `--no-open` to `scripts/install.sh`; to install somewhere else, set `INSTALL_DIR`. It's signed with the Developer ID in `mygo.config.ts` when that identity is in your keychain, and not notarized.

## Development

Eagle is built with [MyGo](https://github.com/egoist/mygo): a Go backend with a TypeScript and Vite frontend in the system web view.

```bash
bun install
```

```bash
bun run dev
```

`bun run dev` builds the app, starts Vite and rebuilds whenever a file changes. Run it in an interactive terminal, because `mygo dev` stops the app when it has no terminal attached.

```bash
bun run build
```

`bun run build` writes the release app to `build/`.

Other scripts:

- `bun run generate` regenerates `src/mygo.ts`, the typed client for the Go methods, after you change them.
- `bun run typecheck` and `go vet ./...` check the code.
- `go test ./...` runs the Go tests.

### Releasing

1. Set `version` in `package.json` and add a `## <version>` section to `CHANGELOG.md`; it becomes the release notes the update window shows.
2. Commit, then tag and push, with the same version in the tag: `git tag v<version> && git push origin main v<version>`. The workflow stops if the tag doesn't match `package.json` or the changelog has no section for it.

The [Release workflow](.github/workflows/release.yml) then builds a universal app, signs it with the Developer ID, notarizes it, and publishes it to GitHub Releases with its signed update. Installed copies update to it. It reads these repository secrets:

| Secret | What |
| --- | --- |
| `MACOS_CERTIFICATE` | The Developer ID Application `.p12`, base64-encoded |
| `MACOS_CERTIFICATE_PASSWORD` | The password of the `.p12`, if it has one |
| `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | The App Store Connect API key (`.p8`), its ID and its issuer ID, for notarization |
| `MYGO_UPDATER_PRIVATE_KEY` | The secret key that signs updates, from `mygo keygen`. Installed apps accept only updates signed with it, so keep a copy safe |

### Where things are

| Path | What |
| --- | --- |
| `main.go` | Window, menus and app startup |
| `folder.go` | Listing and watching folders, taking in what changed, and indexing |
| `added_darwin.go` | When a file was added to its folder, as Finder tells it |
| `library.go` | The library and what pages can call: folders, ratings and tags, clipboard, trash, and the `eagle://` scheme that serves thumbnails and previews |
| `smart.go` | Smart folders: saving, changing and removing them |
| `imaging.go` | Dimensions and orientation, thumbnails and previews, palettes and colour families |
| `sidecar.go` | Finding and reading sidecar files: captions, authors and links |
| `src/main.ts` | The whole interface: sidebar, grid, filters, inspector and viewer |
| `src/style.css` | Styles, light and dark |
| `src/icons.ts` | Interface icons |
| `src/mygo.ts` | Generated client for the Go methods (don't edit) |
| `resources/icon.png` | App icon |
| `design/` | Icon source: `make-icon.py` writes `icon.svg` |
| `scripts/install.sh` | Builds Eagle and installs it in Applications |
| `.github/workflows/release.yml` | Builds, signs, notarizes and publishes a release when a version tag is pushed |
| `CHANGELOG.md` | Release notes, one section per version |

The library (folders, smart folders, ratings, favourites and tags) is saved in `~/Library/Application Support/Eagle/library.json`. The save before the last is kept next to it as `library.json.bak`, which Eagle opens if the library file is damaged; the damaged file is kept too, as `library.damaged-<date>.json`. Thumbnails, previews and the index are kept in `~/Library/Caches/Eagle/`. Ratings and tags live in Eagle's library, not in your image files. Development builds use `Eagle Dev` in place of `Eagle` for both folders.
