/**
 * Cloudflare Pages Function: GET /api/env
 *
 * Serves the public runtime config as `window.__ENV`.
 *
 * Only values that are safe for every visitor to see belong here. SUPABASE_KEY must be
 * the public anon / publishable key; a service-role or secret key is refused (HTTP 500)
 * instead of being sent to browsers. The response is never cached, so a rotated key
 * takes effect immediately. Same checks as job-tracker's functions/lib/public-config.js.
 */
import { publicConfigErrorResponse, readPublicConfig } from "../lib/public-config.js";

export async function onRequest({ env }) {
  let configuration;
  try {
    configuration = readPublicConfig(env);
  } catch (error) {
    const response = publicConfigErrorResponse(error);
    if (response) return response;
    throw error;
  }

  // JSON.stringify produces a correctly escaped JavaScript literal.
  return new Response(`window.__ENV = ${JSON.stringify(configuration)};`, {
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}
