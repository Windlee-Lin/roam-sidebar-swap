import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  formatDailyNoteUid,
  getWindowUid,
  isSwappableWindow,
  matchWindowForElement,
  performSwap,
  sortWindowsForDom,
} from "../src/core.mjs";

function createMockRoamApi({
  mainUid = "main-page-uid",
  windows = [],
  entities = {},
  failBlockUidOnRemoveFor = new Set(),
} = {}) {
  const calls = [];
  let pullCount = 0;
  let currentWindows = windows.map((w) => ({ ...w }));

  const api = {
    calls,
    getPullCount: () => pullCount,
    data: {
      pull(_pattern, [_attr, uid]) {
        pullCount += 1;
        return entities[uid] || null;
      },
    },
    ui: {
      mainWindow: {
        async getOpenPageOrBlockUid() {
          return mainUid;
        },
        async openPage(opts) {
          calls.push(["mainWindow.openPage", opts]);
          mainUid = opts.page.uid;
        },
        async openBlock(opts) {
          calls.push(["mainWindow.openBlock", opts]);
          mainUid = opts.block.uid;
        },
      },
      rightSidebar: {
        getWindows() {
          return currentWindows.map((w) => ({ ...w }));
        },
        async addWindow(opts) {
          calls.push(["rightSidebar.addWindow", opts]);
          currentWindows.unshift({
            type: opts.window.type,
            "block-uid": opts.window["block-uid"],
            order: 0,
            "window-id": `win-${opts.window["block-uid"]}`,
          });
        },
        async removeWindow(opts) {
          if (
            failBlockUidOnRemoveFor.has(opts.window.type) &&
            "block-uid" in opts.window
          ) {
            throw new Error("Schema rejected block-uid");
          }
          calls.push(["rightSidebar.removeWindow", opts]);
          const uid = opts.window["block-uid"] || opts.window["page-uid"] || opts.window["mentions-uid"];
          currentWindows = currentWindows.filter(
            (w) => !(w.type === opts.window.type && getWindowUid(w) === uid)
          );
        },
        async setWindowOrder(opts) {
          calls.push(["rightSidebar.setWindowOrder", opts]);
        },
        async pinWindow(opts) {
          calls.push(["rightSidebar.pinWindow", opts]);
        },
      },
    },
  };

  return api;
}

describe("core helpers", () => {
  it("extracts UID across window types", () => {
    assert.equal(getWindowUid({ type: "outline", "page-uid": "p1" }), "p1");
    assert.equal(getWindowUid({ type: "block", "block-uid": "b1" }), "b1");
    assert.equal(getWindowUid({ type: "mentions", "mentions-uid": "m1" }), "m1");
    assert.equal(getWindowUid({ type: "search-query", "search-query-str": "foo" }), null);
  });

  it("identifies swappable vs non-swappable windows", () => {
    assert.equal(isSwappableWindow({ type: "outline", "page-uid": "p1" }), true);
    assert.equal(isSwappableWindow({ type: "block", "block-uid": "b1" }), true);
    assert.equal(isSwappableWindow({ type: "mentions", "mentions-uid": "m1" }), true);
    assert.equal(isSwappableWindow({ type: "graph", "page-uid": "g1" }), true);
    assert.equal(isSwappableWindow({ type: "search-query", "search-query-str": "test" }), false);
  });

  it("formats Daily Note UID as MM-DD-YYYY", () => {
    assert.equal(formatDailyNoteUid(new Date(2026, 11, 9)), "12-09-2026");
    assert.equal(formatDailyNoteUid(new Date(2026, 0, 5)), "01-05-2026");
  });

  it("sorts pinned-to-top windows ahead of unpinned windows by order", () => {
    const sorted = sortWindowsForDom([
      { "window-id": "u1", order: 1, "pinned-to-top?": false },
      { "window-id": "p0", order: 2, "pinned-to-top?": true },
      { "window-id": "u0", order: 0, "pinned-to-top?": false },
    ]);
    assert.deepEqual(
      sorted.map((w) => w["window-id"]),
      ["p0", "u0", "u1"]
    );
  });
});

describe("matchWindowForElement", () => {
  it("matches by embedded block-input window-id (Strategy 1)", () => {
    const winA = { "window-id": "sidebar-outline-AAA", type: "outline", "page-uid": "pA", order: 0 };
    const winB = { "window-id": "sidebar-outline-BBB", type: "outline", "page-uid": "pB", order: 1 };
    const elB = {
      getAttribute: () => null,
      querySelector: (sel) =>
        sel === '[id^="block-input-"]'
          ? { id: "block-input-sidebar-outline-BBB-blk999" }
          : null,
    };

    const matched = matchWindowForElement(elB, [elB], [winA, winB], null);
    assert.equal(matched, winB);
  });

  it("matches collapsed card by header title (Strategy 2)", () => {
    const winA = { "window-id": "wA", type: "outline", "page-uid": "pA", order: 0 };
    const winB = { "window-id": "wB", type: "outline", "page-uid": "pB", order: 1 };
    const api = createMockRoamApi({
      entities: {
        pA: { ":node/title": "Project Alpha" },
        pB: { ":node/title": "Weekly Review" },
      },
    });
    const elCollapsed = {
      getAttribute: () => null,
      querySelector: (sel) => {
        if (sel === ":scope > .window-headers" || sel === ".window-headers") {
          return {
            textContent: "Weekly Review",
            querySelector: () => ({ textContent: "Weekly Review" }),
          };
        }
        return null;
      },
    };

    const matched = matchWindowForElement(elCollapsed, [elCollapsed], [winA, winB], api);
    assert.equal(matched, winB);
  });

  it("falls back to sorted DOM index when no ID or title matches (Strategy 3)", () => {
    const win0 = { "window-id": "w0", type: "outline", "page-uid": "p0", order: 0 };
    const win1 = { "window-id": "w1", type: "outline", "page-uid": "p1", order: 1 };
    const el0 = { getAttribute: () => null, querySelector: () => null };
    const el1 = { getAttribute: () => null, querySelector: () => null };

    const matched = matchWindowForElement(el1, [el0, el1], [win1, win0], null);
    assert.equal(matched, win1);
  });

  it("does NOT substring-match 'Search: roam' to page titled 'Roam' and falls back to position", () => {
    const winRoam = { "window-id": "w-roam", type: "outline", "page-uid": "p-roam", order: 0 };
    const winSearch = {
      "window-id": "w-search",
      type: "search-query",
      "search-query-str": "roam",
      order: 1,
    };
    const api = createMockRoamApi({
      entities: { "p-roam": { ":node/title": "Roam" } },
    });
    const elRoam = {
      getAttribute: () => null,
      querySelector: (sel) => {
        if (sel === ":scope > .window-headers" || sel === ".window-headers") {
          return { textContent: "Roam", querySelector: () => ({ textContent: "Roam" }) };
        }
        return null;
      },
    };
    const elSearch = {
      getAttribute: () => null,
      querySelector: (sel) => {
        if (sel === ":scope > .window-headers" || sel === ".window-headers") {
          return { textContent: "Search: roam", querySelector: () => null };
        }
        return null;
      },
    };

    assert.equal(matchWindowForElement(elRoam, [elRoam, elSearch], [winRoam, winSearch], api), winRoam);
    assert.equal(matchWindowForElement(elSearch, [elRoam, elSearch], [winRoam, winSearch], api), winSearch);
  });

  it("does NOT substring-match a short title like 'AI' against 'Daily AI Notes'", () => {
    const winShort = { "window-id": "w-ai", type: "outline", "page-uid": "p-ai", order: 0 };
    const winLong = { "window-id": "w-notes", type: "outline", "page-uid": "p-notes", order: 1 };
    const api = createMockRoamApi({
      entities: {
        "p-ai": { ":node/title": "AI" },
        "p-notes": { ":node/title": "" }, // simulate unindexed/empty entity forcing fallback
      },
    });
    const elShort = {
      getAttribute: () => null,
      querySelector: (sel) =>
        sel === ":scope > .window-headers" || sel === ".window-headers"
          ? { textContent: "AI", querySelector: () => ({ textContent: "AI" }) }
          : null,
    };
    const elLong = {
      getAttribute: () => null,
      querySelector: (sel) =>
        sel === ":scope > .window-headers" || sel === ".window-headers"
          ? { textContent: "Daily AI Notes", querySelector: () => ({ textContent: "Daily AI Notes" }) }
          : null,
    };

    const matched = matchWindowForElement(elLong, [elShort, elLong], [winShort, winLong], api);
    assert.equal(matched, winLong);
  });

  it("caches entity title pulls across cards so 10 collapsed cards pull at most 10 times, not 100", () => {
    const windows = [];
    const entities = {};
    const els = [];
    for (let i = 0; i < 10; i++) {
      const uid = `p-${i}`;
      const title = `Collapsed Page ${i}`;
      windows.push({ "window-id": `w-${i}`, type: "outline", "page-uid": uid, order: i });
      entities[uid] = { ":node/title": title };
      els.push({
        getAttribute: () => null,
        querySelector: (sel) =>
          sel === ":scope > .window-headers" || sel === ".window-headers"
            ? { textContent: title, querySelector: () => ({ textContent: title }) }
            : null,
      });
    }
    const api = createMockRoamApi({ entities });
    const titleCache = new Map();

    // First full pass across all 10 collapsed cards
    for (let i = 0; i < 10; i++) {
      assert.equal(matchWindowForElement(els[i], els, windows, api, { titleCache }), windows[i]);
    }
    assert.equal(api.getPullCount(), 10);

    // Second full pass reuses cache -> 0 additional pulls
    for (let i = 0; i < 10; i++) {
      assert.equal(matchWindowForElement(els[i], els, windows, api, { titleCache }), windows[i]);
    }
    assert.equal(api.getPullCount(), 10);
  });
});

describe("performSwap", () => {
  it("swaps Page in sidebar with Page in main window, adding before removing and preserving order & pin", async () => {
    const targetWin = {
      type: "outline",
      "page-uid": "side-page",
      order: 2,
      "pinned?": true,
      "pinned-to-top?": false,
      "window-id": "w-side",
    };
    const api = createMockRoamApi({
      mainUid: "main-page",
      windows: [targetWin],
      entities: {
        "main-page": { ":node/title": "Main Page" },
        "side-page": { ":node/title": "Side Page" },
      },
    });

    const res = await performSwap(api, targetWin);
    assert.equal(res.status, "swapped");
    assert.equal(res.targetUid, "side-page");
    assert.equal(res.outgoingUid, "main-page");
    assert.equal(res.outgoingType, "outline");

    // Verify exact order of API calls: addWindow -> removeWindow -> setWindowOrder -> pinWindow -> openPage
    assert.deepEqual(
      api.calls.map(([name]) => name),
      [
        "rightSidebar.addWindow",
        "rightSidebar.removeWindow",
        "rightSidebar.setWindowOrder",
        "rightSidebar.pinWindow",
        "mainWindow.openPage",
      ]
    );
    assert.deepEqual(api.calls[0][1], { window: { type: "outline", "block-uid": "main-page" } });
    assert.deepEqual(api.calls[2][1], { window: { type: "outline", "block-uid": "main-page", order: 2 } });
    assert.deepEqual(api.calls[4][1], { page: { uid: "side-page" } });
  });

  it("swaps zoomed Block in sidebar with zoomed Block in main window", async () => {
    const targetWin = { type: "block", "block-uid": "side-blk", order: 0, "window-id": "w-blk" };
    const api = createMockRoamApi({
      mainUid: "main-blk",
      windows: [targetWin],
      entities: {
        "main-blk": { ":block/string": "Main block text" },
        "side-blk": { ":block/string": "Side block text" },
      },
    });

    const res = await performSwap(api, targetWin);
    assert.equal(res.status, "swapped");
    assert.equal(res.outgoingType, "block");
    assert.deepEqual(api.calls[0][1], { window: { type: "block", "block-uid": "main-blk" } });
    assert.deepEqual(api.calls[api.calls.length - 1], [
      "mainWindow.openBlock",
      { block: { uid: "side-blk" } },
    ]);
  });

  it("handles Daily Notes log (mainUid === null) by putting Today's page into sidebar when it exists", async () => {
    const targetWin = { type: "outline", "page-uid": "side-page", order: 1, "window-id": "w1" };
    const api = createMockRoamApi({
      mainUid: null,
      windows: [targetWin],
      entities: {
        "12-09-2026": { ":node/title": "December 9th, 2026" },
        "side-page": { ":node/title": "Side Page" },
      },
    });

    const res = await performSwap(api, targetWin, {
      dailyNoteSwap: true,
      now: new Date(2026, 11, 9),
    });

    assert.equal(res.status, "swapped");
    assert.equal(res.outgoingUid, "12-09-2026");
    assert.deepEqual(api.calls[0], [
      "rightSidebar.addWindow",
      { window: { type: "outline", "block-uid": "12-09-2026" } },
    ]);
  });

  it("handles Daily Notes log gracefully when dailyNoteSwap is disabled", async () => {
    const targetWin = { type: "outline", "page-uid": "side-page", order: 0, "window-id": "w1" };
    const api = createMockRoamApi({
      mainUid: null,
      windows: [targetWin],
      entities: {
        "12-09-2026": { ":node/title": "December 9th, 2026" },
        "side-page": { ":node/title": "Side Page" },
      },
    });

    const res = await performSwap(api, targetWin, { dailyNoteSwap: false });
    assert.equal(res.status, "moved");
    assert.deepEqual(
      api.calls.map(([name]) => name),
      ["rightSidebar.removeWindow", "mainWindow.openPage"]
    );
  });

  it("supports Shift+Click moveOnly mode without adding main page to sidebar", async () => {
    const targetWin = { type: "outline", "page-uid": "side-page", order: 0, "window-id": "w1" };
    const api = createMockRoamApi({
      mainUid: "main-page",
      windows: [targetWin],
      entities: {
        "main-page": { ":node/title": "Main" },
        "side-page": { ":node/title": "Side" },
      },
    });

    const res = await performSwap(api, targetWin, { moveOnly: true });
    assert.equal(res.status, "moved");
    assert.deepEqual(
      api.calls.map(([name]) => name),
      ["rightSidebar.removeWindow", "mainWindow.openPage"]
    );
  });

  it("deduplicates when an outline or block sidebar card is already open in main window", async () => {
    const targetOutline = { type: "outline", "page-uid": "same-page", order: 0, "window-id": "w1" };
    const api1 = createMockRoamApi({
      mainUid: "same-page",
      windows: [targetOutline],
      entities: { "same-page": { ":node/title": "Same" } },
    });

    const res1 = await performSwap(api1, targetOutline);
    assert.equal(res1.status, "deduplicated");
    assert.deepEqual(
      api1.calls.map(([name]) => name),
      ["rightSidebar.removeWindow"]
    );

    const targetBlock = { type: "block", "block-uid": "same-blk", order: 0, "window-id": "w2" };
    const api2 = createMockRoamApi({
      mainUid: "same-blk",
      windows: [targetBlock],
      entities: { "same-blk": { ":block/string": "Same block" } },
    });

    const res2 = await performSwap(api2, targetBlock);
    assert.equal(res2.status, "deduplicated");
    assert.deepEqual(
      api2.calls.map(([name]) => name),
      ["rightSidebar.removeWindow"]
    );
  });

  it("leaves a Mentions card for the current main page in place instead of closing it", async () => {
    const targetWin = { type: "mentions", "mentions-uid": "same-page", order: 0, "window-id": "wm" };
    const api = createMockRoamApi({
      mainUid: "same-page",
      windows: [targetWin],
      entities: { "same-page": { ":node/title": "Current Page" } },
    });

    const res = await performSwap(api, targetWin);
    assert.equal(res.status, "ignored");
    assert.equal(res.reason, "same-page-non-outline");
    assert.deepEqual(api.calls, []);
    assert.equal(api.ui.rightSidebar.getWindows().length, 1);
  });

  it("leaves a Graph card for the current main page in place instead of closing it", async () => {
    const targetWin = { type: "graph", "page-uid": "same-page", order: 0, "window-id": "wg" };
    const api = createMockRoamApi({
      mainUid: "same-page",
      windows: [targetWin],
      entities: { "same-page": { ":node/title": "Current Page" } },
    });

    const res = await performSwap(api, targetWin);
    assert.equal(res.status, "ignored");
    assert.equal(res.reason, "same-page-non-outline");
    assert.deepEqual(api.calls, []);
    assert.equal(api.ui.rightSidebar.getWindows().length, 1);
  });

  it("still swaps a Graph card when it points to a different page than the main window", async () => {
    const targetWin = { type: "graph", "page-uid": "other-page", order: 0, "window-id": "wg" };
    const api = createMockRoamApi({
      mainUid: "main-page",
      windows: [targetWin],
      entities: {
        "main-page": { ":node/title": "Main Page" },
        "other-page": { ":node/title": "Other Page" },
      },
    });

    const res = await performSwap(api, targetWin);
    assert.equal(res.status, "swapped");
    assert.equal(res.targetUid, "other-page");
    assert.equal(res.outgoingUid, "main-page");
    assert.deepEqual(api.calls[api.calls.length - 1], [
      "mainWindow.openPage",
      { page: { uid: "other-page" } },
    ]);
  });

  it("falls back to original UID key if removeWindow rejects block-uid", async () => {
    const targetWin = { type: "mentions", "mentions-uid": "p-mentions", order: 0, "window-id": "wm" };
    const api = createMockRoamApi({
      mainUid: "main-page",
      windows: [targetWin],
      entities: {
        "main-page": { ":node/title": "Main" },
        "p-mentions": { ":node/title": "Mentions Page" },
      },
      failBlockUidOnRemoveFor: new Set(["mentions"]),
    });

    const res = await performSwap(api, targetWin);
    assert.equal(res.status, "swapped");
    const removeCall = api.calls.find(([name]) => name === "rightSidebar.removeWindow");
    assert.deepEqual(removeCall[1], { window: { type: "mentions", "mentions-uid": "p-mentions" } });
  });
});
