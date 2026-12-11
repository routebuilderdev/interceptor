package main

import (
	"errors"
	"fmt"
	"io"
	"sync"
	"time"
)

type nativeServer struct {
	reader  func(string) ([]cookie, error)
	cache   *cookieCache
	writeMu sync.Mutex
}

func newNativeServer(reader func(string) ([]cookie, error)) *nativeServer {
	return &nativeServer{
		reader: reader,
		cache:  newCookieCache(30*time.Second, time.Now),
	}
}

func (s *nativeServer) serve(r io.Reader, w io.Writer) error {
	var handlers sync.WaitGroup
	errCh := make(chan error, 1)
	reportError := func(err error) {
		select {
		case errCh <- err:
		default:
		}
	}

	for {
		var req request
		if err := readMessage(r, &req); err != nil {
			if !errors.Is(err, io.EOF) {
				reportError(fmt.Errorf("serve native messaging: %w", err))
			}
			break
		}

		handlers.Add(1)
		go func() {
			defer handlers.Done()
			resp := s.handle(req)
			s.writeMu.Lock()
			err := writeMessage(w, resp)
			s.writeMu.Unlock()
			if err != nil {
				reportError(err)
			}
		}()
	}

	handlers.Wait()
	select {
	case err := <-errCh:
		return err
	default:
		return nil
	}
}

func (s *nativeServer) handle(req request) response {
	if req.Type != "get_cookies" {
		return response{Type: "error", RequestID: req.RequestID, Error: fmt.Sprintf("unsupported request type %q", req.Type)}
	}
	if req.URL == "" {
		return response{Type: "error", RequestID: req.RequestID, Error: "get_cookies requires a URL"}
	}

	cookies, ok := s.cache.get(req.URL)
	if !ok {
		var err error
		cookies, err = s.reader(req.URL)
		if err != nil {
			return response{Type: "error", RequestID: req.RequestID, Error: err.Error()}
		}
		if cookies == nil {
			cookies = []cookie{}
		}
		s.cache.set(req.URL, cookies)
	}
	return response{Type: "cookies", RequestID: req.RequestID, Cookies: cookies}
}
