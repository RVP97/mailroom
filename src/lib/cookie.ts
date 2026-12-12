/**
 * Sets (or with `maxAge` 0, clears) a first-party cookie the server reads when it draws a page's
 * skeleton. It has to be written synchronously, before the next navigation asks the server for a
 * page, so the async Cookie Store API won't do.
 */
export function writeCookie(name: string, value: string, maxAge: number) {
	const attributes = maxAge > 0 ? "; SameSite=Lax; Secure" : "";
	// biome-ignore lint/suspicious/noDocumentCookie: written synchronously before the next request (see above)
	document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}${attributes}`;
}
