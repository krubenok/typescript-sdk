import { SdkError, SdkErrorCode } from '../../errors/sdkErrors';
import type { Result } from '../../types/types';
import type { WireCodec } from '../codec';
import { buildSchemas2026 } from '../rev2026-07-28/buildSchemas';
import { rev2026Codec } from '../rev2026-07-28/codec';

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Only discovery and terminal tool results change. The client checks both schemas against the pinned definition.
export const rev2027Codec: WireCodec = {
    ...rev2026Codec,
    decodeResult(method, raw) {
        if (
            method === 'tools/list' &&
            isPlainObject(raw) &&
            Array.isArray(raw.tools) &&
            raw.tools.some(tool => !isPlainObject(tool) || !isPlainObject(tool.outputSchema))
        ) {
            return {
                kind: 'invalid',
                error: new SdkError(SdkErrorCode.InvalidResult, 'Missing or invalid SEP-3676 outputSchema', { method })
            };
        }
        if (method !== 'tools/call' || !isPlainObject(raw)) return rev2026Codec.decodeResult(method, raw);
        if (
            raw.resultType === 'input_required' &&
            !['content', 'structuredContent', 'result', 'resultSchema', 'isError'].some(key => key in raw)
        )
            return rev2026Codec.decodeResult(method, raw);
        if (
            raw.resultType !== 'complete' ||
            !buildSchemas2026().ResultSchema.safeParse(raw).success ||
            !Object.hasOwn(raw, 'result') ||
            !isPlainObject(raw.resultSchema) ||
            'content' in raw ||
            'structuredContent' in raw
        ) {
            return { kind: 'invalid', error: new SdkError(SdkErrorCode.InvalidResult, 'Invalid SEP-3676 result', { method }) };
        }
        // Keep the discriminator for the host. The program API unwraps just the value.
        return { kind: 'complete', result: raw as Result };
    }
};
