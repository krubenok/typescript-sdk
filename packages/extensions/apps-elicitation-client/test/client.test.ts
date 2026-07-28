import type { ElicitRequest, ElicitResult, JSONRPCMessage, JSONRPCRequest } from '@modelcontextprotocol/core-internal';
import { InMemoryTransport } from '@modelcontextprotocol/core-internal';
import { describe, expect, it, vi } from 'vitest';

import { Client } from '@modelcontextprotocol/client';
import {
    hasReceivedAppInitialized,
    MCP_APP_HTML_MIME_TYPE,
    MCP_APPS_ELICITATION_PROTOTYPE_EXTENSION_ID,
    MCP_APPS_EXTENSION_ID,
    onAppInitialized,
    preserveAppElicitationCapability,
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

function withUnvalidatedCapabilities(capabilities: unknown): ReturnType<typeof withAppElicitationClientCapabilities> {
    const helper = withAppElicitationClientCapabilities as (input: unknown) => ReturnType<typeof withAppElicitationClientCapabilities>;
    return helper(capabilities);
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

interface RequestSchemaLike {
    parse(value: unknown): unknown;
}

class ExtApps175LikeBridge {
    _initializedReceived?: unknown = false;
    registeredInitializeHandler: ((request: unknown) => unknown) | undefined;
    registeredSchema: RequestSchemaLike | undefined;
    initializeReceiver: unknown;
    initializeRequest: unknown;
    readonly listeners = new Set<() => void>();
    readonly removedListeners: (() => void)[] = [];

    _baseReplaceRequestHandler(schema: RequestSchemaLike, handler: (request: unknown) => unknown): void {
        this.registeredSchema = schema;
        this.registeredInitializeHandler = handler;
    }

    _oninitialize(request: unknown): { negotiated: true } {
        this.initializeReceiver = this;
        this.initializeRequest = request;
        return { negotiated: true };
    }

    addEventListener(event: 'initialized', handler: () => void): void {
        if (event === 'initialized') this.listeners.add(handler);
    }

    removeEventListener(event: 'initialized', handler: () => void): void {
        if (event !== 'initialized') return;
        this.removedListeners.push(handler);
        this.listeners.delete(handler);
    }

    emitInitialized(): void {
        this._initializedReceived = true;
        for (const listener of [...this.listeners]) listener();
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
    it('emits the exact canonical and prototype capabilities for a fresh client', () => {
        expect(withAppElicitationClientCapabilities()).toEqual({
            elicitation: { form: {} },
            extensions: {
                [MCP_APPS_EXTENSION_ID]: {
                    mimeTypes: [MCP_APP_HTML_MIME_TYPE],
                    elicitation: {}
                },
                [MCP_APPS_ELICITATION_PROTOTYPE_EXTENSION_ID]: {
                    requires: [MCP_APPS_EXTENSION_ID]
                }
            }
        });
    });

    it('preserves unrelated settings and merges arrays without duplicates', () => {
        expect(
            withAppElicitationClientCapabilities({
                roots: { listChanged: true },
                elicitation: { form: { custom: true }, url: {} },
                extensions: {
                    'example.other': { enabled: true },
                    [MCP_APPS_EXTENSION_ID]: {
                        customUiSetting: 'preserved',
                        mimeTypes: ['application/example', MCP_APP_HTML_MIME_TYPE, 'application/example'],
                        elicitation: { customElicitationSetting: true }
                    },
                    [MCP_APPS_ELICITATION_PROTOTYPE_EXTENSION_ID]: {
                        customPrototypeSetting: 'preserved',
                        requires: ['example.other', MCP_APPS_EXTENSION_ID, 'example.other']
                    }
                }
            })
        ).toEqual({
            roots: { listChanged: true },
            elicitation: { form: { custom: true }, url: {} },
            extensions: {
                'example.other': { enabled: true },
                [MCP_APPS_EXTENSION_ID]: {
                    customUiSetting: 'preserved',
                    mimeTypes: ['application/example', MCP_APP_HTML_MIME_TYPE],
                    elicitation: { customElicitationSetting: true }
                },
                [MCP_APPS_ELICITATION_PROTOTYPE_EXTENSION_ID]: {
                    customPrototypeSetting: 'preserved',
                    requires: ['example.other', MCP_APPS_EXTENSION_ID]
                }
            }
        });
    });

    it('deduplicates the exact MCP Apps MIME type case-insensitively', () => {
        const capabilities = withAppElicitationClientCapabilities({
            extensions: {
                [MCP_APPS_EXTENSION_ID]: {
                    mimeTypes: ['TEXT/HTML;PROFILE=MCP-APP', MCP_APP_HTML_MIME_TYPE]
                }
            }
        });

        expect(capabilities.extensions?.[MCP_APPS_EXTENSION_ID]).toEqual({
            mimeTypes: [MCP_APP_HTML_MIME_TYPE],
            elicitation: {}
        });
    });

    it('replaces malformed extension settings without disturbing other extensions', () => {
        const capabilities = withUnvalidatedCapabilities({
            extensions: {
                'example.other': { value: 42 },
                [MCP_APPS_EXTENSION_ID]: 'malformed',
                [MCP_APPS_ELICITATION_PROTOTYPE_EXTENSION_ID]: ['malformed']
            }
        });

        expect(capabilities.extensions).toEqual({
            'example.other': { value: 42 },
            [MCP_APPS_EXTENSION_ID]: {
                mimeTypes: [MCP_APP_HTML_MIME_TYPE],
                elicitation: {}
            },
            [MCP_APPS_ELICITATION_PROTOTYPE_EXTENSION_ID]: {
                requires: [MCP_APPS_EXTENSION_ID]
            }
        });
    });

    it('is idempotent', () => {
        const once = withAppElicitationClientCapabilities({
            extensions: {
                [MCP_APPS_EXTENSION_ID]: { mimeTypes: ['application/example'] },
                [MCP_APPS_ELICITATION_PROTOTYPE_EXTENSION_ID]: { requires: ['example.other'] }
            }
        });

        expect(withAppElicitationClientCapabilities(once)).toEqual(once);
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

describe('ext-apps 1.7.5 host initialization compatibility', () => {
    it('strips unknown envelope fields, preserves nested future fields, and delegates to the original receiver', async () => {
        const bridge = new ExtApps175LikeBridge();
        preserveAppElicitationCapability(bridge);
        const request = {
            method: 'ui/initialize',
            params: {
                protocolVersion: '2025-06-18',
                appInfo: { name: 'elicitation-app', version: '1.0.0', futureInfo: 'preserved' },
                appCapabilities: {
                    elicitation: { futureSetting: 'preserved' },
                    futureCapability: { enabled: true }
                },
                futureParam: ['preserved']
            },
            futureRequestField: { preserved: true }
        };

        const parsed = bridge.registeredSchema?.parse(request);
        const result = await bridge.registeredInitializeHandler?.(parsed);
        const expected = {
            method: request.method,
            params: request.params
        };

        expect(parsed).toEqual(expected);
        expect(bridge.initializeRequest).toEqual(expected);
        expect(bridge.initializeReceiver).toBe(bridge);
        expect(result).toEqual({ negotiated: true });
        expect(() => bridge.registeredSchema?.parse({ ...request, method: 'ui/not-initialize' })).toThrow();
    });

    it('fails clearly when the private structural seam is unavailable', () => {
        expect(() => preserveAppElicitationCapability({})).toThrow(TypeError);
        expect(() =>
            preserveAppElicitationCapability({
                _baseReplaceRequestHandler: vi.fn()
            })
        ).toThrow('_baseReplaceRequestHandler() and _oninitialize()');
    });
});

describe('ext-apps 1.7.5 initialization readiness compatibility', () => {
    it('uses the initialized event when the private readiness flag is absent', () => {
        const bridge = new ExtApps175LikeBridge();
        delete bridge._initializedReceived;
        const callback = vi.fn();

        expect(hasReceivedAppInitialized(bridge)).toBe(false);
        onAppInitialized(bridge, callback);
        expect(callback).not.toHaveBeenCalled();

        bridge.emitInitialized();
        bridge.emitInitialized();

        expect(callback).toHaveBeenCalledOnce();
        expect(bridge.listeners.size).toBe(0);
    });

    it('waits for a slow initialized event and invokes the callback once', () => {
        const bridge = new ExtApps175LikeBridge();
        const callback = vi.fn();

        onAppInitialized(bridge, callback);
        expect(callback).not.toHaveBeenCalled();

        bridge.emitInitialized();
        bridge.emitInitialized();

        expect(callback).toHaveBeenCalledOnce();
        expect(bridge.listeners.size).toBe(0);
    });

    it('observes an already initialized fast bridge', () => {
        const bridge = new ExtApps175LikeBridge();
        bridge._initializedReceived = true;
        const callback = vi.fn();

        onAppInitialized(bridge, callback);

        expect(callback).toHaveBeenCalledOnce();
        expect(bridge.removedListeners).toHaveLength(1);
    });

    it('invokes the callback exactly once when an event follows a fast true flag', () => {
        const bridge = new ExtApps175LikeBridge();
        bridge._initializedReceived = true;
        const callback = vi.fn();

        onAppInitialized(bridge, callback);
        bridge.emitInitialized();

        expect(callback).toHaveBeenCalledOnce();
    });

    it('returns cleanup that detaches before initialization', () => {
        const bridge = new ExtApps175LikeBridge();
        const callback = vi.fn();

        const cleanup = onAppInitialized(bridge, callback);
        cleanup();
        cleanup();
        bridge.emitInitialized();

        expect(callback).not.toHaveBeenCalled();
        expect(bridge.removedListeners).toHaveLength(1);
    });

    it('returns true only for the actual true readiness flag', () => {
        const bridge = new ExtApps175LikeBridge();
        expect(hasReceivedAppInitialized(bridge)).toBe(false);
        bridge._initializedReceived = 'true';
        expect(hasReceivedAppInitialized(bridge)).toBe(false);
        bridge._initializedReceived = true;
        expect(hasReceivedAppInitialized(bridge)).toBe(true);
    });

    it('fails clearly when event subscription support is unavailable', () => {
        expect(() => onAppInitialized({}, vi.fn())).toThrow('addEventListener()');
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
