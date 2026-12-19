import { NextResponse } from "next/server";
import {
  deleteGeminiWebCookie,
  toggleGeminiWebCookie,
} from "@/lib/geminiWeb/manager.js";

export async function DELETE(request, { params }) {
  try {
    const { id } = await params;
    return NextResponse.json(await deleteGeminiWebCookie(id));
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 502 });
  }
}

export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const { action } = await request.json().catch(() => ({}));
    if (action !== "toggle") {
      return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
    }
    return NextResponse.json(await toggleGeminiWebCookie(id));
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 502 });
  }
}
