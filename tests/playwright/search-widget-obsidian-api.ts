import "../__mocks__/obsidian";

export * from "commons/testing/obsidian-mock";
export { setIcon } from "../__mocks__/obsidian";
export class View {}
export function parseLinktext(linktext: string): { path: string; subpath: string } {
	const index = linktext.indexOf("#");
	return index < 0
		? { path: linktext, subpath: "" }
		: { path: linktext.slice(0, index), subpath: linktext.slice(index) };
}
