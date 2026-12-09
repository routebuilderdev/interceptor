# Handoff: T3a — Native Messaging Server (stdio + cache)

## Ticket
**GitHub:** https://github.com/routebuilderdev/interceptor/issues/4

## Scope
stdio handshake, JSON request/response protocol, 30s TTL in-memory cache.

Protocol:
- Request: `{type:"get_cookies", url:"https://...", request_id:"..."}`
- Response: `{type:"cookies", request_id:"...", cookies:[{name,value,domain,path,expires,secure,httpOnly,sameSite,partitionKey}]}`

## Acceptance Criteria
- Extension sends `{type:"get_cookies", url:"https://github.com"}` -> host returns cookies in <200ms
- Second request for same URL <50ms (cache hit)
- Handles concurrent requests (goroutine per connection)
- Graceful shutdown on stdin close

## Blockers
- T2 (OS Keyring Decryption) merged

## Next
T4: Offscreen Document + Port
T12a/12b/12c: Installers (per OS)
EOF