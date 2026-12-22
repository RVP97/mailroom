import { BookOpen, FileText, Globe, Plus, RefreshCw, Trash2, Wrench } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import {
	Dialog,
	DialogBody,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
	addKnowledgeSourceFn,
	deleteAiActionFn,
	deleteKnowledgeSourceFn,
	listAiAgentExtrasFn,
	refreshKnowledgeSourceFn,
	saveAiActionFn,
} from "@/functions/v3-platform";
import { errorMessage } from "@/lib/errors";
import { formatRelative } from "@/lib/format";
import { Ph, useSketching } from "@/lib/sketch";

type Extras = Awaited<ReturnType<typeof listAiAgentExtrasFn>>;
type Source = Extras["sources"][number];
type Action = Extras["actions"][number];

type CardProps = { data: Extras | null; load: () => Promise<void>; canEdit: boolean };

/** What the agent reads, and what it may look up and do in the organization's own app. */
export function AiKnowledgeAndActions({ canEdit }: { canEdit: boolean }) {
	const sketching = useSketching();
	const [data, setData] = useState<Extras | null>(null);
	const load = useCallback(async () => {
		try {
			setData(await listAiAgentExtrasFn());
		} catch (error) {
			toast.error(await errorMessage(error));
		}
	}, []);
	useEffect(() => {
		if (!sketching) void load();
	}, [load, sketching]);
	return (
		<>
			<KnowledgeCard
				data={data}
				load={load}
				canEdit={canEdit}
			/>
			<ActionsCard
				data={data}
				load={load}
				canEdit={canEdit}
			/>
		</>
	);
}

/** Runs one thing at a time, with its error as a toast. */
function useBusy() {
	const [busy, setBusy] = useState<string | null>(null);
	const run = async (key: string, work: () => Promise<unknown>) => {
		setBusy(key);
		try {
			await work();
			return true;
		} catch (error) {
			toast.error(await errorMessage(error));
			return false;
		} finally {
			setBusy(null);
		}
	};
	return { busy, run };
}

const KINDS = {
	url: ["Web page", "https://docs.acme.com/pricing"],
	sitemap: ["Every page in a sitemap", "https://docs.acme.com/sitemap.xml"],
	markdown: ["Text you paste", ""],
} as const;
type Kind = keyof typeof KINDS;

function KnowledgeCard({ data, load, canEdit }: CardProps) {
	const { busy, run } = useBusy();
	const [open, setOpen] = useState(false);
	const pieces = (n: number) => `${n} ${n === 1 ? "piece" : "pieces"}`;
	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<BookOpen className="size-4 text-muted-foreground" />
					What it knows
				</CardTitle>
				<CardDescription>
					It reads your published help articles and saved replies on its own. Add other
					pages or guides here. Customers get links to public pages only.
				</CardDescription>
				{canEdit && (
					<CardAction>
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => setOpen(true)}
						>
							<Plus />
							Add
						</Button>
					</CardAction>
				)}
			</CardHeader>
			<CardContent>
				{data?.sources.length ? (
					<ul className="divide-y rounded-lg border">
						{data.sources.map((s: Source) => (
							<li
								key={s.id}
								className="flex items-center gap-3 px-3.5 py-2.5"
							>
								{s.kind === "markdown" ? (
									<FileText className="size-4 shrink-0 text-muted-foreground" />
								) : (
									<Globe className="size-4 shrink-0 text-muted-foreground" />
								)}
								<div className="min-w-0 flex-1">
									<p className="truncate text-sm font-medium">{s.title}</p>
									<p className="truncate text-xs text-muted-foreground">
										{s.status === "error" ? (
											<span className="text-destructive">
												{s.last_error ?? "It couldn't be read."}
											</span>
										) : (
											[
												s.url ?? "Only the agent and your team read it",
												pieces(s.chunks_count),
												s.last_synced_at &&
													`read ${formatRelative(s.last_synced_at)}`,
											]
												.filter(Boolean)
												.join(" · ")
										)}
									</p>
								</div>
								{canEdit && (
									<div className="flex shrink-0 gap-1">
										{s.kind !== "markdown" && (
											<Button
												type="button"
												variant="ghost"
												size="icon-sm"
												aria-label={`Read ${s.title} again`}
												title="Read it again"
												disabled={busy !== null}
												onClick={() =>
													void run(s.id, async () => {
														const r = await refreshKnowledgeSourceFn({
															data: { id: s.id },
														});
														await load();
														if (r?.status === "error")
															toast.error(
																`${s.title}: ${r.last_error}`,
															);
														else
															toast.success(
																`${s.title} is up to date`,
															);
													})
												}
											>
												{busy === s.id ? <Spinner /> : <RefreshCw />}
											</Button>
										)}
										<Button
											type="button"
											variant="ghost"
											size="icon-sm"
											aria-label={`Delete ${s.title}`}
											disabled={busy !== null}
											onClick={() =>
												void run(`x${s.id}`, async () => {
													await deleteKnowledgeSourceFn({
														data: { id: s.id },
													});
													await load();
												})
											}
										>
											<Trash2 />
										</Button>
									</div>
								)}
							</li>
						))}
					</ul>
				) : (
					<p className="text-sm text-muted-foreground">
						<Ph>{data ? "Nothing added yet." : "Loading…"}</Ph>
					</p>
				)}
			</CardContent>
			{open && (
				<AddSource
					onClose={() => setOpen(false)}
					onAdded={load}
				/>
			)}
		</Card>
	);
}

function AddSource({ onClose, onAdded }: { onClose: () => void; onAdded: () => Promise<void> }) {
	const { busy, run } = useBusy();
	const [kind, setKind] = useState<Kind>("url");
	const [title, setTitle] = useState("");
	const [url, setUrl] = useState("");
	const [content, setContent] = useState("");
	return (
		<Dialog
			open
			onOpenChange={(o) => !o && onClose()}
		>
			<DialogContent className="sm:max-w-lg">
				<form
					className="contents"
					onSubmit={async (e) => {
						e.preventDefault();
						const ok = await run("add", async () => {
							const s = await addKnowledgeSourceFn({
								data: {
									kind,
									title: title.trim(),
									...(kind === "markdown" ? { content } : { url: url.trim() }),
								},
							});
							await onAdded();
							if (s?.status === "error") toast.error(`${s.title}: ${s.last_error}`);
							else toast.success(`The agent can read ${title.trim()} now`);
						});
						if (ok) onClose();
					}}
				>
					<DialogHeader>
						<DialogTitle>Add something it should know</DialogTitle>
						<DialogDescription>
							The agent finds the part that answers a question and says where it read
							it.
						</DialogDescription>
					</DialogHeader>
					<DialogBody className="gap-5">
						<Field>
							<FieldLabel htmlFor="ks-kind">What it is</FieldLabel>
							<Select
								value={kind}
								onValueChange={(v) => setKind(v as Kind)}
							>
								<SelectTrigger
									id="ks-kind"
									className="w-full"
								>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{Object.entries(KINDS).map(([value, [label]]) => (
										<SelectItem
											key={value}
											value={value}
										>
											{label}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</Field>
						<Field>
							<FieldLabel htmlFor="ks-title">Name</FieldLabel>
							<Input
								id="ks-title"
								required
								maxLength={160}
								placeholder="Pricing"
								value={title}
								onChange={(e) => setTitle(e.target.value)}
							/>
						</Field>
						{kind === "markdown" ? (
							<Field>
								<FieldLabel htmlFor="ks-content">Text</FieldLabel>
								<Textarea
									id="ks-content"
									required
									rows={8}
									placeholder="Paste a guide or your answers to common questions."
									value={content}
									onChange={(e) => setContent(e.target.value)}
								/>
								<FieldDescription>
									Customers never see this text or its name, but the agent answers
									from it. Leave out what they shouldn't know.
								</FieldDescription>
							</Field>
						) : (
							<Field>
								<FieldLabel htmlFor="ks-url">Address</FieldLabel>
								<Input
									id="ks-url"
									type="url"
									required
									placeholder={KINDS[kind][1]}
									value={url}
									onChange={(e) => setUrl(e.target.value)}
								/>
							</Field>
						)}
					</DialogBody>
					<DialogFooter>
						<Button
							type="submit"
							disabled={busy !== null}
						>
							{busy && <Spinner />}
							Add
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

function ActionsCard({ data, load, canEdit }: CardProps) {
	const { busy, run } = useBusy();
	const [editing, setEditing] = useState<Action | "new" | null>(null);
	const save = (a: Action, set: Partial<Action>) =>
		run(a.id, async () => {
			await saveAiActionFn({
				data: {
					id: a.id,
					name: a.name,
					description: a.description,
					method: a.method,
					url: a.url,
					...set,
				},
			});
			await load();
		});
	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<Wrench className="size-4 text-muted-foreground" />
					What it can look up and do
				</CardTitle>
				<CardDescription>
					Addresses in your own app it may call: an order's status, a refund. Mailroom
					says who the customer is, and only when their identity is verified.
				</CardDescription>
				{canEdit && (
					<CardAction>
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => setEditing("new")}
						>
							<Plus />
							Add
						</Button>
					</CardAction>
				)}
			</CardHeader>
			<CardContent>
				{data?.actions.length ? (
					<ul className="divide-y rounded-lg border">
						{data.actions.map((a) => (
							<li
								key={a.id}
								className="flex items-start gap-3 px-3.5 py-3"
							>
								<div className="min-w-0 flex-1">
									<p className="flex flex-wrap items-center gap-2 text-sm font-medium">
										<span className="truncate">{a.name}</span>
										{a.method !== "GET" && (
											<Badge variant="outline">Changes something</Badge>
										)}
									</p>
									<p className="text-sm text-muted-foreground">{a.description}</p>
									<p className="truncate font-mono text-xs text-muted-foreground">
										{a.method} {a.url}
									</p>
									{a.enabled && a.needs.blocked && (
										<p className="mt-1.5 text-sm text-amber-700 dark:text-amber-400">
											The agent doesn't use it yet. {a.needs.blocked}
										</p>
									)}
								</div>
								<div className="flex shrink-0 items-center gap-1.5">
									{canEdit && (
										<>
											<Button
												type="button"
												variant="ghost"
												size="sm"
												onClick={() => setEditing(a)}
											>
												Edit
											</Button>
											<Button
												type="button"
												variant="ghost"
												size="icon-sm"
												aria-label={`Delete ${a.name}`}
												disabled={busy !== null}
												onClick={() =>
													void run(`x${a.id}`, async () => {
														await deleteAiActionFn({
															data: { id: a.id },
														});
														await load();
													})
												}
											>
												<Trash2 />
											</Button>
										</>
									)}
									<Switch
										aria-label={`Use ${a.name}`}
										checked={a.enabled}
										disabled={!canEdit || busy !== null}
										onCheckedChange={(enabled) => void save(a, { enabled })}
									/>
								</div>
							</li>
						))}
					</ul>
				) : (
					<p className="text-sm text-muted-foreground">
						<Ph>{data ? "Nothing added yet." : "Loading…"}</Ph>
					</p>
				)}
			</CardContent>
			{editing && (
				<ActionDialog
					action={editing === "new" ? null : editing}
					onClose={() => setEditing(null)}
					onSaved={load}
				/>
			)}
		</Card>
	);
}

function ActionDialog({
	action,
	onClose,
	onSaved,
}: {
	action: Action | null;
	onClose: () => void;
	onSaved: () => Promise<void>;
}) {
	const { busy, run } = useBusy();
	const [name, setName] = useState(action?.name ?? "");
	const [description, setDescription] = useState(action?.description ?? "");
	const [method, setMethod] = useState<Action["method"]>(action?.method ?? "GET");
	const [url, setUrl] = useState(action?.url ?? "");
	const [body, setBody] = useState(action?.body_template ?? "");
	const [header, setHeader] = useState("");
	const [runAlone, setRunAlone] = useState(action?.run_alone ?? false);
	const [open, setOpen] = useState(action?.public_data ?? false);
	return (
		<Dialog
			open
			onOpenChange={(o) => !o && onClose()}
		>
			<DialogContent className="sm:max-w-lg">
				<form
					className="contents"
					onSubmit={async (e) => {
						e.preventDefault();
						const ok = await run("save", async () => {
							await saveAiActionFn({
								data: {
									id: action?.id,
									name: name.trim(),
									description: description.trim(),
									method,
									url: url.trim(),
									body_template: method === "POST" ? body.trim() || null : null,
									...(header.trim()
										? { headers: { authorization: header.trim() } }
										: {}),
									run_alone: method === "POST" && runAlone,
									public_data: open,
								},
							});
							await onSaved();
						});
						if (ok) onClose();
					}}
				>
					<DialogHeader>
						<DialogTitle>
							{action ? `Edit ${action.name}` : "Add an action"}
						</DialogTitle>
						<DialogDescription>
							Write {"{{email}}"} or {"{{user_id}}"} where your app needs to know the
							customer: Mailroom fills in the verified one. The agent fills in
							anything else, like {"{{order_id}}"}, from what the customer wrote.
						</DialogDescription>
					</DialogHeader>
					<DialogBody className="gap-5">
						<Field>
							<FieldLabel htmlFor="act-name">Name</FieldLabel>
							<Input
								id="act-name"
								required
								pattern="[a-z][a-z0-9_]{1,47}"
								title="Lowercase letters, numbers and _"
								placeholder="last_order"
								value={name}
								onChange={(e) => setName(e.target.value)}
							/>
						</Field>
						<Field>
							<FieldLabel htmlFor="act-about">What it does</FieldLabel>
							<Input
								id="act-about"
								required
								minLength={4}
								maxLength={300}
								placeholder="The customer's last order and where it is"
								value={description}
								onChange={(e) => setDescription(e.target.value)}
							/>
							<FieldDescription>
								The agent decides from this when to use it.
							</FieldDescription>
						</Field>
						<Field>
							<FieldLabel htmlFor="act-method">Kind</FieldLabel>
							<Select
								value={method}
								onValueChange={(v) => setMethod(v as Action["method"])}
							>
								<SelectTrigger
									id="act-method"
									className="w-full"
								>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="GET">Looks something up (GET)</SelectItem>
									<SelectItem value="POST">Changes something (POST)</SelectItem>
								</SelectContent>
							</Select>
						</Field>
						<Field>
							<FieldLabel htmlFor="act-url">Address</FieldLabel>
							<Input
								id="act-url"
								type="text"
								required
								placeholder="https://api.acme.com/orders?email={{email}}"
								value={url}
								onChange={(e) => setUrl(e.target.value)}
							/>
						</Field>
						{method === "POST" && (
							<Field>
								<FieldLabel htmlFor="act-body">JSON it sends</FieldLabel>
								<Textarea
									id="act-body"
									rows={3}
									className="font-mono text-sm"
									placeholder={'{"email": "{{email}}", "order": "{{order_id}}"}'}
									value={body}
									onChange={(e) => setBody(e.target.value)}
								/>
							</Field>
						)}
						<Field>
							<FieldLabel htmlFor="act-auth">
								Authorization header (optional)
							</FieldLabel>
							<Input
								id="act-auth"
								type="password"
								autoComplete="off"
								placeholder={
									action?.has_headers
										? "Leave blank to keep the saved one"
										: "Bearer …"
								}
								value={header}
								onChange={(e) => setHeader(e.target.value)}
							/>
						</Field>
						{method === "POST" && (
							<Choice
								id="act-alone"
								checked={runAlone}
								onChange={setRunAlone}
								title="Let the agent run it on its own"
							>
								Only in Automatic, for verified customers, once per message. Off: a
								person does it.
							</Choice>
						)}
						<Choice
							id="act-public"
							checked={open}
							onChange={setOpen}
							title="Anyone may know what it answers"
						>
							For things like stock or opening hours. It then also runs for people
							whose identity isn't verified.
						</Choice>
					</DialogBody>
					<DialogFooter>
						<Button
							type="submit"
							disabled={busy !== null}
						>
							{busy && <Spinner />}
							Save
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

function Choice({
	id,
	checked,
	onChange,
	title,
	children,
}: {
	id: string;
	checked: boolean;
	onChange: (v: boolean) => void;
	title: string;
	children: React.ReactNode;
}) {
	return (
		<div className="flex items-start justify-between gap-4 rounded-lg border px-3.5 py-2.5">
			<label
				htmlFor={id}
				className="min-w-0"
			>
				<span className="block text-sm font-medium">{title}</span>
				<span className="block text-xs text-muted-foreground">{children}</span>
			</label>
			<Switch
				id={id}
				checked={checked}
				onCheckedChange={onChange}
			/>
		</div>
	);
}
