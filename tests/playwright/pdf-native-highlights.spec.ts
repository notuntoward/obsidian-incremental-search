import { expect, test } from "@playwright/test";
import { buildSync } from "esbuild";
import path from "node:path";

test("native PDF highlights match markdown current and secondary styling", async ({ page }) => {
	await page.setContent(`
		<style>
			:root {
				--interactive-accent: #705dcf;
				--incsearch-current-outline-resolved: #705dcf;
			}
			.textLayer .highlight {
				--highlight-bg-color: rgb(230 180 0);
				--highlight-selected-bg-color: rgb(61 43 151);
				background-color: var(--highlight-bg-color);
				border-radius: 4px;
			}
			.textLayer .highlight.selected {
				background-color: var(--highlight-selected-bg-color);
			}
		</style>
		<div class="incsearch-active-pdf">
			<div class="textLayer">
				<span id="pdf-secondary" class="highlight appended">secondary</span>
				<span id="pdf-current" class="highlight selected appended">current</span>
			</div>
		</div>
		<span id="markdown-secondary" class="incsearch-match-exact">secondary</span>
		<span id="markdown-current" class="incsearch-match-exact is-current">current</span>
	`);
	await page.addStyleTag({ path: path.resolve("styles.css") });

	const styles = await page.evaluate(() => {
		const read = (id: string) => {
			const style = getComputedStyle(document.getElementById(id)!);
			return {
				backgroundColor: style.backgroundColor,
				boxShadow: style.boxShadow,
				outlineColor: style.outlineColor,
				outlineStyle: style.outlineStyle,
				outlineWidth: style.outlineWidth,
			};
		};
		return {
			pdfSecondary: read("pdf-secondary"),
			pdfCurrent: read("pdf-current"),
			markdownSecondary: read("markdown-secondary"),
			markdownCurrent: read("markdown-current"),
		};
	});

	expect(styles.pdfSecondary.backgroundColor).toBe(styles.markdownSecondary.backgroundColor);
	expect(styles.pdfSecondary.boxShadow).toBe(styles.markdownSecondary.boxShadow);
	expect(styles.pdfCurrent.backgroundColor).toBe(styles.markdownCurrent.backgroundColor);
	expect(styles.pdfCurrent.outlineColor).toBe(styles.markdownCurrent.outlineColor);
	expect(styles.pdfCurrent.outlineStyle).toBe(styles.markdownCurrent.outlineStyle);
	expect(styles.pdfCurrent.outlineWidth).toBe(styles.markdownCurrent.outlineWidth);
	expect(styles.pdfCurrent.boxShadow).toBe("none");
});

test("PDF matches keep white-page contrast in dark theme", async ({ page }) => {
	await page.setContent(`
		<style>
			:root {
				--interactive-accent: #b9a5ff;
				--incsearch-current-outline-resolved: #b9a5ff;
			}
		</style>
		<body class="theme-dark">
			<span id="markdown-secondary" class="incsearch-match-exact">markdown secondary</span>
			<span id="markdown-current" class="incsearch-match-exact is-current">markdown current</span>
			<div id="pdf" class="incsearch-active-pdf">
				<mark id="pdf-secondary" class="incsearch-pdf-secondary">pdf secondary</mark>
				<div class="textLayer">
					<span id="pdf-current" class="highlight selected">pdf current</span>
				</div>
			</div>
		</body>
	`);
	await page.addStyleTag({ path: path.resolve("styles.css") });
	await page.evaluate(() => {
		const pdf = document.getElementById("pdf")!;
		pdf.style.setProperty("--incsearch-secondary-fill", "rgba(112, 93, 207, 0.22)");
		pdf.style.setProperty("--incsearch-secondary-edge", "rgba(112, 93, 207, 0.50)");
		pdf.style.setProperty("--incsearch-current-outline-resolved", "#2e3338");
	});

	const styles = await page.evaluate(() => {
		const read = (id: string) => {
			const style = getComputedStyle(document.getElementById(id)!);
			return { backgroundColor: style.backgroundColor, outlineColor: style.outlineColor };
		};
		return {
			markdownSecondary: read("markdown-secondary"),
			markdownCurrent: read("markdown-current"),
			pdfSecondary: read("pdf-secondary"),
			pdfCurrent: read("pdf-current"),
		};
	});

	expect(styles.markdownSecondary.backgroundColor).toBe("rgba(185, 165, 255, 0.38)");
	expect(styles.markdownCurrent.outlineColor).toBe("rgb(185, 165, 255)");

	expect(styles.pdfSecondary.backgroundColor).toBe("rgba(112, 93, 207, 0.22)");
	expect(styles.pdfCurrent.outlineColor).toBe("rgb(46, 51, 56)");
});

test("native wildcard token highlight uses markdown secondary fill", async ({ page }) => {
	await page.setContent(`
		<style>:root { --incsearch-secondary-fill: rgba(112, 93, 207, 0.22); }</style>
		<span id="text">plugin gap</span>
	`);
	await page.addStyleTag({ path: path.resolve("styles.css") });
	await page.evaluate(() => {
		const highlights = CSS.highlights as unknown as Map<string, Highlight>;
		const text = document.getElementById("text")!.firstChild!;
		const range = document.createRange();
		range.setStart(text, 0);
		range.setEnd(text, 6);
		highlights.set("incsearch-pdf-current-token", new Highlight(range));
	});

	expect(await page.evaluate(() =>
		(CSS.highlights as unknown as Map<string, Highlight>).has("incsearch-pdf-current-token")
	)).toBe(true);
	expect(await page.locator("#text").evaluate((el) => el.childNodes.length)).toBe(1);
});

test("on-demand mode hides only native PDF secondary matches", async ({ page }) => {
	await page.setContent(`
		<div class="incsearch-active-pdf incsearch-pdf-hide-other-matches">
			<div class="textLayer">
				<span id="secondary" class="highlight appended">secondary</span>
				<span id="current" class="highlight selected appended">current</span>
			</div>
		</div>
	`);
	await page.addStyleTag({ path: path.resolve("styles.css") });

	await expect(page.locator("#secondary")).toHaveCSS("opacity", "0");
	await expect(page.locator("#current")).toHaveCSS("opacity", "1");
});

test("merged PDF outline replaces fragment outlines and keeps secondary overlay styling", async ({ page }) => {
	await page.setContent(`
		<div id="pdf" class="incsearch-active-pdf">
			<div class="textLayer">
				<span id="fragment" class="highlight selected incsearch-pdf-outlined">fi</span>
				<svg id="current" class="incsearch-pdf-current-outline"><path d="M0 0 L10 0 L10 10 Z"></path></svg>
				<div id="secondary" class="incsearch-pdf-fragment-overlay is-secondary"></div>
			</div>
		</div>
	`);
	await page.addStyleTag({ path: path.resolve("styles.css") });
	await page.locator("#pdf").evaluate((el) => {
		el.style.setProperty("--incsearch-secondary-fill", "rgba(112, 93, 207, 0.22)");
		el.style.setProperty("--incsearch-current-outline-resolved", "rgb(112, 93, 207)");
	});

	await expect(page.locator("#fragment")).toHaveCSS("outline-style", "none");
	await expect(page.locator("#current path")).toHaveCSS("stroke", "rgb(112, 93, 207)");
	await expect(page.locator("#current path")).toHaveCSS("fill", "none");
	await expect(page.locator("#secondary")).toHaveCSS("background-color", "rgba(112, 93, 207, 0.22)");
	await page.locator("#pdf").evaluate((el) => el.classList.add("incsearch-pdf-hide-other-matches"));
	await expect(page.locator("#secondary")).toHaveCSS("opacity", "0");
	await expect(page.locator("#current")).toHaveCSS("opacity", "1");
});

test("overlapping PDF.js ligature fragments render as one shape per match", async ({ page }) => {
	const bundle = buildSync({
		entryPoints: ["src/pdf/pdf-match-controller.ts"],
		bundle: true,
		format: "iife",
		globalName: "IncSearch",
		platform: "browser",
		external: ["obsidian"],
		write: false,
	}).outputFiles[0].text;
	await page.setContent(`
		<div id="pdf" class="incsearch-active-pdf">
			<div class="page" style="position:relative;width:500px;height:300px;--total-scale-factor:3">
				<div class="textLayer">
					<span style="left:100px;top:50px;--font-height:9px;font-family:sans-serif"><span class="highlight begin selected appended">signi</span></span>
					<span class="highlight middle selected" style="left:150px;top:53px;--font-height:9px;font-family:monospace">ﬁ</span>
					<span style="left:160px;top:50px;--font-height:9px;font-family:sans-serif"><span class="highlight end selected appended">cance</span></span>
					<span style="left:100px;top:120px;--font-height:9px;font-family:sans-serif"><span class="highlight begin appended">signi</span></span>
					<span class="highlight middle" style="left:150px;top:123px;--font-height:9px;font-family:monospace">ﬁ</span>
					<span style="left:160px;top:120px;--font-height:9px;font-family:sans-serif"><span class="highlight end appended">cance</span></span>
				</div>
			</div>
		</div>
	`);
	await page.addStyleTag({ path: path.resolve("node_modules/pdfjs-dist/legacy/web/pdf_viewer.css") });
	await page.addStyleTag({ path: path.resolve("styles.css") });
	await page.addScriptTag({ content: `var require = () => ({});\n${bundle}` });
	await page.evaluate(() => {
		const api = window as Window & {
			IncSearch?: { decorateNativeSelectedHighlightFragments(container: HTMLElement, query: string): void };
		};
		if (!api.IncSearch) throw new Error("Missing browser test controller");
		api.IncSearch.decorateNativeSelectedHighlightFragments(document.getElementById("pdf")!, "significance");
	});

	await expect(page.locator(".incsearch-pdf-current-outline")).toHaveCount(1);
	await expect(page.locator(".incsearch-pdf-current-outline path")).toHaveAttribute("d", /^M[^M]+Z$/);
	await expect(page.locator(".incsearch-pdf-outlined")).toHaveCount(3);
	await expect(page.locator(".incsearch-pdf-fragment-overlay.is-secondary")).toHaveCount(1);
	await expect(page.locator(".incsearch-pdf-fragment-covered")).toHaveCount(3);
	const geometry = await page.evaluate(() =>
		Array.from(document.querySelectorAll<Element>(".incsearch-pdf-fragment-overlay, .incsearch-pdf-current-outline path"), (overlay) => {
			const box = overlay.getBoundingClientRect();
			const selected = overlay.tagName.toLowerCase() === "path";
			const fragments = Array.from(document.querySelectorAll<HTMLElement>(".textLayer .highlight"))
				.filter((fragment) => fragment.classList.contains("selected") === selected);
			return fragments.every((fragment) => {
				const rect = fragment.getBoundingClientRect();
				return box.left <= rect.left + 0.1 && box.right >= rect.right - 0.1 &&
					box.top <= rect.top + 0.1 && box.bottom >= rect.bottom - 0.1;
			});
		})
	);
	expect(geometry).toEqual([true, true]);

	await page.locator("#pdf").evaluate((el) => el.classList.add("incsearch-secondary-style-underline"));
	await page.evaluate(() => {
		const api = window as Window & {
			IncSearch?: { decorateNativeSelectedHighlightFragments(container: HTMLElement, query: string): void };
		};
		if (!api.IncSearch) throw new Error("Missing browser test controller");
		api.IncSearch.decorateNativeSelectedHighlightFragments(document.getElementById("pdf")!, "significance");
	});
	await expect(page.locator(".incsearch-pdf-current-outline")).toHaveCount(1);
	await expect(page.locator(".incsearch-pdf-fragment-overlay.is-secondary")).toHaveCount(0);

	await page.locator(".textLayer").evaluate((el: HTMLElement) => { el.style.transform = "rotate(10deg)"; });
	await page.evaluate(() => {
		const api = window as Window & {
			IncSearch?: { decorateNativeSelectedHighlightFragments(container: HTMLElement, query: string): void };
		};
		if (!api.IncSearch) throw new Error("Missing browser test controller");
		api.IncSearch.decorateNativeSelectedHighlightFragments(document.getElementById("pdf")!, "significance");
	});
	await expect(page.locator(".incsearch-pdf-fragment-overlay, .incsearch-pdf-current-outline")).toHaveCount(0);
	await expect(page.locator(".incsearch-pdf-fragment-covered, .incsearch-pdf-outlined")).toHaveCount(0);
});

test("legibility fallback underlines other matches but keeps current-match word fills in Markdown and PDF", async ({ page }) => {
	await page.setContent(`
		<style>:root { --incsearch-secondary-fill: transparent; --incsearch-secondary-edge: rgb(112, 93, 207); --incsearch-token-fill: rgba(112, 93, 207, 0.2); --incsearch-pdf-token-fill: rgba(112, 93, 207, 0.2); }</style>
		<div id="md" class="incsearch-secondary-style-underline">
			<span id="md-other" class="incsearch-match-exact">other</span>
			<span id="md-other-word" class="incsearch-match-wildcard-word">word</span>
			<span class="incsearch-match-wildcard-span is-current"><span id="md-token" class="incsearch-match-wildcard-word is-current-token">token</span></span>
		</div>
		<div id="pdf" class="incsearch-active-pdf incsearch-secondary-style-underline">
			<div class="textLayer"><span id="pdf-other" class="highlight">other</span><span id="pdf-token">token</span></div>
		</div>
	`);
	await page.addStyleTag({ path: path.resolve("styles.css") });
	const read = () => page.evaluate(() => {
		const text = document.getElementById("pdf-token")!.firstChild!;
		const range = document.createRange();
		range.selectNodeContents(text);
		(CSS.highlights as unknown as Map<string, Highlight>).set("incsearch-pdf-current-token", new Highlight(range));
		const style = (id: string, pseudo?: string) => getComputedStyle(document.getElementById(id)!, pseudo);
		return {
			mdOther: style("md-other").textDecorationLine,
			mdOtherWord: style("md-other-word").textDecorationLine,
			mdToken: [style("md-token").backgroundColor, style("md-token").textDecorationLine],
			pdfOther: style("pdf-other").textDecorationLine,
			pdfToken: [style("pdf-token", "::highlight(incsearch-pdf-current-token)").backgroundColor, style("pdf-token", "::highlight(incsearch-pdf-current-token)").textDecorationLine],
		};
	});
	expect(await read()).toEqual({
		mdOther: "underline",
		mdOtherWord: "underline",
		mdToken: ["rgba(112, 93, 207, 0.2)", "none"],
		pdfOther: "underline",
		pdfToken: ["rgba(112, 93, 207, 0.2)", "none"],
	});

	// An explicit underline style also removes the word fills, so they are underlined.
	await page.evaluate(() => {
		for (const id of ["md", "pdf"]) document.getElementById(id)!.classList.add("incsearch-token-style-underline");
	});
	const underlined = await read();
	expect(underlined.mdToken[1]).toBe("underline");
	expect(underlined.pdfToken[1]).toBe("underline");
});
