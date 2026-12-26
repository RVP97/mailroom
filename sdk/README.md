# Mailroom TypeScript SDK

A typed client for your Mailroom deployment: email, templates, contacts, companies, events, broadcasts, automations, inboxes, domains and webhooks. It has no dependencies and runs in Node 20+, Bun, Deno, Cloudflare Workers and browsers. Keep API keys on your server: in a browser, anyone can read them.

```sh
npm install mailroom-email
```

Packages with similar names (`mailroom`, `mailroom-sdk`, `@mailroom/sdk`) are other people's projects.

```ts
import { Mailroom } from "mailroom-email";

const mailroom = new Mailroom({
  url: "https://mail.example.com", // your deployment
  apiKey: process.env.MAILROOM_API_KEY!,
});

const { id } = await mailroom.emails.send({
  from: "Acme <hello@mail.acme.com>",
  to: "ana@example.com",
  subject: "Your invoice",
  html: "<p>It's attached.</p>",
  attachments: [{ filename: "invoice.pdf", content: pdfBytes }],
  headers: { "X-Invoice": "1234" },
  idempotencyKey: "invoice-1234",
});
```

`content` takes a `Uint8Array`, an `ArrayBuffer`, a Node `Buffer` or base64 text. With the same `idempotencyKey` within 24 hours, a retry answers the first email's id instead of sending twice.

## Later, or not at all

```ts
const { id } = await mailroom.emails.send({ /* … */ scheduled_at: "tomorrow at 9am" });
await mailroom.emails.reschedule(id, "2026-05-31T15:00:00Z");
await mailroom.emails.cancel(id);
```

## Tests

An API key made with `test: true` (`mr_test_…`) sends to nobody. The address decides what happens: `delivered@resend.dev`, `bounced@resend.dev`, `complained@resend.dev` and `suppressed@resend.dev` do what they say, and any other address counts as delivered. Your webhooks get the events with `data.test: true`.

## Brands

`brand` in the options is the brand every call is for: its id, slug or external id. A call that names its own `brand` uses that one.

```ts
const labs = new Mailroom({ url, apiKey, brand: "acme-labs" });
await labs.companies.upsert({ name: "Globex", domain: "globex.com", plan: "Enterprise" });
```

## Webhooks

```ts
import { verifyWebhook } from "mailroom-email";

export async function POST(request: Request) {
  const event = await verifyWebhook({
    payload: await request.text(), // the body as it came, not parsed
    headers: request.headers,
    secret: process.env.MAILROOM_WEBHOOK_SECRET!,
  });
  if (event.type === "email.bounced") await markBounced(event.data.email_id);
  return new Response("ok");
}
```

It throws a `WebhookVerificationError` when the signature doesn't match or the delivery is older than 5 minutes. `mailroom.webhooks.create` answers the `signing_secret`.

## Errors

Every error the API answers is a `MailroomError` with its `status`, `code` (`validation_error`, `not_found`, `rate_limit_exceeded`…) and `message`. After a 429, `retryAfter` says how many seconds to wait.

Requests wait as long as the server takes. `new Mailroom({ url, apiKey, timeoutMs: 10_000 })` gives up after that many milliseconds, and `call` also takes a `signal`. A send that timed out may still have gone out: retry it with the same `idempotencyKey`.

## Everything else

The common operations have methods. The rest are one typed call away, by the name the API reference gives them:

```ts
const inbox = await mailroom.call("GET /inboxes/{id}", { params: { id: "support@acme.com" } });
```

Types are written from the API's OpenAPI spec, which your deployment serves at `/api/openapi.json`. The reference is at `/developers/api`.

## Chat widget for React

```tsx
import { MailroomChat, useMailroomChat } from "mailroom-email/react";

export function Layout({ user }: { user?: { email: string; name: string } }) {
  const chat = useMailroomChat();
  return (
    <>
      <button onClick={chat.open}>Need help?</button>
      <MailroomChat
        url="https://mail.example.com"
        publicKey="mrc_…"
        identity={user ?? null}
      />
    </>
  );
}
```

## Publishing (maintainers)

1. Raise `version` in `sdk/package.json` and push it to `main`.
2. `git tag sdk-v<version> && git push origin sdk-v<version>`: the "SDK release" workflow checks it
   and publishes it to npm.
