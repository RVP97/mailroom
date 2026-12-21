import { type Address, addressParser, type Email } from "postal-mime";

/** Addresses that never get an automatic reply. */
const ROBOT =
	/^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?|notifications?|alerts?)([@+.-]|$)/i;

/**
 * Mail a machine sent: an automatic answer (out of office, a ticket system, a bounce), a mailing
 * list or a bulk send. Nothing automatic answers it, or two machines would write to each other for
 * ever (RFC 3834). A message that couldn't be read counts as one: nobody knows what it is.
 */
export function isAutomaticMail(parsed: Pick<Email, "headers" | "from"> | null, source?: string) {
	if (!parsed) return true;
	const header = (name: string) =>
		parsed.headers
			.find((h) => h.key === name)
			?.value?.trim()
			.toLowerCase() ?? null;
	const submitted = header("auto-submitted");
	if (submitted && submitted.split(";")[0]?.trim() !== "no") return true;
	if (/\b(bulk|junk|list|auto_reply)\b/.test(header("precedence") ?? "")) return true;
	const suppress = header("x-auto-response-suppress");
	if (suppress && suppress !== "none") return true;
	if (/^multipart\/report\b/.test(header("content-type") ?? "")) return true;
	for (const name of [
		"list-id",
		"list-post",
		"list-unsubscribe",
		"x-autoreply",
		"x-autorespond",
		"x-failed-recipients",
	])
		if (header(name)) return true;
	// Bounces and automatic answers have an empty envelope sender.
	if (source?.trim() === "<>" || header("return-path") === "<>") return true;
	const from = parsed.from?.address ?? "";
	return !from || ROBOT.test(from);
}

/**
 * Whether its From could be read as two different senders: more than one From header, or more than
 * one address in it. What passed DMARC may then not be the one Mailroom shows.
 */
export function ambiguousFrom(parsed: Pick<Email, "headers"> | null) {
	if (!parsed) return true;
	const from = parsed.headers.filter((h) => h.key === "from");
	const addresses = from.flatMap((h) =>
		(addressParser(h.value ?? "") as Address[]).flatMap((a) => a.group ?? [a]),
	);
	return from.length !== 1 || addresses.length !== 1;
}
