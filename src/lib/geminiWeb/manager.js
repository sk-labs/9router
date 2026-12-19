// Built-in Gemini Web — integrated with 9Router's own systems instead of
// duplicating the engine's admin panel:
//
//   * Accounts are normal 9Router provider connections. Adding a Google
//     account creates a "gemini-web" connection (cookie stored in
//     providerSpecificData, never returned to clients); 9Router's account
//     pool handles rotation, priority, cooldowns, health and testing.
//     Each account connection gets its own gemini-web2api-go engine
//     instance (own port + DB under DATA_DIR/gemini-web/instances/<id>),
//     because upstream has no per-request account pinning — the
//     connection IS the account. One extra anonymous instance/connection
//     is always available with no cookie at all.
//   * Proxies are 9Router Proxy Pools. Assign a pool (or a connection
//     proxy URL) to the connection in the usual connection settings; the
//     reconciler syncs it into that account's engine, which is where
//     Google egress actually happens. The executor bypasses 9Router's
//     fetch-proxy for loopback engine hosts so the proxy is not applied
//     twice.
//   * The engine binary (pinned upstream release, SHA-256 verified) is
//     downloaded into DATA_DIR/bin like cloudflared, spawned bound to
//     127.0.0.1 with generated keys passed via env (never argv), and
//     stopped with 9Router. A reconciler keeps instances in sync with
//     connections: create/edit/disable/delete and proxy changes apply
//     within seconds, no restart needed.
//
// Overrides: GEMINI_WEB_SIDECAR=0 disables everything,
// GEMINI_WEB_BINARY_PATH uses an existing binary (no download),
// GEMINI_WEB_PORT pins the anonymous instance's first port tried.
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
  getProxyPoolById,
} from "@/lib/localDb";

export const GEMINI_WEB_VERSION = "4.37.0";
const RELEASE_BASE = `https://github.com/zexadev/gemini-web2api-go/releases/download/v${GEMINI_WEB_VERSION}`;
const IS_WINDOWS = os.platform() === "win32";
const BIN_DIR = path.join(DATA_DIR, "bin");
const BIN_NAME = IS_WINDOWS ? "gemini-web2api-go.exe" : "gemini-web2api-go";
const BIN_PATH = path.join(BIN_DIR, BIN_NAME);
const VERSION_FILE = path.join(BIN_DIR, "gemini-web2api-go.version");
const STATE_DIR = path.join(DATA_DIR, "gemini-web");
const INSTANCES_DIR = path.join(STATE_DIR, "instances");
const GLOBAL_STATE_FILE = path.join(STATE_DIR, "state.json");
export const MANAGED_ANON = "gemini-web-sidecar";
export const MANAGED_ACCOUNT = "gemini-web-account";
const DEFAULT_PORT = 8083;
const HEALTH_TIMEOUT_MS = 20000;
const RECONCILE_MS = 10000;

// Survive Next.js hot reload / multiple route bundles.
const g = globalThis.__geminiWebSidecar ??= {
  instances: new Map(), // key ("anonymous" | connectionId) -> instance
  starting: null,
  reconciling: null,
  reconcileTimer: null,
  intentionalStop: false,
  download: { downloading: false, progress: 0 },
  lastError: null,
  logs: [],
  enabled: null,
  exitHookRegistered: false,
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

function sidecarDisabledByEnv() {
  return process.env.GEMINI_WEB_SIDECAR === "0";
}

function loadEnabled() {
  if (g.enabled !== null) return g.enabled;
  try {
    g.enabled = JSON.parse(fs.readFileSync(GLOBAL_STATE_FILE, "utf8")).enabled !== false;
  } catch {
    g.enabled = true;
  }
  return g.enabled;
}

function saveEnabled() {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(GLOBAL_STATE_FILE, JSON.stringify({ enabled: g.enabled }, null, 2), { mode: 0o600 });
}

const sha256 = (text) => crypto.createHash("sha256").update(text || "").digest("hex");

// ---------- binary download (same pattern as cloudflared) ----------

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

// ---------- instances ----------

function instanceDir(key) {
  return path.join(INSTANCES_DIR, key);
}

function loadInstanceState(key) {
  const dir = instanceDir(key);
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8"));
  } catch { /* first run */ }
  const state = {
    apiKey: saved.apiKey || `sk-gemini-${crypto.randomBytes(24).toString("hex")}`,
    adminToken: saved.adminToken || crypto.randomBytes(32).toString("hex"),
    port: saved.port || null,
    cookieHash: saved.cookieHash || null,
    proxyHash: saved.proxyHash || null,
  };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(state, null, 2), { mode: 0o600 });
  try { fs.chmodSync(path.join(dir, "state.json"), 0o600); } catch { /* windows */ }
  return state;
}

function saveInstanceState(inst) {
  fs.writeFileSync(
    path.join(instanceDir(inst.key), "state.json"),
    JSON.stringify(inst.state, null, 2),
    { mode: 0o600 },
  );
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

async function pickPort(inst, firstPort) {
  for (let port = firstPort; port < firstPort + 50; port++) {
    if (await verifyOurServer(port, inst.state.apiKey)) return { port, adopt: true };
    if (await portFree(port)) return { port, adopt: false };
  }
  throw new Error(`No free port for Gemini Web instance ${inst.key} near ${firstPort}`);
}

async function adminFetch(inst, pathname, options = {}) {
  const res = await fetch(`http://127.0.0.1:${inst.state.port}${pathname}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${inst.state.adminToken}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || `Gemini Web admin API HTTP ${res.status}`);
  return data;
}

// Sync the account's single cookie into its engine (replace pool when the
// connection's cookie changed). Anonymous instances keep an empty pool.
async function syncCookie(inst, connection) {
  // Anonymous instance: leave its pool alone (may hold migrated cookies).
  if (inst.key === "anonymous") return;
  const cookie = connection?.providerSpecificData?.geminiCookie || "";
  const hash = sha256(cookie);
  if (inst.state.cookieHash === hash) return;
  const pool = await adminFetch(inst, "/admin/api/cookies");
  for (const item of pool.items || []) {
    await adminFetch(inst, `/admin/api/cookies/${item.id}`, { method: "DELETE" });
  }
  if (cookie) {
    await adminFetch(inst, "/admin/api/cookies", {
      method: "POST",
      body: JSON.stringify({
        label: connection.name || "",
        cookie,
        authuser: Number(connection.providerSpecificData?.geminiAuthuser) || 0,
      }),
    });
  }
  inst.state.cookieHash = hash;
  saveInstanceState(inst);
  logLine(`${inst.key}: cookie synced`);
}

// Sync the connection's 9Router proxy assignment (Proxy Pool or direct
// connection proxy URL) into the engine's proxy pool — Google egress is
// from the engine, so that is where the proxy must live.
async function desiredProxyUrl(connection) {
  const psd = connection?.providerSpecificData || {};
  if (psd.proxyPoolId) {
    const pool = await getProxyPoolById(psd.proxyPoolId).catch(() => null);
    if (pool?.isActive && pool.proxyUrl) return pool.proxyUrl.trim();
    return "";
  }
  if (psd.connectionProxyEnabled && psd.connectionProxyUrl) {
    return psd.connectionProxyUrl.trim();
  }
  return "";
}

async function syncProxy(inst, connection) {
  const url = await desiredProxyUrl(connection);
  const hash = sha256(url);
  if (inst.state.proxyHash === hash) return;
  const pool = await adminFetch(inst, "/admin/api/proxies");
  for (const item of pool.items || []) {
    await adminFetch(inst, `/admin/api/proxies/${item.id}`, { method: "DELETE" });
  }
  if (url) {
    await adminFetch(inst, "/admin/api/proxies", {
      method: "POST",
      body: JSON.stringify({ name: "9router-proxy-pool", url, weight: 1 }),
    });
  }
  inst.state.proxyHash = hash;
  saveInstanceState(inst);
  logLine(`${inst.key}: proxy ${url ? "synced from 9Router proxy assignment" : "cleared (direct)"}`);
}

async function startInstance(key, connection) {
  let inst = g.instances.get(key);
  if (!inst) {
    inst = {
      key,
      child: null,
      adopted: false,
      state: loadInstanceState(key),
      restartAttempts: 0,
      restartTimer: null,
      lastError: null,
    };
    g.instances.set(key, inst);
  }
  if (inst.child && !inst.child.killed && await fetchHealth(inst.state.port)) {
    await syncCookie(inst, connection);
    await syncProxy(inst, connection);
    return inst;
  }
  if (inst.adopted && await verifyOurServer(inst.state.port, inst.state.apiKey)) {
    await syncCookie(inst, connection);
    await syncProxy(inst, connection);
    return inst;
  }

  const firstPort = inst.state.port
    || (key === "anonymous"
      ? Number(process.env.GEMINI_WEB_PORT) || DEFAULT_PORT
      : DEFAULT_PORT + 1 + (g.instances.size));
  const { port, adopt } = await pickPort(inst, firstPort);
  if (port !== inst.state.port) {
    inst.state.port = port;
    saveInstanceState(inst);
  }
  if (adopt) {
    inst.adopted = true;
    logLine(`${key}: adopted running engine on 127.0.0.1:${port}`);
  } else {
    const binary = await ensureBinary();
    const dir = instanceDir(key);
    const configFile = path.join(dir, "config.json");
    const dbFile = path.join(dir, "gemini.db");
    fs.writeFileSync(configFile, JSON.stringify({
      host: "127.0.0.1",
      port,
      db_path: dbFile,
      admin_enabled: true,
    }, null, 2), { mode: 0o600 });

    const child = spawn(binary, ["-config", configFile, "-port", String(port), "-db", dbFile], {
      cwd: dir,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        API_KEY: inst.state.apiKey,
        ADMIN_TOKEN: inst.state.adminToken,
      },
    });
    inst.child = child;
    inst.adopted = false;
    try { fs.writeFileSync(path.join(dir, "sidecar.pid"), String(child.pid)); } catch { /* ignore */ }

    if (!g.exitHookRegistered) {
      g.exitHookRegistered = true;
      process.once("exit", () => {
        for (const i of g.instances.values()) {
          try { i.child?.kill("SIGTERM"); } catch { /* already gone */ }
        }
      });
    }

    const onData = (buf) => {
      for (const line of String(buf).split("\n")) {
        if (line.includes(inst.state.apiKey) || line.includes(inst.state.adminToken)) continue;
        if (line.includes("Listening:") || line.includes("Cookie:") || line.includes("Models:")) {
          logLine(`${key}: ${line.trim()}`);
        }
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code, signal) => {
      logLine(`${key}: engine exited (code=${code} signal=${signal})`);
      if (inst.child === child) inst.child = null;
      try { fs.unlinkSync(path.join(dir, "sidecar.pid")); } catch { /* ignore */ }
      if (!g.intentionalStop) {
        inst.lastError = `engine exited (code=${code} signal=${signal})`;
        scheduleReconcile(2000 * 2 ** Math.min(inst.restartAttempts++, 4));
      }
    });
    child.on("error", (error) => {
      inst.lastError = error.message;
      logLine(`${key}: spawn error: ${error.message}`);
    });

    const deadline = Date.now() + HEALTH_TIMEOUT_MS;
    let healthy = false;
    while (Date.now() < deadline) {
      if (await verifyOurServer(port, inst.state.apiKey)) { healthy = true; break; }
      if (!inst.child) break;
      await new Promise((r) => setTimeout(r, 400));
    }
    if (!healthy) throw new Error(inst.lastError || `Gemini Web instance ${key} did not become healthy`);
    inst.restartAttempts = 0;
    inst.lastError = null;
    logLine(`${key}: ready on http://127.0.0.1:${port}`);
  }

  await syncCookie(inst, connection);
  await syncProxy(inst, connection);
  await syncConnectionEndpoint(inst, connection);
  return inst;
}

// Point the 9Router connection at its engine instance (key + base URL are
// generated here, never typed by the user).
async function syncConnectionEndpoint(inst, connection) {
  if (!connection) return;
  const baseUrl = `http://127.0.0.1:${inst.state.port}`;
  if (connection.apiKey === inst.state.apiKey
    && connection.providerSpecificData?.baseUrl === baseUrl) return;
  await updateProviderConnection(connection.id, {
    apiKey: inst.state.apiKey,
    providerSpecificData: { ...connection.providerSpecificData, baseUrl },
    testStatus: "active",
  });
}

async function stopInstance(inst, { removeDir = false } = {}) {
  clearTimeout(inst.restartTimer);
  const child = inst.child;
  inst.child = null;
  if (child && !child.killed) {
    child.kill("SIGTERM");
    await Promise.race([
      new Promise((r) => child.once("exit", r)),
      new Promise((r) => setTimeout(r, 3000)),
    ]);
    if (!child.killed) {
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
    }
  } else if (inst.adopted) {
    try {
      const pid = Number(fs.readFileSync(path.join(instanceDir(inst.key), "sidecar.pid"), "utf8").trim());
      if (pid > 0) process.kill(pid, "SIGTERM");
    } catch { /* already gone */ }
  }
  inst.adopted = false;
  if (removeDir) {
    g.instances.delete(inst.key);
    try { fs.rmSync(instanceDir(inst.key), { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

async function ensureAnonymousConnection() {
  const connections = await getProviderConnections({ provider: "gemini-web" });
  const existing = connections.find((c) => c.providerSpecificData?.managedBy === MANAGED_ANON);
  if (existing) return existing;
  return createProviderConnection({
    provider: "gemini-web",
    authType: "apikey",
    name: "Gemini Web (built-in, anonymous)",
    apiKey: "pending",
    providerSpecificData: { managedBy: MANAGED_ANON },
    testStatus: "active",
  });
}

// One-time migration from the first built-in version (single engine at
// DATA_DIR/gemini-web/gemini.db with its cookie pool): that DB becomes the
// anonymous instance's DB so existing cookies keep working.
function migrateLegacySingleInstance() {
  const legacyDb = path.join(STATE_DIR, "gemini.db");
  const anonDir = instanceDir("anonymous");
  const anonDb = path.join(anonDir, "gemini.db");
  try {
    if (!fs.existsSync(legacyDb) || fs.existsSync(anonDb)) return;
    fs.mkdirSync(anonDir, { recursive: true });
    // Preserve legacy keys/port if the old state file still has them.
    try {
      const legacy = JSON.parse(fs.readFileSync(GLOBAL_STATE_FILE, "utf8"));
      if (legacy.apiKey && !fs.existsSync(path.join(anonDir, "state.json"))) {
        fs.writeFileSync(path.join(anonDir, "state.json"), JSON.stringify({
          apiKey: legacy.apiKey,
          adminToken: legacy.adminToken,
          port: legacy.port || DEFAULT_PORT,
          cookieHash: null,
          proxyHash: null,
        }, null, 2), { mode: 0o600 });
      }
    } catch { /* fresh keys are fine */ }
    fs.renameSync(legacyDb, anonDb);
    for (const suffix of ["-wal", "-shm"]) {
      try { fs.renameSync(legacyDb + suffix, anonDb + suffix); } catch { /* none */ }
    }
    logLine("migrated legacy single-instance DB to anonymous instance");
  } catch (error) {
    logLine(`legacy migration failed: ${error.message}`);
  }
}

// Keep engine instances in sync with 9Router connections.
export async function reconcileGeminiWeb() {
  if (g.reconciling) return g.reconciling;
  g.reconciling = (async () => {
    if (sidecarDisabledByEnv() || !loadEnabled()) return;
    g.intentionalStop = false;

    migrateLegacySingleInstance();
    const anonConnection = await ensureAnonymousConnection();
    await startInstance("anonymous", anonConnection).catch((e) => {
      g.lastError = e.message;
      logLine(`anonymous: start failed: ${e.message}`);
    });

    const connections = await getProviderConnections({ provider: "gemini-web" });
    const accounts = connections.filter(
      (c) => c.providerSpecificData?.managedBy === MANAGED_ACCOUNT,
    );
    const wanted = new Set(["anonymous"]);
    for (const connection of accounts) {
      if (connection.isActive === false) continue;
      wanted.add(connection.id);
      await startInstance(connection.id, connection).catch((e) => {
        logLine(`${connection.name}: start failed: ${e.message}`);
        const inst = g.instances.get(connection.id);
        if (inst) inst.lastError = e.message;
      });
    }
    // Stop instances whose connection was disabled or deleted; deleting
    // the connection also deletes its engine data (cookie copy included).
    for (const inst of [...g.instances.values()]) {
      if (wanted.has(inst.key)) continue;
      const stillExists = accounts.some((c) => c.id === inst.key);
      logLine(`${inst.key}: stopping (${stillExists ? "connection disabled" : "connection deleted"})`);
      await stopInstance(inst, { removeDir: !stillExists });
    }
  })().catch((error) => {
    g.lastError = error.message;
    logLine(`reconcile failed: ${error.message}`);
  }).finally(() => {
    g.reconciling = null;
  });
  return g.reconciling;
}

function scheduleReconcile(delay = RECONCILE_MS) {
  clearTimeout(g.reconcileTimer);
  g.reconcileTimer = setTimeout(() => {
    reconcileGeminiWeb().finally(() => scheduleReconcile());
  }, delay);
  g.reconcileTimer.unref?.();
}

export async function startGeminiWebSidecar() {
  if (sidecarDisabledByEnv() || !loadEnabled()) {
    return { running: false, reason: sidecarDisabledByEnv() ? "disabled by GEMINI_WEB_SIDECAR=0" : "disabled" };
  }
  await reconcileGeminiWeb();
  scheduleReconcile();
  return { running: true };
}

export async function stopGeminiWebSidecar() {
  g.intentionalStop = true;
  clearTimeout(g.reconcileTimer);
  for (const inst of [...g.instances.values()]) {
    await stopInstance(inst);
  }
  return { running: false };
}

export async function setGeminiWebEnabled(enabled) {
  g.enabled = enabled === true;
  saveEnabled();
  if (g.enabled) return startGeminiWebSidecar();
  return stopGeminiWebSidecar();
}

// Add a Google account: creates a normal 9Router connection (the account
// pool then owns rotation/cooldowns) and starts its engine instance.
export async function addGeminiWebAccount({ name, cookie, authuser }) {
  if (!cookie || typeof cookie !== "string" || !cookie.trim()) {
    throw new Error("Cookie string is required");
  }
  if (!loadEnabled() || sidecarDisabledByEnv()) {
    throw new Error("Built-in Gemini Web is disabled");
  }
  const connection = await createProviderConnection({
    provider: "gemini-web",
    authType: "apikey",
    name: (name || "").trim() || "Gemini Web account",
    apiKey: "pending",
    providerSpecificData: {
      managedBy: MANAGED_ACCOUNT,
      geminiCookie: cookie.trim(),
      geminiAuthuser: Number(authuser) || 0,
      connectionProxyEnabled: false,
      connectionProxyUrl: "",
      connectionNoProxy: "",
    },
    testStatus: "unknown",
  });
  await reconcileGeminiWeb();
  const inst = g.instances.get(connection.id);
  const health = inst ? await fetchHealth(inst.state.port, 1500) : null;
  return {
    connectionId: connection.id,
    name: connection.name,
    running: !!health,
    models: health?.models || [],
    error: inst?.lastError || null,
  };
}

export async function getGeminiWebStatus() {
  const connections = await getProviderConnections({ provider: "gemini-web" }).catch(() => []);
  const byId = new Map(connections.map((c) => [c.id, c]));
  const anon = connections.find((c) => c.providerSpecificData?.managedBy === MANAGED_ANON);
  const instances = [];
  for (const inst of g.instances.values()) {
    const connection = inst.key === "anonymous" ? anon : byId.get(inst.key);
    const health = inst.state.port ? await fetchHealth(inst.state.port, 1200) : null;
    instances.push({
      key: inst.key,
      connectionId: connection?.id || null,
      name: connection?.name || inst.key,
      kind: inst.key === "anonymous" ? "anonymous" : "account",
      running: !!health,
      version: health?.version || null,
      port: inst.state.port,
      models: health?.models || [],
      proxyAssigned: !!(connection?.providerSpecificData?.proxyPoolId
        || connection?.providerSpecificData?.connectionProxyUrl),
      lastError: inst.lastError,
    });
  }
  return {
    enabled: loadEnabled() && !sidecarDisabledByEnv(),
    disabledByEnv: sidecarDisabledByEnv(),
    bundledVersion: GEMINI_WEB_VERSION,
    downloading: g.download.downloading,
    downloadProgress: g.download.progress,
    instances,
    lastError: g.lastError,
    logs: g.logs.slice(-20),
  };
}
