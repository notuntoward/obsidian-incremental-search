import {
	createDocumentTextIndex,
	findSearchableDocument,
	findSearchableFrame,
	findLiteralRanges,
	onSearchNavigation,
	shouldShowAllMatches,
	type DocumentTextIndex,
	type SearchableLeaf,
} from "commons/search";
import type {
	MatchRange,
	SearchDirection,
	IncrementalSearchSettings,
	AllMatchesDisplayMode,
} from "../types";
import { compileQuery, findMatchesInText } from "../engine";
import {
	DEFAULT_SCROLL_PADDING,
	computeScrollDeltas,
} from "../utils/scroll";
import { HtmlHighlights } from "./html-highlights";

interface SelectionSnapshot {
	anchorNode: Node;
	anchorOffset: number;
	focusNode: Node;
	focusOffset: number;
}

export interface HtmlViewAdapter {
	document: Document;
	iframe: HTMLIFrameElement;
	containerEl: HTMLElement;
	textIndex: DocumentTextIndex;
	selectedText: string;
	selectionOffset: number;
}

export function createHtmlViewAdapter(
	leaf: SearchableLeaf | null | undefined
): HtmlViewAdapter | null {
	const htmlDocument = findSearchableDocument(leaf);
	const iframe = findSearchableFrame(leaf);
	const leafContainer = leaf?.view?.containerEl;
	if (
		!htmlDocument?.body ||
		!htmlDocument.defaultView ||
		!iframe ||
		iframe.contentDocument !== htmlDocument ||
		!leafContainer
	) {
		return null;
	}

	const selection = htmlDocument.defaultView.getSelection();
	const hidden = new WeakMap<Element, boolean>();
	const isHidden = (element: Element): boolean => {
		const cached = hidden.get(element);
		if (cached !== undefined) return cached;
		const style = htmlDocument.defaultView!.getComputedStyle(element);
		const value = element.matches("[data-hpp-ui], [hidden]") || style.display === "none" ||
			style.visibility === "hidden" || (element.parentElement ? isHidden(element.parentElement) : false);
		hidden.set(element, value);
		return value;
	};
	const textIndex = createDocumentTextIndex(
		htmlDocument.body,
		isHidden,
	);
	return {
		document: htmlDocument,
		iframe,
		containerEl: iframe.parentElement ?? leafContainer,
		textIndex,
		selectedText: selection?.toString().replace(/\s+/gu, " ").trim() ?? "",
		selectionOffset: selection?.focusNode
			? (textIndex.offsetAt(selection.focusNode, selection.focusOffset) ?? 0)
			: 0,
	};
}

function findHtmlMatches(
	text: string,
	query: string,
	settings: IncrementalSearchSettings
): MatchRange[] {
	const options = {
		spaceAsWildcard: settings.spaceAsWildcard,
		maxGapWords: settings.maxGapWords,
	};
	const compiled = compileQuery(query, options);
	if (!compiled) return [];

	if (compiled.type === "literal" || compiled.tokens?.length === 1) {
		const needle = compiled.needle ? query : compiled.tokens?.[0] ?? query;
		return findLiteralRanges(text, needle)
			.filter(([from, to]) => !compiled.caseSensitive || text.slice(from, to) === needle)
			.map(([from, to]) => ({ from, to }));
	}

	return findMatchesInText(text, compiled, options);
}

function getSelectionSnapshot(document: Document): SelectionSnapshot | null {
	const selection = document.getSelection();
	if (!selection?.anchorNode || !selection.focusNode || selection.rangeCount === 0) return null;
	return {
		anchorNode: selection.anchorNode,
		anchorOffset: selection.anchorOffset,
		focusNode: selection.focusNode,
		focusOffset: selection.focusOffset,
	};
}

export class HtmlSearchController {
	readonly adapter: HtmlViewAdapter;
	readonly settings: IncrementalSearchSettings;
	readonly state: {
		query: string;
		direction: SearchDirection;
		matches: MatchRange[];
		activeIndex: number;
		isDemandPeekActive: boolean;
	};
	onStateChange?: (() => void) | null;

	private readonly originSelection: SelectionSnapshot | null;
	private anchorOffset: number | null;
	private readonly originScroll: { left: number; top: number };
	private readonly nestedScroll: { element: Element; left: number; top: number }[];
	private readonly highlights: HtmlHighlights;
	private matchOptions: string;
	private readonly removeNavigationListener: () => void;
	private destroyed = false;

	constructor(
		adapter: HtmlViewAdapter,
		settings: IncrementalSearchSettings,
		direction: SearchDirection
	) {
		this.adapter = adapter;
		this.settings = settings;
		this.state = {
			query: "",
			direction,
			matches: [],
			activeIndex: -1,
			isDemandPeekActive: false,
		};
		this.originSelection = getSelectionSnapshot(adapter.document);
		this.anchorOffset = this.originOffset(direction);
		const win = adapter.document.defaultView!;
		this.originScroll = { left: win.scrollX, top: win.scrollY };
		this.nestedScroll = Array.from(adapter.document.body.querySelectorAll("*"))
			.filter((element) => {
				const style = win.getComputedStyle(element);
				return element.scrollTop !== 0 || element.scrollLeft !== 0 ||
					/(auto|scroll|hidden)/.test(style.overflow + style.overflowX + style.overflowY);
			})
			.map((element) => ({ element, left: element.scrollLeft, top: element.scrollTop }));
		this.highlights = new HtmlHighlights(adapter.document, adapter.textIndex, adapter.containerEl, settings);
		this.matchOptions = this.getMatchOptions();
		this.removeNavigationListener = onSearchNavigation(
			adapter.iframe,
			(nextDirection, checking) => {
				if (adapter.iframe.contentDocument !== adapter.document) return false;
				if (!this.state.query || this.state.matches.length === 0) return false;
				if (!checking) this.advance(nextDirection);
				return true;
			}
		);
	}

	getCounterState() {
		return {
			current: this.state.activeIndex < 0 ? 0 : this.state.activeIndex + 1,
			total: this.state.matches.length,
			direction: this.state.direction,
			inTable: false,
		};
	}

	search(query: string, direction: SearchDirection): void {
		if (this.destroyed) return;
		const fromOrigin = !this.state.query && this.originSelection !== null;
		if (!this.state.query) this.anchorOffset = this.originOffset(direction);
		this.state.query = query;
		this.state.direction = direction;
		this.state.matches = findHtmlMatches(this.adapter.textIndex.text, query, this.settings);
		this.state.activeIndex = -1;
		if (this.state.matches.length === 0) {
			if (!query) this.anchorOffset = this.originOffset(direction);
			this.updateHighlights();
			this.onStateChange?.();
			return;
		}

		this.state.activeIndex = this.anchorOffset === null
			? this.findViewportIndex(direction)
			: this.findNextIndex(this.anchorOffset, direction, !fromOrigin);
		this.anchorOffset = this.state.matches[this.state.activeIndex].from;
		this.updateHighlights();
		this.scrollCurrentMatch();
		this.onStateChange?.();
	}

	advance(direction: SearchDirection): void {
		if (this.destroyed) return;
		this.state.direction = direction;
		if (this.state.matches.length === 0) {
			this.onStateChange?.();
			return;
		}

		const currentIndex = this.state.activeIndex;
		this.state.activeIndex =
			currentIndex < 0
				? direction === "forward"
					? 0
					: this.state.matches.length - 1
				: (currentIndex + (direction === "forward" ? 1 : -1) + this.state.matches.length) %
					this.state.matches.length;
		this.anchorOffset = this.state.matches[this.state.activeIndex].from;
		this.updateHighlights();
		this.scrollCurrentMatch();
		this.onStateChange?.();
	}

	toggleDemandHighlights(): void {
		if (this.destroyed || this.settings.allMatchesDisplayMode !== "on-demand") return;
		this.state.isDemandPeekActive = !this.state.isDemandPeekActive;
		this.updateHighlights();
		this.onStateChange?.();
	}

	setAllMatchesDisplayMode(mode: AllMatchesDisplayMode): void {
		if (this.destroyed) return;
		this.settings.allMatchesDisplayMode = mode;
		this.state.isDemandPeekActive = false;
		this.updateHighlights();
		this.onStateChange?.();
	}

	refreshSettings(): void {
		if (this.destroyed) return;
		const options = this.getMatchOptions();
		if (options !== this.matchOptions) {
			this.matchOptions = options;
			this.search(this.state.query, this.state.direction);
		} else this.updateHighlights();
	}

	accept(refocus = true): void {
		if (this.destroyed) return;
		if (refocus) {
			this.placeCaretAfterMatch();
			this.adapter.iframe.focus({ preventScroll: true });
		}
		this.destroy();
	}

	cancel(): void {
		if (this.destroyed) return;
		this.restoreOriginSelection();
		for (const { element, left, top } of this.nestedScroll) {
			element.scrollTo({ left, top, behavior: "instant" });
		}
		this.adapter.document.defaultView?.scrollTo({ ...this.originScroll, behavior: "instant" });
		this.adapter.iframe.focus({ preventScroll: true });
		this.destroy();
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.removeNavigationListener();
		this.highlights.clear();
		this.onStateChange = null;
	}

	private getMatchOptions(): string {
		return JSON.stringify([this.settings.spaceAsWildcard, this.settings.maxGapWords]);
	}

	private originOffset(direction: SearchDirection): number | null {
		const selection = this.originSelection;
		if (!selection) return null;
		const anchor = this.adapter.textIndex.offsetAt(selection.anchorNode, selection.anchorOffset);
		const focus = this.adapter.textIndex.offsetAt(selection.focusNode, selection.focusOffset);
		if (anchor === null || focus === null) return null;
		return direction === "forward" ? Math.max(anchor, focus) : Math.min(anchor, focus);
	}

	private findNextIndex(start: number, direction: SearchDirection, includeCurrent = true): number {
		const matches = this.state.matches;
		if (direction === "forward") {
			const index = matches.findIndex((match) => match.from >= start);
			return index < 0 ? 0 : index;
		}
		for (let index = matches.length - 1; index >= 0; index--) {
			if ((includeCurrent ? matches[index].from : matches[index].to) <= start) return index;
		}
		return matches.length - 1;
	}

	private findViewportIndex(direction: SearchDirection): number {
		const win = this.adapter.document.defaultView!;
		const visible = this.state.matches.map((match, index) => {
			const range = this.adapter.textIndex.rangeFor(match.from, match.to);
			const rect = range?.getBoundingClientRect();
			return rect && rect.bottom > 0 && rect.top < win.innerHeight &&
				rect.right > 0 && rect.left < win.innerWidth ? index : -1;
		}).filter((index) => index >= 0);
		if (visible.length) return direction === "forward" ? visible[0] : visible[visible.length - 1];
		const below = this.state.matches.findIndex((match) =>
			(this.adapter.textIndex.rangeFor(match.from, match.to)?.getBoundingClientRect().top ?? -1) >= 0);
		return direction === "forward"
			? below < 0 ? 0 : below
			: below <= 0 ? this.state.matches.length - 1 : below - 1;
	}

	/**
	 * Like the Markdown cursor, leave a caret after the accepted match rather than
	 * selecting it; a text selection would open the host's selection toolbar.
	 */
	private placeCaretAfterMatch(): void {
		const match = this.state.matches[this.state.activeIndex];
		if (!match) return;
		const range = this.adapter.textIndex.rangeFor(match.from, match.to);
		if (!range) return;
		range.collapse(false);
		const selection = this.adapter.document.getSelection();
		if (selection) {
			selection.removeAllRanges();
			selection.addRange(range);
		}
	}

	private updateHighlights(): void {
		const showAll = shouldShowAllMatches(
			this.settings.allMatchesDisplayMode,
			this.state.isDemandPeekActive
		);
		this.highlights.show(this.state.matches, this.state.activeIndex, showAll);
	}

	private scrollCurrentMatch(): void {
		const match = this.state.matches[this.state.activeIndex];
		const range = match ? this.adapter.textIndex.rangeFor(match.from, match.to) : null;
		if (!range) return;
		const doc = this.adapter.document;
		const win = doc.defaultView!;
		for (let element = range.startContainer.parentElement; element && element !== doc.body &&
			element !== doc.documentElement; element = element.parentElement) {
			const style = win.getComputedStyle(element);
			const scrollX = /(auto|scroll|hidden)/.test(style.overflowX) && element.scrollWidth > element.clientWidth;
			const scrollY = /(auto|scroll|hidden)/.test(style.overflowY) && element.scrollHeight > element.clientHeight;
			if (!scrollX && !scrollY) continue;
			const bounds = element.getBoundingClientRect();
			const scaleX = element.offsetWidth ? bounds.width / element.offsetWidth : 1;
			const scaleY = element.offsetHeight ? bounds.height / element.offsetHeight : 1;
			const viewport = {
				left: bounds.left + element.clientLeft * scaleX,
				top: bounds.top + element.clientTop * scaleY,
				right: bounds.left + (element.clientLeft + element.clientWidth) * scaleX,
				bottom: bounds.top + (element.clientTop + element.clientHeight) * scaleY,
			};
			const delta = computeScrollDeltas(range.getBoundingClientRect(), viewport);
			element.scrollBy({
				left: scrollX ? delta.deltaX / scaleX : 0,
				top: scrollY ? delta.deltaY / scaleY : 0,
				behavior: "instant",
			});
		}
		const frameRect = this.adapter.iframe.getBoundingClientRect();
		const widget = this.adapter.containerEl.querySelector(".incsearch-widget")?.getBoundingClientRect();
		const scaleX = frameRect.width / win.innerWidth || 1;
		const scaleY = frameRect.height / win.innerHeight || 1;
		const delta = computeScrollDeltas(range.getBoundingClientRect(), {
			left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight,
		}, {
			padding: DEFAULT_SCROLL_PADDING,
			widgetRect: widget ? {
				left: (widget.left - frameRect.left) / scaleX,
				right: (widget.right - frameRect.left) / scaleX,
				top: (widget.top - frameRect.top) / scaleY,
				bottom: (widget.bottom - frameRect.top) / scaleY,
			} : null,
		});
		if (delta.deltaX || delta.deltaY) win.scrollBy({ left: delta.deltaX, top: delta.deltaY, behavior: "instant" });
		this.highlights.refresh();
	}

	private restoreOriginSelection(): void {
		const snapshot = this.originSelection;
		const selection = this.adapter.document.getSelection();
		selection?.removeAllRanges();
		if (
			!snapshot ||
			!selection ||
			!snapshot.anchorNode.isConnected ||
			!snapshot.focusNode.isConnected
		)
			return;
		if (typeof selection.setBaseAndExtent === "function") {
			selection.setBaseAndExtent(
				snapshot.anchorNode,
				snapshot.anchorOffset,
				snapshot.focusNode,
				snapshot.focusOffset
			);
			return;
		}
		const range = this.adapter.document.createRange();
		range.setStart(snapshot.anchorNode, snapshot.anchorOffset);
		range.setEnd(snapshot.focusNode, snapshot.focusOffset);
		selection.addRange(range);
	}
}
