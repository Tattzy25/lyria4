import { EventEmitter } from 'node:events';

export interface BackendErrorEvent {
  source: 'upstream' | 'stream' | 'express' | 'server' | 'process';
  message: string;
  requestId?: string;
  status?: number;
  detail?: string;
  timestamp: string;
}

export interface BackendEventPayload {
  requestId?: string;
  path?: string;
  method?: string;
  status?: number;
  contentType?: string;
  port?: number;
  mode?: string;
  timestamp: string;
}

export type BackendEventName =
  | 'server:ready'
  | 'request:start'
  | 'request:upstream'
  | 'request:complete'
  | 'request:abort';

/** Dedicated backend channel for errors (kept off the UI). */
export const errorChannel = new EventEmitter();

/** Dedicated backend channel for lifecycle and request event listeners. */
export const eventChannel = new EventEmitter();

export function emitError(
  error: Omit<BackendErrorEvent, 'timestamp'>,
): void {
  const payload: BackendErrorEvent = {
    ...error,
    timestamp: new Date().toISOString(),
  };
  errorChannel.emit('error', payload);
  errorChannel.emit(payload.source, payload);
}

export function onError(
  listener: (event: BackendErrorEvent) => void,
  source?: BackendErrorEvent['source'],
): () => void {
  const channel = source ?? 'error';
  errorChannel.on(channel, listener);
  return () => {
    errorChannel.off(channel, listener);
  };
}

export function emitEvent(
  name: BackendEventName,
  data: Omit<BackendEventPayload, 'timestamp'> = {},
): void {
  const payload: BackendEventPayload = {
    ...data,
    timestamp: new Date().toISOString(),
  };
  eventChannel.emit(name, payload);
  eventChannel.emit('event', { name, ...payload });
}

export function onEvent(
  name: BackendEventName | 'event',
  listener: (payload: BackendEventPayload & { name?: BackendEventName }) => void,
): () => void {
  eventChannel.on(name, listener);
  return () => {
    eventChannel.off(name, listener);
  };
}

// Default backend listeners so errors and events are always observed server-side.
onError((err) => {
  console.error('[beatz:error]', JSON.stringify(err));
});

onEvent('server:ready', (info) => {
  console.log(`[beatz] listening on http://0.0.0.0:${info.port} (${info.mode})`);
});
