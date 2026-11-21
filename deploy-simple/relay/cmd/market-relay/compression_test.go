package main

import (
	"net/http/httptest"
	"strings"
	"testing"

	"fiatjaf.com/nostr/khatru"
	"github.com/fasthttp/websocket"
)

func dialExtensions(t *testing.T, relay *khatru.Relay, compress bool) string {
	t.Helper()
	server := httptest.NewServer(relay)
	defer server.Close()
	dialer := websocket.Dialer{EnableCompression: compress}
	conn, resp, err := dialer.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	return resp.Header.Get("Sec-WebSocket-Extensions")
}

func TestEnableCompressionNegotiatesDeflate(t *testing.T) {
	relay := khatru.NewRelay()
	if !enableCompression(relay) {
		t.Fatal("enableCompression could not reach the khatru upgrader")
	}
	if ext := dialExtensions(t, relay, true); !strings.Contains(ext, "permessage-deflate") {
		t.Fatalf("want permessage-deflate, got %q", ext)
	}
}

func TestClientWithoutCompressionGetsPlainFrames(t *testing.T) {
	relay := khatru.NewRelay()
	enableCompression(relay)
	if ext := dialExtensions(t, relay, false); ext != "" {
		t.Fatalf("want no extension, got %q", ext)
	}
}
