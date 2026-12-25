// lib/telegram/kick.ts

import {
  getChannelConfig,
  getChannelId,
  getDiscussionGroupId,
  type ProductKey,
} from "./channels";

export type KickChatResult = {
  chat: "channel" | "discussion";
  chatId: string;
  ok: boolean;
  error?: string;
};

export type KickResult = {
  product: ProductKey;
  telegramUserId: string | number;
  results: KickChatResult[];
};

async function banAndUnban(
  token: string,
  chatId: string,
  telegramUserId: string | number
) {
  const url = `https://api.telegram.org/bot${token}/banChatMember`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      user_id: Number(telegramUserId),
      revoke_messages: false,
    }),
    cache: "no-store",
  });

  const data = await res.json();

  if (!data.ok) {
    console.error("[Telegram] banChatMember failed:", data);
    throw new Error(data.description || "Failed to kick user");
  }

  // Langsung unban supaya user bisa join lagi kalau renew.
  await fetch(`https://api.telegram.org/bot${token}/unbanChatMember`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      user_id: Number(telegramUserId),
      only_if_banned: true,
    }),
    cache: "no-store",
  });

  return data;
}

/**
 * Kick a user from one product's channel AND its linked discussion group
 * (when the discussion env var is set), so an expired client cannot keep
 * reading signals from the discussion group. The other product's channel
 * is never touched.
 *
 * Throws only when the channel kick itself fails; a discussion-group
 * failure is logged and reported in the returned results.
 */
export async function kickTelegramUser(
  telegramUserId: string | number,
  product: ProductKey = "trendsignal"
): Promise<KickResult> {
  const config = getChannelConfig(product);
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const channelId = getChannelId(product);
  const discussionGroupId = getDiscussionGroupId(product);

  if (!token) {
    throw new Error("TELEGRAM_BOT_TOKEN is missing");
  }
  if (!channelId) {
    throw new Error(
      `${config.channelIdEnv} is missing (channel ${config.displayName})`
    );
  }

  const results: KickChatResult[] = [];

  // Channel first — a failure here is fatal for this kick.
  try {
    await banAndUnban(token, channelId, telegramUserId);
    results.push({ chat: "channel", chatId: channelId, ok: true });
  } catch (err) {
    results.push({
      chat: "channel",
      chatId: channelId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }

  // Discussion group — best effort, never blocks the channel kick result.
  if (discussionGroupId) {
    try {
      await banAndUnban(token, discussionGroupId, telegramUserId);
      results.push({
        chat: "discussion",
        chatId: discussionGroupId,
        ok: true,
      });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      console.error(
        `[Telegram] discussion group kick failed (${product}):`,
        error
      );
      results.push({
        chat: "discussion",
        chatId: discussionGroupId,
        ok: false,
        error,
      });
    }
  }

  return { product, telegramUserId, results };
}
