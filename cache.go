package main

import (
	"sync"
	"time"
)

type cacheEntry struct {
	cookies   []cookie
	expiresAt time.Time
}

type cookieCache struct {
	mu      sync.Mutex
	entries map[string]cacheEntry
	ttl     time.Duration
	now     func() time.Time
}

func newCookieCache(ttl time.Duration, now func() time.Time) *cookieCache {
	return &cookieCache{
		entries: make(map[string]cacheEntry),
		ttl:     ttl,
		now:     now,
	}
}

func (c *cookieCache) get(url string) ([]cookie, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()

	entry, ok := c.entries[url]
	if !ok {
		return nil, false
	}
	if !c.now().Before(entry.expiresAt) {
		delete(c.entries, url)
		return nil, false
	}
	return entry.cookies, true
}

func (c *cookieCache) set(url string, cookies []cookie) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.entries[url] = cacheEntry{cookies: cookies, expiresAt: c.now().Add(c.ttl)}
}
