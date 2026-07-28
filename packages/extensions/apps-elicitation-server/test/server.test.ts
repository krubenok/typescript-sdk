import type { ClientCapabilities } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';

import {
    appElicitationInputRequired,
    appElicitationRequest,
    effectiveClientCapabilities,
    getAppElicitationResourceUri,
    MCP_APP_HTML_MIME_TYPE,
    MCP_APPS_EXTENSION_ID,
    supportsAppRenderedElicitation,
    withAppElicitationServerCapabilities,
    withAppElicitationUi
} from '../src/index';

const APP_CAPABILITIES = {
    elicitation: { form: {} },
    extensions: {
        [MCP_APPS_EXTENSION_ID]: {
            mimeTypes: [MCP_APP_HTML_MIME_TYPE],
            elicitation: {}
        }
    }
} satisfies ClientCapabilities;

const FORM = {
    message: 'Choose a manager.',
    requestedSchema: {
        type: 'object' as const,
        properties: {
            confirmed: { type: 'boolean' as const },
            selectedManagerId: { type: 'string' as const }
        },
        required: ['confirmed', 'selectedManagerId']
    }
};

describe('server capability conventions', () => {
    it('requires form elicitation, MCP Apps HTML, and nested elicitation support', () => {
        expect(supportsAppRenderedElicitation(APP_CAPABILITIES)).toBe(true);
        expect(supportsAppRenderedElicitation({ ...APP_CAPABILITIES, elicitation: undefined })).toBe(false);
        expect(supportsAppRenderedElicitation({ ...APP_CAPABILITIES, elicitation: {} })).toBe(false);
        expect(
            supportsAppRenderedElicitation({
                ...APP_CAPABILITIES,
                extensions: { [MCP_APPS_EXTENSION_ID]: { mimeTypes: [MCP_APP_HTML_MIME_TYPE] } }
            })
        ).toBe(false);
        expect(
            supportsAppRenderedElicitation({
                ...APP_CAPABILITIES,
                extensions: {
                    [MCP_APPS_EXTENSION_ID]: { mimeTypes: ['text/html'], elicitation: {} }
                }
            })
        ).toBe(false);
    });

    it('merges the server declaration without replacing other extension settings', () => {
        expect(
            withAppElicitationServerCapabilities({
                tools: {},
                extensions: { [MCP_APPS_EXTENSION_ID]: { mimeTypes: [MCP_APP_HTML_MIME_TYPE], theme: 'dark' } }
            })
        ).toEqual({
            tools: {},
            extensions: {
                [MCP_APPS_EXTENSION_ID]: {
                    mimeTypes: [MCP_APP_HTML_MIME_TYPE],
                    theme: 'dark',
                    elicitation: {}
                }
            }
        });
    });
});

describe('request and MRTR wire shapes', () => {
    it('adds the resource binding only for clients that negotiated the complete feature', () => {
        const enhanced = withAppElicitationUi(FORM, APP_CAPABILITIES, 'ui://portfolio/assign-manager');
        expect(enhanced).toMatchObject({
            ...FORM,
            _meta: { ui: { resourceUri: 'ui://portfolio/assign-manager' } }
        });
        expect(getAppElicitationResourceUri(enhanced)).toBe('ui://portfolio/assign-manager');

        expect(withAppElicitationUi(FORM, { elicitation: { form: {} } }, 'ui://portfolio/assign-manager')).toEqual(FORM);
    });

    it('preserves the complete requestedSchema in enhanced and fallback requests', () => {
        const enhanced = appElicitationRequest(FORM, APP_CAPABILITIES, 'ui://portfolio/assign-manager');
        const fallback = appElicitationRequest(FORM, { elicitation: { form: {} } }, 'ui://portfolio/assign-manager');

        expect(enhanced.method).toBe('elicitation/create');
        expect(enhanced.params).toMatchObject({ requestedSchema: FORM.requestedSchema });
        expect(fallback).toEqual({ method: 'elicitation/create', params: FORM });
    });

    it('builds the core 2026-07-28 input_required result and opaque retry state', () => {
        expect(
            appElicitationInputRequired({
                inputKey: 'manager-assignment',
                params: FORM,
                clientCapabilities: APP_CAPABILITIES,
                resourceUri: 'ui://portfolio/assign-manager',
                requestState: 'assign-manager:v1'
            })
        ).toEqual({
            resultType: 'input_required',
            inputRequests: {
                'manager-assignment': {
                    method: 'elicitation/create',
                    params: {
                        ...FORM,
                        _meta: { ui: { resourceUri: 'ui://portfolio/assign-manager' } }
                    }
                }
            },
            requestState: 'assign-manager:v1'
        });
    });

    it('rejects non-ui resource URIs', () => {
        expect(() => withAppElicitationUi(FORM, APP_CAPABILITIES, 'https://example.com/app')).toThrow('must use the ui:// URI scheme');
    });
});

describe('effective client capabilities', () => {
    it('prefers the request-scoped 2026 envelope and falls back to the legacy session', () => {
        const legacy = { elicitation: { form: {} } } satisfies ClientCapabilities;
        const server = { getClientCapabilities: () => legacy };
        const context = {
            mcpReq: {
                envelope: { 'io.modelcontextprotocol/clientCapabilities': APP_CAPABILITIES }
            }
        };
        expect(effectiveClientCapabilities(server, context as never)).toBe(APP_CAPABILITIES);
        expect(effectiveClientCapabilities(server, { mcpReq: {} } as never)).toBe(legacy);
    });
});
