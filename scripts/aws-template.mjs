#!/usr/bin/env node
/**
 * Writes aws/mailroom.json, the CloudFormation template that makes Mailroom's IAM user, from the
 * policy in src/lib/iam-policy.ts (run it after changing the policy; test/aws-template.test.ts
 * fails while they differ).
 *
 *   node scripts/aws-template.mjs
 *
 * The secret access key never goes in a stack output: outputs are plain text to anyone who can
 * read the stack, stay in it for good, and are printed by the CLI and build logs. It's kept in
 * Secrets Manager instead: encrypted, read only with secretsmanager:GetSecretValue, and each read
 * is in CloudTrail.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { IAM_POLICY } from "../src/lib/iam-policy.ts";

// CloudFormation's own placeholders, not JavaScript's.
const sub = (text) => ({ "Fn::Sub": text.replaceAll("<", "${").replaceAll(">", "}") });
// Named after the stack's id: a deleted secret keeps its name taken for days.
const secretName = {
	"Fn::Join": [
		"-",
		["mailroom", { "Fn::Select": [2, { "Fn::Split": ["/", { Ref: "AWS::StackId" }] }] }],
	],
};

const template = {
	AWSTemplateFormatVersion: "2010-09-09",
	Description:
		"Mailroom: the IAM user it sends email with, and that user's access key. Create it in the region you'll send from.",
	Parameters: {
		UserName: {
			Type: "String",
			Default: "mailroom",
			AllowedPattern: "[A-Za-z0-9_+=,.@-]{1,64}",
			Description:
				"The IAM user's name. Change it only if the account already has one called mailroom.",
		},
		SmtpBoundary: {
			Type: "String",
			Default: "Create",
			AllowedValues: ["Create", "Already there"],
			Description:
				"SMTP credentials need a policy called mailroom-smtp-boundary. Pick Already there if scripts/update-iam.sh made it.",
		},
	},
	Conditions: { MakeBoundary: { "Fn::Equals": [{ Ref: "SmtpBoundary" }, "Create"] } },
	Resources: {
		User: {
			Type: "AWS::IAM::User",
			Properties: {
				UserName: { Ref: "UserName" },
				Policies: [{ PolicyName: "mailroom", PolicyDocument: JSON.parse(IAM_POLICY) }],
			},
		},
		SmtpBoundaryPolicy: {
			Type: "AWS::IAM::ManagedPolicy",
			Condition: "MakeBoundary",
			Properties: {
				ManagedPolicyName: "mailroom-smtp-boundary",
				Description: "The most a Mailroom SMTP user can do: send email",
				PolicyDocument: {
					Version: "2012-10-17",
					Statement: [{ Effect: "Allow", Action: "ses:SendRawEmail", Resource: "*" }],
				},
			},
		},
		AccessKey: { Type: "AWS::IAM::AccessKey", Properties: { UserName: { Ref: "User" } } },
		SecretAccessKey: {
			Type: "AWS::SecretsManager::Secret",
			Properties: {
				Name: secretName,
				Description: "Mailroom's AWS_SECRET_ACCESS_KEY. Delete it once it's in Cloudflare.",
				SecretString: { "Fn::GetAtt": ["AccessKey", "SecretAccessKey"] },
			},
		},
	},
	Outputs: {
		Region: { Description: "AWS_REGION", Value: { Ref: "AWS::Region" } },
		AccessKeyId: { Description: "AWS_ACCESS_KEY_ID", Value: { Ref: "AccessKey" } },
		SecretAccessKeyPage: {
			Description: "AWS_SECRET_ACCESS_KEY: open this page and choose Retrieve secret value",
			Value: {
				"Fn::Join": [
					"",
					[
						sub(
							"https://<AWS::Region>.console.aws.amazon.com/secretsmanager/secret?region=<AWS::Region>&name=",
						),
						secretName,
					],
				],
			},
		},
		SecretAccessKeyCommand: {
			Description: "Or put it in Cloudflare from a terminal, without showing it",
			Value: sub(
				"aws secretsmanager get-secret-value --region <AWS::Region> --secret-id <SecretAccessKey> --query SecretString --output text | bunx wrangler secret put AWS_SECRET_ACCESS_KEY",
			),
		},
	},
};

const file = fileURLToPath(new URL("../aws/mailroom.json", import.meta.url));
fs.writeFileSync(file, `${JSON.stringify(template, null, "\t")}\n`);
// As `bun run lint` wants it.
execFileSync(fileURLToPath(new URL("../node_modules/.bin/biome", import.meta.url)), [
	"format",
	"--write",
	file,
]);
