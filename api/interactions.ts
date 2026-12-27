import { proxyToGemini } from './_proxy.ts';

export const maxDuration = 300;

export function POST(request: Request): Promise<Response> {
  return proxyToGemini(request, '/interactions');
}
