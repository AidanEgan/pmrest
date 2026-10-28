package protocol

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"
)

func TestCommandEnvelopeJSONRoundTrip(t *testing.T) {
	data, err := os.ReadFile("../../../../protocol/fixtures/command.json")
	if err != nil {
		t.Fatal(err)
	}
	for _, omitTarget := range []bool{false, true} {
		var expected map[string]any
		if err := json.Unmarshal(data, &expected); err != nil {
			t.Fatal(err)
		}
		if omitTarget {
			delete(expected, "target")
		}
		input, err := json.Marshal(expected)
		if err != nil {
			t.Fatal(err)
		}
		var command CommandEnvelope
		if err := json.Unmarshal(input, &command); err != nil {
			t.Fatal(err)
		}
		output, err := json.Marshal(command)
		if err != nil {
			t.Fatal(err)
		}
		var actual map[string]any
		if err := json.Unmarshal(output, &actual); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(expected, actual) {
			t.Fatalf("wire data changed (omitTarget=%v):\nwant %s\ngot  %s", omitTarget, input, output)
		}
	}
}
