import { describe, expect, it, vi } from "vitest";
import {
	appendFocusDiagnostic,
	watchSearchFocus,
	type FocusDiagnosticIncident,
} from "../src/utils/focus-diagnostics";

describe("utils: focus diagnostics", () => {
	it.each([false, true])("captures the initiating caller when focus bypasses the focus wrapper (popout=%s)", (popout) => {
		const doc = popout ? document.implementation.createHTMLDocument() : document;
		if (popout) Object.defineProperty(doc, "defaultView", { value: window });
		const widget = doc.createElement("div");
		widget.className = "incsearch-widget";
		const input = doc.createElement("input");
		widget.append(input);
		const external = doc.createElement("button");
		doc.body.append(widget, external);
		const nativeFocus = HTMLElement.prototype.focus;
		const previousLimit = Error.stackTraceLimit;
		const recorder = watchSearchFocus(input);
		vi.stubGlobal("activeDocument", doc);
		vi.stubGlobal("activeWindow", window);
		if (popout) Object.defineProperty(doc, "activeElement", { get: () => external });

		function nestedFocus(depth: number): void {
			if (depth > 0) return nestedFocus(depth - 1);
			if (popout) {
				external.dispatchEvent(new FocusEvent("focusin", { bubbles: true, relatedTarget: input }));
			} else {
				nativeFocus.call(external);
			}
		}
		function causeFocusTransfer(): void {
			nestedFocus(12);
		}

		try {
			causeFocusTransfer();
			const incident = recorder.createIncident("test", doc.activeElement, input);
			expect(incident.events.some(event => event.kind === "focus-call")).toBe(false);
			const event = incident.events.find(event => event.kind === "focusin");
			expect(event?.stack ?? []).toEqual(expect.arrayContaining([expect.stringContaining("causeFocusTransfer")]));
			expect(Error.stackTraceLimit).toBe(previousLimit);
		} finally {
			recorder.stop();
			vi.unstubAllGlobals();
			widget.remove();
			external.remove();
		}
	});

	it("captures external focus calls and restores the focus method on cleanup", () => {
		const widget = document.createElement("div");
		widget.className = "incsearch-widget";
		const input = document.createElement("input");
		widget.appendChild(input);
		const external = document.createElement("button");
		document.body.append(widget, external);
		const originalFocus = HTMLElement.prototype.focus;
		const recorder = watchSearchFocus(input);

		external.focus();

		const incident = recorder.createIncident("test", external, input);
		expect(incident.focusCallCaptureAvailable).toBe(true);
		expect(incident.events).toEqual(expect.arrayContaining([
			expect.objectContaining({ kind: "focus-call", target: "<button>", stack: expect.any(Array) }),
			expect.objectContaining({ kind: "focusin", target: "<button>" }),
		]));
		recorder.stop();
		expect(HTMLElement.prototype.focus).toBe(originalFocus);
		widget.remove();
		external.remove();
	});

	it("retains the first and newest focus incidents when the file reaches its size limit", async () => {
		let contents = "";
		const adapter = {
			append: vi.fn(async (_path: string, value: string) => { contents += value; }),
			read: vi.fn(async () => contents),
			stat: vi.fn(async () => contents
				? {
					type: "file" as const,
					size: new TextEncoder().encode(contents).byteLength,
					ctime: 0,
					mtime: 0,
				}
				: null),
			write: vi.fn(async (_path: string, value: string) => { contents = value; }),
		};
		const incident = (operationId: string): FocusDiagnosticIncident => ({
			operationId,
			openedAt: "2026-12-07T00:00:00.000Z",
			capturedAt: "2026-12-07T00:00:01.000Z",
			reason: "unexpected blur",
			activeElement: "<body>",
			relatedTarget: "<null>",
			visibilityState: "visible",
			focusCallCaptureAvailable: true,
			events: [{ timeMs: 1, elapsedMs: 1, kind: "focus-call", target: "<div>", stack: ["x".repeat(90_000)] }],
		});

		await appendFocusDiagnostic(adapter, "focus-diagnostics.jsonl", incident("first"));
		await appendFocusDiagnostic(adapter, "focus-diagnostics.jsonl", incident("middle"));
		await appendFocusDiagnostic(adapter, "focus-diagnostics.jsonl", incident("newest"));

		const stored = contents.split("\n").filter(Boolean).map((line) => JSON.parse(line) as FocusDiagnosticIncident);
		expect(stored.map(({ operationId }) => operationId)).toEqual(["first", "newest"]);
		expect(new TextEncoder().encode(contents).byteLength).toBeLessThanOrEqual(256 * 1024);
		expect(adapter.write).toHaveBeenCalledTimes(1);
	});
});
