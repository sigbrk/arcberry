# Arcbery — development preview v0.13

Base: uploaded Sidebery 5.7.0 source, upstream archive commit `042f38b7753992114c3c692d5b9f43e7353879fc`. MIT license retained. This is a development fork, not a signed extension or production release. It keeps the original Sidebery code and adds an alternative workspace surface, with a classic Sidebery fallback via the `⋯` button. It is not yet a full refactor of Sidebery's own tab/bookmark renderers.

## Try the dependency-free preview

The preview uses the same workspace controller, projection and UI as the fork but **does not include Sidebery's full engine**. It uses native Firefox opener relations and the workspace's own tree metadata. It is useful for testing the new UX, not upstream Sidebery integration.

1. Use a disposable Firefox profile (`about:profiles` → Create a New Profile → Launch profile in new browser). Do not use a profile with important tabs; collapsing bookmarks intentionally closes their inactive tabs, including any unsaved state in those pages.
2. Open `about:debugging#/runtime/this-firefox` and click **Load Temporary Add-on**. Select `arcbery-install-v0.13.zip` directly (its manifest is at the archive root). Alternatively, extract the source archive and select `preview/manifest.json`. Do not select `arcbery-source-v0.13.zip` itself: it contains the development repository and is not a browser-installable archive.
3. Click the extension's toolbar button to open the workspace sidebar. Make sure Firefox containers are enabled. Press `⌘N` to create a fresh workspace. An eligible new window opens a dedicated setup page in its initial empty tab, even with the sidebar closed. This avoids attempting a browser-controlled popup from a background event. Windows opened with real URLs are left alone; nonstandard startup pages can bypass setup.
4. Choose an existing container or create an identity, optionally name the workspace, or restore a closed/archived workspace. Start browsing replaces the setup page with an ordinary new tab. Click the small identity indicator at the bottom to change container. Right-click it for rename, new tab, new folder, show/hide bookmarks, workspace management, close or permanent deletion. Use the bookmark toggle shortcut or drag extension tab rows to the bookmark area or a folder. Cmd-click (Ctrl-click elsewhere) or Shift-click to select tabs, folders and saved bookmarks, then right-click to group into a folder or move to another workspace. Hover over a folder and click × to move it to recoverable bookmark trash; Cmd/Ctrl+Z inside the sidebar or the Undo button restores it. Right-click a tab to create a child tab; hover over a tab and click ×, middle-click, context menu or the normal Firefox close shortcut to close it. Right-click a folder to create a nested folder, move it to a workspace, or turn it into a new workspace named after the folder. Drag one folder onto another to nest it. Native tab-strip drag is not supported.
5. Collapse bookmarks with the shortcut or the identity context menu. Only the tab tree and bottom identity indicator remain. The active attached tab appears first. Inactive attached HTTP(S) tabs close only if both their saved and current URLs are HTTP(S); protected pages remain reachable. Ordinary children survive. Bookmark URLs do not follow navigation. No separate title, search box or per-tab plus button is shown.
6. Close a workspace, then open a fresh `⌘N` window to restore it. Archived workspaces are also available there. The launcher separates open workspaces (Focus window) from closed/archived workspaces (Restore). Selecting an open workspace focuses its existing window and dismisses the new window only if it is still an empty provisional workspace. It does not clone the workspace. Close preserves nonempty workspaces. A verified empty workspace is removed when its window closes, without deleting the container. Delete… in the launcher, or right-click the identity indicator → Delete workspace permanently…, removes the workspace registry entry, saved tab tree and native bookmark folder recursively after explicit confirmation. Deleting the current workspace also closes its window. Shared containers are never deleted.

Shortcuts (macOS defaults for v0.13):

| Shortcut | Action |
|---|---|
| Control+Shift+D | Toggle the active tab in workspace bookmarks. Saving keeps the live tab and reveals the shelf; toggling off deletes its saved bookmark and returns the same live tab to the ordinary tab tree without reload. |
| Control+Shift+B | Toggle the bookmarks section; reopen the workspace sidebar if needed. |
| Control+Shift+T | Toggle the whole workspace sidebar, including returning from Firefox's native bookmarks sidebar. |
| Command+Z / Ctrl+Z (sidebar focused) | Undo last supported Arcbery action. Normal text editing and webpage undo are unaffected. |

On other platforms the preview uses Alt+Shift+D/B/T. The full fork retains its platform-specific upstream sidebar shortcut. Firefox gives its native shortcuts precedence. On Firefox 147+, try clearing or reassigning Save Page As (Command+S), Bookmarks Sidebar (Command+B), and Bookmark This Page (Command+D) in `about:keyboard`, then assigning Command+S/B/D to Toggle workspace sidebar, Toggle workspace bookmarks, and Toggle active tab in workspace bookmarks respectively in Manage Extension Shortcuts. This experimental browser feature may have platform-specific conflicts; the defaults are intentionally unchanged. Use the extension toolbar button to return to the workspace sidebar. If a shortcut is unassigned or conflicts (including Firefox's alternate shortcuts), customize it via `about:addons` → gear → Manage Extension Shortcuts. For example, try Command+Control+B as an alternative for the bookmark section on macOS. Actual macOS shortcut dispatch and full-screen behavior require Firefox testing.

The preview is a temporary addon, with a separate extension ID. Firefox removes temporary addons on browser restart; bookmark folders remain native bookmarks, but don't rely on temporary-install metadata surviving removal/reinstallation. Disable the preview before trying the fork, to avoid two workspace controllers operating on the same profile.

## Build the full fork

The uploaded upstream manifest declares Firefox 153+; the fork preserves this minimum. Use a compatible Firefox and Node.js 22.16+ (or a newer supported LTS). In the extracted source directory:

```sh
npm ci
npm run test.workspace
npm run build
```

Load `addon/manifest.json` as a temporary addon using the same Firefox debugging page. `npm run test` and `npm run lint.types` run the upstream suite/type checker after dependencies are installed. `npm run build.ext` packages a built extension. The fork has a separate developer ID to avoid replacing the official Sidebery extension. Disable official Sidebery and the preview during testing.

This environment has no Firefox executable and DNS access to the npm registry failed (`EAI_AGAIN`); the full Vite/Vue build, upstream tests and live browser behavior have **not** been verified. The workspace code is dependency-free and syntax-checked; 75 controller tests against mocked Firefox APIs pass for v0.13. The optional `python tests/workspace/sidebar_ui_test.py` (requires Playwright and Chromium) passed 26 DOM smoke tests, including the shared scroll pane and cancellation of zoom events. A v0.2 Chromium DOM smoke test with mocked Firefox APIs also passed the five UI scenarios (empty-region drag, inline rename, multiselect grouping, folder drop, setup form). This does not establish Firefox-specific drag or new-window behavior.

## Implemented foundation

- Normal non-private windows map to unique persistent workspace IDs (`sessions` + local registry). The last-focused managed window supplies the initial container for new windows. Existing windows are adopted without changing their loaded sites.
- Each workspace gets a native folder under Other Bookmarks → Workspaces. Nested folders, moving bookmarks between folders and tab-to-folder drag-and-drop are supported in the new view. Bookmark entries are only rendered when expanded; the subtree is cached in the background. Bookmarks do not create tabs until clicked.
- Attachments use a workspace ID and bookmark ID in Firefox tab session storage. Opening first checks an attachment, then an exact current URL in the same workspace/container; no normalization of query strings or fragments. An exact URL match can reattach a live tab to the newly selected bookmark. Closing a live tab never deletes its saved item.
- A single serialized background writer manages initialization, snapshots and restoration. Snapshots include live URLs, parent relationships, active selection, pinned status, bookmark bindings and workspace metadata. Restore creates tabs in the workspace identity; it is a URL/tree restoration, not a guarantee of restoring complete back/forward history, forms or in-page state. An empty provisional workspace is discarded on successful restore.
- A shared scrolling pane for stacked bookmarks and tabs, a prominent fixed separator, live saved rows, active saved tab at top when collapsed, basic nested tab creation/folding/reparenting. Bookmark folder disclosure is explicitly user-controlled. Collapsing a folder hides its descendants without closing any live tabs. A collapsed folder containing the active tab is marked, and reopening it retains nested disclosure state. The old resizable divider is no longer used.
- Original Sidebery remains installed in the fork and the alternative view reads its per-tab session tree (`data`) when present, falling back to native opener relations. Workspace-specific manual tree overrides are stored separately. The classic view can still display attached tabs; full bidirectional integration with upstream selection, commands, drag ordering, tree persistence and context menus remains to be done.

## Native tab strip

Vanilla Firefox WebExtensions cannot hide browser chrome directly. An optional `docs/workspace/userChrome.css` snippet is provided. In `about:config`, enable `toolkit.legacyUserProfileCustomizations.stylesheets`. Open the active profile folder via `about:support`, create `chrome/userChrome.css` (append the snippet to an existing file rather than overwriting it), and restart Firefox. This is reversible and does not alter the browser's binaries or update channel. It has not been tested on macOS and may leave an empty titlebar strip; preserve a way to show tabs, and remove the rule if window controls or layout are affected. The v0.8 CSS deliberately keeps the native sidebar header and only suppresses horizontal tabs. Replace the old Arcbery header-hiding rules, if previously installed. The tab-strip rule applies profile-wide, including when the sidebar is hidden. The extension sets the native sidebar title to the workspace name.

## Known limitations / next iteration

- Firefox does not expose the exact source window for native ⌘N, or a pre-navigation container assignment for every native tab creation. The controller inherits from tracked focus, replaces only a safely detected native new-tab/home tab, and warns on identity mismatches; it deliberately does not reopen nonblank pages silently. This is not a security boundary. Use separate Firefox profiles for strict isolation.
- No automatic macOS Space placement. Move workspace windows to Spaces normally. Startup restoration and ⌘N behavior still require browser testing; the native window/tab creation event order can differ from the mock.
- The new workspace view is not yet fully wired to all Sidebery features. Fine-grained sibling ordering, complete bookmark editing and advanced bookmark multi-selection, large-tree virtualization/performance benchmarking are outstanding. Permanent deletion removes the workspace-owned bookmark subtree and registry snapshot; it does not erase Firefox browsing history, backups, recently closed native sessions or shared site data. Firefox’s native reopen action may recreate a new independent workspace from those tabs. A folder moved outside the Workspaces root or containing another registered workspace is refused for safety. If native bookmark deletion fails, the workspace record is retained for retry.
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

The v0.8 source package contains a local Git repository (`.git`) with the original uploaded source snapshot, the archived v0.1 and v0.2 source/preview snapshots, and subsequent actual development commits. The first three commits reconstruct those snapshots; they are not the upstream project's original Git history. Tags `upstream-snapshot`, `v0.1`, `v0.2`, `v0.3`, `v0.4`, `v0.5`, `v0.6`, `v0.7`, and `v0.8` identify them. The installable preview lives under `preview/` and uses the same extension ID as the previous preview. Do not copy `.git` into an installable extension archive. Source and preview controllers must remain identical. Future development should commit discrete changes, add tests, and tag each packaged release. To inspect or revert without discarding local changes, use `git log --oneline --decorate`, `git diff v0.2..v0.3`, or `git switch -c rollback-v0.2 v0.2` on a clean working tree. Do not use destructive resets on uncommitted changes.

To rebuild the standalone preview ZIP from the repository root: `python3 tools/package-preview.py /path/to/arcbery-install-v0.8.zip`. The preview does not require npm dependencies. Keep the existing extension ID and prefer reloading an updated extracted preview folder rather than removing the extension (removal may delete extension-local metadata). Use a disposable profile and backup important tabs and bookmarks before upgrading.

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

## v0.8 changes

- Keep Firefox's native sidebar title; remove duplicate extension title, search, section headings and per-row plus buttons. Increase font to 15px and minimum row height to 34px. Identity indicator is the only fixed control; right-click for workspace actions.
- Identity change recreates affected tabs after confirmation, preserving live bookmark IDs, saved URLs, selected tab and parent relationships. Privileged/non-web URLs cannot be reopened automatically; operation refuses them before changing tabs. Recreated tabs lose page state and history.
- Move selected tabs or an entire bookmark folder to an existing open/closed/archived workspace or a new window. New workspaces inherit source identity. Same-identity moves retain native tab IDs; different identities reopen affected URLs. Move native bookmark nodes, not copies. A promoted folder becomes the new workspace root and its title is the workspace name. Unselected ordinary children become roots if their parent moves; folder moves include live bookmark descendants and their ordinary child branches. Folder-to-folder drag expands the destination and prevents cycles.
- Validate before moving and compensate for failed writes where possible; Firefox APIs do not provide atomic transactions. An unsuccessful creation or restore may leave an empty destination window; no user data should be intentionally removed before replacements are ready. Real Firefox testing remains necessary, particularly container migration and native drag.
- Existing extension ID and keyboard shortcuts remain unchanged. Keep the native sidebar header: replace the old Arcbery CSS with the included v0.8 version if needed.


## v0.9 changes

- **Reset to original bookmark URL:** Right-click a live bookmark and choose Reset to original bookmark URL. Navigates the same tab to the saved URL without editing the bookmark. Restricted non-HTTP(S) URLs are refused.
- **Markdown links:** Right-click a bookmark folder to copy its links recursively, preserving folder nesting. Select tabs and right-click to copy their links as Markdown; attached tabs use their saved URLs. Clipboard write permission is required.
- **Undo:** Right-click the identity indicator → Undo last Arcbery action. Assign an optional shortcut for Undo last Arcbery action in Manage Extension Shortcuts; no default to avoid conflicts. The bounded in-memory journal holds up to 30 actions across workspaces for the current extension session. Explicit sidebar tab closures are restored via Firefox's exact recently-closed session IDs when available. Native Cmd+W closures still use Firefox's Cmd+Shift+T. Native session records may expire or be unavailable. Undo a workspace transfer from either of its open windows: move the same tabs back if identity is unchanged, recreate them for cross-identity moves, and restore original native bookmark parents and tree relationships. Undo refuses stale or changed transfers rather than moving unrelated data. Both windows must remain open; a new destination window is retained as an empty workspace rather than deleted. Undo is not permanent deletion recovery. Choose Forget last undo action to discard a stale entry.
- **Idle unloading:** Right-click identity → Unload inactive tabs → Off/15/30/60/120 minutes. Defaults off per workspace; the background checks once a minute. Discards memory, not tabs; excludes active, pinned, audible, loading, sharing, non-discardable, protected and split-view tabs. Page reload may lose in-page state; Firefox can refuse discarding. Independent of the existing bookmark collapse behavior, which closes inactive bookmark tabs.
- **Domain routing:** Right-click an open tab → Route <domain> here, or right-click identity → Domain routing… to add/remove rules. Rules are persisted by hostname and container; include subdomains and prefer the most specific matching rule. Applies only to the first HTTP(S) URL of new ordinary tabs, not navigation in existing tabs, bookmark opening, session restoration or other extension-created tabs. Moves matching tabs to the configured workspace (restores its window if closed). Only within the same container, to avoid silent cross-identity login changes. Routing observes the URL after native tab creation; it is not a network interception or access-control mechanism. Active tabs focus the target workspace; background tabs do not intentionally steal focus. Removing a workspace or switching its identity removes its rules.
- **Native split view:** Firefox 149+ exposes splitViewId. Protect both members from automatic bookmark closure and idle unloading; refuse transfer or identity recreation until separated. Native split view creation/removal from Arcbery is not yet supported; Mozilla's implementation is tracked at https://bugzilla.mozilla.org/show_bug.cgi?id=2016928 (tabs.createSplit, tabs.unsplit, splitWithTabId patches). Use Firefox's native tab controls for now; restore of an Arcbery snapshot does not reconstruct native splits.
- New permissions: alarms, clipboardWrite. Existing extension ID, registry keys and shortcut defaults unchanged.
- Validation: 50 dependency-free mocked controller tests, 13 mocked Chromium DOM scenarios, syntax and archive validation. No actual Firefox executable or macOS environment; the complete Sidebery build and browser integration are not verified.


## v0.10 changes

- **Bookmark toggle:** Control+Shift+D (or your custom key) adds the current tab to the shelf; pressing it again deletes that saved bookmark and clears the association, retaining the same tab ID, current URL, history, tree children and containing folder. This also works while the shelf is collapsed. Saving again uses the tab's then-current URL. Right-click a live bookmark → Remove bookmark (keep tab) performs the same removal. The distinct Detach live tab from bookmark action keeps the saved bookmark. Removal is not currently covered by Arcbery undo. Native Cmd+W closes the underlying tab and retains its saved bookmark; clicking a closed HTTP(S) bookmark reopens its original URL. Firefox may close the entire window when closing its last tab, in which case Arcbery retains the last workspace snapshot. Privileged closed pages may require manual reopening.
- **Identity switching:** Known Firefox management pages (e.g. about:debugging, about:addons, about:config) are preserved in their actual container rather than passed to tabs.create with an illegal URL. Ordinary web tabs are recreated in the selected identity with their tree and bookmark associations. A small ! badge identifies any tab in a different identity, with its actual identity in a tooltip. An ordinary web page opened by navigating an exempt management tab can still use that tab's old container; Arcbery warns about such a mismatch, does not match it to web bookmarks in the new identity, and does not silently reload it. Use a new tab to browse in the chosen identity, or select the workspace identity again to migrate mismatched web tabs. Other restricted URLs (e.g. local files, arbitrary extension pages) are not exempt; the switch still refuses them rather than silently closing or moving them. Restoring closed privileged pages is not guaranteed.
- **Layout:** One continuous scroll pane for bookmarks and tabs; a fixed 3px divider with 9px vertical spacing; 20px filled open/closed folder icons replace tiny arrows. The bottom identity control remains fixed. No separate scrollbars or draggable divider. Ctrl/Command+wheel (including pinch-generated wheel events) and zoom keystrokes inside the sidebar document are cancelled; regular scrolling and webpage zoom remain unchanged. This is a document-local guard, not a browser-chrome zoom API, and has not been tested on native Firefox/macOS.
- **Validation:** 55 controller tests and 17 mocked Chromium DOM scenarios pass. Existing Gecko ID and command IDs are unchanged. Full Sidebery build and native Firefox/macOS testing remain outstanding.


## v0.11 changes

- **Hover close:** ordinary tabs and live bookmark rows reserve space for a close button, hidden unless the row is hovered or the close control is keyboard-focused. No close button on saved bookmarks without a live tab. Closing does not remove saved bookmarks. The UI does not shift when the control appears.
- **Native bookmarks toolbar:** disable the Import bookmarks row in Firefox via View → Toolbars → Bookmarks Toolbar → Never Show. This is a profile-level Firefox setting, not an Arcbery panel; no additional CSS or browser restart is required. Arcbery does not modify that preference automatically.
- **Empty workspace cleanup:** on window closure, remove an empty workspace only after a successful observation of blank/setup-only tabs and a fresh check that its native bookmark folder is empty and exclusively owned. Use nonrecursive removal; preserve pinned blanks, pending navigations, bookmarks (including empty folders), uncertain observations, and nonempty snapshots. A new blank window is not closed automatically. Explicit Arcbery closure of all remaining tabs clears the session if Firefox closes that window. Native window closure and native last-tab closure can be indistinguishable, so retain nonempty snapshots in ambiguous cases. Containers are never removed, even if no other workspace uses them. Old closed workspace records are not mass-deleted. Rules and session-local undo entries belonging to a deleted workspace are removed; Firefox native history and sessions are unaffected.
- **Verified moves:** right-click an unopened bookmark → Move bookmark to workspace… to move its native bookmark ID without opening a tab. Existing live-tab and folder transfers now verify actual native bookmark parent and destination/source subtree membership before commit, reject overlapping roots, and compensate for failed or ignored native moves. Independently saved bookmarks with identical URLs are not removed. Already-existing duplicates are not retroactively deleted. Firefox APIs do not support atomic transactions; failed rollback or post-commit tab-removal errors may require manual recovery. A failed operation can leave a newly opened empty destination window; close it to clean up. The actual reported behavior has not been reproduced in a native Firefox runtime.
- **Validation:** 66 mocked controller tests and 19 Chromium DOM smoke tests pass. No Firefox/macOS runtime verification; full Sidebery build remains unverified. Existing Gecko ID and shortcut defaults unchanged.


## v0.12 changes

- **Nested folder collapse:** honor the persisted folder expansion state, even with live bookmarks inside child folders. Collapsing an individual folder is purely visual and never closes a live tab; reopening preserves nested expansion state. A collapsed folder containing the active tab (including ordinary descendants of a live bookmark) receives a blue edge indicator and a tooltip. This is distinct from hiding the entire bookmarks section, which still closes eligible inactive live bookmark tabs.
- **Workspace management:** Done in the manager header, or Escape while focused inside the panel, dismisses the manager without closing the current workspace. Pending deletion confirmation is cancelled when dismissing management.
- **Shared tree alignment:** folders, live and saved bookmarks, ordinary tabs, and parent tabs use one fixed-width icon/disclosure slot. Parent tab disclosure is overlaid on its icon; indentation depends only on tree depth.
- **Validation:** 67 controller tests and 22 mocked Chromium DOM scenarios passed, including actual rendered horizontal alignment, nested folder collapse with live descendants, and both manager exit actions. Native Firefox/macOS and the full Sidebery build remain unverified. Extension ID, storage keys and keyboard shortcuts unchanged.


## v0.13 changes

- **Mixed selections:** first Shift-click selects without opening/expanding, subsequent Shift-click selects the visible range; Cmd/Ctrl-click toggles membership. Group, save/move, transfer and Markdown actions include folders, unopened bookmarks and live tabs. An ancestor selection already includes its descendants, so they are not duplicated. Hidden rows are removed from selection when the pane rerenders.
- **Reversible folder deletion:** hover-only × or Delete folder in its context menu moves the native folder (including descendants and IDs) to Other Bookmarks → Arcbery — Deleted folders. No confirmation for this reversible action; live tabs remain open as ordinary tabs. Undo moves it back to its original parent/index and restores expansion state; still-open tabs whose associations have not been replaced can reattach without reload. Recovery data is not auto-purged. To permanently erase it, delete it from Firefox's native bookmarks manager. If the original parent no longer exists, manual recovery is available there.
- **Undo:** Cmd/Ctrl+Z with focus in the sidebar, except editable controls; immediate Undo button after folder deletion; existing identity context action and assignable workspace_undo command remain. The last 30 supported actions are held in memory, scoped to involved workspaces. The undo stack resets when the extension restarts. Native recovery folders survive independently of the stack. Transfers and explicit Arcbery tab closures retain their existing undo behavior; arbitrary bookmark edits and drag/group actions are not yet universally undoable. Permanent workspace deletion still requires confirmation.
- **Validation:** 75 controller tests and 26 Chromium DOM smoke scenarios passed. Native Firefox keyboard behavior, full Sidebery integration and build are still unverified.

## Architecture review / recommended next priorities

1. **Identity enforcement:** native window creation, opener/external URLs and fast navigation can bypass blank-tab replacement. Warnings occur after the fact, not before a site request. Container changes can lose state. Establish explicit container mismatch handling and use separate profiles for hard isolation.
2. **Recovery and backups:** snapshots restore URLs, not complete history or unsaved state. Hiding the shelf actually closes tabs and can lose draft forms, playback position or navigation history. Add a safe-close policy, persistent recovery journal and workspace metadata export/import paired with native bookmark backups. Do not make users rely on a session-local undo stack.
3. **Scalability:** state currently sends the whole native bookmark subtree to the sidebar and serializes it for change detection; captures rewrite the registry during tab events. Benchmark thousands of bookmarks, incremental updates, lazy child loading, virtualization and coalesced persistence.
4. **Complete tree UX:** sibling reordering, rename/edit/delete individual saved bookmarks, keyboard navigation, and comprehensive undo for grouping, moving and unbookmarking are missing. Native address-bar bookmark search is global, not filtered to a workspace. A repeated URL saved in two folders may reattach one live tab to the most recently clicked bookmark, rather than represent both entries simultaneously.
5. **Production readiness:** current installable preview is a separate dependency-free engine, not the full Sidebery engine. Choose deliberately whether to integrate upstream or maintain this standalone implementation. Build, sign and test on real Firefox/macOS, including simultaneous native session restoration and extension update/restart; browser chrome styling remains optional and unsupported by standard extension APIs.
