/**
 * Rejects malformed `/_serverFn/*` requests with 400/413 before TanStack Start hands them to
 * Seroval's `fromJSON` (which throws `Seroval Error (step: 3)` on plain JSON like `{}` and causes
 * TanStack Start to log `console.error` and answer 500).
 */

const SERVER_FN_PREFIX = "/_serverFn/";
const MAX_GET_PAYLOAD_LENGTH = 1_000_000;
/**
 * Valid large JSON bodies (e.g. `uploadMediaFn` base64 images) already carry `x-tsr-serverfn: true`;
 * skip cloning and parsing them a second time to stay inside the Worker CPU budget.
 */
const MAX_POST_INSPECT_BYTES = 65_536;
/** Highest Seroval node type tag handled by `deserialize` in seroval 1.x. */
const MAX_SEROVAL_NODE_TYPE = 36;

function badRequest() {
	return new Response("Bad request", { status: 400 });
}

/** True when `value` has the top-level envelope shape `{ t: { t: <0..36> }, f?, m? }` that `seroval.fromJSON` expects. */
export function isSerovalEnvelope(value: unknown): boolean {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const envelope = value as Record<string, unknown>;
	if (!envelope.t || typeof envelope.t !== "object" || Array.isArray(envelope.t)) return false;
	const root = envelope.t as Record<string, unknown>;
	if (
		typeof root.t !== "number" ||
		!Number.isInteger(root.t) ||
		root.t < 0 ||
		root.t > MAX_SEROVAL_NODE_TYPE
	)
		return false;
	if (envelope.f !== undefined && typeof envelope.f !== "number") return false;
	if (envelope.m !== undefined && !Array.isArray(envelope.m)) return false;
	return true;
}

/**
 * Validates an incoming `/_serverFn/*` request before TanStack Start handles it.
 * Returns a 400/413 Response when the request cannot be a valid server function call, or `null` to proceed.
 */
export async function validateServerFnRequest(
	request: Request,
	url: URL,
): Promise<Response | null> {
	if (url.pathname !== "/_serverFn" && !url.pathname.startsWith(SERVER_FN_PREFIX)) return null;

	const serverFnId = url.pathname.startsWith(SERVER_FN_PREFIX)
		? url.pathname.slice(SERVER_FN_PREFIX.length).split("/")[0]
		: "";
	if (!serverFnId) return badRequest();

	const method = request.method.toUpperCase();
	if (method === "GET") {
		const payloadParam = url.searchParams.get("payload");
		if (!payloadParam) return null;
		if (payloadParam.length > MAX_GET_PAYLOAD_LENGTH)
			return new Response("Payload too large", { status: 413 });
		let parsed: unknown;
		try {
			parsed = JSON.parse(payloadParam);
		} catch {
			return badRequest();
		}
		return isSerovalEnvelope(parsed) ? null : badRequest();
	}

	const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
	if (
		contentType.includes("multipart/form-data") ||
		contentType.includes("application/x-www-form-urlencoded")
	) {
		return null;
	}
	if (!contentType.includes("application/json")) return null;

	// TanStack Start's client always sends `x-tsr-serverFn: true` on JSON server function calls.
	if (request.headers.get("x-tsr-serverfn") !== "true") return badRequest();

	const rawLength = request.headers.get("content-length");
	const contentLength = rawLength === null ? Number.NaN : Number(rawLength);
	if (Number.isFinite(contentLength) && contentLength > MAX_POST_INSPECT_BYTES) return null;

	let parsed: unknown;
	try {
		parsed = await request.clone().json();
	} catch {
		return badRequest();
	}
	return isSerovalEnvelope(parsed) ? null : badRequest();
}
