// Gemini Web — free Gemini web app access through a self-hosted
// gemini-web2api-go server (https://github.com/zexadev/gemini-web2api-go).
//
// This replaces the old Playwright/cookie "gemini-web" provider: the Go
// server owns the Google session (anonymous, or a cookie pool managed in
// its own admin panel) and exposes an OpenAI-compatible API on :8083.
// 9Router only stores that server's URL + its `sk-gemini-…` API key as the
// connection credential — clients keep using their single 9Router API key
// and address models as `gemini-web/<model>`.
//
// Upstream surface wired here (v4.37.0):
//   - POST /v1/chat/completions (streaming, reasoning_content, prompt-level
//     tool calling, vision/file input with a cookie) — the chat transport.
//   - GET  /v1/models — dynamic catalogue: anonymous servers list only
//     gemini-3.6-flash + gemini-3.5-flash-lite; a cookie in the pool
//     unlocks the login-only models below. The static list is the full
//     catalogue so the dashboard works before a connection is saved.
//   - Media models ride chat completions upstream (gemini-image/-gif/
//     -music/-canvas return base64 data URLs in content); gemini-video
//     also has the async /v1/videos job API (see videoProviders/gemini-web).
//   - Web search is built into every chat model; searchViaChat exposes it
//     through /v1/search.
// Not advertised, because upstream does not implement them: embeddings,
// /v1/images/*, /v1/audio/* (all 404), deep research, sampling controls
// (accepted and ignored), n > 1 (400).
export default {
  id: "gemini-web",
  priority: 55,
  hasFree: true,
  alias: "gemini-web",
  aliases: [
    "gweb",
    "gemini-web2api",
  ],
  uiAlias: "gemini-web",
  display: {
    name: "Gemini Web",
    icon: "auto_awesome",
    color: "#4285F4",
    textIcon: "GW",
    website: "https://github.com/zexadev/gemini-web2api-go",
    notice: {
      text: "Built in — 9Router runs the Gemini Web engine (gemini-web2api-go) itself. Add Google accounts below; each becomes a connection in 9Router's account pool (rotation, priority, cooldowns), and proxies assigned from Proxy Pools are used for that account automatically. Accounts unlock 4 Hydrogen, thinking, image/music/canvas, and (paid) 4 Neon / 4 Carbon / video. The anonymous connection serves gemini-3.6-flash and gemini-3.5-flash-lite with no cookie. No Google API key needed.",
    },
  },
  category: "freeTier",
  authType: "apikey",
  authModes: ["apikey"],
  authHint: "Paste the sk-gemini-… API key from your gemini-web2api-go admin panel (Settings page)",
  thinkingConfig: {
    options: ["auto", "none", "low", "medium", "high"],
    defaultMode: "auto",
  },
  transport: {
    // Default same-host deployment; a connection's
    // providerSpecificData.baseUrl overrides the host (see
    // resolveGeminiWebHost in config/providers.js).
    baseUrl: "http://localhost:8083/v1/chat/completions",
    validateUrl: "http://localhost:8083/v1/models",
    format: "openai",
    // Media generation is slow (image ~1min, gif/video minutes) and the
    // upstream request timeout defaults to 180s — do not cut chat off early.
    timeoutMs: 300000,
  },
  serviceKinds: ["llm", "image", "video", "webSearch"],
  imageConfig: { baseUrl: "http://localhost:8083/v1/chat/completions" },
  videoConfig: { baseUrl: "http://localhost:8083/v1/videos" },
  searchViaChat: {
    defaultModel: "gemini-3.6-flash",
    endpoint: "http://localhost:8083/v1/chat/completions",
    pricingUrl: "https://github.com/zexadev/gemini-web2api-go",
    freeTier: "Free — Gemini web search grounding through your gemini-web2api-go server, no Google API key.",
  },
  models: [
    // Anonymous (no Google cookie on the server)
    { id: "gemini-3.6-flash", name: "Gemini 3.6 Flash (Web)" },
    { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash-Lite (Web)" },
    // Any signed-in Google account cookie (free accounts included)
    { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen (Web)" },
    { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash (Web, legacy)" },
    { id: "gemini-3.7-flash", name: "Gemini 3.7 Flash (Web, legacy alias)" },
    // Paid / Ultra account cookie
    { id: "gemini-4-neon", name: "Gemini 4 Neon (Web)" },
    { id: "gemini-3.1-pro", name: "Gemini 3.1 Pro (Web, legacy alias of 4 Neon)" },
    { id: "gemini-4-carbon", name: "Gemini 4 Carbon (Web)" },
    { id: "gemini-4-argon", name: "Gemini 4 Argon (Web, legacy alias of 4 Carbon)" },
    // Extended-thinking variants (cookie; reasoning_content in replies)
    { id: "gemini-3.6-flash-thinking", name: "Gemini 3.6 Flash Thinking (Web)", supportsReasoning: true },
    { id: "gemini-3.5-flash-lite-thinking", name: "Gemini 3.5 Flash-Lite Thinking (Web)", supportsReasoning: true },
    { id: "gemini-4-hydrogen-thinking", name: "Gemini 4 Hydrogen Thinking (Web)", supportsReasoning: true },
    { id: "gemini-3.8-flash-thinking", name: "Gemini 3.8 Flash Thinking (Web, legacy)", supportsReasoning: true },
    { id: "gemini-3.7-flash-thinking", name: "Gemini 3.7 Flash Thinking (Web, legacy alias)", supportsReasoning: true },
    { id: "gemini-4-neon-thinking", name: "Gemini 4 Neon Thinking (Web)", supportsReasoning: true },
    { id: "gemini-3.1-pro-thinking", name: "Gemini 3.1 Pro Thinking (Web, legacy alias)", supportsReasoning: true },
    { id: "gemini-4-argon-thinking", name: "Gemini 4 Argon Thinking (Web)", supportsReasoning: true },
    { id: "gemini-4-argon-thinking-medium", name: "Gemini 4 Argon Thinking Medium (Web)", supportsReasoning: true },
    // Media / tool models (cookie; video needs a paid account).
    // size/n have no upstream knob and are ignored — declared so the
    // dashboard example forms accept them like other image providers.
    { id: "gemini-image", name: "Gemini Image (Web)", params: ["n", "size"], kind: "image" },
    { id: "gemini-gif", name: "Gemini GIF (Web)", params: ["n", "size"], kind: "image" },
    { id: "gemini-video", name: "Gemini Video (Web)", params: ["seconds", "size"], kind: "video" },
    // Chat-shaped media: upstream returns them inline in chat content
    // (audio data URL / HTML document), so they stay LLM-kind models.
    { id: "gemini-music", name: "Gemini Music (Web)" },
    { id: "gemini-canvas", name: "Gemini Canvas (Web)" },
  ],
  // The live catalogue depends on the server's cookie pool; accept any id
  // the server actually exposes instead of rejecting it at routing time.
  passthroughModels: true,
};
