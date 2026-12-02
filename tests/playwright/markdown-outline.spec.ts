import { expect, test } from "@playwright/test";
import { buildSync } from "esbuild";
import path from "node:path";

const bundle = buildSync({
	stdin: {
		contents: `
			import { EditorState } from "@codemirror/state";
			import { Decoration, EditorView } from "@codemirror/view";
			import { currentMatchOutlinePlugin } from "./src/markdown-outline";
			const text = "cl" + "assification by AEMO of whether a scheduled load is either normally-on or normally-off";
			const to = text.indexOf("-on");
			const mark = Decoration.mark({ class: "incsearch-match-exact is-current" }).range(2, to);
			globalThis.markdownOutlineTest = new EditorView({
				parent: document.getElementById("editor"),
				state: EditorState.create({
					doc: text,
					extensions: [
						EditorView.lineWrapping,
						EditorView.decorations.of(Decoration.set([mark])),
						currentMatchOutlinePlugin,
					],
				}),
			});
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

test("a wrapped Markdown current match is one outline even with loose line spacing", async ({ page }, testInfo) => {
	await page.setContent(`<div id="editor" style="width:560px;height:300px;font:20px monospace;line-height:2.2;
		--incsearch-current-outline-resolved: rgb(85, 70, 208)"></div>`);
	await page.addStyleTag({ path: path.resolve("styles.css") });
	await page.addStyleTag({ content: ".cm-scroller { line-height: inherit !important; font: inherit !important; }" });
	await page.addScriptTag({ content: bundle });

	const outline = page.locator(".incsearch-md-current-outline path");
	await expect(outline).toHaveCount(1);
	await expect(outline).toHaveCSS("stroke", "rgb(85, 70, 208)");
	const result = await page.evaluate(() => {
		const marks = Array.from(document.querySelectorAll<HTMLElement>(".is-current"));
		const rects = marks.flatMap((mark) => Array.from(mark.getClientRects()));
		const path = document.querySelector(".incsearch-md-current-outline path")!;
		const box = path.getBoundingClientRect();
		return {
			subpaths: path.getAttribute("d")!.match(/M/g)?.length,
			lines: new Set(rects.map((rect) => Math.round(rect.top))).size,
			outlineStyle: getComputedStyle(marks[0]).outlineStyle,
			contains: rects.every((rect) => rect.left >= box.left && rect.right <= box.right &&
				rect.top >= box.top && rect.bottom <= box.bottom),
		};
	});
	expect(result.lines).toBe(2);
	expect(result.subpaths).toBe(1);
	expect(result.outlineStyle).toBe("none");
	expect(result.contains).toBe(true);
	await page.locator("#editor").screenshot({ path: testInfo.outputPath("markdown-outline.png") });

	// Destroying the editor removes the outline.
	await page.evaluate(() => {
		const view = (globalThis as unknown as { markdownOutlineTest: { destroy(): void } }).markdownOutlineTest;
		view.destroy();
	});
	await expect(page.locator(".incsearch-md-current-outline")).toHaveCount(0);
});
