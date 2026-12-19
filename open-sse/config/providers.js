// Barrel: PROVIDERS now built from providers/registry (transport co-located with models)
import { PROVIDERS } from "../providers/index.js";
export { PROVIDERS, PROVIDER_OAUTH } from "../providers/index.js";

export const OLLAMA_LOCAL_DEFAULT_HOST = "http://localhost:11434";

export function resolveOllamaLocalHost(credentials) {
  const raw = credentials?.providerSpecificData?.baseUrl?.trim();
  return (raw || OLLAMA_LOCAL_DEFAULT_HOST).replace(/\/$/, "");
}

// Gemini Web is backed by a self-hosted gemini-web2api-go server. The
// connection stores the server root in providerSpecificData.baseUrl;
// users paste it in several shapes (root, /v1, or the full chat URL), so
// normalize all of them back to the root. A path prefix is preserved —
// the upstream admin/API work behind a reverse-proxy prefix unchanged.
export const GEMINI_WEB_DEFAULT_HOST = "http://localhost:8083";

export function resolveGeminiWebHost(credentials) {
  const raw = credentials?.providerSpecificData?.baseUrl?.trim();
  let host = (raw || GEMINI_WEB_DEFAULT_HOST).replace(/\/+$/, "");
  host = host.replace(/\/v1\/chat\/completions$/, "").replace(/\/v1$/, "");
  return host.replace(/\/+$/, "") || GEMINI_WEB_DEFAULT_HOST;
}

// Region URLs single-source from registry xiaomi-tokenplan.transport
export const XIAOMI_TOKENPLAN_REGIONS = PROVIDERS["xiaomi-tokenplan"]?.regions || {};
export const XIAOMI_TOKENPLAN_DEFAULT_REGION = PROVIDERS["xiaomi-tokenplan"]?.defaultRegion;

export function resolveXiaomiTokenplanBaseUrl(credentials) {
  const region = credentials?.providerSpecificData?.region;
  return XIAOMI_TOKENPLAN_REGIONS[region] || XIAOMI_TOKENPLAN_REGIONS[XIAOMI_TOKENPLAN_DEFAULT_REGION];
}
