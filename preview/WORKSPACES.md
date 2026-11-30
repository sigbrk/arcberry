# Arcbery — development preview v0.7

Base: uploaded Sidebery 5.7.0 source, upstream archive commit `042f38b7753992114c3c692d5b9f43e7353879fc`. MIT license retained. This is a development fork, not a signed extension or production release. It keeps the original Sidebery code and adds an alternative workspace surface, with a classic Sidebery fallback via the `⋯` button. It is not yet a full refactor of Sidebery's own tab/bookmark renderers.

## Try the dependency-free preview

The preview uses the same workspace controller, projection and UI as the fork but **does not include Sidebery's full engine**. It uses native Firefox opener relations and the workspace's own tree metadata. It is useful for testing the new UX, not upstream Sidebery integration.

1. Use a disposable Firefox profile (`about:profiles` → Create a New Profile → Launch profile in new browser). Do not use a profile with important tabs; collapsing bookmarks intentionally closes their inactive tabs, including any unsaved state in those pages.
2. Open `about:debugging#/runtime/this-firefox` and click **Load Temporary Add-on**. Select `arcbery-install-v0.7.zip` directly (its manifest is at the archive root). Alternatively, extract the source archive and select `preview/manifest.json`. Do not select `arcbery-source-v0.7.zip` itself: it contains the development repository and is not a browser-installable archive.
3. Click the extension's toolbar button to open the workspace sidebar. Make sure Firefox containers are enabled. Press `⌘N` to create a fresh workspace. An eligible new window opens a dedicated setup page in its initial empty tab, even with the sidebar closed. This avoids attempting a browser-controlled popup from a background event. Windows opened with real URLs are left alone; nonstandard startup pages can bypass setup.
4. Choose an existing container or create an identity; optionally name the workspace, or restore a closed/archived workspace. Start browsing replaces the setup page with an ordinary new tab in the chosen identity. Right-click the compact workspace title → Rename (or double-click / F2) to edit inline; Enter or blur saves, Escape cancels. Use the workspace `+` to create a correctly scoped tab. Use the `★+` button or drag a tab row from the extension sidebar onto the Bookmarks header, empty bookmarks area, or a folder to save it. This is sidebar-to-sidebar drag-and-drop; native Firefox tab-strip dragging is not implemented. Saving reveals the bookmark section and keeps the tab live. Cmd-click (Ctrl-click on other platforms) or Shift-click to select multiple tab titles; right-click a selected tab → Create new folder, enter its name and press Enter. All selected tabs become live bookmark rows, retaining their tab IDs, navigation state and any unselected child tabs. Already attached tabs move their original saved bookmarks. Duplicate selected URLs, blank tabs and wrong-container tabs are rejected before any changes. Failed writes are compensated where possible. Expand Bookmarks to see the saved item with its live-tab indicator. Create child tabs using `+` on a row. Drag a bookmark to Open tabs to detach the live tab while keeping the saved URL.
5. Collapse bookmarks: the entire bookmark section (including search, heading, buttons and divider) disappears. The active attached tab appears at the top of the normal scrolling tab list, and switching to a temporary tab closes the formerly active attached web tab. Inactive attached HTTP(S) tabs close only if both their saved URL and current URL are HTTP(S). Other attached tabs remain reachable in the ordinary list, because extensions may be forbidden to reopen their URLs. Ordinary children survive. Click the small star in the workspace header or use the shortcut to show bookmarks again. Bookmark URLs never follow navigation of an attached tab.
6. Close a workspace, then open a fresh `⌘N` window to restore it. Archived workspaces are also available there. The launcher separates open workspaces (Focus window) from closed/archived workspaces (Restore). Selecting an open workspace focuses its existing window and dismisses the new window only if it is still an empty provisional workspace. It does not clone the workspace. Close preserves the workspace snapshot. Delete… in the launcher, or right-click the current title → Delete permanently…, removes the workspace registry entry, saved tab tree and native bookmark folder recursively after explicit confirmation. Deleting the current workspace also closes its window. Shared containers are never deleted.

Shortcuts (macOS defaults for v0.7):

| Shortcut | Action |
|---|---|
| Control+Shift+D | Save the active tab into the current workspace's bookmark root, keep it live, and reveal the sidebar and bookmarks. If already attached, reveal it without moving or duplicating its bookmark. |
| Control+Shift+B | Toggle the bookmarks section; reopen the workspace sidebar if needed. |
| Control+Shift+T | Toggle the whole workspace sidebar, including returning from Firefox's native bookmarks sidebar. |

On other platforms the preview uses Alt+Shift+D/B/T. The full fork retains its platform-specific upstream sidebar shortcut. Firefox gives its native shortcuts precedence. On Firefox 147+, try clearing or reassigning Save Page As (Command+S), Bookmarks Sidebar (Command+B), and Bookmark This Page (Command+D) in `about:keyboard`, then assigning Command+S/B/D to Toggle workspace sidebar, Toggle workspace bookmarks, and Save active tab to workspace bookmarks respectively in Manage Extension Shortcuts. This experimental browser feature may have platform-specific conflicts; the defaults are intentionally unchanged. Use the extension toolbar button to return to the workspace sidebar. If a shortcut is unassigned or conflicts (including Firefox's alternate shortcuts), customize it via `about:addons` → gear → Manage Extension Shortcuts. For example, try Command+Control+B as an alternative for the bookmark section on macOS. Actual macOS shortcut dispatch and full-screen behavior require Firefox testing.

The preview is a temporary addon, with a separate extension ID. Firefox removes temporary addons on browser restart; bookmark folders remain native bookmarks, but don't rely on temporary-install metadata surviving removal/reinstallation. Disable the preview before trying the fork, to avoid two workspace controllers operating on the same profile.

## Build the full fork

The uploaded upstream manifest declares Firefox 153+; the fork preserves this minimum. Use a compatible Firefox and Node.js 22.16+ (or a newer supported LTS). In the extracted source directory:

```sh
npm ci
npm run test.workspace
npm run build
```

Load `addon/manifest.json` as a temporary addon using the same Firefox debugging page. `npm run test` and `npm run lint.types` run the upstream suite/type checker after dependencies are installed. `npm run build.ext` packages a built extension. The fork has a separate developer ID to avoid replacing the official Sidebery extension. Disable official Sidebery and the preview during testing.

This environment has no Firefox executable and DNS access to the npm registry failed (`EAI_AGAIN`); the full Vite/Vue build, upstream tests and live browser behavior have **not** been verified. The workspace code is dependency-free and syntax-checked; all 33 controller tests against mocked Firefox APIs pass for v0.6. The optional `python tests/workspace/sidebar_ui_test.py` (requires Playwright and Chromium) passed four DOM smoke tests for tree guides, live tab activation, keyboard collapse with search focused and reopening the shelf. A v0.2 Chromium DOM smoke test with mocked Firefox APIs also passed the five UI scenarios (empty-region drag, inline rename, multiselect grouping, folder drop, setup form). This does not establish Firefox-specific drag or new-window behavior.

## Implemented foundation

- Normal non-private windows map to unique persistent workspace IDs (`sessions` + local registry). The last-focused managed window supplies the initial container for new windows. Existing windows are adopted without changing their loaded sites.
- Each workspace gets a native folder under Other Bookmarks → Workspaces. Nested folders, search, moving bookmarks between folders and tab-to-folder drag-and-drop are supported in the new view. Bookmark entries are only rendered when expanded; the subtree is cached in the background. Bookmarks do not create tabs until clicked.
- Attachments use a workspace ID and bookmark ID in Firefox tab session storage. Opening first checks an attachment, then an exact current URL in the same workspace/container; no normalization of query strings or fragments. An exact URL match can reattach a live tab to the newly selected bookmark. Closing a live tab never deletes its saved item.
- A single serialized background writer manages initialization, snapshots and restoration. Snapshots include live URLs, parent relationships, active selection, pinned status, bookmark bindings and workspace metadata. Restore creates tabs in the workspace identity; it is a URL/tree restoration, not a guarantee of restoring complete back/forward history, forms or in-page state. An empty provisional workspace is discarded on successful restore.
- Scrollable stacked bookmark/tab sections, drag-resizable divider, live saved rows, active saved tab at top when collapsed, basic nested tab creation/folding/reparenting. Live bookmark paths automatically expand to avoid losing their live tabs in closed folders. Dividers are session-local in this iteration.
- Original Sidebery remains installed in the fork and the alternative view reads its per-tab session tree (`data`) when present, falling back to native opener relations. Workspace-specific manual tree overrides are stored separately. The classic view can still display attached tabs; full bidirectional integration with upstream selection, commands, drag ordering, tree persistence and context menus remains to be done.

## Native tab strip

Vanilla Firefox WebExtensions cannot hide browser chrome directly. An optional `docs/workspace/userChrome.css` snippet is provided. In `about:config`, enable `toolkit.legacyUserProfileCustomizations.stylesheets`. Open the active profile folder via `about:support`, create `chrome/userChrome.css` (append the snippet to an existing file rather than overwriting it), and restart Firefox. This is reversible and does not alter the browser's binaries or update channel. It has not been tested on macOS and may leave an empty titlebar strip; preserve a way to show tabs, and remove the rule if window controls or layout are affected. The optional CSS also hides the native outer sidebar header (`sidebar-header` and `sidebar-panel-header`, including the revamped custom element), leaving the extension’s compact title and close button. Both CSS customizations are profile-wide: the header rule affects other sidebar panels, and the tab-strip rule applies even when the sidebar is hidden. The extension otherwise sets the Firefox sidebar title to the workspace name, but cannot remove native chrome.

## Known limitations / next iteration

- Firefox does not expose the exact source window for native ⌘N, or a pre-navigation container assignment for every native tab creation. The controller inherits from tracked focus, replaces only a safely detected native new-tab/home tab, and warns on identity mismatches; it deliberately does not reopen nonblank pages silently. This is not a security boundary. Use separate Firefox profiles for strict isolation.
- No automatic macOS Space placement. Move workspace windows to Spaces normally. Startup restoration and ⌘N behavior still require browser testing; the native window/tab creation event order can differ from the mock.
- The new workspace view is not yet fully wired to all Sidebery features. Fine-grained sibling ordering, complete bookmark editing and advanced bookmark multi-selection, persistence of divider width, direct transfer between workspaces and large-tree virtualization/performance benchmarking are outstanding. Permanent deletion removes the workspace-owned bookmark subtree and registry snapshot; it does not erase Firefox browsing history, backups, recently closed native sessions or shared site data. Firefox’s native reopen action may recreate a new independent workspace from those tabs. A folder moved outside the Workspaces root or containing another registered workspace is refused for safety. If native bookmark deletion fails, the workspace record is retained for retry.
- Bookmark collapse really closes inactive attached web tabs (not just discards them). The v0.5 exception protects non-HTTP(S) URLs such as `about:debugging` from automatic closure. Avoid unsaved forms/media work when testing. If a restricted bookmark was already closed in an earlier version, manually open its exact saved URL in the same workspace and click the saved bookmark to reattach it. Restoring a whole workspace containing closed privileged URLs is not guaranteed.
- No signing, AMO publishing or browser installation has been attempted.

## Files

`src/workspace/core.mjs` — pure tree and bookmark projection helpers.
`src/workspace/controller.mjs` — browser adapter, serialized workspace lifecycle and session associations.
`src/workspace/background.mjs` — startup integration.
`src/workspace/sidebar.mjs` / `sidebar.css` — sidebar UI.
`src/workspace/setup.html` / `setup.mjs` / `setup.css` — new-window landing page.
`tests/workspace/controller.test.mjs` — mocked API tests.

To run only the dependency-free tests: `node --test tests/workspace/controller.test.mjs`.


## Git history and handoff

The v0.7 source package contains a local Git repository (`.git`) with the original uploaded source snapshot, the archived v0.1 and v0.2 source/preview snapshots, and subsequent actual development commits. The first three commits reconstruct those snapshots; they are not the upstream project's original Git history. Tags `upstream-snapshot`, `v0.1`, `v0.2`, `v0.3`, `v0.4`, `v0.5`, `v0.6`, and `v0.7` identify them. The installable preview lives under `preview/` and uses the same extension ID as the previous preview. Do not copy `.git` into an installable extension archive. Source and preview controllers must remain identical. Future development should commit discrete changes, add tests, and tag each packaged release. To inspect or revert without discarding local changes, use `git log --oneline --decorate`, `git diff v0.2..v0.3`, or `git switch -c rollback-v0.2 v0.2` on a clean working tree. Do not use destructive resets on uncommitted changes.

To rebuild the standalone preview ZIP from the repository root: `python3 tools/package-preview.py /path/to/arcbery-install-v0.7.zip`. The preview does not require npm dependencies. Keep the existing extension ID and prefer reloading an updated extracted preview folder rather than removing the extension (removal may delete extension-local metadata). Use a disposable profile and backup important tabs and bookmarks before upgrading.

## v0.4 changes

- Separate open and saved launcher entries; update lists when windows are opened, closed, renamed, archived or deleted.
- Verify workspace ownership against live normal windows before restoring; refuse another owner, preserve nonempty source windows, discard only empty setup windows after successful focus.
- Permanent deletion from the launch page and current title context menu, with explicit confirmation. Preserve shared container identities and unrelated bookmark folders.
- Ten added regression tests cover concurrent restoration, duplicate native session IDs, transient lookup failure, deletion, safety guards and error handling.
- macOS shortcut customization instructions updated for Firefox 147+. Actual Firefox integration remains untested.


## v0.5 changes

- Connected vertical tree guides and horizontal elbows on nested bookmark folders, bookmark rows and tab descendants.
- Live bookmark rows activate their existing Firefox tab by ID, with workspace/container/binding validation. Never navigate or recreate a live tab just to select it.
- Preserve non-HTTP(S) attached tabs during automatic collapse; render inactive protected tabs in the regular list when the shelf is hidden. Closed restricted pages must be reopened manually if Firefox rejects the bookmark URL.
- Fully hide the bookmark heading, search, buttons, divider and redundant Open tabs heading when collapsed. The compact header provides Show bookmarks and New tab; the active attached tab appears first in the single scrolling list. Search focus no longer blocks a shortcut-triggered redraw.
- The included profile-local `userChrome.css` uses namespace-independent native header selectors. Firefox itself owns the large outer header, so it cannot be hidden by the extension ZIP alone. Install the CSS in the active profile and restart Firefox; the header rule affects all sidebar panels in that profile.
- 31 controller tests and four Chromium mocked-API DOM smoke tests pass. Firefox/macOS integration and full Sidebery build remain untested.

## v0.6 changes

- Automatically assign `Untitled workspace 1`, `Untitled workspace 2`, etc. with a persisted, profile-local counter. Names remain stable after other workspaces are renamed, closed or deleted; numbers consumed by discarded setup windows are not reused. The setup form displays the generated name as its placeholder.
- Migrate legacy workspaces named exactly `Untitled workspace` at startup, preserving workspace IDs, bookmark folder IDs and their contents. Rename existing native folders only if still directly owned by the workspace root and carrying the old title. User-named workspaces and already-numbered names remain unchanged.
- Update `docs/workspace/userChrome.css` and `preview/userChrome.css` for both the separate extension chrome document used before Firefox 160 and the shared browser chrome header in Firefox 160+ (Mozilla bug 2077206). Replace the previous snippet, rather than loading both. The ZIP alone cannot apply the stylesheet; install it in the active profile's `chrome` directory and restart with legacy stylesheet support enabled. This hides the native header only, not the sidebar content. If the header remains, verify whether the native horizontal tabs are hidden and obtain the exact Firefox version and browser chrome element via Browser Toolbox.
- 33 controller tests and four mocked Chromium UI tests pass. Native Firefox/macOS styling and the full Sidebery build remain untested.


## v0.7 changes

- Rename the extension to Arcbery in both manifests and the main localized extension branding. Keep the existing Gecko extension IDs, storage keys, and keyboard command IDs so the rename does not require a new workspace registry or shortcut assignments. Retain upstream attribution and the MIT license.
- Release two clearly named archives: `arcbery-install-v0.7.zip` (the standalone temporary-install preview) and `arcbery-source-v0.7.zip` (the Git repository, including the ready-to-load `preview/manifest.json`). The source archive is not directly installable.
- No behavioral or CSS changes in this release. All 33 mocked controller tests and four Chromium DOM smoke tests pass. Full Sidebery build and Firefox runtime remain unverified.
