import { assetPath, redirectTarget } from '../src/site/routes';
import type { DriveAuthEnv } from './drive-auth';

export async function serveSite(request: Request, assets: DriveAuthEnv['ASSETS']) {
  const url = new URL(request.url);
  const redirect = redirectTarget(url);
  if (redirect) return Response.redirect(redirect, 308);

  const path = assetPath(url);
  const resource = new URL(url);
  resource.pathname = path ?? '/404';
  resource.search = '';
  const response = await assets.fetch(new Request(resource, request));
  if (
    path &&
    response.status !== 404 &&
    !response.headers.get('content-type')?.includes('text/html')
  )
    return response;

  // Keep the static document's ETag. Prevent automatic analytics injection
  // into the workbench, manual and other pages, including error responses.
  const missing = !path || response.status === 404;
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'public, max-age=0, must-revalidate, no-transform');
  if (missing) headers.set('X-Robots-Tag', 'noindex');
  return new Response(request.method === 'HEAD' ? null : response.body, {
    status: missing ? 404 : response.status,
    headers,
  });
}
