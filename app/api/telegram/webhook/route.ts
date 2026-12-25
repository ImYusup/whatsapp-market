// app/api/telegram/webhook/route.ts

import { NextRequest, NextResponse } from "next/server";
import { google } from "googleapis";
import { sendTelegramMessage } from "@/lib/telegram/bot";
import { MSG } from "@/lib/telegram/commands-text";
import { formatSignalTelegram, formatTfSummary } from "@/lib/telegram/format";
import { getLastSignal, getAllLastSignals } from "@/lib/telegram/signals-store";
import {
  getTelegramSubscriptionStatuses,
  isActiveTelegramUser,
} from "@/lib/telegram/access";
import {
  getChannelConfig,
  productFromInviteName,
  PRODUCT_KEYS,
  type ProductKey,
} from "@/lib/telegram/channels";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// ============================================================
// SHEET: save telegram_user_id saat user join channel
// ============================================================

async function saveTelegramUserId(
  subscriberId: string,
  telegramUserId: string,
  inviteLinkName: string,
  product: ProductKey = "trendsignal"
) {
  const email = process.env.GOOGLE_CLIENT_EMAIL;
  const key = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, "\n");
  const sheetId = process.env.GOOGLE_SHEET_ID;

  if (!email || !key || !sheetId) {
    console.error("[TG] Google Sheets env missing");
    return;
  }

  const auth = new google.auth.JWT({
    email,
    key,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });

  const sheets = google.sheets({ version: "v4", auth });

  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: sheetId,
    range: "Subscribers!A:J",
  });

  const rows = res.data.values || [];
  if (rows.length <= 1) return;

  for (let i = 1; i < rows.length; i++) {
    const rowSubscriberId = rows[i][0] || "";

    if (rowSubscriberId === subscriberId) {
      const rowNumber = i + 1;

      // F: telegram_user_id (shared by both products)
      // G/H: trendsignal invite/joined, I/J: a1signal invite/joined.
      // Update F separately so joining one channel never overwrites
      // the other product's invite/joined columns.
      const joinedAt = new Date().toISOString();
      const inviteRange =
        product === "a1signal"
          ? `Subscribers!I${rowNumber}:J${rowNumber}`
          : `Subscribers!G${rowNumber}:H${rowNumber}`;

      await sheets.spreadsheets.values.update({
        spreadsheetId: sheetId,
        range: `Subscribers!F${rowNumber}`,
        valueInputOption: "USER_ENTERED",
        requestBody: { values: [[telegramUserId]] },
      });

      await sheets.spreadsheets.values.update({
        spreadsheetId: sheetId,
        range: inviteRange,
        valueInputOption: "USER_ENTERED",
        requestBody: {
          values: [[inviteLinkName, joinedAt]],
        },
      });

      console.log("✅ telegram_user_id saved:", {
        subscriberId,
        telegramUserId,
        product,
        rowNumber,
      });
      return;
    }
  }

  console.warn("[TG] subscriberId not found in sheet:", subscriberId);
}

// ============================================================
// COMMAND HELPERS
// ============================================================

function parseCommand(text: string): { cmd: string; args: string } {
  const raw = (text || "").trim();
  const withoutSlash = raw.startsWith("/") ? raw.slice(1) : raw;
  const [head, ...rest] = withoutSlash.split(/\s+/);
  const cmd = (head || "").split("@")[0].toLowerCase();
  return { cmd, args: rest.join(" ") };
}

async function requireActive(chatId: number, userId: number) {
  // Bot signal commands are TrendSignal-only; an A1Signal-only
  // subscriber must not receive them.
  const ok = await isActiveTelegramUser(userId, "trendsignal");
  if (!ok) {
    await sendTelegramMessage(chatId, MSG.needSub);
    return false;
  }
  return true;
}

async function sendMarket(chatId: number, market: string) {
  const signal = await getLastSignal(market);
  if (!signal) {
    await sendTelegramMessage(chatId, MSG.noSignal);
    return;
  }
  await sendTelegramMessage(chatId, formatSignalTelegram(signal));
}

// ============================================================
// POST webhook
// ============================================================

export async function POST(req: NextRequest) {
  try {
    const update = await req.json();

    // ========================================================
    // 1) CHANNEL JOIN EVENT (chat_member)
    // ========================================================
    const chatMember = update.chat_member;

    if (chatMember) {
      const newMember = chatMember.new_chat_member;
      const oldMember = chatMember.old_chat_member;

      const newStatus = newMember?.status;
      const oldStatus = oldMember?.status;
      const userId = newMember?.user?.id;
      const inviteName = chatMember.invite_link?.name || "";

      console.log("[TG] chat_member update:", {
        userId,
        oldStatus,
        newStatus,
        inviteName,
      });

      // User baru join
      if (
        userId &&
        (newStatus === "member" || newStatus === "administrator") &&
        oldStatus !== "member" &&
        oldStatus !== "administrator"
      ) {
        // Invite names: SUB-{subscriberId} (TrendSignal),
        // A1-{subscriberId} (A1Signal).
        const parsed = productFromInviteName(inviteName);
        if (parsed) {
          await saveTelegramUserId(
            parsed.subscriberId,
            String(userId),
            inviteName,
            parsed.product
          );
        } else {
          console.warn(
            "[TG] join without matching invite name:",
            inviteName
          );
        }
      }

      return NextResponse.json({ ok: true });
    }

    // ========================================================
    // 2) PRIVATE MESSAGE / COMMANDS
    // ========================================================
    const message = update.message || update.edited_message;

    if (!message?.chat?.id || !message.text) {
      return NextResponse.json({ ok: true });
    }

    const chatId = message.chat.id;
    const userId = message.from?.id as number;
    const { cmd } = parseCommand(message.text);

    console.log("[TG]", { chatId, userId, cmd });

    switch (cmd) {
      case "start":
        await sendTelegramMessage(chatId, MSG.start);
        break;

      case "help":
        await sendTelegramMessage(chatId, MSG.help);
        break;

      case "profile":
        await sendTelegramMessage(chatId, MSG.profile);
        break;

      case "subscribe":
        await sendTelegramMessage(chatId, MSG.subscribe);
        break;

      case "status": {
        const statuses = await getTelegramSubscriptionStatuses(userId);
        const lines = ["<b>Your subscription status</b>", ""];
        for (const key of PRODUCT_KEYS) {
          const config = getChannelConfig(key);
          const st = statuses[key];
          lines.push(
            st.active
              ? `✅ <b>${config.displayName}</b>: ACTIVE until ${
                  st.expiredAt
                    ? new Date(st.expiredAt).toLocaleDateString("en-GB", {
                        timeZone: "Asia/Jakarta",
                      })
                    : "-"
                }`
              : `❌ <b>${config.displayName}</b>: NOT ACTIVE`
          );
        }
        lines.push("", "Use /subscribe for payment info.");
        await sendTelegramMessage(chatId, lines.join("\n"));
        break;
      }

      case "signal": {
        if (!(await requireActive(chatId, userId))) break;
        const all = await getAllLastSignals();
        if (!all.length) {
          await sendTelegramMessage(chatId, MSG.noSignal);
          break;
        }
        for (const sig of all) {
          await sendTelegramMessage(chatId, formatSignalTelegram(sig));
        }
        break;
      }

      case "gold":
      case "xauusd":
        if (!(await requireActive(chatId, userId))) break;
        await sendMarket(chatId, "XAU/USD");
        break;

      case "btc":
        if (!(await requireActive(chatId, userId))) break;
        await sendMarket(chatId, "BTC/USD");
        break;

      case "eth":
        if (!(await requireActive(chatId, userId))) break;
        await sendMarket(chatId, "ETH/USD");
        break;

      case "bnb":
        if (!(await requireActive(chatId, userId))) break;
        await sendMarket(chatId, "BNB/USD");
        break;

      case "sol":
        if (!(await requireActive(chatId, userId))) break;
        await sendMarket(chatId, "SOL/USD");
        break;

      case "tf15":
      case "tf30":
      case "tf1h": {
        if (!(await requireActive(chatId, userId))) break;
        const tf =
          cmd === "tf15" ? "15M" : cmd === "tf30" ? "30M" : "1H";
        const all = await getAllLastSignals();
        if (!all.length) {
          await sendTelegramMessage(chatId, MSG.noSignal);
          break;
        }
        await sendTelegramMessage(chatId, formatTfSummary(all, tf));
        break;
      }

      default:
        break;
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[TG] webhook error:", error);
    return NextResponse.json({ ok: true });
  }
}

export async function GET() {
  return NextResponse.json({ ok: true, service: "telegram-webhook" });
}