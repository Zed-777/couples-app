// Copied from job-tracker/functions/lib/public-config.js: refuse anything but a public anon / publishable key.
export class PublicConfigError extends Error {}

export function readPublicConfig(env) {
  const supabaseUrl = env.SUPABASE_URL || "";
  const supabaseKey = env.SUPABASE_KEY || "";

  if (supabaseKey.startsWith("sb_secret_")) {
    throw new PublicConfigError("SUPABASE_KEY must be a public anon or publishable key.");
  }

  if (supabaseKey && !supabaseKey.startsWith("sb_publishable_")) {
    const parts = supabaseKey.split(".");
    if (parts.length !== 3 || !parts[1]) {
      throw new PublicConfigError("SUPABASE_KEY must be a public anon or publishable key.");
    }

    let claims;
    try {
      const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      claims = JSON.parse(atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, "=")));
    } catch {
      throw new PublicConfigError("SUPABASE_KEY must be a valid public anon key.");
    }
    if (claims?.role !== "anon") {
      throw new PublicConfigError("SUPABASE_KEY must be a public anon or publishable key.");
    }
  }

  if (supabaseKey.startsWith("sb_publishable_") && supabaseKey.length === "sb_publishable_".length) {
    throw new PublicConfigError("SUPABASE_KEY must be a valid publishable key.");
  }

  return { SUPABASE_URL: supabaseUrl, SUPABASE_KEY: supabaseKey };
}

export function publicConfigErrorResponse(error) {
  if (!(error instanceof PublicConfigError)) return null;
  return new Response(JSON.stringify({ error: error.message }), {
    status: 500,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}
