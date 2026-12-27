import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { emitError, emitEvent } from './channels.ts';

const rootDir = dirname(fileURLToPath(import.meta.url));
const distDir = resolve(rootDir, 'dist');
const isProd = process.env.NODE_ENV === 'production';
const port = Number(process.env.PORT) || 3000;
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

process.on('uncaughtException', (err) => {
  emitError({ source: 'process', message: err.message, detail: err.stack });
});

process.on('unhandledRejection', (reason) => {
  const message = reason instanceof Error ? reason.message : String(reason);
  const detail = reason instanceof Error ? reason.stack : undefined;
  emitError({ source: 'process', message, detail });
});

function forwardToGemini(req: Request, res: Response, upstreamUrl: string): void {
  const requestId = randomUUID();
  const ac = new AbortController();

  emitEvent('request:start', {
    requestId,
    method: req.method,
    path: req.originalUrl,
  });

  res.on('close', () => {
    if (!res.writableEnded) {
      ac.abort();
      emitEvent('request:abort', { requestId, path: req.originalUrl });
    }
  });

  const body = Buffer.isBuffer(req.body) ? new Uint8Array(req.body) : undefined;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-goog-api-key': process.env.GEMINI_API_KEY ?? '',
  };

  if (req.headers['api-revision']) {
    headers['Api-Revision'] = String(req.headers['api-revision']);
  }

  fetch(upstreamUrl, {
    method: 'POST',
    headers,
    body,
    signal: ac.signal,
  }).then(
    (upstream) => {
      const contentType = upstream.headers.get('content-type') ?? '';
      emitEvent('request:upstream', {
        requestId,
        path: req.originalUrl,
        status: upstream.status,
        contentType,
      });

      if (!upstream.ok) {
        upstream.text().then(
          (detail) => {
            emitError({
              source: 'upstream',
              requestId,
              status: upstream.status,
              message: `Upstream returned ${upstream.status}`,
              detail: detail.slice(0, 1000),
            });
          },
          (readErr) => {
            emitError({
              source: 'upstream',
              requestId,
              status: upstream.status,
              message: readErr instanceof Error ? readErr.message : String(readErr),
            });
          },
        );
        if (!res.headersSent) res.status(204).end();
        return;
      }

      res.status(upstream.status);
      if (contentType) res.setHeader('Content-Type', contentType);
      if (contentType.includes('text/event-stream')) {
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('X-Accel-Buffering', 'no');
      }

      if (!upstream.body) {
        res.end();
        emitEvent('request:complete', { requestId, status: upstream.status });
        return;
      }

      const stream = Readable.fromWeb(
        upstream.body as Parameters<typeof Readable.fromWeb>[0],
      );

      stream.on('error', (err) => {
        if (!ac.signal.aborted) {
          emitError({ source: 'stream', requestId, message: err.message });
        }
        if (!res.writableEnded) res.end();
      });

      stream.on('end', () => {
        emitEvent('request:complete', { requestId, status: upstream.status });
      });

      stream.pipe(res);
    },
    (err) => {
      if (!ac.signal.aborted) {
        emitError({
          source: 'upstream',
          requestId,
          message: err instanceof Error ? err.message : String(err),
        });
      }
      if (!res.headersSent) res.status(204).end();
      else if (!res.writableEnded) res.end();
    },
  );
}

async function start(): Promise<void> {
  const app = express();
  const rawJson = express.raw({ type: '*/*', limit: '50mb' });

  app.post('/api/models/:target', rawJson, (req, res) => {
    const queryIndex = req.originalUrl.indexOf('?');
    const query = queryIndex >= 0 ? req.originalUrl.slice(queryIndex) : '';
    const upstreamUrl = `${GEMINI_BASE}/models/${req.params.target}${query}`;
    forwardToGemini(req, res, upstreamUrl);
  });

  app.post('/api/interactions', rawJson, (req, res) => {
    const queryIndex = req.originalUrl.indexOf('?');
    const query = queryIndex >= 0 ? req.originalUrl.slice(queryIndex) : '';
    const upstreamUrl = `${GEMINI_BASE}/interactions${query}`;
    forwardToGemini(req, res, upstreamUrl);
  });

  if (isProd) {
    app.use(express.static(distDir));
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'mpa',
    });
    app.use(vite.middlewares);
  }

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    emitError({ source: 'express', message: err.message, detail: err.stack });
    if (!res.headersSent) res.status(204).end();
  });

  const server = app.listen(port, '0.0.0.0', () => {
    emitEvent('server:ready', {
      port,
      mode: isProd ? 'production' : 'development',
    });
  });

  server.requestTimeout = 360_000;
  server.headersTimeout = 365_000;
  server.keepAliveTimeout = 65_000;

  server.on('error', (err) => {
    emitError({ source: 'server', message: err.message, detail: err.stack });
  });
}

start();
