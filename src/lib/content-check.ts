/**
 * Checks on an email's content before it goes, for what makes inboxes file mail as spam or cut it
 * short: shared by the dashboard's editors and the API (POST /emails/check). Each finding is a
 * warning (worth fixing) or a note (worth knowing); none stops a send.
 */

export interface ContentFinding {
	level: "warning" | "note";
	code: string;
	message: string;
}

export interface ContentInput {
	subject: string;
	html?: string | null;
	text?: string | null;
	/** Newsletters and broadcasts: they need an unsubscribe link. */
	marketing?: boolean;
	/** Preheader / preview text shown beside the subject in inboxes. */
	preview_text?: string | null;
}

/** Gmail cuts an email's HTML past this ("[Message clipped]"). */
const GMAIL_CLIP = 102 * 1024;

const SHORTENERS =
	/https?:\/\/(?:www\.)?(?:bit\.ly|tinyurl\.com|goo\.gl|t\.co|ow\.ly|is\.gd|buff\.ly|cutt\.ly|rebrand\.ly|shorturl\.at)\//i;

/** Words spam filters weigh, in English and Spanish. */
const SPAMMY =
	/\b(100% free|act now|buy now|cash bonus|click here|earn \$|free money|guaranteed|no cost|risk[- ]free|winner|you have been selected|urgent|gratis total|gane dinero|haga clic aquí|dinero fácil|ganador)\b/i;

const UNSUBSCRIBE =
	/\{\{\{\s*(?:UNSUBSCRIBE_URL|RESEND_UNSUBSCRIBE_URL|MAILROOM_UNSUBSCRIBE_URL)\s*\}\}\}|unsubscribe|darse de baja|darme de baja/i;

/** Valid Mailroom placeholder: {{{KEY}}} or {{{KEY|fallback}}}. */
const VALID_MERGE_TAG = /\{\{\{\s*([A-Za-z_][A-Za-z0-9_.]*)\s*(?:\|([^}]*))?\}\}\}/g;

/** Built-in broadcast variables that Mailroom always populates (no fallback needed). */
const ALWAYS_FILLED_TAGS = new Set([
	"EMAIL",
	"contact.email",
	"UNSUBSCRIBE_URL",
	"RESEND_UNSUBSCRIBE_URL",
	"MAILROOM_UNSUBSCRIBE_URL",
	"WEB_VERSION_URL",
	"REFERRAL_URL",
	"REFERRAL_PAGE_URL",
	"REFERRAL_COUNT",
	"POLL_URL",
	"SURVEY_URL",
]);

export function checkContent(c: ContentInput): ContentFinding[] {
	const out: ContentFinding[] = [];
	const add = (level: ContentFinding["level"], code: string, message: string) =>
		out.push({ level, code, message });
	const subject = c.subject.trim();
	const preview = (c.preview_text ?? "").trim();
	const html = c.html ?? "";
	const text = c.text ?? "";

	if (!subject) add("warning", "no_subject", "It has no subject.");
	else {
		const letters = subject.replace(/[^A-Za-zÀ-ÿ]/g, "");
		if (letters.length >= 8 && letters === letters.toUpperCase())
			add("warning", "caps_subject", "The subject is all capitals, which reads as spam.");
		if (/[!?]{2,}/.test(subject) || /\$\$|€€/.test(subject))
			add("warning", "loud_subject", "The subject repeats ! ? or $; spam filters weigh it.");
		if (subject.length > 90)
			add("note", "long_subject", "The subject is long: phones show about 40 characters.");
	}
	if (c.preview_text !== undefined) {
		if (!preview && c.marketing)
			add(
				"note",
				"no_preview_text",
				"There's no preview text (preheader); inboxes show the first words of the email instead.",
			);
		else if (preview.length > 0 && preview.length < 35)
			add(
				"note",
				"short_preview_text",
				"The preview text is short (under 35 characters); inboxes may pad it with body text.",
			);
		else if (preview.length > 140)
			add(
				"note",
				"long_preview_text",
				"The preview text is over 140 characters and will be truncated in most inboxes.",
			);
	}
	if (SPAMMY.test(`${subject} ${preview} ${html} ${text}`))
		add(
			"note",
			"spammy_words",
			"It uses words spam filters weigh (like “click here” or “guaranteed”).",
		);

	if (html) {
		const bytes = new TextEncoder().encode(html).byteLength;
		if (bytes > GMAIL_CLIP)
			add(
				"warning",
				"gmail_clip",
				`The HTML is ${Math.round(bytes / 1024)} KB: Gmail cuts it past 102 KB, hiding the end (and the unsubscribe link).`,
			);
		const htmlNoComments = html.replace(/<!--[\s\S]*?-->/g, "");
		const visible = html
			.replace(/<(style|script|head)[^>]*>[\s\S]*?<\/\1>/gi, "")
			.replace(/<[^>]+>/g, " ")
			.replace(/&[a-z#0-9]+;/gi, " ")
			.replace(/\s+/g, " ")
			.trim();
		const images = html.match(/<img\b[^>]*>/gi) ?? [];
		if (images.length && visible.length < 80)
			add(
				"warning",
				"image_only",
				"It's almost all images: filters distrust it, and with images off people see nothing.",
			);
		const noAlt = images.filter((i) => !/\balt\s*=\s*["'][^"']+["']/i.test(i)).length;
		if (noAlt)
			add("note", "img_alt", `${noAlt} image${noAlt === 1 ? " has" : "s have"} no alt text.`);
		if (SHORTENERS.test(html))
			add(
				"warning",
				"shortener",
				"It links through a URL shortener, which filters distrust.",
			);
		if (/\b(?:href|src)\s*=\s*["']\s*(?:javascript|vbscript):/i.test(html))
			add(
				"warning",
				"unsafe_uri",
				"It contains a javascript: or vbscript: URI, which inboxes strip and filters flag.",
			);
		if (/href\s*=\s*["']http:\/\//i.test(html))
			add("note", "http_links", "Some links use http:// instead of https://.");
		if (images.some((i) => /\bsrc\s*=\s*["']http:\/\//i.test(i)))
			add(
				"note",
				"http_images",
				"Some images use http:// instead of https:// and may be blocked.",
			);
		const links = (html.match(/<a\b[^>]*href/gi) ?? []).length;
		if (links > 30)
			add("note", "many_links", `It has ${links} links; fewer reads less like spam.`);
		if (/<script\b/i.test(html) || /<form\b/i.test(html))
			add(
				"warning",
				"script_form",
				"Inboxes strip scripts and forms, and filters distrust them.",
			);
		if (/<(?:iframe|video|audio|object|embed)\b/i.test(html))
			add(
				"warning",
				"unsupported_media",
				"Inboxes strip <iframe>, <video>, <audio>, <object> and <embed> tags.",
			);
		if (
			/<svg\b/i.test(htmlNoComments) ||
			images.some((i) =>
				/\bsrc\s*=\s*["']\s*(?:data:image\/svg|[^"']*\.svg(?:[?#]|["']))/i.test(i),
			)
		)
			add(
				"warning",
				"inline_svg",
				"Gmail and Outlook strip inline <svg> and block SVG images; use PNG or JPEG.",
			);
		if (images.some((i) => /\bsrc\s*=\s*["']\s*data:image\/(?!svg)/i.test(i)))
			add(
				"warning",
				"data_uri_image",
				"Gmail and Outlook.com block data:image/ base64 images and they bloat payload size; host images over HTTPS or use CID attachments.",
			);
		if (
			/(?:^|[;{"\s])(?:display\s*:\s*(?:inline-)?(?:flex|grid)|position\s*:\s*(?:fixed|absolute|sticky))\b/i.test(
				htmlNoComments,
			)
		)
			add(
				"note",
				"outlook_layout_css",
				"Outlook for Windows ignores CSS flexbox, grid, and absolute/fixed positioning; use tables for layout.",
			);
		if (/<html\b/i.test(html) && !/<html\b[^>]*\blang\s*=\s*["']?[a-z]{2,}/i.test(html))
			add(
				"note",
				"missing_lang",
				'The <html> tag has no lang attribute (e.g. <html lang="en">), which screen readers need.',
			);
		const tables = htmlNoComments.match(/<table\b[^>]*>/gi) ?? [];
		if (
			tables.length &&
			!/<th\b/i.test(htmlNoComments) &&
			tables.some((t) => !/\brole\s*=\s*["'](?:presentation|none)["']/i.test(t))
		)
			add(
				"note",
				"layout_table_role",
				'Layout tables are missing role="presentation", so screen readers announce table structure.',
			);
		if (
			/<head\b/i.test(html) &&
			/@media[^{]*prefers-color-scheme\s*:\s*dark/i.test(html) &&
			!/<meta\b[^>]*name\s*=\s*["'](?:color-scheme|supported-color-schemes)["']/i.test(
				html,
			) &&
			!/(?<![a-z-])color-scheme\s*:/i.test(html)
		)
			add(
				"note",
				"dark_mode_meta",
				'Dark-mode styles need <meta name="color-scheme" content="light dark"> so Apple Mail and Outlook honor them.',
			);
		if (typeof c.text === "string" && !text.trim())
			add(
				"note",
				"no_plain_text",
				"It has no plain-text version: spam filters penalize HTML-only emails.",
			);
	}
	if (!html && !text) add("warning", "no_content", "It has no content.");

	const htmlForMerge = html
		.replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/gi, "")
		.replace(/<!--[\s\S]*?-->/g, "");
	const mergeSource = `${subject}\n${preview}\n${htmlForMerge}\n${text}`;
	const withoutValid = mergeSource.replace(VALID_MERGE_TAG, "");
	const malformed = withoutValid.match(/\{\{\{[^}]*\}\}\}/);
	if (malformed)
		add(
			"warning",
			"malformed_merge_tag",
			`Malformed merge tag ${malformed[0].slice(0, 40)}: variable names must start with a letter or _ and use only letters, digits, _ or .`,
		);
	const withoutTriples = withoutValid.replace(/\{\{\{[^}]*\}\}\}/g, "");
	if (/\{\{\{|\}\}\}/.test(withoutTriples))
		add(
			"warning",
			"unclosed_merge_tag",
			"Unclosed or stray merge tag braces ({{{ or }}}) will render literally in the email.",
		);
	const doubleBrace = withoutTriples.match(
		/(?<!\{)\{\{\s*([A-Za-z_][A-Za-z0-9_.]*)(?:\s*\|[^}]*)?\s*\}\}(?!\})/,
	);
	if (doubleBrace)
		add(
			"warning",
			"double_brace_tag",
			`Double-brace tag ${doubleBrace[0]} won't substitute: Mailroom uses triple braces ({{{${doubleBrace[1]}}}}).`,
		);
	if (c.marketing) {
		const missingFallback: string[] = [];
		const seen = new Set<string>();
		for (const m of mergeSource.matchAll(VALID_MERGE_TAG)) {
			const key = m[1] as string;
			const fallback = m[2]?.trim();
			if (!fallback && !ALWAYS_FILLED_TAGS.has(key) && !seen.has(key)) {
				seen.add(key);
				missingFallback.push(key);
			}
		}
		if (missingFallback.length) {
			const shown = missingFallback
				.slice(0, 3)
				.map((k) => `{{{${k}}}}`)
				.join(", ");
			add(
				"note",
				"merge_tag_no_fallback",
				`Personalization ${missingFallback.length === 1 ? "tag" : "tags"} ${shown}${missingFallback.length > 3 ? ` (+${missingFallback.length - 3} more)` : ""} ${missingFallback.length === 1 ? "has" : "have"} no fallback (e.g. {{{${missingFallback[0]}|there}}}), so contacts missing it see a blank.`,
			);
		}
	}

	if (c.marketing && !UNSUBSCRIBE.test(`${html} ${text}`))
		add(
			"note",
			"no_unsubscribe_link",
			"There's no unsubscribe link in the body; Mailroom adds one at the bottom (and the List-Unsubscribe header).",
		);
	return out;
}
