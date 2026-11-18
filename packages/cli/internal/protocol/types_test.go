package protocol

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"
)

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

func TestSelectorJSONRoundTrip(t *testing.T) {
	data, err := os.ReadFile("../../../../protocol/fixtures/selectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures map[string]json.RawMessage
	if err := json.Unmarshal(data, &fixtures); err != nil {
		t.Fatal(err)
	}
	for name, target := range map[string]any{
		"siblingRangeSelector": &SiblingRangeSelector{},
		"nodeSelector":         &NodeSelector{}, "markSelector": &MarkSelector{}, "pointSelector": &PointSelector{},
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

func TestLabeledSliceJSONRoundTrip(t *testing.T) {
	data, err := os.ReadFile("../../../../protocol/fixtures/labeled-slice.json")
	if err != nil {
		t.Fatal(err)
	}
	response, err := UnmarshalReadSliceResponse(data)
	if err != nil {
		t.Fatal(err)
	}
	output, err := response.Marshal()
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
		t.Fatalf("slice data changed:\nwant %s\ngot  %s", data, output)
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

func TestOptionalInvocationArguments(t *testing.T) {
	for _, input := range []string{`{"operation":"inspect"}`, `{"operation":"inspect","args":null}`, `{"operation":"inspect","args":false}`, `{"operation":"inspect","args":{}}`} {
		var call OperationCall
		if err := json.Unmarshal([]byte(input), &call); err != nil {
			t.Fatal(err)
		}
		output, err := json.Marshal(call)
		if err != nil {
			t.Fatal(err)
		}
		var before, after any
		if err := json.Unmarshal([]byte(input), &before); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(output, &after); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(before, after) {
			t.Fatalf("optional argument changed: %s -> %s", input, output)
		}
	}
}

func TestOptionalBatchArguments(t *testing.T) {
	for _, args := range []string{"", `,"args":null`, `,"args":false`, `,"args":{}`} {
		input := `{"calls":[{"operation":"inspect"` + args + `}]}`
		var request ExecuteOperationsRequest
		if err := json.Unmarshal([]byte(input), &request); err != nil {
			t.Fatal(err)
		}
		output, err := json.Marshal(request)
		if err != nil {
			t.Fatal(err)
		}
		var before, after any
		if err := json.Unmarshal([]byte(input), &before); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(output, &after); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(before, after) {
			t.Fatalf("batch arguments changed: %s -> %s", input, output)
		}
	}
}

func TestBatchAliasContractsRoundTrip(t *testing.T) {
	for _, input := range []string{
		`{"calls":[{"operation":"appendChild","alias":"$p1","args":{"type":"paragraph"}},{"operation":"insertText","target":"$p1","args":null}]}`,
		`{"calls":[{"operation":"split","aliases":{"left":"$left","cells":["$first",null,"$third"]}}]}`,
	} {
		var request ExecuteOperationsRequest
		if err := json.Unmarshal([]byte(input), &request); err != nil {
			t.Fatal(err)
		}
		output, err := json.Marshal(request)
		if err != nil {
			t.Fatal(err)
		}
		var before, after any
		if err := json.Unmarshal([]byte(input), &before); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(output, &after); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(before, after) {
			t.Fatalf("wire data changed: %s -> %s", input, output)
		}
	}
}
