import { describe, expect, it } from "vitest";
import {
	activeItem,
	DEEPER,
	GROUPS,
	groupOpen,
	navItems,
	parseMenus,
	railMode,
	withMenu,
} from "@/lib/nav";

const all = navItems(true);

describe("the menu", () => {
	it("links every page the dashboard has", () => {
		// The dashboard's own pages (not a record's, like /emails/:id): each is in the menu, or
		// found by ⌘K under the page it belongs to.
		const pages = Object.keys(import.meta.glob("../src/routes/_app/*.tsx"))
			.map((f) => (f.split("/").pop() as string).replace(/\.tsx$/, ""))
			.filter((f) => !f.includes("$"))
			.map((f) => `/${f.replace(/\.?index$/, "").replaceAll(".", "/")}`);
		expect(pages.length).toBeGreaterThan(30);
		const linked = new Set([...all, ...DEEPER].map((i) => i.to));
		expect(pages.filter((p) => !linked.has(p))).toEqual([]);
	});

	it("gives each page one place and each shortcut one page", () => {
		const paths = all.map((i) => i.to);
		expect(new Set(paths).size).toBe(paths.length);
		const keys = all.flatMap((i) => (i.key ? [i.key] : []));
		expect(new Set(keys).size).toBe(keys.length);
	});

	it("keeps the AWS account to the deployment's admins", () => {
		expect(all.some((i) => i.to === "/admin")).toBe(true);
		expect(navItems(false).some((i) => i.to === "/admin")).toBe(false);
	});

	it("marks the most specific page of an address", () => {
		const on = (path: string) => activeItem(path, all)?.to ?? null;
		expect(on("/")).toBe("/");
		expect(on("/received")).toBe("/received");
		expect(on("/received/abc")).toBe("/received");
		expect(on("/received/rules")).toBe("/received");
		expect(on("/received/chat/abc")).toBe("/received/chat");
		expect(on("/received/workflow/abc")).toBe("/received/inboxes");
		expect(on("/contacts/forms")).toBe("/contacts");
		expect(on("/contactsx")).toBeNull();
		expect(on("/new")).toBeNull();
	});
});

describe("how each person left it", () => {
	it("remembers the rail and the groups, by person", () => {
		let text = withMenu("", "ana", { rail: true });
		text = withMenu(text, "ben", { groups: { developers: true } });
		text = withMenu(text, "ana", { groups: { sending: false } });
		expect(parseMenus(text)).toEqual({
			ana: { rail: true, groups: { sending: false } },
			ben: { groups: { developers: true } },
		});
	});

	it("keeps the last four people", () => {
		let text = "";
		for (const p of ["a", "b", "c", "d", "e"]) text = withMenu(text, p, { rail: true });
		expect(Object.keys(parseMenus(text))).toEqual(["b", "c", "d", "e"]);
	});

	it("ignores a cookie it didn't write", () => {
		for (const bad of ["", "nope", "[]", "null", '{"a":null}', '{"a":3}'])
			expect(parseMenus(bad)).toEqual({});
		expect(parseMenus('{"a":{"rail":"yes","groups":{"sending":1}}}')).toEqual({ a: {} });
	});

	it("opens a group as left, or as it starts", () => {
		const developers = GROUPS.find((g) => g.id === "developers");
		const sending = GROUPS.find((g) => g.id === "sending");
		if (!developers || !sending) throw new Error("no groups");
		expect(groupOpen({}, developers)).toBe(false);
		expect(groupOpen({}, sending)).toBe(true);
		expect(groupOpen({ groups: { developers: true, sending: false } }, developers)).toBe(true);
		expect(groupOpen({ groups: { sending: false } }, sending)).toBe(false);
	});

	it("starts as a rail in the inbox only, until the person picks", () => {
		expect(railMode({}, "/today")).toBe("off");
		expect(railMode({}, "/received")).toBe("auto");
		expect(railMode({}, "/received/abc")).toBe("auto");
		expect(railMode({ rail: false }, "/received")).toBe("off");
		expect(railMode({ rail: true }, "/today")).toBe("on");
	});
});
