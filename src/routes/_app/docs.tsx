import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { ArrowUpRight, KeyRound, RotateCw } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Method } from "@/components/api-method";
import { ApiPlayground } from "@/components/api-playground";
import { BrandFilter } from "@/components/brand-filter";
import { CodeBlock, CodeTabs } from "@/components/code-block";
import { Confirm } from "@/components/confirm";
import { CopyChip, CopyField } from "@/components/copy";
import { Page, PageHeader, Section, TableCard } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
	createSmtpCredentialsFn,
	deleteSmtpCredentialsFn,
	sendingStatusFn,
	smtpCredentialsFn,
} from "@/functions/settings";
import { API_GROUPS } from "@/lib/api-operations";
import { errorMessage } from "@/lib/errors";
import { formatRelative } from "@/lib/format";
import { useMe } from "@/lib/me";
import { allows } from "@/lib/permissions";
import { listedRow, Sketch, useOpened, usePage } from "@/lib/sketch";

type Tab = "api" | "playground" | "endpoints" | "smtp" | "webhooks";
const TABS: Tab[] = ["api", "playground", "endpoints", "smtp", "webhooks"];

export const Route = createFileRoute("/_app/docs")({
	validateSearch: (s: Record<string, unknown>): { tab?: Tab; brand?: string } => ({
		...(TABS.includes(s.tab as Tab) && s.tab !== "api" ? { tab: s.tab as Tab } : {}),
		...(typeof s.brand === "string" && s.brand ? { brand: s.brand } : {}),
	}),
	loaderDeps: ({ search }) => ({ brand: search.brand }),
	loader: async ({ deps }) => {
		const data = { brand: deps.brand };
		const [sending, smtp] = await Promise.all([
			sendingStatusFn({ data }),
			smtpCredentialsFn({ data }),
		]);
		return { sending, smtp };
	},
	head: () => ({ meta: [{ title: "API & SMTP · Mailroom" }] }),
	component: Docs,
	pendingComponent: DocsSketch,
});

type Data = (typeof Route)["types"]["loaderData"];

/** The guide is the same for everyone; only the SMTP tab shows the brand's tenant and login. */
function DocsSketch() {
	const { search } = usePage(Route);
	const opened = listedRow<Data>("docs-page", search.brand ?? "");
	return (
		<Sketch data={opened ?? { sending: null, smtp: null }}>
			<Docs />
		</Sketch>
	);
}

/** A tab's sections, with a hairline between them. */
const PANEL =
	"flex flex-col gap-10 [&>section+section]:border-t [&>section+section]:border-border/70 [&>section+section]:pt-10";

/** Inline code in running text. */
const C = ({ children }: { children: ReactNode }) => (
	<code className="rounded bg-muted px-1 py-px font-mono whitespace-nowrap text-[0.92em] text-foreground shadow-[inset_0_0_0_1px_var(--border)]">
		{children}
	</code>
);

/** Short facts under an example, one to a line. */
function Notes({ children }: { children: ReactNode }) {
	return (
		<ul className="flex flex-col gap-1.5 text-sm text-muted-foreground text-pretty [&>li]:relative [&>li]:pl-4 [&>li]:before:absolute [&>li]:before:top-[0.55em] [&>li]:before:left-1 [&>li]:before:size-1 [&>li]:before:rounded-full [&>li]:before:bg-border-strong">
			{children}
		</ul>
	);
}

const SEND = {
	from: "Acme <hello@mail.acme.com>",
	to: '["customer@example.com"]',
	subject: "Your receipt",
	html: "<p>Thanks for your order.</p>",
};

function Docs() {
	const { data, search } = usePage(Route);
	const { sending, smtp } = data;
	// Kept for the skeleton without the SMTP username (only its length).
	useOpened(
		"docs-page",
		useMemo(
			() => ({
				...data,
				id: search.brand ?? "",
				smtp: data.smtp && {
					...data.smtp,
					username: "0".repeat(data.smtp.username.length),
				},
			}),
			[data, search.brand],
		),
	);
	const me = useMe();
	const canManage = allows(me.active?.access, "developers:keys");
	const { brand } = search;
	// New credentials, until the page is left: the only time the password can be seen.
	const [fresh, setFresh] = useState<{ username: string; password: string } | null>(null);
	const smtpUser = fresh?.username ?? smtp?.username;
	const tab = search.tab ?? "api";
	const navigate = Route.useNavigate();
	// Each brand has its own SMTP login and SES tenant.
	useEffect(() => setFresh(null), []);
	// The server's first paint draws this page as its own skeleton, where there is no window.
	const base = `${typeof window === "undefined" ? "" : window.location.origin}/api`;
	const region = sending?.tenant_arn?.split(":")[3] ?? "us-east-1";
	const host = `email-smtp.${region}.amazonaws.com`;
	const configurationSet = sending?.configuration_set ?? "mailroom-<organization>";
	const tenant = sending?.tenant_name ?? "mailroom-<organization>";

	return (
		<Page className="max-w-4xl">
			<PageHeader
				title="API & SMTP"
				description="Send from code with the API (it follows Resend's), or from any app that speaks SMTP."
				actions={
					<div className="flex flex-wrap items-center gap-2">
						<Button
							variant="outline"
							asChild
						>
							<a
								href="/developers"
								target="_blank"
								rel="noreferrer"
							>
								<ArrowUpRight />
								Guides and reference
							</a>
						</Button>
						<Button
							variant="outline"
							asChild
						>
							<Link to="/api-keys">
								<KeyRound />
								API keys
							</Link>
						</Button>
					</div>
				}
			/>

			<Tabs
				value={tab}
				onValueChange={(v) =>
					navigate({
						search: { ...(v === "api" ? {} : { tab: v as Tab }), brand },
						replace: true,
						resetScroll: false,
					})
				}
				className="gap-8"
			>
				<div className="-mt-1 overflow-x-auto border-b border-border/70 [scrollbar-width:none]">
					<TabsList
						variant="line"
						className="justify-start gap-5 *:after:bottom-0"
					>
						<TabsTrigger value="api">API</TabsTrigger>
						<TabsTrigger value="playground">Playground</TabsTrigger>
						<TabsTrigger value="endpoints">Endpoints</TabsTrigger>
						<TabsTrigger value="smtp">SMTP</TabsTrigger>
						<TabsTrigger value="webhooks">Webhooks</TabsTrigger>
					</TabsList>
				</div>
				<TabsContent
					value="api"
					className={PANEL}
				>
					<Section
						title="Send with the API"
						description="Authenticate with an API key as a bearer token. Resend's SDKs work too, pointed at this base URL."
					>
						<Card className="grid gap-4 p-5 sm:grid-cols-2">
							<CopyField
								label="Base URL"
								value={base}
							/>
							<LinkField
								label="API key"
								placeholder="Bearer mr_…"
								action="Create one"
								to="/api-keys"
							/>
						</Card>
						<CodeTabs
							data
							title="POST /emails"
							tabs={[
								{
									label: "cURL",
									lang: "bash",
									code: `curl -X POST ${base}/emails \\\n  -H "Authorization: Bearer $MAILROOM_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -H "Idempotency-Key: order-1234-receipt" \\\n  -d '{\n    "from": "${SEND.from}",\n    "to": ${SEND.to},\n    "subject": "${SEND.subject}",\n    "html": "${SEND.html}"\n  }'`,
								},
								{
									label: "Mailroom TS SDK",
									lang: "js",
									code: `// npm install mailroom-email\nimport { Mailroom } from "mailroom-email";\n\nconst mr = new Mailroom({\n  url: "${base.replace(/\/api$/, "")}",\n  apiKey: process.env.MAILROOM_API_KEY!,\n});\n\nawait mr.emails.send({\n  from: "${SEND.from}",\n  to: ${SEND.to},\n  subject: "${SEND.subject}",\n  html: "${SEND.html}",\n  idempotencyKey: "order-1234-receipt",\n});`,
								},
								{
									label: "Node.js (Resend)",
									lang: "js",
									code: `// npm install resend\n// RESEND_BASE_URL=${base} (the SDK reads it)\nimport { Resend } from "resend";\n\nconst resend = new Resend(process.env.MAILROOM_API_KEY);\n\nconst { data, error } = await resend.emails.send({\n  from: "${SEND.from}",\n  to: ${SEND.to},\n  subject: "${SEND.subject}",\n  html: "${SEND.html}",\n  tags: [{ name: "kind", value: "receipt" }],\n});`,
								},
								{
									label: "Python",
									lang: "python",
									code: `import os, requests\n\nr = requests.post(\n    "${base}/emails",\n    headers={"Authorization": f"Bearer {os.environ['MAILROOM_API_KEY']}"},\n    json={\n        "from": "${SEND.from}",\n        "to": ${SEND.to},\n        "subject": "${SEND.subject}",\n        "html": "${SEND.html}",\n    },\n)\nprint(r.json())  # {"id": "..."}`,
								},
								{
									label: "Go",
									code: `req, _ := http.NewRequest("POST", "${base}/emails", strings.NewReader(\`{"from":"${SEND.from}","to":${SEND.to},"subject":"${SEND.subject}","html":"${SEND.html}"}\`))\nreq.Header.Set("Authorization", "Bearer "+os.Getenv("MAILROOM_API_KEY"))\nreq.Header.Set("Content-Type", "application/json")\nresp, err := http.DefaultClient.Do(req)`,
								},
								{
									label: "PHP",
									lang: "php",
									code: `// composer require resend/resend-php\n$resend = Resend::client(getenv('MAILROOM_API_KEY'), '${base}');\n\n$resend->emails->send([\n  'from' => '${SEND.from}',\n  'to' => ['customer@example.com'],\n  'subject' => '${SEND.subject}',\n  'html' => '${SEND.html}',\n]);`,
								},
							]}
						/>
						<Notes>
							<li>
								Errors come back as <C>{"{ statusCode, name, message }"}</C>.
							</li>
							<li>
								Suppressed recipients, those whose domain takes no email, and
								first-time addresses whose mailbox doesn't exist (checked once with
								Emailable, when the deployment has it on) are left out and listed in{" "}
								<C>dropped_recipients</C>. An email with nobody left is recorded as
								suppressed and not sent.
							</li>
						</Notes>
					</Section>
					<Section
						title="Unsubscribe links"
						description={
							<>
								Pass <C>unsubscribe_group</C> (an id of yours, such as a customer's
								or a newsletter's) and Mailroom adds a one-click unsubscribe link
								and the <C>List-Unsubscribe</C> headers mail clients turn into their
								own button.
							</>
						}
					>
						<CodeBlock
							title="POST /emails"
							lang="json"
							code={`{\n  "from": "Acme <hola@acme.mx>",\n  "to": ["ana@example.com"],\n  "subject": "Su factura",\n  "html": "<p>…</p><p><a href=\\"{{{MAILROOM_UNSUBSCRIBE_URL}}}\\">Darse de baja</a></p>",\n  "unsubscribe_group": "customer_123"\n}`}
						/>
						<Notes>
							<li>
								Put <C>{"{{{MAILROOM_UNSUBSCRIBE_URL}}}"}</C> (or Resend's{" "}
								<C>{"{{{RESEND_UNSUBSCRIBE_URL}}}"}</C>) where the link goes.
								Without it, a line is added at the bottom of the HTML and the text.
							</li>
							<li>
								Someone who unsubscribes is left out of later emails in that group
								only, and <C>dropped_recipients</C> says{" "}
								<C>unsubscribed (customer_123)</C>. Emails in other groups, or
								without one, still reach them.
							</li>
							<li>
								Each address gets its own link, so send one email per recipient when
								it matters who left.
							</li>
							<li>
								Webhooks hear <C>email.unsubscribed</C> with{" "}
								<C>{"{ unsubscribed: { email, group } }"}</C>. Bounces and
								complaints stay on the suppression list, for every group.
							</li>
						</Notes>
					</Section>
				</TabsContent>
				<TabsContent
					value="playground"
					className={PANEL}
				>
					<ApiPlayground
						origin={typeof window === "undefined" ? "" : window.location.origin}
					/>
				</TabsContent>
				<TabsContent
					value="endpoints"
					className={PANEL}
				>
					<Section
						title="Every endpoint"
						description={
							<>
								All under <C>/api</C>, with the same API key. Each opens its fields
								and examples in the reference.
							</>
						}
					>
						<TableCard>
							{API_GROUPS.map((g) => (
								<div
									key={g.slug}
									className="border-t border-border/70 first:border-t-0"
								>
									<h3 className="bg-muted/50 px-5 py-2 text-[11px] font-medium tracking-[0.07em] text-faint uppercase">
										{g.name}
									</h3>
									<ul className="divide-y divide-border/70 border-t border-border/70">
										{g.operations.map((o) => (
											<li key={o.id}>
												<a
													href={`/developers/api/${g.slug}#${o.id}`}
													target="_blank"
													rel="noreferrer"
													className="grid gap-x-6 gap-y-1 px-5 py-2.5 text-sm transition-colors hover:bg-accent md:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] md:items-center"
												>
													<span className="flex min-w-0 items-center gap-2.5">
														<Method m={o.method} />
														<code
															className="min-w-0 truncate font-mono text-xs"
															title={o.path}
														>
															{o.path}
														</code>
													</span>
													<span className="text-muted-foreground text-pretty">
														{o.summary}
													</span>
												</a>
											</li>
										))}
									</ul>
								</div>
							))}
						</TableCard>
					</Section>
				</TabsContent>
				<TabsContent
					value="smtp"
					className={PANEL}
				>
					<Section
						title="Send over SMTP"
						description="For apps that only speak SMTP (WordPress, a hotel PMS, a printer). They connect to Amazon SES directly; the two headers put each email in its brand, so its events show up here."
						actions={
							<BrandFilter
								brands={me.brands}
								value={brand ?? me.brands[0]?.id}
								all={null}
								onChange={(b) =>
									navigate({
										search: (s) => ({
											...s,
											brand: b === me.brands[0]?.id ? undefined : b,
										}),
										replace: true,
										resetScroll: false,
									})
								}
							/>
						}
					>
						<Card className="divide-y divide-border/70">
							<div className="grid gap-4 p-5 sm:grid-cols-2">
								<CopyField
									label="Host"
									value={host}
								/>
								<CopyField
									label="Port"
									value="587"
									hint={
										<p className="leading-6">
											With STARTTLS; <CopyChip value="2587" /> works too. TLS
											from the start: <CopyChip value="465" /> or{" "}
											<CopyChip value="2465" />
										</p>
									}
								/>
								<SmtpLogin
									saved={smtp}
									fresh={fresh}
									onCreated={setFresh}
									canManage={canManage}
									brand={brand}
								/>
							</div>
							<div className="flex flex-col gap-4 p-5">
								<div>
									<h3 className="text-sm font-medium">Headers</h3>
									<p className="mt-0.5 text-sm text-muted-foreground">
										Add both to every email, if the app lets you.
									</p>
								</div>
								<div className="grid gap-4 sm:grid-cols-2">
									<CopyField
										label={
											<span className="font-mono text-xs">X-SES-TENANT</span>
										}
										value={tenant}
									/>
									<CopyField
										label={
											<span className="font-mono text-xs">
												X-SES-CONFIGURATION-SET
											</span>
										}
										value={configurationSet}
									/>
								</div>
								{sending?.marketing_tenant_name && (
									<p className="text-sm text-muted-foreground text-pretty">
										From a marketing domain, use{" "}
										<CopyChip value={sending.marketing_tenant_name} /> and{" "}
										<CopyChip
											value={sending.marketing_configuration_set ?? ""}
										/>{" "}
										instead, so newsletters keep their own reputation.
									</p>
								)}
							</div>
						</Card>
						<CodeTabs
							data
							title="SMTP"
							tabs={[
								{
									label: "Node.js",
									lang: "js",
									code: `// npm install nodemailer\nimport nodemailer from "nodemailer";\n\nconst smtp = nodemailer.createTransport({\n  host: "${host}",\n  port: 587,\n  auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD },\n});\n\nawait smtp.sendMail({\n  from: "${SEND.from}",\n  to: "customer@example.com",\n  subject: "${SEND.subject}",\n  html: "${SEND.html}",\n  headers: {\n    "X-SES-TENANT": "${tenant}",\n    "X-SES-CONFIGURATION-SET": "${configurationSet}",\n  },\n});`,
								},
								{
									label: "Python",
									lang: "python",
									code: `import os, smtplib\nfrom email.message import EmailMessage\n\nmsg = EmailMessage()\nmsg["From"] = "${SEND.from}"\nmsg["To"] = "customer@example.com"\nmsg["Subject"] = "${SEND.subject}"\nmsg["X-SES-TENANT"] = "${tenant}"\nmsg["X-SES-CONFIGURATION-SET"] = "${configurationSet}"\nmsg.add_alternative("${SEND.html}", subtype="html")\n\nwith smtplib.SMTP("${host}", 587) as smtp:\n    smtp.starttls()\n    smtp.login(os.environ["SMTP_USER"], os.environ["SMTP_PASSWORD"])\n    smtp.send_message(msg)`,
								},
								{
									label: ".env",
									lang: "bash",
									code: `SMTP_HOST=${host}\nSMTP_PORT=587\nSMTP_USER=${smtpUser ?? ""}\nSMTP_PASSWORD=${fresh?.password ?? ""}`,
								},
							]}
						/>
						<Notes>
							<li>
								An app that can't add headers still works: the configuration set is
								each domain's default in SES (Mailroom sets it when it adds a
								domain), so events arrive anyway.
							</li>
							<li>
								The From address must be at one of this organization's verified{" "}
								<Link
									to="/domains"
									className="font-medium text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground"
								>
									domains
								</Link>
								.
							</li>
							<li>
								SMTP sends skip Mailroom's suppression list and address checks;
								SES's own account-wide suppression list still applies.
							</li>
						</Notes>
					</Section>
				</TabsContent>
				<TabsContent
					value="webhooks"
					className={PANEL}
				>
					<Section
						title="Verify webhooks"
						description={
							<>
								Each POST carries <C>webhook-id</C>, <C>webhook-timestamp</C> and{" "}
								<C>webhook-signature</C> (also as <C>svix-*</C>), the Standard
								Webhooks scheme Resend uses.
							</>
						}
						actions={
							<a
								href="https://www.standardwebhooks.com/"
								target="_blank"
								rel="noreferrer"
								className="inline-flex items-center gap-1 text-sm whitespace-nowrap text-muted-foreground hover:text-foreground"
							>
								Standard Webhooks
								<ArrowUpRight className="size-3.5" />
							</a>
						}
					>
						<CodeTabs
							title="Verify a delivery"
							tabs={[
								{
									label: "Node.js",
									lang: "js",
									code: `// npm install standardwebhooks\nimport { Webhook } from "standardwebhooks";\n\nconst wh = new Webhook(process.env.MAILROOM_WEBHOOK_SECRET); // whsec_...\nconst event = wh.verify(rawBody, {\n  "webhook-id": req.headers["webhook-id"],\n  "webhook-timestamp": req.headers["webhook-timestamp"],\n  "webhook-signature": req.headers["webhook-signature"],\n});\n// event.type: "email.delivered", "email.bounced", …\n// event.data.email_id, event.data.to, event.data.bounce, …`,
								},
								{
									label: "Python",
									lang: "python",
									code: `# pip install standardwebhooks\nimport os\nfrom standardwebhooks.webhooks import Webhook\n\nwh = Webhook(os.environ["MAILROOM_WEBHOOK_SECRET"])  # whsec_...\nevent = wh.verify(raw_body, request.headers)\n# event["type"]: "email.delivered", "email.bounced", …`,
								},
							]}
						/>
					</Section>
				</TabsContent>
			</Tabs>
		</Page>
	);
}

/**
 * A field Mailroom can't fill (SES SMTP credentials are made in the AWS console and shown there
 * once; an API key is shown once when created): where it's made stands where the value would be.
 */
function LinkField({
	label,
	placeholder,
	action,
	href,
	to,
}: {
	label: string;
	placeholder: string;
	action: string;
	href?: string;
	to?: "/api-keys";
}) {
	const className =
		"group flex h-9 min-w-0 items-center gap-2 rounded-lg border border-dashed border-border-strong pr-2.5 pl-3 text-[13px] text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground";
	const body = (
		<>
			<span className="min-w-0 flex-1 truncate">{placeholder}</span>
			<span className="flex shrink-0 items-center gap-0.5 text-xs font-medium text-foreground">
				{action}
				<ArrowUpRight className="size-3.5 text-faint group-hover:text-foreground" />
			</span>
		</>
	);
	return (
		<div className="flex min-w-0 flex-col gap-1.5">
			<span className="text-sm text-muted-foreground">{label}</span>
			{to ? (
				<Link
					to={to}
					className={className}
				>
					{body}
				</Link>
			) : (
				<a
					href={href}
					target="_blank"
					rel="noreferrer"
					className={className}
				>
					{body}
				</a>
			)}
		</div>
	);
}

/**
 * The SMTP username and password: made by Mailroom in one click (an IAM user that can only send
 * from this organization's domains). The password shows only right after it's made.
 */
function SmtpLogin({
	saved,
	fresh,
	onCreated,
	canManage,
	brand,
}: {
	saved: { username: string; created_at: string } | null;
	fresh: { username: string; password: string } | null;
	onCreated: (c: { username: string; password: string } | null) => void;
	canManage: boolean;
	brand: string | undefined;
}) {
	const router = useRouter();
	const [busy, setBusy] = useState(false);
	const [replacing, setReplacing] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const create = async () => {
		setBusy(true);
		try {
			const c = await createSmtpCredentialsFn({ data: { brand } });
			onCreated(c);
			toast.success("SMTP credentials created. Copy the password now.");
			await router.invalidate();
		} catch (error) {
			toast.error(await errorMessage(error));
		} finally {
			setBusy(false);
		}
	};
	const username = fresh?.username ?? saved?.username;
	if (!username)
		return (
			<div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border-strong p-4 sm:col-span-2 sm:flex-row sm:items-center">
				<div className="min-w-0 flex-1">
					<p className="text-sm font-medium">Username and password</p>
					<p className="mt-0.5 text-sm text-muted-foreground text-pretty">
						Mailroom makes them in AWS for this organization. They can only send from
						its domains.
					</p>
				</div>
				{canManage ? (
					<Button
						disabled={busy}
						onClick={create}
					>
						{busy ? <Spinner /> : <KeyRound />}
						Create SMTP credentials
					</Button>
				) : (
					<p className="text-sm text-muted-foreground">
						An owner or admin can create them.
					</p>
				)}
			</div>
		);
	return (
		<>
			<CopyField
				label="Username"
				value={username}
			/>
			{fresh ? (
				<CopyField
					label="Password"
					value={fresh.password}
					hint={
						<span className="font-medium text-[color-mix(in_oklch,var(--warning),var(--foreground)_30%)]">
							Copy it now: it's shown only this once.
						</span>
					}
				/>
			) : (
				<div className="flex min-w-0 flex-col gap-1.5">
					<span className="text-sm text-muted-foreground">Password</span>
					<div className="flex h-9 min-w-0 items-center gap-2 rounded-lg border border-dashed border-border-strong pr-1 pl-3 text-[13px] text-muted-foreground">
						<span
							className="min-w-0 flex-1 truncate"
							title={
								saved ? `Created ${formatRelative(saved.created_at)}` : undefined
							}
						>
							Shown once, when created
						</span>
						{canManage && (
							<Button
								variant="ghost"
								size="xs"
								onClick={() => setReplacing(true)}
							>
								<RotateCw />
								New
							</Button>
						)}
					</div>
				</div>
			)}
			{canManage && (
				<div className="-mt-1 flex justify-end sm:col-span-2">
					<button
						type="button"
						onClick={() => setDeleting(true)}
						className="text-xs text-muted-foreground transition-colors hover:text-destructive"
					>
						Delete SMTP credentials
					</button>
				</div>
			)}
			<Confirm
				open={replacing}
				onOpenChange={setReplacing}
				title="Make a new password?"
				description="The current password stops working at once. Apps that use it need the new one."
				action="Make a new one"
				cancel="Keep it"
				onConfirm={create}
			/>
			<Confirm
				open={deleting}
				onOpenChange={setDeleting}
				title="Delete the SMTP credentials?"
				description="Apps that send with them stop being able to. You can create new ones any time."
				action="Delete credentials"
				onConfirm={async () => {
					try {
						await deleteSmtpCredentialsFn({ data: { brand } });
						onCreated(null);
						toast.success("SMTP credentials deleted");
						await router.invalidate();
					} catch (error) {
						toast.error(await errorMessage(error));
					}
				}}
			/>
		</>
	);
}
