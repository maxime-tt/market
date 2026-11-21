package main

import (
	"log"
	"reflect"
	"unsafe"

	"fiatjaf.com/nostr/khatru"
	"github.com/fasthttp/websocket"
)

// enableCompression turns on permessage-deflate for the relay's WebSocket
// upgrader (ADR-0036). khatru keeps its upgrader in an unexported field and
// offers no option for it, so we reach it by name and type. If a khatru update
// renames or retypes the field we log and carry on uncompressed: the relay
// still works, it just sends more bytes.
//
// Clients that don't offer the extension get plain frames, as before.
func enableCompression(relay *khatru.Relay) bool {
	field := reflect.ValueOf(relay).Elem().FieldByName("upgrader")
	if !field.IsValid() || field.Type() != reflect.TypeOf(websocket.Upgrader{}) {
		log.Printf("compression: khatru upgrader not found, serving uncompressed frames")
		return false
	}
	upgrader := (*websocket.Upgrader)(unsafe.Pointer(field.UnsafeAddr()))
	upgrader.EnableCompression = true
	return true
}
