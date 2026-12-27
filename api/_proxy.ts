import { randomUUID } from 'node:crypto';
import { emitError, emitEvent } from '../channels.ts';

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

export function proxyToGemini(request: Request, upstreamPath: string): Promise<Response> {
  const requestId = randomUUID();
  const url = new URL(request.url);
  const upstreamUrl = `${GEMINI_BASE}${upstreamPath}${url.search}`;

  emitEvent('request:start', {
    requestId,
    method: request.method,
    path: url.pathname + url.search,
  });

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-goog-api-key': process.env.GEMINI_API_KEY ?? '',
  };

  const apiRevision = request.headers.get('api-revision');
  if (apiRevision) headers['Api-Revision'] = apiRevision;

  return request.arrayBuffer().then(
    (body) =>
      fetch(upstreamUrl, {
        method: 'POST',
        headers,
        body: body.byteLength ? body : undefined,
        signal: request.signal,
      }).then(
        (upstream) => {
          const contentType = upstream.headers.get('content-type') ?? '';
          emitEvent('request:upstream', {
            requestId,
            path: url.pathname + url.search,
            status: upstream.status,
            contentType,
          });

          if (!upstream.ok) {
            return upstream.text().then(
              (detail) => {
                emitError({
                  source: 'upstream',
                  requestId,
                  status: upstream.status,
                  message: `Upstream returned ${upstream.status}`,
                  detail: detail.slice(0, 1000),
                });
                return new Response(null, { status: 204 });
              },
              (readErr) => {
                emitError({
                  source: 'upstream',
                  requestId,
                  status: upstream.status,
                  message: readErr instanceof Error ? readErr.message : String(readErr),
                });
                return new Response(null, { status: 204 });
              },
            );
          }

          const outHeaders = new Headers();
          if (contentType) outHeaders.set('Content-Type', contentType);
          if (contentType.includes('text/event-stream')) {
            outHeaders.set('Cache-Control', 'no-cache');
            outHeaders.set('X-Accel-Buffering', 'no');
          }

          emitEvent('request:complete', { requestId, status: upstream.status });
          return new Response(upstream.body, {
            status: upstream.status,
            headers: outHeaders,
          });
        },
        (err) => {
          if (!request.signal.aborted) {
            emitError({
              source: 'upstream',
              requestId,
              message: err instanceof Error ? err.message : String(err),
            });
          } else {
            emitEvent('request:abort', { requestId, path: url.pathname + url.search });
          }
          return new Response(null, { status: 204 });
        },
      ),
    (err) => {
      emitError({
        source: 'stream',
        requestId,
        message: err instanceof Error ? err.message : String(err),
      });
      return new Response(null, { status: 204 });
    },
  );
}
