import { describe, expect, it } from "vitest";
import { launchStackUrl, TEMPLATE_S3_URL } from "@/lib/aws-template";
import { IAM_POLICY } from "@/lib/iam-policy";
import raw from "../aws/mailroom.json?raw";
import updateIam from "../scripts/update-iam.sh?raw";

/** aws/mailroom.json (scripts/aws-template.mjs) against the policy Mailroom documents. */

const template = JSON.parse(raw);
const resources = template.Resources;

describe("the CloudFormation template", () => {
	it("gives the user exactly the documented policy", () => {
		expect(resources.User.Properties.Policies).toEqual([
			{ PolicyName: "mailroom", PolicyDocument: JSON.parse(IAM_POLICY) },
		]);
		expect(resources.User.Properties).not.toHaveProperty("ManagedPolicyArns");
		expect(Object.values(resources).map((r) => (r as { Type: string }).Type)).toEqual([
			"AWS::IAM::User",
			"AWS::IAM::ManagedPolicy",
			"AWS::IAM::AccessKey",
			"AWS::SecretsManager::Secret",
		]);
	});

	it("makes the same SMTP boundary as scripts/update-iam.sh", () => {
		const boundary = resources.SmtpBoundaryPolicy.Properties;
		expect(updateIam).toContain(`--policy-name ${boundary.ManagedPolicyName}`);
		expect(updateIam).toContain(JSON.stringify(boundary.PolicyDocument));
	});

	it("never puts the secret in an output, where anyone who reads the stack sees it", () => {
		expect(JSON.stringify(template.Outputs)).not.toMatch(/GetAtt|AccessKey\.SecretAccessKey/);
		expect(resources.SecretAccessKey.Properties.SecretString).toEqual({
			"Fn::GetAtt": ["AccessKey", "SecretAccessKey"],
		});
	});
});

describe("the Launch stack link", () => {
	it("only shows for a template in S3, the only place CloudFormation opens one from", () => {
		expect(launchStackUrl("eu-west-1", "")).toBeNull();
		if (TEMPLATE_S3_URL)
			expect(TEMPLATE_S3_URL).toMatch(/^https:\/\/[^/]*\bs3[.-][^/]*amazonaws\.com\/.+/);
		const url = "https://acme.s3.us-east-1.amazonaws.com/mailroom.json";
		expect(launchStackUrl("eu-west-1", url)).toBe(
			`https://eu-west-1.console.aws.amazon.com/cloudformation/home?region=eu-west-1#/stacks/quickcreate?templateURL=${encodeURIComponent(url)}&stackName=mailroom`,
		);
	});
});
