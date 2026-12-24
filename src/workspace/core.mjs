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
export const isBlank = url => url == null || url === '' || /^about:(?:blank|newtab|home)(?:[?#]|$)/i.test(url)
// Bookmark targets are not the same as "empty workspace" detection. A
// missing API field is not evidence that a page is blank. Never derive an
// address from a title, and never prefer a blank pending navigation over a
// real committed URL. Firefox error pages can carry the actual target URL.
export function bookmarkUrlKind(value, setupUrl) {
  if (typeof value !== 'string' || !value.trim()) return 'missing'
  if (isBlank(value) || value === setupUrl) return 'blank'
  if (/^about:(?:neterror|certerror|blocked|httpsonlyerror)(?:[?#]|$)/i.test(value)) return 'error-page'
  try {
    const u = new URL(value)
    if (['http:', 'https:'].includes(u.protocol)) return u.hostname ? 'web' : 'invalid'
    return 'other'
  } catch { return 'invalid' }
}
// Arcbery can reliably reopen HTTP(S) bookmarks through Firefox's tab API.
// Native/legacy bookmarks may contain other schemes and are not migrated.
export const canSaveBookmarkUrl = url => bookmarkUrlKind(url) === 'web'
export function titleLooksLikeAddress(title) {
  return typeof title === 'string' && /^(?:https?:\/\/|(?:[a-z0-9-]+\.)+[a-z0-9-]+(?:[/:?#]|$))/i.test(title.trim())
}
export function bookmarkTarget(tab, setupUrl) {
  const current = bookmarkUrlKind(tab.url, setupUrl)
  const pending = bookmarkUrlKind(tab.pendingUrl, setupUrl)
  if (current === 'web') return { kind:'page', url:tab.url, source:'current' }
  if (current === 'other') return { kind:'restricted', reason:'non-web-url' }
  if (current === 'error-page') {
    // Only extract the explicit target field from recognized Firefox error
    // pages. Do not use an arbitrary URL query parameter on ordinary sites.
    const params = new URL(tab.url).searchParams
    const url = params.get('u') || params.get('url')
    if (bookmarkUrlKind(url, setupUrl) === 'web') return { kind:'page', url, source:'error-target' }
  }
  if (pending === 'web') return { kind:'page', url:tab.pendingUrl, source:'pending' }
  if (pending === 'other') return { kind:'restricted', reason:'non-web-url' }
  const loading = tab.status === 'loading' || tab.loading === true
  const nativeTitle = String(tab.nativeTitle ?? tab.title ?? '').trim()
  const suspiciousBlank = tab.url === 'about:blank' && nativeTitle && !/^(?:about:blank|new tab|blank page)$/i.test(nativeTitle)
  const uncertain = loading || tab.discarded || suspiciousBlank || titleLooksLikeAddress(nativeTitle) || (pending !== 'missing' && pending !== 'blank')
  if (current === 'blank' && !uncertain) return { kind:'blank' }
  return { kind:'unresolved', reason:loading ? 'loading' : current === 'error-page' ? 'error-target-missing' : 'address-unavailable' }
}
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
// Warning-only exemptions. These pages need not use the workspace's cookie
// store, but that does not make them eligible for cross-container bindings
// or safe to recreate. Web-backed about: pages remain subject to warnings.
const webBackedAboutPages = new Set(['about:reader', 'about:neterror', 'about:certerror',
  'about:blocked', 'about:httpsonlyerror', 'about:tabcrashed', 'about:framecrashed', 'about:srcdoc'])
const identityWarningExempt = url => {
  const address = String(url ?? '')
  return /^(file|chrome|resource|moz-extension):/i.test(address) ||
    (/^about:/i.test(address) && !webBackedAboutPages.has(address.split(/[?#]/, 1)[0].toLowerCase()))
}
export function hasIdentityMismatchWarning(tab, containerId) {
  if (tab.cookieStoreId === containerId) return false
  return !identityWarningExempt(tab.url) || (!!tab.pendingUrl && !identityWarningExempt(tab.pendingUrl))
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

// Traverse the displayed live tree, including folded and offscreen descendants.
export function liveTabBranch(tabs, tabId, shelfVisible=true) {
  const tab=tabs.find(t=>t.id===tabId)
  if(!tab)return null
  const {children}=projectTabs(tabs,{shelfVisible})
  const branch=[],seen=new Set(),pending=[tab]
  while(pending.length){
    const t=pending.pop()
    if(seen.has(t.id))continue
    seen.add(t.id);branch.push(t)
    for(const child of [...(children.get(t.id)??[])].reverse())pending.push(child)
  }
  // A live bookmark is represented by its saved row, not its native opener.
  const parentId=children.get(tab.parentId)?.some(t=>t.id===tabId)?tab.parentId:null
  return {branch,parentId}
}

// A globally selected branch can claim selection shortcuts even if Firefox
// never transferred native focus to the sidebar. Require the exact selected
// active root at both keypress and dispatch; ordinary stale selections cannot.
export function branchShortcutApplies(rootId,keypressTabId,selected,tabs) {
  return Number.isInteger(rootId)&&rootId===keypressTabId&&selected.has('t:'+rootId)&&tabs.some(t=>t.id===rootId&&t.active)
}
export function flattenTabBranch(tabs, tabId, shelfVisible=true) {
  const plan=liveTabBranch(tabs,tabId,shelfVisible)
  return plan?.branch.length>1?plan:null
}

// A saved row can gain or lose its native tab while a pointer gesture
// holds the rendered rows in place. Resolve either rendered key to the
// current logical row, using the saved ID rather than its URL.
export function selectionRowKeyResolver(tabs, previousBookmarks=new Map()) {
  const byId=new Set(tabs.map(t=>t.id)), attached=new Map(tabs.filter(t=>t.bookmarkId).map(t=>[t.bookmarkId,t.id]))
  return key=>{
    if(!key)return key
    if(key.startsWith('t:')&&byId.has(Number(key.slice(2))))return key
    const bid=key.startsWith('b:')?key.slice(2):previousBookmarks.get(key)
    return bid?(attached.has(bid)?'t:'+attached.get(bid):'b:'+bid):key
  }
}
// Shift-clicking an unopened page has the same implicit active-tab anchor
// as clicking a live tab. Folder headers still establish their own anchor.
export function sidebarSelectionRange(tabs,root,order,anchor,key) {
  const active=tabs.find(t=>t.active),current=active?'t:'+active.id:null
  const page=key.startsWith('t:')||!!flattenBookmarks(root).get(key.slice(2))?.url
  const start=anchor!==null&&order.includes(anchor)?anchor:page&&order.includes(current)?current:key
  const a=order.indexOf(start),b=order.indexOf(key)
  return {anchor:start,keys:a>=0&&b>=0?order.slice(Math.min(a,b),Math.max(a,b)+1):[]}
}
// Explicit saved leaves take priority over ordinary tabs in a mixed range.
// Do not filter by the last rendered order: an attachment or disclosure
// can change after the selection is made. A selected folder is not a leaf.
export function bookmarkToggleSelection(tabs,root,keys,order=[]) {
  const selected=new Set(keys),nodes=flattenBookmarks(root),byTab=new Map(tabs.map(t=>[t.id,t]))
  const bookmarkIds=[...new Set([...selected].map(k=>k.startsWith('b:')?k.slice(2):byTab.get(Number(k.slice(2)))?.bookmarkId).filter(id=>nodes.get(id)?.url))]
  if(bookmarkIds.length)return {bookmarkIds}
  const tabIds=[...new Set([...order,...selected])].filter(k=>selected.has(k)&&k.startsWith('t:')).map(k=>Number(k.slice(2))).filter(id=>byTab.has(id)&&!byTab.get(id).bookmarkId)
  return {tabIds}
}
// Retain an explicit mouse selection when Firefox fails to transfer native
// focus to the sidebar. Never claim a shortcut from a different active tab.
export function bookmarkSelectionClaimApplies(owner,keypressTabId,tabs) {
  return Number.isInteger(owner)&&owner===keypressTabId&&tabs.some(t=>t.id===owner&&t.active)
}

// Capture a drag's complete selection before native pointer/focus events can
// change it. Bookmark IDs are the stable identity of both live and unloaded
// saved rows; an attachment can appear or disappear during the gesture.
export function captureDragSelection(tabs, selected, sourceKey, sourceBookmarkId=null) {
  const byId=new Map(tabs.map(t=>[t.id,t]))
  const stable=key=>{
    const bid=key.startsWith('t:')?byId.get(Number(key.slice(2)))?.bookmarkId:null
    return bid?'b:'+bid:key
  }
  const source=sourceBookmarkId?'b:'+sourceBookmarkId:stable(sourceKey)
  const keys=[...new Set([...selected].map(stable))]
  return {source,keys:keys.includes(source)?keys:[source]}
}
export function resolveDragSelection(tabs, snapshot) {
  const attached=new Map(tabs.filter(t=>t.bookmarkId).map(t=>[t.bookmarkId,t.id]))
  const resolve=key=>key.startsWith('b:')&&attached.has(key.slice(2))?'t:'+attached.get(key.slice(2)):key
  const keys=[...new Set(snapshot.keys.map(resolve))]
  return {sourceKey:resolve(snapshot.source),keys,tabIds:keys.filter(k=>k.startsWith('t:')).map(k=>Number(k.slice(2))),bookmarkIds:keys.filter(k=>k.startsWith('b:')).map(k=>k.slice(2))}
}

// Count the whole live subtree using the same child map as the sidebar.
// Only collapsed branches need a count; nested collapsed branches still
// contribute all their descendants. The root itself is never counted.
export function collapsedTabDescendantCount(tab, children) {
  if(!tab?.folded)return 0
  const seen=new Set([tab.id]), pending=[...(children.get(tab.id)??[])]
  while(pending.length){
    const child=pending.pop()
    if(seen.has(child.id))continue
    seen.add(child.id)
    for(const descendant of children.get(child.id)??[])pending.push(descendant)
  }
  return seen.size-1
}

// Single logical row projection for both the sidebar and keyboard navigation.
// Includes offscreen rows, but not hidden descendants or unopened bookmarks in
// the tab traversal. The caller owns the transient collapsed-folder peek map.
export function projectSidebarRows(tabs, root, { shelfVisible=true, expanded=[], peekFolders=new Map() }={}) {
  const projection=projectTabs(tabs,{shelfVisible}),active=tabs.find(t=>t.active)
  const nodeIndex=flattenBookmarks(root),expandedSet=new Set(expanded),tabById=new Map(tabs.map(t=>[t.id,t]))
  const bookmarkParents=new Map();for(const n of nodeIndex.values())for(const c of n.children??[])bookmarkParents.set(c.id,n.id)
  const ancestry=t=>{const seen=new Set();while(t&&!seen.has(t.id)){seen.add(t.id);if(projection.attached.get(t.bookmarkId)?.id===t.id){const folders=new Set();let p=bookmarkParents.get(t.bookmarkId);while(p&&!folders.has(p)){folders.add(p);p=bookmarkParents.get(p)}return folders}t=tabById.get(t.parentId)}return new Set()}
  const activeFolderIds=ancestry(active),activeTabAncestors=new Set();let ancestor=active
  while(ancestor&&!activeTabAncestors.has(ancestor.id)){activeTabAncestors.add(ancestor.id);if(ancestor.bookmarkId&&projection.attached.has(ancestor.bookmarkId))break;ancestor=tabById.get(ancestor.parentId)}
  for(const [fid,tid] of peekFolders)if(expandedSet.has(fid)||!ancestry(tabById.get(tid)).has(fid))peekFolders.delete(fid)
  const peekFor=b=>{if(expandedSet.has(b.id))return null;if(active&&activeFolderIds.has(b.id))peekFolders.set(b.id,active.id);return tabById.get(peekFolders.get(b.id))??null}
  const visibleBookmark=b=>b.type!=='separator'
  const bookmarkRows=[],tabRows=[]
  const tabRow=(tab,path,children=[],peek=false,inBookmarks=false)=>({kind:'tab',tab,tabId:tab.id,path,children,peek,inBookmarks})
  const bookmarkRow=(bookmark,path,leafOnly=false,peek=null)=>({kind:'bookmark',bookmark,tabId:projection.attached.get(bookmark.id)?.id,path,leafOnly,peek})
  function collectTab(t,path,rows,seen=new Set(),inBookmarks=false){
    if(seen.has(t.id))return;seen.add(t.id)
    const children=(projection.children.get(t.id)??[]).filter(child=>!seen.has(child.id))
    const reveal=!!(t.folded&&active&&active.id!==t.id&&activeTabAncestors.has(t.id)&&!active.bookmarkId)
    rows.push(tabRow(t,path,children,reveal,inBookmarks))
    if(!t.folded)children.forEach((child,i)=>collectTab(child,[...path,i<children.length-1],rows,seen,inBookmarks))
    else if(reveal&&!seen.has(active.id)){seen.add(active.id);rows.push(tabRow(active,[...path,false],[],false,inBookmarks))}
  }
  function collectBookmark(b,path,rows){
    const t=projection.attached.get(b.id),peek=!b.url?peekFor(b):null
    rows.push(bookmarkRow(b,path,false,peek))
    if(!b.url&&expandedSet.has(b.id)){
      const children=(b.children??[]).filter(visibleBookmark)
      children.forEach((child,i)=>collectBookmark(child,[...path,i<children.length-1],rows))
    }else if(peek){
      const saved=peek.bookmarkId&&nodeIndex.get(peek.bookmarkId),p=[...path,false]
      rows.push(saved?bookmarkRow(saved,p,true):tabRow(peek,p,[],false,true))
    }else if(t&&!t.folded){const children=projection.children.get(t.id)??[];children.forEach((child,i)=>collectTab(child,[...path,i<children.length-1],rows,new Set(),true))}
    else if(t?.folded&&active&&active.id!==t.id&&activeTabAncestors.has(t.id)&&!active.bookmarkId)rows.push(tabRow(active,[...path,false],[],false,true))
  }
  if(shelfVisible)for(const b of (root?.children??[]).filter(visibleBookmark))collectBookmark(b,[],bookmarkRows)
  if(!shelfVisible&&active?.bookmarkId)collectTab(active,[],tabRows)
  for(const t of projection.roots)collectTab(t,[],tabRows)
  const tabOrder=[...new Set([...bookmarkRows,...tabRows].map(r=>r.tabId).filter(Number.isInteger))]
  return {projection,active,nodeIndex,expandedSet,tabById,bookmarkParents,activeFolderIds,activeTabAncestors,visibleBookmark,bookmarkRows,tabRows,tabOrder}
}

// Prefer preceding siblings, then following siblings. Once a group is
// exhausted, return to the active tab's MRU outside that group before using
// its surviving parent. Saved tabs use their containing folder's order,
// even when the shelf or folder is collapsed; never wake an unloaded sibling.
export function siblingCloseTargets(tabs,root,{excluding=[],activeId=null,history=[]}={}) {
  const excluded=new Set(excluding),byId=new Map(tabs.map(t=>[t.id,t])),parents=new Map(),positions=new Map()
  for(const node of flattenBookmarks(root).values())for(const [i,child] of (node.children??[]).entries()){parents.set(child.id,node.id);positions.set(child.id,i)}
  const groups=new Map(),eligible=t=>!t.pinned&&!inSplitView(t)
  const available=t=>eligible(t)&&!excluded.has(t.id)&&!(t.bookmarkId&&t.discarded)
  for(const t of tabs){
    if(!eligible(t))continue
    const folder=t.bookmarkId?parents.get(t.bookmarkId):null
    const key=folder&&folder!==root?.id?'b:'+folder:!folder&&(byId.has(t.parentId)||excluded.has(t.parentId))?'t:'+t.parentId:null
    if(!key)continue
    const list=groups.get(key)??[];list.push(t);groups.set(key,list)
  }
  for(const [key,list] of groups)list.sort((a,b)=>key.startsWith('b:')?(positions.get(a.bookmarkId)??0)-(positions.get(b.bookmarkId)??0):a.index-b.index)
  const result=new Map()
  for(const [key,list] of groups){
    let previous=null;const following=new Array(list.length);let next=null
    for(let i=list.length-1;i>=0;i--){following[i]=next;if(available(list[i]))next=list[i].id}
    for(let i=0;i<list.length;i++){
      const t=list[i],parent=byId.get(t.parentId)
      const prior=t.id===activeId&&previous==null&&following[i]==null
        ?recentCloseTarget(tabs.filter(eligible),history,t.id,[...excluded,...list.map(s=>s.id)]):null
      const target=previous??following[i]??prior??(key.startsWith('t:')&&parent&&available(parent)?parent.id:null)
      if(target!=null&&target!==t.id)result.set(t.id,target)
      if(available(t))previous=t.id
    }
  }
  return result
}

// Choose a neighboring live row, preferring above, then below, and skipping
// the entire closing selection. Never wrap to the opposite end of the list.
export function adjacentCloseTargets(order, excluding=[]) {
  const excluded=new Set(excluding), result=new Map(), following=new Map()
  let next=null
  for(let i=order.length-1;i>=0;i--){
    following.set(order[i],next)
    if(!excluded.has(order[i]))next=order[i]
  }
  let previous=null
  for(const id of order){
    const target=previous??following.get(id)
    if(target!=null)result.set(id,target)
    if(!excluded.has(id))previous=id
  }
  return result
}

// Use only observed activations: a newly opened background tab can have
// a native access timestamp even though the user has never selected it.
// With no known history (e.g. after restart), prefer a neighboring row.
export function recentCloseTarget(tabs, history, closingId, excluding=[]) {
  const excluded=new Set([...excluding,closingId])
  const candidates=new Set(tabs.filter(t=>!excluded.has(t.id)).map(t=>t.id))
  return history.find(id=>candidates.has(id))??null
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
      for(const child of n.children??[])walk(child,depth+1)
    } else {
      if(n.title)lines.push(`${indent}- **${title(n.title)}**`)
      for(const child of n.children??[])walk(child,depth+(n.title?1:0))
    }
  }
  walk(node,0);return lines.join('\n')
}

// Scope local favicon caches to both site origin and container identity.
export function faviconOrigin(url) {try{const u=new URL(url);return ['http:','https:'].includes(u.protocol)?u.origin:null}catch{return null}}

// Profile-wide appearance preferences, shared by the renderer and persistence.
export const appearanceDefaults = Object.freeze({fontSize:15,rowHeight:36,rowSpacing:3,indent:17,folderColor:'default',treeLines:true,showHeader:true})
export function normalizeAppearance(value={}) {
  const number=(key,min,max)=>Number.isInteger(value?.[key])&&value[key]>=min&&value[key]<=max?value[key]:appearanceDefaults[key]
  const fontSize=number('fontSize',12,22)
  return {fontSize,rowHeight:Math.max(fontSize+12,number('rowHeight',28,52)),indent:number('indent',10,30),rowSpacing:number('rowSpacing',0,8),showHeader:value?.showHeader!==false,
    folderColor:/^#[0-9a-f]{6}$/i.test(value?.folderColor??'')?value.folderColor:'default',treeLines:value?.treeLines!==false}
}
// Paste one URL per line or Markdown links/bullets. Reject unexpected text
// instead of silently dropping it. No network lookup or tab creation.
export function parseLinkImport(text) {
  if(typeof text!=='string'||text.length>2*1024*1024)throw Error('Paste at most 2 MB of links.')
  const result=[], invalid=[]
  for(const [i,raw] of text.split(/\r?\n/).entries()) {
    const line=raw.trim().replace(/^(?:[-*+]\s+|\d+[.)]\s+)/,'').trim();if(!line)continue
    const md=/^\[((?:\\.|[^\]\\])*)\]\((?:<([^>]+)>|(.+))\)$/.exec(line)
    const url=(md?(md[2]??md[3]):line.replace(/^<(.+)>$/,'$1')).trim()
    let parsed;try{parsed=new URL(url)}catch{}
    if(!parsed||!['http:','https:'].includes(parsed.protocol)||/\s|[\u0000-\u001f]/.test(url)){invalid.push(i+1);continue}
    result.push({url,title:md?md[1].replace(/\\(.)/g,'$1')||url:url})
    if(result.length>20000)throw Error('Paste at most 20,000 links at once.')
  }
  if(invalid.length)throw Error(`Invalid HTTP(S) link on line(s) ${invalid.slice(0,10).join(', ')}${invalid.length>10?'…':''}. No bookmarks added.`)
  if(!result.length)throw Error('Paste at least one link.')
  return result
}

export function tabDescendants(tabs, seeds) {
  const children=new Map(), selected=new Set(seeds), pending=[...selected]
  for(const t of tabs){const list=children.get(t.parentId)??[];list.push(t.id);children.set(t.parentId,list)}
  while(pending.length){for(const child of children.get(pending.pop())??[])if(!selected.has(child)){selected.add(child);pending.push(child)}}
  return selected
}

// Higher-contrast presets. Interpret earlier stock presets consistently; custom
// colors that don't match a legacy preset remain untouched.
export const folderColors = Object.freeze([
  ['Default','default'],['Blue','#3989f5'],['Amber','#f6a823'],['Green','#24b96a'],
  ['Purple','#a36af5'],['Rose','#f05381'],['Gray','#929ba9'],['Cyan','#00b9cb'],['Red','#f04d4d']
])
const legacyFolderColors = {'#8da7d1':'#3989f5','#d8ab62':'#f6a823','#79bd98':'#24b96a','#b99be0':'#a36af5','#cf8c9a':'#f05381','#a0a0a0':'#929ba9'}
export const displayFolderColor = color => legacyFolderColors[color?.toLowerCase()]??color

// One user-facing save policy. Count independent selected roots, not raw
// selected rows: selecting a parent and its descendants is one branch.
// Native folders cover attached tabs as well as unopened bookmarks.
// Snapshot the exact live forest that the sidebar is about to save. Includes
// folded descendants and the live attachments of selected native folders.
// A direct pin of an ordinary child already displayed under a live bookmark
// should attach it to that bookmark's branch, not move it to the shelf root.
// Include only the path to the nearest saved ancestor, not unrelated siblings.
export function bookmarkAttachmentPath(tabs, {tabIds=[],bookmarkIds=[]}={}) {
  const ids=[...new Set(tabIds)]
  if(ids.length!==1||bookmarkIds.length)return []
  const byId=new Map(tabs.map(t=>[t.id,t])),selected=byId.get(ids[0])
  if(!selected||selected.bookmarkId)return []
  const seen=new Set(ids),path=[];let p=byId.get(selected.parentId)
  while(p&&!seen.has(p.id)){
    path.push(p.id);seen.add(p.id)
    if(p.bookmarkId)return path
    p=byId.get(p.parentId)
  }
  return []
}
export function bookmarkSaveIntent(tabs, root, {tabIds=[],bookmarkIds=[]}={}) {
  const nodes=flattenBookmarks(root), selectedBookmarks=new Set()
  for(const id of bookmarkIds)for(const bid of flattenBookmarks(nodes.get(id)).keys())selectedBookmarks.add(bid)
  const ids=tabDescendants(tabs,[...tabIds,...tabs.filter(t=>selectedBookmarks.has(t.bookmarkId)).map(t=>t.id)])
  for(const id of bookmarkAttachmentPath(tabs,{tabIds,bookmarkIds}))ids.add(id)
  return tabs.filter(t=>ids.has(t.id)).map(t=>({id:t.id,parentId:t.parentId??null,bookmarkId:t.bookmarkId??null})).sort((a,b)=>a.id-b.id)
}
export function bookmarkSaveMode(tabs, root, {tabIds=[],bookmarkIds=[]}={}) {
  const byTab=new Map(tabs.map(t=>[t.id,t])), nodes=flattenBookmarks(root), parents=new Map()
  for(const node of nodes.values())for(const child of node.children??[])parents.set(child.id,node.id)
  const tabByBookmark=new Map(tabs.filter(t=>t.bookmarkId).map(t=>[t.bookmarkId,t.id]))
  const tabKey=id=>`t:${id}`, bookmarkKey=id=>`b:${id}`
  const keyForBookmark=id=>tabByBookmark.has(id)?tabKey(tabByBookmark.get(id)):bookmarkKey(id)
  const keys=new Set([...tabIds.filter(id=>byTab.has(id)).map(tabKey),...bookmarkIds.filter(id=>nodes.has(id)&&id!==root?.id).map(keyForBookmark)])
  const hasNew=tabIds.some(id=>byTab.has(id)&&!byTab.get(id).bookmarkId)
  // A known restricted unsaved page anywhere in the selected branch must
  // disable saving, even if other selected descendants are web pages.
  if(bookmarkSaveIntent(tabs,root,{tabIds,bookmarkIds}).some(({id})=>{const t=byTab.get(id);return t&&!t.bookmarkId&&bookmarkTarget(t).kind==='restricted'}))return {mode:'none',hasNew:false,roots:0,extend:false,canGroup:false}
  // Hide save actions for branches with no eligible new pages. Unresolved
  // URLs still reach the fresh background preflight (the UI can be stale).
  const canAttempt=t=>t&&!t.bookmarkId&&!['blank','restricted'].includes(bookmarkTarget(t).kind)
  if(tabIds.length&&!bookmarkIds.length&&hasNew&&[...tabDescendants(tabs,tabIds)].every(id=>!canAttempt(byTab.get(id))&&!byTab.get(id)?.bookmarkId))return {mode:'none',hasNew:false,roots:tabIds.length,extend:false,canGroup:false}
  function covered(key) {
    const pending=[key],seen=new Set([key])
    while(pending.length){
      const current=pending.pop(),isTab=current.startsWith('t:'),id=current.slice(2),t=isTab?byTab.get(Number(id)):null
      const bid=isTab?t?.bookmarkId:id,up=[]
      if(t?.parentId!=null&&byTab.has(t.parentId))up.push(tabKey(t.parentId))
      if(bid&&parents.has(bid))up.push(keyForBookmark(parents.get(bid)))
      for(const p of up){if(seen.has(p))continue;if(keys.has(p))return true;seen.add(p);pending.push(p)}
    }
    return false
  }
  const roots=[...keys].filter(key=>!covered(key)).length
  // A saved leaf has no Save action. A live saved parent may have acquired
  // ordinary descendants since it was pinned. Only offer to save those
  // descendants, never a redundant generic pin command for the parent.
  const extend=roots===1&&!hasNew&&
    bookmarkSaveIntent(tabs,root,{tabIds,bookmarkIds}).some(t=>canAttempt(byTab.get(t.id)))
  // Smart saving deduplicates covered roots, but explicit named folder
  // creation is a different intent. Multiple selected rows may form just
  // one saved branch; even a single saved page can seed a new folder.
  const savedPage=[...keys].some(key=>{
    const bid=key.startsWith('t:')?byTab.get(Number(key.slice(2)))?.bookmarkId:key.slice(2)
    return !!nodes.get(bid)?.url
  })
  const canGroup=roots>0&&(keys.size>1||savedPage)
  return {mode:roots>1?'group':roots===1&&(hasNew||extend)?'direct':'none',hasNew,roots,extend,canGroup}

}

// Shared destination ranking for move/switch. Exact/prefix/substring matches
// beat loose subsequences, with recent workspaces breaking equivalent ranks.
export function workspacePickerChoices(workspaces,query='',{includeNew=false,newOnly=false,currentId=null}={}){
  const normalize=value=>String(value??'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim()
  const q=normalize(query),tokens=q.split(/\s+/).filter(Boolean)
  function score(name){
    const n=normalize(name)
    if(!q)return 0
    if(n===q)return 0
    if(n.startsWith(q))return 1
    if(n.includes(q))return 2
    if(tokens.every(t=>n.includes(t)))return 3
    let i=0,gap=0,last=-1
    for(const c of q.replace(/\s+/g,'')){
      const at=n.indexOf(c,i);if(at<0)return Infinity
      if(last>=0)gap+=at-last-1
      last=at;i=at+1
    }
    return 4+gap
  }
  const choices=newOnly?[]:workspaces.filter(w=>w.id!==currentId&&!w.pendingUntitledName).map(w=>({...w,rank:score(w.name)}))
    .filter(w=>Number.isFinite(w.rank)).sort((a,b)=>a.rank-b.rank||(b.updated??0)-(a.updated??0)||a.name.localeCompare(b.name)||a.id.localeCompare(b.id))
  if(includeNew&&(newOnly||!q||Number.isFinite(score('New workspace'))))choices.push({id:'',name:'New workspace',status:'new',rank:0})
  return choices
}

// Capture saved rows by bookmark ID so a live/discarded page becoming
// unopened while the picker is displayed does not lose that explicit item.
export function workspaceTransferSelection(tabs,arg){
  if(!Array.isArray(arg.tabIds))return {...arg}
  const byId=new Map(tabs.map(t=>[t.id,t])),bookmarkIds=new Set(arg.bookmarkIds??[]),tabIds=[]
  for(const id of new Set(arg.tabIds)){
    const bid=byId.get(id)?.bookmarkId
    if(bid)bookmarkIds.add(bid)
    else tabIds.push(id)
  }
  return {...arg,tabIds,bookmarkIds:[...bookmarkIds]}
}
