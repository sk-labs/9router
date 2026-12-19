// Gemini Web video jobs — gemini-web2api-go implements the OpenAI/Sora
// shape on the connection's own host:
//   POST {host}/v1/videos                 create (prompt, size, input_reference)
//   GET  {host}/v1/videos/{id}            poll
//   GET  {host}/v1/videos/{id}/content    download mp4 (auth required)
//   POST {host}/v1/videos/{id}/extend     extend a previous job
// 9Router actions map generations/edits -> create (edits carry the start
// frame as input_reference) and extensions -> extend (the parent job id
// travels in the body as request_id/video_id/id). Video generation needs
// a paid Google account cookie in the server's pool; upstream quota and
// auth errors pass through with their real status (429 video_quota_exhausted).
import { resolveGeminiWebHost } from "../../config/providers.js";

function headers(token) {
  return {
    Accept: "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

function parseBody(rawBody) {
  if (!rawBody) return {};
  const text = typeof rawBody === "string" ? rawBody : Buffer.from(rawBody).toString("utf8");
  return JSON.parse(text);
}

function inputReference(body) {
  const ref = body.input_reference ?? body.image ?? body.image_url
    ?? (Array.isArray(body.images) ? body.images[0] : undefined)
    ?? (Array.isArray(body.image_urls) ? body.image_urls[0] : undefined);
  return ref || undefined;
}

export default {
  buildRequest({ action, requestId, rawBody, contentType, credentials, token, content }) {
    const base = `${resolveGeminiWebHost(credentials)}/v1/videos`;

    if (requestId) {
      return {
        method: "GET",
        url: `${base}/${encodeURIComponent(requestId)}${content ? "/content" : ""}`,
        headers: headers(token),
      };
    }

    if (contentType && !contentType.includes("application/json")) {
      return { error: "Gemini Web video requires an application/json body (pass the start frame as input_reference data URL or https URL)" };
    }

    let body;
    try {
      body = parseBody(rawBody);
    } catch {
      return { error: "invalid JSON body" };
    }
    if (!body.prompt) return { error: "video request requires a prompt" };

    if (action === "extensions") {
      const parentId = body.request_id || body.video_id || body.id;
      if (!parentId) {
        return { error: "Gemini Web video extension requires the parent job id as request_id (returned by the create call)" };
      }
      return {
        method: "POST",
        url: `${base}/${encodeURIComponent(parentId)}/extend`,
        headers: { ...headers(token), "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: body.prompt }),
      };
    }

    // generations / edits
    const upstreamBody = {
      model: "gemini-video",
      prompt: body.prompt,
    };
    if (body.size) upstreamBody.size = body.size;
    if (body.aspect_ratio) upstreamBody.aspect_ratio = body.aspect_ratio;
    const ref = inputReference(body);
    if (ref) upstreamBody.input_reference = ref;

    return {
      method: "POST",
      url: base,
      headers: { ...headers(token), "Content-Type": "application/json" },
      body: JSON.stringify(upstreamBody),
    };
  },

  // Upstream job view: { id, object, model, status, created_at, prompt, size, error? }
  // The mp4 itself sits behind auth at /content, so point clients at the
  // 9Router download route (single 9Router API key + x-connection-id)
  // instead of leaking the gemini-web2api-go host/key to them.
  transformResponse(parsed) {
    if (!parsed || typeof parsed !== "object" || !parsed.id) return parsed;
    const out = { ...parsed };
    if (out.status === "completed") {
      const downloadUrl = `/v1/videos/${encodeURIComponent(out.id)}/content`;
      out.video = { ...(out.video || {}), url: downloadUrl };
      out.download_url = downloadUrl;
    }
    return out;
  },
};
