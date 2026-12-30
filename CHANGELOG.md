# Changelog

## 0.4.0

- Reduced grid thumbnail size and quality (512 px, JPEG quality 75) and served small static originals (JPEG, PNG, WebP up to 512 px and 200 KB) directly without creating duplicate cached copies.
- Added automatic cache pruning for orphaned cache entries, thumbnails, previews, and stale temp files, skipped while folders are still listing or offline. Viewer previews are now capped at 256 MB with least-recently-used eviction.
- Palette extraction now ignores transparent pixels and falls back to a JPEG thumbnail when Go can't decode an original directly (such as animated WebP).
- Fixed the drag-and-drop overlay getting stuck or flickering during indexing by replacing enter/leave counters with timeout-based visibility.
- Simplified the search bar with a fixed width and a shorter "Search" placeholder.
- Local builds via `scripts/install.sh` now build universal binaries so installed copies can receive automatic updates.

## 0.3.0

- The sidebar shows folders inside folders, as deep as they go. ⌥-click an arrow to open or close everything inside, and right-click a subfolder to show it in Finder.
- Smart folders: save a search and filters under a name, and the images that match are always one click away in the sidebar.
- The sidebar can be made wider or narrower by dragging its edge. Double-click the edge for the usual width.
- Images are sorted by when they were added, so new downloads come first even when their files carry an older date. Recent goes by it too. Date Modified is still in the Sort menu.
- ⌘C copies the selected images, to paste them in Finder or another app.
- When files change, only those files are read again, not the whole folder.
- The viewer loads the next and previous image ahead, and stops converting images you've flipped past.
- Folders on a disk that was disconnected come back when it is connected again, and folders added through a symbolic link show their images.
- In the viewer, Move to Trash, Quick Look and Show in Finder act on the image on show, not on everything selected.
- Undoing a move to the Trash never replaces a newer file with the same name, and stays available when only some images could be moved.
- A damaged library file is set aside and the last backup opened, instead of starting empty.
- Photos taken in portrait have the right shape. Eagle reads image sizes again once, on first launch.
- Fixed tags being cut short or added too early while typing, ratings disappearing while a folder was read, and clicks getting lost while images were indexed.
- Fixed thumbnails blinking under the pointer while images were indexed, and selected images not looking selected after scrolling to them.
- Eagle's bundle identifier is now `me.limboy.eagle`. Your library is kept; layout, thumbnail size and sorting go back to their defaults once, and macOS may ask again for access to your folders.

## 0.2.0

- Removed AI descriptions and search by meaning, along with the Settings window.

## 0.1.0

- First release, signed and notarized, with automatic updates.
- JPEG XL (`.jxl`) images are supported.
