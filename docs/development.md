# Developing Eagle

Eagle is built with [MyGo](https://github.com/egoist/mygo): a Go backend with a TypeScript and Vite frontend in the system web view.

## Install from source

Building Eagle needs macOS, [Go](https://go.dev) 1.27 or later and [Bun](https://bun.sh).

```bash
bun run install:app
```

This builds Eagle (universal, like the releases, so that it can update to them), installs it in `/Applications` (or `~/Applications` if `/Applications` isn't writable), replacing any copy already there, and opens it. Run it again after pulling changes to update. To install without opening, pass `--no-open` to `scripts/install.sh`; to install somewhere else, set `INSTALL_DIR`. It's signed with the Developer ID in `mygo.config.ts` when that identity is in your keychain, and not notarized.

## Run it while you work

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

## Releasing

1. Set `version` in `package.json` and add a `## <version>` section to `CHANGELOG.md`; it becomes the release notes the update window shows.
2. Commit, then tag and push, with the same version in the tag: `git tag v<version> && git push origin main v<version>`. The workflow stops if the tag doesn't match `package.json` or the changelog has no section for it.

The [Release workflow](../.github/workflows/release.yml) then builds a universal app, signs it with the Developer ID, notarizes it, and publishes it to GitHub Releases with its signed update. Installed copies update to it. It reads these repository secrets:

| Secret | What |
| --- | --- |
| `MACOS_CERTIFICATE` | The Developer ID Application `.p12`, base64-encoded |
| `MACOS_CERTIFICATE_PASSWORD` | The password of the `.p12`, if it has one |
| `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | The App Store Connect API key (`.p8`), its ID and its issuer ID, for notarization |
| `MYGO_UPDATER_PRIVATE_KEY` | The secret key that signs updates, from `mygo keygen`. Installed apps accept only updates signed with it, so keep a copy safe |

## Where things are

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
