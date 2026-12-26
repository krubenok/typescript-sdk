import { expect, it } from 'vitest';
import { CreateMessageRequestParamsSchema } from '../../src/types/schemas';
import { readResult, prepareInput, prepareResult, resultSchemaFor, chatContent, deliver } from '../../src/validators/typedResults';
import { ResourceLimitError, ToolError } from '../../src/validators/typedResultTypes';

it('preserves false, returns the runtime schema and excludes UI metadata', () => {
    expect(
        readResult({}, { result: false, resultSchema: { type: 'boolean' }, _meta: { 'io.modelcontextprotocol/ui': { secret: true } } })
    ).toEqual({ result: false, resultSchema: { type: 'boolean' } });
});
it.each([
    [{ type: 'null' }, { result: 1, resultSchema: {} }],
    [{}, { result: 1, resultSchema: { type: 'null' } }],
    [{}, { result: null }],
    [{}, { resultSchema: {} }],
    [{}, { result: null, resultSchema: {}, content: [] }],
    [{}, { result: null, resultSchema: {}, structuredContent: null }],
    [{}, { result: 1, resultSchema: { type: 'string' }, isError: true }],
    [{}, { result: 'failed', resultSchema: {}, isError: true }],
    [{}, { result: 1, resultSchema: { $ref: '#' } }],
    [{}, { result: 1, resultSchema: { $ref: 'https://example.invalid/schema' } }],
    [{}, { result: 1, resultSchema: { $ref: 'urn:example:lookup#/$defs/count' } }],
    [{}, { result: 1, resultSchema: { $id: 'urn:mcp:image' } }]
])('rejects invalid response %#', (output, response) => {
    expect(() => readResult(output, response)).toThrow();
});
it('validates mixed media and rejects malformed nested media', () => {
    const resultSchema = { type: 'array', items: { $ref: 'urn:mcp:content-block' } };
    const result = [
        'text',
        { type: 'audio', mimeType: 'audio/wav', data: 'YQ==' },
        { type: 'image', mimeType: 'image/png', data: 'YQ==' },
        { type: 'resource_link', uri: 'file:///a', name: 'a' },
        { type: 'resource', resource: { uri: 'file:///b', text: 'b' } }
    ];
    expect(readResult({}, { result, resultSchema }).result).toEqual(result);
    expect(() => readResult({}, { result: [{ type: 'image' }], resultSchema })).toThrow();
});

it('isolates offline definitions, rejects relative cross-document references and allows inline repeats', () => {
    const output = { $id: 'urn:example:rows', type: 'array', items: false };
    expect(readResult(output, { result: [], resultSchema: { ...output } }).result).toEqual([]);
    expect(() => readResult(output, { result: [], resultSchema: { $id: output.$id, type: 'array' } })).toThrow();
    expect(() => readResult({ $id: 'relative', type: 'integer' }, { result: 0, resultSchema: { $ref: 'relative' } })).toThrow();
    expect(() => readResult({}, { result: [], resultSchema: { $ref: output.$id } })).toThrow();
});
it('rejects audience annotations on envelopes and nested MCP blocks only', () => {
    const annotations = { audience: ['user'] };
    expect(() => readResult({}, { result: null, resultSchema: {}, annotations })).toThrow();
    const resultSchema = { type: 'array', items: { $ref: 'urn:mcp:content-block' } };
    for (const block of [
        { type: 'text', text: 'hello' },
        { type: 'resource_link', uri: 'file:///a', name: 'a' },
        { type: 'resource', resource: { uri: 'file:///a', text: 'a' } },
        { type: 'audio', data: 'YQ==', mimeType: 'audio/wav' },
        { type: 'image', data: 'YQ==', mimeType: 'image/png' }
    ]) {
        expect(() => readResult({}, { resultSchema, result: [{ ...block, annotations }] })).toThrow();
    }
    expect(readResult({}, { resultSchema: {}, result: { annotations } }).result).toEqual({ annotations });
});

it('keeps result policy independent of schema limits and validates the full value', () => {
    const resultSchema = { type: 'array', items: { type: 'integer' } };
    const result = Array.from({ length: 40_000 }).fill(1);
    result[39_999] = 42;
    const wire = { result, resultSchema };
    expect(readResult(resultSchema, wire, { maxResultNodes: 40_001 }).result).toEqual(result);
    expect(() => readResult(resultSchema, wire, { maxResultNodes: 40_000 })).toThrow(ResourceLimitError);
    expect(() => readResult(resultSchema, { result: [...result, 'wrong'], resultSchema })).toThrow('Invalid tool value');
    const oversized = { result: Array.from({ length: 10_000 }).fill(1) };
    expect(() => readResult(oversized, wire)).toThrow(ResourceLimitError);
    expect(() => readResult({}, { result, resultSchema: oversized })).toThrow(ResourceLimitError);
    expect(readResult({}, { result, resultSchema: oversized }, { maxSchemaNodes: 11_000 }).result).toEqual(result);
});

it('keeps depth across the result boundary and counts string keys separately from metadata', () => {
    const wire = { result: { result: 'ok' }, resultSchema: {}, _meta: { note: 'x' } };
    expect(() => readResult({}, wire, { maxDepth: 1 })).toThrow(ResourceLimitError);
    expect(() => readResult({}, wire, { maxResultChars: 7 })).toThrow(ResourceLimitError);
    expect(() => readResult({}, wire, { maxSchemaChars: 12 })).toThrow(ResourceLimitError);
    expect(readResult({}, wire, { maxResultChars: 8, maxDepth: 2 }).result).toEqual(wire.result);
    expect(() => readResult({}, wire, { maxDepth: Number.NaN })).toThrow(RangeError);
    let nested: unknown = 0;
    for (let i = 0; i < 65; i++) nested = { result: nested };
    expect(() => readResult({}, { result: nested, resultSchema: {} })).toThrow(ResourceLimitError);
});

it('isolates cached validators by discovery identity and replaces changed schemas', () => {
    const output = { $id: 'urn:example:cache', type: 'integer' };
    const wire = { result: 1, resultSchema: { $id: 'urn:example:runtime', minimum: 0 } };
    expect(readResult(output, wire).result).toBe(1);
    wire.resultSchema.minimum = 2;
    expect(() => readResult(output, wire)).toThrow('Invalid tool value');
    expect(() => readResult(output, { result: 2, resultSchema: { $ref: 'urn:example:runtime' } })).toThrow();
    expect(readResult(output, { ...wire, result: 2 }).result).toBe(2);
    expect(() => readResult(output, { ...wire, result: 2 }, { maxSchemaNodes: 1 })).toThrow(ResourceLimitError);
    output.type = 'string';
    expect(() => readResult(output, wire)).toThrow('Invalid tool value');
    expect(readResult(output, { result: 'ok', resultSchema: {} }).result).toBe('ok');
});
it('keeps sampling independent and checks execution errors without the success schema', () => {
    const tool = { name: 'sample', inputSchema: { type: 'object' } };
    expect(CreateMessageRequestParamsSchema.safeParse({ tools: [tool], messages: [], maxTokens: 1 }).success).toBe(true);
    expect(() => readResult({ type: 'null' }, { result: 'failure', resultSchema: { type: 'string' }, isError: true })).toThrow(ToolError);
    expect(() => readResult({ type: 'null' }, { result: 'failure', resultSchema: { type: 'string', title: 'no' }, isError: true })).toThrow(
        'Malformed tool error'
    );
});

it('narrows a unique union, preserves ambiguous choices and carries local definitions', () => {
    const count = { $ref: '#/$defs/count' };
    const schema = { $defs: { count: { type: 'integer' } }, oneOf: [count, { type: 'null' }] };
    const narrowed = resultSchemaFor(schema, 0);
    expect(narrowed).toEqual({ $defs: schema.$defs, ...count });
    expect(readResult(schema, { result: 0, resultSchema: narrowed }).result).toBe(0);
    const multiple = { anyOf: [{ type: 'number' }, { type: 'integer' }] };
    expect(resultSchemaFor(multiple, 0)).toEqual(multiple);
    expect(resultSchemaFor({ ...schema, $id: 'urn:example:count' }, 0)).toEqual({ $ref: 'urn:example:count#/oneOf/0' });
});

it('blocks schema registry shadowing and wrong dialects in input, output and runtime', () => {
    for (const invalid of [
        { $defs: { bad: { $id: 'urn:mcp:image' } } },
        { properties: { bad: { $id: 'urn:mcp:resource-link#' } } },
        { $schema: 'http://json-schema.org/draft-07/schema#' },
        { $ref: 'https://example.invalid/a' },
        { $async: true }
    ]) {
        expect(() => prepareInput({ type: 'object', ...invalid })).toThrow();
        expect(() => prepareResult(invalid)).toThrow();
        expect(() => readResult({}, { result: {}, resultSchema: invalid })).toThrow();
    }
    expect(() => prepareResult({ properties: { $id: { type: 'integer' } }, default: { $id: 'urn:mcp:audio' } })).not.toThrow();
    expect(() => prepareResult({ pattern: '123' }, { maxPatternChars: 2 })).toThrow(ResourceLimitError);
});

it('keeps raw metadata for hosts, extracts schema-directed media, and preserves domain fields', () => {
    const image = { type: 'image', mimeType: 'image/png', data: 'YQ==', _meta: { secret: 'hidden' } };
    const record = { audience: 'developers', nested: { photo: image }, unrelated: { type: 'image', data: 'record' } };
    const resultSchema = { properties: { nested: { properties: { photo: { $ref: 'urn:mcp:image' } } } } };
    const { result } = readResult(resultSchema, { result: record, resultSchema });
    expect(result).toEqual(record);
    expect(JSON.stringify(deliver(result))).not.toContain('hidden');
    expect(deliver(result)).toMatchObject({ audience: 'developers', unrelated: { data: 'record' }, nested: { photo: { data: 'YQ==' } } });
    expect(chatContent(result)).toEqual([
        { type: 'text', text: JSON.stringify({ ...record, nested: { photo: { attachment: 1, type: 'image' } } }) },
        { type: 'image', mimeType: 'image/png', data: 'YQ==' }
    ]);
    expect(() => readResult(resultSchema, { result: record, resultSchema }, { maxMediaBytes: 0 })).toThrow(ResourceLimitError);
    expect(chatContent('a\nb')).toEqual([{ type: 'text', text: 'a\nb' }]);
});
it('removes nested block metadata in extensions without changing the host result', () => {
    const photo = { type: 'image', mimeType: 'image/png', data: 'YQ==', _meta: { private: true } };
    const value = { type: 'text', text: 'caption', extra: { photo }, _meta: { ui: true } };
    const output = { $ref: 'urn:mcp:content-block' };
    const { result } = readResult(output, { result: value, resultSchema: output });
    expect(deliver(result)).toEqual({
        type: 'text',
        text: 'caption',
        extra: { photo: { type: 'image', mimeType: 'image/png', data: 'YQ==' } }
    });
    expect(photo._meta.private).toBe(true);
});

it('accounts for unused definitions and limits pattern inputs without poisoning later calls', () => {
    expect(() => prepareResult({ $defs: { unused: { $ref: 'https://example.invalid/missing' } } })).toThrow();
    const schema = { type: 'array', items: { pattern: '^a' } };
    const wire = { result: ['abc', 'abc'], resultSchema: schema };
    expect(() => readResult(schema, wire, { maxPatternInputChars: 6 })).toThrow(ResourceLimitError);
    expect(readResult(schema, wire, { maxPatternInputChars: 8 }).result).toEqual(wire.result);
    expect(readResult(schema, wire, { maxPatternInputChars: 8 }).result).toEqual(wire.result);
});
it('preserves all JSON keys, rejects non-JSON values and supports recursive local refs', () => {
    const schema = { type: 'object', properties: { next: { $ref: '#' } } };
    const result = JSON.parse('{"__proto__":1,"next":{"constructor":"data"}}');
    expect(JSON.stringify(readResult(schema, { result, resultSchema: schema }).result)).toBe(JSON.stringify(result));
    for (const bad of [undefined, NaN, Infinity, 1n, () => false, new Date()])
        expect(() => readResult({}, { result: bad, resultSchema: {} })).toThrow();
});

it('rejects conflicting IDs inside otherwise anonymous documents', () => {
    const nested = { $id: 'urn:example:nested', type: 'number' };
    const definition = { $defs: { value: nested } };
    expect(() => readResult(definition, { result: 1, resultSchema: { $defs: { other: { ...nested, type: 'string' } } } })).toThrow(
        'Conflicting schema identifier'
    );
    expect(() => readResult(definition, { result: 1, resultSchema: { $defs: { other: nested } } })).not.toThrow();
    expect(() => prepareResult({ $id: 'URN:MCP:audio' })).toThrow('Conflicting schema identifier');
});
