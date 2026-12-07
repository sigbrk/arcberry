# Optional Firefox chrome customization

Arcbery is a WebExtension, not a Firefox fork. It cannot hide Firefox's native toolbar or sidebar host by itself. The following profile customizations are optional, unsupported by the WebExtension API and may change with Firefox updates. Test them in a disposable profile and retain a way to access native tabs.

## Disable native vertical tabs

Set `sidebar.verticalTabs` to `false` in about:config to remove the collapsed native vertical tab strip. If you want to hide horizontal tabs as well, use userChrome.css below.

## Enable userChrome.css

1. Enable `toolkit.legacyUserProfileCustomizations.stylesheets` in about:config.
2. Open about:support → Profile Folder.
3. Create a `chrome` folder and a `userChrome.css` file inside it. Append to any existing file; do not overwrite unrelated customizations.
4. Restart Firefox after edits.

Use the bundled [horizontal-tab snippet](../workspace/userChrome.css):

```css
#TabsToolbar > .toolbar-items {
  visibility: collapse !important;
}
#TabsToolbar {
  min-height: 0 !important;
}
```

This hides horizontal tab items while attempting to preserve window controls. It is profile-wide, even when Arcbery is hidden.

## Hide the native sidebar header

Arcbery now has an optional fixed workspace header of its own. If you want to remove Firefox's redundant host header, try the applicable selector for your Firefox version:

```css
#sidebar-panel-header {
  display: none !important;
}
/* Older sidebar implementations */
#sidebar-header {
  display: none !important;
}
```

This affects other sidebars too and may hide native close controls. Keep Arcbery's toolbar toggle or a working shortcut. If a collapsed native icon rail remains, disable native vertical tabs first; styling the host rail directly may break other Firefox sidebar controls.

## Troubleshooting and reversal

Arcbery paints its own startup background immediately. A remaining flash may be from Firefox's outer sidebar host; the exact host selectors/theme colors depend on the browser version. There is no universal verified host fix here.

If controls or resizing break, remove these rules or disable the custom-stylesheets preference and restart. Native Firefox/macOS behavior of these CSS snippets has not been comprehensively tested.
