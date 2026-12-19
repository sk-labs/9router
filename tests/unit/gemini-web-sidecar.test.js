import { describe, it, expect } from "vitest";
import { assetName, GEMINI_WEB_VERSION } from "../../src/lib/geminiWeb/manager.js";

describe("gemini-web sidecar binary selection", () => {
  it("pins a release version", () => {
    expect(GEMINI_WEB_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("maps supported platforms to upstream release assets", () => {
    expect(assetName("linux", "x64")).toBe(`gemini-web2api-go_v${GEMINI_WEB_VERSION}_linux_amd64`);
    expect(assetName("linux", "arm64")).toBe(`gemini-web2api-go_v${GEMINI_WEB_VERSION}_linux_arm64`);
    expect(assetName("darwin", "arm64")).toBe(`gemini-web2api-go_v${GEMINI_WEB_VERSION}_darwin_arm64`);
    expect(assetName("darwin", "x64")).toBe(`gemini-web2api-go_v${GEMINI_WEB_VERSION}_darwin_amd64`);
    expect(assetName("win32", "x64")).toBe(`gemini-web2api-go_v${GEMINI_WEB_VERSION}_windows_amd64.exe`);
    expect(assetName("win32", "arm64")).toBe(`gemini-web2api-go_v${GEMINI_WEB_VERSION}_windows_arm64.exe`);
  });

  it("returns null for unsupported platforms", () => {
    expect(assetName("freebsd", "x64")).toBeNull();
    expect(assetName("linux", "ia32")).toBeNull();
  });
});
