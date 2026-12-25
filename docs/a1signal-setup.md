# A1Signal By WebBotPro — setup guide

A1Signal is a **separate paid package** appended to the existing
whatsapp-market app. TrendSignal (automated cron signals) and A1Signal
(manual micro-market / entry-position posts by admin) have separate
subscriptions, separate private channels, and separate invite links.
A client can buy either one, or both.

## 1. Telegram setup (owner account)

1. Create a new channel named **A1Signal By WebBotPro**.
2. Set **Channel Type → Private** and turn **Restrict Saving Content ON**
   (owner only). This blocks client screenshots / forwarding / copying
   in the official mobile apps.
3. Link a **discussion group** (Edit channel → Discussion → Add a group →
   Create a new group), then **Save**. New posts get a "Leave a comment"
   thread automatically.
4. In the discussion group: set **Group Type → Private** and
   **Restrict Saving Content ON** as well — signal copies land in the
   group, so an unrestricted group would leak screenshots.
5. Add the existing bot as **admin** in both the A1 channel and its
   discussion group, with permission to **invite users** and **ban users**
   (needed to create invite links and to kick expired members).
6. Do the same bot-admin check for the existing TrendSignal discussion
   group if it is not already set up.
7. Posting is manual: post as admin/channel as usual. No cron job sends
   to A1Signal.

### Getting the chat IDs

Channel/group IDs look like `-100xxxxxxxxxx`. Options:

- Temporarily add a helper bot such as `@userinfobot` / `@RawDataBot`
  style ID bot to the channel/group, read the chat id, then remove it.
- Or forward a message from the channel to an ID bot.
- Or check the bot's `getUpdates` output after a join/post event and read
  `chat.id` (do not paste the bot token into chats/docs).

## 2. Environment variables

Set locally (`.env.local`) and in Vercel (Project → Settings →
Environment Variables), then redeploy:

| Variable | Purpose |
| --- | --- |
| `TELEGRAM_CHANNEL_ID` | TrendSignal channel (existing, unchanged) |
| `TELEGRAM_DISCUSSION_GROUP_ID` | TrendSignal discussion group (new — enables kick from discussion too) |
| `TELEGRAM_A1_CHANNEL_ID` | A1Signal channel (new, required for A1 invites/kicks) |
| `TELEGRAM_A1_DISCUSSION_GROUP_ID` | A1Signal discussion group (new) |
| `TRENDSIGNAL_PRICE_LABEL` | Optional, default `Rp 100.000/month` (WhatsApp messages) |
| `A1SIGNAL_PRICE_LABEL` | Optional, default `Rp 200.000/month` (WhatsApp messages; A1 is priced higher for manual admin analysis) |

Existing variables (`TELEGRAM_BOT_TOKEN`, Google Sheets, WhatsApp,
`CRON_SECRET`, market providers) stay as they are. Note: the Telegram
bot's static `/subscribe` text hardcodes the price wording; if you change
a price label env var, update `lib/telegram/commands-text.ts` to match.

## 3. Google Sheets header changes

No data migration needed; old rows keep working.

- **Subscriptions**: set `F1` = `product`. Existing rows with blank F are
  treated as `trendsignal`. New rows write `trendsignal` or `a1signal`.
- **Subscribers**: F = `telegram_user_id` (shared), G/H = TrendSignal
  invite name / joined_at (existing). Set `I1` = `a1_invite_link_name`,
  `J1` = `a1_joined_at`.
- **Renewal_History**: product is appended as the last column (H).
  Set `H1` = `product` if you want a header.

## 4. How clients buy (WhatsApp)

- `SUBSCRIBE` or `RENEW` → package-choice menu with both prices.
- `SUBSCRIBE TRENDSIGNAL` → TrendSignal payment instructions.
- `SUBSCRIBE A1SIGNAL` (or `SUBSCRIBE A1`) → A1Signal payment instructions.
- `RENEW TRENDSIGNAL` / `RENEW A1SIGNAL` → payment instructions for that
  package.
- `STATUS` → both packages. `STATUS A1SIGNAL` → one package.

Activation stays manual after payment proof, exactly as before. Ask the
client to mention the package name with the payment proof.

## 5. Admin activation API

`POST /api/subscription` now accepts a `product` field
(`trendsignal` default, or `a1signal`; aliases `trend`, `ts`, `a1` work;
unknown values return 400).

Activate A1Signal after payment:

```json
{ "action": "SUBSCRIBE", "phone": "62812xxxxxxx", "name": "Client Name", "product": "a1signal" }
```

Renew A1Signal (if it had already expired, a fresh invite link is
generated and sent by WhatsApp automatically):

```json
{ "action": "RENEW", "phone": "62812xxxxxxx", "product": "a1signal" }
```

Check one package:

```json
{ "action": "STATUS", "phone": "62812xxxxxxx", "product": "a1signal" }
```

Omitting `product` behaves exactly like before (TrendSignal).

> 🔒 Security: this admin API requires
> `Authorization: Bearer <ADMIN_SECRET>` (falls back to `CRON_SECRET`
> if `ADMIN_SECRET` is not set). Add that header in Postman/your admin
> tool. The test invite endpoint
> (`GET /api/test/invite?product=a1signal`) also requires
> `Authorization: Bearer <CRON_SECRET>`.

## 6. Expiry / kicks

The existing `kick-expired` cron now reads the product from
Subscriptions column F and kicks the user only from that product's
channel **and** its discussion group. If the client still has the other
package active, that channel is untouched. Renewing after expiry sends a
fresh single-use invite (48 hours) for that product.

Telegram bot signal commands (`/signal`, `/gold`, `/btc`, …) require an
active **TrendSignal** subscription; A1Signal-only clients get the
subscribe message. `/status` in Telegram shows both packages.

## 7. Test checklist

- [ ] Env vars set locally + Vercel, redeployed.
- [ ] Sheets headers F1 (Subscriptions), I1/J1 (Subscribers) added.
- [ ] WA: `SUBSCRIBE` shows the two-package menu with correct prices.
- [ ] WA: `SUBSCRIBE A1SIGNAL` shows A1 payment instructions.
- [ ] Admin API SUBSCRIBE with `product: "a1signal"` → client receives
      A1 invite by WhatsApp, joins A1 channel; Subscribers I/J filled.
- [ ] Admin API SUBSCRIBE without product → TrendSignal invite as before.
- [ ] Client with only A1: Telegram `/signal` is refused, `/status`
      shows A1 ACTIVE / TrendSignal NOT ACTIVE.
- [ ] WA `STATUS` shows both packages correctly for a both-packages client.
- [ ] Screenshot test with a normal client account in A1 channel,
      comment thread, and discussion group (mobile app): blocked.
- [ ] Expire a test A1 subscription → cron kicks from A1 channel +
      discussion, TrendSignal membership untouched.
- [ ] RENEW after expiry → fresh A1 invite arrives by WhatsApp.
- [ ] `GET /api/test/invite?product=a1signal` without bearer secret → 401.

## 8. Deploy notes

- Copy the changed files into the real project, commit, deploy as usual.
- No cron schedule changes: A1Signal posting is manual, and the existing
  market-signal crons still post only to TrendSignal.
- Bot-sent Telegram messages now use `protect_content: true`.
