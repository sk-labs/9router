import { handleVideoGet } from "@/sse/handlers/videoGeneration.js";

export async function OPTIONS() {
  return new Response(null, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "*",
    },
  });
}

/**
 * GET /v1/videos/{request_id}/content - download the finished mp4.
 * The bytes live behind the provider connection's own credential (e.g. a
 * gemini-web2api-go server), so 9Router proxies them: clients authenticate
 * with their single 9Router API key and pin the creating account via
 * `x-connection-id`, exactly like the status poll.
 */
export async function GET(request, { params }) {
  const { id } = await params;
  return await handleVideoGet(request, id, true);
}
