/** What AWS's refusals mean and what to do about them, in plain words (the setup checklist). */

export interface AwsRefusal {
	/** SES's error type, or a query API's code (SNS, STS). */
	type: string;
	message: string;
}

/** The action a policy refused ("is not authorized to perform: ses:GetAccount"), or null. */
const refusedAction = (message: string) =>
	/not authorized to perform:? ([a-z0-9-]+:[A-Za-z0-9*]+)/i.exec(message)?.[1] ?? null;

/** One sentence or two for the person setting Mailroom up; null for an error it doesn't know. */
export function explainAwsError({ type, message }: AwsRefusal, region: string): string | null {
	const all = `${type} ${message}`;
	if (/SignatureDoesNotMatch|InvalidSignature/i.test(all))
		return "The secret doesn't belong to this access key. Copy AWS_SECRET_ACCESS_KEY again, whole and without spaces.";
	if (/UnrecognizedClient|InvalidClientTokenId|security token .* invalid/i.test(all))
		return `AWS doesn't know this access key in ${region}. Check AWS_ACCESS_KEY_ID for a typo, that the key is active in IAM, and that the region is turned on for your AWS account.`;
	if (/ExpiredToken/i.test(all))
		return "These are temporary keys and they expired. Mailroom needs an IAM user's access key.";
	if (/AccessDenied|NotAuthorized|AuthorizationError|not authorized to perform/i.test(all)) {
		const action = refusedAction(message);
		return `The keys work, but their IAM user isn't allowed to ${action ? `do ${action}` : "do this"}. Give it Mailroom's policy (AWS account page).`;
	}
	if (/SubscriptionRequired|OptInRequired|needs a subscription/i.test(all))
		return "This AWS account hasn't finished signing up. Finish it in the AWS console (a payment card and a phone check), then try again.";
	if (/Throttl|TooManyRequests/i.test(all))
		return "AWS is getting too many calls right now. Try again in a minute.";
	if (/TimeoutError|aborted due to timeout|didn't answer|fetch failed|connection lost/i.test(all))
		return `Amazon SES didn't answer in ${region}. Check the region's name, then try again.`;
	return null;
}

/** A send's error, when it's the sandbox's: SES refuses addresses nobody verified. */
export const isSandboxRefusal = (message: string) =>
	/address(es)? (is|are) not verified/i.test(message);
