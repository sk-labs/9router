import { NextResponse } from "next/server";
import { addGeminiWebAccount } from "@/lib/geminiWeb/manager.js";

// Add a Google account as a normal 9Router connection. The cookie is
// stored server-side in the connection and synced into that account's
// built-in engine instance; it is never returned to clients. Rotation,
// priority, cooldowns and proxy-pool assignment then work exactly like
// every other provider connection.
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    return NextResponse.json(await addGeminiWebAccount(body), { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
}
