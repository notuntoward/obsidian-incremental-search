import { ViewPlugin, type EditorView } from "@codemirror/view";
import { matchMarkerBoxes, mergeLineBoxes, mergedOutlinePath, type MarkerBox } from "commons/search";
import { CURRENT_MATCH_BOX, CURRENT_OUTLINE_RADIUS_PX, CURRENT_OUTLINE_STROKE_PX } from "./utils/current-outline";

/** Current-match elements: CodeMirror marks plus callout and table spans rewritten in rendered widgets. */
const CURRENT_SELECTOR = ".incsearch-match-exact.is-current, .incsearch-match-wildcard-span.is-current";
/** Set on the editor while the SVG outline replaces the per-line CSS outline. */
export const SVG_OUTLINE_ACTIVE_CLASS = "incsearch-svg-outline-active";
const OUTLINE_CLASS = "incsearch-md-current-outline";
const SVG_NS = "http://www.w3.org/2000/svg";

interface Outline {
	path: string;
	color: string;
}

/**
 * Chromium draws a CSS outline around each line of a wrapped inline match
 * whenever the line spacing leaves a gap, so the current match is drawn here
 * as one merged rounded outline instead, like the HTML and PDF adapters.
 */
class CurrentMatchOutline {
	private svg: SVGSVGElement | null = null;
	private readonly observer: MutationObserver | null;
	private readonly schedule = (): void => {
		this.view.requestMeasure({ key: this, read: () => this.measure(), write: (outline) => this.draw(outline) });
	};

	constructor(private readonly view: EditorView) {
		const win = view.dom.ownerDocument.defaultView;
		// Callout and table matches are rewritten in rendered widgets outside CodeMirror updates.
		this.observer = win ? new win.MutationObserver(this.schedule) : null;
		this.observer?.observe(view.contentDOM, {
			subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class"],
		});
		view.scrollDOM.addEventListener("scroll", this.schedule, { passive: true });
		this.schedule();
	}

	update(): void {
		this.schedule();
	}

	destroy(): void {
		this.observer?.disconnect();
		this.view.scrollDOM.removeEventListener("scroll", this.schedule);
		this.svg?.remove();
		this.svg = null;
		this.view.dom.classList.remove(SVG_OUTLINE_ACTIVE_CLASS);
	}

	private measure(): Outline | null {
		const elements = Array.from(this.view.contentDOM.querySelectorAll<HTMLElement>(CURRENT_SELECTOR))
			.filter((element) => !element.parentElement?.closest(CURRENT_SELECTOR));
		const doc = this.view.dom.ownerDocument;
		const win = doc.defaultView;
		if (!elements.length || !win) return null;
		const boxes: MarkerBox[] = [];
		for (const element of elements) {
			const range = doc.createRange();
			range.selectNodeContents(element);
			boxes.push(...matchMarkerBoxes(range, CURRENT_MATCH_BOX));
		}
		const lines = mergeLineBoxes(boxes);
		if (!lines.length) return null;
		// The SVG is absolutely positioned in the scroller, so it scrolls with the content.
		const scroller = this.view.scrollDOM;
		const bounds = scroller.getBoundingClientRect();
		const scaleX = scroller.offsetWidth ? bounds.width / scroller.offsetWidth : 1;
		const scaleY = scroller.offsetHeight ? bounds.height / scroller.offsetHeight : 1;
		const originX = bounds.left + (scroller.clientLeft - scroller.scrollLeft) * scaleX;
		const originY = bounds.top + (scroller.clientTop - scroller.scrollTop) * scaleY;
		const x = (value: number) => (value - originX) / scaleX;
		const y = (value: number) => (value - originY) / scaleY;
		const local = lines.map((box) => ({
			left: x(box.left), right: x(box.right), top: y(box.top), bottom: y(box.bottom),
			lineTop: y(box.lineTop), lineBottom: y(box.lineBottom),
		}));
		return { path: mergedOutlinePath(local, CURRENT_OUTLINE_RADIUS_PX), color: win.getComputedStyle(elements[0]).outlineColor };
	}

	private draw(outline: Outline | null): void {
		if (!outline) {
			this.svg?.remove();
			this.svg = null;
			this.view.dom.classList.remove(SVG_OUTLINE_ACTIVE_CLASS);
			return;
		}
		const doc = this.view.dom.ownerDocument;
		if (!this.svg) {
			this.svg = doc.createElementNS(SVG_NS, "svg");
			this.svg.setAttribute("class", OUTLINE_CLASS);
			this.svg.setAttribute("aria-hidden", "true");
			const path = doc.createElementNS(SVG_NS, "path");
			path.setAttribute("stroke-width", String(CURRENT_OUTLINE_STROKE_PX));
			this.svg.append(path);
		}
		if (this.svg.parentElement !== this.view.scrollDOM) this.view.scrollDOM.append(this.svg);
		this.svg.firstElementChild?.setAttribute("d", outline.path);
		this.svg.style.setProperty("--incsearch-md-outline", outline.color);
		this.view.dom.classList.add(SVG_OUTLINE_ACTIVE_CLASS);
	}
}

export const currentMatchOutlinePlugin = ViewPlugin.fromClass(CurrentMatchOutline);
