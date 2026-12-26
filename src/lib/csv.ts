/** Formats one CSV cell, neutralizing spreadsheet formula prefixes (Checklist #13). */
export function formatCsvCell(v: string | number | null | undefined): string {
	let s = v == null ? "" : String(v);
	// Text a spreadsheet would run as a formula (a subject or name starting "=HYPERLINK(…",
	// even with leading spaces, BOM, control chars or newlines), kept as text with a leading apostrophe. Numbers stay numbers.
	if (typeof v === "string" && /^([\ufeff\x00-\x20]*[=+\-@]|[\t\r\n])/.test(s)) s = `'${s}`;
	return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Turns rows into an RFC 4180 CSV string with CRLF line endings. */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
	return rows.map((r) => r.map(formatCsvCell).join(",")).join("\r\n");
}

/** Saves rows as a CSV file in the browser: the first row is the header. */
export function downloadCsv(filename: string, rows: (string | number | null | undefined)[][]) {
	const csv = toCsv(rows);
	const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
	const a = document.createElement("a");
	a.href = url;
	a.download = filename;
	a.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Detects comma vs semicolon from the first CSV record outside quoted fields. */
function detectSeparator(src: string): "," | ";" {
	let quoted = false;
	let atFieldStart = true;
	let commas = 0;
	let semicolons = 0;
	for (let i = 0; i < src.length; i++) {
		const ch = src[i] as string;
		const next = src[i + 1];
		if (quoted) {
			if (ch === '"' && next === '"') i++;
			else if (ch === '"') quoted = false;
			continue;
		}
		if (ch === '"' && atFieldStart) {
			quoted = true;
			atFieldStart = false;
			continue;
		}
		if (ch === "\r" || ch === "\n") {
			if (commas > 0 || semicolons > 0) break;
			if (ch === "\r" && next === "\n") i++;
			atFieldStart = true;
			continue;
		}
		if (ch === ",") {
			commas++;
			atFieldStart = true;
		} else if (ch === ";") {
			semicolons++;
			atFieldStart = true;
		} else if (ch !== " " && ch !== "\t") {
			atFieldStart = false;
		}
	}
	return semicolons > commas ? ";" : ",";
}

/** Rows of a CSV file (quotes, "" inside quotes, CRLF or LF, a comma or semicolon). */
export function parseCsv(text: string): string[][] {
	const src = text.replace(/^\ufeff/, "");
	const sep = detectSeparator(src);
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = "";
	let quoted = false;
	for (let i = 0; i < src.length; i++) {
		const ch = src[i] as string;
		if (quoted) {
			if (ch === '"' && src[i + 1] === '"') {
				cell += '"';
				i++;
			} else if (ch === '"') quoted = false;
			else if (ch === "\r" && src[i + 1] === "\n") {
				cell += "\n";
				i++;
			} else cell += ch;
		} else if (ch === '"' && cell.trim().length === 0) {
			cell = "";
			quoted = true;
		} else if (ch === sep) {
			row.push(cell);
			cell = "";
		} else if (ch === "\n" || ch === "\r") {
			if (ch === "\r" && src[i + 1] === "\n") i++;
			row.push(cell);
			if (row.some((c) => c.trim())) rows.push(row);
			row = [];
			cell = "";
		} else cell += ch;
	}
	row.push(cell);
	if (row.some((c) => c.trim())) rows.push(row);
	return rows;
}
