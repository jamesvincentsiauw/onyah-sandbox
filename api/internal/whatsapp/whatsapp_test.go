package whatsapp

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"testing"
)

const sample = `{"object":"whatsapp_business_account","entry":[{"id":"1","changes":[
 {"field":"messages","value":{"messaging_product":"whatsapp",
  "contacts":[{"profile":{"name":"Rina"},"wa_id":"6281234567890"}],
  "messages":[
   {"from":"6281234567890","id":"wamid.A","timestamp":"1764213600","type":"text","text":{"body":"kak mau paket 10 video"}},
   {"from":"6281234567890","id":"wamid.B","timestamp":"1764213660","type":"image","image":{"id":"m1","mime_type":"image/jpeg","caption":"bukti tf"}}]}},
 {"field":"messages","value":{"statuses":[{"id":"wamid.X","status":"read"}]}},
 {"field":"smb_message_echoes","value":{"message_echoes":[
   {"from":"6285117304224","to":"6281234567890","id":"wamid.C","timestamp":"1764213700","type":"text","text":{"body":"oke kak, totalnya 500rb ya"}}]}}]}]}`

func TestParse(t *testing.T) {
	msgs, err := Parse([]byte(sample))
	if err != nil {
		t.Fatal(err)
	}
	if len(msgs) != 3 {
		t.Fatalf("got %d messages, want 3", len(msgs))
	}
	if msgs[0].Body != "kak mau paket 10 video" || msgs[0].ContactName != "Rina" || msgs[0].Direction != "in" {
		t.Fatalf("text message parsed wrong: %+v", msgs[0])
	}
	if msgs[1].MediaID != "m1" || msgs[1].Body != "bukti tf" {
		t.Fatalf("image parsed wrong: %+v", msgs[1])
	}
	if msgs[2].Direction != "out" || msgs[2].Number != "6281234567890" {
		t.Fatalf("echo must be keyed by the customer number: %+v", msgs[2])
	}
}

func TestVerifySignature(t *testing.T) {
	body := []byte(sample)
	m := hmac.New(sha256.New, []byte("secret"))
	m.Write(body)
	good := "sha256=" + hex.EncodeToString(m.Sum(nil))
	if !VerifySignature("secret", body, good) {
		t.Fatal("valid signature rejected")
	}
	if VerifySignature("other", body, good) || VerifySignature("secret", body, "sha256=00") || VerifySignature("secret", body, "") {
		t.Fatal("bad signature accepted")
	}
}

func TestNormalizeNumber(t *testing.T) {
	for in, want := range map[string]string{"0812-3456-7890": "6281234567890", "+62 812 3456 7890": "6281234567890", "6281234567890": "6281234567890"} {
		if got := NormalizeNumber(in); got != want {
			t.Fatalf("%s -> %s, want %s", in, got, want)
		}
	}
}
