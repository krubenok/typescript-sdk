import { isDeepStrictEqual } from 'node:util';

import { z } from 'zod/v4';

import type { ValidationLimits } from './contract';
import { discoveryTool, prepareResult, readJsonResponse, readResult, revision } from './contract';

type Params = Record<string, unknown>;
type Request = (method: string, params: Params) => Promise<unknown>;
const page = z.object({ tools: z.array(discoveryTool), nextCursor: z.string().optional() });
const paused = z.object({
    resultType: z.literal('input_required'),
    requestState: z.string().optional(),
    inputRequests: z.record(z.string(), z.unknown()).optional()
});

// Only retain the last definition on this transport. Discovery still runs on every call.
const previous = new WeakMap<Request, { name: string; schema: Params }>();

// Bind the transport to a single server, authorization context and revision.
// Fetch fresh definitions for each call so later calls observe listing changes.
export async function callRaw(
    request: Request,
    name: string,
    args: Params = {},
    answer?: (requests: Params) => Promise<Params>,
    limits?: ValidationLimits
) {
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
        if (seen.size >= 128) throw new Error('Discovery page limit exceeded');
        const listing = page.parse(await request('tools/list', cursor ? { cursor } : {}));
        const tool = listing.tools.find(t => t.name === name);
        if (tool) {
            const last = previous.get(request);
            const snapshot =
                last?.name === name && isDeepStrictEqual(last.schema, tool.outputSchema) ? last.schema : structuredClone(tool.outputSchema);
            prepareResult(snapshot, limits);
            previous.set(request, { name, schema: snapshot });
            const params = { name, arguments: args };
            let wire = await request('tools/call', params);
            for (let round = 0; round <= 32; round++) {
                const next = paused.safeParse(wire);
                if (!next.success) return readResult(snapshot, wire, limits);
                const { inputRequests, requestState } = next.data;
                if (round === 32) break;
                if (!answer || (!inputRequests && !requestState)) throw new Error('Missing continuation input');
                wire = await request('tools/call', { ...params, requestState, inputResponses: await answer(inputRequests ?? {}) });
            }
            throw new Error('Too many input rounds');
        }
        cursor = listing.nextCursor;
        if (cursor && seen.has(cursor)) throw new Error('Repeated discovery cursor');
        if (cursor) seen.add(cursor);
    } while (cursor);
    throw new Error('Tool absent from discovery');
}

export async function callValue(request: Request, name: string, args: Params = {}, limits?: ValidationLimits) {
    const { result } = await callRaw(request, name, args, undefined, limits);
    return result;
}

export function httpClient(url: string, options: { maxResponseBytes?: number } = {}): Request {
    let sequence = 0;
    return async (method, params) => {
        const id = ++sequence;
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json, text/event-stream',
                'MCP-Protocol-Version': revision,
                'Mcp-Method': method,
                ...(typeof params.name === 'string' ? { 'Mcp-Name': params.name } : {})
            },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id,
                method,
                params: {
                    ...params,
                    _meta: {
                        'io.modelcontextprotocol/protocolVersion': revision,
                        'io.modelcontextprotocol/clientCapabilities': {},
                        'io.modelcontextprotocol/clientInfo': { name: 'typed-results', version: '1' }
                    }
                }
            })
        });
        const reply = z
            .object({
                jsonrpc: z.literal('2.0'),
                id: z.literal(id),
                result: z.unknown(),
                error: z.object({ message: z.string() }).optional()
            })
            .parse(await readJsonResponse(response, options.maxResponseBytes));
        if (reply.error || !response.ok) throw new Error(reply.error?.message ?? 'Protocol failure');
        return reply.result;
    };
}
