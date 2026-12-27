import { proxyToGemini } from '../_proxy.ts';

export const maxDuration = 300;

export function POST(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const target = url.pathname.replace(/^\/api\/models\//, '');
  return proxyToGemini(request, `/models/${target}`);
}
