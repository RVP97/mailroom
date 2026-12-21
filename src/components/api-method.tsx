import { cn } from "@/lib/utils";

const METHOD: Record<string, string> = {
	GET: "bg-brand/10 text-brand",
	POST: "bg-success/10 text-success",
	PATCH: "bg-warning/12 text-[color-mix(in_oklch,var(--warning),var(--foreground)_30%)]",
	DELETE: "bg-destructive/10 text-destructive",
};

export function Method({ m, className }: { m: string; className?: string }) {
	return (
		<span
			className={cn(
				"inline-flex h-5 w-14 shrink-0 items-center justify-center rounded font-mono text-2xs font-semibold",
				METHOD[m],
				className,
			)}
		>
			{m}
		</span>
	);
}
