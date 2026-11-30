// Workspace persistence and projection helpers. No Firefox or UI dependencies.
export const DEFAULT_CONTAINER = 'firefox-default'
export const WINDOW_KEY = 'workspace.id.v1'
export const TAB_KEY = 'workspace.bookmark.v1'
export const TREE_KEY = 'workspace.tree.v1'
export const STORAGE_KEY = 'workspace.registry.v1'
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
export function collapsedClosures(tabs, activeId) {
  return tabs.filter(t => t.bookmarkId && t.id !== activeId).map(t => t.id)
}
export function matchingTab(tabs, bookmark, containerId) {
  return tabs.find(t => t.cookieStoreId === containerId && t.bookmarkId === bookmark.id) ??
    tabs.find(t => t.cookieStoreId === containerId && t.url === bookmark.url)
}
// Separate shelf roots from ordinary roots; each live tab is rendered exactly once.
export function projectTabs(tabs) {
  const byId = new Map(tabs.map(t => [t.id, t]))
  const children = new Map(), roots = [], attached = new Map()
  for (const tab of tabs) {
    if (tab.bookmarkId) { attached.set(tab.bookmarkId, tab); continue }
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
