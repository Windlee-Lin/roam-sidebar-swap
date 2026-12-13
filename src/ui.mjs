import {
  isSwappableWindow,
  matchWindowForElement,
  performSwap,
  sortWindowsForDom,
} from "./core.mjs";

const BTN_CLASS = "roam-sidebar-swap-btn";
const BTN_ATTR = "data-roam-sidebar-swap";
const SETTING_DAILY_NOTE_SWAP = "daily-note-swap";
const SETTING_PRESERVE_ORDER = "preserve-order";

const FALLBACK_ICON_HTML = `
<span class="bp3-icon" aria-hidden="true">
  <svg data-icon="swap-horizontal" viewBox="0 0 16 16" width="16" height="16" fill="currentColor">
    <path fill-rule="evenodd" clip-rule="evenodd" d="M2.5 4.25H10.5V2.25L14 5L10.5 7.75V5.75H2.5V4.25ZM13.5 10.25H5.5V8.25L2 11L5.5 13.75V11.75H13.5V10.25Z"/>
  </svg>
</span>`.trim();

let rootObserver = null;
let sidebarObserver = null;
let observedSidebarEl = null;
let rafId = null;
let isSwapping = false;
let extApiRef = null;

function getBoolSetting(key, defaultValue) {
  const val = extApiRef?.settings?.get?.(key);
  return typeof val === "boolean" ? val : defaultValue;
}

function getSidebarRoot() {
  return (
    document.querySelector("#roam-right-sidebar-content") ||
    document.querySelector("#right-sidebar")
  );
}

function getSidebarWindowElements() {
  const root = getSidebarRoot();
  if (!root) return [];
  return Array.from(root.querySelectorAll(".rm-sidebar-window"));
}

/**
 * Find the header container and insertion anchor right before the Pin or Close button.
 */
function findHeaderAnchor(winEl) {
  const header =
    winEl.querySelector(":scope > .window-headers") ||
    winEl.querySelector(".window-headers");

  if (header) {
    const pinIcon = header.querySelector(".bp3-icon-pin, .bp3-icon-unpin");
    if (pinIcon) {
      const pinBtn = pinIcon.closest("button, .bp3-button") || pinIcon;
      if (pinBtn.parentElement && header.contains(pinBtn)) {
        return { container: pinBtn.parentElement, beforeNode: pinBtn };
      }
    }

    const closeIcon = header.querySelector(".bp3-icon-cross");
    if (closeIcon) {
      const closeBtn = closeIcon.closest("button, .bp3-button") || closeIcon;
      if (closeBtn.parentElement && header.contains(closeBtn)) {
        return { container: closeBtn.parentElement, beforeNode: closeBtn };
      }
    }

    return { container: header, beforeNode: null };
  }

  // Fallback if Roam changes `.window-headers` class name
  const closeIcon = winEl.querySelector(".bp3-icon-cross");
  if (!closeIcon) return null;
  const closeBtn = closeIcon.closest("button, .bp3-button") || closeIcon;
  if (!closeBtn.parentElement) return null;
  return { container: closeBtn.parentElement, beforeNode: closeBtn };
}

function createSwapButton(winEl) {
  const btn = document.createElement("button");
  btn.type = "button";
  // Match Roam's native `.bp3-button.bp3-minimal.bp3-small.bp3-icon-*` button structure
  // so every Roam theme (light, dark, Paper, Roam Studio, custom CSS) styles it identically to × and 📌.
  btn.className = `bp3-button bp3-minimal bp3-small bp3-icon-swap-horizontal ${BTN_CLASS}`;
  btn.setAttribute(BTN_ATTR, "true");
  btn.setAttribute("aria-label", "Swap with main window");
  btn.title = "Swap with main window (Shift+Click: move to main & close)";

  // Prevent header drag-reorder or collapse handlers from intercepting button press
  btn.addEventListener("mousedown", (e) => {
    e.stopPropagation();
  });

  btn.addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();

    if (isSwapping) return;
    const api = window.roamAlphaAPI;
    if (!api?.ui?.rightSidebar || !api?.ui?.mainWindow) return;

    const allWinEls = getSidebarWindowElements();
    const windows = api.ui.rightSidebar.getWindows() || [];
    const targetWin = matchWindowForElement(winEl, allWinEls, windows, api);

    if (!isSwappableWindow(targetWin)) {
      console.warn("[roam-sidebar-swap] Could not resolve swappable sidebar window", {
        targetWin,
        windowsCount: windows.length,
      });
      return;
    }

    isSwapping = true;
    btn.classList.add("is-swapping");
    try {
      await performSwap(api, targetWin, {
        moveOnly: Boolean(e.shiftKey),
        dailyNoteSwap: getBoolSetting(SETTING_DAILY_NOTE_SWAP, true),
        preserveOrder: getBoolSetting(SETTING_PRESERVE_ORDER, true),
      });
    } catch (err) {
      console.error("[roam-sidebar-swap] Failed to swap window:", err);
    } finally {
      isSwapping = false;
      btn.classList.remove("is-swapping");
      scheduleSync();
    }
  });

  return btn;
}

function syncSidebarButtons() {
  const api = window.roamAlphaAPI;
  const winEls = getSidebarWindowElements();
  if (winEls.length === 0) return;

  const windows = api?.ui?.rightSidebar?.getWindows?.() || [];

  for (const winEl of winEls) {
    const anchor = findHeaderAnchor(winEl);
    if (!anchor || !anchor.container) continue;

    const matchedWin = matchWindowForElement(winEl, winEls, windows, api);
    const existingBtn = anchor.container.querySelector(`:scope > .${BTN_CLASS}`);

    // Hide button for non-swappable windows like `search-query`
    if (matchedWin && !isSwappableWindow(matchedWin)) {
      if (existingBtn) existingBtn.remove();
      continue;
    }

    if (existingBtn) continue;

    const btn = createSwapButton(winEl);
    if (anchor.beforeNode && anchor.beforeNode.parentElement === anchor.container) {
      anchor.container.insertBefore(btn, anchor.beforeNode);
    } else {
      anchor.container.appendChild(btn);
    }

    // If Blueprint's CSS icon font glyph isn't active in this Roam build/theme,
    // transparently fall back to a Blueprint-structured currentColor SVG icon.
    const beforeContent = window.getComputedStyle(btn, "::before")?.content;
    if (
      !beforeContent ||
      beforeContent === "none" ||
      beforeContent === "normal" ||
      beforeContent === '""' ||
      beforeContent === "''"
    ) {
      btn.classList.remove("bp3-icon-swap-horizontal");
      btn.innerHTML = FALLBACK_ICON_HTML;
    }
  }
}

function attachSidebarObserverIfNeeded() {
  const sidebarRoot = getSidebarRoot();
  if (sidebarRoot === observedSidebarEl) return;

  if (sidebarObserver) {
    sidebarObserver.disconnect();
    sidebarObserver = null;
  }
  observedSidebarEl = sidebarRoot;

  if (sidebarRoot) {
    sidebarObserver = new MutationObserver(() => {
      scheduleSync();
    });
    sidebarObserver.observe(sidebarRoot, { childList: true, subtree: true });
    scheduleSync();
  }
}

function scheduleSync() {
  if (rafId !== null) return;
  rafId = window.requestAnimationFrame(() => {
    rafId = null;
    attachSidebarObserverIfNeeded();
    syncSidebarButtons();
  });
}

async function swapFocusedOrTopSidebarWindow({ moveOnly = false } = {}) {
  if (isSwapping) return;
  const api = window.roamAlphaAPI;
  const windows = api?.ui?.rightSidebar?.getWindows?.() || [];
  if (windows.length === 0) return;

  // Prefer the sidebar window currently holding cursor focus; otherwise pick the top swappable card
  const focused = api?.ui?.getFocusedBlock?.();
  const focusedWinId = focused?.["window-id"];
  let targetWin =
    focusedWinId && focusedWinId !== "main-window"
      ? windows.find((w) => w["window-id"] === focusedWinId && isSwappableWindow(w))
      : null;

  if (!targetWin) {
    targetWin = sortWindowsForDom(windows).find((w) => isSwappableWindow(w)) || null;
  }

  if (!targetWin) return;

  isSwapping = true;
  try {
    await performSwap(api, targetWin, {
      moveOnly,
      dailyNoteSwap: getBoolSetting(SETTING_DAILY_NOTE_SWAP, true),
      preserveOrder: getBoolSetting(SETTING_PRESERVE_ORDER, true),
    });
  } catch (err) {
    console.error("[roam-sidebar-swap] Command swap failed:", err);
  } finally {
    isSwapping = false;
    scheduleSync();
  }
}

function onload({ extensionAPI }) {
  extApiRef = extensionAPI;

  // Register lightweight settings panel
  extensionAPI?.settings?.panel?.create?.({
    tabTitle: "Sidebar Swap",
    settings: [
      {
        id: SETTING_DAILY_NOTE_SWAP,
        name: "Place Today's Daily Note in sidebar on Daily Notes log",
        description:
          "When the main window is on the Daily Notes stream, clicking swap places Today's Daily Note into that sidebar slot so clicking swap again returns cleanly. Disable to move to main & close instead.",
        action: { type: "switch" },
      },
      {
        id: SETTING_PRESERVE_ORDER,
        name: "Preserve card order and pin state",
        description:
          "Keep the swapped-in note at the same vertical order and pin state as the sidebar card it replaced.",
        action: { type: "switch" },
      },
    ],
  });

  // Initialize default boolean settings once if unset
  if (extensionAPI?.settings?.get?.(SETTING_DAILY_NOTE_SWAP) === null) {
    extensionAPI.settings.set(SETTING_DAILY_NOTE_SWAP, true);
  }
  if (extensionAPI?.settings?.get?.(SETTING_PRESERVE_ORDER) === null) {
    extensionAPI.settings.set(SETTING_PRESERVE_ORDER, true);
  }

  // Optional Command Palette commands (auto-cleaned by Roam on unload)
  extensionAPI?.ui?.commandPalette?.addCommand?.({
    label: "Sidebar Swap: Swap focused/top sidebar window with main",
    callback: () => swapFocusedOrTopSidebarWindow({ moveOnly: false }),
  });

  extensionAPI?.ui?.commandPalette?.addCommand?.({
    label: "Sidebar Swap: Move focused/top sidebar window to main & close",
    callback: () => swapFocusedOrTopSidebarWindow({ moveOnly: true }),
  });

  // Observe right sidebar mounting/unmounting and internal re-renders
  attachSidebarObserverIfNeeded();
  rootObserver = new MutationObserver(() => {
    attachSidebarObserverIfNeeded();
    if (observedSidebarEl) scheduleSync();
  });
  rootObserver.observe(document.body, { childList: true, subtree: true });

  syncSidebarButtons();
}

function onunload() {
  if (rafId !== null) {
    window.cancelAnimationFrame(rafId);
    rafId = null;
  }
  if (sidebarObserver) {
    sidebarObserver.disconnect();
    sidebarObserver = null;
  }
  if (rootObserver) {
    rootObserver.disconnect();
    rootObserver = null;
  }
  observedSidebarEl = null;
  extApiRef = null;
  isSwapping = false;

  document.querySelectorAll(`.${BTN_CLASS}`).forEach((el) => el.remove());
}

export default { onload, onunload };
