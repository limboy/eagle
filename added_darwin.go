package main

import (
	"encoding/binary"
	"sync"
	"time"
	"unsafe"

	"github.com/ebitengine/purego"
)

// attrList is macOS's struct attrlist, which names the attributes
// getattrlist returns.
type attrList struct {
	count, _                        uint16
	common, volume, dir, file, fork uint32
}

const (
	attrReturned  = 0x80000000 // ATTR_CMN_RETURNED_ATTRS
	attrAddedTime = 0x10000000 // ATTR_CMN_ADDEDTIME
	attrNoFollow  = 1          // FSOPT_NOFOLLOW
)

var getattrlist = sync.OnceValue(func() func(path string, list, buf unsafe.Pointer, size uintptr, options uint64) int32 {
	lib, err := purego.Dlopen("/usr/lib/libSystem.B.dylib", purego.RTLD_LAZY)
	if err != nil {
		return nil
	}
	var fn func(path string, list, buf unsafe.Pointer, size uintptr, options uint64) int32
	purego.RegisterLibFunc(&fn, lib, "getattrlist")
	return fn
})

// addedTime returns when the file at path was put in its folder, the "Date
// Added" Finder shows. Unlike the times of its content it doesn't go back when
// a downloader gives the file the date of the post it is from. ok is false on
// disks that don't keep it, such as exFAT ones.
func addedTime(path string) (t time.Time, ok bool) {
	get := getattrlist()
	if get == nil {
		return time.Time{}, false
	}
	// The answer is its length, the set of attributes returned, which is five
	// numbers long, and the time: seconds and nanoseconds.
	list := attrList{count: 5, common: attrReturned | attrAddedTime}
	var b [40]byte
	if get(path, unsafe.Pointer(&list), unsafe.Pointer(&b), uintptr(len(b)), attrNoFollow) != 0 {
		return time.Time{}, false
	}
	if binary.LittleEndian.Uint32(b[4:])&attrAddedTime == 0 {
		return time.Time{}, false
	}
	sec := int64(binary.LittleEndian.Uint64(b[24:]))
	if sec <= 0 {
		return time.Time{}, false
	}
	return time.Unix(sec, int64(binary.LittleEndian.Uint64(b[32:]))), true
}
