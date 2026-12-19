import { DefaultExecutor } from "./default.js";
import { resolveGeminiWebHost } from "../config/providers.js";

// Gemini Web executor — thin DefaultExecutor over a self-hosted
// gemini-web2api-go server (OpenAI-compatible). The only provider-specific
// behaviour is the per-connection host: providerSpecificData.baseUrl may
// point at another machine/port or a reverse-proxy prefix, defaulting to
// http://localhost:8083. Auth is the server's sk-gemini-… key, sent as a
// standard Bearer token by DefaultExecutor.
//
// Everything else is upstream's job and already OpenAI-shaped: real
// streaming, reasoning_content, prompt-level tool calling, vision/file
// input, and its error contract (401 invalid key, 429 model_downgraded /
// rate limits with Retry-After, 400 context_length_exceeded) passes
// through untouched so combo fallback sees the real status.
export class GeminiWebExecutor extends DefaultExecutor {
  constructor() {
    super("gemini-web");
  }

  buildUrl(model, stream, urlIndex = 0, credentials = null) {
    return `${resolveGeminiWebHost(credentials)}/v1/chat/completions`;
  }

  async execute(args) {
    // Built-in instances run on loopback and apply the connection's
    // 9Router proxy assignment themselves for Google egress (synced by
    // the sidecar manager). Applying 9Router's fetch proxy to the
    // loopback call as well would proxy localhost through that proxy.
    // External servers keep normal 9Router proxy behaviour.
    const host = resolveGeminiWebHost(args.credentials);
    if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])([:/]|$)/.test(host)) {
      args = { ...args, proxyOptions: null };
    }
    return super.execute(args);
  }
}

export default GeminiWebExecutor;
