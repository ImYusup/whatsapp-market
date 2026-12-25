// lib/telegram/access.ts

import { readSheet } from "../google/sheets";
import {
  PRODUCT_KEYS,
  productFromSheetCell,
  type ProductKey,
} from "./channels";

export type TelegramProductStatus = {
  product: ProductKey;
  active: boolean;
  expiredAt: string | null;
};

export type TelegramSubscriptionStatuses = Record<
  ProductKey,
  TelegramProductStatus
>;

function emptyStatuses(): TelegramSubscriptionStatuses {
  return {
    trendsignal: { product: "trendsignal", active: false, expiredAt: null },
    a1signal: { product: "a1signal", active: false, expiredAt: null },
  };
}

/**
 * Resolve a Telegram user id to per-product subscription status via Sheets:
 * Subscribers column F (telegram_user_id) -> subscriberId, then
 * Subscriptions rows for that subscriber, product in column F
 * (blank/legacy = trendsignal). Fail closed on any error.
 */
export async function getTelegramSubscriptionStatuses(
  telegramUserId: number | string
): Promise<TelegramSubscriptionStatuses> {
  const statuses = emptyStatuses();
  const wanted = String(telegramUserId || "").trim();
  if (!wanted) return statuses;

  try {
    const subscriberRows = await readSheet("Subscribers");
    let subscriberId = "";

    for (let i = 1; i < subscriberRows.length; i++) {
      const row = subscriberRows[i];
      if (String(row[5] || "").trim() === wanted) {
        subscriberId = row[0] || "";
        break;
      }
    }

    if (!subscriberId) return statuses;

    const subscriptionRows = await readSheet("Subscriptions");
    const now = new Date();

    for (let i = 1; i < subscriptionRows.length; i++) {
      const row = subscriptionRows[i];
      if ((row[1] || "") !== subscriberId) continue;
      if ((row[4] || "") !== "ACTIVE") continue;

      const product = productFromSheetCell(row[5]);
      const expiredAt = row[3] || "";
      const expiration = new Date(expiredAt);
      if (Number.isNaN(expiration.getTime()) || expiration <= now) continue;

      // Keep the latest expiry if a product somehow has several rows.
      const current = statuses[product];
      if (
        !current.expiredAt ||
        new Date(expiredAt) > new Date(current.expiredAt)
      ) {
        statuses[product] = { product, active: true, expiredAt };
      }
    }

    return statuses;
  } catch (error) {
    console.error("[TG] subscription status check failed:", error);
    return emptyStatuses();
  }
}

/**
 * True only when this Telegram user has an ACTIVE, unexpired subscription
 * for the given product (default trendsignal, so legacy callers keep
 * gating TrendSignal bot signals). An A1Signal-only subscriber returns
 * false for trendsignal. Fail closed on error.
 */
export async function isActiveTelegramUser(
  telegramUserId: number | string,
  product: ProductKey = "trendsignal"
): Promise<boolean> {
  const statuses = await getTelegramSubscriptionStatuses(telegramUserId);
  return statuses[product]?.active ?? false;
}

export { PRODUCT_KEYS };
