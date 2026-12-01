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
// A narrow allowlist of Firefox's own management pages, not content-bearing
// about:reader, arbitrary extensions, local files, or other privileged URLs.
const managementPages = new Set(['about:debugging', 'about:addons', 'about:config', 'about:preferences',
  'about:support', 'about:profiles', 'about:processes', 'about:performance', 'about:memory', 'about:networking', 'about:keyboard'])
export const isManagementPage = url => managementPages.has(String(url ?? '').split(/[?#]/, 1)[0].toLowerCase())
export function matchesIdentity(tab, containerId, bookmarkUrl = tab.url) {
  return tab.cookieStoreId === containerId || (isManagementPage(tab.url) && isManagementPage(bookmarkUrl))
}
export function validBinding(workspace, tab, binding, nodes) {
  const url = nodes.get(binding?.bookmarkId)?.url
  return binding?.workspaceId === workspace.id && typeof url === 'string' &&
    matchesIdentity(tab, workspace.containerId, url) ? binding.bookmarkId : null
}
// Be conservative about automatic closure: Firefox can reject privileged,
// local-file and other non-web URLs when an extension tries to reopen them.
export const canAutoReopen = url => /^https?:\/\//i.test(url ?? '')
export function collapsedClosures(tabs, activeId, nodes) {
  return tabs.filter(t => t.bookmarkId && t.id !== activeId && !inSplitView(t) &&
    canAutoReopen(t.url) && canAutoReopen(nodes?.get(t.bookmarkId)?.url)).map(t => t.id)
}
export function matchingTab(tabs, bookmark, containerId) {
  return tabs.find(t => matchesIdentity(t, containerId, bookmark.url) && t.bookmarkId === bookmark.id) ??
    tabs.find(t => matchesIdentity(t, containerId, bookmark.url) && t.url === bookmark.url)
}
// Separate shelf roots from ordinary roots; each live tab is rendered exactly once.
export function projectTabs(tabs, { shelfVisible = true } = {}) {
  const byId = new Map(tabs.map(t => [t.id, t]))
  const children = new Map(), roots = [], attached = new Map()
  const hidden = new Set(tabs.filter(t=>!shelfVisible && t.bookmarkId && t.discarded && !t.active).map(t=>t.id))
  for (const tab of tabs) {
    // Protected pages can remain live after the shelf collapses. Keep them
    // reachable in the ordinary tab tree, while the active attachment stays on top.
    if (tab.bookmarkId && (shelfVisible || tab.active)) { attached.set(tab.bookmarkId, tab); continue }
    if (hidden.has(tab.id)) continue
    let parent = byId.get(tab.parentId)
    const seen = new Set([tab.id])
    while (parent && !seen.has(parent.id)) { seen.add(parent.id); parent = byId.get(parent.parentId) }
    if (parent || !byId.has(tab.parentId) || hidden.has(tab.parentId)) roots.push(tab)
    else {
      const list = children.get(tab.parentId) ?? []
      list.push(tab); children.set(tab.parentId, list)
    }
  }
  return { roots, children, attached }
}

// Firefox 149+ exposes splitViewId, -1 when there is no split.
export const inSplitView = tab => Number.isInteger(tab.splitViewId) && tab.splitViewId >= 0
export function domainOf(url) {
  try { const u=new URL(url); return ['http:','https:'].includes(u.protocol) ? u.hostname.toLowerCase().replace(/\.$/,'') : null } catch { return null }
}
// Use the original saved URL for bookmarks; preserve folder hierarchy and
// escape Markdown syntax and line breaks in arbitrary page titles.
export function markdownLinks(node) {
  const lines=[]
  const title=s=>String(s??'').replace(/[\r\n]+/g,' ').replace(/[\\\[\]*_`<>]/g,'\\$&')
  const walk=(n,depth)=>{
    if(!n || n.type==='separator')return
    const indent='  '.repeat(depth)
    if(n.url) {
      const url=String(n.url).replace(/[\s<>\\]/g,c=>encodeURIComponent(c))
      lines.push(`${indent}- [${title(n.title||n.url)}](<${url}>)`)
    } else {
      if(n.title)lines.push(`${indent}- **${title(n.title)}**`)
      for(const child of n.children??[])walk(child,depth+(n.title?1:0))
    }
  }
  walk(node,0);return lines.join('\n')
}

// Scope local favicon caches to both site origin and container identity.
export function faviconOrigin(url) {try{const u=new URL(url);return ['http:','https:'].includes(u.protocol)?u.origin:null}catch{return null}}
