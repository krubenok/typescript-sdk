import type {
    CallToolResult,
    InputRequiredResult,
    Result,
    ServerContext,
    StandardSchemaWithJSON,
    Tool,
    ValidationLimits
} from '@modelcontextprotocol/core-internal';
import { loadTypedResults, ProtocolError, ProtocolErrorCode, ResourceLimitError } from '@modelcontextprotocol/core-internal';

import type { Server } from './server';

export { TYPED_TOOL_REVISION as typedRevision } from '@modelcontextprotocol/core-internal';

/** Raw JSON Schema registration for a dynamic tool or an existing tool catalog. */
export type TypedToolOptions = Pick<Tool, 'inputSchema' | 'title' | 'description' | 'annotations' | 'icons' | '_meta'> & {
    outputSchema: Record<string, unknown>;
    legacyContent?: (value: unknown) => CallToolResult['content'];
};

/** The SDK infers the runtime schema for fixed types and unambiguous unions. */
export type TypedToolReply =
    | { result: unknown; resultSchema?: Record<string, unknown>; _meta?: CallToolResult['_meta'] }
    | InputRequiredResult;
export type TypedToolHandler = (args: Record<string, unknown>, ctx: ServerContext) => TypedToolReply | Promise<TypedToolReply>;

export const typedOutputSchemas = new WeakMap<Server, (name: string) => Record<string, unknown> | undefined>();

// Reuse normal registration, argument checking and legacy projection. Defer
// compilation until a tool is used, especially for per-request HTTP factories.
export function typedSchema<T>(
    schema: Record<string, unknown>,
    role: 'input' | 'output',
    limits?: ValidationLimits
): StandardSchemaWithJSON<T, T> {
    let validate: ((value: unknown) => void) | undefined;
    return {
        '~standard': {
            version: 1,
            vendor: 'mcp',
            jsonSchema: { input: () => schema, output: () => schema },
            async validate(value) {
                const { prepareInput, readResult } = await loadTypedResults();
                validate ??=
                    role === 'input'
                        ? prepareInput(schema, limits)
                        : data => readResult(schema, { result: data, resultSchema: schema }, limits);
                try {
                    validate(value);
                    return { value: value as T };
                } catch (error) {
                    if (error instanceof ResourceLimitError) throw error;
                    return { issues: [{ message: role === 'input' ? 'Tool arguments rejected' : 'Invalid tool output' }] };
                }
            }
        }
    };
}

export async function typedResult(
    value: CallToolResult,
    schema: Record<string, unknown>,
    runtime: unknown,
    limits?: ValidationLimits
): Promise<Result> {
    const meta = value._meta === undefined ? {} : { _meta: value._meta };
    if (value.isError) {
        const message = value.content.find(block => block.type === 'text')?.text ?? 'Tool execution failed';
        return { ...meta, isError: true, result: message, resultSchema: { type: 'string' } };
    }
    const { parseToolResult, resultSchemaFor } = await loadTypedResults();
    try {
        const result = value.structuredContent;
        const resultSchema = structuredClone(runtime === undefined ? resultSchemaFor(schema, result, limits) : runtime);
        // Check the actual wire value too. Standard Schema transformations
        // and user-supplied runtime schemas cannot bypass the JSON contract.
        return parseToolResult(schema, { ...meta, result, resultSchema }, limits);
    } catch (error) {
        throw new ProtocolError(
            ProtocolErrorCode.InternalError,
            error instanceof ResourceLimitError ? 'Server resource limit exceeded' : 'Invalid server result'
        );
    }
}
