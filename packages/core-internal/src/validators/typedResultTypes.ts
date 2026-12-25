import { brandedHasInstance, stampErrorBrands } from '../errors/crossBundleBrand';

abstract class TypedResultError extends Error {
    static override [Symbol.hasInstance](value: unknown): boolean {
        return brandedHasInstance(this, value);
    }

    static isInstance<T extends abstract new (...args: never[]) => unknown>(this: T, value: unknown): value is InstanceType<T> {
        if (typeof this !== 'function') throw new TypeError('Call isInstance on the error class');
        return brandedHasInstance(this, value);
    }

    constructor(message: string) {
        super(message);
        stampErrorBrands(this, new.target);
    }
}

export class ToolError extends TypedResultError {
    static {
        Object.defineProperty(this, 'mcpBrand', { value: 'mcp.ToolError' });
    }

    override name = 'ToolError';
}

export class ResourceLimitError extends TypedResultError {
    static {
        Object.defineProperty(this, 'mcpBrand', { value: 'mcp.ResourceLimitError' });
    }

    override name = 'ResourceLimitError';
    constructor(limit: string, maximum: number) {
        super(`Local resource limit exceeded: ${limit} (${maximum})`);
    }
}

export interface ValidationLimits {
    maxDepth?: number;
    maxSchemaNodes?: number;
    maxSchemaChars?: number;
    /** Maximum pattern or patternProperties expression length. Defaults to 1024. */
    maxPatternChars?: number;
    /** Cumulative characters tested by regular expressions per validation (default 1 MiB). */
    maxPatternInputChars?: number;
    /** Optional aggregate decoded image/audio/blob budget per value. */
    maxMediaBytes?: number;
    // Optional application policy. The result is independent of the schema budget.
    maxResultNodes?: number;
    maxResultChars?: number;
}

export type { CallToolResult as TypedToolResult } from './typedResults';

// Avoid loading the JSON Schema compiler on released-only connections.
export function loadTypedResults() {
    return import('./typedResults');
}
