# Arcbery changelog

This records the standalone Arcbery development releases. For current behavior, use the [user guide](WORKSPACES.md). Older implementation notes may describe behavior superseded by later versions.

## v0.59

- Let other Firefox extensions request the focused workspace's selected live tab IDs through the read-only [selection API](WORKSPACES.md#selection-api). Firefox's native highlights and the active tab stay unchanged.

## v0.58

- Group multiple selected tabs or bookmarks inside their deepest common containing folder instead of moving them to the bookmark shelf root. Temporary live bookmark children inherit their saved ancestor's containing folder. Preserve explicit destinations, single-branch saving and undo/redo.

## v0.57

- Explicitly focus the sidebar list when selecting a range or individual tabs with modifiers, preserving keyboard focus across redraws for the batch-close command. Do not steal focus on background redraws.
- Add a range-close focus regression test and clarify the required native Cmd+W remapping.

## v0.56

- Click the container mismatch warning to cycle through affected tabs and bring each into view. Right-click to choose an affected tab by title and actual identity, or open the separate repair confirmation.
- Reveal hidden descendants and offscreen virtualized rows without changing disclosure states or repairing identities automatically.

## v0.55

- Avoid synchronous session reads and tree reconciliation writes during sidebar-order navigation. Use live native tab state and the last reconciled tree metadata, updating the navigation cache after successful edits.
- Defer initial session discovery for correctly assigned native child tabs without a possible automatic routing destination. Skip unnecessary bookmark-binding reads when no domain rule matches.
- Add regression tests for clicking and navigating temporary bookmark children while their session reads are blocked.

## v0.54

- Keep the clicked bookmark folder or tab-tree parent in place during expansion and collapse, including virtualized lists. Do not auto-scroll to an unchanged active tab when disclosure pushes it out of view.

## v0.53

- Defer numbering new untitled workspaces until browsing is started or real content is retained. Opening, closing and restoring through provisional picker windows no longer advances the counter; explicit custom names do not consume a number. Preserve previously assigned numbers.

## v0.52

- Default macOS sidebar-order navigation to Control+K (previous) and Control+J (next), without changing defaults on other platforms or forcing existing custom mappings.
- Document recommended macOS shortcuts and conflicting native Firefox commands to release first.

## v0.51

- Inline tab, bookmark, folder and workspace renaming supports native caret placement and text selection while retaining initial select-all. Editing temporarily disables row dragging.

## v0.50

- Enforce the receiving workspace's container for newly created web tabs, including external links, delayed URLs and incorrect named containers. Preserve the original if replacement fails. Correction happens after creation, not before network requests.

## v0.49

- Moving an intermediate tab carries the full live descendant tree, including folded children. Manual workspace transfers preserve branch structure; automatic domain routing stays single-tab.

## v0.48

- Ordinary and batch closure close explicitly selected tabs; surviving children attach to the nearest surviving parent. Separate Close tab branch action closes a whole subtree.

## v0.47

- Assignable selection-aware close/unload shortcut. Close selected live tabs; unload eligible descendants of selected bookmark folders without deleting bookmarks.

## v0.46

- Plain-text Copy URL for tabs and saved bookmarks; reordered single-tab context menu.

## v0.45

- Bookmark toggle detaches temporary bookmark children as ordinary live branches, without creating implicit folders. Explicit saving still persists native trees.

## v0.44

- Improved Shift-click range selection, inline workspace header renaming and workspace menu order.

## v0.43

- Paint the sidebar document background before initialization to reduce white flashes.

## v0.42

- Prioritize interactive commands over queued maintenance; coalesce loading events and reject stale background observations.

## v0.41

- Reclaim unused title space; assignable next/previous navigation in visible sidebar tree order.

## v0.40

- Preserve imported names, with numerical suffixes for workspace name collisions.
- Add redo, optional fixed workspace header, adjustable row spacing, indentation-aware highlights and bookmark-divider centering on expansion.
- Add direct new-tab command in the assigned workspace container.

## v0.39

- New-window picker shows saved workspaces first, with counts, normal scrolling and focus refresh.

## v0.38

- Accept equivalent normalized bookmark URLs during import verification; show detailed recovery errors.

## v0.37

- Zen converter uses known space identity for pinned and open tabs, overriding stale per-tab container IDs and reporting remaps.

## v0.32–v0.36

- Firefox-inspired current-tab pills and differentiated selected-folder highlights; stable, shared icon alignment and tree geometry.

## v0.20–v0.31

- Native bookmark tree persistence and repair, temporary live children, mixed selection, bidirectional drag-and-drop, inline editing, folder colors, protection, consolidation, bulk link import, virtualization, checksummed backups and recovery journals.

## Earlier development

- Window-based persistent workspaces, native bookmark attachments, lazy restoration, container identities, tab trees, unloading and local Zen conversion.

[Complete historical Arcbery development notes](https://github.com/KRIEGER-04/arcberry/blob/64440bd0f2a370d51ae6f2bc1fcf6f9690b14678/WORKSPACES.md) and [retained upstream changelog](https://github.com/KRIEGER-04/arcberry/blob/64440bd0f2a370d51ae6f2bc1fcf6f9690b14678/CHANGELOG.md) remain available at the pre-documentation-cleanup commit. They are archival, not current installation instructions.
