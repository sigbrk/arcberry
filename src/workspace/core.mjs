// Workspace persistence and projection helpers. No Firefox or UI dependencies.
export const DEFAULT_CONTAINER = 'firefox-default'
export const WINDOW_KEY = 'workspace.id.v1'
export const TAB_KEY = 'workspace.bookmark.v1'
export const TREE_KEY = 'workspace.tree.v1'
export const STORAGE_KEY = 'workspace.registry.v1'
export const untitledWorkspaceNumber = name => {
  const match = /^Untitled workspace ([1-9]\d*)$/i.exec(name ?? '')
  const number = match ? Number(match[1]) : 0
  return Number.isSafeInteger(number) ? number : 0
}
export const isBlank = url => ['about:blank', 'about:newtab', 'about:home', ''].includes(url ?? '')
export const isManagedWindow = win => win?.type === 'normal' && !win.incognito && Number.isInteger(win.id)
export function flattenBookmarks(root) {
  const nodes = new Map()
  const walk = node => { if (!node) return; nodes.set(node.id, node); node.children?.forEach(walk) }
  walk(root)
  return nodes
}
export function validBinding(workspace, tab, binding, nodes) {
  return binding?.workspaceId === workspace.id && tab.cookieStoreId === workspace.containerId &&
    typeof nodes.get(binding.bookmarkId)?.url === 'string' ? binding.bookmarkId : null
}
// Be conservative about automatic closure: Firefox can reject privileged,
// local-file and other non-web URLs when an extension tries to reopen them.
export const canAutoReopen = url => /^https?:\/\//i.test(url ?? '')
export function collapsedClosures(tabs, activeId, nodes) {
  return tabs.filter(t => t.bookmarkId && t.id !== activeId &&
    canAutoReopen(t.url) && canAutoReopen(nodes?.get(t.bookmarkId)?.url)).map(t => t.id)
}
export function matchingTab(tabs, bookmark, containerId) {
  return tabs.find(t => t.cookieStoreId === containerId && t.bookmarkId === bookmark.id) ??
    tabs.find(t => t.cookieStoreId === containerId && t.url === bookmark.url)
}
// Separate shelf roots from ordinary roots; each live tab is rendered exactly once.
export function projectTabs(tabs, { shelfVisible = true } = {}) {
  const byId = new Map(tabs.map(t => [t.id, t]))
  const children = new Map(), roots = [], attached = new Map()
  for (const tab of tabs) {
    // Protected pages can remain live after the shelf collapses. Keep them
    // reachable in the ordinary tab tree, while the active attachment stays on top.
    if (tab.bookmarkId && (shelfVisible || tab.active)) { attached.set(tab.bookmarkId, tab); continue }
    let parent = byId.get(tab.parentId)
    const seen = new Set([tab.id])
    while (parent && !seen.has(parent.id)) { seen.add(parent.id); parent = byId.get(parent.parentId) }
    if (parent || !byId.has(tab.parentId)) roots.push(tab)
    else {
      const list = children.get(tab.parentId) ?? []
      list.push(tab); children.set(tab.parentId, list)
    }
  }
  return { roots, children, attached }
}
