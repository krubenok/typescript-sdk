import { ResourceLimitError } from '@modelcontextprotocol/core-internal';

// Fetch exposes decompressed bytes. Count those before decoding UTF-8 or
// parsing JSON, including for chunked responses with no Content-Length.
export async function readResponseText(response: Response, maximum: number): Promise<string> {
    if (!response.body) return '';
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    let text = '';
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > maximum) {
                void reader.cancel().catch(() => {});
                throw new ResourceLimitError('response bytes', maximum);
            }
            text += decoder.decode(value, { stream: true });
        }
    } finally {
        reader.releaseLock();
    }
    return text + decoder.decode();
}

// SSE streams can outlive any single request. Bound each complete event,
// including field names, comments and framing. A blank line delimits events.
// CR, LF and CRLF are all valid, including CRLF split between chunks.
export function limitEvents(stream: ReadableStream<Uint8Array>, maximum: number): ReadableStream<Uint8Array> {
    let bytes = 0;
    let atStart = true;
    let cr = false;
    let ended = false;
    return stream.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
                for (const byte of chunk) {
                    // CRLF is one line ending but both bytes belong to the
                    // same event, even if the LF starts the next chunk.
                    const paired = cr && byte === 10;
                    if (ended && !paired) bytes = 0;
                    cr = byte === 13;
                    if (++bytes > maximum) throw new ResourceLimitError('SSE event bytes', maximum);
                    if (paired) continue;
                    const newline = cr || byte === 10;
                    ended = atStart && newline;
                    atStart = newline;
                }
                controller.enqueue(chunk);
            }
        })
    );
}
