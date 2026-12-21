import type { schema } from "./db";

/**
 * How a team's line on WhatsApp or Telegram went (sent by omnichannel.ts). It's kept on the line,
 * so the inbox can say "Not delivered" under it and send it again.
 */

type Line = Pick<
	typeof schema.chatMessages.$inferSelect,
	"delivery" | "delivery_error" | "delivery_at"
>;

export const EXTERNAL_CHANNELS = { whatsapp: "WhatsApp", telegram: "Telegram" } as const;
export type ExternalChannel = keyof typeof EXTERNAL_CHANNELS;

export const isExternalChannel = (channel: string): channel is ExternalChannel =>
	Object.hasOwn(EXTERNAL_CHANNELS, channel);

/** Still "sending" after this: the Worker that had it died, so it can be sent again. */
export const DELIVERY_STALE_MS = 2 * 60_000;

export const UNSURE = (channel: string) =>
	`${channel} didn't answer, so it may have arrived. Check there before you send it again.`;

/** For the dashboard, the API and MCP; null on channels that Mailroom itself shows. */
export function deliveryView(line: Partial<Line>, now = Date.now()) {
	if (!line.delivery) return null;
	const lost =
		line.delivery === "sending" && Date.parse(line.delivery_at ?? "") < now - DELIVERY_STALE_MS;
	return {
		state: (lost ? "failed" : line.delivery) as "sending" | "sent" | "failed",
		error: lost ? UNSURE("The app") : (line.delivery_error ?? null),
		at: line.delivery_at ?? null,
	};
}
