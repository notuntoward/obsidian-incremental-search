import { afterEach, describe, expect, it } from "vitest";
import { dispatchSearchNavigation } from "commons/search";
import { DEFAULT_SETTINGS } from "../src/types";
import {
	HTML_ALL_MATCHES_HIGHLIGHT_NAME,
	HTML_CURRENT_MATCH_HIGHLIGHT_NAME,
} from "../src/utils/scroll";
import { createHtmlViewAdapter, HtmlSearchController } from "../src/html/html-view-adapter";

const mountedContainers: HTMLElement[] = [];

afterEach(() => {
	for (const container of mountedContainers.splice(0)) container.remove();
});

function createHtmlLeaf(markup: string, marked = true) {
	const containerEl = document.createElement("div");
	document.body.appendChild(containerEl);
	mountedContainers.push(containerEl);
	const iframe = document.createElement("iframe");
	if (marked) iframe.setAttribute("data-commons-searchable", "html");
	containerEl.appendChild(iframe);
	const doc = iframe.contentDocument!;
	Object.defineProperty(doc.defaultView!.Range.prototype, "getBoundingClientRect", {
		configurable: true,
		value: () => ({ top: 0, bottom: 20, left: 0, right: 40, width: 40, height: 20 }),
	});
	doc.body.innerHTML = markup;
	return { leaf: { view: { containerEl } }, containerEl, iframe, doc };
}

describe("HTML search adapter", () => {
	it("does not claim an unmarked or unrelated iframe, preserving non-HTML backends", () => {
		const { leaf } = createHtmlLeaf("<p>blue</p>", false);
		expect(createHtmlViewAdapter(leaf)).toBeNull();
	});

	it("searches normalized text across nodes and ignores scripts, styles, and HTML++ UI", () => {
		const { leaf } = createHtmlLeaf(
			"first <b>blue</b>\n phrase<script>blue phrase</script><style>.hidden { color: blue; }</style><span data-hpp-ui>blue phrase</span> then blue phrase"
		);
		const adapter = createHtmlViewAdapter(leaf);
		expect(adapter).not.toBeNull();
		const controller = new HtmlSearchController(
			adapter!,
			{ ...DEFAULT_SETTINGS, spaceAsWildcard: false },
			"forward"
		);

		controller.search("blue phrase", "forward");

		expect(controller.state.matches).toHaveLength(2);
		expect(
			controller.state.matches.map(({ from, to }) => adapter!.textIndex.text.slice(from, to))
		).toEqual(["blue phrase", "blue phrase"]);
		controller.destroy();
	});

	it("uses the iframe custom-highlight registry and receives directional navigation events", () => {
		const { leaf, iframe, doc } = createHtmlLeaf("<p>blue</p><p>blue</p>");
		const registry = new Map<string, { ranges: Range[] }>();
		class TestHighlight {
			readonly ranges: Range[];
			constructor(...ranges: Range[]) {
				this.ranges = ranges;
			}
		}
		const adoptedStyleSheets: CSSStyleSheet[] = [];
		Object.defineProperty(doc, "adoptedStyleSheets", {
			configurable: true,
			get: () => adoptedStyleSheets,
			set: (stylesheets: CSSStyleSheet[]) =>
				adoptedStyleSheets.splice(0, adoptedStyleSheets.length, ...stylesheets),
		});
		class TestStyleSheet {
			cssText = "";
			replaceSync(cssText: string) {
				this.cssText = cssText;
			}
		}
		Object.defineProperty(doc.defaultView, "CSSStyleSheet", {
			configurable: true,
			value: TestStyleSheet,
		});
		Object.defineProperty(doc.defaultView, "CSS", {
			configurable: true,
			value: { highlights: registry },
		});
		Object.defineProperty(doc.defaultView, "Highlight", {
			configurable: true,
			value: TestHighlight,
		});
		const adapter = createHtmlViewAdapter(leaf);
		expect(adapter).not.toBeNull();
		const controller = new HtmlSearchController(
			adapter!,
			{ ...DEFAULT_SETTINGS, allMatchesDisplayMode: "always" },
			"forward"
		);
		controller.search("blue", "forward");

		expect(doc.adoptedStyleSheets).toHaveLength(1);
		expect(controller.state.activeIndex).toBe(0);
		expect(registry.get(HTML_ALL_MATCHES_HIGHLIGHT_NAME)?.ranges).toHaveLength(2);
		expect(registry.get(HTML_CURRENT_MATCH_HIGHLIGHT_NAME)?.ranges).toHaveLength(1);
		expect(dispatchSearchNavigation(iframe, "forward", true)).toBe(true);
		expect(controller.state.activeIndex).toBe(0);
		expect(dispatchSearchNavigation(iframe, "forward", false)).toBe(true);
		expect(controller.state.activeIndex).toBe(1);
		expect(registry.get(HTML_CURRENT_MATCH_HIGHLIGHT_NAME)?.ranges[0].toString()).toBe("blue");

		controller.destroy();
		expect(registry.has(HTML_ALL_MATCHES_HIGHLIGHT_NAME)).toBe(false);
		expect(registry.has(HTML_CURRENT_MATCH_HIGHLIGHT_NAME)).toBe(false);
		expect(doc.adoptedStyleSheets).toHaveLength(0);
	});
});
