package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"reflect"
	"strings"
	"testing"
)

func TestCookieJSONIncludesNativeMessagingFields(t *testing.T) {
	input := []byte(`{"name":"session","value":"abc123","domain":".github.com","path":"/","expires":123,"secure":true,"httpOnly":true,"sameSite":"lax","partitionKey":{"topLevelSite":"https://example.com","hasCrossSiteAncestor":true}}`)
	var c cookie
	if err := json.Unmarshal(input, &c); err != nil {
		t.Fatalf("unmarshal cookie: %v", err)
	}
	output, err := json.Marshal(c)
	if err != nil {
		t.Fatalf("marshal cookie: %v", err)
	}
	var got map[string]any
	if err := json.Unmarshal(output, &got); err != nil {
		t.Fatalf("unmarshal output: %v", err)
	}
	want := map[string]any{
		"name": "session", "value": "abc123", "domain": ".github.com",
		"path": "/", "expires": float64(123), "secure": true,
		"httpOnly": true, "sameSite": "lax",
		"partitionKey": map[string]any{"topLevelSite": "https://example.com", "hasCrossSiteAncestor": true},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("cookie JSON = %#v, want %#v", got, want)
	}
}

func TestWriteMessageUsesNativeEndianUTF8ByteLength(t *testing.T) {
	value := struct {
		Message string `json:"message"`
	}{Message: "Päss✓"}
	wantPayload := []byte(`{"message":"Päss✓"}`)
	var framed bytes.Buffer

	if err := writeMessage(&framed, value); err != nil {
		t.Fatalf("writeMessage() error = %v", err)
	}
	got := framed.Bytes()
	if len(got) != 4+len(wantPayload) {
		t.Fatalf("frame length = %d, want %d", len(got), 4+len(wantPayload))
	}
	if gotLength := binary.NativeEndian.Uint32(got[:4]); gotLength != uint32(len(wantPayload)) {
		t.Errorf("length prefix = %d, want %d", gotLength, len(wantPayload))
	}
	if !bytes.Equal(got[4:], wantPayload) {
		t.Errorf("payload = %q, want %q", got[4:], wantPayload)
	}
}

func TestReadMessageDecodesGetCookiesRequest(t *testing.T) {
	payload := []byte(`{"type":"get_cookies","url":"https://example.com/✓","request_id":"req-✓"}`)
	var got request

	if err := readMessage(bytes.NewReader(frameForTest(payload)), &got); err != nil {
		t.Fatalf("readMessage() error = %v", err)
	}
	if got.Type != "get_cookies" || got.URL != "https://example.com/✓" || got.RequestID != "req-✓" {
		t.Errorf("request = %+v, want all get_cookies fields preserved", got)
	}
}

func TestResponseRoundTrip(t *testing.T) {
	t.Run("cookies", func(t *testing.T) {
		want := response{Type: "cookies", RequestID: "req-1", Cookies: []string{"session"}}
		var framed bytes.Buffer
		if err := writeMessage(&framed, want); err != nil {
			t.Fatalf("writeMessage() error = %v", err)
		}
		var got struct {
			Type      string   `json:"type"`
			RequestID string   `json:"request_id"`
			Cookies   []string `json:"cookies"`
			Error     string   `json:"error"`
		}
		if err := readMessage(&framed, &got); err != nil {
			t.Fatalf("readMessage() error = %v", err)
		}
		if got.Type != want.Type || got.RequestID != want.RequestID || len(got.Cookies) != 1 || got.Cookies[0] != "session" || got.Error != "" {
			t.Errorf("response = %+v, want cookies response preserved", got)
		}
	})

	t.Run("error", func(t *testing.T) {
		want := response{Type: "error", RequestID: "req-2", Error: "unavailable"}
		var framed bytes.Buffer
		if err := writeMessage(&framed, want); err != nil {
			t.Fatalf("writeMessage() error = %v", err)
		}
		var got response
		if err := readMessage(&framed, &got); err != nil {
			t.Fatalf("readMessage() error = %v", err)
		}
		if got.Type != want.Type || got.RequestID != want.RequestID || got.Error != want.Error || got.Cookies != nil {
			t.Errorf("response = %+v, want error response preserved", got)
		}
	})
}

func TestReadMessageRejectsMalformedFrames(t *testing.T) {
	truncatedPayload := make([]byte, 6)
	binary.NativeEndian.PutUint32(truncatedPayload[:4], 5)
	copy(truncatedPayload[4:], "{}")

	tests := []struct {
		name string
		data []byte
	}{
		{name: "truncated header", data: []byte{1, 0, 0}},
		{name: "truncated payload", data: truncatedPayload},
		{name: "invalid JSON", data: frameForTest([]byte("{"))},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var got any
			if err := readMessage(bytes.NewReader(tt.data), &got); err == nil {
				t.Error("readMessage() succeeded, want error")
			}
		})
	}
}

func TestReadMessageRejectsOversizedInputBeforeReadingPayload(t *testing.T) {
	header := make([]byte, 4)
	binary.NativeEndian.PutUint32(header, 64<<20+1)

	var got any
	err := readMessage(bytes.NewReader(header), &got)
	if err == nil || !strings.Contains(err.Error(), "exceeds") {
		t.Errorf("readMessage() error = %v, want size-limit error", err)
	}
}

func TestWriteMessageRejectsOversizedOutput(t *testing.T) {
	value := struct {
		Data string `json:"data"`
	}{Data: strings.Repeat("x", 1<<20)}
	var framed bytes.Buffer

	err := writeMessage(&framed, value)
	if err == nil || !strings.Contains(err.Error(), "exceeds") {
		t.Errorf("writeMessage() error = %v, want size-limit error", err)
	}
	if framed.Len() != 0 {
		t.Errorf("wrote %d bytes for an oversized message", framed.Len())
	}
}

func TestWriteMessageDetectsShortWrite(t *testing.T) {
	err := writeMessage(shortWriter{}, map[string]string{"type": "cookies"})
	if !errors.Is(err, io.ErrShortWrite) {
		t.Errorf("writeMessage() error = %v, want io.ErrShortWrite", err)
	}
}

type shortWriter struct{}

func (shortWriter) Write(p []byte) (int, error) {
	return len(p) - 1, nil
}

func frameForTest(payload []byte) []byte {
	framed := make([]byte, 4+len(payload))
	binary.NativeEndian.PutUint32(framed[:4], uint32(len(payload)))
	copy(framed[4:], payload)
	return framed
}
