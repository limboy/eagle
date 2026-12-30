package main

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/jpeg"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
)

func testJPEG(t testing.TB, w, h int) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := jpeg.Encode(&b, image.NewGray(image.Rect(0, 0, w, h)), nil); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// turnedJPEG is a JPEG stored 400×300 whose EXIF orientation shows it
// 300×400. extra makes its EXIF segment longer, as an embedded thumbnail does.
func turnedJPEG(t testing.TB, extra int) []byte {
	j := testJPEG(t, 400, 300)
	exif := []byte("Exif\x00\x00MM\x00\x2a\x00\x00\x00\x08\x00\x01\x01\x12\x00\x03\x00\x00\x00\x01\x00\x06\x00\x00\x00\x00\x00\x00")
	exif = append(exif, make([]byte, extra)...)
	out := []byte{0xFF, 0xD8, 0xFF, 0xE1}
	out = binary.BigEndian.AppendUint16(out, uint16(len(exif)+2))
	out = append(out, exif...)
	return append(out, j[2:]...)
}

func TestTurnedJPEGDimensions(t *testing.T) {
	for _, extra := range []int{0, 5000, 60000} {
		p := filepath.Join(t.TempDir(), "a.jpg")
		if err := os.WriteFile(p, turnedJPEG(t, extra), 0o644); err != nil {
			t.Fatal(err)
		}
		w, h, err := readDimensions(p, KindJPG)
		if err != nil || w != 300 || h != 400 {
			t.Errorf("EXIF with %d more bytes: %d×%d, %v; want 300×400", extra, w, h, err)
		}
	}
}

// Formats other than JPEG get their orientation from their thumbnail.
func TestTurnedDimensionsFromThumbnail(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("needs sips")
	}
	for _, f := range []struct {
		format string
		kind   Kind
	}{{"heic", KindHEIC}, {"tiff", KindTIFF}} {
		t.Run(f.format, func(t *testing.T) {
			t.Parallel()
			dir := t.TempDir()
			src := filepath.Join(dir, "a.jpg")
			if err := os.WriteFile(src, turnedJPEG(t, 0), 0o644); err != nil {
				t.Fatal(err)
			}
			img := filepath.Join(dir, "a."+f.format)
			if out, err := exec.Command("sips", "-s", "format", f.format, src, "--out", img).CombinedOutput(); err != nil {
				t.Skipf("sips can't write %s here: %s", f.format, out)
			}
			for _, size := range []int{720, 200} { // kept as it is, and scaled down
				thumb := filepath.Join(dir, "thumb.jpg")
				if err := makeJPEG(img, thumb, f.kind, size, thumbQuality); err != nil {
					t.Fatal(err)
				}
				w, h, err := displayedDimensions(img, f.kind, thumb)
				if err != nil || w != 300 || h != 400 {
					t.Errorf("thumbnail of %d: %d×%d, %v; want 300×400", size, w, h, err)
				}
			}
		})
	}
}
