# Arcbery

<img src="preview/icon.svg" width="64" alt="Arcbery icon">

**Window-based workspaces, container identities, tree tabs and live bookmarks for Firefox.**

Arcbery is a standalone Firefox extension designed for a workspace-centric browsing workflow. Each workspace occupies a Firefox window and has an assigned container, persistent bookmark shelf and live tab tree. Saved research stays organized even when its pages are unloaded or its window is closed.

**Current development release:** v0.51 · Firefox 128+ · unsigned temporary add-on.

## Features

- **Workspaces:** name, close, restore, archive, transfer and consolidate windows; choose an identity in the new-window picker.
- **Container-aware browsing:** workspace identity enforcement for new tabs, including externally opened URLs; direct new-tab command.
- **Live bookmarks:** native bookmark folders, on-demand opening, temporary child tabs, explicit branch saving, bulk link import and Markdown export.
- **Tree tabs:** nested live children, subtree-preserving drag-and-drop and workspace moves; closing a parent promotes surviving children.
- **Fast interaction:** prioritized commands, virtualized large trees, sidebar-order keyboard navigation, range and multi-selection, selection-aware close/unload.
- **Organization:** inline renaming, plain-text URL copying, per-folder colors, configurable unloading, protected tabs and supported undo/redo.
- **Appearance:** light/dark pill highlights, indented borders, stable icon alignment, adjustable text size, row height/spacing and optional fixed workspace header.
- **Recovery:** portable JSON backups, rotating local automatic backups, interrupted-operation checkpoints and an offline Zen Browser migration tool.

## Install

Use a dedicated Firefox profile for development testing. Download an install ZIP from the project's distribution if available, or build it from source:

```sh
git clone https://github.com/KRIEGER-04/arcberry.git
cd arcberry
python3 tools/package-preview.py arcbery-install-v0.51.zip
```

Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on**, then choose the generated ZIP or `preview/manifest.json` in the checkout. Click the Arcbery toolbar button to open the sidebar. The repository/source ZIP itself is not an installable extension.

Firefox removes temporary add-ons on restart. Export a backup before updating, and prefer reloading the same extracted extension directory rather than uninstalling. This project is not yet a signed, Mozilla-reviewed release.

## Getting started

1. Open a fresh Firefox window (Cmd+N on macOS) and select/create a workspace and container.
2. Use the header to rename the workspace, change identity and open its options.
3. Save tabs to bookmarks, create folders, open child tabs, and drag branches to organize them.
4. Hide the bookmark shelf when you want to focus on ordinary tabs. Close and restore workspaces as needed.

Configure keyboard commands in `about:addons` → gear → **Manage Extension Shortcuts**. The [user guide](WORKSPACES.md#keyboard-shortcuts) includes defaults, suggested macOS mappings and Firefox shortcut limitations.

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
python3 tools/package-preview.py arcbery-install-v0.51.zip
```

Optional browser UI tests use Python Playwright and Chromium; see [Contributing](CONTRIBUTING.md). Keep shared files in `src/workspace/` and `preview/workspace/` synchronized. The packaging script enforces this. See [validation notes](docs/workspace/test-results.txt).

The controller uses Firefox's native APIs for tabs, bookmarks, contextual identities and session metadata. Corrective container routing occurs after Firefox creates a tab and cannot guarantee that its first request used the intended container. Portable backups and migration do not transfer login cookies or complete browser history. Native Firefox/macOS timing and signing remain outstanding.

## License and attribution

[MIT](LICENSE). Derived from [Sidebery](https://github.com/mbnuqw/sidebery) by mbnuqw and contributors. The upstream license and copyright notice are retained; upstream history and code remain available for reference. Arcbery is a separate project, not an official upstream release.
