package internalapi

import (
	"encoding/json"
	"testing"
)

// The api-server and wwt roll out separately: during an upgrade one side
// speaks the previous version of this payload. A renamed or dropped key
// is therefore a breaking change, and must be made on purpose here.
func TestConnectionInfoWireFormat(t *testing.T) {
	got, err := json.Marshal(ConnectionInfo{
		Protocol: "vnc", Hostname: "host", Port: 5900,
		Password: "pw", Username: "user",
		Params:    map[string]string{"color-depth": "24"},
		Agent:     true,
		SFTP:      true,
		SFTPLogin: &SFTPLogin{Port: 22, HostKey: "hk", Username: "ops", Password: "sp", PrivateKey: "key", Passphrase: "pp"},
	})
	if err != nil {
		t.Fatal(err)
	}
	const want = `{"protocol":"vnc","hostname":"host","port":5900,"password":"pw","username":"user",` +
		`"params":{"color-depth":"24"},"agent":true,"sftp":true,` +
		`"sftpLogin":{"port":22,"hostKey":"hk","username":"ops","password":"sp","privateKey":"key","passphrase":"pp"}}`
	if string(got) != want {
		t.Fatalf("wire format changed:\n got %s\nwant %s", got, want)
	}

	// Optional fields stay off the wire when unset.
	got, err = json.Marshal(ConnectionInfo{Protocol: "ssh", Hostname: "host", Port: 22})
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"protocol":"ssh","hostname":"host","port":22}`; string(got) != want {
		t.Fatalf("minimal wire format changed:\n got %s\nwant %s", got, want)
	}
}
