/**
 * Core pure logic for Roam Sidebar Swap.
 * Kept DOM-light and dependency-free so every edge case can be unit tested directly.
 */

export const SUPPORTED_SWAP_TYPES = new Set(["outline", "block", "mentions", "graph"]);
export const DEDUPLICABLE_TYPES = new Set(["outline", "block"]);

/**
 * Extract the target page/block UID from a Roam rightSidebar window descriptor.
 * Roam's getWindows() may store the UID under different keys depending on window type.
 */
export function getWindowUid(win) {
  if (!win || typeof win !== "object") return null;
  return win["block-uid"] || win["page-uid"] || win["mentions-uid"] || null;
}

/**
 * Return the original UID key name on a window descriptor (for fallback API calls).
 */
export function getWindowUidKey(win) {
  if (!win || typeof win !== "object") return "block-uid";
  if (win["block-uid"]) return "block-uid";
  if (win["page-uid"]) return "page-uid";
  if (win["mentions-uid"]) return "mentions-uid";
  return "block-uid";
}

/**
 * Whether a sidebar window object can be swapped with the main editing window.
 */
export function isSwappableWindow(win) {
  return Boolean(win && SUPPORTED_SWAP_TYPES.has(win.type) && getWindowUid(win));
}

/**
 * Format a Date into Roam Research's canonical Daily Note page UID (MM-DD-YYYY).
 */
export function formatDailyNoteUid(date = new Date()) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const year = String(date.getFullYear());
  return `${month}-${day}-${year}`;
}

/**
 * Check via Roam Datomic pull whether a UID corresponds to a Page (has :node/title)
 * rather than a regular Block.
 */
export function isPageUid(api, uid) {
  if (!uid || !api?.data?.pull) return false;
  try {
    const entity = api.data.pull("[:node/title]", [":block/uid", uid]);
    return Boolean(entity && typeof entity[":node/title"] === "string");
  } catch {
    return false;
  }
}

/**
 * Fetch the display title/text for a page or block UID via Roam Datomic pull.
 */
export function getEntityTitleOrString(api, uid) {
  if (!uid || !api?.data?.pull) return "";
  try {
    const entity = api.data.pull("[:node/title :block/string]", [":block/uid", uid]);
    if (!entity) return "";
    return entity[":node/title"] || entity[":block/string"] || "";
  } catch {
    return "";
  }
}

/**
 * Sort right-sidebar window objects to mirror Roam's visual DOM ordering:
 * pinned-to-top windows first, then regular windows, each ascending by `order`.
 */
export function sortWindowsForDom(windows) {
  return [...(windows || [])].sort((a, b) => {
    const aTop = a?.["pinned-to-top?"] ? 1 : 0;
    const bTop = b?.["pinned-to-top?"] ? 1 : 0;
    if (aTop !== bTop) return bTop - aTop;
    const aOrder = typeof a?.order === "number" ? a.order : Number.MAX_SAFE_INTEGER;
    const bOrder = typeof b?.order === "number" ? b.order : Number.MAX_SAFE_INTEGER;
    return aOrder - bOrder;
  });
}

/**
 * Normalize text for resilient header title comparison.
 */
function normalizeText(str) {
  return String(str || "").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Look up a normalized page/block title with optional Map caching so repeated syncs
 * do not repeatedly invoke `roamAlphaAPI.data.pull` for the same UIDs.
 */
function getNormalizedTitle(api, uid, titleCache) {
  if (!uid) return "";
  if (titleCache && titleCache.has(uid)) {
    return titleCache.get(uid);
  }
  const title = normalizeText(getEntityTitleOrString(api, uid));
  if (titleCache) {
    titleCache.set(uid, title);
  }
  return title;
}

/**
 * Match a specific `.rm-sidebar-window` DOM element to its exact descriptor
 * returned by `roamAlphaAPI.ui.rightSidebar.getWindows()`.
 *
 * Uses a 3-tier strategy (highest precision first):
 * 1. Exact `window-id` match via `[data-window-id]` or Roam's `block-input-<window-id>-<uid>` IDs.
 * 2. Unique exact header title match (handles collapsed windows that have no rendered block inputs).
 * 3. DOM index matched against windows sorted by `pinned-to-top?` desc, `order` asc.
 */
export function matchWindowForElement(winEl, allWinEls, windows, api, { titleCache } = {}) {
  if (!winEl || !Array.isArray(windows) || windows.length === 0) return null;

  // Strategy 1A: Direct data-window-id attribute (if present on node or descendant)
  const directWinId =
    winEl.getAttribute?.("data-window-id") ||
    winEl.querySelector?.("[data-window-id]")?.getAttribute?.("data-window-id");
  if (directWinId) {
    const byAttr = windows.find((w) => w["window-id"] === directWinId);
    if (byAttr) return byAttr;
  }

  // Strategy 1B: Roam block input IDs embed `window-id`: `block-input-<window-id>-<block-uid>`
  const blockInput = winEl.querySelector?.('[id^="block-input-"]');
  const blockInputId = blockInput?.id || "";
  if (blockInputId) {
    // Match longest window-id first to avoid prefix collisions
    const byWindowId = [...windows]
      .filter((w) => typeof w["window-id"] === "string" && w["window-id"].length > 0)
      .sort((a, b) => b["window-id"].length - a["window-id"].length)
      .find((w) => blockInputId.includes(w["window-id"]));
    if (byWindowId) return byWindowId;
  }

  // Strategy 2: Exact header title match (no substring matching, avoiding e.g. "Search: roam" matching "Roam")
  const headerEl =
    winEl.querySelector?.(":scope > .window-headers") ||
    winEl.querySelector?.(".window-headers");
  const headerText = normalizeText(
    headerEl?.querySelector?.("h1, h2, h3, a, .rm-title-display")?.textContent ||
      headerEl?.textContent ||
      ""
  );
  if (headerText && api?.data?.pull) {
    const titleMatches = windows.filter((w) => {
      const uid = getWindowUid(w);
      if (!uid) return false;
      const candidateTitle = getNormalizedTitle(api, uid, titleCache);
      if (!candidateTitle) return false;
      return candidateTitle === headerText;
    });
    if (titleMatches.length === 1) {
      return titleMatches[0];
    }
  }

  // Strategy 3: Visual DOM index mapped to sorted windows
  const sorted = sortWindowsForDom(windows);
  const domIndex = Array.isArray(allWinEls) ? allWinEls.indexOf(winEl) : -1;
  if (domIndex >= 0 && domIndex < sorted.length) {
    return sorted[domIndex];
  }

  return null;
}

/**
 * Call a rightSidebar window API method (`addWindow`, `removeWindow`, `setWindowOrder`, `pinWindow`)
 * using Roam's documented `"block-uid"` key first, with a fallback to the descriptor's original UID key.
 */
async function callWindowMethod(rightSidebar, methodName, winLike, extraProps = {}) {
  const fn = rightSidebar?.[methodName];
  if (typeof fn !== "function") return;

  const uid = getWindowUid(winLike);
  const type = winLike.type;
  const primaryPayload = { window: { type, "block-uid": uid, ...extraProps } };

  try {
    await fn.call(rightSidebar, primaryPayload);
    return;
  } catch (primaryErr) {
    const altKey = getWindowUidKey(winLike);
    if (altKey === "block-uid") throw primaryErr;
    const fallbackPayload = { window: { type, [altKey]: uid, ...extraProps } };
    await fn.call(rightSidebar, fallbackPayload);
  }
}

/**
 * Swap a right-sidebar window with the current main window (or promote & close if `moveOnly` is true).
 *
 * Returns a structured status object describing what happened.
 */
export async function performSwap(api, targetWin, options = {}) {
  const {
    moveOnly = false,
    dailyNoteSwap = true,
    preserveOrder = true,
    now = new Date(),
  } = options;

  if (!isSwappableWindow(targetWin)) {
    return { status: "ignored", reason: "unswappable-window" };
  }

  const rightSidebar = api?.ui?.rightSidebar;
  const mainWindow = api?.ui?.mainWindow;
  if (!rightSidebar || !mainWindow) {
    return { status: "error", reason: "missing-api" };
  }

  const targetUid = getWindowUid(targetWin);
  const targetIsPage = targetWin.type === "outline" || isPageUid(api, targetUid);
  const targetOrder = typeof targetWin.order === "number" ? targetWin.order : null;
  const wasPinned = Boolean(targetWin["pinned?"] || targetWin["pinned-to-top?"]);
  const wasPinnedToTop = Boolean(targetWin["pinned-to-top?"]);

  // 1. Inspect current main window before making any mutations
  const currentMainUid = await mainWindow.getOpenPageOrBlockUid();

  // Case A: Main window is already displaying this exact UID
  if (currentMainUid && currentMainUid === targetUid) {
    // Only deduplicate outline/block windows (which mirror the main view).
    // Leave Mentions and Graph cards for the current page in place.
    if (DEDUPLICABLE_TYPES.has(targetWin.type)) {
      await callWindowMethod(rightSidebar, "removeWindow", targetWin);
      return { status: "deduplicated", targetUid };
    }
    return { status: "ignored", reason: "same-page-non-outline", targetUid };
  }

  // 2. Determine what (if anything) should take the sidebar slot
  let outgoingUid = null;
  let outgoingType = null;

  if (!moveOnly) {
    if (currentMainUid) {
      outgoingUid = currentMainUid;
      outgoingType = isPageUid(api, currentMainUid) ? "outline" : "block";
    } else if (dailyNoteSwap) {
      // Main window is on Daily Notes log (mainUid === null):
      // Put Today's Daily Note into the sidebar if it exists so clicking ⇄ again swaps back cleanly.
      const todayUid = formatDailyNoteUid(now);
      if (todayUid !== targetUid && isPageUid(api, todayUid)) {
        outgoingUid = todayUid;
        outgoingType = "outline";
      }
    }
  }

  // Check if outgoingUid is already open in the right sidebar with the same type
  const currentWindows = rightSidebar.getWindows?.() || [];
  const outgoingAlreadyOpen = Boolean(
    outgoingUid &&
      currentWindows.some((w) => w.type === outgoingType && getWindowUid(w) === outgoingUid)
  );

  // 3. Add outgoing main window to sidebar BEFORE removing targetWin
  //    so Roam doesn't auto-close the sidebar when swapping the only open card.
  const outgoingWinSpec = outgoingUid ? { type: outgoingType, "block-uid": outgoingUid } : null;
  if (outgoingWinSpec && !outgoingAlreadyOpen) {
    await callWindowMethod(rightSidebar, "addWindow", outgoingWinSpec);
  }

  // 4. Remove the clicked card from the right sidebar
  await callWindowMethod(rightSidebar, "removeWindow", targetWin);

  // 5. Restore visual position and pin state for the swapped-in card
  if (outgoingWinSpec && preserveOrder) {
    if (targetOrder !== null && typeof rightSidebar.setWindowOrder === "function") {
      try {
        await callWindowMethod(rightSidebar, "setWindowOrder", outgoingWinSpec, {
          order: targetOrder,
        });
      } catch {
        // Non-fatal: keep swap working even if order restoration is rejected
      }
    }

    if (wasPinned && typeof rightSidebar.pinWindow === "function") {
      try {
        await callWindowMethod(
          rightSidebar,
          "pinWindow",
          outgoingWinSpec,
          wasPinnedToTop ? { "pin-to-top?": true } : {}
        );
      } catch {
        if (wasPinnedToTop) {
          try {
            await callWindowMethod(rightSidebar, "pinWindow", outgoingWinSpec);
          } catch {
            // Non-fatal
          }
        }
      }
    }
  }

  // 6. Open target note in the main editing window
  if (targetIsPage) {
    await mainWindow.openPage({ page: { uid: targetUid } });
  } else {
    await mainWindow.openBlock({ block: { uid: targetUid } });
  }

  return {
    status: outgoingUid ? "swapped" : "moved",
    targetUid,
    outgoingUid,
    outgoingType,
  };
}
