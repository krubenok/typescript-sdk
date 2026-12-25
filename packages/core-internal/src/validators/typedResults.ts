import { Ajv2020 } from 'ajv/dist/2020.js';
import { z } from 'zod/v4';

import { AudioContentSchema, EmbeddedResourceSchema, ImageContentSchema, ResourceLinkSchema, TextContentSchema } from '../types/schemas';
import type { ContentBlock } from '../types/types';
import type { ValidationLimits } from './typedResultTypes';
import { ResourceLimitError, ToolError } from './typedResultTypes';

// Compare JSON schemas without depending on Node builtins or property order.
export function isDeepStrictEqual(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return (
        keys.length === Object.keys(b).length &&
        keys.every(key => Object.hasOwn(b, key) && isDeepStrictEqual(Reflect.get(a, key), Reflect.get(b, key)))
    );
}

const schema = z.custom<Record<string, unknown>>(object);
type JsonValue = z.infer<ReturnType<typeof z.json>>;
export const envelope = z
    .looseObject({
        annotations: z.looseObject({ audience: z.never().optional() }).optional(),
        // checkBudget has already traversed the JSON value. Avoid a second
        // recursive clone that also drops legal keys such as "__proto__".
        result: z.custom<JsonValue>(value => value !== undefined),
        resultSchema: schema,
        resultType: z.literal('complete').optional(),
        isError: z.boolean().optional(),
        _meta: schema.optional()
    })
    .refine(value => !('content' in value || 'structuredContent' in value));

type Schema = z.infer<typeof schema>;
const string = { type: 'string' };
export type CallToolResult = z.infer<typeof envelope>;

// Generate offline definitions from the SDK content types. No remote loader.
const builtins = {
    image: ImageContentSchema,
    audio: AudioContentSchema,
    'resource-link': ResourceLinkSchema,
    'embedded-resource': EmbeddedResourceSchema
};

// Keep a reference to the validated objects, never a list of paths inferred
// from domain field names. Refs and tuples can reach blocks at any depth.
const blocks = new WeakSet<object>();
const ignoreUntrustedMarker = () => true;
const blockSchema = z.discriminatedUnion('type', [
    TextContentSchema,
    ImageContentSchema,
    AudioContentSchema,
    ResourceLinkSchema,
    EmbeddedResourceSchema
]);
const blockTypes = new Set(['text', 'image', 'audio', 'resource_link', 'resource']);
function object(value: unknown): value is Schema {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function registry(context: 'input' | 'result', maximum: number) {
    let remaining = maximum;
    const regExp = Object.assign(
        (source: string, flags: string) => {
            const expression = new RegExp(source, flags);
            return {
                test(value: string) {
                    remaining -= value.length + 1;
                    if (remaining < 0) throw new ResourceLimitError('pattern input', maximum);
                    return expression.test(value);
                }
            };
        },
        { code: 'RegExp' }
    );
    const ajv = new Ajv2020({
        strict: false,
        strictNumbers: true,
        inlineRefs: 16,
        addUsedSchema: false,
        ownProperties: true,
        validateFormats: false,
        code: { regExp }
    });
    // Only our preloaded definitions can tag an instance as an MCP block.
    // A schema supplied by a peer cannot opt in by copying the keyword.
    const trusted = new WeakSet<object>();
    const validateBlock = (value: unknown) => {
        if (!object(value) || !blockSchema.safeParse(value).success) return false;
        if (context === 'result') blocks.add(value);
        return true;
    };
    ajv.addKeyword({
        keyword: 'mcpContentBlock',
        post: true,
        compile: (_flag: unknown, parent: object) => (trusted.has(parent) ? validateBlock : ignoreUntrustedMarker)
    });
    const content = (type: z.ZodType) => {
        const base = z.toJSONSchema(type, { unrepresentable: 'any', io: 'input' });
        const entry =
            context === 'input'
                ? { ...base, mcpContentBlock: true }
                : { allOf: [base, { properties: { annotations: { properties: { audience: false } } } }], mcpContentBlock: true };
        trusted.add(entry);
        return entry;
    };
    for (const [key, type] of Object.entries(builtins)) ajv.addSchema(content(type), 'urn:mcp:' + key);
    ajv.addSchema(
        { anyOf: [string, content(TextContentSchema), ...Object.keys(builtins).map(key => ({ $ref: 'urn:mcp:' + key }))] },
        'urn:mcp:content-block'
    );
    return {
        ajv,
        reset: () => {
            remaining = maximum;
        }
    };
}

/** Strip MCP metadata for program delivery. The opt-in raw method retains it. */
export function deliver(value: unknown, attachments?: ContentBlock[]): unknown {
    if (Array.isArray(value)) {
        let copy: unknown[] | undefined;
        for (let i = 0; i < value.length; i++) {
            const clean = deliver(value[i], attachments);
            if (clean !== value[i]) (copy ??= [...value])[i] = clean;
        }
        return copy ?? value;
    }
    if (!object(value)) return value;
    if (blocks.has(value)) {
        const parsed = blockSchema.parse(value);
        delete parsed._meta;
        if (parsed.type === 'resource') delete parsed.resource._meta;
        if (
            attachments &&
            (parsed.type === 'image' || parsed.type === 'audio' || parsed.type === 'resource_link' || parsed.type === 'resource')
        ) {
            attachments.push(parsed);
            return { attachment: attachments.length, type: parsed.type };
        }
        const clean = { ...value };
        delete clean._meta;
        if (parsed.type === 'resource') clean.resource = parsed.resource;
        return clean;
    }
    let copy: Schema | undefined;
    for (const key of Object.keys(value)) {
        const clean = deliver(value[key], attachments);
        if (clean !== value[key]) (copy ??= { ...value })[key] = clean;
    }
    return copy ?? value;
}

/** Convert schema-identified media into content blocks. Never open a URI. */
export function chatContent(result: unknown): ContentBlock[] {
    const attachments: ContentBlock[] = [];
    const text = deliver(result, attachments);
    return [{ type: 'text', text: typeof text === 'string' ? text : JSON.stringify(text) }, ...attachments];
}

export function limit(value: number | undefined, fallback: number): number {
    if (value === undefined) return fallback;
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Expected a non-negative safe integer limit');
    return value;
}

function budget(label: string, nodes: number, chars: number) {
    return { label, nodes, chars, count: 0, length: 0 };
}

// Check depth before recursive parsing. Each schema document gets its own
// budget. The response schema shares its budget with metadata and extensions.
function checkBudget(value: unknown, limits: ValidationLimits, envelopeRoot = false): void {
    const depthLimit = limit(limits.maxDepth, 64);
    const schemaBudget = budget('schema or envelope', limit(limits.maxSchemaNodes, 10_000), limit(limits.maxSchemaChars, 4_000_000));
    const resultBudget = budget('result', limit(limits.maxResultNodes, Infinity), limit(limits.maxResultChars, Infinity));
    let mediaBytes = 0;
    const mediaLimit = limit(limits.maxMediaBytes, Infinity);
    function visit(item: unknown, depth: number, current: typeof schemaBudget, keyLength = 0): void {
        if (depth > depthLimit) throw new ResourceLimitError('JSON depth', depthLimit);
        if (++current.count > current.nodes) throw new ResourceLimitError(current.label + ' nodes', current.nodes);
        current.length += keyLength + (typeof item === 'string' ? item.length : 0);
        if (current.length > current.chars) throw new ResourceLimitError(current.label + ' characters', current.chars);
        if (
            current === resultBudget &&
            item !== null &&
            typeof item !== 'string' &&
            typeof item !== 'boolean' &&
            !Number.isFinite(item) &&
            !Array.isArray(item) &&
            !(object(item) && (Object.getPrototypeOf(item) === Object.prototype || Object.getPrototypeOf(item) === null))
        )
            throw new Error('Expected a JSON tool result');
        if (current === resultBudget && object(item) && typeof item.type === 'string' && blockTypes.has(item.type)) {
            if (
                object(item.annotations) &&
                'audience' in item.annotations &&
                blockSchema.safeParse({ ...item, annotations: undefined }).success
            )
                throw new Error('Unexpected audience on MCP content');
            if (
                ('_meta' in item || (item.type === 'resource' && object(item.resource) && '_meta' in item.resource)) &&
                blockSchema.safeParse(item).success
            )
                blocks.add(item);
            const data =
                item.type === 'image' || item.type === 'audio'
                    ? item.data
                    : item.type === 'resource' && object(item.resource)
                      ? item.resource.blob
                      : undefined;
            if (typeof data === 'string' && Number.isFinite(mediaLimit)) {
                mediaBytes += Math.floor(((data.length - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)) * 3) / 4);
                if (mediaBytes > mediaLimit) throw new ResourceLimitError('media bytes', mediaLimit);
            }
        }
        if (!item || typeof item !== 'object') return;
        if (Array.isArray(item)) {
            for (const child of item) visit(child, depth + 1, current);
            return;
        }
        for (const key in item) {
            if (!Object.hasOwn(item, key)) continue;
            const child = (item as Record<string, unknown>)[key];
            if (envelopeRoot && depth === 0 && key === 'result') visit(child, depth + 1, resultBudget);
            else visit(child, depth + 1, current, key.length);
        }
    }
    visit(value, 0, schemaBudget);
}

// Traverse schema positions only. A domain property named "$id", a default
// or an enum value is data and cannot register a schema resource.
const maps = new Set(['$defs', 'definitions', 'properties', 'patternProperties', 'dependentSchemas']);
const arrays = new Set(['allOf', 'oneOf', 'anyOf', 'prefixItems']);
const subs = new Set([
    'not',
    'if',
    'then',
    'else',
    'items',
    'contains',
    'additionalProperties',
    'unevaluatedProperties',
    'unevaluatedItems',
    'propertyNames',
    'contentSchema'
]);
const reserved = new Set([...Object.keys(builtins), 'content-block'].map(name => 'urn:mcp:' + name));

function inspect(doc: Schema, limits: ValidationLimits, ajv?: Ajv2020): Map<string, Schema> {
    const max = limit(limits.maxPatternChars, 1024);
    const ids = new Map<string, Schema>();
    const pattern = (value: string) => {
        if (value.length > max) throw new ResourceLimitError('pattern length', max);
    };
    function visit(node: unknown, base?: string) {
        if (!object(node)) return;
        if (node.$async !== undefined) throw new Error('Asynchronous schemas are unsupported');
        if (
            node.$schema !== undefined &&
            node.$schema !== 'https://json-schema.org/draft/2020-12/schema' &&
            node.$schema !== 'https://json-schema.org/draft/2020-12/schema#'
        )
            throw new Error('Expected JSON Schema 2020-12');
        if (typeof node.$id === 'string') {
            const id = URL.canParse(node.$id, base) ? new URL(node.$id, base).href.replace(/#$/u, '') : node.$id;
            if (reserved.has(id.replace(/^urn:mcp:/iu, 'urn:mcp:')) || ids.has(id)) throw new Error('Conflicting schema identifier');
            ids.set(id, node);
            base = id;
        }
        if (ajv && typeof node.$ref === 'string') {
            const target = ajv.opts.uriResolver.resolve(base ?? '', node.$ref);
            if (!ajv.getSchema(target)) throw new Error('Unresolved schema reference');
        }
        if (typeof node.pattern === 'string') pattern(node.pattern);
        for (const [key, child] of Object.entries(node)) {
            if (maps.has(key) && object(child)) {
                for (const [name, sub] of Object.entries(child)) {
                    if (key === 'patternProperties') pattern(name);
                    visit(sub, base);
                }
            } else if (arrays.has(key) && Array.isArray(child)) for (const sub of child) visit(sub, base);
            else if (subs.has(key)) visit(child, base);
        }
    }
    visit(doc);
    return ids;
}

// No remote loader. Only the tool's own absolute discovery ID can cross
// from the discovery document to the runtime document.
function compile(definition: Schema, advertised?: Schema, context: 'input' | 'result' = 'result', limits: ValidationLimits = {}) {
    if (definition.$ref === '#' || definition.$ref === '' || (definition.$ref === definition.$id && definition.$ref !== undefined))
        throw new Error('Invalid tool value: self reference');
    const { ajv, reset } = registry(context, limit(limits.maxPatternInputChars, 1024 * 1024));
    // Unnamed documents still contain independently identified resources.
    // Reject rebinding an ID even if the affected definition is never reached.
    if (advertised) {
        const pinned = inspect(advertised, limits);
        for (const [id, binding] of inspect(definition, limits)) {
            if (pinned.has(id) && !isDeepStrictEqual(pinned.get(id), binding)) throw new Error('Conflicting schema identifier');
        }
    }
    if (advertised && typeof advertised.$id === 'string' && URL.canParse(advertised.$id)) ajv.addSchema(advertised);
    if (typeof definition.$id === 'string' && definition.$id === advertised?.$id) throw new Error('Conflicting schema identifier');
    ajv.addSchema(definition);
    const validate = ajv.compile(definition);
    // Ajv compiles reachable branches lazily. Check refs in unused $defs,
    // too, without treating example data as schemas.
    inspect(definition, limits, ajv);
    return (value: unknown) => {
        reset();
        if (!validate(value)) throw new Error('Invalid tool value: ' + ajv.errorsText(validate.errors));
    };
}

export function prepareInput(input: Schema, limits: ValidationLimits = {}) {
    checkBudget(input, limits);
    inspect(input, limits);
    if (input.type !== 'object') throw new Error('Expected object inputSchema');
    return compile(input, undefined, 'input', limits);
}

// Narrow a single unambiguous root union. Keep local definitions reachable
// when the selected branch contains a fragment reference.
export function resultSchemaFor(output: Schema, value: unknown, limits: ValidationLimits = {}): Schema {
    const key = Array.isArray(output.oneOf) ? 'oneOf' : 'anyOf';
    const union = output[key];
    // Do not turn narrowing (a SHOULD) into unbounded compilation work.
    // A unique branch of a named schema can be addressed by JSON Pointer.
    if (!Array.isArray(union) || union.length > 64) return output;
    const matches: Schema[] = [];
    for (const [i, branch] of union.entries()) {
        if (!object(branch)) return output;
        const named = typeof output.$id === 'string' && URL.canParse(output.$id);
        const candidate = named
            ? { $ref: String(output.$id).replace(/#$/u, '') + '#/' + key + '/' + i }
            : { ...(output.$defs ? { $defs: output.$defs } : {}), ...branch };
        try {
            compile(candidate, output, 'result', limits)(value);
            if (matches.length > 0) return output;
            matches.push(candidate);
        } catch {
            // A branch with a non-portable document-relative ref cannot
            // safely be detached. The entire union is still checked below.
        }
    }
    return matches.length === 1 ? matches[0]! : output;
}

function prepare(output: Schema, limits: ValidationLimits) {
    const definition = structuredClone(output);
    const validate = compile(definition, undefined, 'result', limits);
    let last: { schema: Schema; check: ReturnType<typeof compile> } | undefined;
    return {
        definition,
        patternBudget: limits.maxPatternInputChars,
        check(value: unknown, runtime: Schema) {
            validate(value);
            if (isDeepStrictEqual(definition, runtime)) return;
            if (!last || !isDeepStrictEqual(last.schema, runtime)) {
                const snapshot = structuredClone(runtime);
                last = { schema: snapshot, check: compile(snapshot, definition, 'result', limits) };
            }
            last.check(value);
        }
    };
}

const validators = new WeakMap<Schema, ReturnType<typeof prepare>>();

function validatorFor(output: Schema, limits: ValidationLimits) {
    checkBudget(output, limits);
    inspect(output, limits);
    const existing = validators.get(output);
    if (existing && existing.patternBudget === limits.maxPatternInputChars && isDeepStrictEqual(existing.definition, output))
        return existing.check;
    schema.parse(output);
    const entry = prepare(output, { ...limits });
    validators.set(output, entry);
    return entry.check;
}

export function prepareResult(output: Schema, limits: ValidationLimits = {}): void {
    validatorFor(output, limits);
}

// Both the producer and consumer use the same validation boundary.
export function parseToolResult(outputSchema: Schema, wire: unknown, limits: ValidationLimits = {}): CallToolResult {
    checkBudget(wire, limits, true);
    const parsed = envelope.parse(wire);
    const { result, resultSchema, isError } = parsed;
    if (isError) {
        if (typeof result !== 'string' || resultSchema.type !== 'string' || Object.keys(resultSchema).length !== 1)
            throw new Error('Malformed tool error');
        return parsed;
    }
    inspect(resultSchema, limits);
    validatorFor(outputSchema, limits)(result, resultSchema);
    return parsed;
}

export function readResult(outputSchema: Schema, wire: unknown, limits?: ValidationLimits) {
    const { result, resultSchema, isError } = parseToolResult(outputSchema, wire, limits);
    if (isError) throw new ToolError(String(result));
    return { result, resultSchema };
}
