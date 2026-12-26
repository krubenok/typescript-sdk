import { ResourceLimitError } from '@modelcontextprotocol/core-internal';
import { expect, it } from 'vitest';
import { readResponseText, limitEvents } from '../../src/client/responseLimit';

async function readJsonResponse(response: Response, limit = 1024): Promise<unknown> {
    return JSON.parse(await readResponseText(response, limit));
}

it('counts streamed UTF-8 bytes before parsing and cancels oversized bodies', async () => {
    const bytes = new TextEncoder().encode('"🍎"');
    let cancelled = false;
    function response() {
        return new Response(
            new ReadableStream({
                start(controller) {
                    controller.enqueue(bytes.slice(0, 2));
                    controller.enqueue(bytes.slice(2));
                },
                cancel() {
                    cancelled = true;
                }
            })
        );
    }
    await expect(readJsonResponse(response(), bytes.length - 1)).rejects.toBeInstanceOf(ResourceLimitError);
    expect(cancelled).toBe(true);
    const stream = new ReadableStream({
        start(controller) {
            controller.enqueue(bytes.slice(0, 2));
            controller.enqueue(bytes.slice(2));
            controller.close();
        }
    });
    await expect(readJsonResponse(new Response(stream), bytes.length)).resolves.toBe('🍎');
    await expect(readJsonResponse(new Response('{'))).rejects.toBeInstanceOf(SyntaxError);
});

it.each(['\n', '\r', '\r\n'])('bounds SSE events independently for %j including split separators', async newline => {
    const event = 'data: a' + newline + newline;
    function stream(message: string) {
        return new ReadableStream<Uint8Array>({
            start(controller) {
                for (const byte of new TextEncoder().encode(message)) controller.enqueue(Uint8Array.of(byte));
                controller.close();
            }
        });
    }
    await expect(new Response(limitEvents(stream(event + event), event.length)).text()).resolves.toBe(event + event);
    await expect(new Response(limitEvents(stream(event), event.length - 1)).text()).rejects.toBeInstanceOf(ResourceLimitError);
});
