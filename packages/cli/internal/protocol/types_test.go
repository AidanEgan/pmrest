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

func TestSchemaDiscoveryJSONRoundTrip(t *testing.T) {
	data, err := os.ReadFile("../../../../protocol/fixtures/schema-discovery.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures map[string]json.RawMessage
	if err := json.Unmarshal(data, &fixtures); err != nil {
		t.Fatal(err)
	}
	for name, target := range map[string]any{
		"overview":  &ReadSchemaOverviewResponse{},
		"nodeTypes": &ListNodeTypesResponse{},
		"markTypes": &ListMarkTypesResponse{},
		"node":      &ReadNodeTypeResponse{},
		"mark":      &ReadMarkTypeResponse{},
	} {
		t.Run(name, func(t *testing.T) {
			if err := json.Unmarshal(fixtures[name], target); err != nil {
				t.Fatal(err)
			}
			output, err := json.Marshal(target)
			if err != nil {
				t.Fatal(err)
			}
			var expected, actual any
			if err := json.Unmarshal(fixtures[name], &expected); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(output, &actual); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(expected, actual) {
				t.Fatalf("wire data changed:\nwant %s\ngot  %s", fixtures[name], output)
			}
		})
	}
}

func TestToolDiscoveryJSONRoundTrip(t *testing.T) {
	data, err := os.ReadFile("../../../../protocol/fixtures/tool-discovery.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures map[string]json.RawMessage
	if err := json.Unmarshal(data, &fixtures); err != nil {
		t.Fatal(err)
	}
	for name, target := range map[string]any{
		"list": &ListToolsResponse{}, "detail": &ReadToolResponse{}, "opaque": &ReadToolResponse{},
		"request":      &ExecuteToolRequest{},
		"batchRequest": &ExecuteToolsRequest{}, "batchError": &ExecutionError{},
		"nodeSelector": &NodeSelector{}, "markSelector": &MarkSelector{}, "pointSelector": &PointSelector{},
		"textMatchSelector": &TextMatchSelector{}, "firstTextMatchSelector": &TextMatchSelector{},
		"rootSelector": &NodeSelector{}, "operationCall": &OperationCall{}, "operationError": &ExecutionError{},
	} {
		t.Run(name, func(t *testing.T) {
			if err := json.Unmarshal(fixtures[name], target); err != nil {
				t.Fatal(err)
			}
			output, err := json.Marshal(target)
			if err != nil {
				t.Fatal(err)
			}
			var expected, actual any
			if err := json.Unmarshal(fixtures[name], &expected); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(output, &actual); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(expected, actual) {
				t.Fatalf("wire data changed:\nwant %s\ngot  %s", fixtures[name], output)
			}
		})
	}
}

func TestLabeledDocumentJSONRoundTrip(t *testing.T) {
	data, err := os.ReadFile("../../../../protocol/fixtures/labeled-document.json")
	if err != nil {
		t.Fatal(err)
	}
	var response ReadDocumentResponse
	if err := json.Unmarshal(data, &response); err != nil {
		t.Fatal(err)
	}
	output, err := json.Marshal(response)
	if err != nil {
		t.Fatal(err)
	}
	var expected, actual any
	if err := json.Unmarshal(data, &expected); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(output, &actual); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(expected, actual) {
		t.Fatalf("document data changed:\nwant %s\ngot %s", data, output)
	}
}

func TestOperationDiscoveryJSONRoundTrip(t *testing.T) {
	data, err := os.ReadFile("../../../../protocol/fixtures/operation-discovery.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures map[string]json.RawMessage
	if err := json.Unmarshal(data, &fixtures); err != nil {
		t.Fatal(err)
	}
	for name, input := range fixtures {
		t.Run(name, func(t *testing.T) {
			var response ReadOperationsResponse
			if err := json.Unmarshal(input, &response); err != nil {
				t.Fatal(err)
			}
			output, err := json.Marshal(response)
			if err != nil {
				t.Fatal(err)
			}
			var expected, actual any
			if err := json.Unmarshal(input, &expected); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(output, &actual); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(expected, actual) {
				t.Fatalf("wire data changed:\nwant %s\ngot %s", input, output)
			}
		})
	}
}

func TestOperationExecutionJSONRoundTrip(t *testing.T) {
	data, err := os.ReadFile("../../../../protocol/fixtures/operation-execution.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures map[string]json.RawMessage
	if err := json.Unmarshal(data, &fixtures); err != nil {
		t.Fatal(err)
	}
	for name, target := range map[string]any{"request": &ExecuteOperationsRequest{}, "failure": &ExecutionError{}} {
		t.Run(name, func(t *testing.T) {
			if err := json.Unmarshal(fixtures[name], target); err != nil {
				t.Fatal(err)
			}
			output, err := json.Marshal(target)
			if err != nil {
				t.Fatal(err)
			}
			var expected, actual any
			if err := json.Unmarshal(fixtures[name], &expected); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(output, &actual); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(expected, actual) {
				t.Fatalf("wire data changed:\nwant %s\ngot %s", fixtures[name], output)
			}
		})
	}
}
