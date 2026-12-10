//go:build linux

package main

import (
	"github.com/godbus/dbus/v5"
)

const (
	secretServiceDest   = "org.freedesktop.secrets"
	secretServicePath   = dbus.ObjectPath("/org/freedesktop/secrets")
	secretServiceIface  = "org.freedesktop.Secret.Service"
	collectionIface     = "org.freedesktop.Secret.Collection"
	itemIface           = "org.freedesktop.Secret.Item"
	defaultCollection   = dbus.ObjectPath("/org/freedesktop/secrets/aliases/default")
)

// linuxKey retrieves the Chrome Safe Storage secret from libsecret via the
// org.freedesktop.secrets D-Bus service. It uses the "plain" session
// algorithm (no DH key exchange) so the secret is returned in plaintext.
//
// The secret is then used by Decrypt to derive the AES-128 key via PBKDF2.
//
// Any failure (no session bus, locked collection with no prompt, missing item,
// ...) degrades to errKeyUnavailable so callers fall back gracefully.
func osCryptKey() ([]byte, error) {
	conn, err := dbus.SessionBus()
	if err != nil {
		return nil, errKeyUnavailable
	}
	defer conn.Close()

	service := conn.Object(secretServiceDest, secretServicePath)

	// Resolve the default collection alias.
	var collectionPath dbus.ObjectPath
	err = service.Call(secretServiceIface+".ReadAlias", 0, "default").Store(&collectionPath)
	if err != nil {
		// Fall back to the well-known default alias path.
		collectionPath = defaultCollection
	}

	// Unlock the collection via the Service (no interactive prompt in a headless host).
	var unlocked []dbus.ObjectPath
	var prompt dbus.ObjectPath
	err = service.Call(secretServiceIface+".Unlock", 0, []dbus.ObjectPath{collectionPath}).Store(&unlocked, &prompt)
	if err != nil {
		return nil, errKeyUnavailable
	}

	// Search for the Chrome Safe Storage item.
	items, err := searchServiceItems(service, map[string]string{
		"xdg:schema":       "chrome_libsecret_os_crypt_password_v2",
		"application":      "chrome",
	})
	if err != nil || len(items) == 0 {
		// Fall back: any item in the default collection matching the schema.
		items, err = searchServiceItems(service, map[string]string{
			"xdg:schema": "chrome_libsecret_os_crypt_password_v2",
		})
		if err != nil || len(items) == 0 {
			return nil, errKeyUnavailable
		}
	}

	item := conn.Object(secretServiceDest, items[0])

	// Open a "plain" session (no DH key exchange; secret returned plaintext).
	// OpenSession returns (session_path, parameters); go-dbus-keyring reads
	// the path from Body[1], so store params first, path second.
	var sessionParams []byte
	var sessionPath dbus.ObjectPath
	err = service.Call(secretServiceIface+".OpenSession", 0, "plain", dbus.MakeVariant("")).Store(&sessionParams, &sessionPath)
	if err != nil {
		return nil, errKeyUnavailable
	}
	session := conn.Object(secretServiceDest, sessionPath)
	defer session.Call("org.freedesktop.Secret.Session.Close", 0)

	// Get the secret through the session.
	var secret struct {
		Session     dbus.ObjectPath
		Parameters  []byte
		Value       []byte
		ContentType string
	}
	err = item.Call(itemIface+".GetSecret", 0, sessionPath).Store(&secret)
	if err != nil {
		return nil, errKeyUnavailable
	}

	if len(secret.Value) == 0 {
		return nil, errKeyUnavailable
	}
	return secret.Value, nil
}

// searchServiceItems lists items matching the given attributes.
func searchServiceItems(service dbus.BusObject, attributes map[string]string) ([]dbus.ObjectPath, error) {
	var unlocked []dbus.ObjectPath
	var locked []dbus.ObjectPath
	err := service.Call(secretServiceIface+".SearchItems", 0, attributes).Store(&unlocked, &locked)
	if err != nil {
		return nil, err
	}
	return append(unlocked, locked...), nil
}
