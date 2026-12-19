import { NextResponse } from "next/server";
import {
  getGeminiWebStatus,
  startGeminiWebSidecar,
  stopGeminiWebSidecar,
  setGeminiWebEnabled,
  checkGeminiWebCookies,
} from "@/lib/geminiWeb/manager.js";

// Built-in Gemini Web sidecar control. Dashboard-authenticated by the
// proxy guard like the other /api/* management routes; the sidecar's own
// API key / admin token never leave the server.
export async function GET() {
  try {
    return NextResponse.json(await getGeminiWebStatus());
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const { action, enabled } = await request.json().catch(() => ({}));
    switch (action) {
      case "start":
        await startGeminiWebSidecar();
        break;
      case "stop":
        await stopGeminiWebSidecar();
        break;
      case "restart":
        await stopGeminiWebSidecar();
        await startGeminiWebSidecar();
        break;
      case "setEnabled":
        await setGeminiWebEnabled(enabled === true);
        break;
      case "checkCookies":
        await checkGeminiWebCookies();
        break;
      default:
        return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
    }
    return NextResponse.json(await getGeminiWebStatus());
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
