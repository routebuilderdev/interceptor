GO ?= go

.PHONY: build test cross-build

build:
	$(GO) build

test:
	$(GO) test ./...

cross-build:
	GOOS=windows GOARCH=amd64 $(GO) build
	GOOS=darwin GOARCH=arm64 $(GO) build
	GOOS=linux GOARCH=amd64 $(GO) build
