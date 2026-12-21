import { PlugZap, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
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
import { DEFAULT_MODELS, KNOWN_MODELS } from "@/lib/ai-models";
import { errorMessage } from "@/lib/errors";
import { useSketching } from "@/lib/sketch";

type AiConfig = Awaited<ReturnType<typeof getAiSettingsFn>>;

/**
 * Optional BYO-key AI Copilot & Auto-Responder configuration (Settings → General).
 */
export function AiSettingsCard({ canEdit }: { canEdit: boolean }) {
	const sketching = useSketching();
	const [config, setConfig] = useState<AiConfig | null>(null);
	const [provider, setProvider] = useState<AiConfig["provider"]>("anthropic");
	const [model, setModel] = useState(DEFAULT_MODELS.anthropic);
	const [baseUrl, setBaseUrl] = useState("");
	const [apiKey, setApiKey] = useState("");
	const [copilot, setCopilot] = useState(true);
	const [autoMode, setAutoMode] = useState<AiConfig["auto_mode"]>("off");
	const [systemPrompt, setSystemPrompt] = useState("");
	// Until the saved settings are here, what someone types would be overwritten by them.
	const locked = !canEdit || (!sketching && !config);
	const [busy, setBusy] = useState(false);
	const [testing, setTesting] = useState(false);
	const [tested, setTested] = useState<{ ok: boolean; text: string } | null>(null);

	useEffect(() => {
		if (sketching) return;
		getAiSettingsFn()
			.then((c) => {
				setConfig(c);
				setProvider(c.provider);
				setModel(c.model);
				setBaseUrl(c.base_url ?? "");
				setCopilot(c.copilot_enabled);
				setAutoMode(c.auto_mode);
				setSystemPrompt(c.system_prompt ?? "");
			})
			.catch(async (error) => toast.error(await errorMessage(error)));
	}, [sketching]);

	/** What the form says about the provider, to save it or to try it first. */
	const connection = () => ({
		provider,
		model: model.trim() || DEFAULT_MODELS[provider],
		base_url: baseUrl.trim() || null,
		...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
	});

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
			const next = await saveAiSettingsFn({
				data: {
					...connection(),
					copilot_enabled: copilot,
					auto_mode: autoMode,
					system_prompt: systemPrompt.trim() || null,
				},
			});
			setConfig(next);
			setApiKey("");
			toast.success("AI assistant settings saved");
		} catch (error) {
			toast.error(await errorMessage(error));
		} finally {
			setBusy(false);
		}
	};

	const removeKey = async () => {
		setBusy(true);
		try {
			const next = await clearAiSettingsFn();
			setConfig(next);
			setApiKey("");
			setAutoMode("off");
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
				<CardTitle className="flex items-center gap-2">
					<Sparkles className="size-4 text-brand" />
					AI Copilot &amp; Auto-Responder
				</CardTitle>
				<CardDescription>
					Bring your own Anthropic, OpenAI, or OpenAI-compatible API key (encrypted with
					BETTER_AUTH_SECRET). Powers one-click reply drafts, thread summaries, and
					optional Help Center auto-responses in the Inbox.
				</CardDescription>
				<CardAction>
					{config?.configured ? (
						<Badge variant="brand">Connected ({config.api_key_hint})</Badge>
					) : (
						<Badge variant="outline">Optional</Badge>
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
									OpenAI-compatible (OpenRouter, Ollama, Workers AI…)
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
						<p className="text-sm font-medium">Inbox Copilot</p>
						<p className="text-xs text-muted-foreground">
							Show Draft reply, Summarize thread, and Tone polish buttons in the
							composer.
						</p>
					</div>
					<Switch
						checked={copilot}
						disabled={locked}
						onCheckedChange={setCopilot}
					/>
				</div>

				<Field>
					<FieldLabel htmlFor="ai-auto">Automatic replies</FieldLabel>
					<Select
						value={autoMode}
						disabled={locked}
						onValueChange={(v) => setAutoMode(v as AiConfig["auto_mode"])}
					>
						<SelectTrigger
							id="ai-auto"
							className="w-full"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="off">Off — human-triggered Copilot only</SelectItem>
							<SelectItem value="draft">
								Auto-draft — write a draft for a teammate to approve
							</SelectItem>
							<SelectItem value="reply">
								Auto-reply — answer from Help Center when confident, else draft
								&amp; hand off
							</SelectItem>
						</SelectContent>
					</Select>
					<FieldDescription>
						The AI stays quiet when someone has the conversation or answered in the last
						day, on suspicious, held or automatic mail, and after 5 answers in a row.
						Live actions run only for customers whose identity is verified.
					</FieldDescription>
				</Field>

				<Field>
					<FieldLabel htmlFor="ai-prompt">Brand instructions (optional)</FieldLabel>
					<Textarea
						id="ai-prompt"
						rows={3}
						value={systemPrompt}
						disabled={locked}
						placeholder="Tone, refund guidelines, or sign-off style (e.g. concise, friendly, never promise refunds over $50 without a manager)."
						onChange={(e) => setSystemPrompt(e.target.value)}
					/>
				</Field>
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
						Save AI settings
					</Button>
				</CardFooter>
			)}
		</Card>
	);
}
