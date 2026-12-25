// lib/telegram/channels.ts
//
// Registry of the two separate paid packages / Telegram channels.
// TrendSignal = automated cron signals (existing channel, unchanged env).
// A1Signal    = manual micro-market / entry-position posts by admin.

export type ProductKey = "trendsignal" | "a1signal";

export type ChannelConfig = {
  product: ProductKey;
  displayName: string;
  /** Name of the env var holding the channel chat id. */
  channelIdEnv: string;
  /** Name of the env var holding the linked discussion group chat id. */
  discussionGroupIdEnv: string;
  /** Invite-link name prefix. TrendSignal keeps the legacy "SUB-" prefix. */
  invitePrefix: string;
  /** Name of the env var that may override the price label. */
  priceLabelEnv: string;
  defaultPriceLabel: string;
};

export const CHANNELS: Record<ProductKey, ChannelConfig> = {
  trendsignal: {
    product: "trendsignal",
    displayName: "TrendSignal by WebBotPro",
    channelIdEnv: "TELEGRAM_CHANNEL_ID",
    discussionGroupIdEnv: "TELEGRAM_DISCUSSION_GROUP_ID",
    invitePrefix: "SUB-",
    priceLabelEnv: "TRENDSIGNAL_PRICE_LABEL",
    defaultPriceLabel: "Rp 100.000/month",
  },
  a1signal: {
    product: "a1signal",
    displayName: "A1Signal By WebBotPro",
    channelIdEnv: "TELEGRAM_A1_CHANNEL_ID",
    discussionGroupIdEnv: "TELEGRAM_A1_DISCUSSION_GROUP_ID",
    invitePrefix: "A1-",
    priceLabelEnv: "A1SIGNAL_PRICE_LABEL",
    defaultPriceLabel: "Rp 200.000/month",
  },
};

export const PRODUCT_KEYS: ProductKey[] = ["trendsignal", "a1signal"];

const PRODUCT_ALIASES: Record<string, ProductKey> = {
  trendsignal: "trendsignal",
  trend: "trendsignal",
  ts: "trendsignal",
  a1signal: "a1signal",
  a1: "a1signal",
};

/**
 * Normalize arbitrary input to a ProductKey.
 * Empty input returns the default (trendsignal) so legacy callers keep
 * working; unknown non-empty input returns null so callers can 400.
 */
export function normalizeProduct(
  input: unknown,
  defaultProduct: ProductKey = "trendsignal"
): ProductKey | null {
  if (input === undefined || input === null) return defaultProduct;
  const raw = String(input).trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (!raw) return defaultProduct;
  return PRODUCT_ALIASES[raw] ?? null;
}

/** Product stored in a Sheets cell; blank/legacy rows mean trendsignal. */
export function productFromSheetCell(value: unknown): ProductKey {
  return normalizeProduct(value) ?? "trendsignal";
}

/**
 * Find a product mention inside a WhatsApp command text, e.g.
 * "SUBSCRIBE A1SIGNAL", "renew a1", "STATUS TRENDSIGNAL".
 * Returns null when no product is mentioned (caller shows the menu).
 */
export function parseProductFromText(text: string): ProductKey | null {
  const tokens = (text || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  for (const token of tokens) {
    const product = PRODUCT_ALIASES[token];
    if (product) return product;
  }
  return null;
}

export function getChannelConfig(product: ProductKey): ChannelConfig {
  return CHANNELS[product];
}

export function getChannelId(product: ProductKey): string {
  const config = getChannelConfig(product);
  return process.env[config.channelIdEnv]?.trim() || "";
}

export function getDiscussionGroupId(product: ProductKey): string {
  const config = getChannelConfig(product);
  return process.env[config.discussionGroupIdEnv]?.trim() || "";
}

export function getPriceLabel(product: ProductKey): string {
  const config = getChannelConfig(product);
  return process.env[config.priceLabelEnv]?.trim() || config.defaultPriceLabel;
}

/**
 * Parse an invite-link name created by the subscription API.
 * "SUB-<subscriberId>" -> trendsignal, "A1-<subscriberId>" -> a1signal.
 */
export function productFromInviteName(
  name: string
): { product: ProductKey; subscriberId: string } | null {
  const inviteName = (name || "").trim();
  for (const product of PRODUCT_KEYS) {
    const prefix = CHANNELS[product].invitePrefix;
    if (inviteName.startsWith(prefix) && inviteName.length > prefix.length) {
      return { product, subscriberId: inviteName.slice(prefix.length) };
    }
  }
  return null;
}
