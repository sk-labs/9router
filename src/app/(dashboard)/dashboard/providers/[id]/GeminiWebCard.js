"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import PropTypes from "prop-types";
import { Button, Badge, Card, Input, Toggle } from "@/shared/components";

// Built-in Gemini Web, integrated with 9Router's own systems:
//  - each Google account is a normal connection below (account pool,
//    rotation, priority, cooldowns, testing all native);
//  - proxies come from 9Router Proxy Pools — assign one to a connection
//    in its settings and it is synced into that account's engine;
//  - one anonymous connection is always available with no cookie.
// This card only adds accounts and shows engine instance status.
export default function GeminiWebCard({ onConnectionChanged }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [name, setName] = useState("");
  const [cookie, setCookie] = useState("");
  const [authuser, setAuthuser] = useState("0");
  const pollRef = useRef(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/gemini-web");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setStatus(data);
      setError("");
      return data;
    } catch (e) {
      setError(e.message);
      return null;
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial status fetch
    refresh();
    pollRef.current = setInterval(refresh, 5000);
    return () => clearInterval(pollRef.current);
  }, [refresh]);

  const act = async (actionName, fn) => {
    setBusy(actionName);
    setError("");
    try {
      await fn();
      await refresh();
      onConnectionChanged?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  };

  const postAction = (action, extra = {}) => act(action, async () => {
    const res = await fetch("/api/gemini-web", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...extra }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  });

  const addAccount = () => act("addAccount", async () => {
    const res = await fetch("/api/gemini-web/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, cookie, authuser: Number(authuser) || 0 }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    setCookie("");
    setName("");
  });

  const instances = status?.instances || [];
  const anyRunning = instances.some((i) => i.running);

  return (
    <Card>
      <div className="mb-1 flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold">Built-in Gemini Web</h2>
        {status && (anyRunning
          ? <Badge variant="success">engine running · v{status.bundledVersion}</Badge>
          : <Badge variant="error">engine stopped</Badge>)}
        {status?.downloading && (
          <Badge variant="default">downloading engine… {status.downloadProgress}%</Badge>
        )}
        <div className="ml-auto flex items-center gap-3">
          <Toggle
            size="sm"
            label="Auto-start with 9Router"
            checked={!!status?.enabled}
            disabled={!status || status.disabledByEnv || busy === "setEnabled"}
            onChange={(enabled) => postAction("setEnabled", { enabled })}
          />
          <Button size="sm" variant="secondary" disabled={!!busy || status?.disabledByEnv} onClick={() => postAction("restart")}>
            {busy === "restart" ? "Restarting…" : "Restart engine"}
          </Button>
        </div>
      </div>
      <p className="mb-4 text-xs leading-relaxed text-text-muted">
        9Router runs the Gemini Web engine (gemini-web2api-go) itself — nothing to install or
        start separately, and clients use their single 9Router API key with{" "}
        <code>gemini-web/&lt;model&gt;</code>. Each Google account you add becomes a normal
        connection below, so 9Router&apos;s account pool rotates across accounts with priority and
        cooldowns. Assign a proxy from <strong>Proxy Pools</strong> in a connection&apos;s
        settings and it is used for that account&apos;s Google traffic automatically. The
        anonymous connection works with no cookie (Flash models only).
      </p>

      {status?.disabledByEnv && (
        <p className="mb-3 text-xs text-red-600 dark:text-yellow-400">
          Disabled by GEMINI_WEB_SIDECAR=0 in the server environment.
        </p>
      )}
      {(error || status?.lastError) && (
        <p className="mb-3 break-words text-xs text-red-500">{error || status.lastError}</p>
      )}

      {instances.length > 0 && (
        <div className="mb-4 flex flex-col gap-2">
          {instances.map((inst) => (
            <div key={inst.key} className="flex flex-wrap items-center gap-2 rounded-lg border border-accent/20 px-3 py-2">
              <span className="text-sm font-medium">{inst.name}</span>
              {inst.running
                ? <Badge variant="success">running</Badge>
                : <Badge variant="error">stopped</Badge>}
              <span className="text-xs text-text-muted">
                {inst.kind === "anonymous" ? "no cookie" : "Google account"}
                {inst.proxyAssigned ? " · proxy assigned" : " · direct"}
                {inst.models?.length ? ` · ${inst.models.length} models` : ""}
                {inst.lastError ? ` · ${inst.lastError}` : ""}
              </span>
            </div>
          ))}
        </div>
      )}

      <h3 className="mb-2 text-sm font-semibold">Add Google account</h3>
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-3 sm:flex-row">
          <Input
            label="Account name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="me@gmail.com"
            className="flex-1"
          />
          <Input
            label="Account index (/u/N)"
            value={authuser}
            onChange={(e) => setAuthuser(e.target.value)}
            placeholder="0"
            className="sm:w-36"
          />
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium" htmlFor="gemini-web-cookie">
            Cookie string
          </label>
          <textarea
            id="gemini-web-cookie"
            value={cookie}
            onChange={(e) => setCookie(e.target.value)}
            placeholder="SID=…; HSID=…; SSID=…; APISID=…; SAPISID=…; OSID=…; __Secure-1PSID=…"
            rows={3}
            className="w-full rounded-lg border border-accent/30 bg-transparent px-3 py-2 text-sm"
          />
          <p className="mt-1 text-xs leading-relaxed text-text-muted">
            On gemini.google.com (signed in), open DevTools → Network, click any request, and copy
            the full <code>cookie</code> request header — it must include <code>OSID</code> and{" "}
            <code>SAPISID</code>. Firefox export lasts longest; Chrome cookies often die within
            ~30 minutes. Add as many accounts as you like — each becomes its own connection below.
            The cookie is stored server-side only and never shown again.
          </p>
        </div>
        <div>
          <Button disabled={!cookie.trim() || !!busy || !status?.enabled} onClick={addAccount}>
            {busy === "addAccount" ? "Adding account…" : "Add account"}
          </Button>
        </div>
      </div>
    </Card>
  );
}

GeminiWebCard.propTypes = {
  onConnectionChanged: PropTypes.func,
};
