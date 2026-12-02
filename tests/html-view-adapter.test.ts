import { afterEach, describe, expect, it, vi } from "vitest";
import { dispatchSearchNavigation } from "commons/search";
import { DEFAULT_SETTINGS } from "../src/types";
import { createHtmlViewAdapter, HtmlSearchController } from "../src/html/html-view-adapter";
import { createHtmlSessionController } from "../src/widget";

// Real geometry and painting are exercised in the browser suite.
vi.mock("../src/html/html-highlights", () => ({
	HtmlHighlights: class { show() {} refresh() {} clear() {} },
}));

const mountedContainers: HTMLElement[] = [];

afterEach(() => {
	for (const container of mountedContainers.splice(0)) container.remove();
	vi.unstubAllGlobals();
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
	Object.defineProperty(doc.defaultView!.Element.prototype, "scrollTo", {
		configurable: true,
		value(this: Element, options: ScrollToOptions) {
			this.scrollLeft = options.left ?? this.scrollLeft;
			this.scrollTop = options.top ?? this.scrollTop;
		},
	});
	Object.defineProperty(doc.defaultView, "scrollBy", { configurable: true, value: vi.fn() });
	Object.defineProperty(doc.defaultView, "scrollTo", { configurable: true, value: vi.fn() });
	return { leaf: { view: { containerEl } }, containerEl, iframe, doc };
}

describe("HTML search adapter", () => {
	it.each(["forward", "backward"] as const)("seeds %s search from a selection and skips that occurrence", (direction) => {
		const { leaf, doc } = createHtmlLeaf("<p>blue first</p><p>blue second</p><p>blue third</p>");
		const range = doc.createRange();
		range.setStart(doc.body.children[1].firstChild!, 0);
		range.setEnd(doc.body.children[1].firstChild!, 4);
		doc.getSelection()!.addRange(range);
		const adapter = createHtmlViewAdapter(leaf)!;
		const controller = new HtmlSearchController(adapter, { ...DEFAULT_SETTINGS }, direction);
		controller.search(adapter.selectedText, direction);
		expect(controller.state.activeIndex).toBe(direction === "forward" ? 2 : 0);
		controller.cancel();
		expect(doc.getSelection()!.toString()).toBe("blue");
		expect(doc.getSelection()!.anchorNode).toBe(doc.body.children[1].firstChild);
	});

	it("does not steal focus or select a match when accepting after focus moved to another document", () => {
		const { leaf, iframe, doc } = createHtmlLeaf("<p>blue first</p><p>blue second</p>");
		const popout = document.implementation.createHTMLDocument();
		const otherInput = popout.createElement("input");
		popout.body.append(otherInput);
		Object.defineProperty(popout, "activeElement", { configurable: true, value: otherInput });
		vi.stubGlobal("activeDocument", popout);
		vi.stubGlobal("activeWindow", popout.defaultView);
		const focus = vi.spyOn(iframe, "focus");
		const c = new HtmlSearchController(createHtmlViewAdapter(leaf)!, { ...DEFAULT_SETTINGS }, "forward");
		c.search("blue", "forward");
		const session = createHtmlSessionController(c, { settings: c.settings, saveSettings: async () => {} }, () => {});
		session.accept(false);
		expect(focus).not.toHaveBeenCalled();
		expect(doc.getSelection()?.rangeCount).toBe(0);
		expect(popout.activeElement).toBe(otherInput);
	});

	it("refines at the same match without browser find, selection changes or focus theft", () => {
		const { leaf, doc } = createHtmlLeaf("<p>blue first</p><p>blue second</p><p>blue third</p>");
		const nativeFind = vi.fn(() => false);
		Object.defineProperty(doc.defaultView, "find", { configurable: true, value: nativeFind });
		const controller = new HtmlSearchController(createHtmlViewAdapter(leaf)!, { ...DEFAULT_SETTINGS }, "forward");
		controller.search("b", "forward");
		controller.search("bl", "forward");
		controller.search("blu", "forward");
		expect(controller.state.activeIndex).toBe(0);
		controller.advance("forward");
		controller.search("blue", "forward");
		expect(controller.state.activeIndex).toBe(1);
		controller.search("blue missing", "forward");
		controller.search("blue", "forward");
		expect(controller.state.activeIndex).toBe(1);
		expect(nativeFind).not.toHaveBeenCalled();
		expect(doc.getSelection()?.rangeCount).toBe(0);
		controller.destroy();
	});

	it("starts in the visible viewport rather than at an offscreen document start", () => {
		const { leaf, doc } = createHtmlLeaf("<p>blue first</p><p>blue second</p><p>blue third</p>");
		Object.defineProperty(doc.defaultView!.Range.prototype, "getBoundingClientRect", {
			configurable: true,
			value(this: Range) {
				const top = this.startContainer.parentElement === doc.body.children[0] ? -500 : 100;
				return { top, bottom: top + 20, left: 20, right: 60, width: 40, height: 20 };
			},
		});
		const controller = new HtmlSearchController(createHtmlViewAdapter(leaf)!, { ...DEFAULT_SETTINGS }, "forward");
		controller.search("blue", "forward");
		expect(controller.state.activeIndex).toBe(1);
		controller.destroy();
	});

	it("cancels to the original root and nested scroll positions and clears a search selection", () => {
		const { leaf, doc } = createHtmlLeaf('<div style="overflow:auto">blue first</div><p>blue second</p>');
		const nested = doc.body.firstElementChild!;
		const scrollTo = vi.fn();
		Object.defineProperty(doc.defaultView, "scrollTo", { configurable: true, value: scrollTo });
		Object.defineProperty(doc.defaultView, "scrollY", { configurable: true, value: 250 });
		nested.scrollTop = 42;
		const controller = new HtmlSearchController(createHtmlViewAdapter(leaf)!, { ...DEFAULT_SETTINGS }, "forward");
		controller.search("blue", "forward");
		nested.scrollTop = 500;
		controller.cancel();
		expect(nested.scrollTop).toBe(42);
		expect(scrollTo).toHaveBeenCalledWith({ left: 0, top: 250, behavior: "instant" });
		expect(doc.getSelection()?.rangeCount).toBe(0);
	});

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

	it("receives directional navigation events and removes the listener on destroy", () => {
		const { leaf, iframe, doc } = createHtmlLeaf("<p>blue</p><p>blue</p>");
		const adapter = createHtmlViewAdapter(leaf);
		expect(adapter).not.toBeNull();
		const controller = new HtmlSearchController(
			adapter!,
			{ ...DEFAULT_SETTINGS, allMatchesDisplayMode: "always" },
			"forward"
		);
		controller.search("blue", "forward");

		expect(controller.state.activeIndex).toBe(0);
		expect(dispatchSearchNavigation(iframe, "forward", true)).toBe(true);
		expect(controller.state.activeIndex).toBe(0);
		expect(dispatchSearchNavigation(iframe, "forward", false)).toBe(true);
		expect(controller.state.activeIndex).toBe(1);
		expect(doc.getSelection()?.rangeCount).toBe(0);

		controller.destroy();
		expect(dispatchSearchNavigation(iframe, "forward", false)).toBe(false);
	});
});
