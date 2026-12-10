import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { EditorState, EditorSelection } from "@codemirror/state";
import { searchSessionField } from "../src/session";
import {
  updateWidgetCounter,
  updatePdfWidgetCounter,
  removeWidget,
  removeAllWidgets,
  getActiveWidget,
  renderWidget,
  renderPdfWidget,
  renderHtmlWidget,
  renderSearchWidget,
  createMarkdownSessionController,
  createPdfSessionController,
  SearchSessionController,
  setFocusGuard,
} from "../src/widget";
import { SearchSessionState } from "../src/types";
import { Scope } from "./__mocks__/obsidian";

describe("widget: counter & lifecycle", () => {
  let sessionState: SearchSessionState | null = null;
  let mockView: any;
  let mockPlugin: any;

  beforeEach(() => {
    sessionState = {
      query: "word",
      direction: "forward",
      matches: [{ from: 0, to: 4 }, { from: 10, to: 14 }],
      activeIndex: 0,
      originSelection: { anchor: 0, head: 0 },
    };

    mockView = {
      state: {
        field: () => sessionState,
        doc: {
          lines: 1,
          line: () => ({ text: "word ... word", from: 0, to: 13, length: 13 }),
        },
      },
      dispatch: (tr: any) => {
        if (tr.effects) {
          const effects = Array.isArray(tr.effects) ? tr.effects : [tr.effects];
          for (const eff of effects) {
            if (eff?.value !== undefined && (eff.value === null || eff.value.matches !== undefined)) {
              sessionState = eff.value;
            }
          }
        }
      },
      dom: {
        parentElement: document.createElement("div"),
      },
      focus: () => { },
    };

    mockPlugin = {
      settings: { spaceAsWildcard: true, lastQuery: "", doubleTapWindowMs: 600, matchOnlyVisibleLinks: true },
      saveSettings: async () => { },
      app: {
        workspace: {
          getActiveFile: () => null,
        },
        metadataCache: {
          getFileCache: () => null,
        },
      }
    };
  });

  afterEach(() => {
    removeAllWidgets();
  });

  it("installs a native keymap scope after focusing and restores it across repeated searches", () => {
    const stack: Scope[] = [];
    const nativeGraphShortcut = vi.fn();
    const pushScope = vi.fn((scope: Scope) => {
      expect(document.activeElement?.classList.contains("incsearch-input")).toBe(true);
      stack.push(scope);
    });
    const popScope = vi.fn((scope: Scope) => {
      expect(stack.pop()).toBe(scope);
    });
    mockPlugin.app.keymap = { pushScope, popScope };
    const nativeDispatcher = (event: KeyboardEvent) => {
      // Simulate Obsidian's earlier window handler, before any plugin DOM listener.
      const scope = stack[stack.length - 1];
      const handler = scope?.handlers.find((entry) => entry.key === event.key);
      if (handler?.callback(event) === false) return;
      if (event.ctrlKey && event.key === "g") nativeGraphShortcut();
    };
    window.addEventListener("keydown", nativeDispatcher, true);
    document.body.appendChild(mockView.dom.parentElement);
    try {
      for (const searchInterface of ["compact", "obsidian"]) {
        mockPlugin.settings.searchInterface = searchInterface;
        renderWidget(mockView, mockPlugin, "word", "forward");
        getActiveWidget()!.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", {
          key: "g", ctrlKey: true, bubbles: true, cancelable: true,
        }));
        expect(getActiveWidget()).toBeNull();
        expect(stack).toHaveLength(0);
      }
      expect(nativeGraphShortcut).not.toHaveBeenCalled();
      expect(pushScope).toHaveBeenCalledTimes(2);
      expect(popScope).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener("keydown", nativeDispatcher, true);
      mockView.dom.parentElement.remove();
    }
  });

  it("handles updateWidgetCounter when no widget is rendered", () => {
    expect(() => updateWidgetCounter(mockView)).not.toThrow();
  });

  it("updates counter and direction when widget is rendered", () => {
    sessionState = {
      query: "word",
      direction: "forward",
      matches: [{ from: 0, to: 4 }, { from: 10, to: 14 }, { from: 20, to: 24 }],
      activeIndex: 1,
      originSelection: { anchor: 0, head: 0 },
    };

    renderWidget(mockView, mockPlugin, "word", "forward");
    const widget = getActiveWidget();
    expect(widget).not.toBeNull();

    const counter = widget?.querySelector(".incsearch-counter");
    const dir = widget?.querySelector(".incsearch-dir");

    expect(counter?.textContent).toBe("2/3");
    expect(dir?.textContent).toBe("▼");
  });

  it("shows table icon when match is in table and hides it when not in table", () => {
    sessionState = {
      query: "word",
      direction: "forward",
      matches: [
        { from: 0, to: 4, inTable: true },
        { from: 10, to: 14, inTable: false }
      ],
      activeIndex: 0,
      originSelection: { anchor: 0, head: 0 },
    };

    renderWidget(mockView, mockPlugin, "word", "forward");
    const widget = getActiveWidget();
    expect(widget).not.toBeNull();

    const counter = widget?.querySelector(".incsearch-counter");
    const tableIcon = widget?.querySelector(".incsearch-table-icon") as HTMLElement;

    expect(counter?.textContent).toBe("1/2");
    expect(tableIcon?.classList.contains("is-hidden")).toBe(false);

    // Move to match not in table
    sessionState.activeIndex = 1;
    updateWidgetCounter(mockView);
    expect(counter?.textContent).toBe("2/2");
    expect(tableIcon?.classList.contains("is-hidden")).toBe(true);
  });

  it("updates counter to 0/0 when there are no matches", () => {
    sessionState = {
      query: "nomatch",
      direction: "backward",
      matches: [],
      activeIndex: 0,
      originSelection: { anchor: 0, head: 0 },
    };

    renderWidget(mockView, mockPlugin, "nomatch", "backward");
    const widget = getActiveWidget();
    expect(widget).not.toBeNull();

    const counter = widget?.querySelector(".incsearch-counter");
    const dir = widget?.querySelector(".incsearch-dir");
    const tableIcon = widget?.querySelector(".incsearch-table-icon") as HTMLElement;

    expect(counter?.textContent).toBe("0/0");
    expect(dir?.textContent).toBe("▲");
    expect(tableIcon?.classList.contains("is-hidden")).toBe(true);
  });

  it("handles input event by recomputing query and updating counter", () => {
    renderWidget(mockView, mockPlugin, "", "forward");
    const widget = getActiveWidget();
    const input = widget?.querySelector(".incsearch-input") as HTMLInputElement;

    input.value = "word";
    input.dispatchEvent(new Event("input"));

    expect(sessionState?.query).toBe("word");
  });

  it("uses the configured word limit when typing a Markdown query", () => {
    const text = "alpha one two omega alpha omega";
    mockView.state.doc = EditorState.create({ doc: text }).doc;
    mockPlugin.settings.maxGapWords = 1;
    createMarkdownSessionController(mockView, mockPlugin).onInput("alpha omega");
    expect(sessionState?.matches.map((match) => text.slice(match.from, match.to))).toEqual(["alpha omega"]);
  });

  it("renders the Obsidian-style bar with ordered accessible controls and the existing counter", () => {
    mockPlugin.settings.searchInterface = "obsidian";
    renderWidget(mockView, mockPlugin, "word", "forward");
    const widget = getActiveWidget()!;
    expect(widget.classList.contains("incsearch-widget-obsidian")).toBe(true);
    expect(widget.getAttribute("role")).toBe("search");
    expect(widget.querySelector(".document-search > .document-search-input")).not.toBeNull();
    expect(widget.querySelector(".document-search > .document-search-buttons")?.querySelectorAll("button")).toHaveLength(4);
    expect(widget.querySelector(".incsearch-method-indicator")?.querySelector(".svg-icon")).not.toBeNull();
    expect(widget.querySelector(".incsearch-table-icon")?.parentElement?.classList.contains("incsearch-count-container")).toBe(true);
    expect(widget.querySelector("input")?.placeholder).toBe("Find...");
    expect(widget.querySelector("input")?.getAttribute("aria-label")).toBe("Incremental search");
    expect(Array.from(widget.querySelectorAll("button"), (button) => button.getAttribute("aria-label")))
      .toEqual(["Incremental Search: Backward", "Incremental Search: Forward", "Highlight all matches", "Cancel search"]);
    expect(widget.querySelector(".incsearch-counter")?.textContent).toBe("1/2");
    expect(widget.parentElement!.firstElementChild).toBe(widget);
  });

  it.each(["emacs", "obsidian"])("shows 3b mode-aware hints and retains Compact simplicity (%s)", (searchExitBehavior) => {
    mockPlugin.settings.searchExitBehavior = searchExitBehavior;
    mockPlugin.settings.searchInterface = "obsidian";
    mockPlugin.settings.allMatchesDisplayMode = "on-demand";
    renderWidget(mockView, mockPlugin, "word", "backward");
    const hints = getActiveWidget()!.querySelector(".incsearch-key-hints")!;
    expect(hints.textContent).toContain(searchExitBehavior === "emacs" ? "Enter Accept" : "Enter Next");
    expect(hints.textContent).toContain(searchExitBehavior === "emacs" ? "Esc Cancel" : "Esc Accept");
    expect(hints.textContent).toContain("Ctrl+Enter Highlights");
    mockPlugin.settings.allMatchesDisplayMode = "always";
    getActiveWidget()!.querySelector<HTMLButtonElement>('[aria-label="Highlight all matches"]')!.click();
    expect(hints.textContent).toContain("Ctrl+Enter Highlights");
    getActiveWidget()!.querySelector<HTMLButtonElement>('[aria-label="Highlight all matches"]')!.click();
    expect(hints.textContent).not.toContain("Ctrl+Enter Highlights");
    removeWidget();
    mockPlugin.settings.searchInterface = "compact";
    renderWidget(mockView, mockPlugin, "word", "forward");
    expect(getActiveWidget()!.querySelector(".incsearch-key-hints")).toBeNull();
    expect(getActiveWidget()!.querySelector(".incsearch-method-indicator")).toBeNull();
  });

  it.each(["compact", "obsidian"])("Obsidian Enter is always forward and Shift+Enter always backward in %s", (searchInterface) => {
    mockPlugin.settings.searchInterface = searchInterface;
    mockPlugin.settings.searchExitBehavior = "obsidian";
    renderWidget(mockView, mockPlugin, "word", "backward");
    const input = getActiveWidget()!.querySelector("input")!;
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(sessionState?.direction).toBe("forward");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true }));
    expect(sessionState?.direction).toBe("backward");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true }));
    expect(sessionState?.direction).toBe("backward");
  });

  it.each(["compact", "obsidian"])("captures Ctrl/Cmd+G before host shortcuts and restores the origin in %s", (searchInterface) => {
    mockPlugin.settings.searchInterface = searchInterface;
    for (const searchExitBehavior of ["emacs", "obsidian"]) {
      for (const modifier of ["ctrlKey", "metaKey"]) {
        sessionState = {
          query: "word", direction: "forward", matches: [{ from: 10, to: 14 }],
          activeIndex: 0, originSelection: { anchor: 2, head: 5 },
        };
        mockPlugin.settings.searchExitBehavior = searchExitBehavior;
        const container = mockView.dom.parentElement as HTMLElement;
        document.body.appendChild(container);
        const dispatch = vi.spyOn(mockView, "dispatch");
        const hostShortcut = vi.fn((evt: Event) => evt.stopImmediatePropagation());
        document.addEventListener("keydown", hostShortcut, true);
        try {
          renderWidget(mockView, mockPlugin, "word", "forward");
          const input = getActiveWidget()!.querySelector("input")!;
          const event = new KeyboardEvent("keydown", {
            key: "g", [modifier]: true, bubbles: true, cancelable: true,
          });
          input.dispatchEvent(event);
          expect(event.defaultPrevented).toBe(true);
          expect(hostShortcut).not.toHaveBeenCalled();
          expect(sessionState).toBeNull();
          expect(getActiveWidget()).toBeNull();
          expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
            selection: expect.objectContaining({ anchor: 2, head: 5 }),
          }));
          const count = dispatch.mock.calls.length;
          document.body.dispatchEvent(new KeyboardEvent("keydown", {
            key: "g", [modifier]: true, bubbles: true, cancelable: true,
          }));
          expect(dispatch).toHaveBeenCalledTimes(count);
        } finally {
          document.removeEventListener("keydown", hostShortcut, true);
          dispatch.mockRestore();
          removeAllWidgets();
          container.remove();
        }
      }
    }
  });

  it("uses the existing Markdown navigation and cancels back to the origin with X", () => {
    mockPlugin.settings.searchInterface = "obsidian";
    mockPlugin.settings.searchExitBehavior = "obsidian";
    renderWidget(mockView, mockPlugin, "word", "forward");
    const widget = getActiveWidget()!;
    widget.querySelector<HTMLButtonElement>('[aria-label="Incremental Search: Backward"]')!.click();
    expect(sessionState?.activeIndex).toBe(1);
    expect(sessionState?.direction).toBe("backward");
    expect(widget.querySelector(".incsearch-counter")?.textContent).toBe("2/2");
    widget.querySelector<HTMLButtonElement>('[aria-label="Incremental Search: Forward"]')!.click();
    expect(sessionState?.activeIndex).toBe(0);
    widget.querySelector<HTMLButtonElement>('[aria-label="Cancel search"]')!.click();
    expect(sessionState).toBeNull();
    expect(getActiveWidget()).toBeNull();
  });

  it("persists Always / On demand immediately without re-running or moving the Markdown search", async () => {
    mockPlugin.settings.searchInterface = "obsidian";
    mockPlugin.settings.allMatchesDisplayMode = "on-demand";
    sessionState!.isDemandPeekActive = true;
    mockPlugin.saveSettings = vi.fn(async () => {});
    renderWidget(mockView, mockPlugin, "word", "forward");
    const button = getActiveWidget()!.querySelector<HTMLButtonElement>('[aria-label="Highlight all matches"]')!;
    expect(button.getAttribute("aria-pressed")).toBe("false");
    button.click();
    expect(mockPlugin.settings.allMatchesDisplayMode).toBe("always");
    expect(sessionState?.allMatchesDisplayMode).toBe("always");
    expect(sessionState?.isDemandPeekActive).toBe(false);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    button.click();
    expect(mockPlugin.settings.allMatchesDisplayMode).toBe("on-demand");
    expect(sessionState?.allMatchesDisplayMode).toBe("on-demand");
    expect(sessionState?.isDemandPeekActive).toBe(false);
    expect(sessionState?.query).toBe("word");
    expect(sessionState?.activeIndex).toBe(0);
    expect(mockPlugin.saveSettings).toHaveBeenCalledTimes(2);
    await Promise.resolve();
  });

  it.each(["emacs", "obsidian"])("preserves %s Enter/Escape behavior in the new bar", (behavior) => {
    mockPlugin.settings.searchInterface = "obsidian";
    mockPlugin.settings.searchExitBehavior = behavior;
    renderWidget(mockView, mockPlugin, "word", "forward");
    const input = getActiveWidget()!.querySelector("input")!;
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    if (behavior === "emacs") {
      expect(getActiveWidget()).toBeNull();
    } else {
      expect(sessionState?.activeIndex).toBe(1);
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(getActiveWidget()).toBeNull();
    }
  });

  it("keeps Ctrl+Enter temporary in On demand, and does not change the persisted mode", () => {
    mockPlugin.settings.searchInterface = "obsidian";
    mockPlugin.settings.allMatchesDisplayMode = "on-demand";
    sessionState!.allMatchesDisplayMode = "on-demand";
    renderWidget(mockView, mockPlugin, "word", "forward");
    const widget = getActiveWidget()!;
    widget.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Enter", ctrlKey: true, bubbles: true, cancelable: true,
    }));
    expect(sessionState?.isDemandPeekActive).toBe(true);
    expect(mockPlugin.settings.allMatchesDisplayMode).toBe("on-demand");
    expect(widget.querySelector('[aria-label="Highlight all matches"]')?.getAttribute("aria-pressed")).toBe("false");
  });

  it("keeps the compact interface and its controls unchanged by default", () => {
    renderWidget(mockView, mockPlugin, "word", "forward");
    expect(getActiveWidget()!.classList.contains("incsearch-widget-obsidian")).toBe(false);
    expect(getActiveWidget()!.querySelector("button")).toBeNull();
  });

  it("reserves space in the owning view content and removes the layout class on close or unload", () => {
    mockPlugin.settings.searchInterface = "obsidian";
    const host = document.createElement("div");
    host.className = "view-content";
    host.appendChild(mockView.dom.parentElement);
    renderWidget(mockView, mockPlugin, "", "forward");
    expect(host.firstElementChild).toBe(getActiveWidget());
    expect(host.classList.contains("incsearch-bar-host")).toBe(true);
    removeWidget();
    expect(host.classList.contains("incsearch-bar-host")).toBe(false);
    renderWidget(mockView, mockPlugin, "", "forward");
    removeAllWidgets();
    expect(host.classList.contains("incsearch-bar-host")).toBe(false);
    expect(host.querySelector(".incsearch-widget")).toBeNull();
  });

  it("reports a highlight preference save failure explicitly", async () => {
    mockPlugin.settings.searchInterface = "obsidian";
    mockPlugin.settings.allMatchesDisplayMode = "on-demand";
    const error = new Error("storage unavailable");
    mockPlugin.saveSettings = vi.fn(async () => { throw error; });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      renderWidget(mockView, mockPlugin, "word", "forward");
      getActiveWidget()!.querySelector<HTMLButtonElement>('[aria-label="Highlight all matches"]')!.click();
      await vi.waitFor(() => {
        expect(log).toHaveBeenCalledWith("Incremental Search: could not save highlight mode", error);
      });
    } finally {
      log.mockRestore();
    }
  });

  it("uses the PDF controller for the new bar controls, persistence and cancellation", () => {
    mockPlugin.settings.searchInterface = "obsidian";
    mockPlugin.settings.allMatchesDisplayMode = "on-demand";
    mockPlugin.saveSettings = vi.fn(async () => {});
    const controller: any = {
      adapter: { containerEl: document.createElement("div") },
      state: { query: "word", totalMatchesCount: 7, activeIndex: 2, direction: "backward" },
      advance: vi.fn(),
      setAllMatchesDisplayMode: vi.fn(),
      cancel: vi.fn(),
    };
    const close = vi.fn(() => removeWidget());
    renderPdfWidget(controller, mockPlugin, "word", "backward", close);
    const widget = getActiveWidget()!;
    expect(widget.querySelector(".incsearch-counter")?.textContent).toBe("3/7");
    widget.querySelector<HTMLButtonElement>('[aria-label="Incremental Search: Backward"]')!.click();
    widget.querySelector<HTMLButtonElement>('[aria-label="Incremental Search: Forward"]')!.click();
    expect(controller.advance.mock.calls).toEqual([["backward"], ["forward"]]);
    widget.querySelector<HTMLButtonElement>('[aria-label="Highlight all matches"]')!.click();
    expect(controller.setAllMatchesDisplayMode).toHaveBeenCalledWith("always");
    expect(mockPlugin.settings.allMatchesDisplayMode).toBe("always");
    expect(mockPlugin.saveSettings).toHaveBeenCalledTimes(1);
    widget.querySelector<HTMLButtonElement>('[aria-label="Cancel search"]')!.click();
    expect(controller.cancel).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(getActiveWidget()).toBeNull();
  });

  it.each(["compact", "obsidian"])("Ctrl+G cancels the PDF controller once in %s", (searchInterface) => {
    mockPlugin.settings.searchInterface = searchInterface;
    mockPlugin.settings.searchExitBehavior = "obsidian";
    const container = document.createElement("div");
    document.body.appendChild(container);
    const controller: any = {
      adapter: { containerEl: container },
      state: { query: "word", totalMatchesCount: 7, activeIndex: 2, direction: "backward" },
      cancel: vi.fn(),
    };
    const close = vi.fn(() => removeWidget());
    const hostShortcut = vi.fn((evt: Event) => evt.stopImmediatePropagation());
    document.addEventListener("keydown", hostShortcut, true);
    try {
      renderPdfWidget(controller, mockPlugin, "word", "backward", close);
      getActiveWidget()!.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", {
        key: "g", ctrlKey: true, bubbles: true, cancelable: true,
      }));
      expect(controller.cancel).toHaveBeenCalledTimes(1);
      expect(hostShortcut).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledTimes(1);
      expect(mockPlugin.settings.lastQuery).toBe("word");
      expect(getActiveWidget()).toBeNull();
    } finally {
      document.removeEventListener("keydown", hostShortcut, true);
      container.remove();
    }
  });

  it("handles Enter keydown by committing the match", () => {
    renderWidget(mockView, mockPlugin, "word", "forward");
    const widget = getActiveWidget();
    const input = widget?.querySelector(".incsearch-input") as HTMLInputElement;

    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    input.dispatchEvent(event);

    expect(mockPlugin.settings.lastQuery).toBe("word");
    expect(getActiveWidget()).toBeNull();
  });

  it("handles Escape keydown by cancelling session", () => {
    renderWidget(mockView, mockPlugin, "word", "forward");
    const widget = getActiveWidget();
    const input = widget?.querySelector(".incsearch-input") as HTMLInputElement;

    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    input.dispatchEvent(event);

    expect(getActiveWidget()).toBeNull();
  });

  it("removes active widget cleanly", () => {
    renderWidget(mockView, mockPlugin, "", "forward");
    expect(getActiveWidget()).not.toBeNull();

    removeWidget(mockView);
    expect(getActiveWidget()).toBeNull();
  });

  it("leaves unassigned Ctrl+S and Ctrl+R alone in renderPdfWidget", () => {
    let advancedDir: string | null = null;
    const mockController: any = {
      adapter: { containerEl: document.createElement("div") },
      state: { matches: [{ id: "m1" }, { id: "m2" }], activeIndex: 0, direction: "forward", isScanning: false, query: "test" },
      advance: (dir: string) => {
        advancedDir = dir;
      },
      search: async () => { },
    };

    let closed = false;
    renderPdfWidget(mockController, mockPlugin, "test", "forward", () => {
      closed = true;
    });

    const widget = getActiveWidget();
    const input = widget?.querySelector(".incsearch-input") as HTMLInputElement;

    const ctrlSEvent = new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true });
    input.dispatchEvent(ctrlSEvent);
    expect(advancedDir).toBeNull();
    expect(ctrlSEvent.defaultPrevented).toBe(false);
    expect(closed).toBe(false);

    const ctrlREvent = new KeyboardEvent("keydown", { key: "r", ctrlKey: true, bubbles: true, cancelable: true });
    input.dispatchEvent(ctrlREvent);
    expect(advancedDir).toBeNull();
    expect(ctrlREvent.defaultPrevented).toBe(false);
    expect(closed).toBe(false);
  });

  it.each([
    ["compact", "emacs"], ["obsidian", "emacs"],
    ["compact", "obsidian"], ["obsidian", "obsidian"],
  ])("retains undocumented F3 aliases in %s with %s behavior", (searchInterface, searchExitBehavior) => {
    mockPlugin.settings.searchInterface = searchInterface;
    mockPlugin.settings.searchExitBehavior = searchExitBehavior;
    renderWidget(mockView, mockPlugin, "word", "forward");
    const input = getActiveWidget()!.querySelector("input")!;
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "F3", bubbles: true, cancelable: true }));
    expect(sessionState?.activeIndex).toBe(1);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "F3", shiftKey: true, bubbles: true, cancelable: true }));
    expect(sessionState?.activeIndex).toBe(0);
    expect(getActiveWidget()?.querySelector(".incsearch-key-hints")?.textContent ?? "").not.toContain("F3");
  });

  it("handles Enter and Escape in Emacs mode (default) in editor widget", () => {
    mockPlugin.settings.searchExitBehavior = "emacs";
    sessionState = {
      query: "word",
      direction: "forward",
      matches: [{ from: 0, to: 4 }, { from: 10, to: 14 }],
      activeIndex: 0,
      originSelection: { anchor: 0, head: 0 },
    };

    renderWidget(mockView, mockPlugin, "word", "forward");
    const widget = getActiveWidget();
    const input = widget?.querySelector(".incsearch-input") as HTMLInputElement;

    // Press Escape -> should cancel session and close widget
    const escEvent = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    input.dispatchEvent(escEvent);
    expect(getActiveWidget()).toBeNull();
  });

  it("handles Enter, Shift+Enter, and Escape in Obsidian mode in editor widget", () => {
    mockPlugin.settings.searchExitBehavior = "obsidian";
    sessionState = {
      query: "word",
      direction: "forward",
      matches: [{ from: 0, to: 4 }, { from: 10, to: 14 }],
      activeIndex: 0,
      originSelection: { anchor: 0, head: 0 },
    };

    renderWidget(mockView, mockPlugin, "word", "forward");
    const widget = getActiveWidget();
    const input = widget?.querySelector(".incsearch-input") as HTMLInputElement;

    // Press Enter -> should advance forward to next match and stay open
    const enterEvent = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    input.dispatchEvent(enterEvent);
    expect(sessionState?.activeIndex).toBe(1);
    expect(getActiveWidget()).not.toBeNull();

    // Press Shift+Enter -> should advance backward (reverse direction) and stay open
    const shiftEnterEvent = new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true });
    input.dispatchEvent(shiftEnterEvent);
    expect(sessionState?.activeIndex).toBe(0);
    expect(getActiveWidget()).not.toBeNull();

    // Press Escape -> should accept current match and close widget
    const escEvent = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    input.dispatchEvent(escEvent);
    expect(mockPlugin.settings.lastQuery).toBe("word");
    expect(getActiveWidget()).toBeNull();
  });

  it("handles Enter and Escape in Obsidian mode in PDF widget", () => {
    mockPlugin.settings.searchExitBehavior = "obsidian";
    let advancedDir: string | null = null;
    let accepted = false;
    let cancelled = false;
    const mockController: any = {
      adapter: { containerEl: document.createElement("div") },
      state: { matches: [{ id: "m1" }, { id: "m2" }], activeIndex: 0, direction: "forward", isScanning: false, query: "test" },
      advance: (dir: string) => {
        advancedDir = dir;
      },
      search: async () => { },
      accept: () => {
        accepted = true;
      },
      cancel: () => {
        cancelled = true;
      },
    };

    let closed = false;
    renderPdfWidget(mockController, mockPlugin, "test", "forward", () => {
      closed = true;
    });

    const widget = getActiveWidget();
    const input = widget?.querySelector(".incsearch-input") as HTMLInputElement;

    // Press Enter -> should advance forward and remain open
    const enterEvent = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    input.dispatchEvent(enterEvent);
    expect(advancedDir).toBe("forward");
    expect(closed).toBe(false);

    // Press Escape -> should accept and close
    const escEvent = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    input.dispatchEvent(escEvent);
    expect(accepted).toBe(true);
    expect(cancelled).toBe(false);
    expect(closed).toBe(true);
  });

  it("handles Ctrl+Enter in editor widget to toggle demand highlights", () => {
    mockPlugin.settings.allMatchesDisplayMode = "on-demand";
    sessionState = {
      query: "word",
      direction: "forward",
      matches: [{ from: 0, to: 4 }, { from: 10, to: 14 }],
      activeIndex: 0,
      originSelection: { anchor: 0, head: 0 },
      allMatchesDisplayMode: "on-demand",
      isDemandPeekActive: false,
    };

    renderWidget(mockView, mockPlugin, "word", "forward");
    const widget = getActiveWidget();
    const input = widget?.querySelector(".incsearch-input") as HTMLInputElement;

    // Press Ctrl+Enter -> toggles highlights on
    const ctrlEnterEvent = new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true });
    input.dispatchEvent(ctrlEnterEvent);
    expect(sessionState?.isDemandPeekActive).toBe(true);
    expect(getActiveWidget()).not.toBeNull();

    // Press Ctrl+Enter again -> toggles highlights off
    const ctrlEnterEvent2 = new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true });
    input.dispatchEvent(ctrlEnterEvent2);
    expect(sessionState?.isDemandPeekActive).toBe(false);
    expect(getActiveWidget()).not.toBeNull();
  });

  it("handles Ctrl+Enter in PDF widget to toggle demand highlights", () => {
    let toggled = false;
    const mockController: any = {
      adapter: { containerEl: document.createElement("div") },
      settings: { allMatchesDisplayMode: "on-demand" },
      state: { matches: [{ id: "m1" }], activeIndex: 0, direction: "forward", isScanning: false, query: "test", isDemandPeekActive: false },
      search: async () => { },
      toggleDemandHighlights: () => {
        toggled = true;
      },
    };

    renderPdfWidget(mockController, mockPlugin, "test", "forward", () => { });
    const widget = getActiveWidget();
    const input = widget?.querySelector(".incsearch-input") as HTMLInputElement;

    const ctrlEnterEvent = new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true });
    input.dispatchEvent(ctrlEnterEvent);
    expect(toggled).toBe(true);
    expect(ctrlEnterEvent.defaultPrevented).toBe(true);
  });
});

describe("widget: focus-guard regression", () => {
  let sessionState: SearchSessionState | null = null;
  let mockView: any;
  let mockPlugin: any;

  beforeEach(() => {
    vi.useFakeTimers();

    sessionState = {
      query: "word",
      direction: "forward",
      matches: [{ from: 0, to: 4 }, { from: 10, to: 14 }],
      activeIndex: 0,
      originSelection: { anchor: 0, head: 0 },
    };

    mockView = {
      state: {
        field: () => sessionState,
        doc: {
          lines: 1,
          line: () => ({ text: "word ... word", from: 0, to: 13, length: 13 }),
        },
      },
      dispatch: (tr: any) => {
        if (tr.effects) {
          const effects = Array.isArray(tr.effects) ? tr.effects : [tr.effects];
          for (const eff of effects) {
            if (eff?.value !== undefined && (eff.value === null || eff.value.matches !== undefined)) {
              sessionState = eff.value;
            }
          }
        }
      },
      dom: { parentElement: document.createElement("div") },
      focus: () => { },
    };

    mockPlugin = {
      settings: {
        spaceAsWildcard: false,
        lastQuery: "",
        matchOnlyVisibleLinks: false,
        allMatchesDisplayMode: "off",
        searchExitBehavior: "emacs",
      },
      saveSettings: async () => { },
      app: {
        workspace: { getActiveFile: () => null },
        metadataCache: { getFileCache: () => null },
      },
    };
  });

  afterEach(() => {
    removeAllWidgets();
    vi.useRealTimers();
  });

  it("setFocusGuard is exported and callable", () => {
    // Should not throw; arms the guard for 200 ms (default)
    expect(() => setFocusGuard()).not.toThrow();
    // Custom duration should also work
    expect(() => setFocusGuard(500)).not.toThrow();
  });

  it("blur during focus-guard window re-focuses input instead of closing session", () => {
    renderWidget(mockView, mockPlugin, "word", "forward");
    const widget = getActiveWidget();
    const input = widget?.querySelector(".incsearch-input") as HTMLInputElement;
    expect(widget).not.toBeNull();

    // Arm the guard so the widget believes it was just focused programmatically
    setFocusGuard(200);

    // Mock input.focus so we can observe re-focus calls
    let focusCallCount = 0;
    const origFocus = input.focus.bind(input);
    input.focus = () => { focusCallCount++; origFocus(); };

    // Dispatch a blur event while the guard is still live (< 200 ms elapsed)
    input.dispatchEvent(new FocusEvent("blur"));

    // Advance time past the blur handler's 100 ms debounce, but still within the 200 ms guard
    vi.advanceTimersByTime(100);

    // Guard should have re-focused the input rather than closing the session
    expect(focusCallCount).toBeGreaterThan(0);
    expect(getActiveWidget()).not.toBeNull();
    expect(sessionState).not.toBeNull();
  });

  it("blur after focus-guard expires closes the session normally", () => {
    renderWidget(mockView, mockPlugin, "word", "forward");
    const widget = getActiveWidget();
    const input = widget?.querySelector(".incsearch-input") as HTMLInputElement;
    expect(widget).not.toBeNull();

    // Arm a very short guard (1 ms) that will have expired by the time the blur handler fires
    setFocusGuard(1);

    // Advance time past the guard duration so it has expired
    vi.advanceTimersByTime(5);

    // Dispatch blur and advance past the 100 ms debounce
    input.dispatchEvent(new FocusEvent("blur"));
    vi.advanceTimersByTime(110);

    // Guard has expired → session should be closed
    expect(getActiveWidget()).toBeNull();
    expect(sessionState).toBeNull();
  });

  it("renderWidget arms the focus-guard on initial render", () => {
    // Patch Date.now so we can observe that the guard is set to a future time
    const before = Date.now();
    renderWidget(mockView, mockPlugin, "", "forward");

    // Simulate an immediate blur (e.g. from a CM dispatch stealing focus)
    const widget = getActiveWidget();
    const input = widget?.querySelector(".incsearch-input") as HTMLInputElement;

    let refocused = false;
    const origFocus = input.focus.bind(input);
    input.focus = () => { refocused = true; origFocus(); };

    input.dispatchEvent(new FocusEvent("blur"));
    // Advance time inside the blur debounce but before guard expires
    vi.advanceTimersByTime(100);

    // The guard should have been active and re-focused the input
    expect(refocused).toBe(true);
    expect(getActiveWidget()).not.toBeNull();
    void before; // suppress unused warning
  });

  it("PDF widget: blur during focus-guard window re-focuses instead of calling onClose", () => {
    const mockController: any = {
      adapter: { containerEl: document.createElement("div") },
      state: {
        matches: [{ id: "m1" }],
        activeIndex: 0,
        direction: "forward",
        isScanning: false,
        query: "test",
      },
      search: async () => { },
      onStateChange: null,
    };

    let closed = false;
    renderPdfWidget(mockController, mockPlugin, "test", "forward", () => {
      closed = true;
    });

    const widget = getActiveWidget();
    const input = widget?.querySelector(".incsearch-input") as HTMLInputElement;
    expect(widget).not.toBeNull();

    // Guard was armed by renderPdfWidget; immediately dispatch blur
    let refocused = false;
    const origFocus = input.focus.bind(input);
    input.focus = () => { refocused = true; origFocus(); };

    input.dispatchEvent(new FocusEvent("blur"));
    // Advance to just inside the blur debounce window (100 ms), within the 200 ms guard
    vi.advanceTimersByTime(100);

    expect(refocused).toBe(true);
    expect(closed).toBe(false);
    expect(getActiveWidget()).not.toBeNull();
  });

  it("PDF widget: blur after focus-guard expires calls onClose", () => {
    const mockController: any = {
      adapter: { containerEl: document.createElement("div") },
      state: {
        matches: [],
        activeIndex: 0,
        direction: "forward",
        isScanning: false,
        query: "",
      },
      search: async () => { },
      onStateChange: null,
    };

    let closed = false;
    renderPdfWidget(mockController, mockPlugin, "", "forward", () => {
      closed = true;
    });

    const widget = getActiveWidget();
    const input = widget?.querySelector(".incsearch-input") as HTMLInputElement;

    // Manually expire the guard
    setFocusGuard(1);
    vi.advanceTimersByTime(5); // guard is now expired

    input.dispatchEvent(new FocusEvent("blur"));
    vi.advanceTimersByTime(110); // past the 100 ms debounce

    expect(closed).toBe(true);
  });

  it("HTML++ search refocuses during its guard and records an unexpected later focus loss", () => {
    const containerEl = document.createElement("div");
    document.body.appendChild(containerEl);
    const htmlController: any = {
      adapter: { containerEl },
      state: { query: "needle", direction: "forward" },
      getCounterState: () => ({ current: 1, total: 1, direction: "forward" }),
      onInput: vi.fn(),
      advance: vi.fn(),
      toggleDemandHighlights: vi.fn(),
      setAllMatchesDisplayMode: vi.fn(async () => {}),
      accept: vi.fn(),
      cancel: vi.fn(),
    };
    const recordFocusIncident = vi.fn();
    const settings = { ...mockPlugin.settings, recordFocusDiagnostics: true };
    const external = document.createElement("button");
    document.body.appendChild(external);

    renderHtmlWidget(
      htmlController,
      { app: mockPlugin.app, settings, saveSettings: vi.fn(), recordFocusIncident },
      "needle",
      "forward",
      removeWidget,
    );
    const input = getActiveWidget()!.querySelector("input")!;

    external.focus();
    vi.advanceTimersByTime(100);
    expect(document.activeElement).toBe(input);
    expect(htmlController.accept).not.toHaveBeenCalled();
    expect(recordFocusIncident).not.toHaveBeenCalled();

    vi.advanceTimersByTime(150);
    external.focus();
    vi.advanceTimersByTime(110);

    expect(htmlController.accept).toHaveBeenCalledWith(false);
    expect(recordFocusIncident).toHaveBeenCalledTimes(1);
    const incident = recordFocusIncident.mock.calls[0][0];
    expect(incident.reason).toContain("focus guard expired");
    expect(incident.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "focus-call", target: "<button>", stack: expect.any(Array) }),
    ]));
    expect(incident).not.toHaveProperty("query");
    containerEl.remove();
    external.remove();
  });
});

describe("widget: unified SearchSessionController & adapters", () => {
  it("createMarkdownSessionController returns correct counter state when session is empty or active", () => {
    let sessionState: SearchSessionState | null = null;
    const mockView: any = {
      state: { field: () => sessionState },
      dom: { parentElement: document.createElement("div") },
    };
    const mockPlugin: any = {
      app: { workspace: { getActiveFile: () => null }, metadataCache: { getFileCache: () => null } },
      settings: { spaceAsWildcard: true, matchOnlyVisibleLinks: true, allMatchesDisplayMode: "off" },
      saveSettings: async () => { },
    };

    const ctrl = createMarkdownSessionController(mockView, mockPlugin);
    expect(ctrl.containerEl).toBe(mockView.dom.parentElement);

    // Empty session
    expect(ctrl.getCounterState()).toEqual({
      current: 0,
      total: 0,
      direction: "forward",
      inTable: false,
    });

    // Active session with 3 matches, match 1 active, in table
    sessionState = {
      query: "hello",
      direction: "backward",
      matches: [
        { from: 0, to: 5, inTable: false },
        { from: 10, to: 15, inTable: true },
        { from: 20, to: 25, inTable: false },
      ],
      activeIndex: 1,
      originSelection: { anchor: 0, head: 0 },
    };

    expect(ctrl.getCounterState()).toEqual({
      current: 2,
      total: 3,
      direction: "backward",
      inTable: true,
    });
  });

  it("createPdfSessionController handles streaming totalMatchesCount and state correctly", () => {
    let accepted = false;
    let cancelled = false;
    let closed = false;
    const mockController: any = {
      adapter: { containerEl: document.createElement("div") },
      state: {
        activeIndex: 0,
        direction: "forward",
        isScanning: false,
        query: "pdf query",
        totalMatchesCount: undefined,
      },
      search: async () => { },
      advance: () => { },
      toggleDemandHighlights: () => { },
      accept: () => { accepted = true; },
      cancel: () => { cancelled = true; },
      onStateChange: null,
    };
    const mockPlugin: any = {
      settings: { lastQuery: "" },
      saveSettings: async () => { },
    };

    const ctrl = createPdfSessionController(mockController, mockPlugin, () => { closed = true; });
    expect(ctrl.containerEl).toBe(mockController.adapter.containerEl);

    // Before the native find controller reports a result, totalMatchesCount is undefined;
    // the counter shows 0/0 (with isScanning reflecting whether a query is in flight).
    expect(ctrl.getCounterState()).toEqual({
      current: 0,
      total: 0,
      direction: "forward",
      isScanning: false,
      inTable: false,
    });

    // Streaming state: totalMatchesCount set
    mockController.state.totalMatchesCount = 42;
    mockController.state.activeIndex = 5;
    expect(ctrl.getCounterState()).toEqual({
      current: 6,
      total: 42,
      direction: "forward",
      isScanning: false,
      inTable: false,
    });

    // 0 matches found with totalMatchesCount = 0
    mockController.state.totalMatchesCount = 0;
    expect(ctrl.getCounterState()).toEqual({
      current: 0,
      total: 0,
      direction: "forward",
      isScanning: false,
      inTable: false,
    });

    // Accept saves lastQuery and calls onClose
    ctrl.accept();
    expect(accepted).toBe(true);
    expect(mockPlugin.settings.lastQuery).toBe("pdf query");
    expect(closed).toBe(true);

    // Cancel saves lastQuery and calls onClose
    closed = false;
    ctrl.cancel();
    expect(cancelled).toBe(true);
    expect(closed).toBe(true);

    // onStateChange setter/getter works
    let stateFired = false;
    ctrl.onStateChange = () => { stateFired = true; };
    expect(ctrl.onStateChange).not.toBeNull();
    mockController.onStateChange?.(mockController.state);
    expect(stateFired).toBe(true);
  });

  it("renderSearchWidget directly works with a custom SearchSessionController", () => {
    let advancedDir: string | null = null;
    let queryInput = "";
    let accepted = false;
    let cancelled = false;
    let toggled = false;

    const mockCtrl: SearchSessionController = {
      containerEl: document.createElement("div"),
      getCounterState: () => ({
        current: queryInput ? 1 : 0,
        total: queryInput ? 5 : 0,
        direction: "forward",
        inTable: false,
      }),
      onInput: (q: string) => { queryInput = q; },
      advance: (dir) => { advancedDir = dir; },
      toggleDemandHighlights: () => { toggled = true; },
      setAllMatchesDisplayMode: async () => {},
      accept: () => { accepted = true; removeWidget(); },
      cancel: () => { cancelled = true; removeWidget(); },
    };

    const settings: any = {
      searchExitBehavior: "emacs",
    };

    renderSearchWidget(mockCtrl, settings, "", "forward");
    const widget = getActiveWidget();
    expect(widget).not.toBeNull();

    const input = widget?.querySelector(".incsearch-input") as HTMLInputElement;
    const counter = widget?.querySelector(".incsearch-counter");
    expect(counter?.textContent).toBe("0/0");

    // Type query -> triggers onInput & updates counter
    input.value = "custom";
    input.dispatchEvent(new Event("input"));
    expect(queryInput).toBe("custom");
    expect(counter?.textContent).toBe("1/5");

    // F3 remains a shared, unadvertised navigation alias.
    const f3 = new KeyboardEvent("keydown", { key: "F3", bubbles: true, cancelable: true });
    input.dispatchEvent(f3);
    expect(advancedDir).toBe("forward");

    // Toggle demand via Ctrl+Enter
    const ctrlEnter = new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true });
    input.dispatchEvent(ctrlEnter);
    expect(toggled).toBe(true);

    // Accept via Enter in Emacs mode
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    input.dispatchEvent(enter);
    expect(accepted).toBe(true);
    expect(getActiveWidget()).toBeNull();
  });

  it("updateWidgetCounter supports both SearchSessionController and EditorView overloads", () => {
    const container = document.createElement("div");
    const mockCtrl: SearchSessionController = {
      containerEl: container,
      getCounterState: () => ({
        current: 3,
        total: 10,
        direction: "backward",
        inTable: true,
      }),
      onInput: () => { },
      advance: () => { },
      toggleDemandHighlights: () => { },
      setAllMatchesDisplayMode: async () => {},
      accept: () => { },
      cancel: () => { },
    };

    renderSearchWidget(mockCtrl, { searchExitBehavior: "emacs" } as any, "", "backward");
    const widget = getActiveWidget();
    const counter = widget?.querySelector(".incsearch-counter");
    const dir = widget?.querySelector(".incsearch-dir");
    const tableIcon = widget?.querySelector(".incsearch-table-icon") as HTMLElement;

    // Passing SearchSessionController directly
    updateWidgetCounter(mockCtrl);
    expect(counter?.textContent).toBe("3/10");
    expect(dir?.textContent).toBe("▲");
    expect(tableIcon.classList.contains("is-hidden")).toBe(false);

    // updatePdfWidgetCounter convenience alias: before totalMatchesCount arrives from the
    // native find controller, the counter shows 0/0.
    const mockPdfCtrl: any = {
      state: {
        activeIndex: 0,
        direction: "forward",
        isScanning: false,
        query: "x",
        totalMatchesCount: undefined,
      },
    };
    updatePdfWidgetCounter(mockPdfCtrl);
    expect(counter?.textContent).toBe("0/0");
    expect(dir?.textContent).toBe("▼");

    removeWidget();
  });
});

describe("widget: blur focus hand-off and pop-out windows", () => {
  const settings: any = { searchExitBehavior: "emacs" };

  const makeController = (containerEl: HTMLElement) => {
    const accept = vi.fn();
    const controller: SearchSessionController = {
      containerEl,
      getCounterState: () => ({ current: 0, total: 0, direction: "forward", inTable: false }),
      onInput: () => { },
      advance: () => { },
      toggleDemandHighlights: () => { },
      setAllMatchesDisplayMode: async () => {},
      accept,
      cancel: () => { },
    };
    return { controller, accept };
  };

  /** Mounts a container in `doc`, renders the widget, and expires the focus guard. */
  const mount = (doc: Document) => {
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const { controller, accept } = makeController(container);
    renderSearchWidget(controller, settings, "q", "forward");
    const input = getActiveWidget()!.querySelector(".incsearch-input") as HTMLInputElement;
    vi.advanceTimersByTime(250); // guard (200ms) expires
    return { container, input, accept };
  };

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    removeAllWidgets();
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("blur to a real element elsewhere accepts WITHOUT refocusing the editor (regression: bounce back after clicking another pane)", () => {
    const { input, accept } = mount(document);
    const other = document.createElement("textarea");
    document.body.appendChild(other);
    other.focus(); // jsdom fires a real blur on the input

    vi.advanceTimersByTime(110);

    expect(input.isConnected).toBe(true);
    expect(accept).toHaveBeenCalledTimes(1);
    expect(accept).toHaveBeenCalledWith(false);
  });

  it("blur that leaves focus on body accepts and still asks to refocus the editor", () => {
    const { input, accept } = mount(document);
    input.blur();
    expect(document.activeElement).toBe(document.body);

    input.dispatchEvent(new FocusEvent("blur"));
    vi.advanceTimersByTime(110);

    expect(accept).toHaveBeenCalledWith(true);
  });

  it("markdown controller forwards refocus=false to commitMatch so view.focus() is not called", () => {
    const focus = vi.fn();
    const session = {
      query: "w",
      direction: "forward",
      matches: [{ from: 0, to: 1 }],
      activeIndex: 0,
      originSelection: { anchor: 0, head: 0 },
    };
    const view: any = {
      state: { field: () => session },
      dispatch: () => { },
      dom: { parentElement: document.createElement("div") },
      focus,
    };
    const ctrl = createMarkdownSessionController(view, {
      app: {} as any,
      settings: { lastQuery: "" } as any,
      saveSettings: async () => { },
    });
    ctrl.accept(false);
    expect(focus).not.toHaveBeenCalled();
    ctrl.accept();
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["compact", "emacs", false],
    ["compact", "obsidian", false],
    ["obsidian", "emacs", false],
    ["obsidian", "obsidian", false],
    ["compact", "emacs", true],
    ["compact", "obsidian", true],
    ["obsidian", "emacs", true],
    ["obsidian", "obsidian", true],
  ])("preserves the clicked selection on blur (%s, %s, popout=%s)", (searchInterface, searchExitBehavior, popout) => {
    const doc = popout ? document.implementation.createHTMLDocument("popout") : document;
    const container = doc.createElement("div");
    const editor = doc.createElement("div");
    editor.contentEditable = "true";
    container.appendChild(editor);
    doc.body.appendChild(container);
    const text = "Approx. 6 wks gait train reduces cartilage deterioration";
    const matchStart = text.indexOf("cartilage");
    let state = EditorState.create({
      doc: text,
      selection: { anchor: 8 },
      extensions: [searchSessionField.init(() => ({
        query: "cartilage",
        direction: "forward",
        matches: [{ from: matchStart, to: matchStart + "cartilage".length }],
        activeIndex: 0,
        originSelection: { anchor: 8, head: 8 },
      }))],
    });
    const focus = vi.fn();
    const dispatch = vi.fn((tr) => { state = state.update(tr).state; });
    const view: any = {
      get state() { return state; },
      dispatch,
      dom: editor,
      focus,
    };
    const plugin: any = {
      app: {},
      settings: { ...settings, searchInterface, searchExitBehavior, lastQuery: "" },
      saveSettings: vi.fn(async () => {}),
    };
    vi.stubGlobal("activeDocument", doc);
    vi.stubGlobal("activeWindow", window);
    const activeElement = vi.spyOn(doc, "activeElement", "get");
    try {
      renderWidget(view, plugin, "cartilage", "forward");
      vi.advanceTimersByTime(250);
      const input = getActiveWidget()!.querySelector("input")!;
      activeElement.mockReturnValue(editor);
      input.dispatchEvent(new FocusEvent("blur", { relatedTarget: editor }));
      // CodeMirror places the clicked cursor before the delayed blur cleanup.
      const clickedSelection = EditorSelection.cursor(3);
      state = state.update({ selection: clickedSelection }).state;
      vi.advanceTimersByTime(110);

      expect(state.selection.main).toEqual(clickedSelection);
      expect(state.field(searchSessionField)).toBeNull();
      expect(getActiveWidget()).toBeNull();
      expect(focus).not.toHaveBeenCalled();
      expect(dispatch.mock.calls.every(([tr]) => tr.selection === undefined)).toBe(true);
      expect(plugin.settings.lastQuery).toBe("cartilage");
      expect(plugin.saveSettings).toHaveBeenCalledTimes(1);
    } finally {
      activeElement.mockRestore();
      vi.unstubAllGlobals();
      container.remove();
    }
  });

  it("evaluates focus against the widget's own (pop-out) document, not the main document", () => {
    const popout = document.implementation.createHTMLDocument("popout");
    const { input, accept } = mount(popout);
    const other = popout.createElement("textarea");
    popout.body.appendChild(other);
    // jsdom does not track focus for documents without a browsing context, so stub it.
    Object.defineProperty(popout, "activeElement", { get: () => other, configurable: true });
    // The main document has nothing focused; a main-document check would see <body> here.
    expect(document.activeElement).toBe(document.body);

    input.dispatchEvent(new FocusEvent("blur"));
    vi.advanceTimersByTime(110);

    expect(accept).toHaveBeenCalledWith(false);
  });

  it.each(["compact", "obsidian"])("scopes Ctrl+G to the %s search UI in its owning pop-out document", (searchInterface) => {
    const popout = document.implementation.createHTMLDocument("popout");
    const container = popout.createElement("div");
    popout.body.appendChild(container);
    const { controller } = makeController(container);
    const cancel = vi.spyOn(controller, "cancel").mockImplementation(() => removeWidget());
    vi.stubGlobal("activeDocument", popout);
    vi.stubGlobal("activeWindow", window);
    try {
      renderSearchWidget(controller, { ...settings, searchInterface }, "q", "forward");
      const input = getActiveWidget()!.querySelector("input")!;
      Object.defineProperty(popout, "activeElement", { get: () => input, configurable: true });
      for (const [target, ctrlKey] of [[input, false], [popout.body, true], [document.body, true]] as const) {
        const event = new KeyboardEvent("keydown", { key: "g", ctrlKey, bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
        expect(cancel).not.toHaveBeenCalled();
      }
      const event = new KeyboardEvent("keydown", { key: "g", ctrlKey: true, bubbles: true, cancelable: true });
      input.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(getActiveWidget()).toBeNull();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "g", ctrlKey: true, bubbles: true }));
      expect(cancel).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("removeAllWidgets removes a widget living in a pop-out document", () => {
    const popout = document.implementation.createHTMLDocument("popout");
    mount(popout);
    expect(popout.querySelectorAll(".incsearch-widget").length).toBe(1);

    removeAllWidgets();

    expect(popout.querySelectorAll(".incsearch-widget").length).toBe(0);
    expect(getActiveWidget()).toBeNull();
  });

  it("keeps the Obsidian-style bar and its controls in the pop-out document without stealing focus", () => {
    const popout = document.implementation.createHTMLDocument("popout");
    const container = popout.createElement("div");
    popout.body.appendChild(container);
    const { controller, accept } = makeController(container);
    const advance = vi.spyOn(controller, "advance");
    vi.stubGlobal("activeDocument", popout);
    vi.stubGlobal("activeWindow", window);
    try {
      renderSearchWidget(controller, { ...settings, searchInterface: "obsidian" }, "q", "forward");
      const widget = getActiveWidget()!;
      expect(widget.ownerDocument).toBe(popout);
      expect(widget.querySelector("input")!.ownerDocument).toBe(popout);
      const button = widget.querySelector<HTMLButtonElement>('[aria-label="Incremental Search: Forward"]')!;
      expect(button.ownerDocument).toBe(popout);
      Object.defineProperty(popout, "activeElement", { get: () => button, configurable: true });
      widget.querySelector("input")!.dispatchEvent(new FocusEvent("blur"));
      button.click();
      vi.advanceTimersByTime(350);
      expect(advance).toHaveBeenCalledWith("forward");
      expect(accept).not.toHaveBeenCalled();
      expect(getActiveWidget()).toBe(widget);
      const other = popout.createElement("textarea");
      popout.body.appendChild(other);
      Object.defineProperty(popout, "activeElement", { get: () => other, configurable: true });
      button.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      vi.advanceTimersByTime(110);
      expect(accept).toHaveBeenCalledWith(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});