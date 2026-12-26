import { ArrowUpRight, Download } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { CodeBlock } from "@/components/code-block";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { launchStackUrl, uploadStackUrl } from "@/lib/aws-template";
import { SES_REGIONS } from "@/lib/regions";
import { regionLabel } from "@/lib/setup";
import { useHashScroll } from "@/lib/use-hash-scroll";

/** GovCloud is a separate AWS partition: its own console, and other ARNs than the policy's. */
const REGIONS = Object.keys(SES_REGIONS).filter((r) => !r.startsWith("us-gov-"));

/** The template itself, from the app's own code, so it's the one this version needs. */
async function downloadTemplate() {
	const { default: text } = await import("../../aws/mailroom.json?raw");
	const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
	const a = document.createElement("a");
	a.href = url;
	a.download = "mailroom-aws.json";
	a.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** AWS account › how to make Mailroom's IAM user with CloudFormation, and where its keys go. */
export function AwsUserCard({ region, working }: { region: string; working: boolean }) {
	const [picked, setPicked] = useState(SES_REGIONS[region] ? region : "us-east-1");
	const launch = launchStackUrl(picked);
	useHashScroll("aws-user");
	return (
		<Card
			id="aws-user"
			className="scroll-mt-6 max-md:scroll-mt-16"
		>
			<CardHeader>
				<CardTitle>Mailroom's IAM user</CardTitle>
				<CardDescription>
					{working
						? "Its keys work. Use the template again to update its policy (Update stack) or for another AWS account."
						: "A CloudFormation template makes the user, its policy (below, and nothing more) and its access key. About two minutes."}
				</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				<Field className="sm:w-72">
					<FieldLabel htmlFor="stack-region">Region to send from</FieldLabel>
					<Select
						value={picked}
						onValueChange={setPicked}
					>
						<SelectTrigger id="stack-region">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{REGIONS.map((r) => (
								<SelectItem
									key={r}
									value={r}
								>
									{regionLabel(r)}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					{picked !== region && (
						<FieldDescription>
							Mailroom is set to {region}: change AWS_REGION to {picked} too.
						</FieldDescription>
					)}
				</Field>
				<ol className="list-decimal space-y-2 pl-5 text-sm text-muted-foreground marker:text-faint">
					{launch ? (
						<li>
							Launch the stack, tick the box about IAM resources and choose{" "}
							<strong className="text-foreground">Create stack</strong>.
						</li>
					) : (
						<li>
							Download the template. In CloudFormation, choose{" "}
							<strong className="text-foreground">Upload a template file</strong>,
							name the stack mailroom, tick the box about IAM resources and create it.
						</li>
					)}
					<li>
						When it says CREATE_COMPLETE, its{" "}
						<strong className="text-foreground">Outputs</strong> have the access key ID
						and a link to the secret. The secret itself is in Secrets Manager, not in
						the outputs, where anyone who can see the stack could read it.
					</li>
					<li>
						Give both to the Worker, in Cloudflare (Workers &amp; Pages › your Worker ›
						Settings › Variables and Secrets) or from a terminal:
					</li>
				</ol>
				<CodeBlock
					code={
						"bunx wrangler secret put AWS_ACCESS_KEY_ID\nbunx wrangler secret put AWS_SECRET_ACCESS_KEY"
					}
					lang="bash"
				/>
				<p className="text-sm text-muted-foreground">
					Then delete the secret in Secrets Manager: Mailroom doesn't read it there, and
					AWS charges $0.40 a month for it.
				</p>
			</CardContent>
			<CardFooter className="flex-wrap gap-2">
				{launch ? (
					<Button
						size="sm"
						asChild
					>
						<a
							href={launch}
							target="_blank"
							rel="noopener noreferrer"
						>
							Launch stack
							<ArrowUpRight />
						</a>
					</Button>
				) : (
					<Button
						size="sm"
						variant="outline"
						asChild
						className="order-last"
					>
						<a
							href={uploadStackUrl(picked)}
							target="_blank"
							rel="noopener noreferrer"
						>
							Open CloudFormation
							<ArrowUpRight />
						</a>
					</Button>
				)}
				<Button
					size="sm"
					variant={launch || working ? "outline" : "default"}
					onClick={() =>
						downloadTemplate().catch(() => toast.error("The template didn't download"))
					}
				>
					<Download />
					Download the template
				</Button>
			</CardFooter>
		</Card>
	);
}
