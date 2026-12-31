# Contributing to Arcbery

Report issues in [this repository](https://github.com/KRIEGER-04/arcberry/issues), including the Arcbery version, Firefox version, OS, reproduction steps and expected/actual behavior. For workspace, container or shortcut bugs, include the relevant identity configuration and keybindings. Use a disposable Firefox profile and redact URLs, titles and private data from logs. Do not upload real browser backups or session files.

## Maintained source

- `preview/`: dependency-free, directly installable Firefox extension.
- `preview/workspace/controller.mjs`: workspace lifecycle, commands, persistence, native tab/bookmark APIs.
- `preview/workspace/core.mjs`: pure tree, selection and projection helpers.
- `preview/workspace/sidebar.mjs` / `sidebar.css`: sidebar, editing, selection and layout.
- `preview/workspace/setup.*`: new-window workspace picker.
- `preview/workspace/backup.mjs` / `auto-backup.mjs`: validation and recovery/backup support.
- `src/workspace/`: mirrored shared modules retained for the legacy source tree.
- `tests/workspace/`: regression tests; `tools/`: packaging and offline migration utilities.

Edit shared modules in both locations, or copy the modified shared file to its mirror. The package script rejects mismatches. The maintained preview does not need npm dependencies or the upstream Vue/Vite build. The retained upstream build/release scripts and workflows are not the Arcbery distribution path.

## Test and package

Use a recent Node.js LTS and Python 3.9+.

```sh
node --test tests/workspace/*.test.mjs
python3 tests/workspace/zen_import_test.py
python3 tests/workspace/zen_anonymize_test.py
```

For optional browser-based UI tests, install Python Playwright and Chromium in your development environment:

```sh
python3 -m pip install playwright
python3 -m playwright install chromium
python3 tests/workspace/sidebar_ui_test.py
python3 tests/workspace/sidebar_ui_test.py --selection-api
python3 tests/workspace/settings_ui_test.py
python3 tests/workspace/setup_ui_test.py
python3 tests/workspace/sidebar_startup_ui_test.py
python3 tests/workspace/bookmark_flow_ui_test.py
```

These tests use mocked Firefox APIs. For native behavior, load the preview in a disposable Firefox profile and verify shortcut dispatch, address-bar focus, window restoration, container routing and clipboard behavior on the relevant platform.

```sh
python3 tools/package-preview.py arcbery-install-v0.58.zip
```

For a code release, update `preview/manifest.json`, the README and changelog; keep the extension ID and storage schema stable unless a deliberate migration is required. Keep root and packaged WORKSPACES.md synchronized. Add regression tests, commit focused changes, and avoid committing private sessions, generated backups, credentials or install artifacts. Document native-runtime limitations rather than presenting mocked tests as real Firefox verification.

See [LICENSE](LICENSE) for the retained MIT license and upstream copyright.
