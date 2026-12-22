import { PlugZap, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AiKnowledgeAndActions } from "@/components/ai-knowledge-card";
import { AiTrials } from "@/components/ai-tests-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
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
	clearAiSettingsFn,
	getAiSettingsFn,
	saveAiSettingsFn,
	testAiConnectionFn,
} from "@/functions/ai";
import { DEFAULT_MODELS, KNOWN_MODELS, priceOf } from "@/lib/ai-models";
import { errorMessage } from "@/lib/errors";
import { useSketching } from "@/lib/sketch";
import { cn } from "@/lib/utils";

export type AiConfig = Awaited<ReturnType<typeof getAiSettingsFn>>;

/** Settings › AI: what the agent does, what it knows, what it may do, and how it's doing. */
export function AiSettings({ canEdit }: { canEdit: boolean }) {
	const sketching = useSketching();
	const [config, setConfig] = useState<AiConfig | null>(null);
	useEffect(() => {
		if (sketching) return;
		getAiSettingsFn()
			.then(setConfig)
			.catch(async (error) => toast.error(await errorMessage(error)));
	}, [sketching]);
	return (
		<>
			<AgentCard
				config={config}
				onSaved={setConfig}
				canEdit={canEdit}
			/>
			<ProviderCard
				config={config}
				onSaved={setConfig}
				canEdit={canEdit}
			/>
			<AiKnowledgeAndActions canEdit={canEdit} />
			<AiTrials
				config={config}
				canEdit={canEdit}
			/>
		</>
	);
}

type CardProps = {
	config: AiConfig | null;
	onSaved: (c: AiConfig) => void;
	canEdit: boolean;
};

const MODES = [
	["off", "Off", "It never writes on its own. Your team can still ask for a draft or a summary."],
	["draft", "Drafts for review", "It writes a draft for each new message. A person sends it."],
	[
		"reply",
		"Automatic",
		"It answers when an article, guide or lookup covers the question, and hands over the rest with a note.",
	],
] as const;

const TONES = [
	["clear", "Clear and direct"],
	["friendly", "Warm and friendly"],
	["formal", "Formal"],
] as const;

function AgentCard({ config, onSaved, canEdit }: CardProps) {
	const [mode, setMode] = useState<AiConfig["auto_mode"]>("off");
	const [instructions, setInstructions] = useState("");
	const [tone, setTone] = useState<AiConfig["tone"]>("clear");
	const [rules, setRules] = useState("");
	const [message, setMessage] = useState("");
	const [busy, setBusy] = useState(false);
	// What's saved fills the form when it arrives; until then nothing can be typed over it.
	const loaded = config !== null;
	// biome-ignore lint/correctness/useExhaustiveDependencies: only when the settings first arrive
	useEffect(() => {
		if (!config) return;
		setMode(config.auto_mode);
		setInstructions(config.system_prompt ?? "");
		setTone(config.tone);
		setRules(config.handover_rules ?? "");
		setMessage(config.handover_message ?? "");
	}, [loaded]);
	// Without a key there's only Off.
	useEffect(() => {
		if (config && !config.configured) setMode("off");
	}, [config]);
	const locked = !canEdit || !loaded;

	const save = async () => {
		setBusy(true);
		try {
			onSaved(
				await saveAiSettingsFn({
					data: {
						auto_mode: mode,
						tone,
						system_prompt: instructions.trim() || null,
						handover_rules: rules.trim() || null,
						handover_message: message.trim() || null,
					},
				}),
			);
			toast.success("AI agent saved");
		} catch (error) {
			toast.error(await errorMessage(error));
		} finally {
			setBusy(false);
		}
	};

	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<Sparkles className="size-4 text-brand" />
					AI agent
				</CardTitle>
				<CardDescription>
					Reads each new email and chat, finds the answer in your articles and guides, and
					says where it came from. When it isn't sure, a person gets it.
				</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-5">
				<RadioGroup
					value={mode}
					disabled={locked}
					onValueChange={(v) => setMode(v as AiConfig["auto_mode"])}
					aria-label="What the AI agent does"
					className="gap-2"
				>
					{MODES.map(([value, label, about]) => {
						const off = locked || (value !== "off" && !config?.configured);
						return (
							<label
								key={value}
								htmlFor={`ai-mode-${value}`}
								className={cn(
									"flex items-start gap-3 rounded-lg border px-3.5 py-3",
									mode === value && "border-brand/60 bg-brand/5",
									off && value !== "off" && "opacity-60",
								)}
							>
								<RadioGroupItem
									id={`ai-mode-${value}`}
									value={value}
									disabled={off}
									className="mt-0.5"
								/>
								<span className="min-w-0">
									<span className="block text-sm font-medium">{label}</span>
									<span className="block text-sm text-muted-foreground">
										{about}
									</span>
								</span>
							</label>
						);
					})}
				</RadioGroup>
				<p className="text-sm text-muted-foreground">
					It stays quiet when someone on the team has the conversation or answered in the
					last day, on suspicious or automatic mail, and after 5 answers in a row.
				</p>

				<Field>
					<FieldLabel htmlFor="ai-prompt">Instructions</FieldLabel>
					<Textarea
						id="ai-prompt"
						rows={3}
						maxLength={4000}
						value={instructions}
						disabled={locked}
						placeholder="We're a small hotel in Lisbon. Call guests by their first name. Sign as the Acme team."
						onChange={(e) => setInstructions(e.target.value)}
					/>
					<FieldDescription>
						What it should know about you, and how you work.
					</FieldDescription>
				</Field>
				<Field>
					<FieldLabel htmlFor="ai-tone">Tone</FieldLabel>
					<Select
						value={tone}
						disabled={locked}
						onValueChange={(v) => setTone(v as AiConfig["tone"])}
					>
						<SelectTrigger
							id="ai-tone"
							className="w-full sm:w-64"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{TONES.map(([value, label]) => (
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
					<FieldLabel htmlFor="ai-rules">When to hand over</FieldLabel>
					<Textarea
						id="ai-rules"
						rows={2}
						maxLength={2000}
						value={rules}
						disabled={locked}
						placeholder="Refunds over $50, anything legal, and cancellations."
						onChange={(e) => setRules(e.target.value)}
					/>
					<FieldDescription>
						It always hands over when nothing it knows answers the question, or the
						customer is upset or asks for a person. Add your own cases here.
					</FieldDescription>
				</Field>
				<Field>
					<FieldLabel htmlFor="ai-message">What the customer is told then</FieldLabel>
					<Textarea
						id="ai-message"
						rows={2}
						maxLength={500}
						value={message}
						disabled={locked}
						placeholder="I don't know that one. Someone on the team will answer you here."
						onChange={(e) => setMessage(e.target.value)}
					/>
					<FieldDescription>
						Sent when it hands over in Automatic. Leave it empty to tell them nothing.
					</FieldDescription>
				</Field>
			</CardContent>
			{canEdit && (
				<CardFooter>
					{/* Down here it moves nothing when the settings arrive. */}
					{config && !config.configured && <span>Connect a provider to turn it on.</span>}
					<Button
						type="button"
						className="ml-auto"
						disabled={busy || locked}
						onClick={() => void save()}
					>
						{busy && <Spinner />}
						Save
					</Button>
				</CardFooter>
			)}
		</Card>
	);
}

function ProviderCard({ config, onSaved, canEdit }: CardProps) {
	const [provider, setProvider] = useState<AiConfig["provider"]>("anthropic");
	const [model, setModel] = useState(DEFAULT_MODELS.anthropic);
	const [baseUrl, setBaseUrl] = useState("");
	const [apiKey, setApiKey] = useState("");
	const [copilot, setCopilot] = useState(true);
	const [priceIn, setPriceIn] = useState("");
	const [priceOut, setPriceOut] = useState("");
	const loaded = config !== null;
	// Until the saved settings are here, what someone types would be overwritten by them.
	const locked = !canEdit || !loaded;
	const [busy, setBusy] = useState(false);
	const [testing, setTesting] = useState(false);
	const [tested, setTested] = useState<{ ok: boolean; text: string } | null>(null);

	// biome-ignore lint/correctness/useExhaustiveDependencies: only when the settings first arrive
	useEffect(() => {
		if (!config) return;
		setProvider(config.provider);
		setModel(config.model);
		setBaseUrl(config.base_url ?? "");
		setCopilot(config.copilot_enabled);
		if (config.price_is_own && config.price) {
			setPriceIn(String(config.price.input));
			setPriceOut(String(config.price.output));
		}
	}, [loaded]);

	/** What the form says about the provider, to save it or to try it first. */
	const connection = () => ({
		provider,
		model: model.trim() || DEFAULT_MODELS[provider],
		base_url: baseUrl.trim() || null,
		...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
	});
	const listed = priceOf({ provider, model: model.trim(), base_url: baseUrl.trim() || null });
	const number = (v: string) => (v.trim() === "" ? null : Number(v));

	const test = async () => {
		setTesting(true);
		setTested(null);
		try {
			const r = await testAiConnectionFn({ data: connection() });
			setTested({
				ok: r.ok,
				text: r.ok
					? `It works: ${r.model} answered in ${(r.ms / 1000).toFixed(1)} s.`
					: (r.error ?? "The provider didn't answer."),
			});
		} catch (error) {
			setTested({ ok: false, text: await errorMessage(error) });
		} finally {
			setTesting(false);
		}
	};

	const save = async () => {
		setBusy(true);
		try {
			onSaved(
				await saveAiSettingsFn({
					data: {
						...connection(),
						copilot_enabled: copilot,
						// The list price needs no typing.
						price_input: listed ? null : number(priceIn),
						price_output: listed ? null : number(priceOut),
					},
				}),
			);
			setApiKey("");
			toast.success("AI provider saved");
		} catch (error) {
			toast.error(await errorMessage(error));
		} finally {
			setBusy(false);
		}
	};

	const removeKey = async () => {
		setBusy(true);
		try {
			onSaved(await clearAiSettingsFn());
			setApiKey("");
			toast.success("AI key removed");
		} catch (error) {
			toast.error(await errorMessage(error));
		} finally {
			setBusy(false);
		}
	};

	return (
		<Card>
			<CardHeader>
				<CardTitle>AI provider</CardTitle>
				<CardDescription>
					Your own key with Anthropic, OpenAI or a compatible server. They bill you
					directly. The key is stored encrypted.
				</CardDescription>
				<CardAction>
					{config?.configured ? (
						<Badge variant="brand">Connected ({config.api_key_hint})</Badge>
					) : (
						<Badge variant="outline">Not connected</Badge>
					)}
				</CardAction>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				<div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
					<Field>
						<FieldLabel htmlFor="ai-provider">Provider</FieldLabel>
						<Select
							value={provider}
							disabled={locked}
							onValueChange={(v) => {
								const next = v as AiConfig["provider"];
								setProvider(next);
								// Another provider: its own models, and no address left over from a
								// field that's no longer on screen.
								setModel(DEFAULT_MODELS[next]);
								if (next !== "compatible") setBaseUrl("");
								setTested(null);
							}}
						>
							<SelectTrigger
								id="ai-provider"
								className="w-full"
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="anthropic">Anthropic (Claude)</SelectItem>
								<SelectItem value="openai">OpenAI</SelectItem>
								<SelectItem value="compatible">
									OpenAI-compatible (OpenRouter, Ollama…)
								</SelectItem>
							</SelectContent>
						</Select>
					</Field>
					<Field>
						<FieldLabel htmlFor="ai-model">Model</FieldLabel>
						<Input
							id="ai-model"
							value={model}
							disabled={locked}
							placeholder={DEFAULT_MODELS[provider]}
							onChange={(e) => {
								setModel(e.target.value);
								setTested(null);
							}}
						/>
						<div className="flex flex-wrap items-center gap-1.5">
							{KNOWN_MODELS[provider].map((m) => (
								<Button
									key={m.id}
									type="button"
									variant={model === m.id ? "secondary" : "outline"}
									size="xs"
									aria-pressed={model === m.id}
									disabled={locked}
									onClick={() => {
										setModel(m.id);
										setTested(null);
									}}
								>
									{m.name}
								</Button>
							))}
						</div>
						<FieldDescription>
							Pick one, or type any model id your provider has.
						</FieldDescription>
					</Field>
				</div>

				{provider === "compatible" && (
					<Field>
						<FieldLabel htmlFor="ai-base">Base URL</FieldLabel>
						<Input
							id="ai-base"
							value={baseUrl}
							disabled={locked}
							placeholder="https://openrouter.ai/api/v1"
							onChange={(e) => setBaseUrl(e.target.value)}
						/>
						<FieldDescription>Any OpenAI-compatible `/v1` endpoint.</FieldDescription>
					</Field>
				)}

				<Field>
					<FieldLabel htmlFor="ai-key">
						API key{config?.api_key_hint ? ` (saved: ${config.api_key_hint})` : ""}
					</FieldLabel>
					<Input
						id="ai-key"
						type="password"
						autoComplete="off"
						value={apiKey}
						disabled={locked}
						placeholder={
							config?.configured
								? "Leave blank to keep the saved key"
								: provider === "anthropic"
									? "sk-ant-…"
									: "sk-…"
						}
						onChange={(e) => {
							setApiKey(e.target.value);
							setTested(null);
						}}
					/>
				</Field>

				{loaded && !listed && (
					<fieldset className="flex flex-col gap-2">
						<legend className="mb-2 text-sm font-medium">
							Price per million tokens, in US dollars
						</legend>
						<div className="grid grid-cols-2 gap-4">
							<Input
								aria-label="Price of a million input tokens"
								type="number"
								min={0}
								step="any"
								inputMode="decimal"
								placeholder="Input"
								value={priceIn}
								disabled={locked}
								onChange={(e) => setPriceIn(e.target.value)}
							/>
							<Input
								aria-label="Price of a million output tokens"
								type="number"
								min={0}
								step="any"
								inputMode="decimal"
								placeholder="Output"
								value={priceOut}
								disabled={locked}
								onChange={(e) => setPriceOut(e.target.value)}
							/>
						</div>
						<p className="text-sm text-muted-foreground">
							Mailroom doesn't know what this model costs. A test needs it to keep to
							your limit. Write 0 if it's free.
						</p>
					</fieldset>
				)}

				{canEdit && (
					<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={
								testing || busy || locked || (!config?.configured && !apiKey.trim())
							}
							onClick={() => void test()}
						>
							{testing ? <Spinner /> : <PlugZap />}
							Test connection
						</Button>
						<p
							role="status"
							className={`min-w-0 flex-1 basis-60 text-sm break-words ${
								tested?.ok === false ? "text-destructive" : "text-muted-foreground"
							}`}
						>
							{tested?.text ?? "Asks the provider for one word. Nothing is saved."}
						</p>
					</div>
				)}

				<div className="flex items-center justify-between gap-4 rounded-lg border px-3.5 py-2.5">
					<div>
						<p className="text-sm font-medium">Help while your team writes</p>
						<p className="text-xs text-muted-foreground">
							Buttons in the inbox to draft a reply, sum up a conversation or change
							the tone.
						</p>
					</div>
					<Switch
						aria-label="Help while your team writes"
						checked={copilot}
						disabled={locked}
						onCheckedChange={setCopilot}
					/>
				</div>
			</CardContent>
			{canEdit && (
				<CardFooter className="justify-between gap-2">
					{config?.configured ? (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							disabled={busy}
							onClick={() => void removeKey()}
						>
							<Trash2 />
							Remove key
						</Button>
					) : (
						<span />
					)}
					<Button
						type="button"
						disabled={busy || locked || (!config?.configured && !apiKey.trim())}
						onClick={() => void save()}
					>
						{busy && <Spinner />}
						Save
					</Button>
				</CardFooter>
			)}
		</Card>
	);
}
