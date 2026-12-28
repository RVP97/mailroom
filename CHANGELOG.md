# Changelog

All notable changes to Mailroom are documented here.

## [Unreleased]

### Before you update
- **Portal ticket sharing is now off** until you turn it on, per company and per person (Companies › a company). Customers who saw their colleagues' tickets won't until you do.
- **Stripe's webhook** needs `checkout.session.completed`, `customer.*`, `customer.subscription.*` and `invoice.payment_*` for trials, cancellations and MRR to stay right.
- **Resend and Postmark**: add the webhook shown in Settings › Sending, or their deliveries, bounces and complaints don't reach Mailroom.
- A full-access API key can now read a webhook's signing secret (`GET /api/webhooks/:id`), as in Resend.
- **Open and click rates will drop** from this update on: automatic opens and clicks (Apple Mail, Gmail's prefetch, security scanners) no longer count. Earlier emails keep the numbers they had. `opened` and `clicked` mean what they did in the API; `human_opened` and `human_clicked` are new.
- **Automations no longer start** on an automatic open or click.
- **The Inbox's search index** fills in the background after the update, so old messages show up in results little by little. `wrangler d1 export` can't export a database with full-text tables, which this adds: use D1's Time Travel to go back in time.
- Seven migrations (0075 to 0081) are applied by the deploy, as always.
- **Mailroom's AWS key** needs one more permission, `ses:PutEmailIdentityDkimSigningAttributes`, to restart the verification of a domain SES gave up on. Without it everything else works as before.

### Added
- **Webhooks can skip retries that no longer matter** (`skip_stale_retries`, off by default): after an outage, a customer's message isn't sent late to your endpoint if the team already replied, the conversation is resolved or a newer message covers it. Skipped deliveries show why.
- **An AI agent that shows its sources**: it answers from your help articles, saved replies and guides, looks things up with the actions you allow, and hands over when nothing covers the question. An action that changes something runs alone only if you say so.
- **Try the agent on past conversations** before you turn it on: its answer next to your team's, with the cost shown first and a spending limit. Then see what it couldn't answer, and write that article.
- **Automations on a canvas with numbers on every step**: who's there, who left, opens, clicks and revenue. Click a step to see the people and their path. Editing one that's on keeps a draft until you publish, and a check finds problems before you turn it on.
- **Search inside every message** in the Inbox: emails, replies, chats and notes, with operators (`from:`, `has:attachment`, `before:`…). Also in ⌘K, the API and MCP (`search_inbox`).
- **Opens and clicks by people**, apart from automatic ones, in the dashboard, API, webhooks and MCP.
- **Setup is one checklist** on Overview, with what's missing and AWS's errors explained (MCP `setup_status`). A CloudFormation template makes Mailroom's IAM user and key, and you can start with Resend or Postmark, without AWS.
- **Drafts save themselves**: broadcasts and templates save as you write, ask before you leave with unsaved words, and name who changed them when two people edit at once (`if_updated_at` in the API and MCP).
- **Public developer docs** at `/developers`: ten guides and a reference made from the OpenAPI spec, which now covers every route. CI fails when they stop matching the code.
- **Test API keys** (`mr_test_…`), whose emails reach nobody but still call your webhooks.
- **A typed SDK on npm**: `npm install mailroom-email`, made from the spec, with the chat widget for React (`mailroom-email/react`).
- **Undo** for resolving, snoozing and assigning a conversation; the reply's due time comes back too. Keys: X selects, Shift+J/K extends, E resolves.
- **"Test connection"** and known models in Settings › AI (MCP `test_ai_connection`).
- Failed WhatsApp and Telegram replies say why, with "Send again" (MCP `retry_chat_delivery`).
- Conditional blocks, undo by pause and by block, and every block from the keyboard in the email editor.

### Changed
- **A failed domain picks up where it left off**: SES stops looking for a domain's records after 72 hours. Mailroom now checks every hour and asks SES to look again once they're in your DNS, so the domain doesn't have to be removed and added again.
- **Broadcasts leave as fast as the account's rate allows**: several emails at once, and more senders when the rate needs them. A broadcast on its way shows what's left, how fast it goes and about how long, and can be stopped until its last email leaves.
- When SES says it's too fast, the account slows down and recovers on its own; it no longer uses up an email's retries.
- The sign-in page says where your code is when no sender is set up yet.
- **The menu has five groups** and folds to icons (⌘B). **Today** shows only what needs you, most urgent first. Settings has AI and Integrations sections.
- **The inbox gives the conversation the most room**, and live events update only the rows they touch.
- **Other mail goes before broadcasts**, which keep a share of the queue, and up to 50,000 contacts a minute are queued.
- Unsubscribes and suppressions are checked again right before each email goes.
- Automation emails count toward the frequency cap (and still always go).
- Automatic AI replies wait for the inbox's rules, stay quiet when a person has the conversation or replied within 24 hours, stop after five in a row, and hand over with a note when they fail. The default Anthropic model is `claude-sonnet-5-6`; saved settings move to it.
- Resend's own Node SDK works for contacts, segments, webhooks and paging, not only sends.
- Portal sign-in links ask for a click, so mail scanners can't use them up.
- Rate charts keep SES's limit in view, Revenue shows days with no purchases, Companies searches as you type, and faint text meets 4.5:1 contrast.
- Sign-up forms limit confirmation emails to one per address per form every 24 hours. API sign-ups also have a separate hourly limit per form, configurable with `SIGNUP_API_PER_HOUR` (default 60). Sites can forward the visitor's Turnstile token and IP for verification and rate limiting. (#10 and #11, thanks @fortunto2)

### Fixed
- Lemon Squeezy: a subscription's first payment counts once in Revenue. It came as an order and as an invoice, and both were added.
- Saving an automation in the dashboard keeps its template variables and its poll and survey conditions.
- Searching Emails and Received for a long subject works.
- The subject keeps its room in Emails when there are several brands.
- Inbox reports no longer count a message that hands over to a person as solved by AI.
- Conditional blocks work on every send, not only broadcasts: automations, API and MCP template sends, tests and web versions.
- Resend and Postmark sends keep their attachments and tags, and a retry first checks whether the email already went.
- Buttons and widths in Outlook on Windows; importing HTML or MJML keeps every word and lists what it can't convert.
- Cleanup keeps up with large volumes and never deletes an email that isn't archived yet.
- A webhook delivery is saved together with its event, so none is lost between the two.
- One Stripe payment counts once in Revenue; old or repeated webhooks are ignored; Polar's older secrets verify; Slack thread replies reach their conversation.
- Opening the inbox no longer marks preloaded conversations as read.
- "Done" in the API key dialog clears the key and refreshes the list.

### Security
- A member who sees codes masked can't find their digits by searching the Inbox, Emails or Received.
- Linking, listing and removing an issue needs access to the conversation it's on.
- AI actions get a customer's email or id only when it's verified (a signed chat identity, or mail that passes DMARC). Customer text is escaped, internal notes stay out of automatic replies, and a display name can't pose as an address.

## [3.1.0] - 2026-12-12

Mailroom 3.1 is a reliability and polish release: server-side sign-ups, Markdown in chat replies, a phone-friendly inbox, and a round of fixes for D1, SES and SNS found in production. No new migrations or bindings: update and deploy as usual.

### Added
- **Sign-ups from a site's own server**: `POST /api/signup-forms/:id/signups` with the brand's API key (a sending key is enough) sends the same double opt-in confirmation, without Turnstile or the per-IP limit that a server forwarding everyone's sign-ups would hit. Keys scoped to a domain reach only forms that send from it. (#4, thanks @fortunto2)
- **Markdown in chat replies**: **bold**, *italic*, links and "- " lists show formatted in the chat widget, the dashboard thread and the emails visitors get, built as text nodes, never HTML.
- **Bulk contact imports**: `POST /api/contacts/import`, batched `mailroom import` in the CLI (500 per request), and bundle imports up to 5,000 rows.
- **Polls and surveys in more languages** (en, es, fr, de, pt, ru, uk), with a save-to-property option and actions per poll option.
- **Local development without AWS**: `AWS_MOCK=1` fakes SES, SNS, STS, IAM, S3 and Cost Explorer and simulates delivery events (local URLs only; see `.dev.vars.example`).

### Changed
- **Forwarded copies keep the thread**: a forward rule's copy has Reply-To set to the sender and the address it came to, so reply-all reaches Mailroom and the team's answer lands in the conversation; that reply isn't forwarded back to its writer, and still stops at the forward rule. (#6, thanks @fortunto2)
- **SES mailbox-simulator sends stay out of the stats**: test sends to `@simulator.amazonses.com` (the dashboard's smoke test among them) no longer move the daily, per-domain or per-provider bounce and complaint numbers. (#5, thanks @fortunto2)
- **Phone-friendly inbox and builders**: the conversation view, chat, builders, marketing pages and settings fit small screens (100dvh layout, a slide-over details sheet, compact composer, wrapped long links).
- **Security**: new SNS topics are created with SHA-256 signatures (SignatureVersion 2).
- Contact and conversation ids that aren't UUIDs (`ct_…`, `conv_…`) are accepted by polls, surveys, ratings and the chat.
- CI runs Biome on every push and pull request; dead code removed.

### Fixed
- Transient D1 errors are retried in SES event handling, DMARC reports (atomically), timezone learning and other background writes.
- Queries over many contacts, companies or webhooks stay under D1's 100-parameter limit (live segments past 33 matches failed).
- SES: a 20 s timeout on raw sends, retries for timed-out reads, and transient retries logged as warnings.
- A page whose load failed and was retried no longer crashes while its data reloads.
- Malformed `/_serverFn` requests get a 400 instead of an error.

## [3.0.0] - 2026-11-25

Mailroom 3.0 completes the open-source customer communication suite with omnichannel messaging, AI Agent 2.0 knowledge & HTTP tools, a built-in Status Page with live outage banners, a B2B Customer Support Portal, live visitor breadcrumbs, and automated domain warm-up ramps.

### Added
- **Omnichannel Shared Inbox (WhatsApp Business Cloud API & Telegram Bot)**: verified `/hooks/whatsapp/:orgId` and `/hooks/telegram/:orgId` webhooks ingest messages straight into the 3-pane Inbox and deliver replies back via Graph API & Telegram Bot API.
- **AI Agent 2.0 (Knowledge Sources & Custom HTTP Actions)**: crawl docs URLs, `sitemap.xml` feeds, or paste Markdown guides into chunked knowledge automatically grounded into AI Copilot & Auto-Responder, plus configure SSRF-guarded HTTPS actions (`GET`/`POST`) for live customer lookups.
- **Built-in Public Status Page & Live Outage Banners**: `/status/<slug>`, `/status/<slug>/status.json`, and `/status/<slug>/feed.xml` with component health, incident timeline updates, and an automatic warning banner inside the Website Chat Widget whenever an incident is active.
- **B2B Customer Support Portal (`/portal/<slug>`)**: passwordless magic-link sign-in for customers and B2B companies to view all company tickets, track linked GitHub/Linear issues, open new tickets, and reply.
- **Live Visitor Session & Page Trail**: website chat streams browser, OS, timezone, viewport, and visited page breadcrumbs into a live **Visitor Session** card in the Inbox right rail.
- **Automated Domain Warm-Up Ramp**: per-domain exponential daily send ramp in the Dispatcher (`daily_start → daily_max` over `ramp_days`) with automatic bounce-rate protection and custom `<DatePicker />` start date selection.
- **CLI Standalone HTML / React Email Template Push**: `mailroom templates push` now accepts compiled standalone `.html` files (extracting `<title>` and `<!-- mailroom: {...} -->` metadata) with zero `.json` sidecar required.
- **12 New MCP Tools & Custom DatePicker Everywhere**: exposed AI knowledge, AI actions, Status Page, omnichannel, and domain warm-up over MCP, and replaced remaining native date inputs with Mailroom's custom `<DatePicker />`.

## [2.0.0] - 2026-11-25

Mailroom 2.0 expands from a Resend-style email platform into a complete open-source customer communication suite on your own Cloudflare Workers and Amazon SES — uniting transactional email, marketing, newsletters, B2B accounts, billing-driven automations, Intercom-style shared inbox, BYO AI copilot, live chat, changelog, and help center in one install.

### Added
- **Intercom-style 3-pane Shared Inbox & Live Hub**: split conversation list, real-time WebSocket/SSE updates (`/inbox-live`), saved views, macros, snooze, collision detection, desktop alerts, and multi-language Help Center (`en`/`es`/custom locales).
- **BYO AI Copilot, Auto-Responder & Auto-Triage**: plug in your own OpenAI, Anthropic, Gemini, OpenRouter, or Ollama key for grounded reply drafting, tone polish, thread summaries, automatic Help Center replies, **AI Auto-Triage** (tags, priority, frustrated-sentiment escalation), **AI email copywriting / subject brainstormer**, and **AI deflection & savings analytics** on Inbox Reports.
- **B2B Companies / Accounts**: `/companies`, `/companies/$id`, Inbox sidebar company card, `⌘K` global search, REST API (`/api/companies`), and auto-association of contacts by corporate domain (tracking plan, MRR, seats, and renewals).
- **Native Stripe, Polar & Lemon Squeezy Billing Sync**: HMAC-verified `/hooks/billing/:id` connectors that auto-sync contacts, B2B companies (plan & MRR), and normalized `billing.*` events, paired with **Failed-payment dunning**, **Trial ending**, and **Cancellation win-back** SaaS automation blueprints.
- **Upgraded Automation Webhooks**: custom `POST`/`PUT` methods, interpolated custom headers & JSON body templates (`{{{contact.*}}}` / `{{{event.*}}}`), SSRF protection against private/localhost hosts, and full UI configuration in the automation editor.
- **GitHub / Linear Issue Sync & Two-Way Slack Replies**: link issues inside the Inbox sidebar; signed `/hooks/issues/:orgId/:provider` webhooks mark issues closed, post an internal note, and auto-reopen conversations; signed `/hooks/slack/:orgId` webhooks route `conv_…` replies back into notes or live chat.
- **Standalone Public Changelog (`/changelog/<slug>`) & In-Widget Newsfeed**: branded changelog timeline with search, RSS 2.0 feed (`/changelog/<slug>/feed.xml`), emoji reactions (`🎉`, `❤️`, `🔥`, `👍`), and a matching **News** tab with unread dot inside the website chat widget.
- **Pluggable Brand Transports & One-Click Migration Importers**: optional per-brand **Resend** and **Postmark** transports alongside Amazon SES; CSV/JSON Contacts + Company importer and JSON Help Center importer in Settings.
- **Live OpenAPI 3.1 Spec, Zero-Dep TypeScript SDK & React Chat SDK**: public `GET /api/openapi.json`, `sdk/index.ts`, `sdk/react.tsx` (`<MailroomChat />` & `useMailroomChat()`), `mailroom dev` local sandbox, and expanded Docs snippets.
- **Full MCP Parity & Installable PWA**: 13 new MCP tools covering companies, billing connectors, issue links, transports, importers, and AI triage/copywriting, plus `manifest.webmanifest` for desktop/mobile install.

## [1.0.0] - 2026-11-11

- Initial open-source release: Resend-compatible transactional API on Amazon SES & Cloudflare Workers, visual broadcast editor, A/B subject tests, local-time sends, newsletters with RSS & referrals, automations canvas, shared & agent inboxes, website chat widget, help center, surveys, deliverability monitoring, multi-tenant SES isolation, and MCP server.
