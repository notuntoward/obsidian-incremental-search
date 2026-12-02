import { describe, it, expect, beforeEach, vi } from "vitest";
import {
	PdfMatchController,
	processPdfQuery,
	findPdfWildcardMatches,
	deduplicateRepeatedPdfMatches,
	decorateNativeSelectedHighlightFragments,
} from "../src/pdf/pdf-match-controller";
import { findWildcardMatches } from "../src/engine";
import { PdfViewAdapter } from "../src/pdf/pdf-view-adapter";
import { DEFAULT_SETTINGS } from "../src/types";
import * as colors from "../src/utils/colors";
import { findDisjointTextOffsets, normalizedDisjointOffsets, PdfTextItem } from "../src/pdf/text-geometry";

describe("processPdfQuery (Space-as-wildcard for PDF)", () => {
	it("treats single space as multi-token wildcard words (phraseSearch: false)", () => {
		const res = processPdfQuery("quick fox dog", true);
		expect(res.phraseSearch).toBe(false);
		expect(res.processedQuery).toBe("quick fox dog");
	});

	it("treats 2 spaces as exactly 1 literal space (phraseSearch: true)", () => {
		const res = processPdfQuery("the  KAN", true);
		expect(res.phraseSearch).toBe(true);
		expect(res.processedQuery).toBe("the KAN");
	});

	it("treats 3 spaces as exactly 2 literal spaces (phraseSearch: true)", () => {
		const res = processPdfQuery("the   KAN", true);
		expect(res.phraseSearch).toBe(true);
		expect(res.processedQuery).toBe("the  KAN");
	});

	it("always uses phraseSearch: true when spaceAsWildcard is disabled", () => {
		const res = processPdfQuery("quick fox dog", false);
		expect(res.phraseSearch).toBe(true);
		expect(res.processedQuery).toBe("quick fox dog");
	});
});

describe("deduplicateRepeatedPdfMatches", () => {
	const rawMatches = (content: string, query: string) =>
		[...content.matchAll(new RegExp(query, "g"))].map((m) => ({
			index: m.index!,
			length: m[0].length,
		}));

	it("collapses a text run printed twice by faux-bold content streams", () => {
		const content =
			"11-12-2002\nThe CIECAM02 color appearance modelThe CIECAM02 color appearance model\nNathan Moroney";
		const matches = rawMatches(content, "CIECAM02");
		expect(matches).toHaveLength(2);

		const deduped = deduplicateRepeatedPdfMatches(content, matches);
		expect(deduped).toHaveLength(1);
		expect(deduped![0].index).toBe(matches[0].index);
	});

	it("collapses every query hit inside a duplicated run", () => {
		const content = "Recommended CitationRecommended Citation\nMoroney";
		const matches = rawMatches(content, "Citation");
		expect(matches).toHaveLength(2);
		expect(deduplicateRepeatedPdfMatches(content, matches)).toHaveLength(1);
	});

	it("collapses duplicates separated by a hard line break", () => {
		const content = "alpha\nCIECAM02 body\nCIECAM02 body\nomega";
		const matches = rawMatches(content, "CIECAM02");
		expect(matches).toHaveLength(2);
		expect(deduplicateRepeatedPdfMatches(content, matches)).toHaveLength(1);
	});

	it("preserves whitespace-separated word repetition in ordinary prose", () => {
		for (const content of [
			"I believe that that was what happened",
			"the review was very very thorough",
			"had he had had the chance",
		]) {
			const matches = rawMatches(content, "\\b(?:that|very|had)\\b");
			expect(matches.length).toBeGreaterThan(1);
			expect(deduplicateRepeatedPdfMatches(content, matches)).toHaveLength(matches.length);
		}
	});

	it("keeps genuine later occurrences while dropping only the duplicate", () => {
		const content = "See CIECAM02 hereThe CIECAM02 color modelThe CIECAM02 color model and CIECAM02 again";
		const matches = rawMatches(content, "CIECAM02");
		expect(matches).toHaveLength(4);
		const deduped = deduplicateRepeatedPdfMatches(content, matches);
		expect(deduped).toHaveLength(3);
		expect(deduped![0].index).toBe(matches[0].index);
		expect(deduped![2].index).toBe(matches[3].index);
	});

	it("passes through undefined or single-match results", () => {
		expect(deduplicateRepeatedPdfMatches("anything", undefined)).toBeUndefined();
		const single = [{ index: 3, length: 4 }];
		expect(deduplicateRepeatedPdfMatches("anything", single)).toBe(single);
	});

	it("fully collapses a run printed three or more times", () => {
		const content = "Header\nMyndex ResearchMyndex ResearchMyndex Research\nFooter";
		const matches = rawMatches(content, "Myndex Research");
		expect(matches).toHaveLength(3);
		expect(deduplicateRepeatedPdfMatches(content, matches)).toHaveLength(1);
	});

	it("preserves short, incidentally glued matches that are not re-printed runs", () => {
		// Two adjacent table cells both containing "100" with no separator between
		// them must not be mistaken for a duplicated text run.
		const content = "Total: 100100 units";
		const matches = rawMatches(content, "100");
		expect(matches).toHaveLength(2);
		expect(deduplicateRepeatedPdfMatches(content, matches)).toHaveLength(2);
	});
});

// PDF.js normalizes every end-of-line marker to a single space before handing page
// text to findController.match(), so the page arrives as one unbroken string with no
// line structure left to anchor to (paragraph breaks are not preserved either).
// Unbounded, findWildcardMatches() is free to pair the first occurrence of the
// leading token anywhere on the page with the last occurrence of the trailing token,
// producing a match that runs from near the first character of the page to near the
// last one (e.g. an unquoted "d factor" spanning from an early "d" to a late
// "factor"). Commit 63a8e48 "Fix native PDF wildcard search and navigation" added
// the guard exercised below: each flexible gap is bounded, so unrelated paragraphs
// are not swallowed while incremental prefix matching such as "modalit" ->
// "modalities" still works. The guard is about gap size, not about confining a match
// to one visual line: a match may legitimately span several visual lines as long as
// each gap stays within the bound. Non-greedy tightening comes from the shared
// Layer 1 kernel, so PDF and Markdown match identically.
describe("findPdfWildcardMatches", () => {
	it("keeps incremental prefix matching such as 'modalit' matching 'modalities'", () => {
		const pageContent = "PEDro criteria apply across intervention modalities.";

		const matches = findPdfWildcardMatches(pageContent, "intervention modalit", false);

		expect(matches).toHaveLength(1);
		expect(pageContent.slice(matches[0].from, matches[0].to)).toBe(
			"intervention modalit"
		);
	});

	it("uses the word limit rather than the old character limit", () => {
		const longWord = `intervention ${"x".repeat(300)} modalities`;
		expect(findPdfWildcardMatches(longWord, "intervention modalit", false)).toHaveLength(1);
		const longGap = `intervention ${"word ".repeat(21)} modalities`;
		expect(findPdfWildcardMatches(longGap, "intervention modalit", false)).toHaveLength(0);
		expect(findPdfWildcardMatches(longGap, "intervention modalit", false, [], 21)).toHaveLength(1);
	});

	it("skips distant first tokens after PDF.js removes visual line boundaries", () => {
		const pageContent = [
			"contributors to heterogeneity, particularly caloric restriction",
			"populations. To address this, primary analyses were conducted",
			"x".repeat(300),
			"compensatory behaviors to better understand long-term relevance",
		].join(" ");

		const matches = findPdfWildcardMatches(pageContent, "to better", false);

		expect(matches).toHaveLength(1);
		const matchedText = pageContent.slice(matches[0].from, matches[0].to);
		expect(matchedText).toBe("to better");
	});
});

describe("PDF wildcard geometry", () => {
	const item = (str: string, x: number, y: number, height = 10): PdfTextItem => ({
		str, transform: [height, 0, 0, height, x, y], width: str.length * 5, height,
	});

	it("splits the caption-to-header jump before matching, without losing a later match", () => {
		const items = [
			item("Figure 1. caption ", 50, 95),
			item("HEADER 1000 2025 ", 520, 738),
			item("Figure 2", 50, 720),
		];
		const text = items.map((part) => part.str).join("");
		const offsets = findDisjointTextOffsets(items);
		const boundaries = normalizedDisjointOffsets(text, offsets, [new Uint32Array([0, text.length]), new Int32Array([0, 0])]);
		expect(boundaries).not.toBeNull();
		expect(findPdfWildcardMatches(text, "figure 2", false, boundaries!).map((match) =>
			text.slice(match.from, match.to)
		)).toEqual(["Figure 2"]);
	});

	it("keeps normal line wraps and the 20-line-height boundary", () => {
		const items = [item("risk", 500, 400), item(" of bias", 50, 387), item(" next", 50, 187)];
		expect(findDisjointTextOffsets(items)).toEqual([]);
		const text = items.map((part) => part.str).join("");
		expect(findPdfWildcardMatches(text, "risk bias", false).map((match) =>
			text.slice(match.from, match.to)
		)).toEqual(["risk of bias"]);
	});

	it("preserves established column transitions but not isolated headers", () => {
		const items = [
			item("left one ", 50, 120), item("left two ", 50, 110), item("left end ", 50, 100),
			item("right start ", 320, 700), item("right two ", 320, 690), item("right three ", 320, 680),
		];
		const offsets = findDisjointTextOffsets(items);
		expect(offsets).toEqual([]);
	});

	it("measures rotated text across lines, not along its baseline", () => {
		const rotated = (str: string, x: number, y: number): PdfTextItem => ({
			str, transform: [0, -10, 10, 0, x, y], width: 20, height: 10,
		});
		const items = [rotated("risk ", 500, 700), rotated("of bias ", 500, 300), rotated("header", 250, 300)];
		expect(findDisjointTextOffsets(items)).toEqual(["risk of bias ".length]);
	});

	it("maps PDF.js normalization offsets and declines an unknown mapping", () => {
		const text = "a fi b";
		expect(normalizedDisjointOffsets(text, [3], [[0, 0], [3, -1], [6, -1]])).toEqual([4]);
		expect(normalizedDisjointOffsets(text, [2], undefined)).toBeNull();
	});
});

describe("Bug 2: unquoted space-as-wildcard must use the markdown matching kernel", () => {
	// Page 2 of Moroney02ciecam02ColorAppearance.pdf, "Data Sets" section, flattened
	// the way PDF.js hands page text to findController.match(): every end-of-line
	// marker has been normalized to a single space. This is the exact text behind
	// Screenshot 2B, where an unquoted "d factor" produced a 4-line mangled envelope
	// from "color appearance experiments..." down to "D factor".
	const dataSetsPage2 = [
		"collection of color appearance experiments. The",
		"corresponding color data sets9,10 were used for the",
		"optimization of the chromatic adaptation transform and the",
		"D factor. The LUTCHI color appearance data11,12 was the",
	].join(" ");

	it("tightens \"d factor\" to the nearest 'd' instead of drawing the 4-line envelope", () => {
		const matches = findPdfWildcardMatches(dataSetsPage2, "d factor", false);

		expect(matches).toHaveLength(1);
		expect(dataSetsPage2.slice(matches[0].from, matches[0].to).toLowerCase()).toBe(
			"d factor"
		);
	});

	it("returns exactly the ranges the markdown kernel returns for the same page text", () => {
		const expected = findWildcardMatches(dataSetsPage2, "d factor", 0, false).map((m) => ({
			from: m.from,
			to: m.to,
		}));
		const actual = findPdfWildcardMatches(dataSetsPage2, "d factor", false).map((m) => ({
			from: m.from,
			to: m.to,
		}));

		expect(actual).toEqual(expected);
	});

	it("tightens every 'factor' occurrence to its nearest preceding 'd'", () => {
		const page = "color data sets and the D factor plus a degree of D factor";

		const matches = findPdfWildcardMatches(page, "d factor", false);

		expect(matches.map((m) => page.slice(m.from, m.to).toLowerCase())).toEqual([
			"d factor",
			"d factor",
		]);
	});

	it("lets a wildcard match span visual line breaks, exactly like markdown", () => {
		const page = "the model is defined\nin terms of degree\nfactors are important";

		const matches = findPdfWildcardMatches(page, "d factor", false);

		expect(matches).toHaveLength(1);
		expect(page.slice(matches[0].from, matches[0].to)).toContain("\n");
	});
});

describe("decorateNativeSelectedHighlightFragments", () => {
	it("unifies adjacent ligature fragments for current and secondary matches without joining separate matches", () => {
		const container = document.createElement("div");
		container.innerHTML = `<div class="textLayer">
			<span id="a" class="highlight begin selected">signi</span>
			<span id="b" class="highlight middle selected">ﬁ</span>
			<span id="c" class="highlight end selected">cance</span>
			<span id="d" class="highlight begin">signi</span>
			<span id="e" class="highlight middle">ﬁ</span>
			<span id="f" class="highlight end">cance</span>
			<span id="other" class="highlight">other</span>
		</div>`;
		const layer = container.querySelector<HTMLElement>(".textLayer")!;
		Object.defineProperties(layer, {
			offsetWidth: { value: 500 },
			offsetHeight: { value: 300 },
		});
		layer.getBoundingClientRect = () => ({
			left: 10, top: 20, right: 1010, bottom: 620, width: 1000, height: 600,
		} as DOMRect);
		const bounds = [
			[100, 160, 100, 132], [158, 175, 103, 132], [170, 230, 100, 132],
			[100, 160, 200, 232], [158, 175, 203, 232], [170, 230, 200, 232],
			[231, 270, 200, 232],
		];
		const fragments = Array.from(layer.querySelectorAll<HTMLElement>(".highlight"));
		fragments.forEach((fragment, i) => {
			const [left, right, top, bottom] = bounds[i];
			fragment.getBoundingClientRect = () => ({
				left, right, top, bottom, width: right - left, height: bottom - top,
			} as DOMRect);
		});

		decorateNativeSelectedHighlightFragments(container, "significance");

		const overlays = layer.querySelectorAll<HTMLElement>(".incsearch-pdf-fragment-overlay");
		expect(overlays).toHaveLength(1);
		expect(overlays[0].classList.contains("is-secondary")).toBe(true);
		expect(overlays[0].style.cssText).toContain("left: 45px");
		expect(overlays[0].style.cssText).toContain("top: 90px");
		const outline = layer.querySelectorAll<SVGElement>(".incsearch-pdf-current-outline");
		expect(outline).toHaveLength(1);
		// One row in layer coordinates: (98.5..231.5, 98.5..133.5) client px at scale 2.
		expect(outline[0].querySelector("path")?.getAttribute("d")).toMatch(/^M\S+ 39\.25 .*Q44\.25 39\.25 /);
		expect(fragments.slice(0, 3).every((el) => el.classList.contains("incsearch-pdf-outlined"))).toBe(true);
		expect(fragments.slice(3, 6).every((el) => el.classList.contains("incsearch-pdf-fragment-covered"))).toBe(true);
		expect(fragments[6].classList.contains("incsearch-pdf-fragment-covered")).toBe(false);
		decorateNativeSelectedHighlightFragments(container, "significance");
		expect(layer.querySelectorAll(".incsearch-pdf-fragment-overlay")).toHaveLength(1);
		expect(layer.querySelectorAll(".incsearch-pdf-current-outline")).toHaveLength(1);
	});

	it("keeps line-wrapped fragments and unrelated nearby matches separate", () => {
		const container = document.createElement("div");
		container.innerHTML = `<div class="textLayer">
			<span class="highlight begin">first</span><span class="highlight end">second</span>
			<span class="highlight begin">third</span><span class="highlight end">fourth</span>
		</div>`;
		const layer = container.querySelector<HTMLElement>(".textLayer")!;
		Object.defineProperties(layer, {
			offsetWidth: { value: 500 },
			offsetHeight: { value: 300 },
		});
		layer.getBoundingClientRect = () => ({
			left: 0, top: 0, right: 500, bottom: 300, width: 500, height: 300,
		} as DOMRect);
		const bounds = [[100, 150, 10, 30], [10, 60, 35, 55], [61, 110, 35, 55], [300, 350, 35, 55]];
		layer.querySelectorAll<HTMLElement>(".highlight").forEach((fragment, i) => {
			const [left, right, top, bottom] = bounds[i];
			fragment.getBoundingClientRect = () => ({
				left, right, top, bottom, width: right - left, height: bottom - top,
			} as DOMRect);
		});

		decorateNativeSelectedHighlightFragments(container);

		expect(layer.querySelectorAll(".incsearch-pdf-fragment-overlay")).toHaveLength(0);
		expect(layer.querySelectorAll(".incsearch-pdf-fragment-covered")).toHaveLength(0);
	});

	const outlinedLayer = (html: string, bounds: number[][]) => {
		const container = document.createElement("div");
		container.innerHTML = `<div class="textLayer">${html}</div>`;
		const layer = container.querySelector<HTMLElement>(".textLayer")!;
		Object.defineProperties(layer, { offsetWidth: { value: 1000 }, offsetHeight: { value: 1000 } });
		layer.getBoundingClientRect = () => ({
			left: 0, top: 0, right: 1000, bottom: 1000, width: 1000, height: 1000,
		} as DOMRect);
		layer.querySelectorAll<HTMLElement>(".highlight").forEach((fragment, i) => {
			const [left, right, top, bottom] = bounds[i];
			fragment.getBoundingClientRect = () => ({
				left, right, top, bottom, width: right - left, height: bottom - top,
			} as DOMRect);
		});
		decorateNativeSelectedHighlightFragments(container);
		const paths = Array.from(layer.querySelectorAll(".incsearch-pdf-current-outline path"), (path) => path.getAttribute("d") ?? "");
		return { layer, paths, subpaths: paths.join(" ").match(/M/g)?.length ?? 0 };
	};

	it("outlines word-separated fragments and a wrapped next line as one shape", () => {
		const { layer, paths, subpaths } = outlinedLayer(`
			<span class="highlight begin selected"></span>
			<span class="highlight middle selected"></span>
			<span class="highlight end selected"></span>`,
		[[10, 50, 10, 30], [60, 100, 10, 30], [10, 60, 35, 55]]);
		expect(paths).toHaveLength(1);
		expect(subpaths).toBe(1);
		expect(layer.querySelectorAll(".incsearch-pdf-outlined")).toHaveLength(3);
	});

	it("highlights wildcard query tokens inside native selected fragments", () => {
		const container = document.createElement("div");
		container.innerHTML = `<div class="textLayer">
			<span class="highlight begin selected">plugin has </span>
			<span class="highlight end selected">something like isearch and more</span>
		</div>`;
		const originalText = container.textContent;
		const originalChildCounts = Array.from(
			container.querySelectorAll(".highlight"),
			(fragment) => fragment.childNodes.length
		);
		const registeredRanges: Range[][] = [];
		const setHighlight = vi.fn();
		Object.defineProperty(window, "CSS", {
			configurable: true,
			value: { highlights: { delete: vi.fn(), set: setHighlight } },
		});
		Object.defineProperty(window, "Highlight", {
			configurable: true,
			value: class {
				constructor(...ranges: Range[]) {
					registeredRanges.push(ranges);
				}
			},
		});

		decorateNativeSelectedHighlightFragments(
			container,
			"plugin some like isearch an"
		);

		expect(container.textContent).toBe(originalText);
		expect(
			Array.from(container.querySelectorAll(".highlight"), (fragment) => fragment.childNodes.length)
		).toEqual(originalChildCounts);
		expect(registeredRanges).toHaveLength(1);
		expect(registeredRanges[0].map((range) => range.toString())).toEqual([
			"plugin",
			"some",
			"like",
			"isearch",
			"an",
		]);
		expect(setHighlight).toHaveBeenCalledWith(
			"incsearch-pdf-current-token",
			expect.anything()
		);
	});

	it("walks PDF highlight fragments in their pop-out owner document", () => {
		const popoutDocument = document.implementation.createHTMLDocument();
		const container = popoutDocument.createElement("div");
		container.innerHTML = `<div class="textLayer">
			<span class="highlight begin selected">plugin </span>
			<span class="highlight end selected">some</span>
		</div>`;
		const createTreeWalker = vi.spyOn(popoutDocument, "createTreeWalker");
		const setHighlight = vi.fn();
		const deleteHighlight = vi.fn();
		const registeredRanges: Range[][] = [];
		Object.defineProperty(popoutDocument, "defaultView", {
			configurable: true,
			value: {
				NodeFilter: window.NodeFilter,
				CSS: { highlights: { delete: deleteHighlight, set: setHighlight } },
				Highlight: class {
					constructor(...ranges: Range[]) {
						registeredRanges.push(ranges);
					}
				},
			},
		});

		decorateNativeSelectedHighlightFragments(container, "plugin some");

		expect(createTreeWalker).toHaveBeenCalledTimes(2);
		expect(createTreeWalker.mock.calls.every(([root]) => root.ownerDocument === popoutDocument)).toBe(true);
		expect(deleteHighlight).toHaveBeenCalledWith("incsearch-pdf-current-token");
		expect(registeredRanges).toHaveLength(1);
		expect(registeredRanges[0].map((range) => range.toString())).toEqual(["plugin", "some"]);
	});

	it("does not add wildcard token spans for literal double-space queries", () => {
		const container = document.createElement("div");
		container.innerHTML = `<div class="textLayer">
			<span class="highlight selected">and meta</span>
		</div>`;

		decorateNativeSelectedHighlightFragments(container, "and  meta");

		expect(container.querySelector(".highlight")?.textContent).toBe("and meta");
	});

	it("merges overlapping wrapped lines but keeps a non-overlapping wrap separate", () => {
		const overlapping = outlinedLayer(`
			<span class="highlight begin selected">plugin</span>
			<span class="highlight end selected"> something and</span>`,
		[[640, 780, 100, 125], [65, 650, 127, 152]]);
		expect(overlapping.subpaths).toBe(1);
		const disjoint = outlinedLayer(`
			<span class="highlight begin selected">plugin</span>
			<span class="highlight end selected"> and</span>`,
		[[640, 780, 100, 125], [65, 300, 127, 152]]);
		expect(disjoint.paths).toHaveLength(1);
		expect(disjoint.subpaths).toBe(2);
	});

	it("fills found wildcard tokens and the visible prefix of a cut-off final token", () => {
		const container = document.createElement("div");
		container.innerHTML = `<div class="textLayer">
			<span class="highlight begin selected">the two</span>
			<span class="highlight end selected">total MW availa</span>
		</div>`;
		const registeredRanges: Range[][] = [];
		Object.defineProperty(window, "CSS", {
			configurable: true,
			value: { highlights: { delete: vi.fn(), set: vi.fn() } },
		});
		Object.defineProperty(window, "Highlight", {
			configurable: true,
			value: class {
				constructor(...ranges: Range[]) {
					registeredRanges.push(ranges);
				}
			},
		});

		decorateNativeSelectedHighlightFragments(container, "the two available");

		expect(registeredRanges[0].map((range) => range.toString())).toEqual(["the", "two", "availa"]);
	});
});

describe("PDF Match Controller (Native Find & Built-in Geometry)", () => {
	let nativeAdapter: PdfViewAdapter;
	let containerEl: HTMLDivElement;
	let nativeFindCommands: any[];

	beforeEach(() => {
		containerEl = document.createElement("div");
		nativeFindCommands = [];

		nativeAdapter = {
			numPages: 5,
			containerEl,
			getPageElement: () => null,
			getVisiblePageNumbers: () => [1],
			on: (_event: string, _handler: any) => () => { },
			scrollPageIntoView: vi.fn(),
			executeNativeFind: (cmd: any) => {
				nativeFindCommands.push(cmd);
				return true;
			},
		};
	});

	it("updates joined highlight styling when steering selects fragments in separate text spans", () => {
		containerEl.innerHTML = `<div class="textLayer">
			<span><span class="highlight begin">signi</span></span>
			<span class="highlight middle">ﬁ</span>
			<span><span class="highlight end">cance</span></span>
		</div>`;
		const layer = containerEl.querySelector<HTMLElement>(".textLayer")!;
		Object.defineProperties(layer, {
			offsetWidth: { value: 500 },
			offsetHeight: { value: 300 },
		});
		layer.getBoundingClientRect = () => ({
			left: 0, top: 0, right: 500, bottom: 300, width: 500, height: 300,
		} as DOMRect);
		const bounds = [[100, 160, 10, 42], [158, 175, 13, 42], [170, 230, 10, 42]];
		const fragments = Array.from(layer.querySelectorAll<HTMLElement>(".highlight"));
		fragments.forEach((fragment, i) => {
			const [left, right, top, bottom] = bounds[i];
			fragment.getBoundingClientRect = () => ({
				left, right, top, bottom, width: right - left, height: bottom - top,
			} as DOMRect);
		});
		const controller = new PdfMatchController(nativeAdapter, DEFAULT_SETTINGS);
		decorateNativeSelectedHighlightFragments(containerEl);
		expect(layer.querySelector(".incsearch-pdf-fragment-overlay.is-secondary")).not.toBeNull();

		controller.selectAndScrollMatch(fragments[0], 1);

		expect(fragments.every((fragment) => fragment.classList.contains("selected"))).toBe(true);
		expect(layer.querySelector(".incsearch-pdf-current-outline")).not.toBeNull();
		expect(layer.querySelector(".incsearch-pdf-fragment-overlay.is-secondary")).toBeNull();
		controller.destroy();
	});

	it("delegates literal search to native find and applies CSS class in on-demand mode", async () => {
		const controller = new PdfMatchController(nativeAdapter, {
			...DEFAULT_SETTINGS,
			allMatchesDisplayMode: "on-demand",
			spaceAsWildcard: true,
		});

		await controller.search("algorithm");

		expect(nativeFindCommands).toHaveLength(1);
		expect(nativeFindCommands[0].query).toBe("algorithm");
		expect(nativeFindCommands[0].phraseSearch).toBe(true);
		// PDF.js only renders match spans for non-selected pages when highlightAll
		// is set, and the initial-match steering needs every match in the DOM. What
		// the user sees is controlled by the plugin's CSS class, not this flag.
		expect(nativeFindCommands[0].highlightAll).toBe(true);

		// Container has CSS class to hide non-selected native highlights until peeked
		expect(containerEl.classList.contains("incsearch-pdf-hide-other-matches")).toBe(true);

		// Press Ctrl+Enter -> toggleDemandHighlights reveals them by class only; no
		// extra find is dispatched (one would make PDF.js re-select its own match).
		controller.toggleDemandHighlights();
		expect(containerEl.classList.contains("incsearch-pdf-hide-other-matches")).toBe(false);
		expect(nativeFindCommands).toHaveLength(1);

		// Press Ctrl+Enter again -> hide other matches
		controller.toggleDemandHighlights();
		expect(containerEl.classList.contains("incsearch-pdf-hide-other-matches")).toBe(true);
		expect(nativeFindCommands).toHaveLength(1);
	});

	it("feeds markdown wildcard ranges to native PDF find and keeps native navigation", async () => {
		const text = "Third, despite the advantages. Third, despite an issue.";
		const originalMatch = vi.fn((_query: any, _pageContent: string, _pageIndex: number) => [
			{ index: 99, length: 1 },
		]);
		const findController = { match: originalMatch };
		const adapter: PdfViewAdapter = {
			...nativeAdapter,
			findController,
		};
		const controller = new PdfMatchController(adapter, {
			...DEFAULT_SETTINGS,
			spaceAsWildcard: true,
			allMatchesDisplayMode: "always",
		});

		await controller.search("third, despite a");

		expect(nativeFindCommands).toHaveLength(1);
		expect(nativeFindCommands[0]).toMatchObject({
			query: "third, despite a",
			phraseSearch: false,
			highlightAll: true,
		});
		expect(findController.match("third, despite a", text, 0)).toEqual([
			{ index: 0, length: 20 },
			{ index: text.lastIndexOf("Third"), length: 16 },
		]);

		controller.advance("forward");
		expect(nativeFindCommands[1]).toMatchObject({
			type: "again",
			query: "third, despite a",
			findPrevious: false,
		});

		controller.destroy();
		expect(findController.match).toBe(originalMatch);
	});

	it("applies the configured word limit in the native PDF find hook", async () => {
		const text = "alpha one two omega alpha omega";
		const findController = { match: vi.fn((_query: string, _page: string, _index: number) => []) };
		const controller = new PdfMatchController({ ...nativeAdapter, findController }, {
			...DEFAULT_SETTINGS,
			maxGapWords: 1,
		});
		await controller.search("alpha omega");
		expect(findController.match("alpha omega", text, 0)).toEqual([
			{ index: text.lastIndexOf("alpha"), length: "alpha omega".length },
		]);
		controller.destroy();
	});

	it("loads page geometry before native wildcard matching and caches it for refinements", async () => {
		const items: PdfTextItem[] = [
			{ str: "Figure 1 ", transform: [10, 0, 0, 10, 50, 90], width: 40, height: 10 },
			{ str: "HEADER 2025 ", transform: [10, 0, 0, 10, 500, 700], width: 60, height: 10 },
			{ str: "Figure 2", transform: [10, 0, 0, 10, 50, 690], width: 40, height: 10 },
		];
		const text = items.map((item) => item.str).join("");
		const getTextItems = vi.fn(async () => items);
		const originalMatch = vi.fn((_query: unknown, _text: string, _page: number) => []);
		const findController = { match: originalMatch, _pageDiffs: [[[0, 0], [text.length, 0]]] };
		const controller = new PdfMatchController({
			...nativeAdapter, numPages: 1, findController, getTextItems,
		}, { ...DEFAULT_SETTINGS, spaceAsWildcard: true });

		await controller.search("figure 2");
		expect(findController.match("figure 2", text, 0)).toEqual([
			{ index: text.lastIndexOf("Figure 2"), length: 8 },
		]);
		await controller.search("figure 20");
		expect(getTextItems).toHaveBeenCalledTimes(1);
		controller.destroy();
	});

	it("does not dispatch an outdated search when geometry finishes after a new query", async () => {
		let resolveItems!: (items: PdfTextItem[]) => void;
		const getTextItems = () => new Promise<PdfTextItem[]>((resolve) => { resolveItems = resolve; });
		const findController = { match: vi.fn(() => []) };
		const controller = new PdfMatchController({
			...nativeAdapter, numPages: 1, findController, getTextItems,
		}, { ...DEFAULT_SETTINGS, spaceAsWildcard: true });
		const pending = controller.search("figure 2");
		await controller.search("new");
		resolveItems([]);
		await pending;
		expect(nativeFindCommands.map((command) => command.query)).toEqual(["new"]);
		controller.destroy();
	});

	it("does not dispatch a search after the controller is destroyed while geometry loads", async () => {
		let resolveItems!: (items: PdfTextItem[]) => void;
		const getTextItems = () => new Promise<PdfTextItem[]>((resolve) => { resolveItems = resolve; });
		const controller = new PdfMatchController({
			...nativeAdapter, numPages: 1, findController: { match: vi.fn(() => []) }, getTextItems,
		}, { ...DEFAULT_SETTINGS, spaceAsWildcard: true });
		const pending = controller.search("figure 2");
		controller.destroy();
		resolveItems([]);
		await pending;
		expect(nativeFindCommands.map((command) => command.query)).toEqual([""]);
	});

	it("queues navigation until geometry is ready", async () => {
		let resolveItems!: (items: PdfTextItem[]) => void;
		const getTextItems = () => new Promise<PdfTextItem[]>((resolve) => { resolveItems = resolve; });
		const controller = new PdfMatchController({
			...nativeAdapter, numPages: 1, findController: { match: vi.fn(() => []) }, getTextItems,
		}, { ...DEFAULT_SETTINGS, spaceAsWildcard: true });
		const pending = controller.search("figure 2");
		controller.advance("backward");
		expect(nativeFindCommands).toEqual([]);
		resolveItems([]);
		await pending;
		expect(nativeFindCommands.map((command) => command.type)).toEqual(["", "again"]);
		expect(nativeFindCommands[1].findPrevious).toBe(true);
		controller.destroy();
	});

	it("delegates double-space literal phrase to native find with phraseSearch: true", async () => {
		const controller = new PdfMatchController(nativeAdapter, {
			...DEFAULT_SETTINGS,
			spaceAsWildcard: true,
		});

		await controller.search("the  KAN");

		expect(nativeFindCommands).toHaveLength(1);
		expect(nativeFindCommands[0].query).toBe("the KAN");
		expect(nativeFindCommands[0].phraseSearch).toBe(true);
		expect(nativeFindCommands[0].caseSensitive).toBe(true); // smart case on uppercase KAN
	});

	it("delegates advance forward and backward with type: again", async () => {
		const controller = new PdfMatchController(nativeAdapter, DEFAULT_SETTINGS);

		await controller.search("algorithm");
		controller.advance("forward");

		expect(nativeFindCommands).toHaveLength(2);
		expect(nativeFindCommands[1].type).toBe("again");
		expect(nativeFindCommands[1].findPrevious).toBe(false);

		controller.advance("backward");
		expect(nativeFindCommands).toHaveLength(3);
		expect(nativeFindCommands[2].type).toBe("again");
		expect(nativeFindCommands[2].findPrevious).toBe(true);
	});


	it("cleans up CSS class and clears native find on destroy", async () => {
		const controller = new PdfMatchController(nativeAdapter, {
			...DEFAULT_SETTINGS,
			allMatchesDisplayMode: "on-demand",
		});

		await controller.search("test");
		expect(containerEl.classList.contains("incsearch-pdf-hide-other-matches")).toBe(true);
		expect(containerEl.classList.contains("incsearch-active-pdf")).toBe(true);

		controller.destroy();
		expect(containerEl.classList.contains("incsearch-pdf-hide-other-matches")).toBe(false);
		expect(containerEl.classList.contains("incsearch-active-pdf")).toBe(false);
		expect(nativeFindCommands[nativeFindCommands.length - 1]).toEqual({
			query: "",
			type: "find",
			highlightAll: false,
		});
	});

	it("applies PDF colors on search and clears them on destroy", async () => {
		const applySpy = vi.spyOn(colors, "applyPdfColors").mockImplementation(() => { });
		const clearSpy = vi.spyOn(colors, "clearPdfColors").mockImplementation(() => { });

		const controller = new PdfMatchController(nativeAdapter, DEFAULT_SETTINGS);
		await controller.search("test");

		expect(applySpy).toHaveBeenCalledTimes(1);
		expect(applySpy).toHaveBeenCalledWith(containerEl, DEFAULT_SETTINGS);

		controller.destroy();
		expect(clearSpy).toHaveBeenCalledTimes(1);
		expect(clearSpy).toHaveBeenCalledWith(containerEl);

		applySpy.mockRestore();
		clearSpy.mockRestore();
	});

	it("delegates to executeNativeFind when available with highlightAll: true", async () => {
		// Add page element to container
		const pageEl = document.createElement("div");
		pageEl.className = "page";
		pageEl.setAttribute("data-page-number", "1");
		const textLayer = document.createElement("div");
		textLayer.className = "textLayer";
		pageEl.appendChild(textLayer);
		containerEl.appendChild(pageEl);

		const adapterWithPage: PdfViewAdapter = {
			...nativeAdapter,
			numPages: 1,
			getPageElement: () => pageEl,
		};

		const controller = new PdfMatchController(adapterWithPage, {
			...DEFAULT_SETTINGS,
			allMatchesDisplayMode: "always",
		});
		await controller.search("MetS");

		expect(nativeFindCommands).toHaveLength(1);
		expect(nativeFindCommands[0].query).toBe("MetS");
		expect(nativeFindCommands[0].highlightAll).toBe(true);

		controller.destroy();
	});

	// Regression guard for the global-prototype patch documented at the "4. Intercept
	// PDFViewer page changes..." comment in setupFindControllerHook: destroy() MUST put
	// back the exact original HTMLElement.prototype.scrollIntoView. This patch touches a
	// browser-wide prototype (not a per-instance object), so if a future edit to destroy()
	// forgets to restore it, EVERY element in the vault silently loses native scrollIntoView
	// behavior for the rest of the Obsidian session, not just this plugin's own elements.
	it("restores the exact original HTMLElement.prototype.scrollIntoView on destroy", async () => {
		const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

		const controller = new PdfMatchController(nativeAdapter, DEFAULT_SETTINGS);
		await controller.search("test");

		// The patch must actually be installed (otherwise this test would trivially pass).
		expect(HTMLElement.prototype.scrollIntoView).not.toBe(originalScrollIntoView);

		controller.destroy();

		expect(HTMLElement.prototype.scrollIntoView).toBe(originalScrollIntoView);
	});

	// Regression guard for the explicit invariant documented in setupFindControllerHook:
	// "Only patch resolved instances, never a shared prototype... would break or crash
	// scrolling in unrelated PDF views." This test proves two controllers, each bound to
	// its own distinct pdfViewer-like object, never cross-contaminate: patching/destroying
	// one must not affect the other's patched methods.
	it("isolates per-viewer method patches across two simultaneous controllers", async () => {
		const makeViewer = () => ({
			_setCurrentPageNumber: vi.fn(),
			_scrollIntoView: vi.fn(),
			scrollPageIntoView: vi.fn(),
		});
		const viewerA = makeViewer();
		const viewerB = makeViewer();
		const origSetCurrentPageNumberA = viewerA._setCurrentPageNumber;
		const origSetCurrentPageNumberB = viewerB._setCurrentPageNumber;

		const containerA = document.createElement("div");
		const containerB = document.createElement("div");
		const adapterA: PdfViewAdapter = {
			...nativeAdapter,
			containerEl: containerA,
			pdfViewer: viewerA as any,
		};
		const adapterB: PdfViewAdapter = {
			...nativeAdapter,
			containerEl: containerB,
			pdfViewer: viewerB as any,
		};

		const controllerA = new PdfMatchController(adapterA, DEFAULT_SETTINGS);
		const controllerB = new PdfMatchController(adapterB, DEFAULT_SETTINGS);
		await controllerA.search("test");
		await controllerB.search("test");

		// Each controller must have patched only its own viewer.
		expect(viewerA._setCurrentPageNumber).not.toBe(origSetCurrentPageNumberA);
		expect(viewerB._setCurrentPageNumber).not.toBe(origSetCurrentPageNumberB);

		// Destroying A must not touch B's still-active patch.
		controllerA.destroy();
		expect(viewerA._setCurrentPageNumber).toBe(origSetCurrentPageNumberA);
		expect(viewerB._setCurrentPageNumber).not.toBe(origSetCurrentPageNumberB);

		controllerB.destroy();
		expect(viewerB._setCurrentPageNumber).toBe(origSetCurrentPageNumberB);
	});

	// Regression guard for the two magic timeout constants in requestMatchScroll (2000ms)
	// and markProgrammaticScroll (400ms). Nothing else in the suite exercises real time, so
	// a future edit could change or delete either window (or its clearTimeout) without any
	// test noticing, silently breaking the scroll-suppression state machine.
	describe("scroll-suppression timing windows", () => {
		beforeEach(() => {
			vi.useFakeTimers();
		});
		afterEach(() => {
			vi.useRealTimers();
		});

		it("matchScrollPending expires after exactly the 2000ms window", () => {
			const controller = new PdfMatchController(nativeAdapter, DEFAULT_SETTINGS);

			controller.requestMatchScroll();
			expect(controller.matchScrollPending).toBe(true);

			vi.advanceTimersByTime(1999);
			expect(controller.matchScrollPending).toBe(true);

			vi.advanceTimersByTime(1);
			expect(controller.matchScrollPending).toBe(false);
			expect(controller.pendingTargetPage).toBeUndefined();
		});

		it("a new requestMatchScroll call resets the 2000ms window instead of stacking", () => {
			const controller = new PdfMatchController(nativeAdapter, DEFAULT_SETTINGS);

			controller.requestMatchScroll();
			vi.advanceTimersByTime(1500);
			controller.requestMatchScroll(); // should restart the window, not let the first timer fire
			vi.advanceTimersByTime(1500);
			expect(controller.matchScrollPending).toBe(true);

			vi.advanceTimersByTime(500);
			expect(controller.matchScrollPending).toBe(false);
		});

		it("isProgrammaticScrolling clears after exactly the 400ms window", () => {
			const controller = new PdfMatchController(nativeAdapter, DEFAULT_SETTINGS);

			controller.markProgrammaticScroll();
			expect(controller.isProgrammaticScrolling).toBe(true);

			vi.advanceTimersByTime(399);
			expect(controller.isProgrammaticScrolling).toBe(true);

			vi.advanceTimersByTime(1);
			expect(controller.isProgrammaticScrolling).toBe(false);
		});

		it("destroy() clears a pending programmatic-scroll timer instead of leaking it", () => {
			const controller = new PdfMatchController(nativeAdapter, DEFAULT_SETTINGS);

			controller.markProgrammaticScroll();
			controller.destroy();

			// If destroy() failed to clear the timer, this would still flip the flag on an
			// already-destroyed controller; asserting no throw and the flag's final state
			// together prove the timeout was actually cancelled, not merely superseded.
			expect(() => vi.advanceTimersByTime(1000)).not.toThrow();
			expect(controller.isProgrammaticScrolling).toBe(false);
		});
	});
});

describe("PDF Match Controller", () => {
	let mockAdapter: PdfViewAdapter;
	let containerEl: HTMLDivElement;
	let pageElements: Map<number, HTMLDivElement>;

	beforeEach(() => {
		containerEl = document.createElement("div");
		pageElements = new Map();

		for (let p = 1; p <= 3; p++) {
			const pageDiv = document.createElement("div");
			pageDiv.className = "page";
			pageDiv.setAttribute("data-page-number", String(p));
			const textLayer = document.createElement("div");
			textLayer.className = "textLayer";
			pageDiv.appendChild(textLayer);
			containerEl.appendChild(pageDiv);
			pageElements.set(p, pageDiv);
		}

		mockAdapter = {
			numPages: 3,
			containerEl,
			getPageElement: (pageNumber: number) => pageElements.get(pageNumber) || null,
			getVisiblePageNumbers: () => [1], // Page 1 visible initially
			on: (_event: string, _handler: any) => () => { },
			scrollPageIntoView: vi.fn(),
		};
	});

	it("removes generated and native current boxes immediately on accept", () => {
		const page = pageElements.get(1)!;
		page.classList.add("incsearch-pdf-native-envelope-active");
		const overlay = document.createElementNS("http://www.w3.org/2000/svg", "svg");
		overlay.classList.add("incsearch-pdf-native-current-overlay");
		page.appendChild(overlay);
		const selected = document.createElement("span");
		selected.className = "highlight selected";
		page.querySelector(".textLayer")?.appendChild(selected);
		const executeNativeFind = vi.fn();
		mockAdapter.executeNativeFind = executeNativeFind;
		const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

		controller.accept();

		expect(containerEl.querySelector(".incsearch-pdf-native-current-overlay")).toBeNull();
		expect(containerEl.querySelector(".highlight.selected")).toBeNull();
		expect(page.classList.contains("incsearch-pdf-native-envelope-active")).toBe(false);
		expect(executeNativeFind).toHaveBeenCalledWith({
			query: "",
			type: "find",
			highlightAll: false,
		});
	});

	it("restores origin page on cancel() and preserves current page on accept()", async () => {
		let scrolledPage: number | null = null;
		mockAdapter.scrollPageIntoView = (pageNumber: number) => {
			scrolledPage = pageNumber;
		};
		mockAdapter.getVisiblePageNumbers = () => [1];

		const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);
		expect(controller.originPageNumber).toBe(1);

		// Advance to page 2 match
		await controller.search("algorithm");
		controller.advance("forward");

		// Cancel should scroll back to origin page 1
		controller.cancel();
		expect(scrolledPage).toBe(1);
	});

	it("respects allMatchesDisplayMode and toggles demand highlights in PDF controller", async () => {
		const controller = new PdfMatchController(mockAdapter, {
			...DEFAULT_SETTINGS,
			allMatchesDisplayMode: "on-demand",
		});

		expect(controller.shouldShowAllMatches()).toBe(false);

		controller.toggleDemandHighlights();
		expect(controller.shouldShowAllMatches()).toBe(true);

		controller.toggleDemandHighlights();
		expect(controller.shouldShowAllMatches()).toBe(false);
	});

	it("changes the all-match mode immediately without finding again or moving the selected PDF match", async () => {
		const settings = { ...DEFAULT_SETTINGS, allMatchesDisplayMode: "on-demand" as const };
		const controller = new PdfMatchController(mockAdapter, settings);
		try {
			await controller.search("algorithm");
			controller.state.activeIndex = 3;
			controller.toggleDemandHighlights();
			expect(controller.state.isDemandPeekActive).toBe(true);
			const find = vi.fn();
			mockAdapter.executeNativeFind = find;
			controller.setAllMatchesDisplayMode("always");
			expect(controller.state.allMatchesDisplayMode).toBe("always");
			expect(controller.shouldShowAllMatches()).toBe(true);
			expect(controller.state.isDemandPeekActive).toBe(false);
			expect(
				mockAdapter.containerEl.classList.contains("incsearch-pdf-hide-other-matches")
			).toBe(false);
			controller.setAllMatchesDisplayMode("on-demand");
			expect(controller.shouldShowAllMatches()).toBe(false);
			expect(
				mockAdapter.containerEl.classList.contains("incsearch-pdf-hide-other-matches")
			).toBe(true);
			expect(controller.state.activeIndex).toBe(3);
			expect(find).not.toHaveBeenCalled();
		} finally {
			controller.destroy();
		}
	});

	it("restores original scroll position on cancel", async () => {
		const restoreFn = vi.fn();
		mockAdapter.restoreScrollPosition = restoreFn;
		mockAdapter.getScrollPosition = () => ({
			scrollTop: 450,
			scrollLeft: 20,
			pageNumber: 2,
		});

		const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);
		await controller.search("algorithm");

		controller.cancel();
		expect(restoreFn).toHaveBeenCalledWith({
			scrollTop: 450,
			scrollLeft: 20,
			pageNumber: 2,
		});
	});

	describe("PDF Viewport Scroll Interception & Page Boundary Handling", () => {
		it("suppresses scrollMatchIntoView when match is already fully on-screen", () => {
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 0,
				right: 800,
				height: 500,
				width: 800,
			} as DOMRect);

			const matchEl = document.createElement("span");
			matchEl.className = "highlight selected";
			const scrollIntoViewSpy = vi.fn();
			matchEl.scrollIntoView = scrollIntoViewSpy;
			// Match [200, 220] - fully inside [100, 600]
			matchEl.getBoundingClientRect = () => ({
				top: 200,
				bottom: 220,
				left: 50,
				right: 150,
				height: 20,
				width: 100,
			} as DOMRect);
			mockAdapter.containerEl.appendChild(matchEl);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Trigger intercepted scrollMatchIntoView with on-screen match
			findController.scrollMatchIntoView({ element: matchEl, pageIndex: 0, matchIndex: 0 });

			expect(scrollIntoViewSpy).not.toHaveBeenCalled();
			controller.destroy();
		});

		// Regression guard for Bug 1 (Initial Match Selection on Multi-Page Viewports).
		// Scenario: two pages are partially visible (page 3 bottom + page 4 top straddle the
		// viewport). The selected match element lives on page 3 but is already within the
		// visible portion of the viewport (at the page 3/4 boundary). No scroll should occur.
		// Tests that getCompoundMatchBoundingRect + scrollTargetIntoViewIfNeeded are used
		// (match-element geometry) rather than page-level geometry, regardless of whether
		// scrollMatchIntoView receives an element or only page-level { pageIdx, matchIdx } params.
		it("does not scroll on initial search when match is already visible at a cross-page boundary (element path)", () => {
			const scrollBySpy = vi.fn();
			const scrollToSpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.scrollTo = scrollToSpy;
			// Container viewport: [100, 600] vertically, [0, 800] horizontally
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100, bottom: 600, left: 0, right: 800, height: 500, width: 800,
			} as DOMRect);

			// Page 3: partially visible â€” its bottom is at 620 (extends below viewport bottom)
			const page3 = pageElements.get(3)!;
			page3.getBoundingClientRect = () => ({
				top: -400, bottom: 620, left: 0, right: 800, height: 1020, width: 800,
			} as DOMRect);

			// The selected match is near the bottom of page 3 â€” visible in the viewport [100,600]
			// at [550, 570]. scrollTargetIntoViewIfNeeded must suppress the scroll.
			const matchEl = document.createElement("span");
			matchEl.className = "highlight selected";
			matchEl.getBoundingClientRect = () => ({
				top: 550, bottom: 570, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page3.querySelector(".textLayer")?.appendChild(matchEl);

			const findController = { scrollMatchIntoView: vi.fn() };
			mockAdapter.findController = findController;
			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// PDF.js calls scrollMatchIntoView WITH the element (element path)
			findController.scrollMatchIntoView({ element: matchEl, pageIndex: 2, matchIndex: 0 });

			// Match is already visible â€” must NOT scroll
			expect(scrollBySpy).not.toHaveBeenCalled();
			expect(scrollToSpy).not.toHaveBeenCalled();
			controller.destroy();
		});

		it("does not scroll on initial search when match is already visible at a cross-page boundary (page-level path)", () => {
			// Same geometry as above but PDF.js passes only page-level { selected } params.
			// This exercises the page-level fallback path in scrollMatchIntoView. The match
			// element IS in the DOM, so getCompoundMatchBoundingRect finds it and
			// scrollTargetIntoViewIfNeeded correctly suppresses the scroll.
			const scrollBySpy = vi.fn();
			const scrollToSpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.scrollTo = scrollToSpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100, bottom: 600, left: 0, right: 800, height: 500, width: 800,
			} as DOMRect);

			const page3 = pageElements.get(3)!;
			page3.getBoundingClientRect = () => ({
				top: -400, bottom: 620, left: 0, right: 800, height: 1020, width: 800,
			} as DOMRect);

			// Match is visible at [550, 570] â€” within container [100, 600]
			const matchEl = document.createElement("span");
			matchEl.className = "highlight selected";
			matchEl.getBoundingClientRect = () => ({
				top: 550, bottom: 570, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page3.querySelector(".textLayer")?.appendChild(matchEl);

			const findController = { scrollMatchIntoView: vi.fn() };
			mockAdapter.findController = findController;
			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// PDF.js calls scrollMatchIntoView with only page-level params (no element)
			findController.scrollMatchIntoView({ selected: { pageIdx: 2, matchIdx: 0 } });

			// Match is already visible â€” must NOT scroll
			expect(scrollBySpy).not.toHaveBeenCalled();
			expect(scrollToSpy).not.toHaveBeenCalled();
			controller.destroy();
		});

		it("scrolls to center match when match is on an on-screen page but above the current scroll position", () => {
			// Regression guard: page 3 is partially visible (its bottom half is in view) but
			// the selected match is in the upper half of page 3, above the viewport top.
			// scrollTargetIntoViewIfNeeded must scroll UP to center it. This is the geometry
			// that the bad alignToViewportPage change produced (match above viewport on an
			// 'on-screen' page) â€” verified here so that any code that would suppress this
			// scroll is caught.
			const scrollBySpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100, bottom: 600, left: 0, right: 800, height: 500, width: 800,
			} as DOMRect);

			const page3 = pageElements.get(3)!;
			page3.getBoundingClientRect = () => ({
				top: -400, bottom: 620, left: 0, right: 800, height: 1020, width: 800,
			} as DOMRect);

			// Match is ABOVE the viewport top â€” at [-80, -60], i.e. scrolled off above
			const matchEl = document.createElement("span");
			matchEl.className = "highlight selected";
			matchEl.getBoundingClientRect = () => ({
				top: -80, bottom: -60, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page3.querySelector(".textLayer")?.appendChild(matchEl);

			const findController = { scrollMatchIntoView: vi.fn() };
			mockAdapter.findController = findController;
			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Advance backward to match 10 above viewport
			controller.advance("backward");
			findController.scrollMatchIntoView({ selected: { pageIdx: 2, matchIdx: 10 } });

			// Match center = -70. Container center = 350. deltaY = -70 - 350 = -420 â†’ scroll UP.
			expect(scrollBySpy).toHaveBeenCalledWith({
				left: 0,
				top: -420,
				behavior: "smooth",
			});
			controller.destroy();
		});

		it("steers initial search to visible match at bottom of page when PDF.js delivers scrolled-off match above viewport", () => {
			const scrollBySpy = vi.fn();
			const scrollToSpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.scrollTo = scrollToSpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100, bottom: 600, left: 0, right: 800, height: 500, width: 800,
			} as DOMRect);

			const page3 = pageElements.get(3)!;
			page3.getBoundingClientRect = () => ({
				top: -400, bottom: 620, left: 0, right: 800, height: 1020, width: 800,
			} as DOMRect);
			mockAdapter.getVisiblePageNumbers = () => [3, 4];

			// Match 10: ABOVE the viewport top at [-80, -60] (scrolled off)
			const matchAbove = document.createElement("span");
			matchAbove.className = "highlight selected";
			matchAbove.getBoundingClientRect = () => ({
				top: -80, bottom: -60, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page3.querySelector(".textLayer")?.appendChild(matchAbove);

			// Match 14: VISIBLE in the viewport at [550, 570] (bottom of page 3)
			const matchVisible = document.createElement("span");
			matchVisible.className = "highlight";
			matchVisible.getBoundingClientRect = () => ({
				top: 550, bottom: 570, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page3.querySelector(".textLayer")?.appendChild(matchVisible);

			const findController = {
				scrollMatchIntoView: vi.fn(),
				_selected: { pageIdx: 2, matchIdx: 10 },
			};
			mockAdapter.findController = findController;
			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Initiate initial search for "this"
			controller.search("this");

			// PDF.js findController passes the first match on page 3 (match 10, off-screen)
			findController.scrollMatchIntoView({ selected: { pageIdx: 2, matchIdx: 10 } });

			// Initial search steering should have steered selection to matchVisible:
			// 1. matchVisible now has selected class
			expect(matchVisible.classList.contains("selected")).toBe(true);
			// 2. matchAbove has selected class removed
			expect(matchAbove.classList.contains("selected")).toBe(false);
			// 3. Since matchVisible is completely in-view [550, 570], NO scrolling occurs at all!
			expect(scrollBySpy).not.toHaveBeenCalled();
			expect(scrollToSpy).not.toHaveBeenCalled();

			controller.destroy();
		});

		it("steers initial search across page boundary to earlier visible match when PDF.js starts on later visible page", () => {
			const scrollBySpy = vi.fn();
			const scrollToSpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.scrollTo = scrollToSpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100, bottom: 600, left: 0, right: 800, height: 500, width: 800,
			} as DOMRect);

			// Viewport shows bottom of Page 3 and top of Page 4
			const page3 = pageElements.get(3)!;
			page3.getBoundingClientRect = () => ({
				top: -200, bottom: 250, left: 0, right: 800, height: 450, width: 800,
			} as DOMRect);

			const page4 = document.createElement("div");
			page4.className = "page";
			page4.setAttribute("data-page-number", "4");
			const textLayer4 = document.createElement("div");
			textLayer4.className = "textLayer";
			page4.appendChild(textLayer4);
			mockAdapter.containerEl.appendChild(page4);
			pageElements.set(4, page4);

			page4.getBoundingClientRect = () => ({
				top: 250, bottom: 850, left: 0, right: 800, height: 600, width: 800,
			} as DOMRect);

			mockAdapter.getVisiblePageNumbers = () => [3, 4];

			// Match 14 on Page 3: "This transform consists..." fully visible at [150, 170]
			const match14 = document.createElement("span");
			match14.className = "highlight";
			match14.getBoundingClientRect = () => ({
				top: 150, bottom: 170, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page3.querySelector(".textLayer")?.appendChild(match14);

			// Match 17 on Page 4: "In this case..." fully visible at [350, 370]
			const match17 = document.createElement("span");
			match17.className = "highlight selected";
			match17.getBoundingClientRect = () => ({
				top: 350, bottom: 370, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page4.querySelector(".textLayer")?.appendChild(match17);

			const findController: any = {
				scrollMatchIntoView: vi.fn(),
				_selected: { pageIdx: 3, matchIdx: 0 },
				selected: { pageIdx: 3, matchIdx: 0 },
				pageMatches: [
					[10], // page 1: 1 match
					[20, 30], // page 2: 2 matches
					[40], // page 3: match 14 (1 match)
					[50, 60, 70], // page 4: matches 15, 16, 17 (3 matches)
				],
			};
			mockAdapter.findController = findController;
			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Initiate initial search for "this"
			controller.search("this");

			// PDF.js findController started on page 4 because currentPageNumber was 4,
			// and delivers Match 17 on page 4 (which is ON SCREEN!)
			findController.scrollMatchIntoView({
				element: match17,
				pageIndex: 3,
				matchIndex: 0,
			});

			// Initial search steering MUST steer selection to Match 14 on Page 3:
			// 1. match14 gets selected class
			expect(match14.classList.contains("selected")).toBe(true);
			// 2. match17 has selected class removed
			expect(match17.classList.contains("selected")).toBe(false);
			// 3. Since match14 is completely in-view [150, 170], NO scrolling occurs!
			expect(scrollBySpy).not.toHaveBeenCalled();
			expect(scrollToSpy).not.toHaveBeenCalled();
			// 4. findController._selected is updated to page 3, match 0
			expect(findController._selected.pageIdx).toBe(2);
			expect(findController._selected.matchIdx).toBe(0);
			// 5. controller.state.activeIndex is updated to 3 (4th match overall)
			expect(controller.state.activeIndex).toBe(3);

			controller.destroy();
		});

		it("does not skip the true next match when advancing forward after initial search steering", () => {
			const scrollBySpy = vi.fn();
			const scrollToSpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.scrollTo = scrollToSpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100, bottom: 600, left: 0, right: 800, height: 500, width: 800,
			} as DOMRect);

			const page3 = pageElements.get(3)!;
			page3.getBoundingClientRect = () => ({
				top: -200, bottom: 250, left: 0, right: 800, height: 450, width: 800,
			} as DOMRect);

			const page4 = document.createElement("div");
			page4.className = "page";
			page4.setAttribute("data-page-number", "4");
			const textLayer4 = document.createElement("div");
			textLayer4.className = "textLayer";
			page4.appendChild(textLayer4);
			mockAdapter.containerEl.appendChild(page4);
			pageElements.set(4, page4);

			page4.getBoundingClientRect = () => ({
				top: 250, bottom: 850, left: 0, right: 800, height: 600, width: 800,
			} as DOMRect);

			mockAdapter.getVisiblePageNumbers = () => [3, 4];

			// Match 16 on page 3 (visible in viewport at [150, 170])
			const match16 = document.createElement("span");
			match16.className = "highlight";
			match16.getBoundingClientRect = () => ({
				top: 150, bottom: 170, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page3.querySelector(".textLayer")?.appendChild(match16);

			// Match 17 on page 4 (visible at [350, 370]) - delivered first by PDF.js native find
			const match17 = document.createElement("span");
			match17.className = "highlight";
			match17.getBoundingClientRect = () => ({
				top: 350, bottom: 370, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			textLayer4.appendChild(match17);

			// Match 18 on page 4 (visible at [450, 470])
			const match18 = document.createElement("span");
			match18.className = "highlight";
			match18.getBoundingClientRect = () => ({
				top: 450, bottom: 470, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			textLayer4.appendChild(match18);

			const findController: any = {
				scrollMatchIntoView: vi.fn(),
				// PDF.js native find has private #selected, mutating _selected has no effect on PDF.js
				pageMatches: [
					[], // page 1
					[], // page 2
					[10], // page 3: match 16
					[20, 30], // page 4: match 17, match 18
				],
			};
			mockAdapter.findController = findController;
			const executeNativeFindSpy = vi.fn();
			mockAdapter.executeNativeFind = executeNativeFindSpy;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// 1. Initial search
			controller.search("this");

			// PDF.js findController starts on page 4 and delivers match 17
			findController.scrollMatchIntoView({
				element: match17,
				pageIndex: 3,
				matchIndex: 0,
			});

			// Initial search correctly steers to Match 16 on page 3
			expect(match16.classList.contains("selected")).toBe(true);
			expect(match17.classList.contains("selected")).toBe(false);
			expect(controller.state.activeIndex).toBe(0);

			// 2. User presses Next ("forward")
			executeNativeFindSpy.mockClear();
			controller.advance("forward");

			// MUST advance to Match 17 (NOT skip it!)
			expect(match16.classList.contains("selected")).toBe(false);
			expect(match17.classList.contains("selected")).toBe(true);
			expect(match18.classList.contains("selected")).toBe(false);
			expect(controller.state.activeIndex).toBe(1);
			// PDF.js was already at match 17, so executeNativeFind should NOT have been called with type: 'again'
			// which would have skipped match 17 and jumped to match 18!
			expect(executeNativeFindSpy).not.toHaveBeenCalled();

			// 3. User presses Next ("forward") again
			controller.advance("forward");
			// Now that UI and PDF.js are both at match 17, executeNativeFind with type: 'again' is called
			expect(executeNativeFindSpy).toHaveBeenCalledWith(
				expect.objectContaining({ type: "again", findPrevious: false })
			);

			controller.destroy();
		});

		it("steps backward correctly when navigating backward while pendingSteeredMatches is populated", () => {
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100, bottom: 600, left: 0, right: 800, height: 500, width: 800,
			} as DOMRect);

			const page3 = pageElements.get(3)!;
			page3.getBoundingClientRect = () => ({
				top: -200, bottom: 250, left: 0, right: 800, height: 450, width: 800,
			} as DOMRect);

			const page4 = document.createElement("div");
			page4.className = "page";
			page4.setAttribute("data-page-number", "4");
			const textLayer4 = document.createElement("div");
			textLayer4.className = "textLayer";
			page4.appendChild(textLayer4);
			mockAdapter.containerEl.appendChild(page4);
			pageElements.set(4, page4);

			page4.getBoundingClientRect = () => ({
				top: 250, bottom: 850, left: 0, right: 800, height: 600, width: 800,
			} as DOMRect);

			mockAdapter.getVisiblePageNumbers = () => [3, 4];

			const match16 = document.createElement("span");
			match16.className = "highlight";
			match16.getBoundingClientRect = () => ({
				top: 150, bottom: 170, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page3.querySelector(".textLayer")?.appendChild(match16);

			const match17 = document.createElement("span");
			match17.className = "highlight";
			match17.getBoundingClientRect = () => ({
				top: 350, bottom: 370, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			textLayer4.appendChild(match17);

			const findController: any = {
				scrollMatchIntoView: vi.fn(),
				pageMatches: [[], [], [10], [20]],
			};
			mockAdapter.findController = findController;
			const executeNativeFindSpy = vi.fn();
			mockAdapter.executeNativeFind = executeNativeFindSpy;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Initial search steers from Match 17 (delivered) to Match 16 (steered)
			// pendingSteeredMatches has [match17] (length 1)
			controller.search("this");
			findController.scrollMatchIntoView({
				element: match17,
				pageIndex: 3,
				matchIndex: 0,
			});

			expect(match16.classList.contains("selected")).toBe(true);

			// User presses Previous ("backward"):
			// PDF.js is at Match 17, UI is at Match 16.
			// To go to the match before 16, PDF.js must step backward 2 times (17 -> 16 -> 15): steps = pendingSteeredMatches.length + 1 = 2
			executeNativeFindSpy.mockClear();
			controller.advance("backward");

			expect(executeNativeFindSpy).toHaveBeenCalledTimes(2);
			expect(executeNativeFindSpy).toHaveBeenLastCalledWith(
				expect.objectContaining({ type: "again", findPrevious: true })
			);

			controller.destroy();
		});

		it("steers a backward initial search to the bottom-most visible match and queues the matches above it", () => {
			const scrollBySpy = vi.fn();
			const scrollToSpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.scrollTo = scrollToSpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100, bottom: 600, left: 0, right: 800, height: 500, width: 800,
			} as DOMRect);

			const page3 = pageElements.get(3)!;
			page3.getBoundingClientRect = () => ({
				top: -200, bottom: 250, left: 0, right: 800, height: 450, width: 800,
			} as DOMRect);

			const page4 = document.createElement("div");
			page4.className = "page";
			page4.setAttribute("data-page-number", "4");
			const textLayer4 = document.createElement("div");
			textLayer4.className = "textLayer";
			page4.appendChild(textLayer4);
			mockAdapter.containerEl.appendChild(page4);
			pageElements.set(4, page4);
			page4.getBoundingClientRect = () => ({
				top: 250, bottom: 850, left: 0, right: 800, height: 600, width: 800,
			} as DOMRect);
			mockAdapter.getVisiblePageNumbers = () => [3, 4];

			// Match A on page 3 (upper, visible at [150,170]): the match PDF.js
			// delivers for the backward search â€” the top of the view, which is where
			// a *forward* search would start.
			const matchA = document.createElement("span");
			matchA.className = "highlight selected";
			matchA.getBoundingClientRect = () => ({
				top: 150, bottom: 170, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page3.querySelector(".textLayer")?.appendChild(matchA);

			// Match B on page 4 (visible at [350,370]): the bottom-most visible
			// match, which is where a backward search must start.
			const matchB = document.createElement("span");
			matchB.className = "highlight";
			matchB.getBoundingClientRect = () => ({
				top: 350, bottom: 370, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			textLayer4.appendChild(matchB);

			const findController: any = {
				scrollMatchIntoView: vi.fn(),
				_selected: { pageIdx: 2, matchIdx: 0 },
				selected: { pageIdx: 2, matchIdx: 0 },
				pageMatches: [[10], [20], [30], [40]],
			};
			mockAdapter.findController = findController;
			const executeNativeFindSpy = vi.fn(() => true);
			mockAdapter.executeNativeFind = executeNativeFindSpy;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Backward initial search: the native command must search upward.
			controller.search("this", "backward");
			expect(executeNativeFindSpy).toHaveBeenCalledWith(
				expect.objectContaining({ findPrevious: true })
			);
			executeNativeFindSpy.mockClear();

			// PDF.js delivers Match A (top of the view).
			findController.scrollMatchIntoView({ element: matchA, pageIndex: 2, matchIndex: 0 });

			// Steering must select the bottom-most visible match (B) instead.
			expect(matchB.classList.contains("selected")).toBe(true);
			expect(matchA.classList.contains("selected")).toBe(false);
			expect(controller.state.activeIndex).toBe(3);
			// B is fully inside the viewport, so selecting it must not scroll.
			expect(scrollBySpy).not.toHaveBeenCalled();
			expect(scrollToSpy).not.toHaveBeenCalled();

			// The queue holds the match above B (A), so advancing backward walks up
			// to it without asking PDF.js (which sits on A and would repeat it).
			controller.advance("backward");
			expect(matchB.classList.contains("selected")).toBe(false);
			expect(matchA.classList.contains("selected")).toBe(true);
			expect(controller.state.activeIndex).toBe(2);
			expect(executeNativeFindSpy).not.toHaveBeenCalled();

			// Queue exhausted: the next backward advance delegates to native find.
			controller.advance("backward");
			expect(executeNativeFindSpy).toHaveBeenCalledTimes(1);
			expect(executeNativeFindSpy).toHaveBeenCalledWith(
				expect.objectContaining({ type: "again", findPrevious: true })
			);

			controller.destroy();
		});

		it("steps forward past the whole queue when advancing against a backward steering queue", () => {
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100, bottom: 600, left: 0, right: 800, height: 500, width: 800,
			} as DOMRect);

			const page3 = pageElements.get(3)!;
			page3.getBoundingClientRect = () => ({
				top: -200, bottom: 250, left: 0, right: 800, height: 450, width: 800,
			} as DOMRect);

			const page4 = document.createElement("div");
			page4.className = "page";
			page4.setAttribute("data-page-number", "4");
			const textLayer4 = document.createElement("div");
			textLayer4.className = "textLayer";
			page4.appendChild(textLayer4);
			mockAdapter.containerEl.appendChild(page4);
			pageElements.set(4, page4);
			page4.getBoundingClientRect = () => ({
				top: 250, bottom: 850, left: 0, right: 800, height: 600, width: 800,
			} as DOMRect);
			mockAdapter.getVisiblePageNumbers = () => [3, 4];

			// Two visible matches above the steered one, plus the delivered match.
			const match1 = document.createElement("span");
			match1.className = "highlight";
			match1.getBoundingClientRect = () => ({
				top: 120, bottom: 140, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page3.querySelector(".textLayer")?.appendChild(match1);

			const match2 = document.createElement("span");
			match2.className = "highlight";
			match2.getBoundingClientRect = () => ({
				top: 180, bottom: 200, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page3.querySelector(".textLayer")?.appendChild(match2);

			const match3 = document.createElement("span");
			match3.className = "highlight selected";
			match3.getBoundingClientRect = () => ({
				top: 350, bottom: 370, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			textLayer4.appendChild(match3);

			const findController: any = {
				scrollMatchIntoView: vi.fn(),
				pageMatches: [[], [], [10, 20], [30]],
			};
			mockAdapter.findController = findController;
			const executeNativeFindSpy = vi.fn(() => true);
			mockAdapter.executeNativeFind = executeNativeFindSpy;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Backward steering: selects match3 (bottom-most) and queues [match2, match1].
			controller.search("this", "backward");
			executeNativeFindSpy.mockClear();
			findController.scrollMatchIntoView({ element: match1, pageIndex: 2, matchIndex: 0 });

			expect(match3.classList.contains("selected")).toBe(true);

			// Advancing forward must step past the two queued matches plus one to land
			// on the match after the steered selection (3 native steps).
			controller.advance("forward");
			expect(executeNativeFindSpy).toHaveBeenCalledTimes(3);
			expect(executeNativeFindSpy).toHaveBeenLastCalledWith(
				expect.objectContaining({ type: "again", findPrevious: false })
			);

			controller.destroy();
		});

		// Regression guard: a backward search must start at the bottom-most visible
		// match even when that match lives on a trailing page that the viewer's
		// visible-page API does not report (e.g. a page whose top edge is only just
		// on screen). Relying on that list makes the scan fall back to the page that
		// fills the view, so the search starts at PDF.js's delivered match instead.
		it("steers a backward initial search to the bottom-most visible match on a trailing page the viewer does not report", () => {
			const scrollBySpy = vi.fn();
			const scrollToSpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.scrollTo = scrollToSpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100, bottom: 600, left: 0, right: 800, height: 500, width: 800,
			} as DOMRect);

			// Page 4 fills the viewport; page 5 begins near the bottom edge, so only
			// its top strip (and the match there) is on screen.
			const page4 = pageElements.get(3)!;
			page4.getBoundingClientRect = () => ({
				top: -400, bottom: 560, left: 0, right: 800, height: 960, width: 800,
			} as DOMRect);

			const page5 = document.createElement("div");
			page5.className = "page";
			page5.setAttribute("data-page-number", "5");
			const textLayer5 = document.createElement("div");
			textLayer5.className = "textLayer";
			page5.appendChild(textLayer5);
			mockAdapter.containerEl.appendChild(page5);
			pageElements.set(5, page5);
			page5.getBoundingClientRect = () => ({
				top: 560, bottom: 1520, left: 0, right: 800, height: 960, width: 800,
			} as DOMRect);

			// The viewer reports only the page that fills the view.
			mockAdapter.getVisiblePageNumbers = () => [4];

			// Page 4 match: what PDF.js delivers for the backward search.
			const matchOnPage4 = document.createElement("span");
			matchOnPage4.className = "highlight selected";
			matchOnPage4.getBoundingClientRect = () => ({
				top: 300, bottom: 320, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page4.querySelector(".textLayer")?.appendChild(matchOnPage4);

			// Page 5 match: bottom-most visible match, the correct start of a
			// backward search. Kept clear of the container's scroll padding so
			// selecting it requires no scrolling.
			const matchOnPage5 = document.createElement("span");
			matchOnPage5.className = "highlight";
			matchOnPage5.getBoundingClientRect = () => ({
				top: 565, bottom: 585, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			textLayer5.appendChild(matchOnPage5);

			const findController: any = {
				scrollMatchIntoView: vi.fn(),
				_selected: { pageIdx: 3, matchIdx: 0 },
				selected: { pageIdx: 3, matchIdx: 0 },
				pageMatches: [[10], [20], [30], [40], [50]],
			};
			mockAdapter.findController = findController;
			const executeNativeFindSpy = vi.fn(() => true);
			mockAdapter.executeNativeFind = executeNativeFindSpy;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			controller.search("this", "backward");
			executeNativeFindSpy.mockClear();

			findController.scrollMatchIntoView({ element: matchOnPage4, pageIndex: 3, matchIndex: 0 });

			// The backward search must start at the page 5 match, not the delivered one.
			expect(matchOnPage5.classList.contains("selected")).toBe(true);
			expect(matchOnPage4.classList.contains("selected")).toBe(false);
			expect(controller.state.activeIndex).toBe(4);
			expect(scrollBySpy).not.toHaveBeenCalled();
			expect(scrollToSpy).not.toHaveBeenCalled();

			// Advancing backward walks up to the page 4 match without a native round-trip.
			controller.advance("backward");
			expect(matchOnPage5.classList.contains("selected")).toBe(false);
			expect(matchOnPage4.classList.contains("selected")).toBe(true);
			expect(controller.state.activeIndex).toBe(3);
			expect(executeNativeFindSpy).not.toHaveBeenCalled();

			controller.destroy();
		});

		// Regression guard for the real-world failure: steering the selection is not
		// enough on its own. PDF.js rebuilds text-layer highlight spans from its own
		// internal selection on every updatetextlayermatches (and the plugin's own
		// counter handlers take PDF.js's cursor index), so a steering that is only
		// applied once at scrollMatchIntoView time is silently discarded a moment
		// later. The previous test only observed the instant of the intercepted call,
		// which is why it passed while the app still started the backward search at
		// the forward-biased match.
		const buildTrailingPageScenario = () => {
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100, bottom: 600, left: 0, right: 800, height: 500, width: 800,
			} as DOMRect);

			const page4 = pageElements.get(3)!;
			page4.getBoundingClientRect = () => ({
				top: -400, bottom: 560, left: 0, right: 800, height: 960, width: 800,
			} as DOMRect);

			const page5 = document.createElement("div");
			page5.className = "page";
			page5.setAttribute("data-page-number", "5");
			const textLayer5 = document.createElement("div");
			textLayer5.className = "textLayer";
			page5.appendChild(textLayer5);
			mockAdapter.containerEl.appendChild(page5);
			pageElements.set(5, page5);
			page5.getBoundingClientRect = () => ({
				top: 560, bottom: 1520, left: 0, right: 800, height: 960, width: 800,
			} as DOMRect);

			// Page 4 match: what PDF.js delivers for the backward search.
			const matchOnPage4 = document.createElement("span");
			matchOnPage4.className = "highlight selected";
			matchOnPage4.getBoundingClientRect = () => ({
				top: 300, bottom: 320, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page4.querySelector(".textLayer")?.appendChild(matchOnPage4);

			return { page4, page5, textLayer5, matchOnPage4 };
		};

		const captureAdapterEvents = () => {
			const handlers = new Map<string, Array<(evt: any) => void>>();
			mockAdapter.on = ((event: string, handler: any) => {
				const list = handlers.get(event) ?? [];
				list.push(handler);
				handlers.set(event, list);
				return () => { };
			}) as any;
			return (event: string, payload: any) => {
				for (const handler of handlers.get(event) ?? []) {
					handler(payload);
				}
			};
		};

		it("re-asserts the steered backward match when PDF.js re-renders its own selection", async () => {
			const { textLayer5, matchOnPage4 } = buildTrailingPageScenario();
			mockAdapter.getVisiblePageNumbers = () => [4];

			const matchOnPage5 = document.createElement("span");
			matchOnPage5.className = "highlight";
			matchOnPage5.getBoundingClientRect = () => ({
				top: 565, bottom: 585, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			textLayer5.appendChild(matchOnPage5);

			const findController: any = {
				scrollMatchIntoView: vi.fn(),
				_selected: { pageIdx: 3, matchIdx: 0 },
				pageMatches: [[10], [20], [30], [40], [50]],
			};
			mockAdapter.findController = findController;
			mockAdapter.executeNativeFind = vi.fn(() => true);
			const emit = captureAdapterEvents();

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);
			controller.search("this", "backward");
			findController.scrollMatchIntoView({ element: matchOnPage4, pageIndex: 3, matchIndex: 0 });
			expect(matchOnPage5.classList.contains("selected")).toBe(true);

			// PDF.js now rebuilds the highlights from its own selection: the spans are
			// re-created/re-marked for the match PDF.js delivered.
			matchOnPage5.classList.remove("selected");
			matchOnPage4.classList.add("selected");
			emit("updatetextlayermatches", { pageIndex: 3 });

			await vi.waitFor(() => {
				expect(matchOnPage5.classList.contains("selected")).toBe(true);
				expect(matchOnPage4.classList.contains("selected")).toBe(false);
			});

			controller.destroy();
		});

		it("re-evaluates the initial match when the trailing page's highlights mount after the search", async () => {
			const { textLayer5, matchOnPage4 } = buildTrailingPageScenario();
			mockAdapter.getVisiblePageNumbers = () => [4];

			// The trailing page's text layer has no mounted highlight yet, so at
			// steering time the only match the plugin can see is PDF.js's own.
			const findController: any = {
				scrollMatchIntoView: vi.fn(),
				_selected: { pageIdx: 3, matchIdx: 0 },
				pageMatches: [[10], [20], [30], [40], [50]],
			};
			mockAdapter.findController = findController;
			mockAdapter.executeNativeFind = vi.fn(() => true);
			const emit = captureAdapterEvents();

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);
			controller.search("this", "backward");
			findController.scrollMatchIntoView({ element: matchOnPage4, pageIndex: 3, matchIndex: 0 });

			// PDF.js renders its own selection for the delivered match (search()
			// cleared the previous classes). The trailing page's highlight does not
			// exist yet, so there is nothing better for the plugin to steer to and
			// PDF.js's choice stands.
			matchOnPage4.classList.add("selected");

			// The trailing page's highlight mounts when its text layer renders.
			const matchOnPage5 = document.createElement("span");
			matchOnPage5.className = "highlight";
			matchOnPage5.getBoundingClientRect = () => ({
				top: 565, bottom: 585, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			textLayer5.appendChild(matchOnPage5);
			emit("updatetextlayermatches", { pageIndex: 4 });

			await vi.waitFor(() => {
				expect(matchOnPage5.classList.contains("selected")).toBe(true);
				expect(matchOnPage4.classList.contains("selected")).toBe(false);
			});

			controller.destroy();
		});

		it("keeps the steered match index while PDF.js reports its own cursor", async () => {
			const { textLayer5, matchOnPage4 } = buildTrailingPageScenario();
			mockAdapter.getVisiblePageNumbers = () => [4];

			const matchOnPage5 = document.createElement("span");
			matchOnPage5.className = "highlight";
			matchOnPage5.getBoundingClientRect = () => ({
				top: 565, bottom: 585, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			textLayer5.appendChild(matchOnPage5);

			// Page 4 holds two matches, so PDF.js's own cursor (the first of them)
			// reports an index that differs from the steered one.
			const matchOnPage4Second = document.createElement("span");
			matchOnPage4Second.className = "highlight";
			matchOnPage4Second.getBoundingClientRect = () => ({
				top: 340, bottom: 360, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			matchOnPage4.parentElement?.appendChild(matchOnPage4Second);

			const findController: any = {
				scrollMatchIntoView: vi.fn(),
				_selected: { pageIdx: 3, matchIdx: 0 },
				pageMatches: [[10], [20], [30], [40, 41], [50]],
			};
			mockAdapter.findController = findController;
			mockAdapter.executeNativeFind = vi.fn(() => true);
			const emit = captureAdapterEvents();

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);
			controller.search("this", "backward");
			findController.scrollMatchIntoView({ element: matchOnPage4, pageIndex: 3, matchIndex: 0 });

			// The steered match is the trailing page's match: the 6th of 6.
			expect(matchOnPage5.classList.contains("selected")).toBe(true);
			expect(controller.state.activeIndex).toBe(5);

			// PDF.js reports its own cursor (4th of 6); the steered index must win
			// until the user takes over navigation.
			emit("updatefindmatchescount", { matchesCount: { current: 4, total: 6 } });
			expect(controller.state.activeIndex).toBe(5);
			expect(controller.state.totalMatchesCount).toBe(6);

			// Once the user advances, PDF.js's cursor drives the counter again.
			controller.advance("backward");
			emit("updatefindmatchescount", { matchesCount: { current: 4, total: 6 } });
			expect(controller.state.activeIndex).toBe(3);

			controller.destroy();
		});

		// A two-column page whose text-layer DOM order is NOT visual order. PDF.js
		// appends text-layer spans in content-stream order, so the right column can
		// come before the left in the DOM. The scan must order candidates by where
		// they are on screen, or it picks a match from the wrong column.
		const buildReorderedColumnsScenario = (direction: "forward" | "backward") => {
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100, bottom: 600, left: 0, right: 800, height: 500, width: 800,
			} as DOMRect);

			// Delivered match: on page 4, scrolled off above the viewport, so the
			// steering has to replace it with a visible page-5 match either way.
			const page4 = pageElements.get(3)!;
			page4.getBoundingClientRect = () => ({
				top: -400, bottom: 120, left: 0, right: 800, height: 520, width: 800,
			} as DOMRect);
			const deliveredMatch = document.createElement("span");
			deliveredMatch.className = "highlight selected";
			deliveredMatch.getBoundingClientRect = () => ({
				top: -80, bottom: -60, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page4.querySelector(".textLayer")?.appendChild(deliveredMatch);

			// Page 5 visible: left column match higher on screen, right column match
			// lower on screen. Both are visible.
			const page5 = document.createElement("div");
			page5.className = "page";
			page5.setAttribute("data-page-number", "5");
			const textLayer5 = document.createElement("div");
			textLayer5.className = "textLayer";
			page5.appendChild(textLayer5);
			mockAdapter.containerEl.appendChild(page5);
			pageElements.set(5, page5);
			page5.getBoundingClientRect = () => ({
				top: 120, bottom: 1120, left: 0, right: 800, height: 1000, width: 800,
			} as DOMRect);

			const leftColumnMatch = document.createElement("span");
			leftColumnMatch.className = "highlight";
			leftColumnMatch.getBoundingClientRect = () => ({
				top: 300, bottom: 320, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);

			const rightColumnMatch = document.createElement("span");
			rightColumnMatch.className = "highlight";
			rightColumnMatch.getBoundingClientRect = () => ({
				top: 520, bottom: 540, left: 520, right: 720, height: 20, width: 200,
			} as DOMRect);

			// Content-stream order: right column first.
			textLayer5.appendChild(rightColumnMatch);
			textLayer5.appendChild(leftColumnMatch);

			const findController: any = {
				scrollMatchIntoView: vi.fn(),
				_selected: { pageIdx: 3, matchIdx: 0 },
				pageMatches: [[10], [20], [30], [40], [50]],
			};
			mockAdapter.findController = findController;
			mockAdapter.getVisiblePageNumbers = () => [4, 5];
			mockAdapter.executeNativeFind = vi.fn(() => true);

			const controller = new PdfMatchController(mockAdapter, {
				...DEFAULT_SETTINGS,
				allMatchesDisplayMode: "always",
			});
			void direction;
			return {
				controller,
				findController,
				deliveredMatch,
				leftColumnMatch,
				rightColumnMatch,
			};
		};

		it("starts a backward search at the bottom-most visible match, not the DOM-last column", () => {
			const { controller, findController, deliveredMatch, leftColumnMatch, rightColumnMatch } =
				buildReorderedColumnsScenario("backward");

			controller.search("appearance", "backward");
			findController.scrollMatchIntoView({
				element: deliveredMatch,
				pageIndex: 3,
				matchIndex: 0,
			});

			// Bottom-most on screen is the right column match (top = 520 > 300),
			// even though the left column match comes last in the DOM.
			expect(rightColumnMatch.classList.contains("selected")).toBe(true);
			expect(leftColumnMatch.classList.contains("selected")).toBe(false);
			expect(deliveredMatch.classList.contains("selected")).toBe(false);

			controller.destroy();
		});

		it("starts a forward search at the top-most visible match, not the DOM-first column", () => {
			const { controller, findController, deliveredMatch, leftColumnMatch, rightColumnMatch } =
				buildReorderedColumnsScenario("forward");

			controller.search("appearance", "forward");
			findController.scrollMatchIntoView({
				element: deliveredMatch,
				pageIndex: 3,
				matchIndex: 0,
			});

			// Top-most on screen is the left column match (top = 300 < 520), even
			// though the right column match comes first in the DOM.
			expect(leftColumnMatch.classList.contains("selected")).toBe(true);
			expect(rightColumnMatch.classList.contains("selected")).toBe(false);
			expect(deliveredMatch.classList.contains("selected")).toBe(false);

			controller.destroy();
		});

		describe("continuing after the last accepted match", () => {
			// Page 5 spans screen y 120..1120 and x 0..800; the view shows y 100..600.
			// DOM (PDF.js match) order: right column (y 520), left column (y 300), lower left (y 400).
			const at = (top: number, left: number) => ({ pageNumber: 5, x: left / 800, y: (top - 120) / 1000 });
			const run = (direction: "forward" | "backward", startAfter: ReturnType<typeof at> | null) => {
				const scenario = buildReorderedColumnsScenario(direction);
				const lowerLeftMatch = document.createElement("span");
				lowerLeftMatch.className = "highlight";
				lowerLeftMatch.getBoundingClientRect = () => ({
					top: 400, bottom: 420, left: 100, right: 300, height: 20, width: 200,
				} as DOMRect);
				scenario.leftColumnMatch.parentElement!.appendChild(lowerLeftMatch);
				scenario.controller.startAfter = startAfter;
				scenario.controller.search("appearance", direction);
				scenario.findController.scrollMatchIntoView({
					element: scenario.deliveredMatch,
					pageIndex: 3,
					matchIndex: 0,
				});
				const selected = [scenario.leftColumnMatch, lowerLeftMatch, scenario.rightColumnMatch]
					.filter((el) => el.classList.contains("selected"));
				return { ...scenario, lowerLeftMatch, selected };
			};

			it("moves forward to the next match after the accepted one when it is still a match", () => {
				const { controller, lowerLeftMatch, selected } = run("forward", at(300, 100));
				expect(selected).toEqual([lowerLeftMatch]);

				// Accepting records this match as the next search's starting point.
				controller.accept();
				expect(controller.acceptedPosition).toMatchObject(at(400, 100));
			});

			it.each([
				// [accepted match, expected advances from the landed match 4 of 0..6]
				["forward", 5, 2],
				["forward", 6, 3],
				["forward", 3, 0],
				["backward", 4, 1],
				["backward", 5, 0],
			] as const)(
				"steps %s from where the search lands to the match after accepted match %i (%i advances)",
				async (direction, activeIndex, advances) => {
					const scenario = buildReorderedColumnsScenario(direction);
					const { controller, findController } = scenario;
					// The accepted match has no rendered highlight, and only some of the
					// page's matches do, so the match numbering, not the DOM, has to say
					// which match comes next.
					findController.pageMatches = [[10], [20], [30], [40], [50, 60, 70]];
					mockAdapter.getActiveFindMatchInfo = () => ({ pageIndex: 4, matchIndex: 0 });
					const advance = vi.spyOn(controller, "advance").mockImplementation(() => {});
					controller.startAfter = { ...at(450, 100), query: "appearance", activeIndex };
					controller.search("appearance", direction);
					findController.scrollMatchIntoView({ element: scenario.deliveredMatch, pageIndex: 3, matchIndex: 0 });

					await new Promise((resolve) => setTimeout(resolve, 0));
					expect(advance).toHaveBeenCalledTimes(advances);
					if (advances) expect(advance).toHaveBeenCalledWith(direction);
					controller.destroy();
				}
			);

			it("moves backward to the match before the accepted one in match order", () => {
				const { controller, leftColumnMatch, selected } = run("backward", at(400, 100));
				expect(selected).toEqual([leftColumnMatch]);
				controller.destroy();
			});

			it("takes the first match past the accepted position when that text no longer matches", () => {
				const { controller, lowerLeftMatch, selected } = run("forward", at(350, 100));
				expect(selected).toEqual([lowerLeftMatch]);
				controller.destroy();
			});

			it("falls back to the top-most visible match when the accepted match is out of view", () => {
				const { controller, leftColumnMatch, selected } = run("forward", at(700, 100));
				expect(selected).toEqual([leftColumnMatch]);
				controller.destroy();
			});

			it("steps past the accepted match when PDF.js has highlighted only that match", async () => {
				const scenario = buildReorderedColumnsScenario("forward");
				scenario.rightColumnMatch.remove();
				scenario.deliveredMatch.remove();
				const { controller, findController, leftColumnMatch } = scenario;
				const advance = vi.spyOn(controller, "advance").mockImplementation(() => {});
				controller.startAfter = at(300, 100);
				controller.search("appearance", "forward");
				leftColumnMatch.classList.add("selected");
				// PDF.js reports the text span holding the match, not the highlight itself.
				const textSpan = document.createElement("span");
				textSpan.className = "textLayerNode";
				leftColumnMatch.parentElement!.appendChild(textSpan);
				findController.scrollMatchIntoView({ element: textSpan, pageIndex: 4, matchIndex: 0 });

				expect(advance).not.toHaveBeenCalled();
				expect(leftColumnMatch.classList.contains("selected")).toBe(true);
				await new Promise((resolve) => setTimeout(resolve, 0));
				expect(advance).toHaveBeenCalledWith("forward");
				controller.destroy();
			});

			it("does not step past a delivered match that is not the accepted one", async () => {
				const scenario = buildReorderedColumnsScenario("forward");
				scenario.rightColumnMatch.remove();
				scenario.deliveredMatch.remove();
				const { controller, findController, leftColumnMatch } = scenario;
				const advance = vi.spyOn(controller, "advance").mockImplementation(() => {});
				controller.startAfter = at(200, 100);
				controller.search("appearance", "forward");
				leftColumnMatch.classList.add("selected");
				findController.scrollMatchIntoView({ element: leftColumnMatch, pageIndex: 4, matchIndex: 0 });

				await new Promise((resolve) => setTimeout(resolve, 0));
				expect(advance).not.toHaveBeenCalled();
				expect(leftColumnMatch.classList.contains("selected")).toBe(true);
				controller.destroy();
			});

			it("does not record a position when accepting with an empty query", () => {
				const { controller } = buildReorderedColumnsScenario("forward");
				controller.accept();
				expect(controller.acceptedPosition).toBeNull();
			});
		});

		it("requests all-match highlighting for the initial find so the steering can see every page", async () => {
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100, bottom: 600, left: 0, right: 800, height: 500, width: 800,
			} as DOMRect);

			// Page 4 fills the view and holds the match PDF.js delivers.
			const page4 = pageElements.get(3)!;
			page4.getBoundingClientRect = () => ({
				top: -400, bottom: 560, left: 0, right: 800, height: 960, width: 800,
			} as DOMRect);
			const deliveredMatch = document.createElement("span");
			deliveredMatch.className = "highlight";
			deliveredMatch.getBoundingClientRect = () => ({
				top: 300, bottom: 320, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page4.querySelector(".textLayer")?.appendChild(deliveredMatch);

			// Page 5 is only visible as a strip at the bottom, holding the match a
			// backward search must start from.
			const page5 = document.createElement("div");
			page5.className = "page";
			page5.setAttribute("data-page-number", "5");
			const textLayer5 = document.createElement("div");
			textLayer5.className = "textLayer";
			page5.appendChild(textLayer5);
			mockAdapter.containerEl.appendChild(page5);
			pageElements.set(5, page5);
			page5.getBoundingClientRect = () => ({
				top: 560, bottom: 1520, left: 0, right: 800, height: 960, width: 800,
			} as DOMRect);
			const trailingMatch = document.createElement("span");
			trailingMatch.className = "highlight";
			trailingMatch.getBoundingClientRect = () => ({
				top: 565, bottom: 585, left: 520, right: 720, height: 20, width: 200,
			} as DOMRect);

			const findController: any = {
				scrollMatchIntoView: vi.fn(),
				_selected: { pageIdx: 3, matchIdx: 0 },
				pageMatches: [[10], [20], [30], [40], [50]],
			};
			mockAdapter.findController = findController;
			const findSpy = vi.fn((_command: any) => true);
			mockAdapter.executeNativeFind = findSpy;
			mockAdapter.getVisiblePageNumbers = () => [4];

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);
			await controller.search("appearance", "backward");

			// PDF.js returns early in TextLayer._updateMatches for non-selected pages
			// unless highlightAll is set, so without this the plugin can only ever see
			// PDF.js's own match and the steering is a no-op.
			const initialFind = findSpy.mock.calls[0][0];
			expect(initialFind.highlightAll).toBe(true);

			// Mount exactly what PDF.js renders for that request, then let the
			// steering run.
			deliveredMatch.classList.add("selected");
			if (initialFind.highlightAll) {
				textLayer5.appendChild(trailingMatch);
			}
			findController.scrollMatchIntoView({
				element: deliveredMatch,
				pageIndex: 3,
				matchIndex: 0,
			});

			expect(trailingMatch.classList.contains("selected")).toBe(true);
			expect(deliveredMatch.classList.contains("selected")).toBe(false);

			controller.destroy();
		});

		// Regression guard for the failure observed in the Obsidian console log:
		// PDF.js scrolls the viewer to its own match before the plugin gets to steer
		// (findController.scrollMatchIntoView is never called, so only the
		// text-layer-driven re-assert runs). Judging "visible" against the live
		// scroll position then made PDF.js's own match look like the correct
		// bottom-most visible one, and every later attempt confirmed it instead of
		// correcting it. The captured search-time view must govern instead.
		const buildScrolledAwayScenario = (direction: "forward" | "backward") => {
			const CONTAINER_TOP = 100;
			const CONTAINER_HEIGHT = 500;
			let scrollTop = 1000;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: CONTAINER_TOP,
				bottom: CONTAINER_TOP + CONTAINER_HEIGHT,
				left: 0,
				right: 800,
				height: CONTAINER_HEIGHT,
				width: 800,
			} as DOMRect);
			Object.defineProperty(mockAdapter.containerEl, "scrollTop", {
				get: () => scrollTop,
				set: (value: number) => {
					scrollTop = value;
				},
				configurable: true,
			});

			// Screen rect for an element at a fixed document-space position; it moves
			// as the container scrolls, exactly like a real page does.
			const screenRect = (docTop: number, docBottom: number, left: number, right: number) => ({
				top: docTop - scrollTop + CONTAINER_TOP,
				bottom: docBottom - scrollTop + CONTAINER_TOP,
				left,
				right,
				height: docBottom - docTop,
				width: right - left,
			} as DOMRect);

			// PDF.js's own choice, and the match the user wants, live on different
			// pages. Document-space positions are chosen so the desired match is the
			// extremum of the search-time view and PDF.js's match is not.
			const deliveredDoc = direction === "backward" ? [350, 370] : [1600, 1620];
			const desiredDoc = direction === "backward" ? [1400, 1420] : [1050, 1070];

			const deliveredPage = document.createElement("div");
			deliveredPage.className = "page";
			deliveredPage.setAttribute("data-page-number", "3");
			const deliveredLayer = document.createElement("div");
			deliveredLayer.className = "textLayer";
			deliveredPage.appendChild(deliveredLayer);
			mockAdapter.containerEl.appendChild(deliveredPage);
			pageElements.set(3, deliveredPage);
			const deliveredMatch = document.createElement("span");
			deliveredMatch.className = "highlight selected";
			deliveredMatch.getBoundingClientRect = () => screenRect(deliveredDoc[0], deliveredDoc[1], 100, 300);
			deliveredLayer.appendChild(deliveredMatch);

			const desiredPage = document.createElement("div");
			desiredPage.className = "page";
			desiredPage.setAttribute("data-page-number", "5");
			const desiredLayer = document.createElement("div");
			desiredLayer.className = "textLayer";
			desiredPage.appendChild(desiredLayer);
			mockAdapter.containerEl.appendChild(desiredPage);
			pageElements.set(5, desiredPage);

			const findController: any = {
				scrollMatchIntoView: vi.fn(),
				_selected: { pageIdx: 2, matchIdx: 0 },
				pageMatches: [[10], [20], [30], [40], [50]],
			};
			mockAdapter.findController = findController;
			mockAdapter.getVisiblePageNumbers = () => [3, 5];
			mockAdapter.executeNativeFind = vi.fn(() => true);

			const emit = captureAdapterEvents();
			const controller = new PdfMatchController(mockAdapter, {
				...DEFAULT_SETTINGS,
				allMatchesDisplayMode: "always",
			});

			return {
				controller,
				emit,
				deliveredMatch,
				desiredLayer,
				scrollBySpy: vi.fn(),
				desiredMatchFactory: () => {
					const el = document.createElement("span");
					el.className = "highlight";
					el.getBoundingClientRect = () => screenRect(desiredDoc[0], desiredDoc[1], 520, 720);
					return el;
				},
				scrollTo: (value: number) => {
					scrollTop = value;
				},
			};
		};

		it("ignores PDF.js's own scroll when choosing the bottom-most match for a backward search", async () => {
			const { controller, emit, deliveredMatch, desiredLayer, desiredMatchFactory, scrollTo } =
				buildScrolledAwayScenario("backward");

			// The user searches while looking at the view at document position 1000.
			controller.search("appearance", "backward");

			// PDF.js scrolls the viewer to its own match and renders it; only that
			// match exists in the DOM at this point.
			scrollTo(200);
			deliveredMatch.classList.add("selected");

			// The match the user expects mounts later, now far off-screen.
			const desiredMatch = desiredMatchFactory();
			desiredLayer.appendChild(desiredMatch);
			emit("updatetextlayermatches", { pageIndex: 4 });

			// The search-time view decides: the desired match was the bottom-most
			// match visible then, even though it is off-screen now.
			await vi.waitFor(() => {
				expect(desiredMatch.classList.contains("selected")).toBe(true);
				expect(deliveredMatch.classList.contains("selected")).toBe(false);
			});

			controller.destroy();
		});

		it("ignores PDF.js's own scroll when choosing the top-most match for a forward search", async () => {
			const { controller, emit, deliveredMatch, desiredLayer, desiredMatchFactory, scrollTo } =
				buildScrolledAwayScenario("forward");

			controller.search("appearance", "forward");

			// PDF.js scrolls down to its own match; the wanted match is now above the
			// viewport.
			scrollTo(1200);
			deliveredMatch.classList.add("selected");

			const desiredMatch = desiredMatchFactory();
			desiredLayer.appendChild(desiredMatch);
			emit("updatetextlayermatches", { pageIndex: 4 });

			// The search-time view decides: the wanted match was the top-most match
			// visible then, even though it is off-screen now.
			await vi.waitFor(() => {
				expect(desiredMatch.classList.contains("selected")).toBe(true);
				expect(deliveredMatch.classList.contains("selected")).toBe(false);
			});

			controller.destroy();
		});

		it("scrolls the view back to the steered match when PDF.js moved it away", async () => {
			const {
				controller,
				emit,
				deliveredMatch,
				desiredLayer,
				desiredMatchFactory,
				scrollTo,
				scrollBySpy,
			} = buildScrolledAwayScenario("backward");
			mockAdapter.containerEl.scrollBy = scrollBySpy;

			// Search starts with the view at document position 1000 (window 1000-1500).
			controller.search("appearance", "backward");

			// PDF.js scrolls to its own match, taking the wanted match off-screen
			// (its document position is 1400; at scrollTop 200 it sits at screen 1300).
			scrollTo(200);
			deliveredMatch.classList.add("selected");

			const desiredMatch = desiredMatchFactory();
			desiredLayer.appendChild(desiredMatch);
			scrollBySpy.mockClear();
			emit("updatetextlayermatches", { pageIndex: 4 });

			await vi.waitFor(() => {
				expect(desiredMatch.classList.contains("selected")).toBe(true);
			});
			// The corrective scroll must bring the match back towards the viewport
			// (it currently starts at screen 1300 with the viewport ending at 600).
			await vi.waitFor(() => {
				expect(scrollBySpy).toHaveBeenCalled();
			});
			const delta = scrollBySpy.mock.calls[0][0];
			expect(delta.top).toBeGreaterThan(0);
			expect(delta.behavior).toBe("auto");

			controller.destroy();
		});

		it("does not scroll when the steered match is already on screen", async () => {
			const { controller, emit, deliveredMatch, desiredLayer, desiredMatchFactory, scrollBySpy } =
				buildScrolledAwayScenario("backward");
			mockAdapter.containerEl.scrollBy = scrollBySpy;

			controller.search("appearance", "backward");
			// No PDF.js scroll: the wanted match (document 1400) is on screen at
			// scrollTop 1000, i.e. screen 500-520 inside the 100-600 viewport.
			deliveredMatch.classList.add("selected");

			const desiredMatch = desiredMatchFactory();
			desiredLayer.appendChild(desiredMatch);
			emit("updatetextlayermatches", { pageIndex: 4 });

			await vi.waitFor(() => {
				expect(desiredMatch.classList.contains("selected")).toBe(true);
			});
			expect(scrollBySpy).not.toHaveBeenCalled();

			controller.destroy();
		});

		it("suppresses PDF.js page jumps to its own match while the search is being steered", () => {
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100, bottom: 600, left: 0, right: 800, height: 500, width: 800,
			} as DOMRect);

			const originalScrollPageIntoView = vi.fn();
			const pdfViewer: any = {
				_scrollIntoView: vi.fn(),
				scrollPageIntoView: originalScrollPageIntoView,
			};
			mockAdapter.pdfViewer = pdfViewer;
			mockAdapter.findController = { _selected: { pageIdx: 0, matchIdx: 0 } };
			mockAdapter.executeNativeFind = vi.fn(() => true);

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);
			controller.search("appearance", "backward");
			// Simulate the state left by a completed steering decision.
			(controller as any).steeredPageNumber = 5;
			(controller as any).initialSteerWindowOpen = true;
			(controller as any).userHasManuallyScrolled = false;

			// PDF.js jumping to its own match (page 3) is suppressed, so the view
			// stays where the steered match is.
			pdfViewer.scrollPageIntoView({ pageNumber: 3 });
			expect(originalScrollPageIntoView).not.toHaveBeenCalled();

			// A jump to the steered page itself is still allowed through.
			pdfViewer.scrollPageIntoView({ pageNumber: 5 });
			expect(originalScrollPageIntoView).toHaveBeenCalledTimes(1);
			expect(originalScrollPageIntoView).toHaveBeenCalledWith({ pageNumber: 5 });

			controller.destroy();
		});

		it("suppresses PDF.js _scrollIntoView page jumps while the search is being steered", () => {
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100, bottom: 600, left: 0, right: 800, height: 500, width: 800,
			} as DOMRect);

			const originalScrollIntoView = vi.fn();
			const pdfViewer: any = {
				_scrollIntoView: originalScrollIntoView,
				scrollPageIntoView: vi.fn(),
			};
			mockAdapter.pdfViewer = pdfViewer;
			mockAdapter.findController = { _selected: { pageIdx: 0, matchIdx: 0 } };
			mockAdapter.executeNativeFind = vi.fn(() => true);

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Simulate the state left by a completed steering decision.
			(controller as any).steeredPageNumber = 5;
			(controller as any).initialSteerWindowOpen = true;
			(controller as any).userHasManuallyScrolled = false;

			// A jump to any other page is suppressed, so the view stays on the
			// steered match.
			pdfViewer._scrollIntoView({ pageDiv: pageElements.get(3)! });
			expect(originalScrollIntoView).not.toHaveBeenCalled();

			// A jump whose target page cannot be determined is suppressed too.
			pdfViewer._scrollIntoView({});
			expect(originalScrollIntoView).not.toHaveBeenCalled();

			// A jump to the steered page itself is still allowed through.
			const page5 = document.createElement("div");
			page5.className = "page";
			page5.setAttribute("data-page-number", "5");
			mockAdapter.containerEl.appendChild(page5);
			pdfViewer._scrollIntoView({ pageDiv: page5 });
			expect(originalScrollIntoView).toHaveBeenCalledTimes(1);

			controller.destroy();
		});

		it("resolves a wrapped match to its head fragment and selects every fragment of it", () => {
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100, bottom: 600, left: 0, right: 800, height: 500, width: 800,
			} as DOMRect);

			const page3 = pageElements.get(3)!;
			page3.getBoundingClientRect = () => ({
				top: -400, bottom: 560, left: 0, right: 800, height: 960, width: 800,
			} as DOMRect);

			// PDF.js's own choice sits below the wrapped match on screen.
			const deliveredMatch = document.createElement("span");
			deliveredMatch.className = "highlight selected";
			deliveredMatch.getBoundingClientRect = () => ({
				top: 540, bottom: 560, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);

			// The match the steering must pick wraps across lines: begin/middle/end
			// fragments in DOM order, with the middle fragment physically topmost,
			// so the geometry scan hits a non-head fragment first.
			const begin = document.createElement("span");
			begin.className = "highlight begin";
			begin.getBoundingClientRect = () => ({
				top: 500, bottom: 520, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			const middle = document.createElement("span");
			middle.className = "highlight middle";
			middle.getBoundingClientRect = () => ({
				top: 480, bottom: 500, left: 320, right: 520, height: 20, width: 200,
			} as DOMRect);
			const end = document.createElement("span");
			end.className = "highlight end";
			end.getBoundingClientRect = () => ({
				top: 520, bottom: 540, left: 100, right: 260, height: 20, width: 160,
			} as DOMRect);

			const layer3 = page3.querySelector(".textLayer")!;
			layer3.appendChild(begin);
			layer3.appendChild(middle);
			layer3.appendChild(end);
			layer3.appendChild(deliveredMatch);

			const findController: any = {
				scrollMatchIntoView: vi.fn(),
				_selected: { pageIdx: 2, matchIdx: 0 },
				pageMatches: [[10], [20], [30, 31]],
			};
			mockAdapter.findController = findController;
			mockAdapter.getVisiblePageNumbers = () => [3];
			mockAdapter.executeNativeFind = vi.fn(() => true);

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);
			controller.search("appearance", "forward");
			findController.scrollMatchIntoView({ element: deliveredMatch, pageIndex: 2, matchIndex: 0 });

			// The scan hits the topmost fragment (middle), but the selection must
			// resolve to the head and cover the whole wrapped match.
			expect(begin.classList.contains("selected")).toBe(true);
			expect(middle.classList.contains("selected")).toBe(true);
			expect(end.classList.contains("selected")).toBe(true);
			expect(deliveredMatch.classList.contains("selected")).toBe(false);
			// Counter: one match on each of pages 1-2 (pageMatches lengths), and
			// the steered head is index 0 of page 3's matches.
			expect(controller.state.activeIndex).toBe(2);

			controller.destroy();
		});

		it("keeps the steered match index when PDF.js reports its cursor via updatefindcontrolstate", () => {
			const { textLayer5, matchOnPage4 } = buildTrailingPageScenario();
			mockAdapter.getVisiblePageNumbers = () => [4];

			const matchOnPage5 = document.createElement("span");
			matchOnPage5.className = "highlight";
			matchOnPage5.getBoundingClientRect = () => ({
				top: 565, bottom: 585, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			textLayer5.appendChild(matchOnPage5);

			const findController: any = {
				scrollMatchIntoView: vi.fn(),
				_selected: { pageIdx: 3, matchIdx: 0 },
				pageMatches: [[10], [20], [30], [40], [50]],
			};
			mockAdapter.findController = findController;
			mockAdapter.executeNativeFind = vi.fn(() => true);
			const emit = captureAdapterEvents();

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);
			controller.search("this", "backward");
			findController.scrollMatchIntoView({ element: matchOnPage4, pageIndex: 3, matchIndex: 0 });

			expect(matchOnPage5.classList.contains("selected")).toBe(true);
			expect(controller.state.activeIndex).toBe(4);

			// The second cursor event PDF.js emits must not snap the counter back
			// to PDF.js's own choice either.
			emit("updatefindcontrolstate", { matchesCount: { current: 1, total: 5 } });
			expect(controller.state.activeIndex).toBe(4);
			expect(controller.state.totalMatchesCount).toBe(5);

			controller.destroy();
		});

		// Regression guard for the steering-window contract: the frozen search-time
		// view is only valid until the user scrolls. Latching the manual scroll
		// without discarding the frozen window made the NEXT keystroke re-open the
		// steering against the stale window and snap the view back to where the
		// query started, undoing the user's own scroll.
		it("re-captures the search-time view when the user scrolls away and keeps typing", async () => {
			const { controller, emit, deliveredMatch, desiredLayer, desiredMatchFactory, scrollTo, scrollBySpy } =
				buildScrolledAwayScenario("backward");
			mockAdapter.containerEl.scrollBy = scrollBySpy;

			// The user searches while looking at document position 1000 (window
			// 1000-1500); the desired match (doc 1400) is the bottom-most visible
			// one and gets steered.
			controller.search("appearance", "backward");
			const desiredMatch = desiredMatchFactory();
			desiredLayer.appendChild(desiredMatch);
			emit("updatetextlayermatches", { pageIndex: 4 });
			await vi.waitFor(() => {
				expect(desiredMatch.classList.contains("selected")).toBe(true);
			});

			// The user scrolls away. This must end the steering window and discard
			// the frozen search-time view.
			scrollTo(2000);
			mockAdapter.containerEl.dispatchEvent(new Event("wheel", { bubbles: true, cancelable: true }));
			expect(controller.userHasManuallyScrolled).toBe(true);
			expect((controller as any).initialSteerWindowOpen).toBe(false);
			expect((controller as any).steerWindowStart).toBeUndefined();

			// A match in the NEW view mounts; the next keystroke must steer from the
			// re-captured window (2000-2500), not snap back to the stale one.
			const newViewMatch = document.createElement("span");
			newViewMatch.className = "highlight";
			newViewMatch.getBoundingClientRect = () => ({
				top: 200, bottom: 220, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			desiredLayer.appendChild(newViewMatch);

			controller.search("appearances", "backward");
			emit("updatetextlayermatches", { pageIndex: 4 });

			await vi.waitFor(() => {
				expect(newViewMatch.classList.contains("selected")).toBe(true);
			});
			expect(desiredMatch.classList.contains("selected")).toBe(false);
			expect(deliveredMatch.classList.contains("selected")).toBe(false);

			controller.destroy();
		});

		it("coalesces same-frame PDF.js events into a single steering re-assert", async () => {
			const { textLayer5, matchOnPage4 } = buildTrailingPageScenario();
			mockAdapter.getVisiblePageNumbers = () => [4];

			const matchOnPage5 = document.createElement("span");
			matchOnPage5.className = "highlight";
			matchOnPage5.getBoundingClientRect = () => ({
				top: 565, bottom: 585, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			textLayer5.appendChild(matchOnPage5);

			const findController: any = {
				scrollMatchIntoView: vi.fn(),
				_selected: { pageIdx: 3, matchIdx: 0 },
				pageMatches: [[10], [20], [30], [40], [50]],
			};
			mockAdapter.findController = findController;
			mockAdapter.executeNativeFind = vi.fn(() => true);
			const emit = captureAdapterEvents();

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);
			const reassertSpy = vi.spyOn(controller as any, "reassertInitialSteering");

			controller.search("this", "backward");
			findController.scrollMatchIntoView({ element: matchOnPage4, pageIndex: 3, matchIndex: 0 });
			expect(matchOnPage5.classList.contains("selected")).toBe(true);
			reassertSpy.mockClear();

			// Three events in the same frame: the re-assert (a full document scan)
			// must run once, not once per event.
			emit("updatetextlayermatches", { pageIndex: 3 });
			emit("updatetextlayermatches", { pageIndex: 4 });
			emit("updatefindmatchescount", { matchesCount: { current: 4, total: 5 } });

			await vi.waitFor(() => {
				expect(reassertSpy).toHaveBeenCalledTimes(1);
			});
			expect(matchOnPage5.classList.contains("selected")).toBe(true);

			controller.destroy();
		});

		it("keeps every match rendered when advancing in on-demand mode so demand-peek still works", async () => {
			const findSpy = vi.fn((_command: any) => true);
			mockAdapter.executeNativeFind = findSpy;
			mockAdapter.findController = { _selected: { pageIdx: 0, matchIdx: 0 } };

			const controller = new PdfMatchController(mockAdapter, {
				...DEFAULT_SETTINGS,
				allMatchesDisplayMode: "on-demand",
			});
			await controller.search("appearance");
			expect(findSpy.mock.calls[0][0].highlightAll).toBe(true);

			findSpy.mockClear();
			controller.advance("forward");

			// The advance re-find must not drop the match spans: the demand-peek
			// toggle is CSS-only and has nothing to reveal otherwise.
			expect(findSpy).toHaveBeenCalled();
			for (const cmd of findSpy.mock.calls.map((c) => c[0])) {
				expect(cmd.highlightAll).toBe(true);
			}

			controller.destroy();
		});

		it("handles multiple intermediate pending steered matches sequentially before resuming native find", () => {
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100, bottom: 600, left: 0, right: 800, height: 500, width: 800,
			} as DOMRect);

			const page3 = pageElements.get(3)!;
			page3.getBoundingClientRect = () => ({
				top: -200, bottom: 250, left: 0, right: 800, height: 450, width: 800,
			} as DOMRect);

			const page4 = document.createElement("div");
			page4.className = "page";
			page4.setAttribute("data-page-number", "4");
			const textLayer4 = document.createElement("div");
			textLayer4.className = "textLayer";
			page4.appendChild(textLayer4);
			mockAdapter.containerEl.appendChild(page4);
			pageElements.set(4, page4);

			page4.getBoundingClientRect = () => ({
				top: 250, bottom: 850, left: 0, right: 800, height: 600, width: 800,
			} as DOMRect);

			mockAdapter.getVisiblePageNumbers = () => [3, 4];

			// Match 15 (Page 3)
			const match15 = document.createElement("span");
			match15.className = "highlight";
			match15.getBoundingClientRect = () => ({
				top: 120, bottom: 140, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page3.querySelector(".textLayer")?.appendChild(match15);

			// Match 16 (Page 3)
			const match16 = document.createElement("span");
			match16.className = "highlight";
			match16.getBoundingClientRect = () => ({
				top: 180, bottom: 200, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page3.querySelector(".textLayer")?.appendChild(match16);

			// Match 17 (Page 4) - delivered
			const match17 = document.createElement("span");
			match17.className = "highlight";
			match17.getBoundingClientRect = () => ({
				top: 350, bottom: 370, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			textLayer4.appendChild(match17);

			const findController: any = {
				scrollMatchIntoView: vi.fn(),
				pageMatches: [[], [], [10, 20], [30]],
			};
			mockAdapter.findController = findController;
			const executeNativeFindSpy = vi.fn();
			mockAdapter.executeNativeFind = executeNativeFindSpy;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Initial search steers to Match 15; queues [match16, match17]
			controller.search("this");
			findController.scrollMatchIntoView({
				element: match17,
				pageIndex: 3,
				matchIndex: 0,
			});

			expect(match15.classList.contains("selected")).toBe(true);
			expect(controller.state.activeIndex).toBe(0);

			// Advance 1 -> consumes Match 16 from queue, no native find
			executeNativeFindSpy.mockClear();
			controller.advance("forward");
			expect(match15.classList.contains("selected")).toBe(false);
			expect(match16.classList.contains("selected")).toBe(true);
			expect(match17.classList.contains("selected")).toBe(false);
			expect(controller.state.activeIndex).toBe(1);
			expect(executeNativeFindSpy).not.toHaveBeenCalled();

			// Advance 2 -> consumes Match 17 from queue, no native find
			controller.advance("forward");
			expect(match16.classList.contains("selected")).toBe(false);
			expect(match17.classList.contains("selected")).toBe(true);
			expect(controller.state.activeIndex).toBe(2);
			expect(executeNativeFindSpy).not.toHaveBeenCalled();

			// Advance 3 -> queue is empty, now calls native find with type: "again"
			controller.advance("forward");
			expect(executeNativeFindSpy).toHaveBeenCalledTimes(1);
			expect(executeNativeFindSpy).toHaveBeenCalledWith(
				expect.objectContaining({ type: "again", findPrevious: false })
			);

			controller.destroy();
		});

		it("clears pendingSteeredMatches when search query is changed or reset", () => {
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100, bottom: 600, left: 0, right: 800, height: 500, width: 800,
			} as DOMRect);

			const page3 = pageElements.get(3)!;
			page3.getBoundingClientRect = () => ({
				top: -200, bottom: 250, left: 0, right: 800, height: 450, width: 800,
			} as DOMRect);

			const page4 = document.createElement("div");
			page4.className = "page";
			page4.setAttribute("data-page-number", "4");
			const textLayer4 = document.createElement("div");
			textLayer4.className = "textLayer";
			page4.appendChild(textLayer4);
			mockAdapter.containerEl.appendChild(page4);
			pageElements.set(4, page4);

			page4.getBoundingClientRect = () => ({
				top: 250, bottom: 850, left: 0, right: 800, height: 600, width: 800,
			} as DOMRect);

			mockAdapter.getVisiblePageNumbers = () => [3, 4];

			const match16 = document.createElement("span");
			match16.className = "highlight";
			match16.getBoundingClientRect = () => ({
				top: 150, bottom: 170, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page3.querySelector(".textLayer")?.appendChild(match16);

			const match17 = document.createElement("span");
			match17.className = "highlight";
			match17.getBoundingClientRect = () => ({
				top: 350, bottom: 370, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			textLayer4.appendChild(match17);

			const findController: any = {
				scrollMatchIntoView: vi.fn(),
				pageMatches: [[], [], [10], [20]],
			};
			mockAdapter.findController = findController;
			const executeNativeFindSpy = vi.fn();
			mockAdapter.executeNativeFind = executeNativeFindSpy;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// 1. Initial search populates pendingSteeredMatches
			controller.search("this");
			findController.scrollMatchIntoView({
				element: match17,
				pageIndex: 3,
				matchIndex: 0,
			});

			// 2. User searches for a new query
			executeNativeFindSpy.mockClear();
			controller.search("other");

			// 3. User calls advance("forward") on the new query:
			// It must NOT replay the old queued match17; it must call executeNativeFind
			controller.advance("forward");
			expect(executeNativeFindSpy).toHaveBeenCalledWith(
				expect.objectContaining({ type: "again", query: "other" })
			);

			controller.destroy();
		});

		it("does not steer during advance() and advances to next match even across page boundary", () => {
			const scrollBySpy = vi.fn();
			const scrollToSpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.scrollTo = scrollToSpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100, bottom: 600, left: 0, right: 800, height: 500, width: 800,
			} as DOMRect);

			const page3 = pageElements.get(3)!;
			page3.getBoundingClientRect = () => ({
				top: -200, bottom: 250, left: 0, right: 800, height: 450, width: 800,
			} as DOMRect);

			const page4 = document.createElement("div");
			page4.className = "page";
			page4.setAttribute("data-page-number", "4");
			const textLayer4 = document.createElement("div");
			textLayer4.className = "textLayer";
			page4.appendChild(textLayer4);
			mockAdapter.containerEl.appendChild(page4);
			pageElements.set(4, page4);

			page4.getBoundingClientRect = () => ({
				top: 250, bottom: 850, left: 0, right: 800, height: 600, width: 800,
			} as DOMRect);

			mockAdapter.getVisiblePageNumbers = () => [3, 4];

			const match14 = document.createElement("span");
			match14.className = "highlight selected";
			match14.getBoundingClientRect = () => ({
				top: 150, bottom: 170, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page3.querySelector(".textLayer")?.appendChild(match14);

			const match17 = document.createElement("span");
			match17.className = "highlight";
			match17.getBoundingClientRect = () => ({
				top: 350, bottom: 370, left: 100, right: 300, height: 20, width: 200,
			} as DOMRect);
			page4.querySelector(".textLayer")?.appendChild(match17);

			const findController: any = {
				scrollMatchIntoView: vi.fn(),
				_selected: { pageIdx: 2, matchIdx: 0 },
				selected: { pageIdx: 2, matchIdx: 0 },
			};
			mockAdapter.findController = findController;
			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// User is already on match 14 and presses next match
			controller.advance("forward");

			// PDF.js advances to match 17 on page 4
			match14.classList.remove("selected");
			match17.classList.add("selected");
			findController.scrollMatchIntoView({
				element: match17,
				pageIndex: 3,
				matchIndex: 0,
			});

			// Since it's advance(), initial search steering must NOT pull selection back to match14!
			expect(match17.classList.contains("selected")).toBe(true);
			expect(match14.classList.contains("selected")).toBe(false);
			// And since match17 is already on screen, no scroll occurs
			expect(scrollBySpy).not.toHaveBeenCalled();
			expect(scrollToSpy).not.toHaveBeenCalled();

			controller.destroy();
		});

		it("does not scroll when match is near the edge but still fully within view", () => {
			const scrollBySpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 0,
				right: 800,
				height: 500,
				width: 800,
			} as DOMRect);

			const matchEl = document.createElement("span");
			matchEl.className = "highlight selected";
			// Match at [105, 125] - within 5px of top edge, but fully inside [100, 600]
			// Match at [5, 55] - within 5px of left edge, but fully inside [0, 800]
			// Position match well within the padding buffer (10px from edges)
			matchEl.getBoundingClientRect = () => ({
				top: 110,
				bottom: 130,
				left: 10,
				right: 60,
				height: 20,
				width: 50,
			} as DOMRect);
			mockAdapter.containerEl.appendChild(matchEl);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Trigger intercepted scrollMatchIntoView
			findController.scrollMatchIntoView({ element: matchEl, pageIndex: 0, matchIndex: 0 });

			// Must not scroll because match is already fully in view!
			expect(scrollBySpy).not.toHaveBeenCalled();
			controller.destroy();
		});

		it("scrolls with minimal delta vertically when match is partially off-screen at bottom edge", () => {
			const scrollBySpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 0,
				right: 800,
				height: 500,
				width: 800,
			} as DOMRect);

			const matchEl = document.createElement("span");
			matchEl.className = "highlight selected";
			// Match [590, 610] - clipped at bottom edge (bottom 610 > 600)
			matchEl.getBoundingClientRect = () => ({
				top: 590,
				bottom: 610,
				left: 50,
				right: 150,
				height: 20,
				width: 100,
			} as DOMRect);
			mockAdapter.containerEl.appendChild(matchEl);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Trigger intercepted scrollMatchIntoView with clipped match
			findController.scrollMatchIntoView({ element: matchEl, pageIndex: 0, matchIndex: 0 });

			// Minimal delta with padding: 610 - (600 - 8) = 18
			expect(scrollBySpy).toHaveBeenCalledWith({
				left: 0,
				top: 18,
				behavior: "smooth",
			});
			controller.destroy();
		});

		it("scrolls to center match vertically when match is entirely off-screen vertically", () => {
			const scrollBySpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 0,
				right: 800,
				height: 500,
				width: 800,
			} as DOMRect);

			const matchEl = document.createElement("span");
			matchEl.className = "highlight selected";
			// Match entirely off-screen at bottom: top at 700, bottom at 720 (container is [100, 600])
			matchEl.getBoundingClientRect = () => ({
				top: 700,
				bottom: 720,
				left: 50,
				right: 150,
				height: 20,
				width: 100,
			} as DOMRect);
			mockAdapter.containerEl.appendChild(matchEl);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Advance to next match: entirely off-screen -> centers match
			// match center = 710, container center = 350 -> deltaY = 710 - 350 = 360
			controller.advance("forward");
			findController.scrollMatchIntoView({ element: matchEl, pageIndex: 0, matchIndex: 1 });

			expect(scrollBySpy).toHaveBeenCalledWith({
				left: 0,
				top: 360,
				behavior: "smooth",
			});
			controller.destroy();
		});

		it("scrolls horizontally with minimal delta when match is partially off-screen horizontally (e.g. when zoomed)", () => {
			const scrollBySpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 0,
				right: 800,
				height: 500,
				width: 800,
			} as DOMRect);

			const matchEl = document.createElement("span");
			matchEl.className = "highlight selected";
			// Match is vertically visible ([200, 220]), but extends past right edge (left 780, right 850 > 800)
			matchEl.getBoundingClientRect = () => ({
				top: 200,
				bottom: 220,
				left: 780,
				right: 850,
				height: 20,
				width: 70,
			} as DOMRect);
			mockAdapter.containerEl.appendChild(matchEl);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Trigger intercepted scrollMatchIntoView with horizontally off-screen match
			// Minimal scroll with padding: deltaX = 850 - (800 - 8) = 58, deltaY = 0 (already visible vertically)
			findController.scrollMatchIntoView({ element: matchEl, pageIndex: 0, matchIndex: 0 });

			expect(scrollBySpy).toHaveBeenCalledWith({
				left: 58,
				top: 0,
				behavior: "smooth",
			});
			controller.destroy();
		});

		it("scrolls and centers horizontally and vertically when match is entirely off-screen horizontally (e.g. when zoomed)", () => {
			const scrollBySpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 0,
				right: 800,
				height: 500,
				width: 800,
			} as DOMRect);

			const matchEl = document.createElement("span");
			matchEl.className = "highlight selected";
			// Match is at left 850, right 920 (> 800) -> entirely off-screen horizontally
			matchEl.getBoundingClientRect = () => ({
				top: 200,
				bottom: 220,
				left: 850,
				right: 920,
				height: 20,
				width: 70,
			} as DOMRect);
			mockAdapter.containerEl.appendChild(matchEl);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			controller.advance("forward");
			findController.scrollMatchIntoView({ element: matchEl, pageIndex: 0, matchIndex: 1 });

			// Entirely off-screen -> centers both axes
			// Target X center: 885, Container X center: 400 -> deltaX = 485
			// Target Y center: 210, Container Y center: 350 -> deltaY = -140
			expect(scrollBySpy).toHaveBeenCalledWith({
				left: 485,
				top: -140,
				behavior: "smooth",
			});
			controller.destroy();
		});

		it("scrolls with minimal delta vertically when advancing backward to a match partially clipped at top edge", () => {
			const scrollBySpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 0,
				right: 800,
				height: 500,
				width: 800,
			} as DOMRect);

			const matchEl = document.createElement("span");
			matchEl.className = "highlight selected";
			// Match [90, 110] - clipped at top edge (top 90 < 100)
			matchEl.getBoundingClientRect = () => ({
				top: 90,
				bottom: 110,
				left: 50,
				right: 150,
				height: 20,
				width: 100,
			} as DOMRect);
			mockAdapter.containerEl.appendChild(matchEl);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			controller.advance("backward");
			findController.scrollMatchIntoView({ element: matchEl, pageIndex: 0, matchIndex: 0 });

			// Minimal delta with padding: 90 - (100 + 8) = -18
			expect(scrollBySpy).toHaveBeenCalledWith({
				left: 0,
				top: -18,
				behavior: "smooth",
			});
			controller.destroy();
		});

		it("vertically and horizontally centers when navigating to an off-screen page match that lands near the bottom edge", () => {
			const scrollBySpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 0,
				right: 800,
				height: 500,
				width: 800,
			} as DOMRect);

			const listeners = new Map<string, ((...args: any[]) => void)[]>();
			mockAdapter.on = (event: string, handler: any) => {
				if (!listeners.has(event)) listeners.set(event, []);
				listeners.get(event)!.push(handler);
				return () => { };
			};

			const page3 = pageElements.get(3)!;
			// Page 3 is initially off-screen
			page3.getBoundingClientRect = () => ({
				top: 1000,
				bottom: 1800,
				left: 0,
				right: 800,
				height: 800,
				width: 800,
			} as DOMRect);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Advance to next match on page 3 (which is off-screen)
			findController.scrollMatchIntoView({ selected: { pageIdx: 2, matchIdx: 0 } });
			expect(mockAdapter.scrollPageIntoView).toHaveBeenCalledWith(3);

			// Match on page 3 is near the bottom edge [550, 570] (inside container [100, 600], so isOffV would be false)
			// and zoomed to the right [780, 850]
			const matchEl = document.createElement("span");
			matchEl.className = "highlight selected";
			matchEl.getBoundingClientRect = () => ({
				top: 550,
				bottom: 570,
				left: 780,
				right: 850,
				height: 20,
				width: 70,
			} as DOMRect);
			page3.querySelector(".textLayer")?.appendChild(matchEl);

			// Page 3 textlayer renders
			const handlers = listeners.get("textlayerrendered") || [];
			for (const h of handlers) {
				h({ pageNumber: 3 });
			}

			// Target center: top 560, left 815. Container center: top 350, left 400.
			// deltaY: 560 - 350 = 210 (scrolled up so match is vertically centered).
			// deltaX: 815 - 400 = 415 (scrolled left so match is horizontally centered).
			expect(scrollBySpy).toHaveBeenCalledWith({
				left: 415,
				top: 210,
				behavior: "smooth",
			});
			controller.destroy();
		});

		it("scrolls page into view when match element is not yet in DOM and page is off-screen", () => {
			const scrollPageIntoViewSpy = vi.fn();
			mockAdapter.scrollPageIntoView = scrollPageIntoViewSpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 0,
				right: 800,
				height: 500,
				width: 800,
			} as DOMRect);

			const page3 = pageElements.get(3)!;
			page3.getBoundingClientRect = () => ({
				top: 1000,
				bottom: 1800,
				left: 0,
				right: 800,
				height: 800,
				width: 800,
			} as DOMRect);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Match on page 3 (index 2), page is off-screen
			findController.scrollMatchIntoView({ selected: { pageIdx: 2, matchIdx: 0 } });

			expect(scrollPageIntoViewSpy).toHaveBeenCalledWith(3);
			controller.destroy();
		});

		it("centers an already-rendered off-screen page match instead of only scrolling the page", () => {
			// Regression guard: when the active match is on a completely off-screen page but
			// that page is ALREADY rendered (so no `textlayerrendered` event will fire again),
			// the controller must center the match itself. Previously this branch only asked
			// for a page-level scroll and relied on a later event to center the match, which
			// for a tall/zoomed page left the match barely visible at the viewport edge.
			const scrollBySpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 0,
				right: 800,
				height: 500,
				width: 800,
			} as DOMRect);
			const scrollPageIntoViewSpy = vi.fn();
			mockAdapter.scrollPageIntoView = scrollPageIntoViewSpy;

			const page3 = pageElements.get(3)!;
			page3.getBoundingClientRect = () => ({
				top: 1000,
				bottom: 1800,
				left: 0,
				right: 800,
				height: 800,
				width: 800,
			} as DOMRect);

			// The match is already rendered, near the bottom of the off-screen page.
			const matchEl = document.createElement("span");
			matchEl.className = "highlight selected";
			matchEl.getBoundingClientRect = () => ({
				top: 1750,
				bottom: 1770,
				left: 200,
				right: 280,
				height: 20,
				width: 80,
			} as DOMRect);
			page3.querySelector(".textLayer")?.appendChild(matchEl);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			findController.scrollMatchIntoView({ selected: { pageIdx: 2, matchIdx: 0 } });

			// Match center 1760 vs container center 350 => deltaY 1410; horizontally inside => deltaX 0.
			expect(scrollBySpy).toHaveBeenCalledWith({
				left: 0,
				top: 1410,
				behavior: "smooth",
			});
			controller.destroy();
		});

		it("skips page scroll jump when selected match page is already visible on screen", () => {
			const scrollPageIntoViewSpy = vi.fn();
			mockAdapter.scrollPageIntoView = scrollPageIntoViewSpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 0,
				right: 800,
				height: 500,
				width: 800,
			} as DOMRect);

			// Page 1 is in DOM and on screen [100, 600]
			const page1 = pageElements.get(1)!;
			page1.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 0,
				right: 800,
				height: 500,
				width: 800,
			} as DOMRect);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Next match on page 1 (index 0)
			findController.scrollMatchIntoView({ selected: { pageIdx: 0, matchIdx: 1 } });

			// Must not scroll page to top because page 1 is already on screen
			expect(scrollPageIntoViewSpy).not.toHaveBeenCalled();
			controller.destroy();
		});

		it("scrolls match into view when textlayerrendered fires on target page", () => {
			const scrollBySpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 0,
				right: 800,
				height: 500,
				width: 800,
			} as DOMRect);

			const listeners = new Map<string, ((...args: any[]) => void)[]>();
			mockAdapter.on = (event: string, handler: any) => {
				if (!listeners.has(event)) listeners.set(event, []);
				listeners.get(event)!.push(handler);
				return () => { };
			};

			const page1 = pageElements.get(1)!;
			const matchEl = document.createElement("span");
			matchEl.className = "highlight selected";
			matchEl.getBoundingClientRect = () => ({
				top: 590,
				bottom: 610,
				left: 50,
				right: 150,
				height: 20,
				width: 100,
			} as DOMRect);
			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Search navigation targets page 1 (which hasn't rendered its textlayer yet)
			findController.scrollMatchIntoView({ selected: { pageIdx: 0, matchIdx: 0 } });

			// Textlayer mounts and renders matchEl
			page1.querySelector(".textLayer")?.appendChild(matchEl);

			// Fire textlayerrendered for page 1
			const handlers = listeners.get("textlayerrendered") || [];
			for (const h of handlers) {
				h({ pageNumber: 1 });
			}

			expect(scrollBySpy).toHaveBeenCalledWith({
				left: 0,
				top: 250,
				behavior: "smooth",
			});
			controller.destroy();
		});

		it("suppresses pdfViewer._scrollIntoView during search so scrollLeft is not reset to 0", () => {
			const scrollContainer = mockAdapter.containerEl;
			scrollContainer.scrollLeft = 350;

			const origScrollIntoViewSpy = vi.fn((dest: any) => {
				// In native PDF.js, _scrollIntoView sets scrollLeft = 0
				scrollContainer.scrollLeft = 0;
			});

			const pdfViewer = {
				_scrollIntoView: origScrollIntoViewSpy,
				scrollPageIntoView: vi.fn(),
			};
			mockAdapter.pdfViewer = pdfViewer;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// PDF.js calls _scrollIntoView with pageDiv and pageSpot during search advance
			const pageDiv = document.createElement("div");
			pdfViewer._scrollIntoView({ pageDiv, pageSpot: { top: 0, left: 0 } });

			// The call should be completely suppressed by PdfMatchController
			expect(origScrollIntoViewSpy).not.toHaveBeenCalled();
			expect(scrollContainer.scrollLeft).toBe(350);

			controller.destroy();

			// After destroy, original _scrollIntoView is restored
			pdfViewer._scrollIntoView({ pageDiv });
			expect(origScrollIntoViewSpy).toHaveBeenCalled();
		});

		it("suppresses viewer page reset when target page is already visible on screen", () => {
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 0,
				bottom: 600,
				left: 0,
				right: 800,
				height: 600,
				width: 800,
			} as DOMRect);

			const page1 = pageElements.get(1)!;
			page1.getBoundingClientRect = () => ({
				top: 100,
				bottom: 500,
				left: 0,
				right: 800,
				height: 400,
				width: 800,
			} as DOMRect);

			const origSetCurrentPageNumberSpy = vi.fn();
			const pdfViewer = {
				_setCurrentPageNumber: origSetCurrentPageNumberSpy,
			};
			mockAdapter.pdfViewer = pdfViewer;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Calling _setCurrentPageNumber with resetCurrentPageView = true for on-screen page 1
			pdfViewer._setCurrentPageNumber(1, true);

			// Should delegate with resetCurrentPageView = false so #resetCurrentPageView() is not triggered
			expect(origSetCurrentPageNumberSpy).toHaveBeenCalledWith(1, false);

			// Calling for off-screen page (page 3 is off-screen)
			origSetCurrentPageNumberSpy.mockClear();
			const page3 = pageElements.get(3)!;
			page3.getBoundingClientRect = () => ({
				top: 1500,
				bottom: 2000,
				left: 0,
				right: 800,
				height: 500,
				width: 800,
			} as DOMRect);

			pdfViewer._setCurrentPageNumber(3, true);
			// Should allow resetCurrentPageView = true so viewer navigates to page 3
			expect(origSetCurrentPageNumberSpy).toHaveBeenCalledWith(3, true);

			controller.destroy();
		});

		it("scrolls to center an off-screen match vertically when advancing in PDF", () => {
			const scrollBySpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 100,
				right: 900,
				height: 500,
				width: 800,
			} as DOMRect);

			const page1 = pageElements.get(1)!;
			const textLayer = page1.querySelector(".textLayer")!;

			// Match is off-screen vertically below container: top 750, bottom 770, height 20
			// Container center: 100 + 250 = 350. Match center: 750 + 10 = 760.
			// Expected deltaY: 760 - 350 = 410. Horizontally inside [100, 900], so deltaX = 0.
			const offScreenMatch = document.createElement("span");
			offScreenMatch.className = "highlight selected";
			offScreenMatch.getBoundingClientRect = () => ({
				top: 750,
				bottom: 770,
				left: 200,
				right: 280,
				height: 20,
				width: 80,
			} as DOMRect);
			textLayer.appendChild(offScreenMatch);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			findController.scrollMatchIntoView({
				element: offScreenMatch,
				pageIndex: 0,
				matchIndex: 0,
			});

			expect(scrollBySpy).toHaveBeenCalledWith({
				left: 0,
				top: 410,
				behavior: "smooth",
			});

			controller.destroy();
		});

		it("scrolls to center an off-screen match horizontally when note is zoomed in PDF", () => {
			const scrollBySpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 100,
				right: 700,
				height: 500,
				width: 600,
			} as DOMRect);

			const page1 = pageElements.get(1)!;
			const textLayer = page1.querySelector(".textLayer")!;

			// Match is off-screen horizontally to the right: left 850, right 930, width 80
			// Container center: 100 + 300 = 400. Match center: 850 + 40 = 890.
			// Expected deltaX: 890 - 400 = 490. Vertically inside [100, 600], so deltaY = 0.
			const offScreenMatch = document.createElement("span");
			offScreenMatch.className = "highlight selected";
			offScreenMatch.getBoundingClientRect = () => ({
				top: 200,
				bottom: 220,
				left: 850,
				right: 930,
				height: 20,
				width: 80,
			} as DOMRect);
			textLayer.appendChild(offScreenMatch);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			findController.scrollMatchIntoView({
				element: offScreenMatch,
				pageIndex: 0,
				matchIndex: 0,
			});

			expect(scrollBySpy).toHaveBeenCalledWith({
				left: 490,
				top: -140,
				behavior: "smooth",
			});

			controller.destroy();
		});

		it("scrolls to center an off-screen match both vertically and horizontally in PDF", () => {
			const scrollBySpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 100,
				right: 700,
				height: 500,
				width: 600,
			} as DOMRect);

			const page1 = pageElements.get(1)!;
			const textLayer = page1.querySelector(".textLayer")!;

			// Off-screen both: top 750 (deltaY: 410), left 850 (deltaX: 490)
			const offScreenMatch = document.createElement("span");
			offScreenMatch.className = "highlight selected";
			offScreenMatch.getBoundingClientRect = () => ({
				top: 750,
				bottom: 770,
				left: 850,
				right: 930,
				height: 20,
				width: 80,
			} as DOMRect);
			textLayer.appendChild(offScreenMatch);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			findController.scrollMatchIntoView({
				element: offScreenMatch,
				pageIndex: 0,
				matchIndex: 0,
			});

			expect(scrollBySpy).toHaveBeenCalledWith({
				left: 490,
				top: 410,
				behavior: "smooth",
			});

			controller.destroy();
		});

		it("scrolls page into view when match is on an off-screen page", () => {
			const scrollPageIntoViewSpy = vi.fn();
			mockAdapter.scrollPageIntoView = scrollPageIntoViewSpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 0,
				right: 800,
				height: 500,
				width: 800,
			} as DOMRect);

			// Page 3 is completely off-screen [1500, 2000]
			const page3 = pageElements.get(3)!;
			page3.getBoundingClientRect = () => ({
				top: 1500,
				bottom: 2000,
				left: 0,
				right: 800,
				height: 500,
				width: 800,
			} as DOMRect);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Selected match is on page 3 (pageIdx: 2), element not yet rendered
			findController.scrollMatchIntoView({
				pageIndex: 2,
				matchIndex: 0,
			});

			// Must scroll page 3 into view so it mounts!
			expect(scrollPageIntoViewSpy).toHaveBeenCalledWith(3);

			controller.destroy();
		});

		it("does not scroll when advancing to next match on the same line that is already on-screen", () => {
			const scrollBySpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 200,
				right: 800,
				height: 500,
				width: 600,
			} as DOMRect);

			const page1 = pageElements.get(1)!;
			const textLayer = page1.querySelector(".textLayer")!;

			// Match 1: 'the' in 'the calculations' (currently selected)
			const match1 = document.createElement("span");
			match1.className = "highlight";
			match1.getBoundingClientRect = () => ({
				top: 300,
				bottom: 320,
				left: 250,
				right: 280,
				height: 20,
				width: 30,
			} as DOMRect);
			textLayer.appendChild(match1);

			// Match 2: 'the' at the end of the same line (next match to be selected)
			const match2 = document.createElement("span");
			match2.className = "highlight selected";
			match2.getBoundingClientRect = () => ({
				top: 300,
				bottom: 320,
				left: 550,
				right: 580,
				height: 20,
				width: 30,
			} as DOMRect);
			textLayer.appendChild(match2);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Advance to match 2 on page 1 (both match 1 and match 2 are on screen)
			findController.scrollMatchIntoView({
				element: match2,
				pageIndex: 0,
				matchIndex: 1,
			});

			// Absolutely NO scrolling should occur!
			expect(scrollBySpy).not.toHaveBeenCalled();

			controller.destroy();
		});

		it("does not scroll when advancing to ANY match on different lines that is already on-screen", () => {
			const scrollBySpy = vi.fn();
			const scrollToSpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.scrollTo = scrollToSpy;
			mockAdapter.containerEl.scrollLeft = 250;
			mockAdapter.containerEl.scrollTop = 120;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 200,
				right: 800,
				height: 500,
				width: 600,
			} as DOMRect);

			const page1 = pageElements.get(1)!;
			const textLayer = page1.querySelector(".textLayer")!;

			// Match 1: on line 1, top: 150 (inside [100, 600])
			const match1 = document.createElement("span");
			match1.className = "highlight";
			match1.getBoundingClientRect = () => ({
				top: 150,
				bottom: 170,
				left: 250,
				right: 320,
				height: 20,
				width: 70,
			} as DOMRect);
			textLayer.appendChild(match1);

			// Match 2: on line 6 (different line!), top: 320 (inside [100, 600])
			const match2 = document.createElement("span");
			match2.className = "highlight";
			match2.getBoundingClientRect = () => ({
				top: 320,
				bottom: 340,
				left: 400,
				right: 480,
				height: 20,
				width: 80,
			} as DOMRect);
			textLayer.appendChild(match2);

			// Match 3: on line 12 (yet another line!), top: 510 (inside [100, 600])
			const match3 = document.createElement("span");
			match3.className = "highlight";
			match3.getBoundingClientRect = () => ({
				top: 510,
				bottom: 530,
				left: 300,
				right: 380,
				height: 20,
				width: 80,
			} as DOMRect);
			textLayer.appendChild(match3);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// 1. Advance to match 2 (different line, already on-screen)
			findController.scrollMatchIntoView({
				element: match2,
				pageIndex: 0,
				matchIndex: 1,
			});
			expect(scrollBySpy).not.toHaveBeenCalled();
			expect(scrollToSpy).not.toHaveBeenCalled();
			expect(mockAdapter.containerEl.scrollLeft).toBe(250);
			expect(mockAdapter.containerEl.scrollTop).toBe(120);

			// 2. Advance to match 3 (different line, already on-screen)
			findController.scrollMatchIntoView({
				element: match3,
				pageIndex: 0,
				matchIndex: 2,
			});
			expect(scrollBySpy).not.toHaveBeenCalled();
			expect(scrollToSpy).not.toHaveBeenCalled();
			expect(mockAdapter.containerEl.scrollLeft).toBe(250);
			expect(mockAdapter.containerEl.scrollTop).toBe(120);

			controller.destroy();
		});

		it("does not scroll when advancing across page boundary to ANY match on a different visible page", () => {
			const scrollBySpy = vi.fn();
			const scrollToSpy = vi.fn();
			const scrollPageIntoViewSpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.scrollTo = scrollToSpy;
			mockAdapter.scrollPageIntoView = scrollPageIntoViewSpy;
			mockAdapter.containerEl.scrollLeft = 100;
			mockAdapter.containerEl.scrollTop = 250;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 0,
				right: 800,
				height: 500,
				width: 800,
			} as DOMRect);

			// Page 1 is partially visible [100, 300]
			const page1 = pageElements.get(1)!;
			page1.getBoundingClientRect = () => ({
				top: 100,
				bottom: 300,
				left: 0,
				right: 800,
				height: 200,
				width: 800,
			} as DOMRect);

			// Page 2 is also partially visible [300, 700]
			const page2 = pageElements.get(2)!;
			page2.getBoundingClientRect = () => ({
				top: 300,
				bottom: 700,
				left: 0,
				right: 800,
				height: 400,
				width: 800,
			} as DOMRect);

			// Match on Page 2 at top: 420 (fully within the container viewport [100, 600]!)
			const matchOnPage2 = document.createElement("span");
			matchOnPage2.className = "highlight selected";
			matchOnPage2.getBoundingClientRect = () => ({
				top: 420,
				bottom: 440,
				left: 150,
				right: 250,
				height: 20,
				width: 100,
			} as DOMRect);
			page2.querySelector(".textLayer")?.appendChild(matchOnPage2);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Advance across page boundary: selected match is on page 2 (pageIdx: 1), matchIdx: 0
			findController.scrollMatchIntoView({
				selected: { pageIdx: 1, matchIdx: 0 },
			});

			// Must not jump page, and must not scroll container at all because match is already visible on screen!
			expect(scrollPageIntoViewSpy).not.toHaveBeenCalled();
			expect(scrollBySpy).not.toHaveBeenCalled();
			expect(scrollToSpy).not.toHaveBeenCalled();
			expect(mockAdapter.containerEl.scrollLeft).toBe(100);
			expect(mockAdapter.containerEl.scrollTop).toBe(250);

			controller.destroy();
		});

		it("does not scroll when advancing backward to ANY match that is already on-screen", () => {
			const scrollBySpy = vi.fn();
			const scrollToSpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.scrollTo = scrollToSpy;
			mockAdapter.containerEl.scrollLeft = 180;
			mockAdapter.containerEl.scrollTop = 300;
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 100,
				right: 900,
				height: 500,
				width: 800,
			} as DOMRect);

			const page1 = pageElements.get(1)!;
			const textLayer = page1.querySelector(".textLayer")!;

			// Match 1: earlier line, top: 180
			const match1 = document.createElement("span");
			match1.className = "highlight";
			match1.getBoundingClientRect = () => ({
				top: 180,
				bottom: 200,
				left: 200,
				right: 280,
				height: 20,
				width: 80,
			} as DOMRect);
			textLayer.appendChild(match1);

			// Match 2: current line, top: 480
			const match2 = document.createElement("span");
			match2.className = "highlight selected";
			match2.getBoundingClientRect = () => ({
				top: 480,
				bottom: 500,
				left: 300,
				right: 380,
				height: 20,
				width: 80,
			} as DOMRect);
			textLayer.appendChild(match2);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// Advance backward to earlier match 1 (top: 180, already in view [100, 600])
			findController.scrollMatchIntoView({
				element: match1,
				pageIndex: 0,
				matchIndex: 0,
			});

			expect(scrollBySpy).not.toHaveBeenCalled();
			expect(scrollToSpy).not.toHaveBeenCalled();
			expect(mockAdapter.containerEl.scrollLeft).toBe(180);
			expect(mockAdapter.containerEl.scrollTop).toBe(300);

			controller.destroy();
		});

		it("does not scroll back to current match when note is zoomed and user manually scrolls so current match is off-screen", () => {
			const scrollBySpy = vi.fn();
			const scrollToSpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.scrollTo = scrollToSpy;
			mockAdapter.containerEl.scrollLeft = 0;
			mockAdapter.containerEl.scrollTop = 0;

			// Viewport: width 600, height 500, placed at [100, 600] vertically, [100, 700] horizontally
			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 100,
				right: 700,
				height: 500,
				width: 600,
			} as DOMRect);

			const page1 = pageElements.get(1)!;
			const textLayer = page1.querySelector(".textLayer")!;

			// Current match: zoomed up, located far to the right (left: 850, right: 930 > 700 viewport right)
			const matchEl = document.createElement("span");
			matchEl.className = "highlight selected";
			matchEl.getBoundingClientRect = () => ({
				top: 200,
				bottom: 220,
				left: 850,
				right: 930,
				height: 20,
				width: 80,
			} as DOMRect);
			textLayer.appendChild(matchEl);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// 1. Simulate user manual scroll (via wheel event on container)
			const wheelEvt = new Event("wheel", { bubbles: true, cancelable: true });
			mockAdapter.containerEl.dispatchEvent(wheelEvt);

			expect(controller.userHasManuallyScrolled).toBe(true);

			// 2. Background PDF.js text layer / findController attempts to scroll off-screen match
			findController.scrollMatchIntoView({
				element: matchEl,
				pageIndex: 0,
				matchIndex: 0,
			});

			// Must NOT scroll back to match!
			expect(scrollBySpy).not.toHaveBeenCalled();
			expect(scrollToSpy).not.toHaveBeenCalled();
			expect(mockAdapter.containerEl.scrollLeft).toBe(0);

			controller.destroy();
		});

		it("does not scroll back when textlayerrendered or updatetextlayermatches fires after user manual scroll", () => {
			const scrollBySpy = vi.fn();
			const scrollToSpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.scrollTo = scrollToSpy;
			mockAdapter.containerEl.scrollLeft = 0;

			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 100,
				right: 700,
				height: 500,
				width: 600,
			} as DOMRect);

			const listeners = new Map<string, ((...args: any[]) => void)[]>();
			mockAdapter.on = (event: string, handler: any) => {
				if (!listeners.has(event)) listeners.set(event, []);
				listeners.get(event)!.push(handler);
				return () => { };
			};

			const page1 = pageElements.get(1)!;
			const textLayer = page1.querySelector(".textLayer")!;

			const matchEl = document.createElement("span");
			matchEl.className = "highlight selected";
			matchEl.getBoundingClientRect = () => ({
				top: 200,
				bottom: 220,
				left: 850,
				right: 930,
				height: 20,
				width: 80,
			} as DOMRect);
			textLayer.appendChild(matchEl);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// User manually scrolls
			const pointerEvt = new Event("pointerdown", { bubbles: true, cancelable: true });
			mockAdapter.containerEl.dispatchEvent(pointerEvt);

			// textlayerrendered and updatetextlayermatches fire from background rendering
			const textLayerHandlers = listeners.get("textlayerrendered") || [];
			for (const h of textLayerHandlers) {
				h({ pageNumber: 1 });
			}

			const updateMatchesHandlers = listeners.get("updatetextlayermatches") || [];
			for (const h of updateMatchesHandlers) {
				h();
			}

			// Must NOT scroll back to match!
			expect(scrollBySpy).not.toHaveBeenCalled();
			expect(scrollToSpy).not.toHaveBeenCalled();

			controller.destroy();
		});

		it("resumes centering off-screen match when user explicitly advances forward after manual scroll", () => {
			const scrollBySpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.scrollLeft = 0;

			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 100,
				right: 700,
				height: 500,
				width: 600,
			} as DOMRect);

			const page1 = pageElements.get(1)!;
			const textLayer = page1.querySelector(".textLayer")!;

			const matchEl = document.createElement("span");
			matchEl.className = "highlight selected";
			matchEl.getBoundingClientRect = () => ({
				top: 200,
				bottom: 220,
				left: 850,
				right: 930,
				height: 20,
				width: 80,
			} as DOMRect);
			textLayer.appendChild(matchEl);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// 1. User manually scrolls: manual scroll active
			const wheelEvt = new Event("wheel", { bubbles: true, cancelable: true });
			mockAdapter.containerEl.dispatchEvent(wheelEvt);
			expect(controller.userHasManuallyScrolled).toBe(true);

			// 2. User presses Next match (advance)
			controller.advance("forward");
			expect(controller.userHasManuallyScrolled).toBe(false);

			// 3. Next match is evaluated and centered
			findController.scrollMatchIntoView({
				element: matchEl,
				pageIndex: 0,
				matchIndex: 1,
			});

			// Should have centered the match!
			// match center = 890, viewport center = 400 => deltaX = 890 - 400 = 490
			// target top 200, height 20 -> center 210, viewport center 350 => deltaY = 210 - 350 = -140
			expect(scrollBySpy).toHaveBeenCalledWith({
				left: 490,
				top: -140,
				behavior: "smooth",
			});

			controller.destroy();
		});

		it("does not scroll when user advances forward after manual scroll if the next match is already on-screen", () => {
			const scrollBySpy = vi.fn();
			const scrollToSpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.scrollTo = scrollToSpy;
			mockAdapter.containerEl.scrollLeft = 200;
			mockAdapter.containerEl.scrollTop = 100;

			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 100,
				right: 700,
				height: 500,
				width: 600,
			} as DOMRect);

			const page1 = pageElements.get(1)!;
			const textLayer = page1.querySelector(".textLayer")!;

			// Next match: fully within view [100, 700] horizontally and [100, 600] vertically
			const matchEl = document.createElement("span");
			matchEl.className = "highlight selected";
			matchEl.getBoundingClientRect = () => ({
				top: 200,
				bottom: 220,
				left: 300,
				right: 380,
				height: 20,
				width: 80,
			} as DOMRect);
			textLayer.appendChild(matchEl);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// 1. User manually scrolls
			const wheelEvt = new Event("wheel", { bubbles: true, cancelable: true });
			mockAdapter.containerEl.dispatchEvent(wheelEvt);
			expect(controller.userHasManuallyScrolled).toBe(true);

			// 2. User presses Next match (advance)
			controller.advance("forward");
			expect(controller.userHasManuallyScrolled).toBe(false);

			// 3. Next match is evaluated: it is on-screen!
			findController.scrollMatchIntoView({
				element: matchEl,
				pageIndex: 0,
				matchIndex: 1,
			});

			// Must NOT scroll!
			expect(scrollBySpy).not.toHaveBeenCalled();
			expect(scrollToSpy).not.toHaveBeenCalled();
			expect(mockAdapter.containerEl.scrollLeft).toBe(200);
			expect(mockAdapter.containerEl.scrollTop).toBe(100);

			controller.destroy();
		});

		it("scrolls and centers both vertically and horizontally when advancing to next match on the same visible page that is off-screen horizontally", () => {
			const scrollBySpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			mockAdapter.containerEl.scrollLeft = 0;
			mockAdapter.containerEl.scrollTop = 0;
			Object.defineProperty(mockAdapter.containerEl, "scrollWidth", { value: 1200, configurable: true });
			Object.defineProperty(mockAdapter.containerEl, "clientWidth", { value: 600, configurable: true });

			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 100,
				right: 700,
				height: 500,
				width: 600,
			} as DOMRect);

			const page1 = pageElements.get(1)!;
			page1.getBoundingClientRect = () => ({
				top: 100,
				bottom: 1000,
				left: 100,
				right: 1000,
				height: 900,
				width: 900,
			} as DOMRect);

			const textLayer = page1.querySelector(".textLayer")!;
			const matchEl = document.createElement("span");
			matchEl.className = "highlight selected";
			// Match in abstract: vertically inside [100, 600] at [450, 470], but off-screen horizontally to the right at [750, 830] (> 700)
			matchEl.getBoundingClientRect = () => ({
				top: 450,
				bottom: 470,
				left: 750,
				right: 830,
				height: 20,
				width: 80,
			} as DOMRect);
			textLayer.appendChild(matchEl);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// User advances search to next match on page 1 (PDF.js passes selected match index without element)
			controller.advance("forward");
			findController.scrollMatchIntoView({
				selected: { pageIdx: 0, matchIdx: 1 },
			});

			// Must center BOTH vertically and horizontally!
			// Container centerY = 100 + 250 = 350. Target centerY = 450 + 10 = 460. deltaY = 460 - 350 = 110.
			// Container centerX = 100 + 300 = 400. Target centerX = 750 + 40 = 790. deltaX = 790 - 400 = 390.
			expect(scrollBySpy).toHaveBeenCalledWith({
				left: 390,
				top: 110,
				behavior: "smooth",
			});

			controller.destroy();
		});

		it("unions multiple fragments of a selected match and scrolls with minimal delta when second fragment extends off-screen", () => {
			const scrollBySpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			Object.defineProperty(mockAdapter.containerEl, "scrollWidth", { value: 1200, configurable: true });
			Object.defineProperty(mockAdapter.containerEl, "clientWidth", { value: 600, configurable: true });

			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 100,
				right: 700,
				height: 500,
				width: 600,
			} as DOMRect);

			const page1 = pageElements.get(1)!;
			page1.getBoundingClientRect = () => ({
				top: 100,
				bottom: 1000,
				left: 100,
				right: 1000,
				height: 900,
				width: 900,
			} as DOMRect);

			const textLayer = page1.querySelector(".textLayer")!;
			// Fragment 1: "C" at [680, 695], inside viewport right edge (700)
			const frag1 = document.createElement("span");
			frag1.className = "highlight selected";
			frag1.getBoundingClientRect = () => ({
				top: 450,
				bottom: 470,
				left: 680,
				right: 695,
				height: 20,
				width: 15,
			} as DOMRect);
			textLayer.appendChild(frag1);

			// Fragment 2: "IECAM02" at [695, 765], extends outside viewport right edge (700)
			const frag2 = document.createElement("span");
			frag2.className = "highlight selected";
			frag2.getBoundingClientRect = () => ({
				top: 450,
				bottom: 470,
				left: 695,
				right: 765,
				height: 20,
				width: 70,
			} as DOMRect);
			textLayer.appendChild(frag2);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			// PDF.js calls scrollMatchIntoView with only the first fragment element
			controller.advance("forward");
			findController.scrollMatchIntoView({
				element: frag1,
				pageIndex: 0,
				matchIndex: 1,
			});

			// Compound match spans [680, 765] (partially visible).
			// Minimal deltaX with padding (8): 765 - (700 - 8) = 73. deltaY: 0 (already in view vertically [450, 470] in [100, 600]).
			expect(scrollBySpy).toHaveBeenCalledWith({
				left: 73,
				top: 0,
				behavior: "smooth",
			});

			controller.destroy();
		});

		it("unions multiple fragments of a selected match and centers when compound match is entirely off-screen", () => {
			const scrollBySpy = vi.fn();
			mockAdapter.containerEl.scrollBy = scrollBySpy;
			Object.defineProperty(mockAdapter.containerEl, "scrollWidth", { value: 1200, configurable: true });
			Object.defineProperty(mockAdapter.containerEl, "clientWidth", { value: 600, configurable: true });

			mockAdapter.containerEl.getBoundingClientRect = () => ({
				top: 100,
				bottom: 600,
				left: 100,
				right: 700,
				height: 500,
				width: 600,
			} as DOMRect);

			const page1 = pageElements.get(1)!;
			page1.getBoundingClientRect = () => ({
				top: 100,
				bottom: 1000,
				left: 100,
				right: 1000,
				height: 900,
				width: 900,
			} as DOMRect);

			const textLayer = page1.querySelector(".textLayer")!;
			// Fragment 1: [750, 765]
			const frag1 = document.createElement("span");
			frag1.className = "highlight selected";
			frag1.getBoundingClientRect = () => ({
				top: 450,
				bottom: 470,
				left: 750,
				right: 765,
				height: 20,
				width: 15,
			} as DOMRect);
			textLayer.appendChild(frag1);

			// Fragment 2: [765, 835]
			const frag2 = document.createElement("span");
			frag2.className = "highlight selected";
			frag2.getBoundingClientRect = () => ({
				top: 450,
				bottom: 470,
				left: 765,
				right: 835,
				height: 20,
				width: 70,
			} as DOMRect);
			textLayer.appendChild(frag2);

			const findController = {
				scrollMatchIntoView: vi.fn(),
			};
			mockAdapter.findController = findController;

			const controller = new PdfMatchController(mockAdapter, DEFAULT_SETTINGS);

			controller.advance("forward");
			findController.scrollMatchIntoView({
				element: frag1,
				pageIndex: 0,
				matchIndex: 1,
			});

			// Compound match spans [750, 835] (width 85, center 792.5). Entirely off-screen (> 700).
			// Container centerY = 350. Target centerY = 460. deltaY = 110.
			// Container centerX = 400. Target centerX = 792.5. deltaX = 392.5.
			expect(scrollBySpy).toHaveBeenCalledWith({
				left: 392.5,
				top: 110,
				behavior: "smooth",
			});

			controller.destroy();
		});
	});
});
