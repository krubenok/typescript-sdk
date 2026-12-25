import { callValue, httpClient } from './client';
import { ToolError } from './contract';

const request = httpClient(process.argv[2]!);
const outcomes: Record<string, unknown> = {};
for (const name of ['log', 'valid', 'advertised', 'runtime', 'unresolved', 'shadow', 'failure']) {
    try {
        outcomes[name] = await callValue(request, name);
    } catch (error) {
        outcomes[name] = error instanceof ToolError ? 'tool-error' : 'rejected';
    }
}
await callValue(request, 'report', outcomes);
