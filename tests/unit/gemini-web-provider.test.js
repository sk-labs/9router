import { describe, expect, it, vi, afterEach } from "vitest";

import REGISTRY from "../../open-sse/providers/registry/index.js";
import { PROVIDERS, PROVIDER_MEDIA } from "../../open-sse/providers/index.js";
import { resolveGeminiWebHost, GEMINI_WEB_DEFAULT_HOST } from "../../open-sse/config/providers.js";
import { GeminiWebExecutor } from "../../open-sse/executors/gemini-web.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { getPricingForModel, ZERO_PRICING } from "../../open-sse/providers/pricing.js";
import { getThinkingLevels } from "../../open-sse/providers/thinkingLevels.js";
import imageAdapter, { extractDataUrls } from "../../open-sse/handlers/imageProviders/gemini-web.js";
import videoAdapter from "../../open-sse/handlers/videoProviders/gemini-web.js";
import { CHAT_SEARCH_CONFIG } from "../../open-sse/handlers/search/chatSearch.js";

// Full gemini-web2api-go v4.37.0 catalogue (internal/app/gemini.go model table).
const UPSTREAM_MODELS = [
  "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-4-hydrogen",
  "gemini-3.8-flash", "gemini-3.7-flash", "gemini-4-neon", "gemini-3.1-pro",
  "gemini-4-carbon", "gemini-4-argon",
  "gemini-3.6-flash-thinking", "gemini-3.5-flash-lite-thinking",
  "gemini-4-hydrogen-thinking", "gemini-3.8-flash-thinking",
  "gemini-3.7-flash-thinking", "gemini-4-neon-thinking",
  "gemini-3.1-pro-thinking", "gemini-4-argon-thinking",
  "gemini-4-argon-thinking-medium",
  "gemini-image", "gemini-gif", "gemini-video", "gemini-music", "gemini-canvas",
];

const entry = REGISTRY.find((e) => e.id === "gemini-web");

describe("gemini-web provider (gemini-web2api-go)", () => {
  it("is a Free Tier API-key provider, not the old cookie/Playwright one", () => {
    expect(entry).toBeDefined();
    expect(entry.category).toBe("freeTier");
    expect(entry.authType).toBe("apikey");
    expect(entry.display.name).toBe("Gemini Web");
    expect(entry.alias).toBe("gemini-web");
    expect(entry.aliases).toContain("gweb");
    expect(entry.serviceKinds).toEqual(expect.arrayContaining(["llm", "image", "video", "webSearch"]));
    expect(PROVIDERS["gemini-web"].baseUrl).toBe("http://localhost:8083/v1/chat/completions");
    expect(PROVIDERS["gemini-web"].validateUrl).toBe("http://localhost:8083/v1/models");
    expect(PROVIDERS["gemini-web"].format).toBe("openai");
  });

  it("seeds the full upstream model catalogue with media kinds", () => {
    const ids = entry.models.map((m) => m.id);
    expect(ids).toEqual(UPSTREAM_MODELS);
    const kind = (id) => entry.models.find((m) => m.id === id).kind;
    expect(kind("gemini-image")).toBe("image");
    expect(kind("gemini-gif")).toBe("image");
    expect(kind("gemini-video")).toBe("video");
    // Music/canvas return inline in chat content upstream — LLM-kind.
    expect(kind("gemini-music")).toBeUndefined();
    expect(kind("gemini-canvas")).toBeUndefined();
    expect(entry.passthroughModels).toBe(true);
  });

  it("exposes search-via-chat and media configs", () => {
    const media = PROVIDER_MEDIA["gemini-web"];
    expect(media.searchViaChat.defaultModel).toBe("gemini-3.6-flash");
    expect(media.imageConfig.baseUrl).toContain("/v1/chat/completions");
    expect(media.videoConfig.baseUrl).toContain("/v1/videos");
  });
});

describe("resolveGeminiWebHost", () => {
  it("defaults to localhost:8083", () => {
    expect(resolveGeminiWebHost(null)).toBe(GEMINI_WEB_DEFAULT_HOST);
    expect(resolveGeminiWebHost({})).toBe("http://localhost:8083");
    expect(resolveGeminiWebHost({ providerSpecificData: {} })).toBe("http://localhost:8083");
  });

  it("normalizes root, /v1 and full chat URL pastes", () => {
    const host = (baseUrl) => resolveGeminiWebHost({ providerSpecificData: { baseUrl } });
    expect(host("http://192.168.1.10:8083")).toBe("http://192.168.1.10:8083");
    expect(host("http://192.168.1.10:8083/")).toBe("http://192.168.1.10:8083");
    expect(host("http://192.168.1.10:8083/v1")).toBe("http://192.168.1.10:8083");
    expect(host("http://192.168.1.10:8083/v1/chat/completions")).toBe("http://192.168.1.10:8083");
    expect(host("https://example.com/gemini")).toBe("https://example.com/gemini");
    expect(host("https://example.com/gemini/v1")).toBe("https://example.com/gemini");
  });
});

describe("GeminiWebExecutor", () => {
  const executor = new GeminiWebExecutor();

  it("builds the chat URL from the connection host", () => {
    expect(executor.buildUrl("gemini-3.6-flash", true, 0, null))
      .toBe("http://localhost:8083/v1/chat/completions");
    expect(executor.buildUrl("gemini-3.6-flash", false, 0, {
      providerSpecificData: { baseUrl: "http://10.0.0.5:9000/v1" },
    })).toBe("http://10.0.0.5:9000/v1/chat/completions");
  });
});

describe("gemini-web capabilities/pricing/thinking", () => {
  it("does not inherit paid Gemini API capabilities", () => {
    const caps = getCapabilitiesForModel("gemini-web", "gemini-3.6-flash");
    expect(caps.contextWindow).toBe(110000);
    expect(caps.thinkingFormat).toBe("openai");
    expect(caps.audioInput).toBe(false);
    expect(caps.vision).toBe(true);
    expect(caps.search).toBe(true);
    expect(getCapabilitiesForModel("gemini-web", "gemini-4-hydrogen-thinking").reasoning).toBe(true);
    expect(getCapabilitiesForModel("gemini-web", "gemini-image").imageOutput).toBe(true);
    expect(getCapabilitiesForModel("gemini-web", "gemini-music").audioOutput).toBe(true);
  });

  it("prices every model at $0, including passthrough ids", () => {
    for (const id of UPSTREAM_MODELS) {
      expect(getPricingForModel("gemini-web", id)).toEqual(ZERO_PRICING);
    }
    expect(getPricingForModel("gemini-web", "gemini-9-future")).toEqual(ZERO_PRICING);
  });

  it("offers the upstream reasoning_effort levels", () => {
    expect(getThinkingLevels("gemini-web", "gemini-4-hydrogen"))
      .toEqual(["none", "minimal", "low", "medium", "high", "xhigh"]);
  });
});

describe("gemini-web image adapter", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("extracts base64 data URLs from chat content", () => {
    const content = "Here you go ![img](data:image/png;base64,iVBORw0KGgo=) done";
    expect(extractDataUrls(content)).toEqual([{ mime_type: "image/png", b64_json: "iVBORw0KGgo=" }]);
    expect(extractDataUrls("no media")).toEqual([]);
  });

  it("calls chat completions on the connection host with the sk-gemini key", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: "![gif](data:image/gif;base64,R0lGODlh)" } }],
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const out = await imageAdapter.executeViaExecutor(
      "gemini-gif",
      { prompt: "a cat waving", n: 1 },
      { apiKey: "sk-gemini-test", providerSpecificData: { baseUrl: "http://10.0.0.5:8083" } },
      null,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://10.0.0.5:8083/v1/chat/completions");
    expect(init.headers.Authorization).toBe("Bearer sk-gemini-test");
    expect(JSON.parse(init.body).model).toBe("gemini-gif");
    expect(out.data).toEqual([{ mime_type: "image/gif", b64_json: "R0lGODlh" }]);
  });

  it("surfaces upstream errors with their status", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: false,
      status: 429,
      json: async () => ({ error: { message: "model downgraded", code: "model_downgraded" } }),
    })));
    await expect(imageAdapter.executeViaExecutor(
      "gemini-image", { prompt: "x" }, { apiKey: "k" }, null,
    )).rejects.toMatchObject({ status: 429, message: "model downgraded" });
  });
});

describe("gemini-web video adapter", () => {
  const credentials = { providerSpecificData: { baseUrl: "http://localhost:8083" } };

  it("maps generations to POST /v1/videos with input_reference", () => {
    const plan = videoAdapter.buildRequest({
      action: "generations",
      rawBody: JSON.stringify({ model: "gemini-video", prompt: "waves", size: "720x1280", image_url: "data:image/png;base64,AA==" }),
      contentType: "application/json",
      credentials,
      token: "sk-gemini-test",
    });
    expect(plan.method).toBe("POST");
    expect(plan.url).toBe("http://localhost:8083/v1/videos");
    expect(plan.headers.Authorization).toBe("Bearer sk-gemini-test");
    expect(JSON.parse(plan.body)).toEqual({
      model: "gemini-video",
      prompt: "waves",
      size: "720x1280",
      input_reference: "data:image/png;base64,AA==",
    });
  });

  it("maps extensions to /extend and requires the parent id", () => {
    const plan = videoAdapter.buildRequest({
      action: "extensions",
      rawBody: JSON.stringify({ prompt: "keep going", request_id: "video_abc" }),
      contentType: "application/json",
      credentials,
      token: "k",
    });
    expect(plan.url).toBe("http://localhost:8083/v1/videos/video_abc/extend");
    const missing = videoAdapter.buildRequest({
      action: "extensions",
      rawBody: JSON.stringify({ prompt: "keep going" }),
      contentType: "application/json",
      credentials,
      token: "k",
    });
    expect(missing.error).toMatch(/request_id/);
  });

  it("polls and downloads through the connection host", () => {
    const poll = videoAdapter.buildRequest({ requestId: "video_abc", credentials, token: "k" });
    expect(poll).toMatchObject({ method: "GET", url: "http://localhost:8083/v1/videos/video_abc" });
    const download = videoAdapter.buildRequest({ requestId: "video_abc", content: true, credentials, token: "k" });
    expect(download.url).toBe("http://localhost:8083/v1/videos/video_abc/content");
  });

  it("points completed jobs at the 9Router download route", () => {
    const out = videoAdapter.transformResponse({ id: "video_abc", status: "completed", model: "gemini-video" });
    expect(out.video.url).toBe("/v1/videos/video_abc/content");
    expect(out.download_url).toBe("/v1/videos/video_abc/content");
    const pending = videoAdapter.transformResponse({ id: "video_abc", status: "in_progress" });
    expect(pending.video).toBeUndefined();
  });
});

describe("gemini-web chat search", () => {
  const cfg = CHAT_SEARCH_CONFIG["gemini-web"];

  it("targets the connection host", () => {
    expect(cfg.endpoint("gemini-3.6-flash", { providerSpecificData: { baseUrl: "http://10.0.0.5:8083/v1" } }))
      .toBe("http://10.0.0.5:8083/v1/chat/completions");
  });

  it("extracts markdown-link citations, deduped", () => {
    const { text, citations, tokens } = cfg.extractAnswer({
      choices: [{ message: { content: "Answer [Example](https://example.com/a) and [Example](https://example.com/a) plus [Docs](https://example.org/b)." } }],
      usage: { total_tokens: 42 },
    });
    expect(text).toContain("Answer");
    expect(citations).toEqual([
      { url: "https://example.com/a", title: "Example" },
      { url: "https://example.org/b", title: "Docs" },
    ]);
    expect(tokens).toBe(42);
  });
});
