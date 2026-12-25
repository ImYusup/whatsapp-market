// src/lib/subscription/service.ts

import crypto from "crypto";

import { appendRows, readSheet, updateRange } from "../google/sheets";
import { calculateRenewalDate, isExpired } from "./renewal";
import { normalizePhone } from "./validator";
import {
  productFromSheetCell,
  type ProductKey,
} from "../telegram/channels";

// ============================================================
// SHEETS
// Subscriptions: A subscription_id, B subscriber_id, C start_at,
//   D expired_at, E status, F product (blank/legacy = trendsignal)
// Subscribers: A subscriber_id, B phone, C name, D created_at,
//   E status, F telegram_user_id, G/H trendsignal invite/joined,
//   I/J a1signal invite/joined
// Renewal_History: ... G status, H product (appended last)
// ============================================================

const SUBSCRIBERS = "Subscribers";
const SUBSCRIPTIONS = "Subscriptions";
const RENEWAL_HISTORY = "Renewal_History";

function generateId(prefix: string) {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
}

function rowToSubscription(row: string[], rowNumber: number) {
  return {
    rowNumber,
    subscriptionId: row[0] || "",
    subscriberId: row[1] || "",
    startAt: row[2] || "",
    expiredAt: row[3] || "",
    status: row[4] || "",
    product: productFromSheetCell(row[5]),
  };
}

export async function findSubscriber(phone: string) {
  const normalizedPhone = normalizePhone(phone);
  const rows = await readSheet(SUBSCRIBERS);

  for (let index = 1; index < rows.length; index++) {
    const row = rows[index];
    if (normalizePhone(row[1] || "") === normalizedPhone) {
      return {
        rowNumber: index + 1,
        subscriberId: row[0] || "",
        phone: row[1] || "",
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

export async function findActiveSubscription(
  subscriberId: string,
  product: ProductKey = "trendsignal"
) {
  const rows = await readSheet(SUBSCRIPTIONS);

  for (let index = 1; index < rows.length; index++) {
    const row = rows[index];
    if ((row[1] || "") !== subscriberId) continue;
    if (productFromSheetCell(row[5]) !== product) continue;
    if ((row[4] || "") !== "ACTIVE") continue;
    if (isExpired(row[3] || "")) continue;

    return rowToSubscription(row, index + 1);
  }

  return null;
}

export async function subscribe(
  phone: string,
  name = "",
  product: ProductKey = "trendsignal"
) {
  const normalizedPhone = normalizePhone(phone);
  let subscriber = await findSubscriber(normalizedPhone);
  const now = new Date();

  if (!subscriber) {
    subscriber = {
      rowNumber: 0,
      subscriberId: generateId("SUB"),
      phone: normalizedPhone,
      name: name.trim(),
      createdAt: now.toISOString(),
      status: "ACTIVE",
      telegramUserId: "",
      trendsignalJoinedAt: "",
      a1signalJoinedAt: "",
    };

    await appendRows(SUBSCRIBERS, [
      [
        subscriber.subscriberId,
        subscriber.phone,
        subscriber.name,
        subscriber.createdAt,
        subscriber.status,
      ],
    ]);
  }

  const activeSubscription = await findActiveSubscription(
    subscriber.subscriberId,
    product
  );

  if (activeSubscription) {
    return {
      action: "ALREADY_ACTIVE",
      product,
      subscriber,
      subscription: activeSubscription,
    };
  }

  const expiredAt = calculateRenewalDate(null);

  const subscription = {
    subscriptionId: generateId("SUBSCRIPTION"),
    subscriberId: subscriber.subscriberId,
    startAt: now.toISOString(),
    expiredAt: expiredAt.toISOString(),
    status: "ACTIVE",
    product,
  };

  await appendRows(SUBSCRIPTIONS, [
    [
      subscription.subscriptionId,
      subscription.subscriberId,
      subscription.startAt,
      subscription.expiredAt,
      subscription.status,
      subscription.product,
    ],
  ]);

  return {
    action: "SUBSCRIBED",
    product,
    subscriber,
    subscription,
  };
}

export async function renew(
  phone: string,
  product: ProductKey = "trendsignal"
) {
  const subscriber = await findSubscriber(phone);

  if (!subscriber) {
    return { action: "SUBSCRIBER_NOT_FOUND", product };
  }

  const rows = await readSheet(SUBSCRIPTIONS);

  let latestIndex = -1;
  let latestSubscription: ReturnType<typeof rowToSubscription> | null = null;

  for (let index = 1; index < rows.length; index++) {
    const row = rows[index];
    if ((row[1] || "") !== subscriber.subscriberId) continue;
    if (productFromSheetCell(row[5]) !== product) continue;

    latestIndex = index;
    latestSubscription = rowToSubscription(row, index + 1);
  }

  if (!latestSubscription || latestIndex === -1) {
    return { action: "SUBSCRIPTION_NOT_FOUND", product };
  }

  const wasExpired =
    latestSubscription.status !== "ACTIVE" ||
    isExpired(latestSubscription.expiredAt);

  const newExpiredAt = calculateRenewalDate(latestSubscription.expiredAt);
  const sheetRow = latestIndex + 1;

  await updateRange(SUBSCRIPTIONS, `D${sheetRow}:F${sheetRow}`, [
    [newExpiredAt.toISOString(), "ACTIVE", product],
  ]);

  await appendRows(RENEWAL_HISTORY, [
    [
      generateId("RENEWAL"),
      subscriber.subscriberId,
      latestSubscription.subscriptionId,
      latestSubscription.expiredAt,
      newExpiredAt.toISOString(),
      new Date().toISOString(),
      "SUCCESS",
      product,
    ],
  ]);

  return {
    action: "RENEWED",
    product,
    wasExpired,
    subscriber,
    subscription: {
      ...latestSubscription,
      expiredAt: newExpiredAt.toISOString(),
      status: "ACTIVE",
      product,
    },
  };
}

export async function getSubscriptionStatus(
  phone: string,
  product: ProductKey = "trendsignal"
) {
  const subscriber = await findSubscriber(phone);

  if (!subscriber) {
    return {
      action: "NOT_SUBSCRIBED",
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
    // Subscriber may exist for the other product only: that is
    // NOT_SUBSCRIBED for this product, not EXPIRED.
    const rows = await readSheet(SUBSCRIPTIONS);
    const everSubscribed = rows
      .slice(1)
      .some(
        (row) =>
          (row[1] || "") === subscriber.subscriberId &&
          productFromSheetCell(row[5]) === product
      );
    return {
      action: everSubscribed ? "EXPIRED" : "NOT_SUBSCRIBED",
      product,
      subscriber,
      subscription: null,
    };
  }

  return {
    action: "ACTIVE",
    product,
    subscriber,
    subscription,
  };
}
