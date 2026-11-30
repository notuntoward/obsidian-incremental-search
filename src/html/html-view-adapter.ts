import {
	createDocumentTextIndex,
	findSearchableDocument,
	findSearchableFrame,
	findLiteralRanges,
	matchAllWords,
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
import { compileQuery, findMatchesInText, isCaseSensitive } from "../engine";
import {
	DEFAULT_SCROLL_PADDING,
	HTML_ALL_MATCHES_HIGHLIGHT_NAME,
	HTML_CURRENT_MATCH_HIGHLIGHT_NAME,
	scrollTargetIntoViewIfNeeded,
} from "../utils/scroll";

interface SearchableHtmlWindow extends Window {
	CSS?: typeof CSS & { highlights?: CssHighlightRegistry };
	CSSStyleSheet?: new () => CSSStyleSheet;
	Highlight?: new (...ranges: Range[]) => Highlight;
	find?: (
		findString: string,
		caseSensitive?: boolean,
		backwards?: boolean,
		wrap?: boolean,
		wholeWord?: boolean,
		searchInFrames?: boolean,
		showDialog?: boolean
	) => boolean;
}

interface CssHighlightRegistry {
	delete(name: string): boolean;
	set(name: string, highlight: unknown): void;
}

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
	const textIndex = createDocumentTextIndex(
		htmlDocument.body,
		(element) => element.closest("[data-hpp-ui]") !== null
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

const SIMPLE_WILDCARD_QUERY = /^\S+(?: +\S+)+$/u;
const DEFAULT_SECONDARY_FILL = "rgba(112, 93, 207, 0.22)";
const DEFAULT_SECONDARY_EDGE = "rgba(112, 93, 207, 0.50)";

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

	if (compiled.type === "literal") {
		return findLiteralRanges(text, query)
			.filter(([from, to]) => !compiled.caseSensitive || text.slice(from, to) === query)
			.map(([from, to]) => ({ from, to }));
	}

	if (
		settings.spaceAsWildcard &&
		SIMPLE_WILDCARD_QUERY.test(query) &&
		!matchAllWords(text, query)
	) {
		return [];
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

function getCssHighlightApi(document: Document) {
	const view = document.defaultView as SearchableHtmlWindow | null;
	return { Highlight: view?.Highlight, registry: view?.CSS?.highlights };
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
	private readonly originOffset: number;
	private readonly styleSheet: CSSStyleSheet | null;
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
		this.originOffset = adapter.selectionOffset;
		this.styleSheet = this.installStyles();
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
		const previousMatch = this.state.matches[this.state.activeIndex] ?? null;
		this.state.query = query;
		this.state.direction = direction;
		this.state.matches = findHtmlMatches(this.adapter.textIndex.text, query, this.settings);
		this.state.activeIndex = -1;
		if (this.state.matches.length === 0) {
			this.updateHighlights();
			this.onStateChange?.();
			return;
		}

		const nativeFound = this.findNativeMatch(query, direction);
		const nativeIndex = nativeFound ? this.indexAtSelection() : -1;
		if (nativeIndex >= 0) {
			this.state.activeIndex = nativeIndex;
		} else {
			const start = previousMatch
				? direction === "forward"
					? previousMatch.to
					: previousMatch.from
				: this.originOffset;
			this.state.activeIndex = this.findNextIndex(start, direction);
			this.selectCurrentMatch();
		}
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
		const nativeFound = this.findNativeMatch(this.state.query, direction);
		const nativeIndex = nativeFound ? this.indexAtSelection() : -1;
		const fallbackIndex =
			currentIndex < 0
				? direction === "forward"
					? 0
					: this.state.matches.length - 1
				: (currentIndex + (direction === "forward" ? 1 : -1) + this.state.matches.length) %
					this.state.matches.length;
		this.state.activeIndex =
			nativeIndex >= 0 && (nativeIndex !== currentIndex || this.state.matches.length === 1)
				? nativeIndex
				: fallbackIndex;
		if (nativeIndex < 0 || (nativeIndex === currentIndex && this.state.matches.length > 1)) {
			this.selectCurrentMatch();
		}
		this.updateHighlights();
		this.scrollCurrentMatch();
		this.onStateChange?.();
	}

	toggleDemandHighlights(): void {
		if (this.destroyed) return;
		this.state.isDemandPeekActive = !this.state.isDemandPeekActive;
		this.updateHighlights();
		this.onStateChange?.();
	}

	setAllMatchesDisplayMode(mode: AllMatchesDisplayMode): void {
		if (this.destroyed) return;
		this.settings.allMatchesDisplayMode = mode;
		this.updateHighlights();
	}

	accept(): void {
		this.destroy();
	}

	cancel(): void {
		if (this.destroyed) return;
		this.restoreOriginSelection();
		this.destroy();
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.removeNavigationListener();
		const registry = getCssHighlightApi(this.adapter.document).registry;
		registry?.delete(HTML_ALL_MATCHES_HIGHLIGHT_NAME);
		registry?.delete(HTML_CURRENT_MATCH_HIGHLIGHT_NAME);
		if (this.styleSheet) {
			const stylesheets = this.adapter.document.adoptedStyleSheets;
			this.adapter.document.adoptedStyleSheets = stylesheets.filter(
				(stylesheet) => stylesheet !== this.styleSheet
			);
		}
		this.onStateChange = null;
	}

	private installStyles(): CSSStyleSheet | null {
		const htmlDocument = this.adapter.document;
		const view = htmlDocument.defaultView as SearchableHtmlWindow | null;
		const StyleSheet = view?.CSSStyleSheet;
		const currentStyleSheets = htmlDocument.adoptedStyleSheets;
		if (!StyleSheet || !Array.isArray(currentStyleSheets)) return null;

		const styleSheet = new StyleSheet();
		const hostWindow = this.adapter.containerEl.ownerDocument.defaultView;
		const hostStyle = hostWindow?.getComputedStyle(this.adapter.containerEl);
		const secondaryFill =
			hostStyle?.getPropertyValue("--incsearch-secondary-fill").trim() ||
			DEFAULT_SECONDARY_FILL;
		const secondaryEdge =
			hostStyle?.getPropertyValue("--incsearch-secondary-edge").trim() ||
			DEFAULT_SECONDARY_EDGE;
		styleSheet.replaceSync(
			[
				"::highlight(" +
					HTML_ALL_MATCHES_HIGHLIGHT_NAME +
					") { background-color: " +
					secondaryFill +
					"; color: inherit; }",
				"::highlight(" +
					HTML_CURRENT_MATCH_HIGHLIGHT_NAME +
					") { background-color: " +
					secondaryEdge +
					"; color: inherit; }",
			].join("\n")
		);
		htmlDocument.adoptedStyleSheets = [...currentStyleSheets, styleSheet];
		return styleSheet;
	}

	private findNativeMatch(query: string, direction: SearchDirection): boolean {
		if (!query || /\s/u.test(query)) return false;
		const view = this.adapter.document.defaultView as SearchableHtmlWindow | null;
		return (
			view?.find?.(
				query,
				isCaseSensitive(query),
				direction === "backward",
				true,
				false,
				false,
				false
			) ?? false
		);
	}

	private indexAtSelection(): number {
		const selection = this.adapter.document.getSelection();
		if (!selection?.anchorNode || !selection.focusNode || selection.rangeCount === 0) return -1;
		const anchor = this.adapter.textIndex.offsetAt(
			selection.anchorNode,
			selection.anchorOffset
		);
		const focus = this.adapter.textIndex.offsetAt(selection.focusNode, selection.focusOffset);
		if (anchor === null || focus === null) return -1;
		const start = Math.min(anchor, focus);
		const end = Math.max(anchor, focus);
		return this.state.matches.findIndex((match) => match.from === start && match.to === end);
	}

	private findNextIndex(start: number, direction: SearchDirection): number {
		const matches = this.state.matches;
		if (direction === "forward") {
			const index = matches.findIndex((match) => match.from >= start);
			return index < 0 ? 0 : index;
		}
		for (let index = matches.length - 1; index >= 0; index--) {
			if (matches[index].to <= start) return index;
		}
		return matches.length - 1;
	}

	private selectCurrentMatch(): Range | null {
		const match = this.state.matches[this.state.activeIndex];
		if (!match) return null;
		const range = this.adapter.textIndex.rangeFor(match.from, match.to);
		if (!range) return null;
		const selection = this.adapter.document.getSelection();
		if (selection) {
			selection.removeAllRanges();
			selection.addRange(range);
		}
		return range;
	}

	private updateHighlights(): void {
		const { Highlight, registry } = getCssHighlightApi(this.adapter.document);
		registry?.delete(HTML_ALL_MATCHES_HIGHLIGHT_NAME);
		registry?.delete(HTML_CURRENT_MATCH_HIGHLIGHT_NAME);
		if (!Highlight || !registry) return;

		const active = this.state.matches[this.state.activeIndex];
		const activeRange = active ? this.adapter.textIndex.rangeFor(active.from, active.to) : null;
		if (activeRange) {
			const current = new Highlight(activeRange);
			current.priority = 1;
			registry.set(HTML_CURRENT_MATCH_HIGHLIGHT_NAME, current);
		}

		const showAll = shouldShowAllMatches(
			this.settings.allMatchesDisplayMode,
			this.state.isDemandPeekActive
		);
		if (showAll) {
			const ranges = this.state.matches
				.map((match) => this.adapter.textIndex.rangeFor(match.from, match.to))
				.filter((range): range is Range => range !== null);
			if (ranges.length > 0)
				registry.set(HTML_ALL_MATCHES_HIGHLIGHT_NAME, new Highlight(...ranges));
		}
	}

	private scrollCurrentMatch(): void {
		const match = this.state.matches[this.state.activeIndex];
		const range = match ? this.adapter.textIndex.rangeFor(match.from, match.to) : null;
		if (!range) return;
		scrollTargetIntoViewIfNeeded(
			range.getBoundingClientRect(),
			this.adapter.document.documentElement,
			{
				padding: DEFAULT_SCROLL_PADDING,
			}
		);
	}

	private restoreOriginSelection(): void {
		const snapshot = this.originSelection;
		const selection = this.adapter.document.getSelection();
		if (
			!snapshot ||
			!selection ||
			!snapshot.anchorNode.isConnected ||
			!snapshot.focusNode.isConnected
		)
			return;
		selection.removeAllRanges();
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
