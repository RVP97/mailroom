import { Link } from "@tanstack/react-router";
import { TRIGGER_ICON } from "@/components/automation-canvas";
import { type AutomationData as Data, TRIGGERS } from "@/components/automation-words";
import { ListSelect } from "@/components/list-dialogs";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TagField } from "@/components/variables";
import type {
	Check,
	ConversationAction,
	Form,
	Step,
	TriggerType,
	Unit,
} from "@/lib/automation-form";
import { cn } from "@/lib/utils";

/** What each step and what starts an automation can be set to, in its side panel. */

const NONE = "none";
const ANY = "any";

/** Events Mailroom sends itself, offered beside the brand's own. */
const OWN_EVENTS = [
	{ name: "poll.answered", hint: "Someone answered a poll in a broadcast" },
	{ name: "referral.milestone", hint: "Someone reached a referral reward" },
	{ name: "billing.subscription_started", hint: "A customer started a paid subscription" },
	{ name: "billing.payment_succeeded", hint: "An invoice or order payment succeeded" },
	{ name: "billing.payment_failed", hint: "An invoice payment failed (dunning)" },
	{ name: "billing.trial_ending", hint: "A customer's trial is about to end" },
	{ name: "billing.subscription_canceled", hint: "A subscription was canceled (win-back)" },
	{ name: "billing.checkout_completed", hint: "A billing checkout session completed" },
];

/** The triggers that may start again for the same contact (as the server allows). */
const REENTERS = new Set<TriggerType>([
	"event",
	"email.opened",
	"email.clicked",
	"form.submitted",
	"topic.changed",
	"property.changed",
	"date",
	"inactive",
	"conversation.opened",
	"conversation.resolved",
	"conversation.rated",
]);

const PRIORITIES = ["urgent", "high", "normal", "low"];

export function TriggerFields({
	form,
	set,
	data,
	disabled,
}: {
	form: Form;
	set: <K extends keyof Form>(k: K, v: Form[K]) => void;
	data: Data;
	disabled: boolean;
}) {
	const email = form.trigger === "email.opened" || form.trigger === "email.clicked";
	return (
		<>
			<div
				className="flex flex-col gap-1.5"
				role="radiogroup"
				aria-label="Starts when"
			>
				{TRIGGERS.map((t, i) => {
					const Icon = TRIGGER_ICON[t.type];
					const on = form.trigger === t.type;
					return [
						TRIGGERS[i - 1]?.group !== t.group && (
							<p
								key={`g-${t.group}`}
								className={cn(
									"text-[11px] font-medium tracking-wide text-muted-foreground uppercase",
									i > 0 && "pt-2",
								)}
							>
								{t.group}
							</p>
						),
						// biome-ignore lint/a11y/useSemanticElements: a card that acts as a radio
						<button
							key={t.type}
							type="button"
							role="radio"
							aria-checked={on}
							disabled={disabled}
							onClick={() => set("trigger", t.type)}
							className={cn(
								"flex items-center gap-3 rounded-lg px-3 py-2.5 text-left shadow-[0_0_0_1px_var(--border)] transition-shadow outline-none hover:shadow-[0_0_0_1px_var(--border-strong)] focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
								on && "bg-amber-500/5 shadow-[0_0_0_1.5px_var(--color-amber-500)]",
							)}
						>
							<Icon
								className={cn(
									"size-4 shrink-0",
									on
										? "text-amber-600 dark:text-amber-400"
										: "text-muted-foreground",
								)}
							/>
							<span className="flex min-w-0 flex-col">
								<span className="text-sm font-medium">{t.label}</span>
								<span className="text-xs text-muted-foreground">{t.hint}</span>
							</span>
						</button>,
					];
				})}
			</div>
			{(form.trigger === "contact.created" || form.trigger === "segment.joined") && (
				<Field>
					<FieldLabel htmlFor="a-seg">
						{form.trigger === "segment.joined" ? "Segment" : "Only when added to"}
					</FieldLabel>
					<ListSelect
						kind="segment"
						id="a-seg"
						brand={data.automation.brand_id || null}
						disabled={disabled}
						canCreate={!disabled}
						value={form.segment_id}
						onChange={(v) => set("segment_id", v)}
						items={data.segments}
						none={form.trigger === "segment.joined" ? "Pick a segment" : "Any segment"}
						noneDisabled={form.trigger === "segment.joined"}
					/>
				</Field>
			)}
			{form.trigger === "event" && (
				<Field>
					<FieldLabel htmlFor="a-event">Event name</FieldLabel>
					<EventInput
						id="a-event"
						disabled={disabled}
						value={form.event}
						onChange={(v) => set("event", v)}
						events={data.events}
					/>
					<FieldDescription>
						From your app (POST /api/events), or Mailroom's own: poll.answered,
						referral.milestone. Its data goes in emails as {"{{{event.<key>}}}"}.
					</FieldDescription>
				</Field>
			)}
			{form.trigger === "form.submitted" && (
				<Field>
					<FieldLabel htmlFor="a-form">Form</FieldLabel>
					<Select
						disabled={disabled}
						value={form.form_id || ANY}
						onValueChange={(v) => set("form_id", v === ANY ? "" : v)}
					>
						<SelectTrigger id="a-form">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ANY}>Any form</SelectItem>
							{data.forms.map((f) => (
								<SelectItem
									key={f.id}
									value={f.id}
								>
									{f.name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<FieldDescription>When they confirm their address.</FieldDescription>
				</Field>
			)}
			{form.trigger === "topic.changed" && (
				<>
					<Field>
						<FieldLabel htmlFor="a-topic">Topic</FieldLabel>
						<Select
							disabled={disabled}
							value={form.topic_id || NONE}
							onValueChange={(v) => set("topic_id", v === NONE ? "" : v)}
						>
							<SelectTrigger id="a-topic">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem
									value={NONE}
									disabled
								>
									Pick a topic
								</SelectItem>
								{data.topics.map((t) => (
									<SelectItem
										key={t.id}
										value={t.id}
									>
										{t.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</Field>
					<ToggleGroup
						type="single"
						variant="outline"
						disabled={disabled}
						value={form.topic_value}
						onValueChange={(v) => v && set("topic_value", v as Form["topic_value"])}
						className="w-full *:flex-1"
					>
						<ToggleGroupItem value="opt_in">Opts in</ToggleGroupItem>
						<ToggleGroupItem value="opt_out">Opts out</ToggleGroupItem>
					</ToggleGroup>
				</>
			)}
			{(form.trigger === "property.changed" || form.trigger === "date") && (
				<Field>
					<FieldLabel htmlFor="a-key">Property</FieldLabel>
					<PropertySelect
						id="a-key"
						disabled={disabled}
						value={form.key}
						onChange={(v) => set("key", v)}
						properties={data.properties}
					/>
					{form.trigger === "date" && (
						<FieldDescription>
							Holding a date like 1990-11-08 (the year doesn't matter every year).
						</FieldDescription>
					)}
				</Field>
			)}
			{form.trigger === "property.changed" && (
				<Field>
					<FieldLabel htmlFor="a-equals">Becomes</FieldLabel>
					<Input
						id="a-equals"
						disabled={disabled}
						placeholder="Any new value"
						value={form.equals}
						onChange={(e) => set("equals", e.target.value)}
					/>
				</Field>
			)}
			{form.trigger === "date" && (
				<>
					<Field>
						<FieldLabel htmlFor="a-offset">When</FieldLabel>
						<div className="grid grid-cols-[5rem_minmax(0,1fr)] gap-2">
							<Input
								id="a-offset"
								inputMode="numeric"
								disabled={disabled}
								value={String(Math.abs(Number(form.offset) || 0))}
								onChange={(e) => {
									const n = Number(e.target.value.replace(/\D/g, "")) || 0;
									set("offset", String(Number(form.offset) < 0 ? -n : n));
								}}
							/>
							<Select
								disabled={disabled}
								value={Number(form.offset) < 0 ? "before" : "after"}
								onValueChange={(v) => {
									const n = Math.abs(Number(form.offset) || 0);
									set("offset", String(v === "before" ? -n : n));
								}}
							>
								<SelectTrigger aria-label="Before or after">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="before">days before the date</SelectItem>
									<SelectItem value="after">days after the date</SelectItem>
								</SelectContent>
							</Select>
						</div>
						<FieldDescription>
							0 is the day itself. It starts in the morning.
						</FieldDescription>
					</Field>
					<div className="flex items-center justify-between gap-4 rounded-lg bg-muted/60 px-3.5 py-3 text-sm">
						<label htmlFor="a-yearly">
							<span className="font-medium">Every year</span>
							<span className="block text-xs text-muted-foreground">
								A birthday or anniversary. Off: once, like a trial's end.
							</span>
						</label>
						<Switch
							id="a-yearly"
							disabled={disabled}
							checked={form.yearly}
							onCheckedChange={(v) => set("yearly", v)}
						/>
					</div>
				</>
			)}
			{form.trigger === "inactive" && (
				<Field>
					<FieldLabel htmlFor="a-days">Days without opening or clicking</FieldLabel>
					<Input
						id="a-days"
						inputMode="numeric"
						disabled={disabled}
						value={form.days}
						onChange={(e) => set("days", e.target.value.replace(/\D/g, ""))}
					/>
					<FieldDescription>
						For contacts who engaged before. Checked once a day.
					</FieldDescription>
				</Field>
			)}
			{(form.trigger === "conversation.opened" ||
				form.trigger === "conversation.resolved") && (
				<Field>
					<FieldLabel htmlFor="a-inbox">Inbox</FieldLabel>
					<Select
						disabled={disabled}
						value={form.inbox_id || ANY}
						onValueChange={(v) => set("inbox_id", v === ANY ? "" : v)}
					>
						<SelectTrigger id="a-inbox">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ANY}>Any inbox</SelectItem>
							{data.inboxes.map((i) => (
								<SelectItem
									key={i.id}
									value={i.id}
								>
									{i.name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<FieldDescription>
						Only for people who are already contacts of this brand.
					</FieldDescription>
				</Field>
			)}
			{form.trigger === "conversation.opened" && (
				<ToggleGroup
					type="single"
					variant="outline"
					disabled={disabled}
					value={form.channel || "any"}
					onValueChange={(v) =>
						v && set("channel", (v === "any" ? "" : v) as Form["channel"])
					}
					className="w-full *:flex-1"
				>
					<ToggleGroupItem value="any">Email or chat</ToggleGroupItem>
					<ToggleGroupItem value="email">Email</ToggleGroupItem>
					<ToggleGroupItem value="chat">Chat</ToggleGroupItem>
				</ToggleGroup>
			)}
			{form.trigger === "conversation.rated" && (
				<Field>
					<FieldLabel>Rating</FieldLabel>
					<div className="grid grid-cols-2 gap-2">
						<Select
							disabled={disabled}
							value={form.op}
							onValueChange={(v) => set("op", v as Form["op"])}
						>
							<SelectTrigger aria-label="At most or at least">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="at_most">At most</SelectItem>
								<SelectItem value="at_least">At least</SelectItem>
							</SelectContent>
						</Select>
						<Select
							disabled={disabled}
							value={form.rating}
							onValueChange={(v) => set("rating", v)}
						>
							<SelectTrigger aria-label="Stars">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{["1", "2", "3", "4", "5"].map((n) => (
									<SelectItem
										key={n}
										value={n}
									>
										{n} {n === "1" ? "star" : "stars"}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				</Field>
			)}
			{email && (
				<Field>
					<FieldLabel htmlFor="a-broadcast">Broadcast</FieldLabel>
					<Select
						disabled={disabled}
						value={form.broadcast_id || ANY}
						onValueChange={(v) => set("broadcast_id", v === ANY ? "" : v)}
					>
						<SelectTrigger id="a-broadcast">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ANY}>Any broadcast</SelectItem>
							{data.broadcasts.map((b) => (
								<SelectItem
									key={b.id}
									value={b.id}
								>
									{b.name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</Field>
			)}
			{form.trigger === "email.clicked" && (
				<Field>
					<FieldLabel htmlFor="a-link">Link</FieldLabel>
					<Input
						id="a-link"
						spellCheck={false}
						disabled={disabled}
						placeholder="Any link"
						value={form.link}
						onChange={(e) => set("link", e.target.value)}
					/>
					<FieldDescription>
						A URL in the email, like https://example.com/pricing. Empty: any link.
					</FieldDescription>
				</Field>
			)}
			{REENTERS.has(form.trigger) && (
				<div className="flex items-center justify-between gap-4 rounded-lg bg-muted/60 px-3.5 py-3 text-sm">
					<label htmlFor="a-reentry">
						<span className="font-medium">Start again each time</span>
						<span className="block text-xs text-muted-foreground">
							Off: a contact goes through it once.
						</span>
					</label>
					<Switch
						id="a-reentry"
						disabled={disabled}
						checked={form.reentry}
						onCheckedChange={(v) => set("reentry", v)}
					/>
				</div>
			)}
		</>
	);
}

/** An event name, with the brand's recent ones and Mailroom's own to pick from. */
export function EventInput({
	id,
	value,
	onChange,
	events,
	disabled,
	placeholder = "booking.created",
}: {
	id: string;
	value: string;
	onChange: (v: string) => void;
	events: string[];
	disabled: boolean;
	placeholder?: string;
}) {
	const names = [...new Set([...events, ...OWN_EVENTS.map((e) => e.name)])];
	return (
		<>
			<Input
				id={id}
				list={`${id}-list`}
				className="font-mono"
				spellCheck={false}
				autoComplete="off"
				disabled={disabled}
				placeholder={placeholder}
				value={value}
				onChange={(e) => onChange(e.target.value.trim())}
			/>
			<datalist id={`${id}-list`}>
				{names.map((n) => (
					<option
						key={n}
						value={n}
					/>
				))}
			</datalist>
		</>
	);
}

function PropertySelect({
	id,
	value,
	onChange,
	properties,
	disabled,
	numbers,
}: {
	id: string;
	value: string;
	onChange: (v: string) => void;
	properties: { key: string; type: string }[];
	disabled: boolean;
	numbers?: boolean;
}) {
	const list = numbers ? properties.filter((p) => p.type === "number") : properties;
	return (
		<>
			<Select
				disabled={disabled}
				value={value || NONE}
				onValueChange={(v) => onChange(v === NONE ? "" : v)}
			>
				<SelectTrigger
					id={id}
					className="font-mono"
				>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					<SelectItem
						value={NONE}
						disabled
					>
						{numbers ? "Pick a number property" : "Pick a property"}
					</SelectItem>
					{list.map((p) => (
						<SelectItem
							key={p.key}
							value={p.key}
							className="font-mono"
						>
							{p.key}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{list.length === 0 && (
				<FieldDescription>
					Add {numbers ? "a number property" : "properties"} in{" "}
					<Link
						to="/contacts"
						search={{ tab: "properties" }}
						className="underline underline-offset-2"
					>
						Contacts
					</Link>{" "}
					first.
				</FieldDescription>
			)}
		</>
	);
}

function WaitFor({
	s,
	setStep,
	disabled,
	label,
	hint,
}: {
	s: Step;
	setStep: (c: Partial<Step>) => void;
	disabled: boolean;
	label: string;
	hint: string;
}) {
	return (
		<Field>
			<FieldLabel htmlFor={`${s.key}-amount`}>{label}</FieldLabel>
			<div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-2">
				<Input
					id={`${s.key}-amount`}
					inputMode="numeric"
					disabled={disabled}
					value={s.amount}
					onChange={(e) => setStep({ amount: e.target.value.replace(/[^\d.]/g, "") })}
				/>
				<ToggleGroup
					type="single"
					variant="outline"
					disabled={disabled}
					value={s.unit}
					onValueChange={(v) => v && setStep({ unit: v as Unit })}
					className="w-full *:flex-1"
				>
					<ToggleGroupItem value="minutes">Minutes</ToggleGroupItem>
					<ToggleGroupItem value="hours">Hours</ToggleGroupItem>
					<ToggleGroupItem value="days">Days</ToggleGroupItem>
				</ToggleGroup>
			</div>
			<FieldDescription>{hint}</FieldDescription>
		</Field>
	);
}

function PathsNote({ yes, no, hasNo }: { yes: string; no: string; hasNo: boolean }) {
	return (
		<div className="grid gap-2 rounded-lg bg-muted/60 p-3.5 text-xs text-muted-foreground">
			<p>
				<span className="font-semibold text-emerald-700 dark:text-emerald-300">{yes}</span>{" "}
				goes on with the steps under it on the left.
			</p>
			<p>
				<span className="font-semibold text-rose-700 dark:text-rose-300">{no}</span>{" "}
				{hasNo
					? "takes the steps on the right."
					: "ends the run, until you add steps on the right."}
			</p>
		</div>
	);
}

export function StepFields({
	s,
	setStep,
	data,
	disabled,
}: {
	s: Step;
	setStep: (c: Partial<Step>) => void;
	data: Data;
	disabled: boolean;
}) {
	const brand = data.automation.brand_id || null;
	if (s.type === "wait_event")
		return (
			<>
				<Field>
					<FieldLabel htmlFor={`${s.key}-event`}>Until they do</FieldLabel>
					<EventInput
						id={`${s.key}-event`}
						disabled={disabled}
						value={s.event}
						onChange={(v) => setStep({ event: v })}
						events={data.events}
						placeholder="booking.created"
					/>
				</Field>
				<WaitFor
					s={s}
					setStep={setStep}
					disabled={disabled}
					label="Or at most"
					hint="Up to 90 days. When it comes sooner, the run goes on right away."
				/>
				<PathsNote
					yes="Did it"
					no="Time ran out"
					hasNo={s.no.length > 0}
				/>
			</>
		);
	if (s.type === "split")
		return (
			<>
				<Field>
					<FieldLabel htmlFor={`${s.key}-pct`}>Path A gets</FieldLabel>
					<div className="flex items-center gap-2">
						<Input
							id={`${s.key}-pct`}
							inputMode="numeric"
							className="w-24"
							disabled={disabled}
							value={s.percent}
							onChange={(e) =>
								setStep({ percent: e.target.value.replace(/\D/g, "") })
							}
						/>
						<span className="text-sm text-muted-foreground">
							% of contacts; B gets the other{" "}
							{Math.max(0, 100 - (Number(s.percent) || 0))}%.
						</span>
					</div>
					<FieldDescription>
						Each contact is picked at random and always takes the same path.
					</FieldDescription>
				</Field>
				<PathsNote
					yes="A"
					no="B"
					hasNo={s.no.length > 0}
				/>
			</>
		);
	if (s.type === "email")
		return (
			<>
				<Field>
					<FieldLabel htmlFor={`${s.key}-from`}>From</FieldLabel>
					<Input
						id={`${s.key}-from`}
						spellCheck={false}
						disabled={disabled}
						placeholder="Ana at Harbor Inn <ana@harborinn.com>"
						value={s.from}
						onChange={(e) => setStep({ from: e.target.value })}
					/>
				</Field>
				<Field>
					<FieldLabel htmlFor={`${s.key}-subject`}>Subject</FieldLabel>
					<TagField
						id={`${s.key}-subject`}
						disabled={disabled}
						placeholder="Quick question, {{{FIRST_NAME|there}}}"
						value={s.subject}
						onChange={(v) => setStep({ subject: v })}
					/>
				</Field>
				<Field>
					<FieldLabel htmlFor={`${s.key}-body`}>Email</FieldLabel>
					<Textarea
						id={`${s.key}-body`}
						rows={8}
						disabled={disabled}
						placeholder={"Hi {{{FIRST_NAME|there}}},\n\nJust checking in…"}
						value={s.body}
						onChange={(e) => setStep({ body: e.target.value })}
					/>
					<FieldDescription>
						Plain words, like a personal note. A blank line starts a paragraph; the
						unsubscribe link is added for you.
					</FieldDescription>
				</Field>
			</>
		);
	if (s.type === "score")
		return (
			<>
				<Field>
					<FieldLabel htmlFor={`${s.key}-score`}>Score</FieldLabel>
					<PropertySelect
						id={`${s.key}-score`}
						disabled={disabled}
						value={s.property}
						onChange={(v) => setStep({ property: v })}
						properties={data.properties}
						numbers
					/>
				</Field>
				<Field>
					<FieldLabel htmlFor={`${s.key}-add`}>Add</FieldLabel>
					<Input
						id={`${s.key}-add`}
						inputMode="numeric"
						className="w-28"
						disabled={disabled}
						value={s.add}
						onChange={(e) => setStep({ add: e.target.value.replace(/[^\d.-]/g, "") })}
					/>
					<FieldDescription>A negative number takes points away.</FieldDescription>
				</Field>
			</>
		);
	if (s.type === "topic")
		return (
			<>
				<Field>
					<FieldLabel htmlFor={`${s.key}-topic`}>Topic</FieldLabel>
					<Select
						disabled={disabled}
						value={s.topic_id || NONE}
						onValueChange={(v) => setStep({ topic_id: v === NONE ? "" : v })}
					>
						<SelectTrigger id={`${s.key}-topic`}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem
								value={NONE}
								disabled
							>
								Pick a topic
							</SelectItem>
							{data.topics.map((t) => (
								<SelectItem
									key={t.id}
									value={t.id}
								>
									{t.name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</Field>
				<ToggleGroup
					type="single"
					variant="outline"
					disabled={disabled}
					value={s.topic_value}
					onValueChange={(v) => v && setStep({ topic_value: v as Step["topic_value"] })}
					className="w-full *:flex-1"
				>
					<ToggleGroupItem value="opt_in">Opt in</ToggleGroupItem>
					<ToggleGroupItem value="opt_out">Opt out</ToggleGroupItem>
				</ToggleGroup>
			</>
		);
	if (s.type === "newsletter")
		return (
			<>
				<ToggleGroup
					type="single"
					variant="outline"
					disabled={disabled}
					value={s.newsletter_action}
					onValueChange={(v) =>
						v && setStep({ newsletter_action: v as Step["newsletter_action"] })
					}
					className="w-full *:flex-1"
				>
					<ToggleGroupItem value="subscribe">Subscribe</ToggleGroupItem>
					<ToggleGroupItem value="remove">Take off</ToggleGroupItem>
				</ToggleGroup>
				<Field>
					<FieldLabel htmlFor={`${s.key}-nl`}>Newsletter</FieldLabel>
					<Select
						disabled={disabled}
						value={s.newsletter_id || NONE}
						onValueChange={(v) => setStep({ newsletter_id: v === NONE ? "" : v })}
					>
						<SelectTrigger id={`${s.key}-nl`}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem
								value={NONE}
								disabled
							>
								Pick a newsletter
							</SelectItem>
							{data.newsletters.map((n) => (
								<SelectItem
									key={n.id}
									value={n.id}
								>
									{n.name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<FieldDescription>Its segment and topic follow.</FieldDescription>
				</Field>
			</>
		);
	if (s.type === "notify")
		return (
			<>
				<Field>
					<FieldLabel>Tell</FieldLabel>
					<div className="flex flex-col gap-2">
						{data.team.map((m) => (
							<label
								key={m.id}
								htmlFor={`${s.key}-to-${m.id}`}
								className="flex items-center gap-2.5 text-sm"
							>
								<Checkbox
									id={`${s.key}-to-${m.id}`}
									disabled={disabled}
									checked={s.to.includes(m.email)}
									onCheckedChange={(v) =>
										setStep({
											to:
												v === true
													? [...s.to, m.email]
													: s.to.filter((e) => e !== m.email),
										})
									}
								/>
								<span className="min-w-0 truncate">
									{m.name || m.email}
									{m.name && (
										<span className="ml-1.5 text-muted-foreground">
											{m.email}
										</span>
									)}
								</span>
							</label>
						))}
					</div>
				</Field>
				<Field>
					<FieldLabel htmlFor={`${s.key}-msg`}>Message</FieldLabel>
					<Textarea
						id={`${s.key}-msg`}
						rows={4}
						disabled={disabled}
						placeholder="{{{FIRST_NAME|Someone}}} booked a suite: say hi before they arrive."
						value={s.message}
						onChange={(e) => setStep({ message: e.target.value })}
					/>
					<FieldDescription>
						The email links to the contact. Only people on your team get it.
					</FieldDescription>
				</Field>
			</>
		);
	if (s.type === "conversation")
		return (
			<>
				<Field>
					<FieldLabel htmlFor={`${s.key}-conv`}>Do</FieldLabel>
					<Select
						disabled={disabled}
						value={s.conversation_action}
						onValueChange={(v) =>
							setStep({
								conversation_action: v as ConversationAction,
								value: v === "priority" ? "high" : "",
							})
						}
					>
						<SelectTrigger id={`${s.key}-conv`}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="tag">Add a tag</SelectItem>
							<SelectItem value="priority">Set its priority</SelectItem>
							<SelectItem value="assign">Assign it</SelectItem>
							<SelectItem value="resolve">Resolve it</SelectItem>
						</SelectContent>
					</Select>
					<FieldDescription>
						On the contact's latest open conversation; nothing when they have none.
					</FieldDescription>
				</Field>
				{s.conversation_action === "tag" && (
					<Field>
						<FieldLabel htmlFor={`${s.key}-tag`}>Tag</FieldLabel>
						<Input
							id={`${s.key}-tag`}
							disabled={disabled}
							placeholder="vip"
							value={s.value}
							onChange={(e) => setStep({ value: e.target.value })}
						/>
					</Field>
				)}
				{s.conversation_action === "priority" && (
					<ToggleGroup
						type="single"
						variant="outline"
						disabled={disabled}
						value={s.value}
						onValueChange={(v) => v && setStep({ value: v })}
						className="w-full *:flex-1"
					>
						{PRIORITIES.map((p) => (
							<ToggleGroupItem
								key={p}
								value={p}
								className="capitalize"
							>
								{p}
							</ToggleGroupItem>
						))}
					</ToggleGroup>
				)}
				{s.conversation_action === "assign" && (
					<Field>
						<FieldLabel htmlFor={`${s.key}-who`}>To</FieldLabel>
						<Select
							disabled={disabled}
							value={s.value || NONE}
							onValueChange={(v) => setStep({ value: v === NONE ? "" : v })}
						>
							<SelectTrigger id={`${s.key}-who`}>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem
									value={NONE}
									disabled
								>
									Pick someone
								</SelectItem>
								{data.team.map((m) => (
									<SelectItem
										key={m.id}
										value={m.id}
									>
										{m.name || m.email}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</Field>
				)}
			</>
		);
	if (s.type === "webhook") {
		const headersText = Object.entries(s.webhook_headers ?? {})
			.map(([k, v]) => `${k}: ${v}`)
			.join("\n");
		return (
			<>
				<Field>
					<FieldLabel htmlFor={`${s.key}-url`}>Endpoint</FieldLabel>
					<div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-2">
						<Select
							disabled={disabled}
							value={s.webhook_method ?? "POST"}
							onValueChange={(v) => setStep({ webhook_method: v as "POST" | "PUT" })}
						>
							<SelectTrigger aria-label="HTTP method">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="POST">POST</SelectItem>
								<SelectItem value="PUT">PUT</SelectItem>
							</SelectContent>
						</Select>
						<Input
							id={`${s.key}-url`}
							spellCheck={false}
							disabled={disabled}
							placeholder="https://example.com/hooks/mailroom"
							value={s.url}
							onChange={(e) => setStep({ url: e.target.value })}
						/>
					</div>
					<FieldDescription>
						HTTPS only (private/localhost hosts blocked). A non-2xx response fails the
						run.
					</FieldDescription>
				</Field>
				<Field>
					<FieldLabel htmlFor={`${s.key}-headers`}>Custom headers (optional)</FieldLabel>
					<Textarea
						id={`${s.key}-headers`}
						rows={2}
						spellCheck={false}
						disabled={disabled}
						placeholder={
							"Authorization: Bearer your_token\nX-Customer: {{{contact.email}}}"
						}
						value={headersText}
						onChange={(e) => {
							const parsed: Record<string, string> = {};
							for (const line of e.target.value.split("\n")) {
								const idx = line.indexOf(":");
								if (idx > 0) {
									const k = line.slice(0, idx).trim();
									const v = line.slice(idx + 1).trim();
									if (k) parsed[k] = v;
								}
							}
							setStep({
								webhook_headers: Object.keys(parsed).length ? parsed : undefined,
							});
						}}
						className="font-mono text-xs"
					/>
					<FieldDescription>
						One <code className="text-[11px]">Header: Value</code> per line. Supports{" "}
						<code className="text-[11px]">{"{{{contact.*}}}"}</code> and{" "}
						<code className="text-[11px]">{"{{{event.*}}}"}</code> tags.
					</FieldDescription>
				</Field>
				<Field>
					<FieldLabel htmlFor={`${s.key}-body`}>Custom JSON body (optional)</FieldLabel>
					<Textarea
						id={`${s.key}-body`}
						rows={3}
						spellCheck={false}
						disabled={disabled}
						placeholder={
							'{"text": "New signup: {{{FIRST_NAME}}} ({{{contact.email}}})"}'
						}
						value={s.webhook_body ?? ""}
						onChange={(e) => setStep({ webhook_body: e.target.value || null })}
						className="font-mono text-xs"
					/>
					<FieldDescription>
						Leave blank to send Mailroom's default JSON envelope with contact and event
						data.
					</FieldDescription>
				</Field>
			</>
		);
	}
	if (s.type === "wait")
		return (
			<Field>
				<FieldLabel htmlFor={`${s.key}-amount`}>Wait for</FieldLabel>
				<div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-2">
					<Input
						id={`${s.key}-amount`}
						inputMode="numeric"
						disabled={disabled}
						value={s.amount}
						onChange={(e) => setStep({ amount: e.target.value.replace(/[^\d.]/g, "") })}
					/>
					<ToggleGroup
						type="single"
						variant="outline"
						disabled={disabled}
						value={s.unit}
						onValueChange={(v) => v && setStep({ unit: v as Unit })}
						className="w-full *:flex-1"
					>
						<ToggleGroupItem value="minutes">Minutes</ToggleGroupItem>
						<ToggleGroupItem value="hours">Hours</ToggleGroupItem>
						<ToggleGroupItem value="days">Days</ToggleGroupItem>
					</ToggleGroup>
				</div>
				<FieldDescription>Up to 90 days. The next step goes after it.</FieldDescription>
			</Field>
		);
	if (s.type === "send") {
		const tpl = data.templates.find((t) => t.id === s.template_id);
		return (
			<>
				<Field>
					<FieldLabel htmlFor={`${s.key}-tpl`}>Template</FieldLabel>
					<Select
						disabled={disabled}
						value={s.template_id || NONE}
						onValueChange={(v) => setStep({ template_id: v === NONE ? "" : v })}
					>
						<SelectTrigger id={`${s.key}-tpl`}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem
								value={NONE}
								disabled
							>
								Pick a template
							</SelectItem>
							{data.templates.map((t) => (
								<SelectItem
									key={t.id}
									value={t.id}
									disabled={!t.published}
								>
									{t.name}
									{!t.published && " (draft)"}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<FieldDescription>
						{data.templates.length === 0 ? (
							<>
								Make one first in{" "}
								<Link
									to="/templates"
									className="underline underline-offset-2"
								>
									Templates
								</Link>
								.
							</>
						) : tpl ? (
							<Link
								to="/templates/$id"
								params={{ id: tpl.id }}
								className="underline underline-offset-2"
							>
								Open the template
							</Link>
						) : (
							"Published templates, filled in with the contact's values."
						)}
					</FieldDescription>
				</Field>
				<Field>
					<FieldLabel htmlFor={`${s.key}-subject`}>Subject</FieldLabel>
					<TagField
						id={`${s.key}-subject`}
						disabled={disabled}
						placeholder={tpl?.subject ?? "The template's"}
						value={s.subject}
						onChange={(v) => setStep({ subject: v })}
					/>
				</Field>
				<Field>
					<FieldLabel htmlFor={`${s.key}-from`}>From</FieldLabel>
					<Input
						id={`${s.key}-from`}
						spellCheck={false}
						disabled={disabled}
						placeholder={tpl?.from ?? "The template's"}
						value={s.from}
						onChange={(e) => setStep({ from: e.target.value })}
					/>
				</Field>
			</>
		);
	}
	if (s.type === "segment")
		return (
			<>
				<Field>
					<FieldLabel>Action</FieldLabel>
					<ToggleGroup
						type="single"
						variant="outline"
						disabled={disabled}
						value={s.action}
						onValueChange={(v) => v && setStep({ action: v as Step["action"] })}
						className="w-full *:flex-1"
					>
						<ToggleGroupItem value="add">Add to</ToggleGroupItem>
						<ToggleGroupItem value="remove">Remove from</ToggleGroupItem>
					</ToggleGroup>
				</Field>
				<Field>
					<FieldLabel htmlFor={`${s.key}-seg`}>Segment</FieldLabel>
					<ListSelect
						kind="segment"
						id={`${s.key}-seg`}
						brand={brand}
						disabled={disabled}
						canCreate={!disabled}
						value={s.segment_id}
						onChange={(v) => setStep({ segment_id: v })}
						items={data.segments.filter((x) => !x.live || x.id === s.segment_id)}
						none="Pick a segment"
						noneDisabled
					/>
					{s.action === "add" && (
						<FieldDescription>
							Automations that start when someone joins it start too.
						</FieldDescription>
					)}
				</Field>
			</>
		);
	if (s.type === "property")
		return (
			<>
				<Field>
					<FieldLabel htmlFor={`${s.key}-prop`}>Property</FieldLabel>
					<Select
						disabled={disabled}
						value={s.property || NONE}
						onValueChange={(v) => setStep({ property: v === NONE ? "" : v })}
					>
						<SelectTrigger
							id={`${s.key}-prop`}
							className="font-mono"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem
								value={NONE}
								disabled
							>
								Pick a property
							</SelectItem>
							{data.properties.map((p) => (
								<SelectItem
									key={p.key}
									value={p.key}
									className="font-mono"
								>
									{p.key}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					{data.properties.length === 0 && (
						<FieldDescription>
							Add properties in{" "}
							<Link
								to="/contacts"
								className="underline underline-offset-2"
							>
								Contacts
							</Link>{" "}
							first.
						</FieldDescription>
					)}
				</Field>
				<Field>
					<FieldLabel htmlFor={`${s.key}-value`}>Value</FieldLabel>
					<Input
						id={`${s.key}-value`}
						disabled={disabled}
						placeholder="customer"
						value={s.value}
						onChange={(e) => setStep({ value: e.target.value })}
					/>
				</Field>
			</>
		);
	// A condition.
	return (
		<>
			<Field>
				<FieldLabel htmlFor={`${s.key}-check`}>Check whether</FieldLabel>
				<Select
					disabled={disabled}
					value={s.check}
					onValueChange={(v) => setStep({ check: v as Check })}
				>
					<SelectTrigger id={`${s.key}-check`}>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="opened">They opened the last email</SelectItem>
						<SelectItem value="clicked">They clicked in the last email</SelectItem>
						<SelectItem value="segment">They're in a segment</SelectItem>
						<SelectItem value="property">A property has a value</SelectItem>
						{s.kept && (
							<SelectItem value="other">Something set through the API</SelectItem>
						)}
					</SelectContent>
				</Select>
			</Field>
			{s.check === "segment" && (
				<Field>
					<FieldLabel htmlFor={`${s.key}-seg`}>Segment</FieldLabel>
					<ListSelect
						kind="segment"
						id={`${s.key}-seg`}
						brand={brand}
						disabled={disabled}
						canCreate={!disabled}
						value={s.segment_id}
						onChange={(v) => setStep({ segment_id: v })}
						items={data.segments}
						none="Pick a segment"
						noneDisabled
					/>
				</Field>
			)}
			{s.check === "property" && (
				<div className="grid grid-cols-2 gap-3">
					<Field>
						<FieldLabel htmlFor={`${s.key}-cprop`}>Property</FieldLabel>
						<Input
							id={`${s.key}-cprop`}
							className="font-mono"
							disabled={disabled}
							placeholder="plan"
							value={s.property}
							onChange={(e) => setStep({ property: e.target.value })}
						/>
					</Field>
					<Field>
						<FieldLabel htmlFor={`${s.key}-equals`}>Equals</FieldLabel>
						<Input
							id={`${s.key}-equals`}
							disabled={disabled}
							placeholder="Any value"
							value={s.equals}
							onChange={(e) => setStep({ equals: e.target.value })}
						/>
					</Field>
				</div>
			)}
			<div className="grid gap-2 rounded-lg bg-muted/60 p-3.5 text-xs text-muted-foreground">
				<p>
					<span className="font-semibold text-emerald-700 dark:text-emerald-300">
						Yes
					</span>{" "}
					goes on with the steps under it on the left.
				</p>
				<p>
					<span className="font-semibold text-rose-700 dark:text-rose-300">No</span>{" "}
					{s.no.length
						? "takes the steps on the right."
						: "ends the run, until you add steps on the right."}
				</p>
			</div>
		</>
	);
}
