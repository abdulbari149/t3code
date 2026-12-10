# Design mode

Sketch screens on a canvas next to your thread, then hand them to the agent to build. Each project has one design board with as many pages as you like. Design mode works on web and desktop; the mobile app does not show it.

## Open the board

- Open the right panel and choose **Design**, or run **Open design board** from the command palette.
- Run **New design page** from the command palette to open the board on a fresh page.
- To toggle the board with a key, bind **Design: Toggle** in **Settings → Keybindings**.

The board needs room for its canvas, layers and properties. In a narrow window, widen or maximize the panel.

## Draw

Pick a tool from the dock at the bottom of the canvas, or press its key:

| Tool                                                          | Key                 |
| ------------------------------------------------------------- | ------------------- |
| Select                                                        | `V`                 |
| Pan                                                           | `H` (or hold Space) |
| Frame (a screen)                                              | `F`                 |
| Rectangle / ellipse                                           | `R` / `O`           |
| Polygon and star                                              | from the shape menu |
| Line / arrow                                                  | `L` / `Shift+L`     |
| Pen (click points; Enter or a double-click finishes) / pencil | `P` / `Shift+P`     |
| Text / sticky note                                            | `T` / `N`           |
| Image                                                         | `Shift+Cmd+K`       |

You can also drop or paste images from your computer onto the canvas.

- Scroll to pan, and hold `Cmd`/`Ctrl` while scrolling (or pinch) to zoom. `Shift+1` fits the page and `Shift+2` zooms to the selection.
- Hold `Shift` to keep proportions or straight angles, and `Alt` while dragging to duplicate. Hold `Alt` with something selected to see its distances to nearby layers.
- Double-click a frame or group to select inside it; `Enter` selects children and `Esc` selects the parent.
- Arrow keys nudge by 1 (with `Shift`, by 10). `Cmd+D` duplicates, `Cmd+G` groups, `Cmd+Alt+G` wraps the selection in a frame, and `Shift+A` adds a **stack layout**, which lines children up in a row or column with even spacing.
- Copy and paste work between pages and between boards.

## Layers and properties

The left side lists the board's **Pages** and the current page's **Layers**. Double-click a name to rename it, use the eye and lock buttons to hide or lock a layer, and drag layers to reorder them or move them into a frame.

The right side edits the selection: position and size, stack layout, fills, strokes, shadows and blurs, text and fonts. When several layers with different values are selected, a field shows **Mixed** until you change it. **Export** saves the selection as a PNG at 1×, 2× or 3×.

## Build

Select one or more frames (or anything inside them) and press **Build**. T3 Code adds an image of each frame to the composer with a prompt that names the frames. Review it and send. Agents with T3 Code's tools read exact sizes, colors, text and layout straight from the board; other agents work from the images and the prompt.

## Where boards are saved

Boards are saved in T3 Code's data on the machine that runs the project, not in your repository, so nothing is added to your Git history. Clones of the same repository on that machine share one board.

Because a board lives on one machine, losing or resetting that machine's T3 Code data loses the board. To keep a copy elsewhere, press the sync button in the board's top bar and turn on **Sync** for another connected machine that has the same repository. Changes then flow both ways whenever this board is open on a device connected to both machines.
