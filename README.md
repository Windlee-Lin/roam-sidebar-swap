# Sidebar Swap

Adds a one-click swap button (`⇄`) to every Roam Research right sidebar window header, letting you swap any sidebar card directly with the main window—no hotkeys to memorize.

## Features

- **Per-card swap button (`⇄`)**: Placed neatly next to the native Pin and Close icons in every right sidebar window header. Click any card's `⇄` button to swap that specific card with the main editing view.
- **Move & close (`Shift + Click`)**: Hold `Shift` while clicking `⇄` to open the sidebar card in the main window and close it from the sidebar without moving the previous main page into the sidebar.
- **Supports Pages, Blocks, Mentions, and Graph windows**: Automatically detects whether the main view and sidebar card are pages or zoomed blocks so swapping works cleanly in both directions.
- **Preserves sidebar order and pin state**: The note swapped into the right sidebar keeps the original card's vertical position and pinned state (configurable in Settings).
- **Smart Daily Notes handling**: When the main view is on the scrolling Daily Notes log, clicking `⇄` places Today's Daily Note into that sidebar slot (if it exists) so clicking `⇄` again swaps back cleanly (configurable in Settings).
- **Theme-adaptive & zero dependencies**: Uses Roam's native Blueprint button/icon classes with no hardcoded colors, automatically matching Light Mode, Dark Mode, Paper, Roam Studio, and custom `roam/css` themes.
- **Optional Command Palette actions**: Also registers `Sidebar Swap: Swap focused/top sidebar window with main` and `Sidebar Swap: Move focused/top sidebar window to main & close` for keyboard-driven workflows.

## Usage

1. Open one or more pages or blocks in the Right Sidebar (`Shift + Click` on any link).
2. Click the **`⇄`** button in the header of any sidebar card to swap it with the main window.
3. Hold **`Shift` + Click `⇄`** to move that card to the main window and close it in the sidebar.

## Settings

Open **Settings → Roam Depot → Sidebar Swap** to configure:

- **Place Today's Daily Note in sidebar on Daily Notes log** *(default: on)* — When swapping while on the Daily Notes stream, puts Today's Daily Note into the right sidebar slot instead of leaving it empty.
- **Preserve card order and pin state** *(default: on)* — Keeps the swapped-in card at the same position and pin status in the right sidebar.

## Installation

### From Roam Depot
In Roam Research: **Settings → Roam Depot → Browse → Sidebar Swap → Install**.

### Local Developer Extension
1. Clone this repository:
   ```bash
   git clone https://github.com/Windlee-Lin/roam-sidebar-swap.git
   ```
2. In Roam: **Settings → Roam Depot → Installed Extensions** → gear icon → enable **Developer mode**.
3. Under **Developer Extensions**, click the folder icon and select the cloned `roam-sidebar-swap` directory.

## Development

Zero npm dependencies are required (uses Node's built-in test runner and a standalone build script):

```bash
npm run build   # Generates extension.js from src/
npm test        # Runs unit tests
```

## License

MIT — see [LICENSE](LICENSE).
