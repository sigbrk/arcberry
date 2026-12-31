# Arcbery

<img src="preview/icon.svg" width="64" alt="Arcbery icon">

**Window-based workspaces, container identities, tree tabs and live bookmarks for Firefox.**

Arcbery is a standalone Firefox extension designed for a workspace-centric browsing workflow. Each workspace occupies a Firefox window and has an assigned container, persistent bookmark shelf and live tab tree. Saved research stays organized even when its pages are unloaded or its window is closed.

**Current development release:** v0.59 · Firefox 128+ · unsigned temporary add-on.

## Features

- **Workspaces:** name, close, restore, archive, transfer and consolidate windows; choose an identity in the new-window picker.
- **Container-aware browsing:** workspace identity enforcement for new tabs, including externally opened URLs; direct new-tab command.
- **Live bookmarks:** native bookmark folders, on-demand opening, temporary child tabs, explicit branch saving, bulk link import and Markdown export.
- **Tree tabs:** nested live children, subtree-preserving drag-and-drop and workspace moves; closing a parent promotes surviving children.
- **Fast interaction:** prioritized commands, virtualized large trees, sidebar-order keyboard navigation, range and multi-selection, selection-aware close/unload.
- **Extension integration:** other Firefox add-ons can read selected live tab IDs in the focused workspace through the [selection API](WORKSPACES.md#selection-api).
- **Organization:** inline renaming, plain-text URL copying, per-folder colors, configurable unloading, protected tabs and supported undo/redo.
- **Appearance:** light/dark pill highlights, indented borders, stable icon alignment, adjustable text size, row height/spacing and optional fixed workspace header.
- **Recovery:** portable JSON backups, rotating local automatic backups, interrupted-operation checkpoints and an offline Zen Browser migration tool.

## Install

Use a dedicated Firefox profile for development testing. Download an install ZIP from the project's distribution if available, or build it from source:

```sh
git clone https://github.com/KRIEGER-04/arcberry.git
cd arcberry
python3 tools/package-preview.py arcbery-install-v0.59.zip
```

Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on**, then choose the generated ZIP or `preview/manifest.json` in the checkout. Click the Arcbery toolbar button to open the sidebar. The repository/source ZIP itself is not an installable extension.

Firefox removes temporary add-ons on restart. Export a backup before updating, and prefer reloading the same extracted extension directory rather than uninstalling. This project is not yet a signed, Mozilla-reviewed release.

## Getting started

1. Open a fresh Firefox window (Cmd+N on macOS) and select/create a workspace and container.
2. Use the header to rename the workspace, change identity and open its options.
3. Save tabs to bookmarks, create folders, open child tabs, and drag branches to organize them.
4. Hide the bookmark shelf when you want to focus on ordinary tabs. Close and restore workspaces as needed.
5. Open `about:addons` → Arcbery → **Preferences** (or **Arcbery settings…** in the sidebar) for all profile-wide settings, including tree-aware tab closure, appearance, unloading, routing and backups.
6. Right-click an HTTP(S) link → **Open Link in Workspace** → choose another workspace. Arcbery opens it directly in that workspace’s container and focuses its window, restoring a closed workspace if needed.

## Recommended macOS shortcuts

Use these mappings for a workspace-centric browsing workflow. **Cmd** (⌘) and **Control** (⌃) are different keys on macOS.

1. Open `about:keyboard` (Firefox 147+). Search for the native command names in the last column, then clear or reassign only their conflicting bindings. See [Mozilla's shortcut customization guide](https://support.mozilla.org/en-US/kb/customize-keyboard-shortcuts-firefox).
2. Open `about:addons` → gear → **Manage Extension Shortcuts** and assign the Arcbery commands below.

| Arcbery command | Recommended shortcut | Native Firefox binding to release first |
| --- | --- | --- |
| Toggle active tab or selected tabs/bookmarks | Cmd+D | Bookmark This Page |
| Toggle workspace bookmarks | Cmd+B | Bookmarks sidebar |
| Toggle workspace sidebar | Cmd+S | Save Page As |
| Undo last Arcbery action | Control+Z | Expand/collapse vertical tabs (search for vertical tabs or sidebar) |
| Redo last Arcbery action | Control+Shift+Z | None documented by default on macOS; clear any conflicting custom binding |
| New tab in current workspace identity | Cmd+T | New Tab |
| Previous tab in Arcbery sidebar order | Control+K | None normally required |
| Next tab in Arcbery sidebar order | Control+J | None normally required |
| Move tab, bookmark or folder up | Control+Shift+K | None normally required |
| Move tab, bookmark or folder down | Control+Shift+J | None normally required |
| Move selected items or current tab to workspace | Control+Shift+M | None documented by default on macOS |
| Switch workspace | Control+Shift+S | None documented by default on macOS |
| Select tab branch | Control+Shift+A | None normally required |
| Close selected tabs or unload selected folders | Cmd+W | Close Tab |
| Close workspace | Cmd+Shift+W | Close Window |
| Reload selected tabs or current tab | Cmd+R | Reload |
| Hard reload selected tabs or current tab | Cmd+Shift+R | Reload (override cache) |
| Unload selected tabs or current tab | Control+U | Open Tabs (sidebar; Firefox 153+) |
| Mute or unmute selected tabs or current tab | Control+M | Mute/Unmute Audio |
| Toggle unloading protection for selected tabs or current tab | Unassigned | Depends on chosen shortcut |
| Switch to previous workspace tab (MRU) | Unassigned | Depends on chosen shortcut |

Control+K/J, Control+Shift+K/J/M/S, Control+U and Control+Shift+A are macOS manifest defaults; other platforms remain unassigned for these commands. Firefox uses Ctrl+U for Page Source, Ctrl+Shift+K/J for its web/browser consoles, Ctrl+Shift+M for Responsive Design Mode and Ctrl+Shift+S for screenshots on Windows/Linux. Manually configure the other recommended mappings. Existing custom bindings can survive an update and should not be overwritten automatically. On macOS, Firefox 153+ reserves Control+U for the native Open Tabs sidebar, even when that panel is disabled. Clear the **Open Tabs** binding in `about:keyboard`, then assign Control+U to Arcbery's unload command in Manage Extension Shortcuts. Leave Cmd+U (Page Source) unchanged. See [Mozilla bug 2046497](https://bugzilla.mozilla.org/show_bug.cgi?id=2046497).

Firefox normally uses **Cmd+Z / Cmd+Shift+Z** for text undo/redo on macOS, so retain those bindings. Control+K/J/U and Control+Shift+K/J can also conflict with focused website or text-editing shortcuts. If a shortcut is unavailable or still conflicts, choose an unused combination rather than disabling unrelated editing shortcuts. Native Cmd+Option+Up/Down tab traversal need not be changed.

For selection-aware close, reload, hard reload and mute/unmute, release the corresponding native Firefox bindings in `about:keyboard`, then assign the Arcbery equivalents in Manage Extension Shortcuts. Native Firefox commands do not know about Arcbery's independent selection. When the sidebar has focus, the Arcbery commands act on explicitly selected live tabs (folder selections can additionally unload descendants with the close command); otherwise they act on the current tab, except for an explicit Ctrl+Shift+A branch selection tied to that same active tab. The unload shortcut defaults to Control+U on macOS; the other range-action commands ship unassigned. If a native binding cannot be released, use a free shortcut or the selected-items context menu. Firefox's native bindings take precedence. Not all can be reassigned through about:keyboard. See [Mozilla's default shortcut reference](https://support.mozilla.org/en-US/kb/keyboard-shortcuts-perform-firefox-tasks-quickly) and the [user guide](WORKSPACES.md#keyboard-shortcuts) for shipped defaults and details.

## Documentation

| Guide | Contents |
| --- | --- |
| [User guide](WORKSPACES.md) | Workspace workflow, bookmarks, trees, selection, shortcuts, unloading, backup/recovery and limitations |
| [Zen migration](WORKSPACES.md#migrate-from-zen-browser) | Local session conversion and container correction |
| [Firefox customization](docs/wiki/Firefox-Styles-Snippets-(via-userChrome.css).md) | Optional native-tab and sidebar chrome hiding |
| [Changelog](CHANGELOG.md) | Arcbery releases |
| [Privacy](PRIVACY.md) / [Security](SECURITY.md) | Local data, permissions, isolation and responsible reporting |
| [Contributing](CONTRIBUTING.md) | Development and testing workflow |

## Development

The dependency-free extension lives in `preview/`. The original upstream build and its dependencies remain in the repository for reference and selective reuse; they are not required for Arcbery.

```sh
# Run controller and manifest tests (Node.js)
node --test tests/workspace/*.test.mjs

# Run migration/anonymizer tests (Python 3.9+)
python3 tests/workspace/zen_import_test.py
python3 tests/workspace/zen_anonymize_test.py

# Build a ZIP with the extension manifest at its root
python3 tools/package-preview.py arcbery-install-v0.59.zip
```

Optional browser UI tests use Python Playwright and Chromium; see [Contributing](CONTRIBUTING.md). Keep shared files in `src/workspace/` and `preview/workspace/` synchronized. The packaging script enforces this. See [validation notes](docs/workspace/test-results.txt).

The controller uses Firefox's native APIs for tabs, bookmarks, contextual identities and session metadata. Corrective container routing occurs after Firefox creates a tab and cannot guarantee that its first request used the intended container. Portable backups and migration do not transfer login cookies or complete browser history. Native Firefox/macOS timing and signing remain outstanding.

## License and attribution

[MIT](LICENSE). Derived from [Sidebery](https://github.com/mbnuqw/sidebery) by mbnuqw and contributors. The upstream license and copyright notice are retained; upstream history and code remain available for reference. Arcbery is a separate project, not an official upstream release.
