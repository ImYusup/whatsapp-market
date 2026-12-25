// app/api/test/invite/route.ts
import { NextRequest, NextResponse } from "next/server";
import { generateInviteLink } from "@/lib/telegram/invite";
import { getChannelConfig, normalizeProduct } from "@/lib/telegram/channels";

// Test-only endpoint. It mints a real single-use invite, so it requires
// the same bearer secret as the cron routes. Never leave it open.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const authHeader = req.headers.get("authorization");

  if (!secret || authHeader !== `Bearer ${secret}`) {
    return NextResponse.json(
      { ok: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const productParam = req.nextUrl.searchParams.get("product");
  const product = normalizeProduct(productParam);
  if (!product) {
    return NextResponse.json(
      {
        ok: false,
        error: "Unknown product. Use ?product=trendsignal or ?product=a1signal",
      },
      { status: 400 }
    );
  }

  try {
    const config = getChannelConfig(product);
    const result = await generateInviteLink({
      product,
      memberLimit: 1,
      expireHours: 48,
      name: `${config.invitePrefix}Test-${Date.now()}`,
    });

    return NextResponse.json({
      ok: true,
      ...result,
      product,
    });
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      },
      { status: 500 }
    );
  }
}
