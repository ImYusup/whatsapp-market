// app/api/subscription/route.ts

import { NextRequest } from "next/server";
import { google } from "googleapis";
import crypto from "crypto";

import {
  sendAlreadyActiveText,
  sendRenewedText,
  sendStatusText,
  sendSubscriptionActivatedInvite,
} from "@/lib/whatsapp/sender";
import { generateInviteLink } from "@/lib/telegram/invite";
import {
  getChannelConfig,
  normalizeProduct,
  productFromSheetCell,
  type ProductKey,
} from "@/lib/telegram/channels";

// ============================================================
// ENV
// ============================================================

const GOOGLE_CLIENT_EMAIL = process.env.GOOGLE_CLIENT_EMAIL;
const GOOGLE_PRIVATE_KEY = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, "\n");
const GOOGLE_SHEET_ID = process.env.GOOGLE_SHEET_ID;

// ============================================================
// SHEET NAMES
// ============================================================

const SHEETS = {
  subscribers: "Subscribers",
  subscriptions: "Subscriptions",
  renewalHistory: "Renewal_History",
} as const;

// ============================================================
// GOOGLE SHEETS CLIENT
// ============================================================

function getSheetsClient() {
  if (!GOOGLE_CLIENT_EMAIL || !GOOGLE_PRIVATE_KEY || !GOOGLE_SHEET_ID) {
    throw new Error("Google Sheets environment variables are not configured");
  }

  const auth = new google.auth.JWT({
    email: GOOGLE_CLIENT_EMAIL,
    key: GOOGLE_PRIVATE_KEY,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });

  return google.sheets({ version: "v4", auth });
}

// ============================================================
// HELPERS
// ============================================================

function generateId(prefix: string) {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
}

function normalizePhone(phone: string) {
  let value = phone.replace(/\D/g, "");
  if (value.startsWith("08")) value = "62" + value.substring(1);
  if (value.startsWith("8")) value = "62" + value;
  return value;
}

function normalizeName(name?: string) {
  return name?.trim() || "";
}

function addOneMonth(date: Date) {
  const result = new Date(date);
  result.setMonth(result.getMonth() + 1);
  return result;
}

// ============================================================
// READ / APPEND SHEET
// ============================================================

async function readSheet(sheetName: string) {
  const sheets = getSheetsClient();
  const response = await sheets.spreadsheets.values.get({
    spreadsheetId: GOOGLE_SHEET_ID!,
    range: `${sheetName}!A:Z`,
  });
  return response.data.values || [];
}

async function appendSheet(sheetName: string, values: string[][]) {
  const sheets = getSheetsClient();
  await sheets.spreadsheets.values.append({
    spreadsheetId: GOOGLE_SHEET_ID!,
    range: `${sheetName}!A:Z`,
    valueInputOption: "USER_ENTERED",
    insertDataOption: "INSERT_ROWS",
    requestBody: { values },
  });
}

// ============================================================
// FIND SUBSCRIBER
// ============================================================

async function findSubscriber(phone: string) {
  const rows = await readSheet(SHEETS.subscribers);
  if (rows.length <= 1) return null;

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const rowPhone = normalizePhone(row[1] || "");

    if (rowPhone === phone) {
      return {
        rowNumber: i + 1,
        subscriberId: row[0] || "",
        phone: rowPhone,
        name: row[2] || "",
        createdAt: row[3] || "",
        status: row[4] || "",
        telegramUserId: row[5] || "",
        trendsignalJoinedAt: row[7] || "",
        a1signalJoinedAt: row[9] || "",
      };
    }
  }
  return null;
}

// ============================================================
// FIND ACTIVE SUBSCRIPTION
// ============================================================

async function findActiveSubscription(
  subscriberId: string,
  product: ProductKey = "trendsignal"
) {
  const rows = await readSheet(SHEETS.subscriptions);
  if (rows.length <= 1) return null;

  const now = new Date();

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const rowSubscriberId = row[1] || "";
    const expiredAt = row[3] || "";
    const status = row[4] || "";

    if (rowSubscriberId !== subscriberId || status !== "ACTIVE") continue;
    if (productFromSheetCell(row[5]) !== product) continue;

    const expiration = new Date(expiredAt);
    if (Number.isNaN(expiration.getTime())) continue;
    if (expiration > now) {
      return {
        rowNumber: i + 1,
        subscriptionId: row[0] || "",
        subscriberId: rowSubscriberId,
        startAt: row[2] || "",
        expiredAt,
        status,
        product,
      };
    }
  }
  return null;
}

// ============================================================
// SUBSCRIBE (sheet only — WA dikirim di POST handler)
// ============================================================

async function subscribe(
  phone: string,
  name: string,
  product: ProductKey = "trendsignal"
) {
  const now = new Date();
  let subscriber = await findSubscriber(phone);
  let subscriberCreated = false;

  if (!subscriber) {
    subscriber = {
      rowNumber: 0,
      subscriberId: generateId("SUB"),
      phone,
      name,
      createdAt: now.toISOString(),
      status: "ACTIVE",
      telegramUserId: "",
      trendsignalJoinedAt: "",
      a1signalJoinedAt: "",
    };

    await appendSheet(SHEETS.subscribers, [
      [
        subscriber.subscriberId,
        subscriber.phone,
        subscriber.name,
        subscriber.createdAt,
        subscriber.status,
      ],
    ]);

    subscriberCreated = true;
    console.log("✅ SUBSCRIBER CREATED:", subscriber.subscriberId);
  }

  const activeSubscription = await findActiveSubscription(
    subscriber.subscriberId,
    product
  );

  if (activeSubscription) {
    console.log("ℹ️ SUBSCRIPTION ALREADY ACTIVE");
    return {
      ok: true,
      action: "ALREADY_ACTIVE" as const,
      product,
      subscriber,
      subscription: activeSubscription,
      subscriberCreated,
    };
  }

  const startAt = now;
  const expiredAt = addOneMonth(startAt);

  const subscription = {
    subscriptionId: generateId("SUBSCRIPTION"),
    subscriberId: subscriber.subscriberId,
    startAt: startAt.toISOString(),
    expiredAt: expiredAt.toISOString(),
    status: "ACTIVE",
    product,
  };

  await appendSheet(SHEETS.subscriptions, [
    [
      subscription.subscriptionId,
      subscription.subscriberId,
      subscription.startAt,
      subscription.expiredAt,
      subscription.status,
      subscription.product,
    ],
  ]);

  console.log("✅ SUBSCRIPTION CREATED:", subscription.subscriptionId);

  return {
    ok: true,
    action: "SUBSCRIBED" as const,
    product,
    subscriber,
    subscription,
    subscriberCreated,
  };
}

// ============================================================
// RENEW
// ============================================================

async function renew(phone: string, product: ProductKey = "trendsignal") {
  const subscriber = await findSubscriber(phone);

  if (!subscriber) {
    return { ok: false, action: "SUBSCRIBER_NOT_FOUND" as const, product };
  }

  const rows = await readSheet(SHEETS.subscriptions);
  if (rows.length <= 1) {
    return { ok: false, action: "SUBSCRIPTION_NOT_FOUND" as const, product };
  }

  let latestSubscription: {
    rowNumber: number;
    subscriptionId: string;
    subscriberId: string;
    startAt: string;
    expiredAt: string;
    status: string;
    product: ProductKey;
  } | null = null;

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if ((row[1] || "") !== subscriber.subscriberId) continue;
    if (productFromSheetCell(row[5]) !== product) continue;

    latestSubscription = {
      rowNumber: i + 1,
      subscriptionId: row[0] || "",
      subscriberId: row[1] || "",
      startAt: row[2] || "",
      expiredAt: row[3] || "",
      status: row[4] || "",
      product,
    };
  }

  if (!latestSubscription) {
    return { ok: false, action: "SUBSCRIPTION_NOT_FOUND" as const, product };
  }

  const wasExpired =
    latestSubscription.status !== "ACTIVE" ||
    new Date(latestSubscription.expiredAt) <= new Date();

  const now = new Date();
  const oldExpiredAt = new Date(latestSubscription.expiredAt);
  const baseDate = oldExpiredAt > now ? oldExpiredAt : now;
  const newExpiredAt = addOneMonth(baseDate);

  const sheets = getSheetsClient();

  await sheets.spreadsheets.values.update({
    spreadsheetId: GOOGLE_SHEET_ID!,
    range: `${SHEETS.subscriptions}!D${latestSubscription.rowNumber}:F${latestSubscription.rowNumber}`,
    valueInputOption: "USER_ENTERED",
    requestBody: {
      values: [[newExpiredAt.toISOString(), "ACTIVE", product]],
    },
  });

  await appendSheet(SHEETS.renewalHistory, [
    [
      generateId("RENEWAL"),
      subscriber.subscriberId,
      latestSubscription.subscriptionId,
      latestSubscription.expiredAt,
      newExpiredAt.toISOString(),
      now.toISOString(),
      "SUCCESS",
      product,
    ],
  ]);

  return {
    ok: true,
    action: "RENEWED" as const,
    product,
    wasExpired,
    subscriber,
    subscription: {
      ...latestSubscription,
      expiredAt: newExpiredAt.toISOString(),
      status: "ACTIVE",
    },
  };
}

// ============================================================
// STATUS
// ============================================================

async function getStatus(phone: string, product: ProductKey = "trendsignal") {
  const subscriber = await findSubscriber(phone);

  if (!subscriber) {
    return {
      ok: true,
      action: "NOT_SUBSCRIBED" as const,
      product,
      subscriber: null,
      subscription: null,
    };
  }

  const subscription = await findActiveSubscription(
    subscriber.subscriberId,
    product
  );

  if (!subscription) {
    const rows = await readSheet(SHEETS.subscriptions);
    const everSubscribed = rows
      .slice(1)
      .some(
        (row) =>
          (row[1] || "") === subscriber.subscriberId &&
          productFromSheetCell(row[5]) === product
      );
    return {
      ok: true,
      action: everSubscribed
        ? ("EXPIRED" as const)
        : ("NOT_SUBSCRIBED" as const),
      product,
      subscriber,
      subscription: null,
    };
  }

  return {
    ok: true,
    action: "ACTIVE" as const,
    product,
    subscriber,
    subscription,
  };
}

// ============================================================
// HELPER: safe WA send
// ============================================================

async function safeNotify(
  fn: () => Promise<unknown>
): Promise<{ ok: boolean; type: string; error?: string }> {
  try {
    await fn();
    return { ok: true, type: "text" };
  } catch (err) {
    console.error("WA notify failed:", err);
    return {
      ok: false,
      type: "text",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// ============================================================
// POST /api/subscription
// ============================================================

export async function POST(req: NextRequest) {
  console.log("========== SUBSCRIPTION API ==========");

  // Admin-only: accept Bearer ADMIN_SECRET or Bearer CRON_SECRET.
  // Tolerate env values saved with a "Bearer " prefix or stray spaces.
  const secrets = [process.env.ADMIN_SECRET, process.env.CRON_SECRET]
    .map((value) => (value || "").trim().replace(/^Bearer\s+/i, "").trim())
    .filter(Boolean);
  if (secrets.length > 0) {
    const auth = (req.headers.get("authorization") || "").trim();
    const token = auth.replace(/^Bearer\s+/i, "").trim();
    if (!secrets.includes(token)) {
      return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
    }
  }

  try {
    const body = await req.json();
    const action = String(body?.action || "").trim().toUpperCase();
    const phone = normalizePhone(String(body?.phone || ""));
    const name = normalizeName(body?.name);
    const product = normalizeProduct(body?.product);
    const productName = product ? getChannelConfig(product).displayName : "";

    console.log("SUBSCRIPTION REQUEST:", { action, phone, name, product });

    if (!product) {
      return Response.json(
        {
          ok: false,
          error: "Unknown product. Use trendsignal or a1signal.",
        },
        { status: 400 }
      );
    }

    if (!phone) {
      return Response.json({ ok: false, error: "Phone is required" }, { status: 400 });
    }

    if (!["SUBSCRIBE", "RENEW", "STATUS"].includes(action)) {
      return Response.json(
        {
          ok: false,
          error: "Invalid subscription action",
          allowedActions: ["SUBSCRIBE", "RENEW", "STATUS"],
        },
        { status: 400 }
      );
    }

    // ========================================================
    // SUBSCRIBE
    // ========================================================
    if (action === "SUBSCRIBE") {
      const result = await subscribe(phone, name, product);

      // Sudah aktif tapi belum pernah join channel produk ini
      // (mis. invite pertama gagal) → kirim invite baru.
      const joinedAt =
        product === "a1signal"
          ? result.subscriber.a1signalJoinedAt
          : result.subscriber.trendsignalJoinedAt;
      if (result.action === "ALREADY_ACTIVE" && !joinedAt) {
        let inviteMeta: { inviteLink?: string; expireAtIso?: string | null } =
          {};
        const notification = await safeNotify(async () => {
          const invite = await generateInviteLink({
            product,
            memberLimit: 1,
            expireHours: 48,
            name: `${getChannelConfig(product).invitePrefix}${result.subscriber.subscriberId}`,
          });
          inviteMeta = {
            inviteLink: invite.inviteLink,
            expireAtIso: invite.expireAtIso,
          };
          await sendSubscriptionActivatedInvite({
            phone: result.subscriber.phone,
            name: result.subscriber.name || name || "Customer",
            inviteLink: invite.inviteLink,
            productName,
          });
        });
        return Response.json({ ...result, invite: inviteMeta, notification });
      }

      // Sudah aktif dan sudah join → tidak generate link baru
      if (result.action === "ALREADY_ACTIVE") {
        const notification = await safeNotify(() =>
          sendAlreadyActiveText({
            phone: result.subscriber.phone,
            name: result.subscriber.name || name || "Customer",
            expiredAt: result.subscription.expiredAt,
            productName,
          })
        );
        return Response.json({ ...result, notification });
      }

      // Baru subscribe → 1 user = 1 invite link
      let inviteMeta: {
        inviteLink?: string;
        expireAtIso?: string | null;
      } = {};

      const notification = await safeNotify(async () => {
        const invite = await generateInviteLink({
          product,
          memberLimit: 1,
          expireHours: 48,
          name: `${getChannelConfig(product).invitePrefix}${result.subscriber.subscriberId}`,
        });

        inviteMeta = {
          inviteLink: invite.inviteLink,
          expireAtIso: invite.expireAtIso,
        };

        console.log("✅ Invite created:", invite.inviteLink);

        await sendSubscriptionActivatedInvite({
          phone: result.subscriber.phone,
          name: result.subscriber.name || name || "Customer",
          inviteLink: invite.inviteLink,
          productName,
        });
      });

      return Response.json({
        ...result,
        invite: inviteMeta,
        notification,
      });
    }

    // ========================================================
    // RENEW
    // ========================================================
    if (action === "RENEW") {
      const result = await renew(phone, product);

      if (
        result.action === "SUBSCRIBER_NOT_FOUND" ||
        result.action === "SUBSCRIPTION_NOT_FOUND"
      ) {
        const notification = await safeNotify(() =>
          sendStatusText({
            phone,
            name: name || "Customer",
            status: "NOT_SUBSCRIBED",
            productName,
          })
        );
        return Response.json({ ...result, notification });
      }

      if (result.ok && result.action === "RENEWED") {
        // If it had already expired, the user was kicked (+unbanned),
        // so they need a fresh invite link for this product's channel.
        let inviteMeta: {
          inviteLink?: string;
          expireAtIso?: string | null;
        } = {};

        const notification = await safeNotify(async () => {
          if (result.wasExpired) {
            const invite = await generateInviteLink({
              product,
              memberLimit: 1,
              expireHours: 48,
              name: `${getChannelConfig(product).invitePrefix}${result.subscriber!.subscriberId}`,
            });
            inviteMeta = {
              inviteLink: invite.inviteLink,
              expireAtIso: invite.expireAtIso,
            };
            await sendSubscriptionActivatedInvite({
              phone: result.subscriber!.phone,
              name: result.subscriber!.name || name || "Customer",
              inviteLink: invite.inviteLink,
              productName,
            });
          } else {
            await sendRenewedText({
              phone: result.subscriber!.phone,
              name: result.subscriber!.name || name || "Customer",
              expiredAt: result.subscription!.expiredAt,
              productName,
            });
          }
        });
        return Response.json({ ...result, invite: inviteMeta, notification });
      }

      return Response.json(result, { status: result.ok ? 200 : 400 });
    }

    // ========================================================
    // STATUS
    // ========================================================
    if (action === "STATUS") {
      const result = await getStatus(phone, product);

      const notification = await safeNotify(async () => {
        if (result.action === "NOT_SUBSCRIBED") {
          await sendStatusText({
            phone,
            name: name || "Customer",
            status: "NOT_SUBSCRIBED",
            productName,
          });
        } else if (result.action === "EXPIRED") {
          await sendStatusText({
            phone,
            name: result.subscriber?.name || name || "Customer",
            status: "EXPIRED",
            productName,
          });
        } else {
          await sendStatusText({
            phone,
            name: result.subscriber?.name || name || "Customer",
            status: "ACTIVE",
            expiredAt: result.subscription?.expiredAt,
            productName,
          });
        }
      });

      return Response.json({ ...result, notification });
    }

    return Response.json({ ok: false, error: "Unsupported action" }, { status: 400 });
  } catch (error) {
    console.error("========== SUBSCRIPTION API ERROR ==========");
    console.error(error);

    return Response.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : "Subscription API failed",
      },
      { status: 500 }
    );
  }
}