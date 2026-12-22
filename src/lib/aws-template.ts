/**
 * The CloudFormation template that makes Mailroom's IAM user (aws/mailroom.json, written by
 * scripts/aws-template.mjs), and the AWS console pages that take it.
 *
 * AWS's one-click "Launch stack" page only opens templates kept in S3. Until the project hosts
 * aws/mailroom.json in a public S3 object and puts its https://…s3….amazonaws.com address here,
 * the dashboard has people download the file and upload it instead.
 */
export const TEMPLATE_S3_URL = "";

const consoleUrl = (region: string) =>
	`https://${region}.console.aws.amazon.com/cloudformation/home?region=${region}`;

/** The one-click page with everything filled in, or null while the template isn't in S3. */
export const launchStackUrl = (region: string, template: string = TEMPLATE_S3_URL) =>
	template
		? `${consoleUrl(region)}#/stacks/quickcreate?templateURL=${encodeURIComponent(template)}&stackName=mailroom`
		: null;

/** The page where a template file is uploaded. */
export const uploadStackUrl = (region: string) => `${consoleUrl(region)}#/stacks/create`;

/** SES's account page, where production access is requested. */
export const sesAccountUrl = (region: string) =>
	`https://${region}.console.aws.amazon.com/ses/home?region=${region}#/account`;
