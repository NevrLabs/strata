/**
 * C1 fix round 2 (M3, K18): read a request body as a stream with a running
 * byte count, cancelling it as soon as it crosses `maxBytes`. The declared
 * Content-Length refusal stays in the caller; this catches a chunked body that
 * declares nothing (or lies), without buffering past the cap.
 */
export type CappedBody = { text: string } | { error: string; status: 400 | 413 };

export async function readCappedText(request: Request, maxBytes: number, overError: string): Promise<CappedBody> {
  const body = request.body;
  if (!body) return { text: '' };
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { error: overError, status: 413 };
      }
      chunks.push(value);
    }
  } catch {
    return { error: 'expected a JSON body', status: 400 };
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder().decode(merged) };
}
