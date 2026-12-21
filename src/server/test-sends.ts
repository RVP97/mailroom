/**
 * Test sends of a broadcast or a template, shared by the dashboard and the MCP. Sent to one of the
 * brand's contacts, they carry that contact's names and properties as the real send would;
 * to anyone else, blank names, so each placeholder shows its fallback.
 */
import { fill, htmlToText } from "../lib/template-fill";
import { htmlFor, personAt } from "./block-conditions";
import { type Broadcast, escapeHtml } from "./broadcasts";
import { kickDispatcher, rateGate } from "./dispatcher";
import { baseUrl } from "./env";
import { brandForSend, createEmails, parseSend, type SendOptions } from "./send";
import { applyTemplate } from "./templates";

type Source = SendOptions["source"];

async function sendOne(
	organizationId: string,
	input: ReturnType<typeof parseSend>,
	source: Source,
) {
	const brand = await brandForSend(organizationId, [input]);
	const [r] = await createEmails(brand, [input], {
		source,
		kick: kickDispatcher,
		gate: rateGate,
	});
	if (r?.error) throw r.error;
	return r?.id ?? null;
}

/** The saved broadcast to test addresses, subject prefixed [Test]. */
export async function sendBroadcastTest(
	organizationId: string,
	x: Broadcast,
	to: string[],
	source: Source,
) {
	const person = await personAt(x.organization_id, to[0] ?? "");
	const values: Record<string, string | number> = {
		FIRST_NAME: "",
		LAST_NAME: "",
		EMAIL: to[0] ?? "",
		...person?.values,
		WEB_VERSION_URL: `${baseUrl()}/view/${x.id}`,
		REFERRAL_URL: "#referral-link",
		REFERRAL_PAGE_URL: "#referral-page",
		REFERRAL_COUNT: 0,
		POLL_URL: `${baseUrl()}/poll/web/${x.id}`,
		SURVEY_URL: `${baseUrl()}/s/web`,
	};
	// HTML gets the values escaped, as the real send does.
	const escaped = Object.fromEntries(
		Object.entries(values).map(([k, v]) => [k, typeof v === "string" ? escapeHtml(v) : v]),
	);
	const shown = await htmlFor(x, { values, contact: person?.contact, title: x.subject });
	const html = shown ? fill(shown, escaped) : undefined;
	const input = parseSend({
		brand: x.organization_id,
		from: x.from,
		to,
		subject: `[Test] ${fill(x.subject, values)}`,
		reply_to: x.reply_to ?? undefined,
		html,
		text: x.text ? fill(x.text, values) : html ? htmlToText(html) : undefined,
	});
	return sendOne(organizationId, input, source);
}

/** The published template to test addresses, with the variables given (else their fallbacks). */
export async function sendTemplateTest(
	organizationId: string,
	o: {
		template: string;
		to: string[];
		from?: string;
		variables?: Record<string, string | number>;
	},
	source: Source,
) {
	const input = parseSend(
		await applyTemplate(
			organizationId,
			{
				to: o.to,
				...(o.from?.trim() ? { from: o.from.trim() } : {}),
				template: { id: o.template, variables: o.variables },
			},
			"",
			{ as: o.to[0] },
		),
	);
	return sendOne(organizationId, input, source);
}
