import type { ElicitRequest, ElicitResult, JSONRPCMessage, JSONRPCRequest } from '@modelcontextprotocol/core-internal';
import { InMemoryTransport } from '@modelcontextprotocol/core-internal';
import { describe, expect, it, vi } from 'vitest';

import { Client } from '@modelcontextprotocol/client';
import {
    MCP_APP_HTML_MIME_TYPE,
    MCP_APPS_EXTENSION_ID,
    registerAppElicitationApp,
    registerAppElicitationClient,
    validateAppElicitationResult,
    withAppElicitationClientCapabilities,
    type AppElicitationBridgeSession
} from '../src/index';

const MODERN = '2026-07-28';
const RESOURCE_URI = 'ui://portfolio/assign-manager';
const REQUEST = {
    method: 'elicitation/create',
    params: {
        mode: 'form',
        message: 'Choose a manager.',
        requestedSchema: {
            type: 'object',
            properties: {
                confirmed: { type: 'boolean' },
                selectedManagerId: { type: 'string' }
            },
            required: ['confirmed', 'selectedManagerId']
        },
        _meta: { ui: { resourceUri: RESOURCE_URI } }
    }
} satisfies ElicitRequest;

function makeClient(): Client {
    return new Client(
        { name: 'apps-elicitation-test-client', version: '0.1.0' },
        {
            versionNegotiation: { mode: { pin: MODERN } },
            capabilities: withAppElicitationClientCapabilities()
        }
    );
}

class ExtApps175LikeRegistrar {
    readonly delegatedMethods: string[] = [];
    registeredHandler: unknown;
    probeMethod: string | undefined;
    registrationError: Error | undefined;

    assertRequestHandlerCapability(method: string): void {
        this.delegatedMethods.push(method);
        if (method !== 'ping') {
            throw new Error(`No handler for method ${method} registered`);
        }
    }

    setRequestHandler(_schema: unknown, handler: unknown): void {
        this.assertRequestHandlerCapability('elicitation/create');
        this.registeredHandler = handler;
        if (this.probeMethod !== undefined) {
            this.assertRequestHandlerCapability(this.probeMethod);
        }
        if (this.registrationError !== undefined) {
            throw this.registrationError;
        }
    }
}

async function scriptedServer(elicitationRequest: ElicitRequest = REQUEST): Promise<{
    clientTransport: InMemoryTransport;
    toolCalls: JSONRPCRequest[];
}> {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const toolCalls: JSONRPCRequest[] = [];
    serverTransport.onmessage = (message: JSONRPCMessage) => {
        const request = message as JSONRPCRequest;
        if (request.id === undefined) return;
        if (request.method === 'server/discover') {
            void serverTransport.send({
                jsonrpc: '2.0',
                id: request.id,
                result: {
                    resultType: 'complete',
                    supportedVersions: [MODERN],
                    capabilities: {
                        tools: {},
                        extensions: { [MCP_APPS_EXTENSION_ID]: { elicitation: {} } }
                    },
                    _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'csharp-compatible-server', version: '1.0.0' } }
                }
            });
        } else if (request.method === 'tools/call') {
            toolCalls.push(request);
            void serverTransport.send({
                jsonrpc: '2.0',
                id: request.id,
                result:
                    toolCalls.length === 1
                        ? {
                              resultType: 'input_required',
                              inputRequests: { 'manager-assignment': elicitationRequest },
                              requestState: 'assign-manager:v1'
                          }
                        : { resultType: 'complete', content: [{ type: 'text', text: 'assigned' }] }
            } as Parameters<typeof serverTransport.send>[0]);
        }
    };
    await serverTransport.start();
    return { clientTransport, toolCalls };
}

describe('client capability conventions', () => {
    it('merges form and MCP Apps elicitation capabilities', () => {
        expect(withAppElicitationClientCapabilities({ roots: { listChanged: true } })).toEqual({
            roots: { listChanged: true },
            elicitation: { form: {} },
            extensions: {
                [MCP_APPS_EXTENSION_ID]: {
                    mimeTypes: [MCP_APP_HTML_MIME_TYPE],
                    elicitation: {}
                }
            }
        });
    });
});

describe('app-rendered elicitation handler', () => {
    it('drives an app-rendered elicitation through the automatic 2026-07-28 MRTR retry', async () => {
        const { clientTransport, toolCalls } = await scriptedServer();
        const client = makeClient();
        const close = vi.fn();
        const open = vi.fn(
            async (): Promise<AppElicitationBridgeSession> => ({
                getAppCapabilities: () => ({ elicitation: {} }),
                requestElicitation: async () => ({
                    action: 'accept',
                    content: { confirmed: true, selectedManagerId: 'ada' }
                }),
                close
            })
        );
        const renderNative = vi.fn();
        registerAppElicitationClient(client, { appHost: { open }, renderNative });
        await client.connect(clientTransport);

        const result = await client.callTool({ name: 'assign-manager', arguments: {} });

        expect(result.content).toEqual([{ type: 'text', text: 'assigned' }]);
        expect(open).toHaveBeenCalledWith(
            expect.objectContaining({
                client,
                request: REQUEST,
                resourceUri: RESOURCE_URI
            })
        );
        expect(renderNative).not.toHaveBeenCalled();
        expect(close).toHaveBeenCalledOnce();
        expect(toolCalls[1]?.params).toMatchObject({
            inputResponses: {
                'manager-assignment': {
                    action: 'accept',
                    content: { confirmed: true, selectedManagerId: 'ada' }
                }
            },
            requestState: 'assign-manager:v1'
        });

        await client.close();
    });

    it('falls back to the ordinary form renderer when no app hint is present', async () => {
        const request = {
            ...REQUEST,
            params: { ...REQUEST.params, _meta: undefined }
        } satisfies ElicitRequest;
        const { clientTransport } = await scriptedServer(request);
        const client = makeClient();
        const open = vi.fn();
        const renderNative = vi.fn(
            async (): Promise<ElicitResult> => ({
                action: 'accept',
                content: { confirmed: true, selectedManagerId: 'grace' }
            })
        );
        registerAppElicitationClient(client, { appHost: { open }, renderNative });
        await client.connect(clientTransport);

        const result = await client.callTool({ name: 'assign-manager', arguments: {} });

        expect(result.content).toEqual([{ type: 'text', text: 'assigned' }]);
        expect(open).not.toHaveBeenCalled();
        await client.close();
    });

    it('falls back when the bound app does not negotiate elicitation', async () => {
        const { clientTransport } = await scriptedServer();
        const client = makeClient();
        const close = vi.fn();
        const renderNative = vi.fn(
            async (): Promise<ElicitResult> => ({
                action: 'accept',
                content: { confirmed: true, selectedManagerId: 'native' }
            })
        );
        registerAppElicitationClient(client, {
            appHost: {
                open: async () => ({
                    getAppCapabilities: () => ({}),
                    requestElicitation: vi.fn(),
                    close
                })
            },
            renderNative
        });
        await client.connect(clientTransport);

        const result = await client.callTool({ name: 'assign-manager', arguments: {} });

        expect(result.content).toEqual([{ type: 'text', text: 'assigned' }]);
        expect(renderNative).toHaveBeenCalledOnce();
        expect(close).toHaveBeenCalledOnce();
        await client.close();
    });
});

describe('ext-apps 1.7.5 app registration compatibility', () => {
    it('registers elicitation/create and restores an inherited guard', () => {
        const app = new ExtApps175LikeRegistrar();
        const prototypeGuard = ExtApps175LikeRegistrar.prototype.assertRequestHandlerCapability;

        registerAppElicitationApp(app, async () => ({ action: 'decline' }));

        expect(app.registeredHandler).toBeTypeOf('function');
        expect(app.delegatedMethods).toEqual([]);
        expect(Object.hasOwn(app, 'assertRequestHandlerCapability')).toBe(false);
        expect(app.assertRequestHandlerCapability).toBe(prototypeGuard);
        expect(() => app.assertRequestHandlerCapability('elicitation/create')).toThrow(
            'No handler for method elicitation/create registered'
        );
    });

    it('continues to delegate unrelated methods while registration is scoped', () => {
        const app = new ExtApps175LikeRegistrar();
        app.probeMethod = 'tools/list';

        expect(() => registerAppElicitationApp(app, async () => ({ action: 'decline' }))).toThrow(
            'No handler for method tools/list registered'
        );
        expect(app.delegatedMethods).toEqual(['tools/list']);
        expect(Object.hasOwn(app, 'assertRequestHandlerCapability')).toBe(false);
    });

    it('restores an own guard descriptor when registration throws', () => {
        const app = new ExtApps175LikeRegistrar();
        const ownGuard = vi.fn<(method: string) => void>();
        Object.defineProperty(app, 'assertRequestHandlerCapability', {
            configurable: true,
            enumerable: true,
            writable: false,
            value: ownGuard
        });
        app.registrationError = new Error('registration failed');
        const originalDescriptor = Object.getOwnPropertyDescriptor(app, 'assertRequestHandlerCapability');

        expect(() => registerAppElicitationApp(app, async () => ({ action: 'decline' }))).toThrow('registration failed');

        expect(ownGuard).not.toHaveBeenCalled();
        expect(Object.getOwnPropertyDescriptor(app, 'assertRequestHandlerCapability')).toEqual(originalDescriptor);
        expect(app.assertRequestHandlerCapability).toBe(ownGuard);
    });
});

describe('result validation', () => {
    it('rejects accepted content that does not match requestedSchema', async () => {
        await expect(
            validateAppElicitationResult(
                { action: 'accept', content: { confirmed: 'yes', selectedManagerId: 42 } },
                REQUEST.params.requestedSchema
            )
        ).rejects.toThrow('does not match requestedSchema');
    });
});
