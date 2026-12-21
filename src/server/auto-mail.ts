import { type Address, addressParser, type Email } from "postal-mime";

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
