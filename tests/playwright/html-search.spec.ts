import { expect, test } from "@playwright/test";
import { buildSync } from "esbuild";
import path from "node:path";
import type { createHtmlViewAdapter, HtmlSearchController } from "../../src/html/html-view-adapter";
import type { DEFAULT_SETTINGS } from "../../src/types";

declare global {
	interface Window {
		htmlSearchTest: {
			createHtmlViewAdapter: typeof createHtmlViewAdapter;
			HtmlSearchController: typeof HtmlSearchController;
			DEFAULT_SETTINGS: typeof DEFAULT_SETTINGS;
			controller?: HtmlSearchController;
		};
	}
}

const bundle = buildSync({
	stdin: {
		contents: `
			import { createHtmlViewAdapter, HtmlSearchController } from "./src/html/html-view-adapter";
			import { DEFAULT_SETTINGS } from "./src/types";
			globalThis.htmlSearchTest = { createHtmlViewAdapter, HtmlSearchController, DEFAULT_SETTINGS };
		`,
		resolveDir: process.cwd(),
	},
	alias: {
		obsidian: path.resolve("tests", "playwright", "html-search-obsidian-api.ts"),
		"commons/search": path.resolve("tests", "playwright", "html-search-search-api.ts"),
	},
	bundle: true,
	format: "iife",
	write: false,
}).outputFiles[0].text;

async function openHtmlFrame(page: import("@playwright/test").Page, body: string): Promise<void> {
	await page.setContent('<div id="leaf"><iframe id="frame" style="width:700px;height:400px;border:0" sandbox="allow-same-origin" data-commons-searchable="html"></iframe></div>');
	await page.locator("#frame").evaluate((frame, srcdoc) => {
		if (!(frame instanceof HTMLIFrameElement)) throw new Error("Expected the HTML++ iframe");
		frame.srcdoc = srcdoc;
	}, `<main>${body}</main>`);
	await page.frameLocator("#frame").locator("main").waitFor();
	await page.addScriptTag({ content: bundle });
}

test("searches a sandboxed HTML++ document without native find or source mutations", async ({ page }) => {
	await openHtmlFrame(page, "<p>alpha <b>beta</b></p>\n<p>beta again</p><script>beta</script><div data-hpp-ui>beta</div>");
	const result = await page.evaluate(() => {
		const frame = document.querySelector<HTMLIFrameElement>("#frame")!;
		const view = frame.contentWindow!;
		const originalFind = Reflect.get(view, "find");
		if (typeof originalFind !== "function") throw new Error("Native find is unavailable in the HTML iframe");
		let nativeFindCalls = 0;
		Reflect.set(view, "find", function (this: Window, ...args: unknown[]) {
			nativeFindCalls++;
			return Reflect.apply(originalFind, view, args);
		});
		const api = window.htmlSearchTest;
		const adapter = api.createHtmlViewAdapter({ view: { containerEl: frame.parentElement! } });
		if (!adapter) throw new Error("The marked HTML++ frame was not discovered");
		const originalHtml = adapter.document.documentElement.outerHTML;
		const controller = new api.HtmlSearchController(
			adapter,
			{ ...api.DEFAULT_SETTINGS, allMatchesDisplayMode: "always" },
			"forward",
		);
		controller.search("beta", "forward");
		const overlay = adapter.document.querySelector("[data-incsearch-html-overlay]")?.shadowRoot;
		const result = {
			nativeFindCalls,
			text: adapter.textIndex.text,
			selectedText: view.getSelection()?.toString() ?? "",
			matchCount: controller.state.matches.length,
			secondaryCount: overlay?.querySelectorAll(".secondary").length ?? 0,
			currentMatchCount: overlay?.querySelectorAll(".current").length ?? 0,
			outline: overlay?.querySelector(".current path")?.getAttribute("d") ?? "",
		};
		const accepted = controller.state.matches[controller.state.activeIndex];
		controller.accept();
		const caret = view.getSelection()!;
		return {
			...result,
			acceptedText: view.getSelection()?.toString(),
			caretCollapsed: caret.isCollapsed,
			caretOffset: adapter.textIndex.offsetAt(caret.anchorNode!, caret.anchorOffset) === accepted.to,
			highlightsCleared: !adapter.document.querySelector("[data-incsearch-html-overlay]"),
			sourceUnchanged: adapter.document.documentElement.outerHTML === originalHtml,
		};
	});

	expect(result.nativeFindCalls).toBe(0);
	expect(result.text).toBe("alpha beta beta again");
	expect(result.selectedText).toBe("");
	expect(result.matchCount).toBe(2);
	expect(result.secondaryCount).toBe(1);
	expect(result.currentMatchCount).toBe(1);
	expect(result.outline).toMatch(/^M.* Z$/);
	expect(result.acceptedText).toBe("");
	expect(result.caretCollapsed).toBe(true);
	expect(result.caretOffset).toBe(true);
	expect(result.highlightsCleared).toBe(true);
	expect(result.sourceUnchanged).toBe(true);
});

test("searches wildcard phrases across HTML nodes and advances the active match", async ({ page }) => {
	await openHtmlFrame(page, "<p>alpha <b>beta</b></p>\n<p>alpha <i>gamma</i> beta</p><script>alpha beta</script><div data-hpp-ui>alpha beta</div>");
	const result = await page.evaluate(() => {
		const frame = document.querySelector<HTMLIFrameElement>("#frame")!;
		const api = window.htmlSearchTest;
		const adapter = api.createHtmlViewAdapter({ view: { containerEl: frame.parentElement! } });
		if (!adapter) throw new Error("The marked HTML++ frame was not discovered");
		const controller = new api.HtmlSearchController(adapter, api.DEFAULT_SETTINGS, "forward");
		controller.search("alpha beta", "forward");
		const matches = controller.state.matches.map(({ from, to }) => adapter.textIndex.text.slice(from, to));
		controller.advance("forward");
		controller.accept();
		const result = {
			text: adapter.textIndex.text,
			matches,
			activeIndex: controller.state.activeIndex,
			selectedText: frame.contentWindow?.getSelection()?.toString() ?? "",
			caretAtEnd: adapter.textIndex.offsetAt(frame.contentWindow!.getSelection()!.anchorNode!,
				frame.contentWindow!.getSelection()!.anchorOffset) === adapter.textIndex.text.length,
		};
		controller.destroy();
		return result;
	});

	expect(result.text).toBe("alpha beta alpha gamma beta");
	expect(result.matches).toEqual(["alpha beta", "alpha gamma beta"]);
	expect(result.activeIndex).toBe(1);
	expect(result.selectedText).toBe("");
	expect(result.caretAtEnd).toBe(true);
});

test("typing stays at the same visible match, manual scrolling stays put, and cancel restores the viewport", async ({ page }) => {
	await openHtmlFrame(page, Array.from({ length: 60 }, (_, i) =>
		`<p style="height:80px">blue number ${i}</p>`).join(""));
	await page.evaluate(() => {
		const frame = document.querySelector<HTMLIFrameElement>("#frame")!;
		frame.contentWindow!.scrollTo(0, 1000);
		const api = window.htmlSearchTest;
		const adapter = api.createHtmlViewAdapter({ view: { containerEl: frame.parentElement! } })!;
		api.controller = new api.HtmlSearchController(adapter, { ...api.DEFAULT_SETTINGS }, "forward");
	});
	const result = await page.evaluate(() => {
		const c = window.htmlSearchTest.controller!;
		const win = c.adapter.document.defaultView!;
		const start = win.scrollY;
		const positions: number[] = [];
		const indices: number[] = [];
		const anchors: number[] = [];
		for (const query of ["b", "bl", "blu", "blue", "blue missing", "blue"]) {
			c.search(query, "forward");
			positions.push(win.scrollY);
			indices.push(c.state.activeIndex);
			anchors.push(c.state.matches[c.state.activeIndex]?.from ?? -1);
		}
		c.advance("forward");
		const advanced = c.state.activeIndex;
		c.search("blue n", "forward");
		const refined = c.state.activeIndex;
		c.cancel();
		return { start, positions, indices, anchors, advanced, refined, restored: win.scrollY };
	});
	expect(new Set(result.positions).size).toBe(1);
	expect(result.positions[0]).toBe(result.start);
	expect(new Set(result.anchors.filter((i) => i >= 0)).size).toBe(1);
	expect(result.indices[0]).toBeGreaterThan(0);
	expect(result.refined).toBe(result.advanced);
	expect(result.restored).toBe(result.start);
});

for (const [zoomElement, zoom] of [["body", 1], ["body", 1.8], ["html", 1.8]] as const) {
	test(`scrolls nested content in both axes at ${zoomElement} zoom ${zoom} without moving a visible match`, async ({ page }) => {
		await openHtmlFrame(page, `
			<style>body { margin: 0; } ${zoomElement} { zoom: ${zoom}; } #nested { width: 280px; height: 140px; overflow: auto; scroll-behavior: smooth; }
			#content { width: 1200px; height: 1200px; position: relative; }
			span { position: absolute; } </style>
			<div id="nested"><div id="content"><span style="left:20px;top:20px">blue</span>
			<span style="left:1000px;top:1000px">blue</span></div></div>`);
		const result = await page.evaluate(() => {
			const frame = document.querySelector<HTMLIFrameElement>("#frame")!;
			const api = window.htmlSearchTest;
			const adapter = api.createHtmlViewAdapter({ view: { containerEl: frame.parentElement! } })!;
			const nested = adapter.document.getElementById("nested")!;
			const c = new api.HtmlSearchController(adapter, { ...api.DEFAULT_SETTINGS }, "forward");
			c.search("b", "forward");
			c.search("blue", "forward");
			const initial = [nested.scrollLeft, nested.scrollTop, adapter.document.defaultView!.scrollY];
			c.advance("forward");
			const match = c.state.matches[c.state.activeIndex];
			const range = adapter.textIndex.rangeFor(match.from, match.to)!;
			const rect = range.getBoundingClientRect();
			const bounds = nested.getBoundingClientRect();
			const scrolled = [nested.scrollLeft, nested.scrollTop];
			const overlay = adapter.document.querySelector("[data-incsearch-html-overlay]")!.shadowRoot!;
			const marker = overlay.querySelector<SVGPathElement>(".current path")!;
			if (!marker) throw new Error(`Nested match remained clipped after search: ${JSON.stringify(scrolled)}`);
			const markerRect = marker.getBoundingClientRect();
			const painted = { left: markerRect.left, top: markerRect.top, width: markerRect.width };
			c.cancel();
			const restored = [nested.scrollLeft, nested.scrollTop];
			nested.style.overflow = "visible";
			const outer = new api.HtmlSearchController(adapter, { ...api.DEFAULT_SETTINGS }, "forward");
			outer.search("blue", "forward");
			outer.advance("forward");
			const outerMatch = outer.state.matches[outer.state.activeIndex];
			const outerRect = adapter.textIndex.rangeFor(outerMatch.from, outerMatch.to)!.getBoundingClientRect();
			const outerMarker = adapter.document.querySelector("[data-incsearch-html-overlay]")!.shadowRoot!
				.querySelector(".current path")!.getBoundingClientRect();
			const root = { x: adapter.document.defaultView!.scrollX, y: adapter.document.defaultView!.scrollY,
				left: outerRect.left, top: outerRect.top, right: outerRect.right, bottom: outerRect.bottom,
				markerLeft: outerMarker.left, markerTop: outerMarker.top };
			outer.cancel();
			return { initial, scrolled, rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
				bounds: { left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom },
				painted, restored, root };
		});
		expect(result.initial).toEqual([0, 0, 0]);
		expect(result.scrolled[0]).toBeGreaterThan(700);
		expect(result.scrolled[1]).toBeGreaterThan(700);
		expect(result.rect.left).toBeGreaterThan(result.bounds.left + 5);
		expect(result.rect.right).toBeLessThan(result.bounds.right - 5);
		expect(result.rect.top).toBeGreaterThan(result.bounds.top + 5);
		expect(result.rect.bottom).toBeLessThan(result.bounds.bottom - 5);
		// The outline's stroke centre is 2px outside the text horizontally; vertically
		// it stays inside the line box (line-height: normal leaves no leading).
		expect(result.painted.left).toBeCloseTo(result.rect.left - 1.5, 0);
		expect(result.painted.top).toBeGreaterThanOrEqual(result.rect.top - 2.5);
		expect(result.painted.top).toBeLessThanOrEqual(result.rect.top + 1.5);
		expect(result.restored).toEqual([0, 0]);
		expect(result.root.x).toBeGreaterThan(0);
		expect(result.root.y).toBeGreaterThan(0);
		expect(result.root.left).toBeGreaterThan(5);
		expect(result.root.right).toBeLessThan(695);
		expect(result.root.top).toBeGreaterThan(5);
		expect(result.root.bottom).toBeLessThan(395);
		expect(result.root.markerLeft).toBeCloseTo(result.root.left - 1.5, 0);
		expect(result.root.markerTop).toBeGreaterThanOrEqual(result.root.top - 2.5);
		expect(result.root.markerTop).toBeLessThanOrEqual(result.root.top + 1.5);
	});
}

test("outlines a wrapped current match as one shape that stays clear of neighbouring-line markers", async ({ page }) => {
	await openHtmlFrame(page, `<style>p { width: 260px; font: 16px/18px sans-serif; margin: 0; }</style>
		<p>blue blue blue blue the quick brown fox jumps over blue blue blue blue blue</p>
		<p>blue blue blue blue blue blue</p>`);
	const result = await page.evaluate(() => {
		const frame = document.querySelector<HTMLIFrameElement>("#frame")!;
		const api = window.htmlSearchTest;
		const adapter = api.createHtmlViewAdapter({ view: { containerEl: frame.parentElement! } })!;
		const c = new api.HtmlSearchController(adapter, { ...api.DEFAULT_SETTINGS, allMatchesDisplayMode: "always" }, "forward");
		const overlay = () => adapter.document.querySelector("[data-incsearch-html-overlay]")!.shadowRoot!;
		c.search("blue the quick brown fox jumps over blue", "forward");
		const wrapped = c.state.matches[c.state.activeIndex];
		const wrappedRows = new Set(Array.from(adapter.textIndex.rangeFor(wrapped.from, wrapped.to)!.getClientRects())
			.map((rect) => Math.round(rect.top))).size;
		const d = overlay().querySelector(".current path")?.getAttribute("d") ?? "";
		c.search("blue", "forward");
		const match = c.state.matches[c.state.activeIndex];
		const rows = Array.from(adapter.textIndex.rangeFor(match.from, match.to)!.getClientRects())
			.map((rect) => [rect.top, rect.bottom]);
		const path = overlay().querySelector<SVGPathElement>(".current path")!;
		const view = adapter.document.defaultView!;
		// Other-match markers on lines the current match does not occupy.
		const neighbours = Array.from(overlay().querySelectorAll<HTMLElement>(".secondary"))
			.map((el) => el.getBoundingClientRect())
			.filter((rect) => !rows.some(([top, bottom]) => (rect.top + rect.bottom) / 2 > top && (rect.top + rect.bottom) / 2 < bottom));
		const overlaps = neighbours.filter((rect) => {
			for (let x = rect.left; x <= rect.right; x += 2) {
				for (let y = rect.top; y <= rect.bottom; y += 0.5) {
					if (path.isPointInStroke(new view.DOMPoint(x, y))) return true;
				}
			}
			return false;
		}).length;
		c.destroy();
		return { rows: wrappedRows, subpaths: (d.match(/M/g) ?? []).length, overlaps, neighbours: neighbours.length };
	});
	expect(result.rows).toBeGreaterThan(1);
	expect(result.subpaths).toBe(1);
	expect(result.neighbours).toBeGreaterThan(0);
	expect(result.overlaps).toBe(0);
});

test("manual scroll and resize update marker geometry without snapping back to the match", async ({ page }) => {
	await openHtmlFrame(page, '<p>blue first</p><p style="margin-top:1000px">blue last</p>');
	await page.evaluate(() => {
		const frame = document.querySelector<HTMLIFrameElement>("#frame")!;
		const api = window.htmlSearchTest;
		const adapter = api.createHtmlViewAdapter({ view: { containerEl: frame.parentElement! } })!;
		api.controller = new api.HtmlSearchController(adapter, { ...api.DEFAULT_SETTINGS }, "forward");
		api.controller.search("blue", "forward");
		frame.contentWindow!.scrollTo(0, 500);
		frame.style.height = "300px";
	});
	await expect.poll(() => page.frameLocator("#frame").locator("[data-incsearch-html-overlay] .current").count()).toBe(0);
	expect(await page.locator("#frame").evaluate((frame: HTMLIFrameElement) => frame.contentWindow!.scrollY)).toBe(500);
	await page.evaluate(() => window.htmlSearchTest.controller!.cancel());
	expect(await page.locator("#frame").evaluate((frame: HTMLIFrameElement) => frame.contentWindow!.scrollY)).toBe(0);
});

test("honors display modes, secondary styling, word limits and live appearance changes without navigating", async ({ page }) => {
	await openHtmlFrame(page, '<p>blue first</p><p>blue second</p><p>alpha one two beta</p>');
	const result = await page.evaluate(() => {
		const frame = document.querySelector<HTMLIFrameElement>("#frame")!;
		const api = window.htmlSearchTest;
		const adapter = api.createHtmlViewAdapter({ view: { containerEl: frame.parentElement! } })!;
		const settings = { ...api.DEFAULT_SETTINGS };
		const c = new api.HtmlSearchController(adapter, settings, "forward");
		const count = (selector: string) => adapter.document.querySelector("[data-incsearch-html-overlay]")?.shadowRoot?.querySelectorAll(selector).length ?? 0;
		c.search("blue", "forward");
		const onDemand = [count(".current"), count(".secondary")];
		c.toggleDemandHighlights();
		const peek = count(".secondary");
		settings.secondaryHighlightStyle = "underline";
		c.refreshSettings();
		const underline = count(".underline");
		settings.secondaryHighlightStyle = "custom";
		settings.secondaryCustomLightColor = "#ff0000";
		settings.secondaryEnforceLegibility = false;
		c.refreshSettings();
		const secondary = adapter.document.querySelector("[data-incsearch-html-overlay]")!.shadowRoot!.querySelector<HTMLElement>(".secondary")!;
		const custom = secondary.style.getPropertyValue("--fill");
		const stableIndex = c.state.activeIndex;
		c.setAllMatchesDisplayMode("off");
		c.toggleDemandHighlights();
		const off = count(".secondary");
		c.setAllMatchesDisplayMode("always");
		const always = count(".secondary");
		c.search("alpha beta", "forward");
		const wildcard = [c.state.matches.length, count(".token")];
		settings.maxGapWords = 1;
		c.refreshSettings();
		const limited = c.state.matches.length;
		settings.spaceAsWildcard = false;
		c.refreshSettings();
		const literal = c.state.matches.length;
		c.destroy();
		return { onDemand, peek, underline, custom, stableIndex, off, always, wildcard, limited, literal };
	});
	expect(result.onDemand).toEqual([1, 0]);
	expect(result.peek).toBe(1);
	expect(result.underline).toBe(1);
	expect(result.custom).toContain("255, 0, 0");
	expect(result.stableIndex).toBe(0);
	expect(result.off).toBe(0);
	expect(result.always).toBe(1);
	expect(result.wildcard).toEqual([1, 2]);
	expect(result.limited).toBe(0);
	expect(result.literal).toBe(0);
});

test("fills wildcard tokens of the current match even in low-contrast text, like Markdown", async ({ page }) => {
	await openHtmlFrame(page, '<p style="color: rgb(128, 128, 128)">Plus: Gerrymandering, and the lost lead on economics</p>');
	const result = await page.evaluate(() => {
		const frame = document.querySelector<HTMLIFrameElement>("#frame")!;
		const api = window.htmlSearchTest;
		const adapter = api.createHtmlViewAdapter({ view: { containerEl: frame.parentElement! } })!;
		const c = new api.HtmlSearchController(adapter, { ...api.DEFAULT_SETTINGS }, "forward");
		c.search("plus and economics", "forward");
		const root = adapter.document.querySelector("[data-incsearch-html-overlay]")?.shadowRoot;
		const counts = [c.state.matches.length, root?.querySelectorAll(".current").length, root?.querySelectorAll(".token").length, root?.querySelectorAll(".underline").length];
		const fills = Array.from(root?.querySelectorAll<HTMLElement>(".token") ?? [], (el) => getComputedStyle(el).backgroundColor);
		c.destroy();
		return { counts, fills };
	});
	expect(result.counts).toEqual([1, 1, 3, 0]);
	for (const fill of result.fills) expect(fill).not.toMatch(/^(transparent|rgba\(0, 0, 0, 0\))$/);
});
