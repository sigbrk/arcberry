# Arcbery — user guide

Current development release: **v0.59**. The maintained extension is the standalone `preview/` build for Firefox 128 or later (some newer browser features require newer Firefox versions). See the [project repository](https://github.com/KRIEGER-04/arcberry) for source, issues and release history.

## Install and upgrade

1. Use a dedicated Firefox profile for development testing. Enable Firefox containers.
2. Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on**.
3. Choose the install ZIP, with `manifest.json` at its root, or choose `preview/manifest.json` in the extracted repository. Do not load the entire source archive.
4. Click Arcbery's toolbar button or use the sidebar shortcut.

This is an unsigned development build. Firefox removes temporary extensions on restart. Keep regular backups; do not depend on extension-local data surviving removal. To update during development, replace the contents of the same extracted extension directory and use **Reload** in about:debugging. Avoid uninstalling or changing the extension ID. Disable other extensions that manage tab trees, tab order or containers while testing.

## Workspaces and identities

A workspace is a normal Firefox window with its own persistent workspace ID, name, tab tree, bookmark folder and assigned Firefox container. It is not a separate Firefox profile. Containers isolate site cookies and storage; different workspaces can share a container.

- Open a new window (Cmd+N on macOS) to launch the setup page. Create a workspace with a new or existing identity, restore a saved workspace, or focus an already open one. Selecting an open workspace restores a minimized window and verifies native focus before closing a genuinely empty provisional launcher; a failed focus or new browsing content keeps the launcher open. Saved/archived workspaces appear before open workspaces, with counts and search.
- Click the fixed header name to rename it inline. Click its identity selector to change container; open the ellipsis for workspace options. If the header is disabled, use the bottom identity control.
- Close workspace saves a nonempty workspace for restoration. Empty workspaces can be cleaned up automatically. Permanent deletion requires confirmation and removes the workspace's saved tree and native bookmark folder; it does not delete shared containers or their cookies.
- Manage workspaces supports archive, restore and consolidation. Moving a workspace into a folder merges its saved research into another workspace. Consolidation and identity replacement require care and backups; they are not ordinary undoable edits.

New HTTP(S) tabs in managed windows are corrected to the workspace's assigned container, including externally opened URLs and delayed initial navigation. Correctly assigned tabs are left alone. Arcbery creates and checks a replacement before removing an incorrectly assigned tab; a failed replacement leaves the original available with a mismatch warning. Use the direct **New tab in current workspace identity** command to avoid replacement for intentional new tabs.

**Open links in another workspace:** right-click an HTTP(S) link in a managed window, then select **Open Link in Workspace** and a destination by name. Closed and archived destinations are labeled and restored in a separate window when selected; transient empty workspaces are omitted. The tab opens as a new ordinary root in the selected workspace’s assigned container, bypassing domain routing for this explicit destination. The source tab is unchanged and the destination window is focused. The menu never routes Firefox’s native container-menu actions and is hidden in private windows.

Click the container mismatch warning (⚠) to activate and locate the next mismatched tab, including a hidden descendant or offscreen row. Right-click the warning to choose an affected tab by title and actual identity, or open the separate repair confirmation. Native browser and extension pages and local files do not display mismatch warnings, except when showing or navigating to web-backed content (such as Reader Mode). Repairing mismatches without switching identities leaves these exempt tabs untouched; their actual containers and cross-container safeguards are unchanged. Locating a tab does not reassign its container or change folder disclosure; activating a discarded tab can reload it in its current container.

**Isolation limitation:** this is after-creation correction, not request interception. Firefox may send an initial request in the original container before correction. Existing mismatched tabs, private windows, restricted browser pages and protected native states are not forcibly recreated. Reopening across containers cannot preserve all navigation history, form state, POST requests or cookies. Use separate Firefox profiles for strict isolation. Firefox's external-link container guessing can optionally be disabled with `browser.link.force_default_user_context_id_for_external_opens` in about:config.

## Bookmarks and live tabs

The upper bookmark shelf is backed by native bookmarks under **Other Bookmarks → Workspaces**. Saved items retain their original URL; navigating a live attached tab does not rewrite the bookmark. Clicking a saved item opens it on demand or activates its associated live tab. Closing a live tab does not delete its bookmark.

| Selection / state | Bookmark-toggle action |
| --- | --- |
| Ordinary live tab | Save to bookmarks; a branch can become a persistent native folder tree. |
| Attached live bookmark | Remove the bookmark membership while retaining its live tab. |
| Temporary live descendant of a saved bookmark | Move its live branch into ordinary tabs, without creating native folders. |
| Selected unopened bookmark with sidebar focus | Remove the saved item without opening it. |

New child tabs of live bookmarks can remain temporary descendants. Use **Save child tabs** or **Save to bookmarks** explicitly to persist them as native bookmark trees. Existing saved pages keep their original saved URLs. Non-leaf ordinary branches are saved as a folder containing the parent page and its child branches; overlapping selections are deduplicated. Restricted or unresolved destinations can be rejected rather than silently losing research.

Use the bookmark visibility shortcut or workspace menu to hide/show the shelf. Reopening scrolls the bookmark/tab divider toward the vertical center, when the available content allows. Hiding the shelf discards eligible inactive attached tabs rather than closing them; active, protected and other non-discardable tabs remain reachable. A collapsed folder can reveal its active descendant without expanding its whole tree.

Folders support nesting, per-folder colors, recursive unload, and recoverable deletion. **Move to workspace…** works on tabs, bookmarks, folders and selections; **Create workspace from folder…** promotes a folder to a new workspace. **Import links…** accepts HTTP(S) URLs or Markdown links, one per line, without opening pages. **Copy URL** copies a single live page's current URL (or an unopened bookmark's saved URL) as plain text. **Copy as Markdown** exports links from a tab, bookmark, folder or selection. Use `ws` followed by Space in Firefox's address bar to search workspace tabs and bookmarks, including folder paths.

## Tab trees, selection and editing

Opening or closing a bookmark folder or live tab branch keeps the clicked row at its current position, subject to the available scroll range. Children expand below the parent without pulling the unchanged active tab back into view. Activating a different tab still scrolls it into view. Contextual menus and panels float above the sidebar without scrolling its rows; long panels have their own scrollbar. Creating a folder preserves the visible row anchor where possible.

- Ordinary tabs and live bookmarks can have nested live children. Use **New child tab** or drag rows to reparent/reorder. Dragging or manually transferring a live parent carries its descendants, even when folded. Dragging any selected row carries the full selection, including saved and ordinary tabs. Dropping tabs or bookmarks into a collapsed bookmark folder keeps it collapsed; an active descendant remains visible through the existing peek. Separately saved bookmarks move only when selected or included in a selected folder. Automatic domain routing remains single-tab.
- Right-click a tab or bookmark folder with children and choose **Flatten tree** to lift its descendants to the same level in their existing depth-first order. A saved folder is dissolved, with empty folders moved to recovery; bookmarked pages retain their IDs and attached tabs. Unsaved children of bookmarked pages remain live tab branches and can be flattened from their own tab menu. Flattening is a single undoable action; leaf rows and multi-selections do not offer it.
- Closing a tab closes that tab, not its descendants. Surviving children attach to the nearest surviving parent. Use **Close tab branch**, or Shift-click a tab's × button, to close a whole subtree explicitly. Shift-click targets the clicked branch rather than a multi-selection; protected descendants still require confirmation. **After closing a tab** now defaults to **Previous active tab**: return to the most recently selected surviving live tab in the same workspace, or choose the nearest visible tab above (then below) in sidebar order. A closing range is excluded from the successor candidates. In Arcbery settings → **Tab behavior**, **Prefer tree siblings** chooses the previous or next sibling first. After the last child closes, it returns to the most recently selected surviving tab outside the sibling group rather than jumping to the parent. Pinned folder children skip unopened and unloaded bookmarks, even with the folder or shelf collapsed. If no outside activation is known, it falls back to the surviving parent or nearest eligible neighbor. **Firefox default** remains available as an explicit override. Native successor links are prepared on activation and refreshed after tree changes; extremely rapid native closures may still depend on Firefox timing.
- Cmd-click (Ctrl-click elsewhere) selects individual rows. Shift-click selects a contiguous range in sidebar order, including offscreen virtualized rows. The active tab can anchor a first range. Right-click a selection for grouping, transfer and close/unload actions. **Create folder…** creates a named folder within the deepest common bookmark folder for selected items, including a fully saved nested branch. A single pinned page (open or unopened) can also seed a named folder in its existing position, retaining its bookmark and any attached tab. Use the same action on a folder or in the workspace menu to create an empty folder; direct **Save to bookmarks** and **Save child tabs** do not require a name. Temporary live children inherit the containing folder of their saved ancestor; selections spanning the bookmark root or ordinary tabs group at the root. An explicit drop destination takes precedence.
- **Close selected tabs or unload selected folders** closes explicitly selected live tabs and discards eligible live descendants of selected folders. Unopened bookmarks are ignored and folder contents are not deleted. Protected explicit closures require confirmation. With no valid focused-sidebar or explicit active-branch selection, the shortcut falls back to closing the current ordinary tab in the managed window. Modifier selection explicitly focuses the sidebar list and preserves that focus through redraws. For Cmd+W to dispatch Arcbery's batch close command, clear Firefox's native Close Tab binding in `about:keyboard` and assign Cmd+W to the extension command. The native shortcut does not know about Arcbery's independent selection; if remapping is unavailable, use another extension shortcut or the selection context menu.
- Double-click a tab, bookmark or folder label to rename it; workspace header names use a single click. The editor starts with select-all, then permits ordinary caret placement and mouse text selection. Enter or blur saves; Escape cancels. Dragging rows is disabled while editing. Ordinary tab names are custom labels, independent of the website title. Newly saved, unrenamed page bookmarks automatically follow the saved page’s title; the last observed title remains visible after unloading or closing. Renaming a bookmark fixes its displayed title. Existing and older imported bookmarks have no reliable title-provenance information and retain their names; use **Follow page title** in the bookmark context menu to opt in, or **Keep current title** to stop following. Automatic title changes do not rewrite native bookmark titles, URLs or folder names, or add undo entries. Portable v1 backups preserve following titles in optional metadata; old backups remain importable.
- The single-live-tab menu includes Copy URL, Mute/Unmute, Move to workspace, Protect/Remove protection, New child tab, Reload, Hard reload and **Unload tab**. Unloading discards the page without closing its native tab or changing the tree or bookmark. With a multi-selection, **Unload N tabs** applies to selected live tabs, retaining protected, loading, audible, sharing and otherwise ineligible tabs. **Unload tab tree** appears immediately below **Unload tab** for unpinned parents and unloads their entire live subtree, including folded children, with the same eligibility checks. The multi-selection menu applies reload, hard reload, mute/unmute and protection to explicitly selected live tabs (not unopened bookmarks or folder descendants). Mixed mute/protection toggles enable the state on all selected tabs; when all have it enabled, the toggle disables it. The audio/protection and close controls on a selected live row also respect the range. Native browser commands cannot be intercepted universally; the five assignable Arcbery tab-action shortcuts use the same focused-sidebar or explicit active-branch selection rule as batch close and otherwise target the active tab.

## Selection API

An installed Firefox extension can query the open workspace sidebar from its background page or toolbar popup. Pass the Firefox window ID of the focused normal window. The sidebar accepts requests from extension pages outside tabs. It ignores content scripts, web pages, private windows, other windows and unsupported versions.

```js
const { id: windowId } = await browser.windows.getCurrent()
const selection = await browser.runtime.sendMessage(
  'workspace-preview-dev@local.invalid',
  { action: 'getTabSelection', version: 1, windowId }
).catch(() => undefined)
// Example response: { version: 1, tabIds: [17, 31] }
```

An empty selection returns an empty array. Only selected rows with an open Firefox tab are included, including live bookmarks. Unopened bookmarks, folders and unselected children are excluded. The request does not activate, highlight or load anything. A missing reply means the selection is unavailable. Callers should bound their wait, recheck tab membership in the requested window and use their own permissions to read any tab data. IDs are temporary and must not be reused across browser sessions.

## Keyboard shortcuts

Configure shortcuts in Firefox: `about:addons` → gear → **Manage Extension Shortcuts**. Defaults below are extension defaults, not mandatory mappings.

| Extension command | macOS default | Other platforms |
| --- | --- | --- |
| Toggle active tab or selected tabs/bookmarks | Ctrl+Shift+D | Alt+Shift+D |
| Toggle workspace bookmarks | Ctrl+Shift+B | Alt+Shift+B |
| Toggle workspace sidebar | Ctrl+Shift+T | Alt+Shift+T |
| Undo last Arcbery action | Unassigned | Unassigned |
| Redo last Arcbery action | Unassigned | Unassigned |
| Close selected tabs or unload selected folders | Unassigned | Unassigned |
| Close workspace | Unassigned | Unassigned |
| Reload selected tabs or current tab | Unassigned | Unassigned |
| Hard reload selected tabs or current tab | Unassigned | Unassigned |
| Unload selected tabs or current tab | Control+U | Unassigned |
| Mute or unmute selected tabs or current tab | Unassigned | Unassigned |
| Toggle unloading protection for selected tabs or current tab | Unassigned | Unassigned |
| New tab in current workspace identity | Unassigned | Unassigned |
| Previous tab in Arcbery sidebar order | Control+K | Unassigned |
| Next tab in Arcbery sidebar order | Control+J | Unassigned |
| Move tab, bookmark or folder up | Control+Shift+K | Unassigned |
| Move tab, bookmark or folder down | Control+Shift+J | Unassigned |
| Move selected items or current tab to workspace | Control+Shift+M | Unassigned |
| Switch workspace | Control+Shift+S | Unassigned |
| Select tab branch | Control+Shift+A | Unassigned |
| Switch to previous workspace tab | Unassigned | Unassigned |

With sidebar focus, an explicit active-branch selection or a current modifier selection in the sidebar, the bookmark-toggle shortcut (recommended Cmd+D on macOS) unpins all explicitly selected saved pages, including attached and unopened bookmarks, as one undoable action. Attached tabs keep their native IDs and unloaded state; unopened bookmarks move to recovery without opening. Folder headers and unsaved rows in a mixed range are left alone. Shift-click can extend from the active tab to an unopened bookmark, and selected saved IDs survive loading, unloading and sidebar redraws. A native focus exit or tab switch expires the modifier selection’s fallback keyboard claim. If the explicit selection contains only unsaved live tabs, it pins the selected branches together as one undoable action, without requiring a new enclosing folder. With no explicit selection, the shortcut retains its active-tab behavior.

**Move tab, bookmark or folder up/down** (physical Control+Shift+K/J on macOS) moves a single selected sidebar item, or the active tab when the webpage has focus and no active-branch selection is armed. It swaps one position in the existing sibling list, without changing parent, pin state, selection or folder disclosure. A whole branch moves with its parent; unopened bookmarks stay unopened. There is no wrapping at the ends, and multi-selections are ignored. Both moves support undo/redo. Other platforms ship unassigned because Ctrl+Shift+K/J open Firefox developer consoles.

**Move to workspace** (physical Control+Shift+M on macOS) and **Switch workspace** (Control+Shift+S) open the same search picker in a native Firefox toolbar panel, even if the sidebar is closed. Context-menu actions still use the floating sidebar picker. The toolbar panel does not create a new tab or OS window. Type a workspace name to filter; use Up/Down or Control+K/J to highlight a result, Enter to choose it, and Escape to cancel. In move mode, Enter moves the current selection (or the active tab when the page has focus) and follows it; Shift+Enter moves it and returns focus to the source window. Folded live branches and selected saved pages/folders follow the existing transfer rules. The picker displays each destination's identity and open/closed/archived status; cross-identity moves retain the existing reload warning and checks. A closed destination is restored in a separate window. New workspace is a move-only choice; transient empty workspaces are omitted. The switch mode raises an existing window or restores a closed one without moving any source items. Both commands are assignable, with no suggested keys outside macOS. The native panel tries to autofocus the search field and closes on Escape or outside click. If Firefox refuses to open it, Arcbery falls back to the sidebar picker (F6 / Shift+F6 cycles native focus if necessary). The toolbar button returns to its normal sidebar toggle on dismissal. Firefox can still retain native focus outside extension popups ([Mozilla bug 2085633](https://bugzilla.mozilla.org/show_bug.cgi?id=2085633)); pin the Arcbery toolbar button if opening the panel is unreliable.

**Select tab branch** (physical Control+Shift+A on macOS) selects the focused sidebar's selected live tab, or the current tab if invoked from the webpage, and every live descendant recursively, including folded/offscreen tabs. It opens the sidebar if needed and focuses the list without expanding the tree. A leaf selects only itself; separate bookmark rows outside the live subtree are not selected. The resulting selection works with the existing range actions, including Ctrl+U and remapped Cmd+W, even if Firefox leaves native focus on the selected active webpage. This global branch shortcut claim is invalidated by switching tabs, changing/clearing selection, or leaving the workspace view.

**Unload selected tabs or current tab** defaults to physical Control+U on macOS (Cmd+U remains Page Source). Firefox 153+ also binds Control+U to its native Open Tabs sidebar. This can interfere even if that panel is disabled. Clear **Open Tabs** in `about:keyboard`, then assign Control+U to Arcbery's unload command in Manage Extension Shortcuts. It unloads explicitly selected live tabs when the sidebar has focus or the active branch was selected via Ctrl+Shift+A, otherwise the current tab. Protected, loading, audible, sharing and other ineligible tabs are retained. If the active tab is eligible, Arcbery switches to a loaded tab outside the selection or creates a blank tab in the same workspace before discarding. Windows/Linux retain their native Ctrl+U Page Source shortcut; assign a free shortcut manually.

With sidebar focus, Cmd/Ctrl+Z and Cmd/Ctrl+Shift+Z are also handled locally for undo and redo. Native text-field editing retains its own shortcuts.

See the [README shortcut table](https://github.com/KRIEGER-04/arcberry#recommended-macos-shortcuts) for recommended macOS mappings and the native commands to release first. Control+K/J navigate the visible live-tab order (including bookmark and tree rows), wrap at the ends and work with the sidebar closed; they do not reorder native Firefox tabs. These are macOS-only manifest defaults, not forced updates to existing custom bindings. The previous-workspace-tab command is a separate most-recently-used action.

Firefox's built-in shortcuts take precedence. On versions exposing `about:keyboard`, release the conflicting native binding first. Not all native bindings are configurable; choose an unused combination if Firefox refuses. The extension cannot directly focus the native address bar. Direct new-tab creation avoids the container replacement race that can disrupt rapid Cmd+T → Cmd+L; native macOS timing still needs verification.

**Close workspace** invokes the same saved-workspace closure as the workspace header menu, regardless of sidebar focus or selection. For Cmd+Shift+W on macOS, release Firefox's native Close Window binding in `about:keyboard`, then assign the Arcbery command in Manage Extension Shortcuts. It ships unassigned.

For macOS Cmd+R and Cmd+Shift+R, release the corresponding native reload bindings in about:keyboard before assigning Arcbery’s reload/hard reload commands. Likewise release the native mute shortcut if customizable, or choose an unused key. No new bindings are assigned automatically. After upgrading, reload the extension and refresh the add-ons shortcut page if the list looks outdated.

## Global settings

Open Firefox `about:addons` → **Extensions → Arcbery → Preferences**, or choose **Arcbery settings…** in the sidebar menu. Changes are saved immediately for the entire Firefox profile. The page contains appearance, tab-close behavior, loaded-tab budget, automatic unloading pause, domain routing, backup/import/recovery, and diagnostic safety mode. Domain rules are scoped to the destination workspace's container; the tab context menu still offers **Route domain here**. Individual folder colors, workspace identity, inactivity timer, and workspace-specific diagnostics remain local. Global preferences can be changed back in this page rather than through a workspace's undo history.

## Appearance and performance

Appearance is global to the Firefox profile: font size (12–22 px), row height (28–52 px, constrained by font size), row spacing (0–8 px, default 3), indentation (10–30 px), default folder tint, tree guides and optional fixed workspace header. Reset defaults restores the shipped layout. Individual folder colors can override the global tint.

Active tabs use a Firefox-inspired purple pill; selected folders use a softer blue treatment. Loaded tabs use full-strength favicons, while discarded tabs and unopened bookmarks use faded grayscale icons (including fallbacks). The redundant live-bookmark dot is removed; a hollow marker still distinguishes an unsaved child inside the bookmark shelf. Nested highlights follow the tree indentation. Collapsed live tab branches show a small badge with the total descendant-tab count; expanded branches have no badge. Icon and title positions remain stable during selection; inactive controls reveal on hover/focus to leave more title space. Light/dark colors are built in, not a complete custom Firefox-theme integration. The standalone sidebar paints a rounded surface before workspace initialization. Its document canvas stays transparent in workspace mode so the native Firefox panel border can show through the corners (when Firefox allows transparent sidebar backgrounds). Arcbery uses an 8 px inner surface radius; the browser or custom chrome themes may use different radii. If hiding the native header exposes square outer corners, use the optional native-host correction in the Firefox styling guide; changing the extension document alone cannot clip the host browser. Firefox's outer sidebar host can still cause a flash.

Explicit structural user actions share a high-priority FIFO mutation queue. Existing-tab navigation and reload use separate nonblocking paths. Interactive commands reuse versioned, confirmed native session metadata rather than rereading every tab for each action; session writes invalidate stale observations and bookmark attachments are verified against Firefox. New native-tab metadata and routine reconciliation reads run outside the mutation queue; title/loading/favicon changes only refresh the affected tab's session metadata. If Firefox has not returned essential session data, the dependent action reports an error after a bounded read rather than guessing or silently dropping a tree branch. Native mutations themselves still require Firefox acknowledgement. The browser may also reserve native shortcuts or delay extension API responses. Atomic mutations remain non-interruptible; stale background observations are checked before persistence. Sidebar-order navigation uses the open sidebar's published logical live-tab order, including offscreen virtual rows, and validates each target against the current native window. It does not wait on a whole-window query when the current active row and published order suffice. With the sidebar closed or an active row not yet rendered, it uses the current tree projection, with a validated last-reconciled projection as fallback if Firefox stalls. Native activation events or targeted active-tab reads confirm each step, even when a native update reply is delayed. A vanished, refused or unconfirmed row is skipped in the requested direction rather than blocking navigation; attempts are bounded. Navigation diagnostics record shortcut delivery, direction, logical target position, activation confirmation and skipped rows without URLs or titles. No synchronous session reads or tree writes are needed for each step. Newly observed children can temporarily use their Firefox opener relationship until reconciliation finishes. Correctly assigned native children with no possible domain-routing target do not hold the interactive writer for initial session discovery. Container repair and actual routing operations still retain their safety checks. Large trees use viewport virtualization.

## Unloading and undo

Use Arcbery settings for the global **Loaded-tab budget** and **Pause automatic unloading**. Use the workspace menu for its individual **Automatic unloading…** interval and **Unload workspace now**. Folder menus can unload descendants recursively. The global loaded-tab budget is independent of per-workspace inactivity settings. Protect important live tabs from unloading via their context menu or lock indicator.

Discarding keeps the Firefox tab and may reload page content on activation. Active, protected, audio/media, native-pinned, split-view, loading and other unsafe/refused tabs are retained where applicable. Unsaved page state is not guaranteed to survive discard. Folder unload is not an undo entry; activate a discarded tab to reload it.

Undo/redo covers supported bookmark edits, grouping, unpinning, explicit tab closure, renaming, tree moves and flattening, settings and transfers between open workspaces. A new recorded action clears redo. Unsafe replays are refused. Redo is session-local; some durable bookmark undo records can survive restart. Permanent workspace deletion, backup import, consolidation and identity replacement require backup recovery rather than one-step undo.

## Backups and recovery

Open Arcbery settings → **Backup and recovery**. The sidebar's recovery indicator also opens the settings page.

- **Export backup** writes a portable JSON snapshot containing workspace metadata, container definitions, bookmark trees, live tab URLs, tree associations and related settings. Current exports carry a content checksum for corruption detection, not encryption or authentication. Legacy and Zen converter backups without a checksum receive structural validation.
- Select a JSON file and check its validation result, then choose **Import as new workspaces**. Imported workspaces are saved/closed. Names are preserved; conflicting workspace names receive numeric suffixes. Matching container names do not imply shared identities. Firefox-normalized equivalent bookmark URLs are accepted during verification.
- Automatic backups are enabled by default and use rotating local files under the downloads directory's Arcbery backups namespace. Use **Back up now** or disable automatic backups from the panel. Downloads must finish successfully.
- On a failed or interrupted import/transfer, review the recovery record and its error. Download the pre-operation checkpoint and, for imports, the original input. Arcbery attempts rollback but partial native state may remain. Review and reconcile before dismissing or retrying; importing a checkpoint creates new workspaces, it does not replace existing ones.

Workspace restoration prefers an available exact native closed-window session; otherwise it recreates saved URLs and hierarchy lazily. Portable backups do not carry complete page state, passwords, cookies or browsing history. Restricted URLs may be skipped or require manual recovery. Keep JSON backups private: they contain actual browsing URLs and titles.

## Migrate from Zen Browser

Use the offline Python 3.9+ converter in the [repository tools directory](https://github.com/KRIEGER-04/arcberry/tree/main/tools). No third-party Python dependencies.

1. In Zen, find the profile through `about:support`. Quit Zen and copy `zen-sessions.jsonlz4` and `containers.json` to a private directory.
2. From the Arcbery source checkout, run a dry run and review counts/warnings:

```sh
python3 tools/zen_to_arcbery.py /path/to/zen-sessions.jsonlz4
```

3. Generate the import file (choose a new output filename):

```sh
python3 tools/zen_to_arcbery.py /path/to/zen-sessions.jsonlz4 -o /path/to/arcbery-migration.json
```

4. Import the JSON using the backup panel above. Restore the desired workspaces from the new-window picker.

The converter preserves spaces, pinned bookmarks, nested folders, collapse states and available ordering information. Ordinary tabs become lazy snapshots (or use `--ordinary-as-bookmarks`). A known space's assigned container takes precedence over all per-tab container IDs, including incorrect IDs inherited from Arc imports. Remapping is automatic; the older `--allow-container-remap` flag is accepted for compatibility. The report includes `counts.tabs_container_remapped`. Unknown-space and Essentials recovery use valid original identities where available. The optional `--containers` argument selects a nonadjacent containers.json.

The script reads but never modifies the Zen profile, never overwrites an existing output and does not migrate cookies, logins or full history. Missing sibling anchors may be approximated. Unsupported session schemas can be rejected. For a shareable structural sample, use `tools/zen_anonymize.py` and review its synthetic output before sharing; never upload the original session or migration backup.

## Firefox chrome customization

The extension cannot hide browser chrome by itself. For optional native-tab hiding and sidebar-header customization, see the [Firefox styling guide](https://github.com/KRIEGER-04/arcberry/blob/main/docs/wiki/Firefox-Styles-Snippets-(via-userChrome.css).md). These changes are profile-wide and must be reversed manually if a browser update breaks them.

## Development and known limitations

See the [README](https://github.com/KRIEGER-04/arcberry#development) for packaging and tests, and [CHANGELOG.md](https://github.com/KRIEGER-04/arcberry/blob/main/CHANGELOG.md) for releases. The standalone extension does not need the retained legacy build. Development and UI tests use mocked Firefox APIs and Chromium; they cannot establish native Firefox/macOS event timing, full session restoration or shortcut behavior. No signed or Mozilla-reviewed Arcbery release is provided by this repository at present.

### Untitled workspace numbering

The new-window picker uses a provisional, unnumbered `Untitled workspace` label. A number is assigned only when a new unnamed workspace is started or retains real tabs or bookmarks. Restoring an existing workspace, dismissing an unused picker, or creating a workspace with a custom name does not consume a number. Previously assigned workspace numbers and the stored counter are preserved.
