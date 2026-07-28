import type {
    Client,
    ClientCapabilities,
    ElicitRequest,
    ElicitRequestFormParams,
    ElicitResult,
    JSONObject
} from '@modelcontextprotocol/client';
import { fromJsonSchema } from '@modelcontextprotocol/client';
import { ElicitRequestSchema, ElicitResultSchema } from '@modelcontextprotocol/core';
import { z } from 'zod/v4';

/** Existing MCP Apps extension identifier extended by SEP-3118. */
export const MCP_APPS_EXTENSION_ID = 'io.modelcontextprotocol/ui';

/** Temporary prototype extension identifier used by the public C# preview package. */
export const MCP_APPS_ELICITATION_PROTOTYPE_EXTENSION_ID = 'io.modelcontextprotocol/ui-elicitation';

/** Standard MCP Apps HTML resource MIME type. */
export const MCP_APP_HTML_MIME_TYPE = 'text/html;profile=mcp-app';

export interface McpAppsElicitationSettings {
    mimeTypes?: string[];
    elicitation?: JSONObject;
    [key: string]: unknown;
}

export interface AppElicitationUiMetadata {
    resourceUri: string;
    [key: string]: unknown;
}

export type AppElicitationFormParams = ElicitRequestFormParams & {
    _meta?: {
        ui?: AppElicitationUiMetadata;
        [key: string]: unknown;
    };
};

export interface AppElicitationBridgeCapabilities {
    elicitation?: Record<string, never>;
    [key: string]: unknown;
}

/**
 * One app instance explicitly bound to an originating client connection,
 * elicitation request, and resource URI.
 */
export interface AppElicitationBridgeSession {
    getAppCapabilities(): AppElicitationBridgeCapabilities | undefined;
    requestElicitation(request: ElicitRequest, signal: AbortSignal): Promise<ElicitResult>;
    close(): void | Promise<void>;
}

export interface OpenAppElicitationOptions {
    client: Client;
    request: ElicitRequest;
    resourceUri: string;
    signal: AbortSignal;
}

/**
 * Host seam responsible for loading or selecting the resource-bound app.
 * Implementations must not return an unrelated currently active bridge.
 */
export interface AppElicitationHost {
    open(options: OpenAppElicitationOptions): Promise<AppElicitationBridgeSession>;
}

export interface AppElicitationClientOptions {
    appHost: AppElicitationHost;
    renderNative(request: ElicitRequest, signal: AbortSignal): Promise<ElicitResult>;
    onAppError?(error: unknown, request: ElicitRequest): void;
}

export type AppElicitationAppHandler = (request: ElicitRequest, signal: AbortSignal) => ElicitResult | Promise<ElicitResult>;

interface AppRequestHandlerRegistrar {
    setRequestHandler(
        schema: typeof ElicitRequestSchema,
        handler: (request: ElicitRequest, context: AppRequestHandlerContext) => ElicitResult | Promise<ElicitResult>
    ): void;
    assertRequestHandlerCapability?: (method: string) => void;
}

interface AppRequestHandlerContext {
    signal?: AbortSignal;
    mcpReq?: { signal: AbortSignal };
}

const APP_INITIALIZE_METHOD = 'ui/initialize';
const ELICITATION_CREATE_METHOD = 'elicitation/create';

const AppElicitationInitializeRequestSchema = z
    .object({
        method: z.literal(APP_INITIALIZE_METHOD),
        params: z
            .object({
                appInfo: z
                    .object({
                        name: z.string(),
                        version: z.string()
                    })
                    .passthrough(),
                appCapabilities: z.object({}).passthrough(),
                protocolVersion: z.string()
            })
            .passthrough()
    })
    .passthrough();

type AppElicitationInitializeRequest = z.infer<typeof AppElicitationInitializeRequestSchema>;

interface ExtApps175InitializeBridge {
    _baseReplaceRequestHandler?: (
        schema: typeof AppElicitationInitializeRequestSchema,
        handler: (request: AppElicitationInitializeRequest, context: unknown) => unknown
    ) => void;
    _oninitialize?: (request: AppElicitationInitializeRequest) => unknown;
}

interface ExtApps175ReadyBridge {
    _initializedReceived?: unknown;
    addEventListener?: (event: 'initialized', handler: () => void) => void;
    removeEventListener?: (event: 'initialized', handler: () => void) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function mergeUniqueString(
    current: unknown,
    required: string,
    normalize: (value: string) => string = value => value,
    canonicalizeRequired = false
): string[] {
    const values = Array.isArray(current) ? current.filter((value): value is string => typeof value === 'string') : [];
    const seen = new Set<string>();
    const requiredKey = normalize(required);
    const merged: string[] = [];
    for (const value of values) {
        const key = normalize(value);
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(canonicalizeRequired && key === requiredKey ? required : value);
    }
    if (!seen.has(requiredKey)) merged.push(required);
    return merged;
}

function registerAppElicitationRequestHandler(registrar: AppRequestHandlerRegistrar, register: () => void): void {
    const guard = registrar.assertRequestHandlerCapability;
    if (typeof guard !== 'function') {
        register();
        return;
    }

    const guardKey = 'assertRequestHandlerCapability';
    const ownDescriptor = Object.getOwnPropertyDescriptor(registrar, guardKey);
    if (
        (ownDescriptor === undefined && !Object.isExtensible(registrar)) ||
        (ownDescriptor?.configurable === false && (!('value' in ownDescriptor) || ownDescriptor.writable !== true))
    ) {
        register();
        return;
    }

    const wrappedGuard = function (this: AppRequestHandlerRegistrar, method: string): void {
        if (method === ELICITATION_CREATE_METHOD) return;
        guard.call(this, method);
    };
    const wrappedDescriptor: PropertyDescriptor =
        ownDescriptor?.configurable === false
            ? { ...ownDescriptor, value: wrappedGuard }
            : {
                  configurable: true,
                  enumerable: ownDescriptor?.enumerable ?? false,
                  writable: true,
                  value: wrappedGuard
              };

    Object.defineProperty(registrar, guardKey, wrappedDescriptor);
    try {
        register();
    } finally {
        if (ownDescriptor === undefined) {
            delete registrar.assertRequestHandlerCapability;
        } else {
            Object.defineProperty(registrar, guardKey, ownDescriptor);
        }
    }
}

/**
 * Adds the SEP-3118 candidate capabilities plus the temporary public C# preview
 * compatibility gate while preserving unrelated settings.
 */
export function withAppElicitationClientCapabilities(capabilities: ClientCapabilities = {}): ClientCapabilities {
    const elicitation = { ...capabilities.elicitation, form: capabilities.elicitation?.form ?? {} };
    const extensions = { ...capabilities.extensions };

    const currentApps = extensions[MCP_APPS_EXTENSION_ID];
    const apps = isRecord(currentApps) ? { ...currentApps } : {};
    apps.mimeTypes = mergeUniqueString(apps.mimeTypes, MCP_APP_HTML_MIME_TYPE, value => value.toLowerCase(), true);
    apps.elicitation = isRecord(apps.elicitation) ? apps.elicitation : {};
    extensions[MCP_APPS_EXTENSION_ID] = apps as JSONObject;

    const currentPrototype = extensions[MCP_APPS_ELICITATION_PROTOTYPE_EXTENSION_ID];
    const prototype = isRecord(currentPrototype) ? { ...currentPrototype } : {};
    prototype.requires = mergeUniqueString(prototype.requires, MCP_APPS_EXTENSION_ID);
    extensions[MCP_APPS_ELICITATION_PROTOTYPE_EXTENSION_ID] = prototype as JSONObject;

    return { ...capabilities, elicitation, extensions };
}

/**
 * Replaces the ext-apps 1.7.5 `ui/initialize` schema with a passthrough schema
 * so experimental and future app capabilities reach its original handler.
 *
 * Call this once after constructing an `AppBridge` and before `connect()`.
 * The replacement remains installed for the lifetime of that bridge.
 */
export function preserveAppElicitationCapability(bridge: object): void {
    const candidate = bridge as ExtApps175InitializeBridge;
    const replaceHandler = candidate._baseReplaceRequestHandler;
    const initialize = candidate._oninitialize;
    if (typeof replaceHandler !== 'function' || typeof initialize !== 'function') {
        throw new TypeError(
            'MCP Apps bridge must provide ext-apps 1.7.5 structural seams _baseReplaceRequestHandler() and _oninitialize()'
        );
    }

    replaceHandler.call(bridge, AppElicitationInitializeRequestSchema, (request: AppElicitationInitializeRequest): unknown =>
        initialize.call(bridge, request)
    );
}

/**
 * Returns whether ext-apps has received `ui/notifications/initialized`.
 *
 * Check only after `connect()` starts because ext-apps resets this flag at the
 * beginning of each connection.
 */
export function hasReceivedAppInitialized(bridge: object): boolean {
    const initialized = (bridge as ExtApps175ReadyBridge)._initializedReceived;
    if (typeof initialized !== 'boolean') {
        throw new TypeError('MCP Apps bridge must provide the ext-apps 1.7.5 structural flag _initializedReceived');
    }
    return initialized;
}

/**
 * Observes ext-apps initialization without losing a fast notification between
 * listener registration and the readiness check.
 *
 * Call after `connect()` starts. The callback runs at most once. The returned
 * function detaches the listener when ext-apps exposes `removeEventListener()`.
 */
export function onAppInitialized(bridge: object, callback: () => void): () => void {
    const candidate = bridge as ExtApps175ReadyBridge;
    const addEventListener = candidate.addEventListener;
    const removeEventListener = candidate.removeEventListener;
    if (typeof addEventListener !== 'function') {
        throw new TypeError('MCP Apps bridge must provide addEventListener() for the initialized event');
    }

    let attached = false;
    let notified = false;
    const detach = (): void => {
        if (!attached) return;
        attached = false;
        if (typeof removeEventListener === 'function') {
            removeEventListener.call(bridge, 'initialized', listener);
        }
    };
    const listener = (): void => {
        if (notified) return;
        notified = true;
        detach();
        callback();
    };

    addEventListener.call(bridge, 'initialized', listener);
    attached = true;
    if (notified) detach();
    try {
        if (hasReceivedAppInitialized(bridge)) listener();
    } catch (error) {
        detach();
        throw error;
    }
    return detach;
}

/** Reads a valid `ui://` resource binding from an app-rendered form elicitation. */
export function getAppElicitationResourceUri(params: ElicitRequestFormParams): string | undefined {
    const ui = (params as AppElicitationFormParams)._meta?.ui;
    if (!isRecord(ui) || typeof ui.resourceUri !== 'string') return undefined;
    try {
        const uri = new URL(ui.resourceUri);
        return uri.protocol.toLowerCase() === 'ui:' ? ui.resourceUri : undefined;
    } catch {
        return undefined;
    }
}

/** Validates both the core result shape and accepted content against the original requested schema. */
export async function validateAppElicitationResult(
    result: unknown,
    requestedSchema: ElicitRequestFormParams['requestedSchema']
): Promise<ElicitResult> {
    const parsed = ElicitResultSchema.safeParse(result);
    if (!parsed.success) throw new TypeError(`Invalid elicitation result: ${parsed.error.message}`);
    if (parsed.data.action !== 'accept') return parsed.data;
    if (!isRecord(parsed.data.content)) throw new TypeError('Accepted form elicitation results must include object content');

    const schema = fromJsonSchema(requestedSchema);
    const validation = await schema['~standard'].validate(parsed.data.content);
    if (validation.issues !== undefined) {
        throw new TypeError(
            `Elicitation content does not match requestedSchema: ${validation.issues.map(issue => issue.message).join('; ')}`
        );
    }
    return parsed.data;
}

function supportsBridgeElicitation(session: AppElicitationBridgeSession): boolean {
    const capabilities = session.getAppCapabilities();
    return capabilities !== undefined && Object.hasOwn(capabilities, 'elicitation') && isRecord(capabilities.elicitation);
}

async function renderNative(options: AppElicitationClientOptions, request: ElicitRequest, signal: AbortSignal): Promise<ElicitResult> {
    const result = await options.renderNative(request, signal);
    if (request.params.mode === 'url') return ElicitResultSchema.parse(result);
    return validateAppElicitationResult(result, request.params.requestedSchema);
}

/**
 * Registers the standard `elicitation/create` handler used by direct legacy
 * requests and by the 2.0 client's automatic MRTR driver.
 */
export function registerAppElicitationClient(client: Client, options: AppElicitationClientOptions): void {
    client.setRequestHandler('elicitation/create', async (request, context) => {
        const signal = context.mcpReq.signal;
        if (request.params.mode === 'url') return renderNative(options, request, signal);

        const resourceUri = getAppElicitationResourceUri(request.params);
        if (resourceUri === undefined) return renderNative(options, request, signal);

        let session: AppElicitationBridgeSession | undefined;
        try {
            session = await options.appHost.open({ client, request, resourceUri, signal });
            if (!supportsBridgeElicitation(session)) {
                throw new TypeError('The bound MCP App did not negotiate appCapabilities.elicitation');
            }
            const result = await session.requestElicitation(request, signal);
            return await validateAppElicitationResult(result, request.params.requestedSchema);
        } catch (error) {
            if (signal.aborted) throw signal.reason;
            options.onAppError?.(error, request);
            return renderNative(options, request, signal);
        } finally {
            try {
                await session?.close();
            } catch (error) {
                options.onAppError?.(error, request);
            }
        }
    });
}

/**
 * Registers an app-side handler for the unchanged `elicitation/create`
 * request forwarded over an MCP Apps bridge.
 *
 * This deliberately accepts the structural registrar implemented by the MCP
 * Apps `App` class so the prototype does not bind to its current v1 SDK peer.
 *
 * `@modelcontextprotocol/ext-apps@1.7.5` rejects this method in its inherited
 * registration guard. The guard is wrapped only for this synchronous
 * registration and restored immediately afterward. Remove the compatibility
 * wrapper once the minimum supported ext-apps release accepts
 * `elicitation/create`.
 */
export function registerAppElicitationApp(app: object, handler: AppElicitationAppHandler): void {
    const registrar = app as AppRequestHandlerRegistrar;
    if (typeof registrar.setRequestHandler !== 'function') {
        throw new TypeError('MCP App instance must provide setRequestHandler()');
    }
    registerAppElicitationRequestHandler(registrar, () => {
        registrar.setRequestHandler(ElicitRequestSchema, async (request, context) => {
            const signal = context.mcpReq?.signal ?? context.signal ?? new AbortController().signal;
            const result = await handler(request, signal);
            if (request.params.mode === 'url') return ElicitResultSchema.parse(result);
            return validateAppElicitationResult(result, request.params.requestedSchema);
        });
    });
}

interface ExtAppsBridgeLike {
    getAppCapabilities(): AppElicitationBridgeCapabilities | undefined;
    request(request: ElicitRequest, resultSchema: typeof ElicitResultSchema, options?: { signal?: AbortSignal }): Promise<ElicitResult>;
    close?(): void | Promise<void>;
}

/**
 * Adapts the public `AppBridge` surface from `@modelcontextprotocol/ext-apps`
 * without taking a runtime dependency on its current v1 SDK peer.
 */
export function adaptExtAppsBridge(bridge: object): AppElicitationBridgeSession {
    const candidate = bridge as ExtAppsBridgeLike;
    if (typeof candidate.getAppCapabilities !== 'function' || typeof candidate.request !== 'function') {
        throw new TypeError('MCP Apps bridge must provide getAppCapabilities() and request()');
    }
    return {
        getAppCapabilities: () => candidate.getAppCapabilities(),
        requestElicitation: (request, signal) => candidate.request(request, ElicitResultSchema, { signal }),
        close: () => candidate.close?.()
    };
}
