// Gemini Web image adapter — gemini-web2api-go has no /v1/images endpoint;
// gemini-image / gemini-gif are chat models that return the generated media
// as a base64 data URL inside the assistant message content. This adapter
// calls chat completions on the connection's own host and reshapes the
// result into the OpenAI images shape. `size` has no upstream knob and is
// ignored (aspect follows the prompt); `n` is honoured by repeating the
// generation, capped at 4 like the other web adapters.
import { nowSec } from "./_base.js";
import { resolveGeminiWebHost } from "../../config/providers.js";

const DATA_URL_RE = /data:([\w.+-]+\/[\w.+-]+);base64,([A-Za-z0-9+/=]+)/g;

export function extractDataUrls(content) {
  const texts = [];
  if (typeof content === "string") texts.push(content);
  if (Array.isArray(content)) {
    for (const part of content) {
      if (typeof part?.text === "string") texts.push(part.text);
      const url = part?.image_url?.url || part?.url;
      if (typeof url === "string") texts.push(url);
    }
  }
  const found = [];
  for (const text of texts) {
    for (const match of text.matchAll(DATA_URL_RE)) {
      found.push({ mime_type: match[1], b64_json: match[2] });
    }
  }
  return found;
}

function buildContent(body) {
  const reference = body.image_url || body.image || body.input_reference;
  const refUrl = typeof reference === "string" ? reference : reference?.url || reference?.image_url?.url;
  if (!refUrl) return body.prompt;
  // Image-to-image: upstream accepts image_url parts on media models too.
  return [
    { type: "text", text: body.prompt },
    { type: "image_url", image_url: { url: refUrl } },
  ];
}

export default {
  useExecutor: true,

  // Stubs - required by imageGenerationCore interface but unused with useExecutor
  buildUrl: () => "",
  buildHeaders: () => ({}),
  buildBody: () => ({}),

  async executeViaExecutor(model, body, credentials, log) {
    const host = resolveGeminiWebHost(credentials);
    const count = Math.max(1, Math.min(4, Number(body.n) || 1));
    const data = [];

    for (let i = 0; i < count; i++) {
      const res = await fetch(`${host}/v1/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${credentials?.apiKey || ""}`,
        },
        body: JSON.stringify({
          model: model || "gemini-image",
          messages: [{ role: "user", content: buildContent(body) }],
          stream: false,
        }),
        // Image/GIF generation regularly takes a minute or more upstream.
        signal: AbortSignal.timeout(300000),
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok) {
        const message = payload?.error?.message || `Gemini Web image generation failed (HTTP ${res.status})`;
        const error = new Error(message);
        error.status = res.status;
        throw error;
      }
      const media = extractDataUrls(payload?.choices?.[0]?.message?.content);
      if (!media.length) {
        const text = payload?.choices?.[0]?.message?.content;
        throw new Error(
          typeof text === "string" && text.trim()
            ? `Gemini Web returned no image: ${text.trim().slice(0, 300)}`
            : "Gemini Web returned no image"
        );
      }
      data.push(...media);
      log?.debug?.("IMAGE", `GEMINI-WEB | ${model} | generated ${i + 1}/${count}`);
    }

    return { created: nowSec(), data };
  },

  normalize: (responseBody) => responseBody,
};
