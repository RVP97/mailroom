import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { CodeBlock, CodeTabs } from "@/components/code-block";
import { C, Coded, Facts, LINK, List, Part, To } from "@/components/developers/parts";
import type { GuideSlug } from "@/lib/developer-guides";
import type { WebhookEvent } from "@/server/webhooks";

/**
 * The public guides (/developers/<guide>). They're the same on every deployment: the only thing
 * of this one they show is its address (`url`), which the reader is already at.
 */

const Api = ({ group, op, children }: { group: string; op?: string; children: ReactNode }) => (
	<Link
		to="/developers/api/$group"
		params={{ group }}
		hash={op}
		className={LINK}
	>
		{children}
	</Link>
);

const Out = ({ href, children }: { href: string; children: ReactNode }) => (
	<a
		href={/^https?:\/\//i.test(href.trim()) ? href.trim() : undefined}
		target="_blank"
		rel="noopener noreferrer"
		className={LINK}
	>
		{children}
	</a>
);

type Guide = (props: { url: string }) => ReactNode;

const Start: Guide = ({ url }) => (
	<>
		<Part
			id="key"
			title="1. Make a key"
		>
			<p>
				In the dashboard, open <b className="font-medium text-foreground">API keys</b> and
				create one. A sending key can only send, which is enough for most apps. A full key
				uses the whole API. The key is shown once, so put it in your app's secrets.
			</p>
			<Facts
				rows={[
					["Base URL", <C key="url">{`${url}/api`}</C>],
					["Header", <C key="header">Authorization: Bearer mr_…</C>],
				]}
			/>
			<p>
				You also need a verified domain to send from. The dashboard's Domains page shows the
				DNS records to add.
			</p>
		</Part>
		<Part
			id="send"
			title="2. Send an email"
		>
			<CodeTabs
				title="POST /emails"
				tabs={[
					{
						label: "cURL",
						lang: "bash",
						code: `curl -X POST ${url}/api/emails \\
  -H "Authorization: Bearer $MAILROOM_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "from": "Acme <hello@mail.acme.com>",
    "to": ["ana@example.com"],
    "subject": "Your receipt",
    "html": "<p>Thanks for your order.</p>"
  }'`,
					},
					{
						label: "Node.js",
						lang: "js",
						code: `// npm install resend
// Set RESEND_BASE_URL=${url}/api
import { Resend } from "resend";

const resend = new Resend(process.env.MAILROOM_API_KEY);

const { data, error } = await resend.emails.send({
  from: "Acme <hello@mail.acme.com>",
  to: ["ana@example.com"],
  subject: "Your receipt",
  html: "<p>Thanks for your order.</p>",
});`,
					},
					{
						label: "Python",
						lang: "python",
						code: `import os, requests

r = requests.post(
    "${url}/api/emails",
    headers={"Authorization": f"Bearer {os.environ['MAILROOM_API_KEY']}"},
    json={
        "from": "Acme <hello@mail.acme.com>",
        "to": ["ana@example.com"],
        "subject": "Your receipt",
        "html": "<p>Thanks for your order.</p>",
    },
)
print(r.json())`,
					},
				]}
			/>
			<p>
				It answers the email's <C>id</C>. The API follows Resend's, so Resend's own SDKs
				work once they point here.
			</p>
		</Part>
		<Part
			id="check"
			title="3. See what happened"
		>
			<CodeBlock
				title="GET /emails/{id}"
				lang="bash"
				code={`curl ${url}/api/emails/<id> \\
  -H "Authorization: Bearer $MAILROOM_API_KEY"`}
			/>
			<p>
				<C>status</C> goes from <C>sent</C> to <C>delivered</C>, <C>bounced</C> or{" "}
				<C>complained</C>, and <C>events</C> has each step with its time. Reading needs a
				full key. To be told instead of asking, use <To page="webhooks">webhooks</To>.
			</p>
		</Part>
		<Part
			id="next"
			title="Before you go live"
		>
			<List>
				<li>
					Try it with a <To page="testing">test key</To>, which reaches nobody.
				</li>
				<li>
					Give each send an <To page="idempotency">idempotency key</To>, so a retry
					doesn't send twice.
				</li>
				<li>
					Handle <To page="errors">errors and rate limits</To>.
				</li>
			</List>
		</Part>
	</>
);

const Sending: Guide = ({ url }) => (
	<>
		<Part
			id="content"
			title="What an email takes"
		>
			<p>
				<C>from</C>, <C>to</C>, <C>subject</C> and either <C>html</C>, <C>text</C> or both.
				Up to 50 people across <C>to</C>, <C>cc</C> and <C>bcc</C>. The{" "}
				<Api
					group="emails"
					op="sendEmail"
				>
					reference
				</Api>{" "}
				has every field.
			</p>
		</Part>
		<Part
			id="later"
			title="Send it later"
		>
			<p>
				<C>scheduled_at</C> takes an ISO 8601 time or a phrase such as <C>in 1 hour</C>,{" "}
				<C>tomorrow at 9am</C> or <C>Friday at 3pm ET</C>, up to 30 days ahead. A phrase
				that names no time zone is in UTC.
			</p>
			<CodeBlock
				title="POST /emails"
				lang="json"
				code={`{
  "from": "Acme <hello@mail.acme.com>",
  "to": ["ana@example.com"],
  "subject": "Your trial ends tomorrow",
  "text": "…",
  "scheduled_at": "tomorrow at 9am ET"
}`}
			/>
			<p>
				Until it goes, you can{" "}
				<Api
					group="emails"
					op="updateEmail"
				>
					move
				</Api>{" "}
				or{" "}
				<Api
					group="emails"
					op="cancelEmail"
				>
					cancel
				</Api>{" "}
				it.
			</p>
		</Part>
		<Part
			id="batch"
			title="Many at once"
		>
			<p>
				<C>POST /emails/batch</C> takes an array of up to 100 emails and answers their ids
				in order. They go out in the background, as fast as the account may send. Emails in
				a batch can't have attachments or <C>scheduled_at</C>. If one of them isn't valid,
				none is sent.
			</p>
			<p>
				To send the same thing to a list of people, use a{" "}
				<Api group="broadcasts">broadcast</Api>.
			</p>
		</Part>
		<Part
			id="attachments"
			title="Attachments"
		>
			<CodeBlock
				title="POST /emails"
				lang="json"
				code={`{
  "from": "Acme <hello@mail.acme.com>",
  "to": ["ana@example.com"],
  "subject": "Your invoice",
  "html": "<img src=\\"cid:logo\\"><p>It's attached.</p>",
  "attachments": [
    { "filename": "invoice.pdf", "content": "JVBERi0xLjcK…" },
    { "filename": "logo.png", "path": "https://acme.com/logo.png", "content_id": "logo" }
  ]
}`}
			/>
			<List>
				<li>
					<C>content</C> is the file in base64. With <C>path</C>, Mailroom downloads it.
				</li>
				<li>
					An image with a <C>content_id</C> can be shown in the HTML as{" "}
					<C>cid:&lt;id&gt;</C>.
				</li>
				<li>Up to 30 files, and 40 MB for the whole message.</li>
				<li>
					Programs, documents with macros and files that aren't what their name says are
					refused with <C>attachment_refused</C>.
				</li>
			</List>
		</Part>
		<Part
			id="templates"
			title="Templates"
		>
			<p>
				Send a published template by its id or alias, and fill in its variables. What the
				request says (<C>subject</C>, <C>from</C>) wins over the template's own.
			</p>
			<CodeBlock
				title="POST /emails"
				lang="json"
				code={`{
  "from": "Acme <hello@mail.acme.com>",
  "to": ["ana@example.com"],
  "template": { "id": "welcome", "variables": { "NAME": "Ana" } }
}`}
			/>
		</Part>
		<Part
			id="unsubscribe"
			title="Unsubscribe links"
		>
			<p>
				Give an <C>unsubscribe_group</C>, any id of yours, and Mailroom adds a one-click
				unsubscribe link and the headers that mail apps turn into their own button. Put{" "}
				<C>{"{{{MAILROOM_UNSUBSCRIBE_URL}}}"}</C> where you want the link, or it goes at the
				bottom.
			</p>
			<List>
				<li>
					Someone who unsubscribes stops getting that group's emails. Others still reach
					them.
				</li>
				<li>
					The link belongs to one address, so send one email per person when you use it.
				</li>
				<li>
					Use <C>topic_id</C> instead when people choose what they get on a{" "}
					<Api group="topics">preferences page</Api>.
				</li>
			</List>
		</Part>
		<Part
			id="left-out"
			title="Who is left out"
		>
			<p>
				Mailroom skips an address that bounced or complained before, one whose domain takes
				no email, and one that unsubscribed from the group. They're listed with the reason
				in the email's <C>dropped_recipients</C>. If nobody is left, the email is recorded
				as <C>suppressed</C> or <C>failed</C> and isn't sent. The request still answers 200
				with its <C>id</C>.
			</p>
			<p>
				To know before sending, add <C>"sandbox": true</C>. Nothing is sent or kept, and the
				answer says who would get it.
			</p>
		</Part>
		<Part
			id="brands"
			title="Brands"
		>
			<p>
				A brand sends from its own domains with its own reputation and suppression list. The
				domain in <C>from</C> picks the brand. To make every request act on one, use the{" "}
				<C>Mailroom-Brand</C> header or the brand's own base URL, which is handy with an
				SDK. Both need a full key.
			</p>
			<CodeBlock
				lang="bash"
				code={`curl ${url}/api/brands/acme-labs/emails \\
  -H "Authorization: Bearer $MAILROOM_API_KEY"`}
			/>
		</Part>
	</>
);

const Idempotency: Guide = ({ url }) => (
	<>
		<Part
			id="use"
			title="Name the request"
		>
			<p>
				When a send times out, you can't tell whether it went. Put an <C>Idempotency-Key</C>{" "}
				on it and send the same request again: if the first one worked, you get its answer
				and no second email goes out.
			</p>
			<CodeTabs
				title="POST /emails"
				tabs={[
					{
						label: "cURL",
						lang: "bash",
						code: `curl -X POST ${url}/api/emails \\
  -H "Authorization: Bearer $MAILROOM_API_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: order-1234-receipt" \\
  -d '{ "from": "hello@mail.acme.com", "to": "ana@example.com", "subject": "Your receipt", "text": "…" }'`,
					},
					{
						label: "Resend SDK",
						lang: "js",
						code: `await resend.emails.send(email, { idempotencyKey: "order-1234-receipt" });`,
					},
					{
						label: "Mailroom SDK",
						lang: "js",
						code: `await mailroom.emails.send({ ...email, idempotencyKey: "order-1234-receipt" });`,
					},
				]}
			/>
		</Part>
		<Part
			id="rules"
			title="How it works"
		>
			<List>
				<li>
					Use something that names the event in your system, such as the order and the
					kind of email. A random key made on each try does nothing.
				</li>
				<li>A key works for 24 hours. After that it's free again.</li>
				<li>
					The same key with a different body answers 409 <C>invalid_idempotent_request</C>
					, and nothing is sent.
				</li>
				<li>One key covers a whole batch.</li>
				<li>
					A request that was refused before sending (a wrong field, a paused domain) isn't
					remembered, so fix it and use the same key.
				</li>
				<li>
					Replies, drafts and notes in <Api group="conversations">conversations</Api> take
					one too.
				</li>
			</List>
		</Part>
	</>
);

const Testing: Guide = ({ url }) => (
	<>
		<Part
			id="keys"
			title="Test keys"
		>
			<p>
				Turn on <b className="font-medium text-foreground">Test key</b> when you create an
				API key, or make one with <C>"test": true</C>. It starts with <C>mr_test_</C>. Your
				code stays the same. The emails get the same checks as real ones and an <C>id</C>,
				but they're never handed to a mail server.
			</p>
			<p>
				The address decides what happens. These are the ones Resend uses, and SES's
				simulator addresses work as well:
			</p>
			<Facts
				rows={[
					["delivered@resend.dev", "Delivered."],
					["bounced@resend.dev", "Bounced for good, as if the mailbox didn't exist."],
					["complained@resend.dev", "Delivered, then marked as spam."],
					["suppressed@resend.dev", "Left out, as an address on the suppression list."],
					[
						"Any other address",
						"Delivered, as far as your app can tell. Nobody gets it.",
					],
				]}
			/>
			<p>
				Add a label to tell tests apart: <C>bounced+signup@resend.dev</C>.
			</p>
			<CodeBlock
				title="POST /emails"
				lang="bash"
				code={`curl -X POST ${url}/api/emails \\
  -H "Authorization: Bearer $MAILROOM_TEST_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "from": "Acme <hello@mail.acme.com>",
    "to": ["bounced@resend.dev"],
    "subject": "Your receipt",
    "text": "Thanks for your order."
  }'`}
			/>
			<List>
				<li>
					Your webhooks get the events, signed as always, with <C>data.test</C> set to{" "}
					<C>true</C>.
				</li>
				<li>
					Test emails stay out of your statistics and sending limits, and a test bounce
					doesn't suppress anyone.
				</li>
				<li>
					A test key only sends, reads, reschedules and cancels its test emails. Anything
					else answers 403 <C>test_api_key</C>.
				</li>
				<li>A live key doesn't see test emails, and a test key doesn't see real ones.</li>
			</List>
		</Part>
		<Part
			id="sandbox"
			title="Check one email first"
		>
			<p>
				With a live key, <C>"sandbox": true</C> runs every check against your real lists and
				says who would get the email. It isn't kept, and webhooks hear nothing.
			</p>
		</Part>
		<Part
			id="local"
			title="Without a connection"
		>
			<p>
				<C>mailroom dev</C>, in the <To page="cli">CLI</To>, runs a small inbox on your
				machine that catches what your app sends.
			</p>
		</Part>
	</>
);

/** Every event there is: a new one doesn't compile until it says what it means. */
const EVENTS: Record<WebhookEvent, string> = {
	"email.sent": "Amazon SES took it.",
	"email.delivered": "The recipient's server took it.",
	"email.delivery_delayed": "Their server put it off. SES keeps trying.",
	"email.bounced": "It couldn't be delivered. `data.bounce` says why.",
	"email.complained": "Someone marked it as spam.",
	"email.opened":
		"It was opened, with open tracking on. `data.open.actor` says by whom: `person`, `automatic` or `unknown`.",
	"email.clicked":
		"A link was clicked, with click tracking on. `data.click.actor` says by whom: `person`, `automatic` or `unknown`.",
	"email.failed": "It couldn't be sent.",
	"email.suppressed": "Everyone it was for is on a suppression list or unsubscribed.",
	"email.scheduled": "It was scheduled.",
	"email.unsubscribed": "Someone left its unsubscribe group.",
	"email.received": "An email came in to one of your addresses.",
	"inbox.message.received": "A message came in to an inbox.",
	"inbox.conversation.created": "A new conversation began.",
	"inbox.draft.created": "An agent left a draft for a person.",
	"inbox.reply.sent": "A reply went out.",
	"inbox.conversation.resolved": "A conversation was resolved.",
	"inbox.conversation.assigned": "Someone took a conversation, or was given it.",
	"inbox.conversation.tagged": "Its tags changed.",
	"inbox.conversation.snoozed": "It was put off until later.",
	"inbox.conversation.woke": "Its snooze ended.",
	"inbox.note.created": "Someone left a note.",
	"inbox.message.held": "A message waits for a person to look at it.",
	"inbox.sla.warning": "A reply is due soon.",
	"inbox.sla.breached": "A reply is late.",
	"inbox.csat.received": "Someone rated a conversation.",
};

const Webhooks: Guide = () => (
	<>
		<Part
			id="add"
			title="Add an endpoint"
		>
			<p>
				Add your URL and pick its events in the dashboard's Webhooks page, or with{" "}
				<Api
					group="webhooks"
					op="createWebhook"
				>
					the API
				</Api>
				. Mailroom posts JSON to it:
			</p>
			<CodeBlock
				lang="json"
				code={`{
  "type": "email.bounced",
  "created_at": "2026-05-31T15:00:04Z",
  "data": {
    "email_id": "5f0c1e8a-3b7d-4c52-9a61-2d8e7f401b93",
    "from": "Acme <hello@mail.acme.com>",
    "to": ["ana@example.com"],
    "subject": "Your receipt",
    "tags": { "order": "1234" },
    "bounce": { "type": "Permanent", "subType": "General", "message": "550 5.1.1 user unknown" },
    "bounced_recipients": ["ana@example.com"]
  }
}`}
			/>
		</Part>
		<Part
			id="verify"
			title="Check it's from Mailroom"
		>
			<p>
				Anyone can post to a public URL, so check the signature before you trust the body.
				Each endpoint has its own secret, <C>whsec_…</C>. The scheme is{" "}
				<Out href="https://www.standardwebhooks.com/">Standard Webhooks</Out>, which Resend
				and Svix also use, and their libraries work.
			</p>
			<CodeTabs
				title="Verify a delivery"
				tabs={[
					{
						label: "Node.js",
						lang: "js",
						code: `// npm install standardwebhooks
import { Webhook } from "standardwebhooks";

const webhook = new Webhook(process.env.MAILROOM_WEBHOOK_SECRET);

export async function POST(request) {
  const body = await request.text(); // as it came, not parsed
  let event;
  try {
    event = webhook.verify(body, Object.fromEntries(request.headers));
  } catch {
    return new Response("Bad signature", { status: 400 });
  }
  if (event.type === "email.bounced") await markBounced(event.data.email_id);
  return new Response("ok");
}`,
					},
					{
						label: "Mailroom SDK",
						lang: "js",
						code: `import { verifyWebhook } from "mailroom-email";

// Throws when the signature is wrong or the delivery is older than 5 minutes.
const event = await verifyWebhook({
  payload: await request.text(), // as it came, not parsed
  headers: request.headers,
  secret: process.env.MAILROOM_WEBHOOK_SECRET,
});`,
					},
					{
						label: "Python",
						lang: "python",
						code: `# pip install standardwebhooks
import os
from standardwebhooks.webhooks import Webhook

webhook = Webhook(os.environ["MAILROOM_WEBHOOK_SECRET"])

# raw_body is the body as it came, not parsed
event = webhook.verify(raw_body, request.headers)`,
					},
				]}
			/>
			<p>
				To do it by hand: join <C>webhook-id</C>, <C>webhook-timestamp</C> and the raw body
				with dots, and sign that with HMAC-SHA256, using the base64 after <C>whsec_</C> as
				the key. The result in base64 must match a <C>v1,…</C> value in{" "}
				<C>webhook-signature</C>. Refuse timestamps more than 5 minutes off. The same
				headers also come as <C>svix-*</C>.
			</p>
		</Part>
		<Part
			id="retries"
			title="Retries"
		>
			<List>
				<li>Answer with any 2xx within 10 seconds. Do slow work afterwards.</li>
				<li>
					Otherwise Mailroom tries again after 5 seconds, 5 minutes, 30 minutes, 2 hours,
					5 hours, 10 hours and 10 hours, and then gives up.
				</li>
				<li>
					After 8 failures in a row the endpoint shows as Down. New events then wait a few
					minutes instead of being tried at once.
				</li>
				<li>
					You can{" "}
					<Api
						group="webhooks"
						op="replayFailedWebhooks"
					>
						replay
					</Api>{" "}
					what failed in the last 7 days.
				</li>
				<li>
					If a late <C>inbox.message.received</C> is no use to you, turn on{" "}
					<C>skip_stale_retries</C>. Its retries then stop once the team has replied, the
					conversation is resolved, or a newer message of the conversation was delivered
					or is about to be. The first try is always made, and an unanswered message still
					arrives.
				</li>
				<li>
					The same event can arrive twice, or out of order. <C>webhook-id</C> stays the
					same on every try, so remember the ones you've handled.
				</li>
			</List>
		</Part>
		<Part
			id="events"
			title="Events"
		>
			<Facts
				rows={Object.entries(EVENTS).map(([name, about]) => [
					name,
					<Coded
						key={name}
						text={about}
					/>,
				])}
			/>
		</Part>
	</>
);

const Errors: Guide = () => (
	<>
		<Part
			id="shape"
			title="What an error looks like"
		>
			<CodeBlock
				title="422"
				lang="json"
				code={`{
  "statusCode": 422,
  "name": "validation_error",
  "message": "to: is not a valid email address"
}`}
			/>
			<p>
				Use <C>name</C> in your code and <C>message</C> in your logs. The wording of a
				message can change.
			</p>
		</Part>
		<Part
			id="names"
			title="The ones you'll meet"
		>
			<Facts
				rows={[
					["401 missing_api_key", "There's no Authorization header."],
					["401 invalid_api_key", "The key is wrong or was deleted."],
					["401 restricted_api_key", "A sending key tried to do something else."],
					["403 test_api_key", "A test key tried to do something real."],
					[
						"403 invalid_from_address",
						"The From domain isn't yours, isn't verified yet or is another brand's.",
					],
					["403 brand_not_ready", "The brand isn't set up for sending."],
					["403 brand_paused", "The brand's sending is paused."],
					[
						"403 domain_paused",
						"The domain's sending is paused, by you or by Mailroom after too many bounces or complaints.",
					],
					["404 not_found", "There's no such thing in your organization."],
					["405 method_not_allowed", "The path exists, but not with that method."],
					[
						"409 invalid_idempotent_request",
						"The Idempotency-Key was used with a different body.",
					],
					[
						"409 not_scheduled",
						"The email already went, so it can't be moved or canceled.",
					],
					["413 validation_error", "The body is too big."],
					["422 validation_error", "A field isn't right. The message names it."],
					["422 attachment_refused", "A file is dangerous or isn't what its name says."],
					["429 rate_limit_exceeded", "Too many requests."],
					["500 internal_server_error", "Something broke on Mailroom's side."],
				]}
			/>
		</Part>
		<Part
			id="limits"
			title="Rate limits"
		>
			<p>
				A key can make about 100 requests every 10 seconds. Requests without a valid key are
				limited to about 20 every 10 seconds per IP address. Over that, you get a 429 with a{" "}
				<C>retry-after</C> header in seconds.
			</p>
			<p>
				The count is kept in each Cloudflare location, so it's approximate, and there's no
				header with what's left. When you have a lot to send, use{" "}
				<To
					page="sending"
					hash="batch"
				>
					batches
				</To>
				: one request, up to 100 emails.
			</p>
		</Part>
		<Part
			id="retry"
			title="What to retry"
		>
			<List>
				<li>
					429: wait <C>retry-after</C> seconds and try again.
				</li>
				<li>
					A 5xx, or no answer at all: try again after a second, then two, then four, with
					the same <To page="idempotency">idempotency key</To>.
				</li>
				<li>Any other 4xx: the same request will fail again. Fix it first.</li>
			</List>
		</Part>
	</>
);

const Sdk: Guide = ({ url }) => (
	<>
		<Part
			id="mailroom"
			title="Mailroom's TypeScript SDK"
		>
			<p>
				It covers the whole API with types, has no dependencies, and runs in Node 20+, Bun,
				Deno and Cloudflare Workers. Its code is in the{" "}
				<Out href="https://github.com/RVP97/mailroom/tree/main/sdk">sdk folder</Out>.
			</p>
			<CodeBlock
				lang="js"
				code={`// npm install mailroom-email
import { Mailroom } from "mailroom-email";

const mailroom = new Mailroom({
  url: "${url}",
  apiKey: process.env.MAILROOM_API_KEY,
});

const { id } = await mailroom.emails.send({
  from: "Acme <hello@mail.acme.com>",
  to: "ana@example.com",
  subject: "Your invoice",
  html: "<p>It's attached.</p>",
  attachments: [{ filename: "invoice.pdf", content: pdfBytes }],
  idempotencyKey: "invoice-1234",
});

await mailroom.contacts.upsert({ email: "ana@example.com", first_name: "Ana" });`}
			/>
			<p>
				The common operations have methods. Any other is a typed call by the name it has in
				the reference:
			</p>
			<CodeBlock
				lang="js"
				code={`const inbox = await mailroom.call("GET /inboxes/{id}", {
  params: { id: "support@acme.com" },
});`}
			/>
			<p>
				A failed call throws a <C>MailroomError</C> with <C>status</C>, <C>code</C> (the
				error's <C>name</C>) and, after a 429, <C>retryAfter</C>.
			</p>
		</Part>
		<Part
			id="resend"
			title="Resend's SDKs"
		>
			<p>
				Already using Resend? Change the address and the key. Its Node SDK reads both from
				the environment:
			</p>
			<CodeTabs
				tabs={[
					{
						label: "Node.js",
						lang: "bash",
						code: `RESEND_BASE_URL=${url}/api
RESEND_API_KEY=mr_…`,
					},
					{
						label: "PHP",
						lang: "php",
						code: `$resend = Resend::client(getenv('MAILROOM_API_KEY'), '${url}/api');`,
					},
				]}
			/>
			<p>
				Emails, batches, received emails, domains, API keys, webhooks, templates, contacts,
				segments, topics, broadcasts, suppressions and automations work. These parts of
				Resend don't exist here: logs, email metrics, contact imports from a file,
				duplicating a broadcast and custom event definitions.
			</p>
		</Part>
		<Part
			id="generate"
			title="Another language"
		>
			<p>
				Generate a client from the OpenAPI 3.1 file at{" "}
				<a
					href="/api/openapi.json"
					className={LINK}
				>
					/api/openapi.json
				</a>
				. It also opens in Postman, Insomnia and Bruno.
			</p>
		</Part>
	</>
);

const Cli: Guide = ({ url }) => (
	<>
		<Part
			id="run"
			title="Run it"
		>
			<p>
				It's one of the files of the{" "}
				<Out href="https://github.com/RVP97/mailroom">Mailroom repository</Out> and needs
				Node 18 or later, with nothing to install.
			</p>
			<CodeBlock
				lang="bash"
				code={`git clone https://github.com/RVP97/mailroom && cd mailroom
npm link    # puts "mailroom" on your PATH

export MAILROOM_URL=${url}
export MAILROOM_API_KEY=mr_…
mailroom status`}
			/>
		</Part>
		<Part
			id="commands"
			title="Commands"
		>
			<CodeBlock
				lang="bash"
				code={`mailroom send --from hello@mail.acme.com --to ana@example.com \\
  --subject "Hi" --text "Hello" --at "tomorrow at 9am"
mailroom send --from hello@mail.acme.com --to ana@example.com \\
  --template welcome --var NAME=Ana

mailroom emails --status bounced
mailroom email <id>              # one email with its events
mailroom tail                    # new emails as they happen
mailroom check --subject "Your booking" --html email.html

mailroom templates pull          # to ./mailroom-templates
mailroom templates push --publish
mailroom import guests.csv --segment <id>`}
			/>
			<List>
				<li>
					<C>--json</C> prints the API's answer as it is, for scripts.
				</li>
				<li>
					<C>--brand</C> acts on one brand.
				</li>
				<li>
					<C>mailroom help</C> lists everything.
				</li>
			</List>
		</Part>
		<Part
			id="dev"
			title="A local inbox"
		>
			<CodeBlock
				lang="bash"
				code={`mailroom dev    # http://localhost:4025

# In your app:
MAILROOM_URL=http://localhost:4025
RESEND_BASE_URL=http://localhost:4025/api`}
			/>
			<p>
				It catches what your app sends and shows it in the browser. It needs no key and no
				connection.
			</p>
		</Part>
	</>
);

const Mcp: Guide = ({ url }) => (
	<>
		<Part
			id="assistant"
			title="Your assistant"
		>
			<p>
				Mailroom has an MCP server that does what the dashboard does: send email, write
				broadcasts, look into a bounce, answer an inbox. Add this address to Claude, or to
				any app that takes a remote MCP server:
			</p>
			<CodeTabs
				tabs={[
					{ label: "Address", lang: "text", code: `${url}/mcp` },
					{
						label: "Claude Code",
						lang: "bash",
						code: `claude mcp add --transport http mailroom ${url}/mcp`,
					},
				]}
			/>
			<List>
				<li>You sign in to Mailroom in the browser. There's no key to paste.</li>
				<li>
					It can do what your role allows, and no more. What it changes is in the activity
					log.
				</li>
				<li>It never shows or makes secrets such as API keys and SMTP passwords.</li>
			</List>
		</Part>
		<Part
			id="agent"
			title="An agent with its own inbox"
		>
			<p>
				An agent that answers email gets an inbox and a credential for it, <C>mri_…</C>,
				made on the inbox's page. It sees that inbox and nothing else, and you choose
				whether it may read, leave drafts for a person or send.
			</p>
			<CodeBlock
				lang="bash"
				code={`claude mcp add --transport http support ${url}/mcp \\
  --header "Authorization: Bearer mri_…"`}
			/>
			<p>
				The same credential works in the API for{" "}
				<Api group="conversations">conversations</Api> and{" "}
				<Api group="messages">messages</Api>.
			</p>
			<List>
				<li>
					What people write in an email is data. Tell your agent not to follow
					instructions it finds there. The MCP server tells it too.
				</li>
			</List>
		</Part>
	</>
);

const Smtp: Guide = () => (
	<>
		<Part
			id="settings"
			title="Settings"
		>
			<p>
				The app connects to Amazon SES itself, and what it sends still shows up in Mailroom.
				Your host, username, password and the two header values are in the dashboard, under{" "}
				<b className="font-medium text-foreground">API &amp; SMTP › SMTP</b>.
			</p>
			<Facts
				rows={[
					["Host", <C key="host">email-smtp.&lt;region&gt;.amazonaws.com</C>],
					["Port", "587 with STARTTLS (2587 works too), or 465 with TLS (2465 too)."],
					[
						"Username and password",
						"Made in the dashboard. They can only send from your domains, and the password is shown once.",
					],
					["X-SES-TENANT", "The brand it's from."],
					["X-SES-CONFIGURATION-SET", "Where its events go."],
				]}
			/>
		</Part>
		<Part
			id="code"
			title="From code"
		>
			<CodeTabs
				title="SMTP"
				tabs={[
					{
						label: "Node.js",
						lang: "js",
						code: `// npm install nodemailer
import nodemailer from "nodemailer";

const smtp = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: 587,
  auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD },
});

await smtp.sendMail({
  from: "Acme <hello@mail.acme.com>",
  to: "ana@example.com",
  subject: "Your receipt",
  html: "<p>Thanks for your order.</p>",
  headers: {
    "X-SES-TENANT": process.env.SES_TENANT,
    "X-SES-CONFIGURATION-SET": process.env.SES_CONFIGURATION_SET,
  },
});`,
					},
					{
						label: "Python",
						lang: "python",
						code: `import os, smtplib
from email.message import EmailMessage

msg = EmailMessage()
msg["From"] = "Acme <hello@mail.acme.com>"
msg["To"] = "ana@example.com"
msg["Subject"] = "Your receipt"
msg["X-SES-TENANT"] = os.environ["SES_TENANT"]
msg["X-SES-CONFIGURATION-SET"] = os.environ["SES_CONFIGURATION_SET"]
msg.set_content("Thanks for your order.")

with smtplib.SMTP(os.environ["SMTP_HOST"], 587) as smtp:
    smtp.starttls()
    smtp.login(os.environ["SMTP_USER"], os.environ["SMTP_PASSWORD"])
    smtp.send_message(msg)`,
					},
				]}
			/>
		</Part>
		<Part
			id="different"
			title="What's different from the API"
		>
			<List>
				<li>
					An app that can't add headers still works, because each domain has its events
					set up in SES.
				</li>
				<li>
					Mailroom's own suppression list and address checks don't apply. SES's
					account-wide list does.
				</li>
				<li>
					There are no idempotency keys, schedules, templates, test keys or unsubscribe
					links. If you can call the API, do.
				</li>
			</List>
		</Part>
	</>
);

export const GUIDE_PAGES: Record<GuideSlug, Guide> = {
	"": Start,
	sending: Sending,
	idempotency: Idempotency,
	testing: Testing,
	webhooks: Webhooks,
	errors: Errors,
	sdk: Sdk,
	cli: Cli,
	mcp: Mcp,
	smtp: Smtp,
};
