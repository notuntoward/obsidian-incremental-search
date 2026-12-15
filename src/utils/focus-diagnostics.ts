import type { DataAdapter } from "obsidian";
import { describeElement } from "./logger";

const MAX_FOCUS_EVENTS = 24;
const MAX_FOCUS_STACK_FRAMES = 32;
const MAX_FOCUS_INCIDENT_BYTES = 128 * 1024;
const MAX_FOCUS_DIAGNOSTIC_BYTES = 256 * 1024;

export interface FocusDiagnosticEvent {
	timeMs: number;
	elapsedMs: number;
	kind: "focus-call" | "focusin";
	target: string;
	relatedTarget?: string;
	stack?: string[];
}

export interface FocusDiagnosticIncident {
	operationId: string;
	openedAt: string;
	capturedAt: string;
	reason: string;
	activeElement: string;
	relatedTarget: string;
	visibilityState: DocumentVisibilityState;
	focusCallCaptureAvailable: boolean;
	events: FocusDiagnosticEvent[];
}

export interface SearchFocusRecorder {
	createIncident(
		reason: string,
		activeElement: Element | null,
		relatedTarget: Element | null,
	): FocusDiagnosticIncident;
	stop(): void;
}

let nextOperationId = 0;

function captureFocusStack(): string[] | undefined {
	const previousLimit = Error.stackTraceLimit;
	try {
		if (typeof previousLimit === "number") {
			Error.stackTraceLimit = Math.max(previousLimit, MAX_FOCUS_STACK_FRAMES + 2);
		}
		return new Error("Incremental Search focus transfer").stack?.split("\n")
			.slice(2, MAX_FOCUS_STACK_FRAMES + 2).map((frame) => frame.slice(0, 400));
	} finally {
		if (typeof previousLimit === "number") Error.stackTraceLimit = previousLimit;
	}
}

export function watchSearchFocus(input: HTMLInputElement): SearchFocusRecorder {
	const doc = input.ownerDocument;
	const win = doc.defaultView;
	const widget = input.closest(".incsearch-widget");
	const openedAt = Date.now();
	const operationId = `${openedAt.toString(36)}-${(++nextOperationId).toString(36)}`;
	const events: FocusDiagnosticEvent[] = [];
	let stopped = false;
	let focusCallCaptureAvailable = false;

	const createIncident = (
		reason: string,
		activeElement: Element | null,
		relatedTarget: Element | null,
	): FocusDiagnosticIncident => {
		const incident: FocusDiagnosticIncident = {
			operationId,
			openedAt: new Date(openedAt).toISOString(),
			capturedAt: new Date().toISOString(),
			reason,
			activeElement: describeElement(activeElement),
			relatedTarget: describeElement(relatedTarget),
			visibilityState: doc.visibilityState,
			focusCallCaptureAvailable,
			events: events.map((event) => ({ ...event, stack: event.stack?.slice() })),
		};
		while (incident.events.length && byteLength(JSON.stringify(incident)) > MAX_FOCUS_INCIDENT_BYTES) {
			incident.events.shift();
		}
		return incident;
	};

	const record = (
		kind: FocusDiagnosticEvent["kind"],
		target: Element,
		relatedTarget?: Element | null,
		stack?: string[],
	) => {
		if (events.length === MAX_FOCUS_EVENTS) events.shift();
		const timeMs = Date.now();
		events.push({
			timeMs,
			elapsedMs: timeMs - openedAt,
			kind,
			target: describeElement(target),
			...(relatedTarget ? { relatedTarget: describeElement(relatedTarget) } : {}),
			...(stack?.length ? { stack } : {}),
		});
	};

	const onFocusIn = (event: FocusEvent) => {
		const target = event.target;
		if (target instanceof win!.Element && !widget?.contains(target)) {
			record("focusin", target, event.relatedTarget instanceof win!.Element ? event.relatedTarget : null, captureFocusStack());
		}
	};

	if (win && widget) {
		doc.addEventListener("focusin", onFocusIn, true);
		const prototype = win.HTMLElement.prototype;
		const descriptor = Object.getOwnPropertyDescriptor(prototype, "focus");
		if (descriptor?.configurable && typeof descriptor.value === "function") {
			const originalFocus = descriptor.value as HTMLElement["focus"];
			const wrappedFocus: HTMLElement["focus"] = function (this: HTMLElement, ...args) {
				if (!stopped && !widget.contains(this)) {
					record("focus-call", this, null, captureFocusStack());
				}
				return Reflect.apply(originalFocus, this, args);
			};
			Object.defineProperty(prototype, "focus", { ...descriptor, value: wrappedFocus });
			focusCallCaptureAvailable = true;
			const restoreFocus = () => {
				if (prototype.focus === wrappedFocus) {
					Object.defineProperty(prototype, "focus", descriptor);
				}
			};
			return {
				createIncident,
				stop() {
					stopped = true;
					doc.removeEventListener("focusin", onFocusIn, true);
					restoreFocus();
				},
			};
		}
	}

	return {
		createIncident,
		stop() {
			stopped = true;
			if (win) doc.removeEventListener("focusin", onFocusIn, true);
		},
	};
}

function byteLength(text: string): number {
	return new TextEncoder().encode(text).byteLength;
}

export async function appendFocusDiagnostic(
	adapter: Pick<DataAdapter, "append" | "read" | "stat" | "write">,
	path: string,
	incident: FocusDiagnosticIncident,
): Promise<void> {
	const line = `${JSON.stringify(incident)}\n`;
	const lineBytes = byteLength(line);
	if (lineBytes > MAX_FOCUS_INCIDENT_BYTES) {
		throw new Error("Focus diagnostic incident exceeds the 128 KiB per-incident limit.");
	}

	const stat = await adapter.stat(path);
	if (!stat || stat.size + lineBytes <= MAX_FOCUS_DIAGNOSTIC_BYTES) {
		await adapter.append(path, line);
		return;
	}

	const existingLines = (await adapter.read(path)).split("\n").filter(Boolean);
	const firstLine = existingLines.shift();
	if (!firstLine) {
		await adapter.write(path, line);
		return;
	}

	const retainedNewest: string[] = [];
	let retainedBytes = byteLength(`${firstLine}\n${line}`);
	for (let index = existingLines.length - 1; index >= 0; index--) {
		const candidateBytes = byteLength(`${existingLines[index]}\n`);
		if (retainedBytes + candidateBytes > MAX_FOCUS_DIAGNOSTIC_BYTES) break;
		retainedNewest.push(existingLines[index]);
		retainedBytes += candidateBytes;
	}
	await adapter.write(path, `${[firstLine, ...retainedNewest.reverse()].join("\n")}\n${line}`);
}
