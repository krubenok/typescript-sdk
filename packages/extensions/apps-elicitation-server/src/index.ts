import type {
    ClientCapabilities,
    ElicitRequest,
    ElicitRequestFormParams,
    InputRequiredResult,
    Server,
    ServerCapabilities,
    ServerContext
} from '@modelcontextprotocol/server';
import { CLIENT_CAPABILITIES_META_KEY, inputRequired } from '@modelcontextprotocol/server';

/** Existing MCP Apps extension identifier extended by SEP-3118. */
export const MCP_APPS_EXTENSION_ID = 'io.modelcontextprotocol/ui';

/** Standard MCP Apps HTML resource MIME type. */
export const MCP_APP_HTML_MIME_TYPE = 'text/html;profile=mcp-app';

/** Metadata key inherited from MCP Apps. */
export const MCP_APPS_UI_META_KEY = 'ui';

export interface McpAppsElicitationSettings {
    mimeTypes?: string[];
    elicitation?: Record<string, never>;
    [key: string]: unknown;
}

export interface AppElicitationUiMetadata {
    resourceUri: string;
    [key: string]: unknown;
}

export type AppElicitationFormParams = ElicitRequestFormParams & {
    _meta?: {
        ui?: Partial<AppElicitationUiMetadata>;
        [key: string]: unknown;
    };
};

export interface AppElicitationInputRequiredOptions {
    inputKey: string;
    params: ElicitRequestFormParams;
    clientCapabilities: ClientCapabilities | undefined;
    resourceUri: string;
    requestState?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function supportsFormElicitation(capabilities: ClientCapabilities | undefined): boolean {
    return capabilities?.elicitation?.form !== undefined;
}

function getMcpAppsSettings(capabilities: ClientCapabilities | undefined): McpAppsElicitationSettings | undefined {
    const value = capabilities?.extensions?.[MCP_APPS_EXTENSION_ID];
    return isRecord(value) ? (value as McpAppsElicitationSettings) : undefined;
}

/**
 * Whether a client negotiated every SEP-3118 prerequisite: form elicitation,
 * MCP Apps HTML, and the nested MCP Apps elicitation capability.
 */
export function supportsAppRenderedElicitation(capabilities: ClientCapabilities | undefined): boolean {
    const apps = getMcpAppsSettings(capabilities);
    return (
        supportsFormElicitation(capabilities) &&
        apps !== undefined &&
        Array.isArray(apps.mimeTypes) &&
        apps.mimeTypes.some(value => value.toLowerCase() === MCP_APP_HTML_MIME_TYPE) &&
        Object.hasOwn(apps, 'elicitation') &&
        isRecord(apps.elicitation)
    );
}

/** Adds the server-side MCP Apps elicitation extension declaration without replacing existing settings. */
export function withAppElicitationServerCapabilities(capabilities: ServerCapabilities = {}): ServerCapabilities {
    const extensions = { ...capabilities.extensions };
    const current = extensions[MCP_APPS_EXTENSION_ID];
    const apps = isRecord(current) ? { ...current } : {};
    apps.elicitation = isRecord(apps.elicitation) ? apps.elicitation : {};
    extensions[MCP_APPS_EXTENSION_ID] = apps;
    return { ...capabilities, extensions };
}

/**
 * Resolves effective client capabilities with the same precedence as the
 * 2026-07-28 specification: request-scoped envelope first, legacy session second.
 */
export function effectiveClientCapabilities(
    server: Pick<Server, 'getClientCapabilities'>,
    context: Pick<ServerContext, 'mcpReq'>
): ClientCapabilities | undefined {
    const requestScoped = context.mcpReq.envelope?.[CLIENT_CAPABILITIES_META_KEY];
    return requestScoped ?? server.getClientCapabilities();
}

function assertAppResourceUri(resourceUri: string): void {
    let uri: URL;
    try {
        uri = new URL(resourceUri);
    } catch {
        throw new TypeError('MCP App elicitation resources must be absolute ui:// URIs');
    }
    if (uri.protocol.toLowerCase() !== 'ui:') {
        throw new TypeError('MCP App elicitation resources must use the ui:// URI scheme');
    }
}

function withoutResourceHint(params: AppElicitationFormParams): AppElicitationFormParams {
    const meta = params._meta;
    if (!isRecord(meta?.ui) || !Object.hasOwn(meta.ui, 'resourceUri')) return params;
    const remainingUi = { ...meta.ui };
    delete remainingUi.resourceUri;
    const nextMeta = { ...meta };
    if (Object.keys(remainingUi).length === 0) {
        delete nextMeta.ui;
    } else {
        nextMeta.ui = remainingUi;
    }
    return Object.keys(nextMeta).length === 0 ? { ...params, _meta: undefined } : { ...params, _meta: nextMeta };
}

/**
 * Adds `_meta.ui.resourceUri` only when the requesting client negotiated
 * SEP-3118. The returned fallback always retains the complete form schema.
 */
export function withAppElicitationUi(
    params: ElicitRequestFormParams,
    clientCapabilities: ClientCapabilities | undefined,
    resourceUri: string
): AppElicitationFormParams {
    assertAppResourceUri(resourceUri);
    const fallback = withoutResourceHint(params as AppElicitationFormParams);
    if (!supportsAppRenderedElicitation(clientCapabilities)) return fallback;
    return {
        ...fallback,
        _meta: {
            ...fallback._meta,
            ui: {
                ...(isRecord(fallback._meta?.ui) ? fallback._meta.ui : {}),
                resourceUri
            }
        }
    };
}

/** Builds the standard `elicitation/create` request used by both MRTR and legacy stateful flows. */
export function appElicitationRequest(
    params: ElicitRequestFormParams,
    clientCapabilities: ClientCapabilities | undefined,
    resourceUri: string
): ElicitRequest {
    return {
        method: 'elicitation/create',
        params: withAppElicitationUi(params, clientCapabilities, resourceUri)
    };
}

/**
 * Builds a stateless MRTR result containing the app-enhanced request or its
 * ordinary form fallback. The retry wire shape remains entirely core MCP.
 */
export function appElicitationInputRequired(options: AppElicitationInputRequiredOptions): InputRequiredResult {
    if (options.inputKey.trim().length === 0) throw new TypeError('inputKey must not be empty');
    return inputRequired({
        inputRequests: {
            [options.inputKey]: appElicitationRequest(options.params, options.clientCapabilities, options.resourceUri)
        },
        ...(options.requestState !== undefined && { requestState: options.requestState })
    });
}

/** Reads a valid app resource hint from form elicitation params. */
export function getAppElicitationResourceUri(params: ElicitRequestFormParams): string | undefined {
    const ui = (params as AppElicitationFormParams)._meta?.ui;
    if (!isRecord(ui) || typeof ui.resourceUri !== 'string') return undefined;
    try {
        assertAppResourceUri(ui.resourceUri);
        return ui.resourceUri;
    } catch {
        return undefined;
    }
}
