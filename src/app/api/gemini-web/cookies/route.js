import { NextResponse } from "next/server";
import {
  listGeminiWebCookies,
  addGeminiWebCookie,
} from "@/lib/geminiWeb/manager.js";

// Cookie pool of the built-in Gemini Web sidecar. List responses are the
// upstream masked view (no cookie values); adds go straight to the
// sidecar's admin API and are never logged or echoed back.
export async function GET() {
  try {
    return NextResponse.json(await listGeminiWebCookies());
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 502 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const result = await addGeminiWebCookie(body);
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
}
