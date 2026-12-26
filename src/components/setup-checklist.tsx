import { Link, useRouter } from "@tanstack/react-router";
import { ArrowRight, ArrowUpRight, Check, Clock, Send, X } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { CopyText } from "@/components/copy";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { setUpAccountFn } from "@/functions/admin";
import { sendEmailFn, setupStatusFn } from "@/functions/emails";
import { saveBrandTransportFn } from "@/functions/platform";
import { setUpSendingFn } from "@/functions/settings";
import { errorMessage } from "@/lib/errors";
import { useMe } from "@/lib/me";
import {
	detailVaries,
	PRODUCTION_ACCESS_TEXT,
	type SetupAction,
	type SetupItem,
	type SetupKey,
	type SetupStatus,
	standInItem,
	unpackSetup,
	VIA_LABEL,
} from "@/lib/setup";
import { Ph, useSketching } from "@/lib/sketch";
import { cn } from "@/lib/utils";

/** What the checklist looked like last time (packSetup), for the page's skeleton. */
export function setupStandIn(packed: number): SetupStatus {
	const s = unpackSetup(packed);
	if (!s) return { done: true, via: "ses", items: [], next: null, can_skip_aws: false };
	const items = s.states.map(({ key, state }) => standInItem(key, state, s.via));
	return { done: false, via: s.via, items, next: null, can_skip_aws: s.canSkip };
}

const POLL_MS = 6_000;
/** Five minutes: DNS can take longer, and the page says so when it's opened again. */
const POLLS = 50;

/**
 * Overview's setup checklist (src/server/setup-status.ts): each step's real state, the one thing
 * that moves it on and, when it failed, why. It stays until the organization's first real email
 * is delivered, then goes away on its own.
 */
export function SetupChecklist({ setup }: { setup: SetupStatus }) {
	const router = useRouter();
	const me = useMe();
	const sketching = useSketching();
	// Asked again on its own while something is on its way; the page's next load takes over.
	const [live, setLive] = useState<{ from: SetupStatus; now: SetupStatus } | null>(null);
	const s = live?.from === setup ? live.now : setup;
	const refresh = useCallback(async () => {
		const now = await setupStatusFn();
		setLive({ from: setup, now });
		if (now.done) {
			toast.success("Your first email was delivered. Setup is done.");
			await router.invalidate();
		}
	}, [setup, router]);

	const waiting = !sketching && s.items.some((i) => i.state === "waiting" && i.key !== "access");
	const ask = useRef(refresh);
	ask.current = refresh;
	useEffect(() => {
		if (!waiting) return;
		let left = POLLS;
		const timer = setInterval(() => {
			if (document.hidden) return;
			if (--left < 0) return clearInterval(timer);
			// A miss is asked again in a few seconds.
			ask.current().catch(() => {});
		}, POLL_MS);
		return () => clearInterval(timer);
	}, [waiting]);

	const { busy, errors, run } = useSetupRun(async () => {
		await refresh();
	}, me.user.email);

	if (s.done) return null;
	const done = s.items.filter((i) => i.state === "done").length;
	return (
		<Card data-setup>
			<div className="flex items-center justify-between gap-4 px-5 pt-4 pb-3">
				<div>
					<h2 className="text-sm font-semibold">Get to your first email</h2>
					<p className="text-sm text-muted-foreground">
						<Ph>{done}</Ph> of {s.items.length} done
					</p>
				</div>
				<div
					className="flex w-28 gap-1"
					aria-hidden="true"
				>
					{s.items.map((i) => (
						<span
							key={i.key}
							className={cn(
								"h-1 flex-1 rounded-full",
								i.state === "done"
									? "bg-success"
									: "bg-muted shadow-[inset_0_0_0_1px_var(--border)]",
							)}
						/>
					))}
				</div>
			</div>
			<SetupRows
				items={s.items}
				next={s.next}
				busy={busy}
				errors={errors}
				onRun={run}
			/>
			{s.can_skip_aws && <SkipAws onConnected={() => router.invalidate()} />}
		</Card>
	);
}

/** Runs the steps Mailroom does itself, keeping each one's refusal beside it. */
export function useSetupRun(after: () => Promise<void>, email: string) {
	const [busy, setBusy] = useState<SetupKey | null>(null);
	const [errors, setErrors] = useState<Partial<Record<SetupKey, string>>>({});
	const run = async (key: SetupKey, action: SetupAction) => {
		if (busy || (action.kind !== "run" && action.kind !== "test")) return;
		setBusy(key);
		setErrors((e) => ({ ...e, [key]: undefined }));
		try {
			try {
				if (action.kind === "test")
					await sendEmailFn({
						data: {
							from: action.from,
							to: email,
							subject: "Mailroom works",
							text: `This is the first email from ${action.from.split("@")[1]}, sent from Mailroom's setup checklist. If you can read it, you're set up.`,
						},
					});
				else if (action.run === "events") await setUpAccountFn({ data: {} });
				else await setUpSendingFn({ data: {} });
			} catch (error) {
				const message = await errorMessage(error);
				setErrors((e) => ({ ...e, [key]: message }));
			}
			// Done or refused, the list says where things are now.
			await after().catch(async (error) => toast.error(await errorMessage(error)));
		} finally {
			setBusy(null);
		}
	};
	return { busy, errors, run };
}

/** The steps: done and not-yet ones in a line each, the rest with what to do. */
export function SetupRows({
	items,
	next,
	busy,
	errors,
	onRun,
}: {
	items: SetupItem[];
	next: SetupKey | null;
	busy: SetupKey | null;
	errors: Partial<Record<SetupKey, string>>;
	onRun: (key: SetupKey, action: SetupAction) => void;
}) {
	return (
		<ol className="border-t">
			{items.map((i, n) => {
				// A refusal just now says more than the state found after it.
				const error = i.state === "done" ? null : (errors[i.key] ?? i.error);
				const isNext = i.key === next;
				return (
					<li
						key={i.key}
						data-setup-item={i.key}
						data-state={i.state}
						className={cn(
							"flex gap-3.5 border-b border-border/70 px-5 py-3 last:border-0",
							isNext && "bg-brand/[0.035]",
						)}
					>
						<StepMark
							state={i.state}
							isNext={isNext}
							n={n + 1}
						/>
						<div className="flex min-w-0 flex-1 flex-col gap-2.5 sm:flex-row sm:items-start sm:gap-6">
							<div className="min-w-0 flex-1">
								<p
									className={cn(
										"flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm font-medium",
										(i.state === "done" || i.state === "blocked") &&
											"text-muted-foreground",
									)}
								>
									{i.title}
									{i.note && (
										<span className="min-w-0 truncate text-xs font-normal text-muted-foreground">
											<Ph>{i.note}</Ph>
										</span>
									)}
								</p>
								{i.detail && (
									<p className="max-w-2xl text-sm text-pretty text-muted-foreground [overflow-wrap:anywhere]">
										{detailVaries(i) ? <Ph>{i.detail}</Ph> : i.detail}
									</p>
								)}
								{i.ask && (
									<p className="mt-1 text-sm text-muted-foreground">{i.ask}</p>
								)}
								{error && (
									<p
										role="alert"
										className="mt-1.5 max-w-2xl text-sm text-destructive [overflow-wrap:anywhere]"
									>
										{error}
									</p>
								)}
								{i.key === "access" && i.state === "todo" && !i.ask && (
									<ProductionAccessHelp />
								)}
							</div>
							{i.action && (
								<ActionButton
									action={i.action}
									primary={isNext}
									busy={busy === i.key}
									disabled={busy !== null}
									onRun={() => i.action && onRun(i.key, i.action)}
								/>
							)}
						</div>
					</li>
				);
			})}
		</ol>
	);
}

const STATE_WORD = {
	done: "Done",
	todo: "To do",
	waiting: "Waiting",
	failed: "Needs fixing",
	blocked: "Comes after the steps above",
};

function StepMark({ state, isNext, n }: { state: SetupItem["state"]; isNext: boolean; n: number }) {
	return (
		<span
			className={cn(
				"flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums",
				state === "failed"
					? "bg-destructive text-white"
					: state === "done"
						? "bg-success text-white"
						: state !== "waiting" && isNext
							? "bg-brand text-brand-foreground"
							: "text-muted-foreground shadow-[inset_0_0_0_1px_var(--border-strong)]",
			)}
		>
			<span className="sr-only">{STATE_WORD[state]}</span>
			{state === "done" ? (
				<Check
					className="size-3"
					strokeWidth={3}
				/>
			) : state === "failed" ? (
				<X
					className="size-3"
					strokeWidth={3}
				/>
			) : state === "waiting" ? (
				<Clock className="size-3" />
			) : (
				<span aria-hidden="true">{n}</span>
			)}
		</span>
	);
}

function ActionButton({
	action,
	primary,
	busy,
	disabled,
	onRun,
}: {
	action: SetupAction;
	primary: boolean;
	busy: boolean;
	disabled: boolean;
	onRun: () => void;
}) {
	const look = {
		size: "sm",
		variant: primary ? "default" : "outline",
		className: "self-start",
	} as const;
	if (action.kind === "page")
		return (
			<Button
				asChild
				{...look}
			>
				<Link
					to={action.to as "/"}
					search={(action.search ?? {}) as never}
					hash={action.hash}
				>
					{action.label}
					<ArrowRight />
				</Link>
			</Button>
		);
	if (action.kind === "url") {
		const safeUrl =
			/^https?:\/\//i.test(action.url.trim()) ||
			(action.url.trim().startsWith("/") && !action.url.trim().startsWith("//"))
				? action.url.trim()
				: undefined;
		if (!safeUrl) return null;
		return (
			<Button
				asChild
				{...look}
			>
				<a
					href={safeUrl}
					target="_blank"
					rel="noopener noreferrer"
				>
					{action.label}
					<ArrowUpRight />
				</a>
			</Button>
		);
	}
	return (
		<Button
			type="button"
			{...look}
			disabled={disabled}
			onClick={onRun}
		>
			{busy ? <Spinner /> : action.kind === "test" ? <Send /> : null}
			{action.label}
		</Button>
	);
}

const Help = ({ summary, children }: { summary: string; children: ReactNode }) => (
	<details className="mt-1.5 max-w-2xl text-sm text-muted-foreground">
		<summary className="w-fit cursor-pointer rounded-sm text-foreground/80 hover:text-foreground">
			{summary}
		</summary>
		<div className="mt-2">{children}</div>
	</details>
);

/** What AWS's form asks, and an answer that fits how Mailroom works. */
export function ProductionAccessHelp() {
	return (
		<Help summary="What to write in AWS's form">
			<ol className="list-decimal space-y-1.5 pl-5">
				<li>
					On SES's Account dashboard, choose <strong>Request production access</strong>.
				</li>
				<li>
					Mail type: Transactional, or Marketing if most of it is newsletters. Website:
					the one people sign up on.
				</li>
				<li>
					If it asks how you send, start from this and change what isn't true for you:
				</li>
			</ol>
			<p className="mt-2 rounded-lg bg-muted/60 p-3 text-foreground/90">
				{PRODUCTION_ACCESS_TEXT}
			</p>
			<CopyText
				className="mt-2"
				value={PRODUCTION_ACCESS_TEXT}
				display="Copy the text"
			/>
		</Help>
	);
}

/** The shortcut: a Resend or Postmark key instead of the AWS steps. */
function SkipAws({ onConnected }: { onConnected: () => Promise<void> }) {
	const [open, setOpen] = useState(false);
	const [provider, setProvider] = useState<"resend" | "postmark">("resend");
	const [key, setKey] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	return (
		<div className="border-t px-5 py-3">
			<div className="flex flex-col gap-x-6 gap-y-2 sm:flex-row sm:items-center">
				<p className="min-w-0 flex-1 text-sm text-pretty text-muted-foreground">
					Already have a Resend or Postmark account? Send through it and skip the AWS
					steps. You can move to Amazon SES later.
				</p>
				{!open && (
					<Button
						type="button"
						size="sm"
						variant="ghost"
						className="self-start max-sm:-ml-2.5 sm:self-auto"
						onClick={() => setOpen(true)}
					>
						Use Resend or Postmark
					</Button>
				)}
			</div>
			{open && (
				<form
					className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end"
					onSubmit={async (e) => {
						e.preventDefault();
						setBusy(true);
						setError(null);
						try {
							await saveBrandTransportFn({
								data: { provider, api_key: key.trim(), enabled: true },
							});
							toast.success(`Sending through ${VIA_LABEL[provider]}`);
							await onConnected();
						} catch (err) {
							setError(await errorMessage(err));
						} finally {
							setBusy(false);
						}
					}}
				>
					<Field className="sm:w-40">
						<FieldLabel htmlFor="skip-provider">Provider</FieldLabel>
						<Select
							value={provider}
							onValueChange={(v) => setProvider(v as "resend" | "postmark")}
						>
							<SelectTrigger id="skip-provider">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="resend">Resend</SelectItem>
								<SelectItem value="postmark">Postmark</SelectItem>
							</SelectContent>
						</Select>
					</Field>
					<Field className="min-w-0 flex-1">
						<FieldLabel htmlFor="skip-key">
							{provider === "resend" ? "API key" : "Server API token"}
						</FieldLabel>
						<Input
							id="skip-key"
							type="password"
							autoComplete="off"
							required
							minLength={6}
							value={key}
							onChange={(e) => setKey(e.target.value)}
							placeholder={provider === "resend" ? "re_…" : "Paste the token"}
						/>
					</Field>
					<div className="flex gap-2">
						<Button
							type="submit"
							disabled={busy || key.trim().length < 6}
						>
							{busy && <Spinner />}
							Connect
						</Button>
						<Button
							type="button"
							variant="ghost"
							onClick={() => setOpen(false)}
						>
							Cancel
						</Button>
					</div>
				</form>
			)}
			{error && (
				<p
					role="alert"
					className="mt-2 text-sm text-destructive"
				>
					{error}
				</p>
			)}
		</div>
	);
}
