import { ChevronRight, CircleAlert, CircleCheck, Play, TriangleAlert, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { plural } from "@/components/automation-words";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogBody,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { checkAutomationFn } from "@/functions/automations";
import { errorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";

export type Check = Awaited<ReturnType<typeof checkAutomationFn>>;
type Problem = Check["problems"][number];

/**
 * Before it's turned on, or its changes published: what's wrong with it. Errors stop it;
 * warnings are for the person to weigh. Each opens the step it's about.
 */
export function ReadyDialog({
	automation,
	action,
	changes,
	underWay,
	settle,
	onChecked,
	onGo,
	onPick,
	onClose,
	titleOf,
}: {
	automation: string;
	/** What it's checked for; null: closed. "check": only to look. */
	action: "on" | "publish" | "check" | null;
	/** It has changes contacts don't get yet. */
	changes: boolean;
	underWay: number;
	/** Saves what's on the page first. False: it couldn't be (why was said). */
	settle: () => Promise<boolean>;
	onChecked: (check: Check) => void;
	/** True when it's done. */
	onGo: (action: "on" | "publish") => Promise<boolean>;
	/** A problem was picked: its step, or null for the automation's own settings. */
	onPick: (step: string | null) => void;
	onClose: () => void;
	titleOf: (step: string) => string | null;
}) {
	const [check, setCheck] = useState<Check | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [going, setGoing] = useState(false);
	const [last, setLast] = useState(action);
	if (action && action !== last) setLast(action);
	const now = useRef({ settle, onChecked, onClose });
	now.current = { settle, onChecked, onClose };
	useEffect(() => {
		if (!action) return;
		let gone = false;
		setCheck(null);
		setError(null);
		(async () => {
			if (!(await now.current.settle())) return now.current.onClose();
			try {
				const c = await checkAutomationFn({ data: { id: automation } });
				if (gone) return;
				setCheck(c);
				now.current.onChecked(c);
			} catch (e) {
				const why = await errorMessage(e);
				if (!gone) setError(why);
			}
		})();
		return () => {
			gone = true;
		};
	}, [action, automation]);

	const errors = check?.problems.filter((p) => p.level === "error") ?? [];
	const warnings = check?.problems.filter((p) => p.level === "warning") ?? [];
	const go = async () => {
		if (last !== "on" && last !== "publish") return;
		setGoing(true);
		try {
			if (await onGo(last)) onClose();
		} finally {
			setGoing(false);
		}
	};
	const what = {
		on: changes && underWay ? "Turn it on with these changes?" : "Turn it on?",
		publish: "Publish these changes?",
		check: "Check",
	}[last ?? "check"];
	const then =
		last === "on"
			? underWay
				? `It starts for new contacts, and ${plural(underWay, "person").replace(/persons$/, "people")} part-way through go on from where they are.`
				: "It starts for contacts from now on. Nothing is sent to anyone for what they did before."
			: last === "publish"
				? underWay
					? `New contacts get them, and so ${underWay === 1 ? "does the person" : `do the ${underWay.toLocaleString()} people`} part-way through, from the step they're at.`
					: "Contacts get them from now on."
				: "What would stop it from working, with the changes you haven't published.";
	return (
		<Dialog
			open={!!action}
			onOpenChange={(v) => !v && !going && onClose()}
		>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{what}</DialogTitle>
					<DialogDescription>{then}</DialogDescription>
				</DialogHeader>
				<DialogBody
					className="flex flex-col gap-4"
					aria-live="polite"
				>
					{error ? (
						<p className="text-sm text-destructive">{error}</p>
					) : !check ? (
						<p className="flex h-9 items-center gap-2 text-sm text-muted-foreground">
							<Spinner />
							Checking it
						</p>
					) : check.problems.length === 0 ? (
						<p className="flex h-9 items-center gap-2 text-sm">
							<CircleCheck className="size-4 text-success" />
							Nothing wrong found.
						</p>
					) : (
						<>
							{errors.length > 0 && (
								<List
									title={`${plural(errors.length, "thing")} to fix first`}
									problems={errors}
									onPick={onPick}
									titleOf={titleOf}
								/>
							)}
							{warnings.length > 0 && (
								<List
									title="Worth a look"
									problems={warnings}
									onPick={onPick}
									titleOf={titleOf}
								/>
							)}
						</>
					)}
				</DialogBody>
				<DialogFooter>
					<Button
						variant="ghost"
						disabled={going}
						onClick={onClose}
					>
						{last === "check" ? "Close" : "Cancel"}
					</Button>
					{last !== "check" && (
						<Button
							disabled={!check?.ok || going}
							onClick={go}
						>
							{going ? <Spinner /> : last === "on" ? <Play /> : <Upload />}
							{last === "on" ? "Turn on" : "Publish changes"}
						</Button>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function List({
	title,
	problems,
	onPick,
	titleOf,
}: {
	title: string;
	problems: Problem[];
	onPick: (step: string | null) => void;
	titleOf: (step: string) => string | null;
}) {
	return (
		<section className="flex flex-col gap-1.5">
			<h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
			<ul className="flex flex-col gap-1.5">
				{problems.map((p) => {
					const Icon = p.level === "error" ? CircleAlert : TriangleAlert;
					return (
						<li key={`${p.step_id}-${p.code}-${p.message}`}>
							<button
								type="button"
								onClick={() =>
									onPick(
										p.step_id ??
											(p.code.startsWith("trigger") ? "trigger" : null),
									)
								}
								className="flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-3 py-2.5 text-left text-sm shadow-[0_0_0_1px_var(--border)] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
							>
								<Icon
									className={cn(
										"mt-0.5 size-4 shrink-0",
										p.level === "error" ? "text-destructive" : "text-warning",
									)}
								/>
								<span className="flex min-w-0 flex-1 flex-col">
									{p.step_id && (
										<span className="truncate text-xs text-muted-foreground">
											{titleOf(p.step_id) ?? "A step"}
										</span>
									)}
									<span>{p.message}</span>
								</span>
								<ChevronRight className="mt-0.5 size-4 shrink-0 text-faint" />
							</button>
						</li>
					);
				})}
			</ul>
		</section>
	);
}
