# Arcbery privacy

This describes the maintained standalone Arcbery extension, not the retained upstream reference code.

## Local data

While the sidebar is open, other installed extensions can request the selected tab IDs for the focused, non-private Firefox window from a background page or popup. This local, read-only API returns the protocol version and tab IDs only. It sends no titles, URLs, bookmark IDs or workspace details. Extensions with their own tab access may associate those IDs with browsing activity.

Arcbery uses Firefox's native tab, bookmark, contextual identity and session APIs. It stores workspace identities, names, URLs, titles, tree relationships, bookmark associations, appearance/settings, cached site icons and recovery metadata locally. Saved bookmark trees are native Firefox bookmarks. The extension does not implement telemetry, advertising, remote synchronization or an external favicon lookup service. It uses site icons supplied by Firefox rather than querying a third-party favicon provider. The preview manifest declares no required data collection.

Firefox's own features, such as bookmark synchronization, downloads, network requests and site storage, are governed by the browser's settings and the relevant services; they are not disabled by Arcbery.

## Permissions

- Tabs and sessions: display, organize, activate, discard, close and restore tabs/windows, and preserve workspace metadata.
- Bookmarks: save and manage native workspace bookmark trees.
- Menus: show the native Open Link in Workspace submenu for links; use the selected link URL only when the user chooses a destination. No webpage access or injected scripts are required.
- Cookies and contextual identities: container-aware tab creation and identity management through Firefox.
- Storage/unlimitedStorage: local registry, snapshots, settings and recovery records.
- Alarms and downloads: scheduled local backup files and user-requested exports.
- Clipboard write: copy URLs, Markdown links and requested diagnostics.
- Optional webNavigation: user-enabled navigation diagnostics.

Arcbery does not request network interception permissions. Correcting the container after a native tab is created cannot guarantee that Firefox's first request used the intended identity. Containers are not independent Firefox profiles.

## Backups and migration

Backup and recovery JSON, automatic downloads, and converted Zen sessions may contain private browsing URLs, workspace/container names and titles. They are not encrypted. Portable backups do not include login cookies, passwords or full browsing history. Automatic backups can be disabled in Backup / import. Store exports securely and delete them manually when no longer needed.

The Zen migration and anonymization tools operate locally, without network access or source-profile writes. Share only reviewed, sanitized diagnostics or synthetic samples. Never post original sessions or migration backups in issue reports.

## Questions

Use the [project issue tracker](https://github.com/KRIEGER-04/arcberry/issues) for general questions without private information. See [SECURITY.md](SECURITY.md) for vulnerability reporting.
