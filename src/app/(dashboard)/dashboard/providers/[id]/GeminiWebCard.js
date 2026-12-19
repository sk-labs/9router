"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import PropTypes from "prop-types";
import { Button, Badge, Card, Input, Toggle } from "@/shared/components";

// Built-in Gemini Web: 9Router runs gemini-web2api-go itself (downloaded,
// auto-started, connection auto-created). The only thing the user supplies
// is Google account cookies, managed here against the sidecar's cookie pool.
export default function GeminiWebCard({ onConnectionChanged }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [label, setLabel] = useState("");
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

  const act = async (name, fn) => {
    setBusy(name);
    setError("");
    try {
      await fn();
      const data = await refresh();
      if (data?.connectionId) onConnectionChanged?.();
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

  const addCookie = () => act("addCookie", async () => {
    const res = await fetch("/api/gemini-web/cookies", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label, cookie, authuser: Number(authuser) || 0 }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    setCookie("");
    setLabel("");
  });

  const cookieAction = (id, action) => act(`${action}-${id}`, async () => {
    const res = action === "delete"
      ? await fetch(`/api/gemini-web/cookies/${id}`, { method: "DELETE" })
      : await fetch(`/api/gemini-web/cookies/${id}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  });

  const cookies = status?.cookies?.items || [];
  const running = status?.running;
  const healthBadge = (health) => {
    if (health === "ok") return <Badge variant="success">healthy</Badge>;
    if (health === "dead") return <Badge variant="error">cookie expired</Badge>;
    if (health === "disabled") return <Badge variant="default">disabled</Badge>;
    return <Badge variant="default">not checked yet</Badge>;
  };

  return (
    <Card>
      <div className="mb-1 flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold">Built-in Gemini Web</h2>
        {status && (running
          ? <Badge variant="success">running{status.version ? ` · v${status.version}` : ""}</Badge>
          : <Badge variant="error">stopped</Badge>)}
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
          {running ? (
            <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => postAction("restart")}>
              {busy === "restart" ? "Restarting…" : "Restart"}
            </Button>
          ) : (
            <Button size="sm" disabled={!!busy || status?.disabledByEnv} onClick={() => postAction("start")}>
              {busy === "start" ? "Starting…" : "Start"}
            </Button>
          )}
        </div>
      </div>
      <p className="mb-4 text-xs leading-relaxed text-text-muted">
        9Router runs the Gemini Web engine (gemini-web2api-go) for you — nothing to install or
        start separately. The connection below is created automatically; clients use their single
        9Router API key with <code>gemini-web/&lt;model&gt;</code>. Without cookies you get the two
        anonymous Flash models. Add a Google account cookie to unlock Hydrogen, thinking, image,
        music and canvas — a paid/Ultra account also unlocks Neon, Carbon and video.
      </p>

      {status?.disabledByEnv && (
        <p className="mb-3 text-xs text-red-600 dark:text-yellow-400">
          Disabled by GEMINI_WEB_SIDECAR=0 in the server environment.
        </p>
      )}
      {(error || status?.lastError) && (
        <p className="mb-3 break-words text-xs text-red-500">{error || status.lastError}</p>
      )}
      {running && status.models?.length > 0 && (
        <p className="mb-4 text-xs text-text-muted">
          Available now: {status.models.join(", ")}
        </p>
      )}

      <h3 className="mb-2 text-sm font-semibold">
        Google account cookies{status?.cookies ? ` (${status.cookies.enabled}/${status.cookies.total} enabled)` : ""}
      </h3>
      {cookies.length === 0 ? (
        <p className="mb-3 text-xs text-text-muted">No cookies yet — running anonymously.</p>
      ) : (
        <div className="mb-3 flex flex-col gap-2">
          {cookies.map((c) => (
            <div key={c.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-accent/20 px-3 py-2">
              <span className="text-sm font-medium">{c.label || `Account #${c.id}`}</span>
              {healthBadge(c.health)}
              <span className="text-xs text-text-muted">
                {c.cookie_count} cookies{c.has_osid ? "" : " · missing OSID"}
                {c.authuser ? ` · /u/${c.authuser}` : ""}
                {c.last_error ? ` · ${c.last_error}` : ""}
              </span>
              <div className="ml-auto flex gap-2">
                <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => cookieAction(c.id, "toggle")}>
                  {c.status === "enabled" ? "Disable" : "Enable"}
                </Button>
                <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => cookieAction(c.id, "delete")}>
                  Delete
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-3 sm:flex-row">
          <Input
            label="Label (optional)"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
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
            ~30 minutes. The cookie is stored only in the built-in engine&apos;s local database and
            is never shown again.
          </p>
        </div>
        <div className="flex gap-2">
          <Button disabled={!cookie.trim() || !!busy || !running} onClick={addCookie}>
            {busy === "addCookie" ? "Adding…" : "Add cookie"}
          </Button>
          <Button
            variant="secondary"
            disabled={!!busy || !running || cookies.length === 0}
            onClick={() => postAction("checkCookies")}
          >
            {busy === "checkCookies" ? "Checking…" : "Check cookies"}
          </Button>
        </div>
      </div>
    </Card>
  );
}

GeminiWebCard.propTypes = {
  onConnectionChanged: PropTypes.func,
};
