// Built-in Gemini Web sidecar — 9Router owns the whole lifecycle of the
// gemini-web2api-go server so users never run it separately:
//
//   1. downloads the pinned upstream release binary into DATA_DIR/bin
//      (SHA-256 verified against the release SHA256SUMS.txt, same pattern
//      as the cloudflared download in lib/tunnel),
//   2. spawns it bound to 127.0.0.1 with generated API key + admin token
//      (env-only, never argv), data under DATA_DIR/gemini-web,
//   3. auto-creates/refreshes the "Gemini Web (built-in)" provider
//      connection pointing at it,
//   4. proxies cookie-pool management to its admin API for the dashboard.
//
// Users only paste Google cookies in the Gemini Web provider page.
// Clients keep using their single 9Router API key.
//
// Overrides: GEMINI_WEB_SIDECAR=0 disables auto-start,
// GEMINI_WEB_BINARY_PATH uses an existing binary (no download),
// GEMINI_WEB_PORT pins the first port tried.
import fs from "fs";
import path from "path";
import os from "os";
import net from "net";
import crypto from "crypto";
import { spawn } from "child_process";
import { DATA_DIR } from "@/lib/dataDir.js";
import {
  getProviderConnections,
  createProviderConnection,
  updateProviderConnection,
} from "@/lib/localDb";

export const GEMINI_WEB_VERSION = "4.37.0";
const RELEASE_BASE = `https://github.com/zexadev/gemini-web2api-go/releases/download/v${GEMINI_WEB_VERSION}`;
const IS_WINDOWS = os.platform() === "win32";
const BIN_DIR = path.join(DATA_DIR, "bin");
const BIN_NAME = IS_WINDOWS ? "gemini-web2api-go.exe" : "gemini-web2api-go";
const BIN_PATH = path.join(BIN_DIR, BIN_NAME);
const VERSION_FILE = path.join(BIN_DIR, "gemini-web2api-go.version");
const STATE_DIR = path.join(DATA_DIR, "gemini-web");
const STATE_FILE = path.join(STATE_DIR, "state.json");
const CONFIG_FILE = path.join(STATE_DIR, "config.json");
const DB_FILE = path.join(STATE_DIR, "gemini.db");
const PID_FILE = path.join(STATE_DIR, "sidecar.pid");
const MANAGED_MARKER = "gemini-web-sidecar";
const DEFAULT_PORT = 8083;
const HEALTH_TIMEOUT_MS = 20000;

// Survive Next.js hot reload / multiple route bundles.
const g = globalThis.__geminiWebSidecar ??= {
  child: null,
  adopted: false,
  starting: null,
  intentionalStop: false,
  restartTimer: null,
  restartAttempts: 0,
  download: { downloading: false, progress: 0 },
  lastError: null,
  logs: [],
  state: null,
};

function logLine(line) {
  const text = String(line).trimEnd();
  if (!text) return;
  g.logs.push(text);
  if (g.logs.length > 100) g.logs.splice(0, g.logs.length - 100);
  console.log(`[GeminiWeb] ${text}`);
}

export function assetName(platform = os.platform(), arch = os.arch()) {
  const osPart = { linux: "linux", darwin: "darwin", win32: "windows" }[platform];
  const archPart = { x64: "amd64", arm64: "arm64" }[arch];
  if (!osPart || !archPart) return null;
  return `gemini-web2api-go_v${GEMINI_WEB_VERSION}_${osPart}_${archPart}${platform === "win32" ? ".exe" : ""}`;
}

function loadState() {
  if (g.state) return g.state;
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  } catch { /* first run */ }
  g.state = {
    apiKey: saved.apiKey || `sk-gemini-${crypto.randomBytes(24).toString("hex")}`,
    adminToken: saved.adminToken || crypto.randomBytes(32).toString("hex"),
    port: Number(process.env.GEMINI_WEB_PORT) || saved.port || DEFAULT_PORT,
    enabled: saved.enabled !== false,
  };
  saveState();
  return g.state;
}

function saveState() {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(g.state, null, 2), { mode: 0o600 });
  try { fs.chmodSync(STATE_FILE, 0o600); } catch { /* windows */ }
}

function sidecarDisabledByEnv() {
  return process.env.GEMINI_WEB_SIDECAR === "0";
}

async function downloadToFile(url, dest) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status} for ${url}`);
  const total = Number(res.headers.get("content-length")) || 0;
  let received = 0;
  const hash = crypto.createHash("sha256");
  const file = fs.createWriteStream(dest);
  try {
    for await (const chunk of res.body) {
      received += chunk.length;
      hash.update(chunk);
      if (total > 0) g.download.progress = Math.round((received / total) * 100);
      await new Promise((resolve, reject) => file.write(chunk, (e) => (e ? reject(e) : resolve())));
    }
  } finally {
    await new Promise((resolve) => file.end(resolve));
  }
  return hash.digest("hex");
}

async function expectedChecksum(asset) {
  const res = await fetch(`${RELEASE_BASE}/SHA256SUMS.txt`, { redirect: "follow" });
  if (!res.ok) throw new Error(`Checksum download failed: HTTP ${res.status}`);
  const text = await res.text();
  for (const line of text.split("\n")) {
    const [sum, name] = line.trim().split(/\s+/);
    if (name === asset) return sum.toLowerCase();
  }
  throw new Error(`No checksum entry for ${asset}`);
}

export async function ensureBinary() {
  const override = process.env.GEMINI_WEB_BINARY_PATH;
  if (override) {
    if (!fs.existsSync(override)) throw new Error(`GEMINI_WEB_BINARY_PATH not found: ${override}`);
    return override;
  }
  const installedVersion = (() => {
    try { return fs.readFileSync(VERSION_FILE, "utf8").trim(); } catch { return null; }
  })();
  if (fs.existsSync(BIN_PATH) && installedVersion === GEMINI_WEB_VERSION) {
    if (!IS_WINDOWS) fs.chmodSync(BIN_PATH, 0o755);
    return BIN_PATH;
  }
  const asset = assetName();
  if (!asset) throw new Error(`Unsupported platform for built-in Gemini Web: ${os.platform()}/${os.arch()}`);

  fs.mkdirSync(BIN_DIR, { recursive: true });
  const tmpPath = `${BIN_PATH}.tmp`;
  try { fs.unlinkSync(tmpPath); } catch { /* none */ }

  g.download = { downloading: true, progress: 0 };
  try {
    logLine(`downloading gemini-web2api-go v${GEMINI_WEB_VERSION} (${asset})…`);
    const [actual, expected] = await Promise.all([
      downloadToFile(`${RELEASE_BASE}/${asset}`, tmpPath),
      expectedChecksum(asset),
    ]);
    if (actual !== expected) {
      throw new Error(`Checksum mismatch for ${asset}: expected ${expected}, got ${actual}`);
    }
    fs.renameSync(tmpPath, BIN_PATH);
    if (!IS_WINDOWS) fs.chmodSync(BIN_PATH, 0o755);
    fs.writeFileSync(VERSION_FILE, GEMINI_WEB_VERSION);
    logLine("download verified and installed");
    return BIN_PATH;
  } catch (error) {
    try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    throw error;
  } finally {
    g.download = { downloading: false, progress: 0 };
  }
}

async function fetchHealth(port, timeoutMs = 2000) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    return data?.status === "ok" ? data : null;
  } catch {
    return null;
  }
}

async function verifyOurServer(port, apiKey) {
  const health = await fetchHealth(port);
  if (!health) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/v1/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(3000),
    });
    return res.ok ? health : null;
  } catch {
    return null;
  }
}

function portFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

async function pickPort(state) {
  for (let port = state.port; port < state.port + 20; port++) {
    if (await verifyOurServer(port, state.apiKey)) return { port, adopt: true };
    if (await portFree(port)) return { port, adopt: false };
  }
  throw new Error(`No free port for built-in Gemini Web near ${state.port}`);
}

async function ensureConnection(state) {
  const baseUrl = `http://127.0.0.1:${state.port}`;
  const connections = await getProviderConnections({ provider: "gemini-web" });
  const managed = connections.find((c) => c.providerSpecificData?.managedBy === MANAGED_MARKER);
  const providerSpecificData = { baseUrl, managedBy: MANAGED_MARKER };
  if (managed) {
    if (managed.apiKey !== state.apiKey
      || managed.providerSpecificData?.baseUrl !== baseUrl
      || managed.isActive === false) {
      await updateProviderConnection(managed.id, {
        apiKey: state.apiKey,
        providerSpecificData: { ...managed.providerSpecificData, ...providerSpecificData },
        isActive: true,
        testStatus: "active",
      });
    }
    return managed.id;
  }
  const created = await createProviderConnection({
    provider: "gemini-web",
    authType: "apikey",
    name: "Gemini Web (built-in)",
    apiKey: state.apiKey,
    providerSpecificData,
    testStatus: "active",
  });
  return created?.id || null;
}

function scheduleRestart() {
  if (g.intentionalStop || sidecarDisabledByEnv()) return;
  const state = loadState();
  if (!state.enabled) return;
  const delay = Math.min(30000, 2000 * 2 ** g.restartAttempts);
  g.restartAttempts += 1;
  logLine(`restarting in ${Math.round(delay / 1000)}s (attempt ${g.restartAttempts})`);
  clearTimeout(g.restartTimer);
  g.restartTimer = setTimeout(() => {
    startGeminiWebSidecar().catch((e) => logLine(`restart failed: ${e.message}`));
  }, delay);
  g.restartTimer.unref?.();
}

export async function startGeminiWebSidecar() {
  if (g.starting) return g.starting;
  g.starting = (async () => {
    const state = loadState();
    if (sidecarDisabledByEnv() || !state.enabled) {
      return { running: false, reason: sidecarDisabledByEnv() ? "disabled by GEMINI_WEB_SIDECAR=0" : "disabled" };
    }
    if (g.child && !g.child.killed && await fetchHealth(state.port)) {
      return { running: true, port: state.port };
    }
    g.intentionalStop = false;
    g.lastError = null;

    const { port, adopt } = await pickPort(state);
    if (port !== state.port) {
      state.port = port;
      saveState();
    }
    if (adopt) {
      // A previous 9Router run left the sidecar alive — reuse it.
      g.adopted = true;
      logLine(`adopted running sidecar on 127.0.0.1:${port}`);
      await ensureConnection(state);
      return { running: true, port, adopted: true };
    }

    const binary = await ensureBinary();
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({
      host: "127.0.0.1",
      port: state.port,
      db_path: DB_FILE,
      admin_enabled: true,
    }, null, 2), { mode: 0o600 });

    const child = spawn(binary, ["-config", CONFIG_FILE, "-port", String(state.port), "-db", DB_FILE], {
      cwd: STATE_DIR,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        API_KEY: state.apiKey,
        ADMIN_TOKEN: state.adminToken,
      },
    });
    g.child = child;
    g.adopted = false;
    // Last-resort cleanup if the host process exits without running the
    // initializeApp signal handlers (e.g. dev-server worker teardown).
    if (!g.exitHookRegistered) {
      g.exitHookRegistered = true;
      process.once("exit", () => {
        try { g.child?.kill("SIGTERM"); } catch { /* already gone */ }
      });
    }
    try { fs.writeFileSync(PID_FILE, String(child.pid)); } catch { /* ignore */ }

    const onData = (buf) => {
      for (const line of String(buf).split("\n")) {
        // Never echo secrets: upstream masks its key, but stay defensive.
        if (line.includes(state.apiKey) || line.includes(state.adminToken)) continue;
        logLine(line);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code, signal) => {
      logLine(`sidecar exited (code=${code} signal=${signal})`);
      if (g.child === child) g.child = null;
      try { fs.unlinkSync(PID_FILE); } catch { /* ignore */ }
      if (!g.intentionalStop) {
        g.lastError = `sidecar exited (code=${code} signal=${signal})`;
        scheduleRestart();
      }
    });
    child.on("error", (error) => {
      g.lastError = error.message;
      logLine(`sidecar spawn error: ${error.message}`);
    });

    const deadline = Date.now() + HEALTH_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (await verifyOurServer(state.port, state.apiKey)) {
        g.restartAttempts = 0;
        logLine(`ready on http://127.0.0.1:${state.port}`);
        await ensureConnection(state);
        return { running: true, port: state.port };
      }
      if (!g.child) break;
      await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error(g.lastError || "Built-in Gemini Web did not become healthy in time");
  })().catch((error) => {
    g.lastError = error.message;
    logLine(`start failed: ${error.message}`);
    throw error;
  }).finally(() => {
    g.starting = null;
  });
  return g.starting;
}

export async function stopGeminiWebSidecar() {
  g.intentionalStop = true;
  clearTimeout(g.restartTimer);
  const child = g.child;
  g.child = null;
  if (child && !child.killed) {
    child.kill("SIGTERM");
    await Promise.race([
      new Promise((r) => child.once("exit", r)),
      new Promise((r) => setTimeout(r, 3000)),
    ]);
    if (!child.killed) {
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
    }
  } else if (g.adopted) {
    // Adopted process: stop it via the pid file so "Stop" means stop.
    try {
      const pid = Number(fs.readFileSync(PID_FILE, "utf8").trim());
      if (pid > 0) process.kill(pid, "SIGTERM");
    } catch { /* already gone */ }
  }
  g.adopted = false;
  try { fs.unlinkSync(PID_FILE); } catch { /* ignore */ }
  return { running: false };
}

export async function setGeminiWebEnabled(enabled) {
  const state = loadState();
  state.enabled = enabled === true;
  saveState();
  if (state.enabled) return startGeminiWebSidecar();
  return stopGeminiWebSidecar();
}

async function adminFetch(pathname, options = {}) {
  const state = loadState();
  const res = await fetch(`http://127.0.0.1:${state.port}${pathname}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${state.adminToken}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(data?.error || `Gemini Web admin API HTTP ${res.status}`);
  }
  return data;
}

export async function getGeminiWebStatus() {
  const state = loadState();
  const health = await fetchHealth(state.port, 1500);
  let cookies = null;
  if (health) {
    try {
      cookies = await adminFetch("/admin/api/cookies");
    } catch { /* admin unreachable — status still useful */ }
  }
  const connections = await getProviderConnections({ provider: "gemini-web" }).catch(() => []);
  const managed = connections.find((c) => c.providerSpecificData?.managedBy === MANAGED_MARKER);
  return {
    enabled: state.enabled && !sidecarDisabledByEnv(),
    disabledByEnv: sidecarDisabledByEnv(),
    running: !!health,
    version: health?.version || null,
    bundledVersion: GEMINI_WEB_VERSION,
    port: state.port,
    baseUrl: `http://127.0.0.1:${state.port}`,
    models: health?.models || [],
    cookies: cookies
      ? { total: cookies.total, enabled: cookies.enabled, items: cookies.items }
      : null,
    connectionId: managed?.id || null,
    downloading: g.download.downloading,
    downloadProgress: g.download.progress,
    lastError: g.lastError,
    logs: g.logs.slice(-20),
  };
}

export async function listGeminiWebCookies() {
  return adminFetch("/admin/api/cookies");
}

export async function addGeminiWebCookie({ label, cookie, note, authuser }) {
  if (!cookie || typeof cookie !== "string" || !cookie.trim()) {
    throw new Error("Cookie string is required");
  }
  return adminFetch("/admin/api/cookies", {
    method: "POST",
    body: JSON.stringify({
      label: (label || "").trim(),
      cookie: cookie.trim(),
      note: (note || "").trim(),
      authuser: Number(authuser) || 0,
    }),
  });
}

export async function deleteGeminiWebCookie(id) {
  return adminFetch(`/admin/api/cookies/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function toggleGeminiWebCookie(id) {
  return adminFetch(`/admin/api/cookies/${encodeURIComponent(id)}/toggle`, { method: "POST" });
}

export async function checkGeminiWebCookies() {
  return adminFetch("/admin/api/cookies/check-all", { method: "POST" });
}
