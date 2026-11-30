import { gzipSync } from 'node:zlib';
import type { FastifyReply } from 'fastify';

/**
 * P4: JSON bodies at or above this size are gzipped when the client advertises gzip support.
 * Smaller bodies go out uncompressed because the compression overhead outweighs the savings.
 */
const MIN_GZIP_BODY_BYTES = 4096;

const JSON_CONTENT_TYPE = 'application/json; charset=utf-8';

/**
 * P4: send a JSON payload with transparent gzip when the request advertises
 * `accept-encoding: gzip` and the serialized body is at least 4KB.
 *
 * Deliberately dependency-free (`zlib.gzipSync` only): the two large read-only responses
 * (`/api/semantics/context`, `/api/diagnostics`) otherwise ship megabytes of topic-index JSON.
 * When compression does not apply the payload is sent as a plain JSON string, byte-identical
 * to what `reply.send(payload)` produced before.
 */
export function sendMaybeGzipJson(reply: FastifyReply, payload: unknown): void {
  const raw = JSON.stringify(payload);
  reply.header('Content-Type', JSON_CONTENT_TYPE);

  const acceptEncoding = reply.request.headers['accept-encoding'];
  const acceptsGzip =
    typeof acceptEncoding === 'string' && acceptEncoding.toLowerCase().includes('gzip');
  if (acceptsGzip && Buffer.byteLength(raw, 'utf8') >= MIN_GZIP_BODY_BYTES) {
    reply
      .header('Content-Encoding', 'gzip')
      .header('Vary', 'Accept-Encoding')
      .send(gzipSync(Buffer.from(raw, 'utf8')));
    return;
  }
  reply.send(raw);
}
