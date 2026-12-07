// Cloudflare Pages Function for /api/*: hands every API request (including the
// WebSocket upgrade) to the geo-cup-api Worker through a service binding, so the
// whole app lives on the Pages domain with no CORS.

interface Env {
  API: Fetcher;
}

export const onRequest: PagesFunction<Env> = ({ request, env }) => env.API.fetch(request);
