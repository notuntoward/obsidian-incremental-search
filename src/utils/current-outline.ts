import type { MarkerBoxOptions } from "commons/search";

/**
 * Current-match outline geometry shared by the Markdown, HTML and PDF painters.
 * Markdown's CSS draws a 2px outline 1px outside the text over a 2px box-shadow:
 * one solid 3px band, reproduced by a 3px stroke centred 1.5px outside the text.
 */
export const CURRENT_OUTLINE_STROKE_PX = 3;
export const CURRENT_OUTLINE_PAD_PX = 1.5;
export const CURRENT_OUTLINE_RADIUS_PX = 4;

/** Box for the stroke centre; the outer half of the stroke stays inside the line box. */
export const CURRENT_MATCH_BOX: MarkerBoxOptions = {
	padX: CURRENT_OUTLINE_PAD_PX,
	padY: CURRENT_OUTLINE_PAD_PX,
	outset: CURRENT_OUTLINE_STROKE_PX / 2,
};
