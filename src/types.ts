export type SearchDirection = "forward" | "backward";
import type { AllMatchesDisplayMode, SearchExitBehavior } from "commons/search";
export { shouldShowAllMatches } from "commons/search";
export type { AllMatchesDisplayMode, SearchExitBehavior } from "commons/search";

export interface MatchRange {
	from: number;
	to: number;
	chars?: { from: number; to: number }[];
	inTable?: boolean;
	tableMatchData?: {
		sectionStart: number;
		cellText: string;
		matchStartInCell: number;
		matchEndInCell: number;
		rowIndex?: number;
		colIndex?: number;
	};
}

export interface SearchQueryOptions {
	spaceAsWildcard?: boolean;
	caseSensitive?: boolean;
	wholeWord?: boolean;
	maxGapChars?: number;
	maxGapWords?: number;
}

export interface CompiledQuery {
	rawQuery: string;
	type: "wildcard" | "literal";
	caseSensitive: boolean;
	wholeWord: boolean;
	maxGapChars?: number;
	maxGapWords?: number;
	tokens?: string[];
	needle?: string;
}

export interface SearchSessionState {
	query: string;
	direction: SearchDirection;
	matches: MatchRange[];
	activeIndex: number;
	originSelection: { anchor: number; head: number };
	allMatchesDisplayMode?: AllMatchesDisplayMode;
	isDemandPeekActive?: boolean;
}

export type SecondaryHighlightStyle = "adaptive" | "underline" | "tint" | "theme" | "custom";
export type SearchInterface = "compact" | "obsidian";

export interface IncrementalSearchSettings {
	lastQuery: string;
	spaceAsWildcard: boolean;
	maxGapWords: number;
	searchInterface: SearchInterface;
	matchOnlyVisibleLinks: boolean;
	allMatchesDisplayMode: AllMatchesDisplayMode;
	searchExitBehavior: SearchExitBehavior;
	secondaryHighlightStyle: SecondaryHighlightStyle;
	secondaryProminence: number;
	secondaryEnforceLegibility: boolean;
	secondaryCustomLightColor: string;
	secondaryCustomDarkColor: string;
	debugLogging: boolean;
	recordFocusDiagnostics: boolean;
}

export const DEFAULT_SETTINGS: IncrementalSearchSettings = {
	lastQuery: "",
	spaceAsWildcard: true,
	maxGapWords: 20,
	searchInterface: "compact",
	matchOnlyVisibleLinks: true,
	allMatchesDisplayMode: "on-demand",
	searchExitBehavior: "emacs",
	secondaryHighlightStyle: "adaptive",
	secondaryProminence: 0.75,
	secondaryEnforceLegibility: true,
	secondaryCustomLightColor: "",
	secondaryCustomDarkColor: "",
	debugLogging: false,
	recordFocusDiagnostics: false,
};
