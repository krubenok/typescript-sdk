import type { CallToolResult, Result } from '@modelcontextprotocol/core-internal';
import { ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/core-internal';
import { z } from 'zod/v4';

import type { Server } from './server';

// Experimental, never inferred from a date or from the presence of outputSchema.
export { TYPED_TOOL_REVISION as typedRevision } from '@modelcontextprotocol/core-internal';

type Schema = Record<string, unknown>;
export const typedOutputSchemas = new WeakMap<Server, (name: string) => Schema | undefined>();

const jsonValue = z.json();

// Only completed results reach this point. McpServer already validated the native
// value with the registered Standard Schema. Repeat that schema for fixed results.
export function typedResult(value: CallToolResult, schema: Schema): Result {
    const meta = value._meta === undefined ? {} : { _meta: value._meta };
    if (value.isError) {
        const message = value.content.find(block => block.type === 'text')?.text ?? 'Tool execution failed';
        return { ...meta, isError: true, result: message, resultSchema: { type: 'string' } };
    }
    const parsed = jsonValue.safeParse(value.structuredContent);
    if (!parsed.success) throw new ProtocolError(ProtocolErrorCode.InternalError, 'Expected a JSON tool result');
    return { ...meta, result: parsed.data, resultSchema: schema };
}
