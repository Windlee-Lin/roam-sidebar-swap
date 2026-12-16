import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import ext from "../src/ui.mjs";

/**
 * Minimal DOM + MutationObserver harness to verify observer scoping,
 * pull caching, search-card exclusion, and clean unload behavior in src/ui.mjs.
 */
class MockClassList {
  constructor(el) {
    this.el = el;
    this.set = new Set();
  }
  add(...names) {
    names.forEach((n) => this.set.add(n));
    this.sync();
  }
  remove(...names) {
    names.forEach((n) => this.set.delete(n));
    this.sync();
  }
  contains(name) {
    return this.set.has(name);
  }
  setFromString(str) {
    this.set = new Set(String(str || "").split(/\s+/).filter(Boolean));
  }
  sync() {
    this.el._className = [...this.set].join(" ");
  }
}

class MockElement {
  constructor(tagName = "div", { id = "", className = "", textContent = "" } = {}) {
    this.nodeType = 1;
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.parentElement = null;
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.textContent = textContent;
    this._innerHTML = "";
    this.classList = new MockClassList(this);
    this.className = className;
    this.isConnected = false;
  }

  get className() {
    return this._className || "";
  }
  set className(val) {
    this._className = String(val || "");
    this.classList.setFromString(this._className);
  }
  get innerHTML() {
    return this._innerHTML;
  }
  set innerHTML(val) {
    this._innerHTML = String(val || "");
  }

  setConnected(flag) {
    this.isConnected = flag;
    for (const child of this.children) child.setConnected(flag);
  }

  appendChild(child) {
    if (child.parentElement) child.remove();
    child.parentElement = this;
    this.children.push(child);
    child.setConnected(this.isConnected);
    return child;
  }

  insertBefore(child, refNode) {
    if (child.parentElement) child.remove();
    const idx = refNode ? this.children.indexOf(refNode) : -1;
    child.parentElement = this;
    if (idx >= 0) {
      this.children.splice(idx, 0, child);
    } else {
      this.children.push(child);
    }
    child.setConnected(this.isConnected);
    return child;
  }

  remove() {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
    this.setConnected(false);
  }

  setAttribute(k, v) {
    this.attributes.set(k, String(v));
  }
  getAttribute(k) {
    return this.attributes.has(k) ? this.attributes.get(k) : null;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  contains(node) {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  matchesSingle(selector) {
    const sel = selector.trim();
    if (!sel) return false;
    if (sel.startsWith("#")) return this.id === sel.slice(1);
    if (sel.startsWith(".")) return this.classList.contains(sel.slice(1));
    if (sel === '[id^="block-input-"]') return this.id.startsWith("block-input-");
    if (sel === "[data-window-id]") return this.attributes.has("data-window-id");
    return this.tagName.toLowerCase() === sel.toLowerCase();
  }

  matches(selectorList) {
    return selectorList.split(",").some((s) => this.matchesSingle(s));
  }

  closest(selectorList) {
    let cur = this;
    while (cur) {
      if (cur.matches(selectorList)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selectorList) {
    const out = [];
    const parts = selectorList.split(",").map((s) => s.trim());

    // Handle `:scope > .cls` direct child queries
    if (parts.length === 1 && parts[0].startsWith(":scope > ")) {
      const childSel = parts[0].slice(":scope > ".length);
      return this.children.filter((c) => c.matches(childSel));
    }

    const walk = (node) => {
      for (const child of node.children) {
        if (child.matches(selectorList)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selectorList) {
    return this.querySelectorAll(selectorList)[0] || null;
  }
}

function createSidebarCard({ title, hasTitleHeading = true }) {
  const winEl = new MockElement("div", { className: "rm-sidebar-window" });
  const header = new MockElement("div", {
    className: "window-headers",
    textContent: title,
  });
  if (hasTitleHeading) {
    header.appendChild(new MockElement("h2", { className: "rm-title-display", textContent: title }));
  }
  const closeBtn = new MockElement("button", { className: "bp3-button bp3-icon-cross" });
  header.appendChild(closeBtn);
  winEl.appendChild(header);

  const body = new MockElement("div", { className: "rm-block-children" });
  winEl.appendChild(body);
  return { winEl, header, body, closeBtn };
}

function setupMockEnv({ windows, entities }) {
  const observers = [];
  const rafQueue = [];
  let rafCounter = 0;
  let pullCount = 0;
  let rafScheduledCount = 0;

  const body = new MockElement("body");
  body.setConnected(true);
  const sidebarContent = new MockElement("div", { id: "roam-right-sidebar-content" });
  body.appendChild(sidebarContent);

  class MockMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.target = null;
      this.disconnected = false;
      observers.push(this);
    }
    observe(target) {
      this.target = target;
      this.disconnected = false;
    }
    disconnect() {
      this.disconnected = true;
      this.target = null;
    }
    trigger(mutations = []) {
      if (!this.disconnected) this.cb(mutations, this);
    }
  }

  const savedGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    MutationObserver: globalThis.MutationObserver,
  };

  globalThis.MutationObserver = MockMutationObserver;
  globalThis.document = {
    body,
    createElement: (tag) => new MockElement(tag),
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
  };
  globalThis.window = {
    requestAnimationFrame: (cb) => {
      rafScheduledCount += 1;
      const id = ++rafCounter;
      rafQueue.push({ id, cb });
      return id;
    },
    cancelAnimationFrame: (id) => {
      const idx = rafQueue.findIndex((item) => item.id === id);
      if (idx >= 0) rafQueue.splice(idx, 1);
    },
    getComputedStyle: () => ({ content: '"\\e745"' }),
    roamAlphaAPI: {
      data: {
        pull(_pattern, [_attr, uid]) {
          pullCount += 1;
          return entities[uid] || null;
        },
      },
      ui: {
        rightSidebar: {
          getWindows: () => windows.map((w) => ({ ...w })),
        },
        mainWindow: {
          getOpenPageOrBlockUid: async () => "main-uid",
        },
      },
    },
  };

  const flushRaf = () => {
    while (rafQueue.length > 0) {
      const next = rafQueue.shift();
      next.cb();
    }
  };

  const cleanup = () => {
    ext.onunload();
    globalThis.window = savedGlobals.window;
    globalThis.document = savedGlobals.document;
    globalThis.MutationObserver = savedGlobals.MutationObserver;
  };

  return {
    body,
    sidebarContent,
    observers,
    flushRaf,
    getPullCount: () => pullCount,
    getRafScheduledCount: () => rafScheduledCount,
    cleanup,
  };
}

let activeCleanup = null;
afterEach(() => {
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
});

describe("UI observer scoping and pull caching (reviewer issue #1 & #3)", () => {
  it("does NOT trigger sidebar sync or pulls on document.body mutations when sidebar is already mounted", () => {
    const windows = [];
    const entities = {};
    for (let i = 0; i < 10; i++) {
      windows.push({ "window-id": `w-${i}`, type: "outline", "page-uid": `p-${i}`, order: i });
      entities[`p-${i}`] = { ":node/title": `Page ${i}` };
    }

    const env = setupMockEnv({ windows, entities });
    activeCleanup = env.cleanup;
    for (let i = 0; i < 10; i++) {
      env.sidebarContent.appendChild(createSidebarCard({ title: `Page ${i}` }).winEl);
    }

    ext.onload({ extensionAPI: {} });
    env.flushRaf();

    // All 10 collapsed swappable cards get buttons with 0 Datomic pulls
    assert.equal(env.sidebarContent.querySelectorAll(".roam-sidebar-swap-btn").length, 10);
    assert.equal(env.getPullCount(), 0);

    const rafBeforeTyping = env.getRafScheduledCount();
    const bodyObserver = env.observers.find((o) => o.target === env.body);
    assert.ok(bodyObserver, "body observer should be attached");

    // Simulate 20 typing mutations in the main window (under document.body)
    for (let i = 0; i < 20; i++) {
      bodyObserver.trigger([{ type: "childList", target: env.body, addedNodes: [], removedNodes: [] }]);
    }

    assert.equal(env.getRafScheduledCount(), rafBeforeTyping);
    assert.equal(env.getPullCount(), 0);
  });

  it("ignores irrelevant block-typing mutations inside sidebar card body", () => {
    const windows = [{ "window-id": "w-0", type: "outline", "page-uid": "p-0", order: 0 }];
    const entities = { "p-0": { ":node/title": "Page 0" } };
    const env = setupMockEnv({ windows, entities });
    activeCleanup = env.cleanup;

    const card = createSidebarCard({ title: "Page 0" });
    env.sidebarContent.appendChild(card.winEl);

    ext.onload({ extensionAPI: {} });
    env.flushRaf();

    const rafBefore = env.getRafScheduledCount();
    const sidebarObs = env.observers.find((o) => o.target === env.sidebarContent);
    assert.ok(sidebarObs, "sidebar observer should be attached");

    // Simulate typing inside block body
    const newBlock = new MockElement("div", { className: "roam-block-container" });
    sidebarObs.trigger([
      { type: "childList", target: card.body, addedNodes: [newBlock], removedNodes: [] },
    ]);

    assert.equal(env.getRafScheduledCount(), rafBefore);
  });

  it("caches pulls across 10 collapsed cards + a 'Search: roam' card and hides swap button on the search card", () => {
    const windows = [
      { "window-id": "w-roam", type: "outline", "page-uid": "p-roam", order: 0 },
    ];
    const entities = { "p-roam": { ":node/title": "Roam" } };
    for (let i = 1; i < 10; i++) {
      windows.push({ "window-id": `w-${i}`, type: "outline", "page-uid": `p-${i}`, order: i });
      entities[`p-${i}`] = { ":node/title": `Page ${i}` };
    }
    windows.push({
      "window-id": "w-search",
      type: "search-query",
      "search-query-str": "roam",
      order: 10,
    });

    const env = setupMockEnv({ windows, entities });
    activeCleanup = env.cleanup;

    env.sidebarContent.appendChild(createSidebarCard({ title: "Roam" }).winEl);
    for (let i = 1; i < 10; i++) {
      env.sidebarContent.appendChild(createSidebarCard({ title: `Page ${i}` }).winEl);
    }
    const searchCard = createSidebarCard({ title: "Search: roam", hasTitleHeading: false });
    env.sidebarContent.appendChild(searchCard.winEl);

    ext.onload({ extensionAPI: {} });
    env.flushRaf();

    // 10 swappable cards get buttons; the "Search: roam" card gets NO swap button
    assert.equal(env.sidebarContent.querySelectorAll(".roam-sidebar-swap-btn").length, 10);
    assert.equal(searchCard.winEl.querySelector(".roam-sidebar-swap-btn"), null);

    // Pulls are cached: at most 10 pulls (one per unique UID), NOT 100+
    assert.equal(env.getPullCount(), 10);

    // Triggering another sidebar card sync reuses titleCache -> 0 additional pulls
    const sidebarObs = env.observers.find((o) => o.target === env.sidebarContent);
    sidebarObs.trigger([
      { type: "childList", target: env.sidebarContent, addedNodes: [], removedNodes: [] },
    ]);
    env.flushRaf();
    assert.equal(env.getPullCount(), 10);
  });

  it("re-attaches sidebar observer after sidebar unmounts and remounts, and cleans up on onunload", () => {
    const windows = [{ "window-id": "w-0", type: "outline", "page-uid": "p-0", order: 0 }];
    const entities = { "p-0": { ":node/title": "Page 0" } };
    const env = setupMockEnv({ windows, entities });
    activeCleanup = env.cleanup;

    env.sidebarContent.appendChild(createSidebarCard({ title: "Page 0" }).winEl);
    ext.onload({ extensionAPI: {} });
    env.flushRaf();
    assert.equal(env.sidebarContent.querySelectorAll(".roam-sidebar-swap-btn").length, 1);

    const bodyObserver = env.observers.find((o) => o.target === env.body);

    // Simulate closing/unmounting sidebar
    env.sidebarContent.remove();
    bodyObserver.trigger([]);

    // Simulate reopening/remounting a fresh sidebar DOM container
    const newSidebar = new MockElement("div", { id: "roam-right-sidebar-content" });
    newSidebar.appendChild(createSidebarCard({ title: "Page 0" }).winEl);
    env.body.appendChild(newSidebar);
    bodyObserver.trigger([]);
    env.flushRaf();

    assert.equal(newSidebar.querySelectorAll(".roam-sidebar-swap-btn").length, 1);

    // Unload cleans up buttons and disconnects observers
    ext.onunload();
    assert.equal(newSidebar.querySelectorAll(".roam-sidebar-swap-btn").length, 0);
    assert.equal(
      env.observers.every((o) => o.disconnected),
      true
    );
  });
});
