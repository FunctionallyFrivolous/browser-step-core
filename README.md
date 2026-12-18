# Browser STEP Core

A browser-based STEP model platform.

## Project structure

- `packages/core` — shared application core
- `packages/renderer` — rendering package
- `packages/kernel` — geometry-kernel package
- `apps/viewer` — Vite viewer application
- `apps/inspector` — minimal Vite STEP inspection application

## Development

Run `npm install` once, then use `npm run dev --workspace @browser-step/viewer` to start the viewer.
Use `npm run dev --workspace @browser-step/inspector` to start the inspector.
Run `npm run build` at the repository root to type-check the workspace and build both applications.

## Shared view state

`ViewStateModel` from `@browser-step/core` stores camera projection, position,
target, orientation, scale, and clipping independently of the renderer. Its snapshots can be
updated with `setState`, observed with `subscribe`, and saved, restored, or
deleted as named in-memory bookmarks. Bookmarks are not persisted. The viewer
synchronizes this state with camera navigation, projection changes, and fitting.
Its **Save View** button replaces the saved view, and **Revert to Saved View**
restores it. The initial saved view is captured after the first model is fitted.
Use **Snap View** and select a planar face to align the camera with that face.
Non-planar faces leave the tool active; press the button again to cancel.

The viewer's **Edge color** control colors selected edges and the edges of
selected faces or bodies. With nothing selected, it colors edges on all visible
bodies; hidden bodies retain their colors.
**Select Smooth Edges** replaces the current selection with all smooth edges
and switches to edge selection, so their appearance can be edited together.
The **Background color** control changes the model viewport background without
changing the model.
Body outline and silhouette strokes follow camera-visible triangle contours.
Faces occlude these contours even when transparent; visibility is determined
along the stroke centerline, so its full width remains visible.
Enable **Include occluded outlines** to restore the original contour recognition
and depth-tested rendering for occluded portions, while visible contours retain
their full width.
Use **Undo** and **Redo** (or Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z) for appearance,
background, body visibility, and projection changes. Color picker and slider
adjustments are recorded once when completed. Loading another model clears the history.
Use **Export PNG** to download the current view. Select **Transparent PNG
background** to export without the background while preserving face opacity.
Select **Square PNG** to crop the export to the largest centered square in the
viewport. Exports otherwise preserve the viewport aspect ratio, and target 4096
pixels on the longer edge before cropping, subject to the graphics device's
maximum supported size.
To limit memory use, outline and selection masks are generated at up to 1024
pixels on the longer edge; very fine outline details may appear less precise.

## GitHub Pages deployment

In the repository's **Settings → Pages → Build and deployment**, set **Source** to
**GitHub Actions**. Do not select a branch as the source: its separate Pages
deployment can overwrite the built viewer with repository source files.

The `Deploy apps` workflow builds both applications and publishes the viewer at
the Pages root and the inspector at `/inspector/` on pushes to `main` or when
manually dispatched. The inspector is available at
`https://functionallyfrivolous.github.io/browser-step-core/inspector/`. After
changing the Pages source, run the workflow again. Open the deployed page and
check the browser console and network panel for errors; the viewer should load
its JavaScript from `/browser-step-core/assets/`, not `/src/main.ts`.
