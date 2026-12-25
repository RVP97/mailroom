/** Formats one CSV cell, neutralizing spreadsheet formula prefixes (Checklist #13). */
export function formatCsvCell(v: string | number | null | undefined): string {
	let s = v == null ? "" : String(v);
	// Text a spreadsheet would run as a formula (a subject or name starting "=HYPERLINK(…",
	// even with leading spaces/newlines), kept as text with a leading apostrophe. Numbers stay numbers.
	if (typeof v === "string" && /^(\s*[=+\-@]|[\t\r\n])/.test(s)) s = `'${s}`;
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

/** Rows of a CSV file (quotes, "" inside quotes, CRLF or LF, a comma or semicolon). */
export function parseCsv(text: string): string[][] {
	const src = text.replace(/^﻿/, "");
	const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
	const sep =
		(firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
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
			else cell += ch;
		} else if (ch === '"') quoted = true;
		else if (ch === sep) {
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
