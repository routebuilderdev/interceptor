package main

import (
	_ "embed"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"
)

//go:embed manifest.template.json
var manifestTemplate []byte

type hostManifest struct {
	Name           string   `json:"name"`
	Description    string   `json:"description"`
	Path           string   `json:"path"`
	Type           string   `json:"type"`
	AllowedOrigins []string `json:"allowed_origins"`
}

func writeManifest(w io.Writer, executablePath string) error {
	var manifest hostManifest
	if err := json.Unmarshal(manifestTemplate, &manifest); err != nil {
		return fmt.Errorf("decode embedded manifest: %w", err)
	}
	manifest.Path = executablePath

	encoder := json.NewEncoder(w)
	encoder.SetIndent("", "  ")
	if err := encoder.Encode(manifest); err != nil {
		return fmt.Errorf("encode manifest: %w", err)
	}
	return nil
}

func writeError(w io.Writer, message string) error {
	return json.NewEncoder(w).Encode(struct {
		Error string `json:"error"`
	}{Error: message})
}

func run(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	if len(args) == 0 || strings.HasPrefix(args[0], "chrome-extension://") || strings.HasPrefix(args[0], "--parent-window=") {
		if err := newNativeServer(readCookies).serve(stdin, stdout); err != nil {
			fmt.Fprintf(stderr, "host: %v\n", err)
			return 1
		}
		return 0
	}

	flags := flag.NewFlagSet("host", flag.ContinueOnError)
	flags.SetOutput(stderr)
	manifest := flags.Bool("manifest", false, "write the native messaging host manifest")
	cookies := flags.String("cookies", "", "return cookies for a URL")
	testDecrypt := flags.String("test-decrypt", "", "test cookie decryption for a domain")
	flags.Usage = func() {
		fmt.Fprintln(stderr, "Usage: host [native messaging arguments] | --manifest | --cookies <url> | --test-decrypt <domain>")
		flags.PrintDefaults()
	}

	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() != 0 {
		fmt.Fprintln(stderr, "host: unexpected positional arguments")
		flags.Usage()
		return 2
	}
	if flags.NFlag() != 1 {
		fmt.Fprintln(stderr, "host: specify exactly one action")
		flags.Usage()
		return 2
	}

	var err error
	switch {
	case *manifest:
		var executablePath string
		executablePath, err = os.Executable()
		if err == nil {
			err = writeManifest(stdout, executablePath)
		}
	case *cookies != "":
		cs, err := readCookies(*cookies)
		if err == nil {
			b, _ := json.Marshal(cs)
			_, err = fmt.Fprintln(stdout, string(b))
		}
	case *testDecrypt != "":
		cs, err := readCookies(*testDecrypt)
		if err == nil {
			b, _ := json.Marshal(cs)
			_, err = fmt.Fprintln(stdout, string(b))
		}
	default:
		fmt.Fprintln(stderr, "host: action requires an enabled flag and a non-empty value")
		flags.Usage()
		return 2
	}
	if err != nil {
		fmt.Fprintf(stderr, "host: %v\n", err)
		return 1
	}
	return 0
}

func main() {
	os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}
