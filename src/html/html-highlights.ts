import type { IncrementalSearchSettings, MatchRange } from "../types";
import {
	buildSecondaryStyle,
	firstOpaqueBackground,
	measureCurrentMatchAppearance,
	parseCssColor,
	relativeLuminance,
} from "../utils/adaptive-highlight";
import { resolveOutlineColor } from "../utils/colors";
import { CURRENT_MATCH_BOX, CURRENT_OUTLINE_RADIUS_PX, CURRENT_OUTLINE_STROKE_PX } from "../utils/current-outline";
import {
	matchMarkerBoxes,
	mergedOutlinePath,
	type DocumentTextIndex,
	type MarkerBoxOptions,
} from "commons/search";

const OVERLAY_STYLE = `
	:host {
		all: initial !important;
		position: fixed !important;
		inset: 0 !important;
		z-index: 2147483647 !important;
		pointer-events: none !important;
		overflow: hidden !important;
		zoom: var(--incsearch-root-zoom, 1) !important;
	}
	.box {
		position: absolute;
		box-sizing: border-box;
		border-radius: 4px;
		pointer-events: none;
	}
	.secondary { background: var(--fill); box-shadow: 0 0 0 1px var(--edge); }
	.underline { border-bottom: 1.5px dotted var(--edge); border-radius: 0; }
	.token { background: var(--fill); }
	svg.current {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		overflow: visible;
		pointer-events: none;
	}
	svg.current path { fill: none; stroke: var(--outline); stroke-width: ${CURRENT_OUTLINE_STROKE_PX}px; stroke-linejoin: round; }
`;

const SVG_NS = "http://www.w3.org/2000/svg";
const SECONDARY_BOX: MarkerBoxOptions = { padX: 1, padY: 2, outset: 1 };
const TOKEN_BOX: MarkerBoxOptions = { padX: 1, padY: 1 };

export class HtmlHighlights {
	private host: HTMLDivElement | null = null;
	private shadow: ShadowRoot | null = null;
	private frame: number | null = null;
	private resize: ResizeObserver | null = null;
	private mutations: MutationObserver | null = null;
	private matches: MatchRange[] = [];
	private current = -1;
	private showAll = false;

	constructor(
		private readonly doc: Document,
		private readonly index: DocumentTextIndex,
		private readonly container: HTMLElement,
		private readonly settings: IncrementalSearchSettings,
	) {}

	show(matches: MatchRange[], current: number, showAll: boolean): void {
		this.matches = matches;
		this.current = current;
		this.showAll = showAll;
		const win = this.doc.defaultView;
		if (!win || !matches.length) {
			this.clear();
			return;
		}
		if (!this.host) {
			this.host = this.doc.createElement("div");
			this.host.setAttribute("data-incsearch-html-overlay", "");
			this.host.dataset.hppUi = "";
			this.host.setAttribute("aria-hidden", "true");
			this.shadow = this.host.attachShadow({ mode: "open" });
			const sheet = new win.CSSStyleSheet();
			sheet.replaceSync(OVERLAY_STYLE);
			this.shadow.adoptedStyleSheets = [sheet];
			this.doc.documentElement.append(this.host);
			this.doc.addEventListener("scroll", this.schedule, true);
			this.doc.addEventListener("load", this.schedule, true);
			win.addEventListener("resize", this.schedule);
			this.doc.fonts?.addEventListener("loadingdone", this.schedule);
			this.resize = new win.ResizeObserver(this.schedule);
			this.resize.observe(this.doc.body);
			this.mutations = new win.MutationObserver(this.schedule);
			this.mutations.observe(this.doc.body, { childList: true, subtree: true, attributes: true, characterData: true });
		}
		this.refresh();
	}

	refresh(): void {
		const win = this.doc.defaultView;
		if (!win || !this.shadow) return;
		// Client rects already include root zoom; avoid applying it twice to the overlay.
		const rootZoom = Number.parseFloat(win.getComputedStyle(this.doc.documentElement).zoom) || 1;
		this.host?.style.setProperty("--incsearch-root-zoom", String(1 / rootZoom));
		this.shadow.replaceChildren();
		const measured = measureCurrentMatchAppearance(this.container.ownerDocument.body);
		let currentOutline: SVGSVGElement | null = null;
		this.matches.forEach((match, index) => {
			const current = index === this.current;
			if (!current && !this.showAll) return;
			const range = this.index.rangeFor(match.from, match.to);
			if (!range) return;
			const bounds = range.getBoundingClientRect();
			if (bounds.bottom <= 0 || bounds.top >= win.innerHeight ||
				bounds.right <= 0 || bounds.left >= win.innerWidth) return;
			const element = range.startContainer.parentElement;
			const background = firstOpaqueBackground(element, this.doc);
			const text = parseCssColor(element ? win.getComputedStyle(element).color : "#000000");
			const outline = resolveOutlineColor(
				`rgb(${background.r}, ${background.g}, ${background.b})`,
				`rgb(${text.r}, ${text.g}, ${text.b})`,
				this.container.ownerDocument,
			);
			const secondary = buildSecondaryStyle({
				...measured, appBackground: background, normalText: text, currentText: text,
				currentFill: { r: 0, g: 0, b: 0, a: 0 },
				currentBox: { source: "outline", color: parseCssColor(outline), thicknessPx: 2, raw: "2px solid" },
				mode: relativeLuminance(background) < 0.35 ? "dark" : "light",
			}, this.settings);
			const paint = (part: Range, kind: string, fill = secondary.fillCss) => {
				const options = kind === "token" ? TOKEN_BOX : kind === "underline" ? {} : SECONDARY_BOX;
				for (const { left, top, right, bottom } of matchMarkerBoxes(part, options)) {
					const box = this.doc.createElement("div");
					box.className = `box ${kind}`;
					box.style.left = `${left}px`;
					box.style.top = `${top}px`;
					box.style.width = `${right - left}px`;
					box.style.height = `${bottom - top}px`;
					box.style.setProperty("--fill", fill);
					box.style.setProperty("--edge", secondary.edgeCss);
					this.shadow?.append(box);
				}
			};
			if (current) {
				const lines = matchMarkerBoxes(range, CURRENT_MATCH_BOX);
				if (lines.length) {
					const svg = this.doc.createElementNS(SVG_NS, "svg");
					svg.setAttribute("class", "current");
					svg.style.setProperty("--outline", outline);
					const path = this.doc.createElementNS(SVG_NS, "path");
					path.setAttribute("d", mergedOutlinePath(lines, CURRENT_OUTLINE_RADIUS_PX));
					svg.append(path);
					currentOutline = svg;
				}
				if ((match.chars?.length ?? 0) > 1) {
					const underline = secondary.tokenFillCss === "transparent";
					for (const token of match.chars ?? []) {
						const part = this.index.rangeFor(token.from, token.to);
						if (part) paint(part, underline ? "underline" : "token", secondary.tokenFillCss);
					}
				}
			} else {
				for (const token of match.chars?.length ? match.chars : [match]) {
					const part = this.index.rangeFor(token.from, token.to);
					if (part) paint(part, secondary.useUnderline ? "underline" : "secondary");
				}
			}
		});
		if (currentOutline) this.shadow.append(currentOutline);
	}

	clear(): void {
		const win = this.doc.defaultView;
		if (win && this.frame !== null) win.cancelAnimationFrame(this.frame);
		this.frame = null;
		this.doc.removeEventListener("scroll", this.schedule, true);
		this.doc.removeEventListener("load", this.schedule, true);
		win?.removeEventListener("resize", this.schedule);
		this.doc.fonts?.removeEventListener("loadingdone", this.schedule);
		this.resize?.disconnect();
		this.mutations?.disconnect();
		this.resize = null;
		this.mutations = null;
		this.host?.remove();
		this.host = null;
		this.shadow = null;
	}

	private readonly schedule = (): void => {
		const win = this.doc.defaultView;
		if (!win || this.frame !== null) return;
		this.frame = win.requestAnimationFrame(() => {
			this.frame = null;
			this.refresh();
		});
	};
}
