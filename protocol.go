package main

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
)

const (
	maxIncomingMessageSize = 64 << 20
	maxOutgoingMessageSize = 1 << 20
)

type request struct {
	Type      string `json:"type"`
	URL       string `json:"url,omitempty"`
	RequestID string `json:"request_id,omitempty"`
}

type response struct {
	Type      string `json:"type,omitempty"`
	RequestID string `json:"request_id,omitempty"`
	Cookies   any    `json:"cookies,omitempty"`
	Error     string `json:"error,omitempty"`
}

func readMessage(r io.Reader, v any) error {
	var header [4]byte
	if _, err := io.ReadFull(r, header[:]); err != nil {
		return fmt.Errorf("read message length: %w", err)
	}

	length := binary.NativeEndian.Uint32(header[:])
	if length > maxIncomingMessageSize {
		return fmt.Errorf("incoming message length %d exceeds %d bytes", length, maxIncomingMessageSize)
	}
	payload := make([]byte, int(length))
	if _, err := io.ReadFull(r, payload); err != nil {
		return fmt.Errorf("read message payload: %w", err)
	}
	if err := json.Unmarshal(payload, v); err != nil {
		return fmt.Errorf("decode message JSON: %w", err)
	}
	return nil
}

func writeMessage(w io.Writer, v any) error {
	payload, err := json.Marshal(v)
	if err != nil {
		return fmt.Errorf("encode message JSON: %w", err)
	}
	if len(payload) > maxOutgoingMessageSize {
		return fmt.Errorf("outgoing message length %d exceeds %d bytes", len(payload), maxOutgoingMessageSize)
	}

	message := make([]byte, 4+len(payload))
	binary.NativeEndian.PutUint32(message[:4], uint32(len(payload)))
	copy(message[4:], payload)
	n, err := w.Write(message)
	if err != nil {
		return fmt.Errorf("write message: %w", err)
	}
	if n != len(message) {
		return fmt.Errorf("write message: %w", io.ErrShortWrite)
	}
	return nil
}
