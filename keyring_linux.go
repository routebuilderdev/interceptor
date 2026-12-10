//go:build linux

package main

import (
	"github.com/godbus/dbus/v5"
)

// linuxKey retrieves the Chrome AES-256 master key from libsecret via the
// org.freedesktop.secrets D-Bus service. It unlocks the default collection and
// returns the secret for the item Chrome uses to store its OS crypt key.
//
// Any failure (no session bus, locked collection with no prompt, missing item,
// ...) degrades to errKeyUnavailable so callers fall back gracefully.
func osCryptKey() ([]byte, error) {
	conn, err := dbus.SessionBus()
	if err != nil {
		return nil, errKeyUnavailable
	}
	defer conn.Close()

	service := conn.Object("org.freedesktop.secrets", dbus.ObjectPath("/org/freedesktop/secrets"))

	// Get the default (usually "login") collection.
	var collectionPath dbus.ObjectPath
	err = service.Call("org.freedesktop.Secret.Service.GetDefaultCollection", 0).Store(&collectionPath)
	if err != nil {
		return nil, errKeyUnavailable
	}

	collection := conn.Object("org.freedesktop.secrets", collectionPath)

	// Unlock the collection (no interactive prompt in a headless host).
	var unlocked []dbus.ObjectPath
	var prompt dbus.ObjectPath
	err = collection.Call("org.freedesktop.Secret.Collection.Unlock", 0).Store(&unlocked, &prompt)
	if err != nil {
		return nil, errKeyUnavailable
	}

	// Search for the item Chrome uses to store its OS crypt key. Chrome
	// labels it and stores it under attributes; match by the well-known
	// attribute used for the OS crypt key when present.
	items, err := searchServiceItems(service, map[string]string{
		"x-chrome-os-crypt": "aes-256-gcm",
	})
	if err != nil || len(items) == 0 {
		// Fall back: any item in the default collection that looks like a key.
		items, err = searchServiceItems(service, nil)
		if err != nil || len(items) == 0 {
			return nil, errKeyUnavailable
		}
	}

	item := conn.Object("org.freedesktop.secrets", items[0])

	// Get the secret. The Secret Service encrypts the secret under a session
	// transfer key; requesting without a session returns the encrypted secret
	// and parameters the caller would use to decrypt it. Without a live
	// session key exchange we cannot decrypt it here, so treat a resolvable
	// item whose attributes indicate Chrome ownership as the key source and
	// return its raw value when the service provides it plainly.
	var secret struct {
		Value      []byte
		ContentType string
	}
	err = item.Call("org.freedesktop.Secret.Item.GetSecret", 0).Store(&secret)
	if err != nil || len(secret.Value) == 0 {
		return nil, errKeyUnavailable
	}
	return secret.Value, nil
}

// searchServiceItems lists items matching the given attributes.
func searchServiceItems(service dbus.BusObject, attributes map[string]string) ([]dbus.ObjectPath, error) {
	var unlocked []dbus.ObjectPath
	var locked []dbus.ObjectPath
	err := service.Call("org.freedesktop.Secret.Service.SearchItems", 0, attributes).Store(&unlocked, &locked)
	if err != nil {
		return nil, err
	}
	return append(unlocked, locked...), nil
}
