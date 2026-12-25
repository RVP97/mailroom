/**
 * A small zero-dependency CSV reader: UTF-8 BOM stripping, quoted fields, doubled quotes,
 * delimiter auto-detection (comma, semicolon, tab), and embedded newlines inside quotes.
 */

export function stripBom(text) {
	return text && text.charCodeAt(0) === 0xfeff ? text.slice(1) : String(text ?? "");
}

/** Detect comma, semicolon (European Excel exports), or tab from the first record outside quotes. */
export function detectCsvDelimiter(raw) {
	const text = stripBom(raw);
	let quoted = false;
	let commas = 0;
	let semicolons = 0;
	let tabs = 0;
	let atFieldStart = true;

	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		const next = text[i + 1];
		if (quoted) {
			if (c === '"' && next === '"') i++;
			else if (c === '"') quoted = false;
			continue;
		}
		if (c === '"' && atFieldStart) {
			quoted = true;
			atFieldStart = false;
			continue;
		}
		if (c === "\r" || c === "\n") {
			if (commas > 0 || semicolons > 0 || tabs > 0) break;
			if (c === "\r" && next === "\n") i++;
			atFieldStart = true;
			continue;
		}
		if (c === ",") {
			commas++;
			atFieldStart = true;
		} else if (c === ";") {
			semicolons++;
			atFieldStart = true;
		} else if (c === "\t") {
			tabs++;
			atFieldStart = true;
		} else if (c !== " ") {
			atFieldStart = false;
		}
	}

	if (semicolons > commas && semicolons >= tabs) return ";";
	if (tabs > commas && tabs > semicolons) return "\t";
	return ",";
}

/** Parse CSV returning 1-based line numbers for each non-empty row alongside its cells. */
export function parseCsvWithLines(raw, explicitDelimiter) {
	const text = stripBom(raw);
	const delimiter = explicitDelimiter ?? detectCsvDelimiter(text);
	const rows = [];
	let row = [];
	let field = "";
	let quoted = false;
	let line = 1;
	let rowStartLine = 1;

	const pushRow = () => {
		row.push(field);
		if (row.some((x) => x.trim())) rows.push({ line: rowStartLine, cells: row });
		row = [];
		field = "";
	};

	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		const next = text[i + 1];
		if (quoted) {
			if (c === '"' && next === '"') {
				field += '"';
				i++;
			} else if (c === '"') {
				quoted = false;
			} else if (c === "\r" && next === "\n") {
				field += "\n";
				line++;
				i++;
			} else if (c === "\n" || c === "\r") {
				field += "\n";
				line++;
			} else {
				field += c;
			}
		} else if (c === '"' && field.trim().length === 0) {
			field = "";
			quoted = true;
		} else if (c === delimiter) {
			row.push(field);
			field = "";
		} else if (c === "\n" || c === "\r") {
			pushRow();
			if (c === "\r" && next === "\n") i++;
			line++;
			rowStartLine = line;
		} else {
			if (row.length === 0 && field.length === 0) rowStartLine = line;
			field += c;
		}
	}
	if (field.length || row.length) pushRow();
	return { rows, delimiter };
}

export function parseCsv(raw, delimiter) {
	if (delimiter) return parseCsvWithLines(raw, delimiter).rows.map((r) => r.cells);
	const text = stripBom(raw);
	const rows = [];
	let row = [];
	let field = "";
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (quoted) {
			if (c === '"' && text[i + 1] === '"') {
				field += '"';
				i++;
			} else if (c === '"') quoted = false;
			else if (c === "\r" && text[i + 1] === "\n") {
				field += "\n";
				i++;
			} else field += c;
		} else if (c === '"' && field.trim().length === 0) {
			field = "";
			quoted = true;
		} else if (c === "," || c === ";") {
			row.push(field);
			field = "";
		} else if (c === "\n" || c === "\r") {
			if (c === "\r" && text[i + 1] === "\n") i++;
			row.push(field);
			if (row.some((x) => x.trim())) rows.push(row);
			row = [];
			field = "";
		} else field += c;
	}
	row.push(field);
	if (row.some((x) => x.trim())) rows.push(row);
	return rows;
}
