import { expect, test } from "@playwright/test";
import { buildSync } from "esbuild";
import path from "node:path";

const bundle = buildSync({
	stdin: {
		contents: `
			import { EditorState, EditorSelection } from "@codemirror/state";
			import { EditorView } from "@codemirror/view";
			import IncrementalSearchPlugin from "./src/main";
			import { removeWidget } from "./src/widget";
			import { searchSessionField, searchHighlightPlugin } from "./src/session";
			import { DEFAULT_SETTINGS } from "./src/types";
			globalThis.activeDocument = document;
			globalThis.activeWindow = window;
			const view = new EditorView({
				parent: document.getElementById("editor"),
				state: EditorState.create({
					doc: "wrapped words ".repeat(30),
					extensions: [EditorView.lineWrapping, searchSessionField, searchHighlightPlugin],
				}),
			});
			const app = {
				workspace: { getActiveFile: () => null },
				metadataCache: { getFileCache: () => null },
			};
			const plugin = new IncrementalSearchPlugin(app, {});
			plugin.settings = { ...DEFAULT_SETTINGS, searchInterface: globalThis.searchInterface };
			plugin.saveSettings = async () => {};
			const editor = { cm: view };
			let searchBlurCount = 0;
			document.addEventListener("blur", event => {
				if (event.target?.classList?.contains("incsearch-input")) searchBlurCount++;
			}, true);
			const command = event => {
				if (event.ctrlKey && event.key === "s") {
					event.preventDefault();
					plugin.handleCommand(false, "forward", editor);
				}
			};
			window.addEventListener("keydown", command);
			// Find a real soft-wrap boundary, then leave its cursor association pending
			// until the command moves focus to the search input.
			requestAnimationFrame(() => {
				let boundary = -1;
				for (let pos = 1; pos < view.state.doc.length; pos++) {
					const before = view.coordsAtPos(pos, -1), after = view.coordsAtPos(pos, 1);
					if (before && after && before.bottom <= after.top) { boundary = pos; break; }
				}
				if (boundary < 0) throw new Error("No soft-wrap boundary in focus fixture");
				globalThis.focusTest = { view, boundary,
					prepare: () => {
						view.focus();
						view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(boundary, 1)]) });
					},
					get searchBlurCount() { return searchBlurCount; }, destroy: () => {
					window.removeEventListener("keydown", command);
					removeWidget();
					view.destroy();
				} };
			});
		`,
		resolveDir: process.cwd(),
	},
	alias: {
		obsidian: path.resolve("tests", "playwright", "search-widget-obsidian-api.ts"),
	},
	bundle: true,
	format: "iife",
	write: false,
}).outputFiles[0].text;

for (const searchInterface of ["compact", "obsidian"]) {
	test(`search retains focus after wrapped-cursor layout correction (${searchInterface})`, async ({ page }) => {
		await page.setContent(`<div id="editor" style="width:240px;font:16px monospace"></div>
			<button id="other">Other pane</button>`);
		await page.evaluate(mode => { Object.assign(globalThis, { searchInterface: mode }); }, searchInterface);
		await page.addScriptTag({ content: bundle });
		await page.waitForFunction(() => "focusTest" in globalThis);
		try {
			// Dispatch and measure in one task so the pending correction runs after
			// the shortcut has focused the input, rather than before the shortcut.
			await page.evaluate(() => {
				const { view, prepare } = (globalThis as unknown as {
					focusTest: { view: import("@codemirror/view").EditorView; prepare(): void };
				}).focusTest;
				prepare();
				if (view.state.selection.main.assoc !== 1) throw new Error("Missing cursor association in focus fixture");
				view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", {
					key: "s", ctrlKey: true, bubbles: true, cancelable: true,
				}));
				view.coordsAtPos(0);
			});
			const input = page.locator(".incsearch-input");
			await page.waitForTimeout(350);
			expect(await page.evaluate(() => (globalThis as unknown as {
				focusTest: { searchBlurCount: number };
			}).focusTest.searchBlurCount)).toBe(0);
			await expect(input).toBeFocused();
			await input.fill("words");
			await expect(input).toHaveValue("words");
			await expect(input).toBeFocused();
			await page.locator("#other").click();
			await expect(page.locator(".incsearch-widget")).toHaveCount(0);
			await expect(page.locator("#other")).toBeFocused();
		} finally {
			await page.evaluate(() => {
				(globalThis as unknown as { focusTest: { destroy(): void } }).focusTest.destroy();
			});
		}
	});
}
