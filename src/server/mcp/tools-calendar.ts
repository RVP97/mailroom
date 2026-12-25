import { z } from "zod";
import { viewScope } from "../brands";
import { contentCalendar } from "../calendar";
import { brand, brandsOf, orgAt, organization, type Tool } from "./kit";

/** The content calendar (the dashboard's Calendar page). */
export const CALENDAR_TOOLS: Tool[] = [
	{
		name: "get_calendar",
		title: "Content calendar",
		description:
			"What's on the content calendar from `from` to `to` (days, YYYY-MM-DD, both included, at most 62 days apart; the deployment's time zone), across the organization's brands (or one): each broadcast and newsletter issue on the day it went out (sent / sending), goes out (scheduled, with its time) or is planned for (a draft's planned_on), and the campaigns running in those days. Also `automations`: per day, the emails each automation sent (state sent) or will send from runs waiting on that day with an email step next (state due); and `expected`: days a newsletter made from an RSS feed is likely to have its next issue (from how often its feed made one lately; mode send goes out, draft waits as a draft). Plan a draft on a day with save_broadcast's planned_on.",
		input: {
			organization,
			brand,
			from: z
				.string()
				.regex(/^\d{4}-\d{2}-\d{2}$/, "from: YYYY-MM-DD")
				.describe("First day, YYYY-MM-DD"),
			to: z
				.string()
				.regex(/^\d{4}-\d{2}-\d{2}$/, "to: YYYY-MM-DD")
				.describe("Last day, YYYY-MM-DD"),
		},
		readOnly: true,
		run: async (a, ctx) => {
			const org = orgAt(ctx, a.organization);
			const [brands, scope] = await Promise.all([
				brandsOf(org.id, a.brand),
				viewScope(org.id),
			]);
			return contentCalendar({
				brands,
				names: new Map(scope.brands.map((b) => [b.id, b.name])),
				from: a.from as string,
				to: a.to as string,
			});
		},
	},
];
