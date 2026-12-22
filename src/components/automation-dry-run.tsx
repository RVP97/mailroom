import { FlaskConical } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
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
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { simulateAutomationFn } from "@/functions/automations";
import { errorMessage } from "@/lib/errors";

/** Which way one contact would go through it now, without sending anything. */
export function DryRunDialog({
	automation,
	open,
	onOpenChange,
	settle,
}: {
	automation: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** Saves what's on the page first, so it's what gets traced. */
	settle: () => Promise<boolean>;
}) {
	const [dryEmail, setDryEmail] = useState("");
	const [dryBusy, setDryBusy] = useState(false);
	const [dryResult, setDryResult] = useState<Awaited<
		ReturnType<typeof simulateAutomationFn>
	> | null>(null);
	const runDry = async () => {
		if (!dryEmail.trim()) return;
		setDryBusy(true);
		try {
			if (!(await settle())) return;
			setDryResult(
				await simulateAutomationFn({ data: { automation, email: dryEmail.trim() } }),
			);
		} catch (error) {
			toast.error(await errorMessage(error));
		} finally {
			setDryBusy(false);
		}
	};
	return (
		<Dialog
			open={open}
			onOpenChange={onOpenChange}
		>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Dry-run this automation</DialogTitle>
					<DialogDescription>
						Trace which branches and steps a contact would take right now. No emails are
						sent and no contact data changes.
					</DialogDescription>
				</DialogHeader>
				<form
					className="contents"
					onSubmit={(e) => {
						e.preventDefault();
						void runDry();
					}}
				>
					<DialogBody className="flex flex-col gap-4">
						<Field>
							<FieldLabel htmlFor="dry-email">Contact email</FieldLabel>
							<div className="flex gap-2">
								<Input
									id="dry-email"
									type="email"
									required
									placeholder="customer@example.com"
									value={dryEmail}
									onChange={(e) => setDryEmail(e.target.value)}
								/>
								<Button
									type="submit"
									disabled={dryBusy || !dryEmail.trim()}
								>
									{dryBusy ? <Spinner /> : <FlaskConical />}
									Trace
								</Button>
							</div>
							<FieldDescription>
								Uses the steps on the canvas, published or not.
							</FieldDescription>
						</Field>
						{dryResult && (
							<div className="flex flex-col gap-3 rounded-lg border bg-muted/20 p-3 text-sm">
								<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
									<span className="font-medium text-foreground">
										{dryResult.contact.email}
									</span>
									<span>
										·{" "}
										{dryResult.contact.exists
											? "Existing contact"
											: "Simulated (not in contacts)"}
									</span>
									{dryResult.contact.unsubscribed && (
										<span className="text-destructive">· Unsubscribed</span>
									)}
									{dryResult.contact.quiet && (
										<span className="text-warning">· Quiet / paused</span>
									)}
								</div>
								{dryResult.steps.length === 0 ? (
									<p className="text-xs text-muted-foreground">No steps yet.</p>
								) : (
									<ol className="flex flex-col gap-1.5">
										{dryResult.steps.map((s) => (
											<li
												key={s.step}
												className="flex items-start gap-2 text-xs"
											>
												<span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-mono text-[11px]">
													{s.step}
												</span>
												<span className="min-w-0 flex-1 pt-0.5">
													{s.detail}
												</span>
											</li>
										))}
									</ol>
								)}
								<p className="border-t pt-2 text-xs font-medium">
									Result:{" "}
									{dryResult.outcome === "complete"
										? "Reaches end of flow"
										: "Exits early"}
								</p>
							</div>
						)}
					</DialogBody>
					<DialogFooter>
						<Button
							type="button"
							variant="ghost"
							onClick={() => onOpenChange(false)}
						>
							Close
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
