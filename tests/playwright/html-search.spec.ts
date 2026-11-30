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
	await page.setContent('<div id="leaf"><iframe id="frame" sandbox="allow-same-origin" data-commons-searchable="html"></iframe></div>');
	await page.locator("#frame").evaluate((frame, srcdoc) => {
		if (!(frame instanceof HTMLIFrameElement)) throw new Error("Expected the HTML++ iframe");
		frame.srcdoc = srcdoc;
	}, `<main>${body}</main>`);
	await page.frameLocator("#frame").locator("main").waitFor();
	await page.addScriptTag({ content: bundle });
}

test("searches a sandboxed HTML++ document with native find and iframe-local highlights", async ({ page }) => {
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
		const controller = new api.HtmlSearchController(
			adapter,
			{ ...api.DEFAULT_SETTINGS, allMatchesDisplayMode: "always" },
			"forward",
		);
		controller.search("beta", "forward");
		const registry = Reflect.get(view, "CSS")?.highlights;
		const allMatches = registry?.get("incsearch-html-all-matches");
		const currentMatch = registry?.get("incsearch-html-current-match");
		const result = {
			nativeFindCalls,
			text: adapter.textIndex.text,
			selectedText: view.getSelection()?.toString() ?? "",
			matchCount: controller.state.matches.length,
			allMatchCount: allMatches?.size ?? 0,
			currentMatchCount: currentMatch?.size ?? 0,
			adoptedStyleSheets: adapter.document.adoptedStyleSheets.length,
		};
		controller.destroy();
		return {
			...result,
			highlightsCleared: !registry?.has("incsearch-html-all-matches") && !registry?.has("incsearch-html-current-match"),
			stylesCleared: adapter.document.adoptedStyleSheets.length === 0,
		};
	});

	expect(result.nativeFindCalls).toBe(1);
	expect(result.text).toBe("alpha beta beta again");
	expect(result.selectedText).toBe("beta");
	expect(result.matchCount).toBe(2);
	expect(result.allMatchCount).toBe(2);
	expect(result.currentMatchCount).toBe(1);
	expect(result.adoptedStyleSheets).toBe(1);
	expect(result.highlightsCleared).toBe(true);
	expect(result.stylesCleared).toBe(true);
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
		const result = {
			text: adapter.textIndex.text,
			matches,
			activeIndex: controller.state.activeIndex,
			selectedText: frame.contentWindow?.getSelection()?.toString() ?? "",
		};
		controller.destroy();
		return result;
	});

	expect(result.text).toBe("alpha beta alpha gamma beta");
	expect(result.matches).toEqual(["alpha beta", "alpha gamma beta"]);
	expect(result.activeIndex).toBe(1);
	expect(result.selectedText).toBe("alpha gamma beta");
});
