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

## Rounded corners when hiding the native header

If Arcbery's top corners appear square and cover the rounded Firefox panel border, the extension's own radius may already be correct. Firefox draws a separate native browser surface (`#sidebar`) inside the outer panel (`#sidebar-box`). Hiding the header with CSS can leave that surface without the matching native corner radii.

Append this optional rule **after** any existing sidebar styles in your profile's `chrome/userChrome.css`, then restart Firefox:

```css
#sidebar-box[sidebarcommand$="-sidebar-action"] #sidebar {
  border-start-start-radius: var(--sidebar-box-start-start-radius, var(--border-radius-medium, 8px)) !important;
  border-start-end-radius: var(--sidebar-box-start-end-radius, var(--border-radius-medium, 8px)) !important;
}
```

This targets WebExtension sidebars, not the content area, and uses Firefox's own start-corner radius variables where available. To limit it to one extension, replace the suffix selector with that extension's exact `sidebarcommand` value from the Browser Toolbox. If your existing custom CSS removes rounding from the outer `#sidebar-box`, restore its native radius first. Temporarily showing the native sidebar header is another useful diagnostic.

Firefox's [sidebar stylesheet](https://github.com/mozilla-firefox/firefox/blob/main/browser/themes/shared/sidebar.css) applies matching radii to the native browser for certain headerless panels. A WebExtension cannot apply that chrome-side rule itself. This workaround is source-informed but not verified in a running Firefox profile; remove it if it causes problems.

## Troubleshooting and reversal

Arcbery paints its own startup background immediately. A remaining flash may be from Firefox's outer sidebar host; the exact host selectors/theme colors depend on the browser version. There is no universal verified host fix here.

If controls or resizing break, remove these rules or disable the custom-stylesheets preference and restart. Native Firefox/macOS behavior of these CSS snippets has not been comprehensively tested.
