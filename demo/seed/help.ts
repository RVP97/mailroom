/**
 * Acme's help center: what its team answers most, written down, so the AI agent has something to
 * answer from. Exporting a board isn't in it, for the list of what the agent couldn't answer.
 */
import { createArticle, saveHelpCenter } from "@/server/help-center";
import { at } from "../clock";
import { ORG } from "./ids";
import type { Ctx } from "./setup";

const ARTICLES = [
	{
		title: "Add or remove seats",
		description: "Invite people at any time and pay only for the days left in the month.",
		category: "Plans and billing",
		html: `<p>Every person who signs in uses one seat.</p>
<h2>How to add more seats</h2>
<p>Go to Settings, then Members, and invite people by email. They can sign in right away. Each new seat is $8 a month.</p>
<h2>Adding people halfway through the month</h2>
<p>You only pay for the days left in the month. The new seats show on your next invoice as a separate line.</p>
<h2>How to remove a seat</h2>
<p>Remove the person in Settings, under Members. Their boards and comments stay.</p>`,
	},
	{
		title: "What the Pro and Team plans include",
		description: "Which plan fits how you work.",
		category: "Plans and billing",
		html: `<h2>Pro</h2>
<p>Pro is $240 a year. It's for one person or a few people who share boards.</p>
<h2>Team</h2>
<p>The Team plan is $960 a year. It fits a team of ten or more, and includes guest access.</p>
<h2>SSO and SCIM</h2>
<p>The Team plan includes SAML SSO, and SCIM to add and remove people from your identity provider. Pro doesn't include SSO.</p>`,
	},
	{
		title: "Switch from monthly to yearly",
		description: "Nothing is lost when you change.",
		category: "Plans and billing",
		html: `<p>Go to Settings, then Billing, and choose Yearly. You won't be losing anything: your projects, members and settings stay as they are.</p>
<p>The rest of the month you already paid comes off the price of the year.</p>`,
	},
];

export async function help(ctx: Ctx) {
	for (const [i, article] of ARTICLES.entries())
		await at(ctx.ago(90 - i * 9, 11), () =>
			createArticle(ORG, { ...article, status: "published" }, "user_jonas"),
		);
	await at(ctx.ago(70, 12), () =>
		saveHelpCenter(ORG, { intro: "Short answers about your account and plans." }, "user_jonas"),
	);
}
