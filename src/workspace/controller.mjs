import { DEFAULT_CONTAINER, WINDOW_KEY, TAB_KEY, TREE_KEY, STORAGE_KEY, isBlank, isManagedWindow,
  flattenBookmarks, validBinding, collapsedClosures, matchingTab, canAutoReopen, untitledWorkspaceNumber } from './core.mjs'

// A single background writer serializes events and commands across all windows.
export function createWorkspaceController(api, { uuid = () => crypto.randomUUID(), warn = console.warn } = {}) {
  let registry = { version: 1, rootId: null, nextUntitledNumber: 1, workspaces: {} }
  const windows = new Map(), trees = new Map(), treeOverrides = new Map()
  const setupUrl = api.runtime.getURL('workspace/setup.html')
  const emptyUrl = url => isBlank(url) || url === setupUrl
  let lastFocused = null, tail = Promise.resolve()
  const enqueue = fn => { const result = tail.then(fn); tail = result.catch(warn); return result }
  const save = () => api.storage.local.set({ [STORAGE_KEY]: registry })
  const notify = windowId => { void api.runtime.sendMessage({ workspaceChanged: true, windowId }).catch(() => {}) }
  const notifyRegistry = () => { for (const id of windows.keys()) notify(id) }
  const current = id => registry.workspaces[windows.get(id)]
  const getNode = async id => { try { return (await api.bookmarks.get(id))[0] } catch { return null } }
  const getWindow = async id => { try { return await api.windows.get(id) } catch { return null } }
  const bindingOf = async id => { try { return await api.sessions.getTabValue(id, TAB_KEY) } catch { return null } }
  async function rootFolder() {
    if (registry.rootId && await getNode(registry.rootId)) return registry.rootId
    registry.rootId = (await api.bookmarks.create({ parentId: 'unfiled_____', title: 'Workspaces' })).id
    await save(); return registry.rootId
  }
  async function folderFor(ws) {
    if (ws.folderId && await getNode(ws.folderId)) return ws.folderId
    ws.folderId = (await api.bookmarks.create({ parentId: await rootFolder(), title: ws.name })).id
    trees.delete(ws.id); await save(); return ws.folderId
  }
  async function treeFor(ws) {
    const folderId = await folderFor(ws)
    if (!trees.has(ws.id)) {
      const root = (await api.bookmarks.getSubTree(folderId))[0]
      trees.set(ws.id, { root, nodes: flattenBookmarks(root) })
    }
    return trees.get(ws.id)
  }
  async function identityExists(id) {
    if (id === DEFAULT_CONTAINER) return true
    try { return !!(await api.contextualIdentities.get(id)) } catch { return false }
  }
  async function tabsFor(windowId, ws) {
    const tabs = await api.tabs.query({ windowId })
    const { nodes } = await treeFor(ws)
    const ids = new Set(tabs.map(t => t.id))
    const overrides = treeOverrides.get(windowId) ?? new Map()
    const result = await Promise.all(tabs.map(async t => {
      let data, localTree
      try { data = await api.sessions.getTabValue(t.id, 'data'); localTree = await api.sessions.getTabValue(t.id, TREE_KEY) } catch {}
      const override = overrides.get(t.id) ?? localTree
      const preferred = override && 'parentId' in override ? override.parentId : data?.parentId ?? t.openerTabId
      const parentId = ids.has(preferred) && preferred !== t.id ? preferred : (ids.has(t.openerTabId) && t.openerTabId !== t.id && preferred !== null ? t.openerTabId : null)
      return { id: t.id, index: t.index, url: t.url ?? '', title: t.title ?? '', active: !!t.active, pinned: !!t.pinned,
        discarded: !!t.discarded, favIconUrl: t.favIconUrl, cookieStoreId: t.cookieStoreId,
        parentId, folded: !!(override?.folded ?? data?.folded),
        bookmarkId: validBinding(ws, t, await bindingOf(t.id), nodes) }
    }))
    // Firefox's duplicate-tab/session restore can copy session values. Retain one attachment;
    // the other tabs stay visible as ordinary tabs instead of being silently closed.
    const used = new Set()
    for (const tab of [...result].sort((a, b) => Number(b.active) - Number(a.active))) {
      if (!tab.bookmarkId) continue
      if (used.has(tab.bookmarkId)) {
        await api.sessions.removeTabValue(tab.id, TAB_KEY).catch(warn)
        tab.bookmarkId = null
      } else used.add(tab.bookmarkId)
    }
    return result
  }
  async function capture(id) {
    const ws = current(id)
    if (!ws || !await getWindow(id)) return
    const tabs = (await tabsFor(id, ws)).filter(t => t.url !== setupUrl)
    if (!tabs.length) return // a closing window is not an empty saved session
    ws.snapshot = tabs.map(({ favIconUrl, ...t }) => t)
    ws.updated = Date.now(); await save()
  }
  async function bindWindow(id, ws) {
    if ([...windows].some(([owner, workspaceId]) => owner !== id && workspaceId === ws.id)) {
      throw Error('Workspace already belongs to another window.')
    }
    await api.sessions.setWindowValue(id, WINDOW_KEY, ws.id)
    windows.set(id, ws.id); ws.status = 'open'; await save()
    await setTitle(id, ws); notifyRegistry()
  }
  // Do not treat a transient windows.get failure as evidence that a window is
  // closed. Resolve ownership against a successful live-window enumeration.
  async function openWindowFor(ws) {
    const live = (await api.windows.getAll({ windowTypes: ['normal'] })).filter(isManagedWindow)
    const ids = new Set(live.map(w => w.id))
    for (const [id, workspaceId] of windows) {
      if (workspaceId !== ws.id) continue
      if (ids.has(id)) return id
      windows.delete(id); treeOverrides.delete(id)
    }
    // Native session restoration can deliver onCreated late. Check untracked
    // windows before allowing a second owner. A tracked mapping is authoritative.
    for (const win of live) {
      if (windows.has(win.id)) continue
      if (await api.sessions.getWindowValue(win.id, WINDOW_KEY) === ws.id) {
        await initWindow(win); return win.id
      }
    }
    ws.status = ws.status === 'archived' ? 'archived' : 'closed'
    return null
  }
  async function setTitle(id, ws) {
    // Browser chrome has its own header; keep its title useful even without userChrome.css.
    try { await api.sidebarAction.setTitle({ windowId: id, title: ws.name }) } catch {}
  }
  function allocateUntitledName() {
    // The counter is profile-local, survives deletion/renaming and also avoids
    // colliding with names entered manually or imported from earlier versions.
    const stored = registry.nextUntitledNumber
    let number = Number.isSafeInteger(stored) && stored > 0 ? stored : 1
    for (const ws of Object.values(registry.workspaces)) {
      const existing = untitledWorkspaceNumber(ws.name)
      if (existing >= number && existing < Number.MAX_SAFE_INTEGER) number = existing + 1
    }
    if (number >= Number.MAX_SAFE_INTEGER) throw Error('Workspace numbering limit reached.')
    registry.nextUntitledNumber = number + 1
    return `Untitled workspace ${number}`
  }
  async function migrateUntitledNames() {
    for (const ws of Object.values(registry.workspaces)) {
      if (ws.name !== 'Untitled workspace') continue
      const name = allocateUntitledName()
      const folder = ws.folderId ? await getNode(ws.folderId) : null
      // Rename only a clearly owned root-level folder with the old default
      // title. Do not overwrite externally renamed or moved bookmark folders.
      if (folder && registry.rootId && folder.parentId === registry.rootId &&
          !folder.url && folder.title === ws.name &&
          !Object.values(registry.workspaces).some(other => other.id !== ws.id && other.folderId === folder.id)) {
        try { await api.bookmarks.update(folder.id, { title: name }) } catch (err) { warn(err) }
      }
      ws.name = name
    }
    await save()
  }
  async function newWorkspace(win, inherited, fresh) {
    const tabs = await api.tabs.query({ windowId: win.id })
    const proposed = inherited ?? tabs.find(t => t.active)?.cookieStoreId ?? DEFAULT_CONTAINER
    const containerId = await identityExists(proposed) ? proposed : DEFAULT_CONTAINER
    const ws = { id: uuid(), name: allocateUntitledName(), containerId, folderId: null, status: 'open',
      fresh, bookmarksVisible: false, expanded: [], snapshot: [], updated: Date.now() }
    registry.workspaces[ws.id] = ws
    await bindWindow(win.id, ws)
    await folderFor(ws)
    return ws
  }
  async function initWindow(win, inherited, fresh = false) {
    if (!isManagedWindow(win) || current(win.id)) return current(win.id)
    let storedId
    try { storedId = await api.sessions.getWindowValue(win.id, WINDOW_KEY) } catch {}
    let ws = registry.workspaces[storedId]
    if (ws && ![...windows.values()].includes(ws.id)) await bindWindow(win.id, ws)
    else ws = await newWorkspace(win, inherited, fresh)
    if (fresh && !storedId) await prepareNewWindow(win.id, ws)
    await closeHidden(win.id, ws); await capture(win.id); notify(win.id); return ws
  }
  // Only offer setup on a newly opened, genuinely empty normal window. A URL
  // supplied by an external application or link is never replaced.
  async function prepareNewWindow(id, ws) {
    if (!ws?.fresh || ws.setupOffered) return false
    const tabs = await api.tabs.query({ windowId: id })
    if (tabs.some(t => t.url === setupUrl)) { ws.setupOffered = true; return true }
    if (tabs.length !== 1) return false
    const t = tabs[0]
    if (!['about:newtab', 'about:home'].includes(t.url) || t.pinned || t.openerTabId ||
        (t.pendingUrl && t.pendingUrl !== t.url)) return false
    if (!await identityExists(ws.containerId)) return false
    const live = await api.tabs.get(t.id).catch(() => null)
    if (!live || live.url !== t.url || (live.pendingUrl && live.pendingUrl !== live.url)) return false
    // Always create the replacement before closing the original; avoid racing
    // native navigation and preserve it if the user has already started browsing.
    if (live.cookieStoreId === ws.containerId) {
      await api.tabs.update(live.id, { url: setupUrl })
    } else {
      const replacement = await api.tabs.create({ windowId: id, index: live.index,
        active: true, cookieStoreId: ws.containerId, url: setupUrl })
      const latest = await api.tabs.get(live.id).catch(() => null)
      if (latest?.url === live.url && (!latest.pendingUrl || latest.pendingUrl === latest.url)) {
        await api.tabs.remove(live.id)
      } else if (latest) {
        await api.tabs.remove(replacement.id); return false
      }
    }
    ws.setupOffered = true; await save(); return true
  }
  async function handleNewTab(tab, ws) {
    if (await prepareNewWindow(tab.windowId, ws)) return
    await convertNativeBlank(tab, ws)
  }
  async function convertNativeBlank(tab, ws) {
    // Never reopen a nonblank URL automatically: that can repeat a request or destroy form state.
    if (!ws || tab.cookieStoreId === ws.containerId || tab.pinned || tab.openerTabId ||
        !['about:newtab', 'about:home'].includes(tab.url) || tab.pendingUrl && tab.pendingUrl !== tab.url ||
        !await identityExists(ws.containerId)) return
    let live
    try { live = await api.tabs.get(tab.id) } catch { return }
    if (live.url !== tab.url || live.cookieStoreId === ws.containerId || live.windowId !== tab.windowId) return
    const replacement = await api.tabs.create({ windowId: tab.windowId, index: live.index,
      active: live.active, cookieStoreId: ws.containerId })
    try {
      const latest = await api.tabs.get(tab.id)
      if (latest.url === tab.url && (!latest.pendingUrl || latest.pendingUrl === latest.url)) await api.tabs.remove(tab.id)
    } catch {}
    return replacement
  }
  async function closeHidden(id, ws) {
    if (ws.bookmarksVisible) return
    const tabs = await tabsFor(id, ws)
    const active = tabs.find(t => t.active)
    if (!active) return
    const ids = collapsedClosures(tabs, active.id, (await treeFor(ws)).nodes)
    if (ids.length) await api.tabs.remove(ids)
  }
  async function requireEmpty(id, ws) {
    const tabs = await tabsFor(id, ws), { root } = await treeFor(ws)
    const nativeTabs = await api.tabs.query({ windowId: id })
    if (!ws.fresh || root.children?.length || tabs.some(t => !emptyUrl(t.url) || t.bookmarkId) ||
        nativeTabs.some(t => !emptyUrl(t.url) || (t.pendingUrl && !emptyUrl(t.pendingUrl)))) {
      throw Error('Restore or change identity in a fresh empty workspace (⌘N).')
    }
    return tabs
  }
  async function openBookmark(id, ws, bookmarkId) {
    const { nodes } = await treeFor(ws), bookmark = nodes.get(bookmarkId)
    if (!bookmark?.url) throw Error('Bookmark is not in this workspace.')
    const tabs = await tabsFor(id, ws)
    let tab = matchingTab(tabs, bookmark, ws.containerId)
    if (!tab) {
      if (!await identityExists(ws.containerId)) throw Error('Workspace container no longer exists.')
      try {
        tab = await api.tabs.create({ windowId: id, cookieStoreId: ws.containerId, url: bookmark.url, active: true })
      } catch (err) {
        if (!canAutoReopen(bookmark.url) && /illegal url|privileged|not allowed|access denied/i.test(String(err.message ?? err))) {
          throw Error(`Firefox cannot reopen this page from an extension: ${bookmark.url}. Open it manually in this workspace, then click its bookmark to attach the tab.`)
        }
        throw err
      }
    }
    // An already attached tab needs no new URL or session write. In particular,
    // do not navigate privileged browser pages or lose a tab's current history.
    if (tab.bookmarkId !== bookmarkId) {
      await api.sessions.setTabValue(tab.id, TAB_KEY, { workspaceId: ws.id, bookmarkId })
    }
    await api.tabs.update(tab.id, { active: true })
    ws.fresh = false; await closeHidden(id, ws)
  }
  async function saveTabs(id, ws, tabIds, parentId, folderName) {
    const tabs = await tabsFor(id, ws), ids = new Set(tabIds)
    const selected = tabs.filter(t => ids.has(t.id))
    if (!ids.size || selected.length !== ids.size || selected.some(t =>
      t.cookieStoreId !== ws.containerId || !t.url || emptyUrl(t.url))) {
      throw Error('Select nonblank tabs in this workspace identity.')
    }
    const { nodes } = await treeFor(ws)
    const parent = nodes.get(parentId ?? ws.folderId)
    if (!parent || parent.url || parent.type === 'separator') throw Error('Choose a workspace folder.')
    const title = folderName === undefined ? null : String(folderName).trim()
    if (title === '') throw Error('Enter a folder name.')
    // Validate the entire selection before creating anything. Use the saved URL
    // of attached tabs, not the page they have since navigated to.
    const plans = [], seenUrls = new Set(), seenBookmarks = new Set()
    for (const tab of selected) {
      const attached = tab.bookmarkId ? nodes.get(tab.bookmarkId) : null
      const url = attached?.url ?? tab.url
      if (seenUrls.has(url)) throw Error('Selected tabs have duplicate bookmark URLs. Select one per URL.')
      seenUrls.add(url)
      const existing = attached ?? (title === null ? parent.children?.find(b => b.url === url) : null)
      if (existing && (seenBookmarks.has(existing.id) || tabs.some(t => t.bookmarkId === existing.id && t.id !== tab.id))) {
        throw Error('A selected URL already has another live bookmark tab in this folder.')
      }
      if (existing) seenBookmarks.add(existing.id)
      plans.push({ tab, existing, oldBinding: await bindingOf(tab.id) })
    }
    const undo = []
    const rollback = async fn => { try { await fn() } catch (e) { warn(e) } }
    let dest = parent
    try {
      if (title !== null) {
        dest = await api.bookmarks.create({ parentId: parent.id, title })
        undo.push(() => api.bookmarks.remove(dest.id))
      }
      for (const { tab, existing, oldBinding } of plans) {
        let bookmark = existing
        if (!bookmark) {
          bookmark = await api.bookmarks.create({ parentId: dest.id, title: tab.title || tab.url, url: tab.url })
          const bid = bookmark.id; undo.push(() => api.bookmarks.remove(bid))
        } else if (bookmark.parentId !== dest.id) {
          const bid = bookmark.id, previous = { parentId: bookmark.parentId }
          if (Number.isInteger(bookmark.index)) previous.index = bookmark.index
          await api.bookmarks.move(bid, { parentId: dest.id })
          undo.push(() => api.bookmarks.move(bid, previous))
        }
        await api.sessions.setTabValue(tab.id, TAB_KEY, { workspaceId: ws.id, bookmarkId: bookmark.id })
        undo.push(() => oldBinding ? api.sessions.setTabValue(tab.id, TAB_KEY, oldBinding) : api.sessions.removeTabValue(tab.id, TAB_KEY))
      }
    } catch (err) {
      for (const fn of undo.reverse()) await rollback(fn)
      trees.delete(ws.id); throw err
    }
    // Saving is not a collapse gesture. Keep all newly attached tabs live and
    // reveal the destination; only explicit hiding closes inactive attachments.
    ws.bookmarksVisible = true; ws.fresh = false
    ws.expanded = [...new Set([...ws.expanded, dest.id, parent.id])]
    trees.delete(ws.id)
  }
  async function startBrowsing(id, ws, arg = {}) {
    const old = await requireEmpty(id, ws)
    let cid = arg.containerId ?? ws.containerId
    if (arg.newIdentity?.trim()) cid = (await api.contextualIdentities.create({ name: arg.newIdentity.trim(), color: 'blue', icon: 'fingerprint' })).cookieStoreId
    if (!await identityExists(cid)) throw Error('Container not found.')
    const name = String(arg.name ?? ws.name).trim() || ws.name
    const next = await api.tabs.create({ windowId: id, cookieStoreId: cid, active: true })
    if (name !== ws.name) await api.bookmarks.update(await folderFor(ws), { title: name })
    ws.containerId = cid; ws.name = name; ws.fresh = false; await save(); await setTitle(id, ws)
    // Re-check the old tabs before removal. Do not close a tab that the user
    // navigated away from the setup page while this action was in flight.
    for (const t of old) {
      const live = await api.tabs.get(t.id).catch(() => null)
      if (live && emptyUrl(live.url) && (!live.pendingUrl || emptyUrl(live.pendingUrl))) await api.tabs.remove(live.id)
    }
    return next
  }
  async function restore(id, from, targetId) {
    const target = registry.workspaces[targetId]
    if (!target) throw Error('Workspace no longer exists.')
    if (target.id === from.id) return
    const openId = await openWindowFor(target)
    if (openId !== null) {
      // Focus an existing workspace instead of cloning its tabs. Only dispose
      // of the source when it is still a genuinely empty provisional window.
      let empty = false
      if (from.fresh) { try { await requireEmpty(id, from); empty = true } catch {} }
      await api.windows.update(openId, { focused: true }); lastFocused = openId
      if (empty) { try { await requireEmpty(id, from) } catch { empty = false } }
      if (empty) {
        await api.windows.remove(id)
        windows.delete(id); treeOverrides.delete(id); from.status = 'closed'; await save(); notifyRegistry()
        // Do not remove bookmarks added externally while the window was closing.
        try {
          if (from.folderId && !(await api.bookmarks.getChildren(from.folderId)).length) {
            await api.bookmarks.remove(from.folderId)
            delete registry.workspaces[from.id]; trees.delete(from.id)
          }
        } catch (err) { warn(err) }
      }
      await save(); notifyRegistry(); return
    }
    const oldTabs = await requireEmpty(id, from)
    if (!await identityExists(target.containerId)) throw Error('The saved container no longer exists.')
    await folderFor(target)
    const created = [], idMap = new Map()
    try {
      for (const tab of target.snapshot ?? []) {
        if (!target.bookmarksVisible && tab.bookmarkId && !tab.active) continue
        const options = { windowId: id, cookieStoreId: target.containerId, active: false, pinned: tab.pinned }
        if (tab.url && !emptyUrl(tab.url)) options.url = tab.url
        if (idMap.has(tab.parentId) && !tab.pinned) options.openerTabId = idMap.get(tab.parentId)
        const next = await api.tabs.create(options)
        created.push(next.id); idMap.set(tab.id, next.id)
        if (tab.bookmarkId && (await treeFor(target)).nodes.get(tab.bookmarkId)?.url) {
          await api.sessions.setTabValue(next.id, TAB_KEY, { workspaceId: target.id, bookmarkId: tab.bookmarkId })
        }
        if (tab.active) await api.tabs.update(next.id, { active: true })
      }
      if (!created.length) created.push((await api.tabs.create({ windowId: id, cookieStoreId: target.containerId, active: true })).id)
      // Second pass handles opener parents that appear later in the snapshot.
      const restoredTree = new Map()
      for (const tab of target.snapshot ?? []) {
        const child = idMap.get(tab.id), parent = idMap.get(tab.parentId)
        if (!child) continue
        restoredTree.set(child, { parentId: parent ?? null, folded: tab.folded })
        await api.sessions.setTabValue(child, TREE_KEY, restoredTree.get(child))
        if (parent && !tab.pinned) await api.tabs.update(child, { openerTabId: parent }).catch(() => {})
      }
      treeOverrides.set(id, restoredTree)
      await bindWindow(id, target)
    } catch (err) {
      if (created.length) await api.tabs.remove(created).catch(() => {})
      throw err
    }
    // Dispose only of the verified-empty, newly initialized placeholder.
    from.status = 'archived'; from.fresh = false; target.fresh = false
    const placeholder = await getNode(from.folderId)
    if (placeholder && !(await api.bookmarks.getChildren(placeholder.id)).length) {
      try { await api.bookmarks.remove(placeholder.id); delete registry.workspaces[from.id]; trees.delete(from.id) } catch (err) { warn(err) }
    }
    if (oldTabs.length) await api.tabs.remove(oldTabs.map(t => t.id)).catch(warn)
    await closeHidden(id, target)
    notifyRegistry()
  }
  // Only explicit confirmation can remove native bookmarks and the snapshot.
  // Never delete a shared container or a folder that belongs to another workspace.
  async function deleteWorkspace(id, targetId, confirmed) {
    if (confirmed !== true) throw Error('Confirm permanent workspace deletion.')
    const target = registry.workspaces[targetId]
    if (!target) throw Error('Workspace no longer exists.')
    const owner = await openWindowFor(target)
    if (owner !== null && owner !== id) throw Error('Focus that workspace and delete it from its own window.')
    const folderId = target.folderId
    if (folderId) {
      // Check the stored folder is still a direct child of our root, and that
      // it does not contain another registered workspace (e.g. a native move).
      // If the user already deleted the folder, safely remove metadata only.
      const all = flattenBookmarks((await api.bookmarks.getTree())[0])
      const folder = all.get(folderId)
      if (folder) {
        if (folder.url || folder.type === 'separator' || folder.parentId !== registry.rootId || folder.id === registry.rootId) {
          throw Error('Workspace bookmark folder was moved outside Workspaces. Move it back before deleting.')
        }
        const subtree = flattenBookmarks(folder)
        if (Object.values(registry.workspaces).some(w => w.id !== target.id && w.folderId && subtree.has(w.folderId))) {
          throw Error('Another workspace uses this folder or a nested folder. Deletion refused.')
        }
      }
      if (owner !== null) {
        await api.windows.remove(owner)
        windows.delete(owner); treeOverrides.delete(owner); target.status = 'closed'
        await save(); notifyRegistry()
      }
      if (folder) await api.bookmarks.removeTree(folderId)
    } else if (owner !== null) {
      await api.windows.remove(owner)
      windows.delete(owner); treeOverrides.delete(owner); target.status = 'closed'
      await save(); notifyRegistry()
    }
    delete registry.workspaces[target.id]; trees.delete(target.id)
    await save(); notifyRegistry()
  }
  // Keep the bookmark URL separate from the current navigation. Only recreate
  // tabs if their cookie store actually changes, and validate before touching originals.
  function reopenOptions(tab, windowId, containerId) {
    const options = { windowId, cookieStoreId: containerId, pinned: tab.pinned, active: false }
    if (tab.url === setupUrl) options.url = setupUrl
    else if (!emptyUrl(tab.url)) {
      if (!canAutoReopen(tab.url)) throw Error(`Cannot reopen ${tab.url} in a different identity. Close that tab manually first.`)
      options.url = tab.url
    }
    return options
  }
  async function setTree(windowId, tabId, value, undo) {
    const overrides = treeOverrides.get(windowId)
    const priorOverride = overrides?.get(tabId)
    const prior = await api.sessions.getTabValue(tabId, TREE_KEY)
    await api.sessions.setTabValue(tabId, TREE_KEY, value)
    overrides?.delete(tabId)
    undo.push(async () => {
      if (prior == null) await api.sessions.removeTabValue(tabId, TREE_KEY)
      else await api.sessions.setTabValue(tabId, TREE_KEY, prior)
      if (priorOverride) overrides?.set(tabId, priorOverride)
    })
  }
  async function setBinding(tabId, value, undo) {
    const prior = await bindingOf(tabId)
    if (value) await api.sessions.setTabValue(tabId, TAB_KEY, value)
    else await api.sessions.removeTabValue(tabId, TAB_KEY)
    undo.push(() => prior ? api.sessions.setTabValue(tabId, TAB_KEY, prior) : api.sessions.removeTabValue(tabId, TAB_KEY))
  }
  async function rollbackChanges(undo) {
    for (const fn of undo.reverse()) { try { await fn() } catch (err) { warn(err) } }
    trees.clear()
  }
  async function replaceIdentity(id, ws, arg) {
    let cid = arg.containerId
    const old = await tabsFor(id, ws)
    if (arg.name?.trim()) {
      // Check restricted URLs before creating an unused container.
      old.forEach(t => reopenOptions(t, id, 'pending'))
      cid = (await api.contextualIdentities.create({ name: arg.name.trim(), color: 'blue', icon: 'fingerprint' })).cookieStoreId
    }
    if (!await identityExists(cid)) throw Error('Container not found.')
    const recreate = old.filter(t => t.cookieStoreId !== cid)
    recreate.forEach(t => reopenOptions(t, id, cid))
    if (!recreate.length) { ws.containerId = cid; await save(); return }
    const undo = [], map = new Map(old.map(t => [t.id, t.id]))
    const previous = ws.containerId
    try {
      for (const t of recreate) {
        const native = await api.tabs.get(t.id)
        const next = await api.tabs.create({ ...reopenOptions(t, id, cid), index: native.index })
        map.set(t.id, next.id); undo.push(() => api.tabs.remove(next.id))
        if (t.bookmarkId) await setBinding(next.id, { workspaceId: ws.id, bookmarkId: t.bookmarkId }, undo)
      }
      for (const t of old) await setTree(id, map.get(t.id), { parentId: map.get(t.parentId) ?? null, folded: t.folded }, undo)
      const active = old.find(t => t.active)
      if (active) await api.tabs.update(map.get(active.id), { active: true })
      ws.containerId = cid; await save()
    } catch (err) { ws.containerId = previous; await rollbackChanges(undo); await save(); throw err }
    // All replacements and session bindings are ready. Never roll back by
    // deleting them after an original may have been removed.
    await api.tabs.remove(recreate.map(t => t.id))
    notifyRegistry()
  }
  async function transfer(id, ws, arg) {
    const source = await tabsFor(id, ws), { nodes } = await treeFor(ws)
    const folder = arg.folderId ? nodes.get(arg.folderId) : null
    if (arg.folderId && (!folder || folder.id === ws.folderId || folder.url || folder.type === 'separator')) throw Error('Choose a bookmark folder in this workspace.')
    const branch = folder ? flattenBookmarks(folder) : null
    if (branch && Object.values(registry.workspaces).some(w => w.id !== ws.id && branch.has(w.folderId))) throw Error('Folder contains another workspace.')
    const ids = new Set(folder ? source.filter(t => t.bookmarkId && branch.has(t.bookmarkId)).map(t=>t.id) : arg.tabIds ?? [])
    if (folder) {
      // Include ordinary descendants of the folder's live bookmarks, but not
      // bookmarks belonging to an unrelated folder.
      let changed = true
      while (changed) { changed = false; for (const t of source) if (!t.bookmarkId && !ids.has(t.id) && ids.has(t.parentId)) { ids.add(t.id); changed = true } }
    }
    const selected = source.filter(t => ids.has(t.id))
    if ((!folder && !ids.size) || selected.length !== ids.size || selected.some(t => t.url === setupUrl)) throw Error('Select tabs in this workspace.')
    let dest = arg.workspaceId ? registry.workspaces[arg.workspaceId] : null
    if (arg.workspaceId && (!dest || dest.id === ws.id)) throw Error('Choose another workspace.')
    const cid = dest?.containerId ?? ws.containerId
    if (!await identityExists(cid)) throw Error('Destination identity no longer exists.')
    selected.filter(t => t.cookieStoreId !== cid).forEach(t => reopenOptions(t, id, cid))
    const destName = String(arg.name ?? folder?.title ?? '').trim()
    let destId = dest ? await openWindowFor(dest) : null, placeholder = null
    if (destId === null) {
      const win = await api.windows.create({ type: 'normal', cookieStoreId: cid, focused: false })
      destId = win.id
      const provisional = await newWorkspace(win, cid, true)
      if (dest) await restore(destId, provisional, dest.id)
      else {
        dest = provisional; dest.fresh = false
        placeholder = (await api.tabs.query({ windowId: destId }))[0]?.id
        if (destName) { await api.bookmarks.update(await folderFor(dest), { title: destName }); dest.name = destName; await setTitle(destId, dest) }
      }
    }
    if (placeholder == null && dest.fresh) {
      const existing = await api.tabs.query({windowId:destId})
      if (existing.length === 1 && emptyUrl(existing[0].url) && (!existing[0].pendingUrl || emptyUrl(existing[0].pendingUrl))) placeholder=existing[0].id
    }
    // Move native bookmark nodes (not copies). Keep bookmark IDs and URLs.
    const destRoot = await folderFor(dest)
    const movingNodes = folder ? [folder] : selected.filter(t=>t.bookmarkId).map(t=>nodes.get(t.bookmarkId))
    const undo = [], map = new Map(), replacements = []
    const oldVisible = dest.bookmarksVisible, oldExpanded = dest.expanded, oldFresh = dest.fresh, oldFolder = dest.folderId, sourceFresh = ws.fresh
    let sourceBlank = null, promoted = false
    try {
      // A move of the last source tab must not accidentally close its window.
      if (selected.length && selected.length === source.length) {
        sourceBlank = (await api.tabs.create({windowId:id,cookieStoreId:ws.containerId,active:true})).id
        undo.push(() => api.tabs.remove(sourceBlank))
      }
      // Recreate cross-container tabs before any original is destroyed.
      for (const t of selected.filter(t=>t.cookieStoreId !== cid)) {
        const next = await api.tabs.create(reopenOptions(t,destId,cid))
        map.set(t.id,next.id); replacements.push(t.id); undo.push(()=>api.tabs.remove(next.id))
      }
      for (const t of selected.filter(t=>t.cookieStoreId === cid)) {
        const native = await api.tabs.get(t.id)
        const destIndex = t.pinned ? (await api.tabs.query({windowId:destId})).filter(x=>x.pinned).length : -1
        await api.tabs.move(t.id,{windowId:destId,index:destIndex})
        undo.push(()=>api.tabs.move(t.id,{windowId:id,index:native.index}))
        if ((await api.tabs.get(t.id)).windowId !== destId) throw Error('Firefox did not move the tab.')
        map.set(t.id,t.id)
      }
      // For a folder promoted into a new workspace, use that folder itself as
      // the workspace root. Existing destinations receive it as a nested folder.
      promoted = !!folder && !arg.workspaceId
      for (const node of movingNodes) {
        const previous = {parentId:node.parentId}; if(Number.isInteger(node.index))previous.index=node.index
        await api.bookmarks.move(node.id,{parentId:promoted ? await rootFolder() : destRoot})
        undo.push(()=>api.bookmarks.move(node.id,previous))
      }
      if (promoted) dest.folderId = folder.id
      for (const t of selected) {
        const next = map.get(t.id)
        await setBinding(next,t.bookmarkId ? {workspaceId:dest.id,bookmarkId:t.bookmarkId}:null,undo)
        await setTree(destId,next,{parentId:map.get(t.parentId)??null,folded:t.folded},undo)
      }
      for (const t of source) if (!ids.has(t.id) && ids.has(t.parentId)) await setTree(id,t.id,{parentId:null,folded:t.folded},undo)
      if (movingNodes.length) {
        dest.bookmarksVisible = true
        if (folder) dest.expanded = [...new Set([...dest.expanded, ...ws.expanded.filter(x=>branch.has(x)),folder.id])]
      }
      dest.fresh = false; ws.fresh = false
      trees.delete(ws.id); trees.delete(dest.id)
      const active = selected.find(t=>t.active) ?? selected[0]
      if (active) await api.tabs.update(map.get(active.id),{active:true})
      await save()
    } catch(err) {
      dest.bookmarksVisible=oldVisible;dest.expanded=oldExpanded;dest.fresh=oldFresh;dest.folderId=oldFolder;ws.fresh=sourceFresh
      await rollbackChanges(undo); await save(); notifyRegistry(); throw err
    }
    // Commit: originals with changed identities are no longer needed. If a
    // removal fails, retain the new copies rather than risking data loss.
    if (replacements.length) await api.tabs.remove(replacements)
    if (placeholder != null) {
      const live = await api.tabs.get(placeholder).catch(()=>null)
      if (live && emptyUrl(live.url) && (!live.pendingUrl || emptyUrl(live.pendingUrl))) {
        if (selected.length) await api.tabs.remove(placeholder)
        else if (live.url === setupUrl) {
          await api.tabs.create({windowId:destId,cookieStoreId:cid,active:true}); await api.tabs.remove(placeholder)
        }
      }
    }
    if (promoted && !(await api.bookmarks.getChildren(destRoot)).length) await api.bookmarks.remove(destRoot).catch(warn)
    await capture(destId); await capture(id); await api.windows.update(destId,{focused:true}); lastFocused=destId; notifyRegistry()
  }
  async function state(id) {
    const ws = current(id)
    if (!ws) return { unmanaged: true }
    const [{ root }, tabs, identities] = await Promise.all([treeFor(ws), tabsFor(id, ws), api.contextualIdentities.query({})])
    return { workspace: ws, root, tabs, identities,
      workspaces: Object.values(registry.workspaces).filter(w => w.id !== ws.id).map(w => ({
        id: w.id, name: w.name, status: [...windows.values()].includes(w.id) ? 'open' : (w.status === 'archived' ? 'archived' : 'closed'), containerId: w.containerId, updated: w.updated })) }
  }
  async function command(id, action, arg = {}) {
    const ws = current(id)
    if (action === 'state') {
      if (!ws) { const win = await getWindow(id); if (isManagedWindow(win)) await initWindow(win, current(lastFocused)?.containerId, true) }
      return state(id)
    }
    if (!ws) throw Error('Not a managed workspace window.')
    const tabInWindow = async tabId => {
      const tab = await api.tabs.get(tabId)
      if (tab.windowId !== id) throw Error('Tab is in another workspace.')
      return tab
    }
    switch (action) {
      case 'rename': {
        const name = String(arg.name).trim(); if (!name) break
        await api.bookmarks.update(await folderFor(ws), { title: name }); ws.name = name; await setTitle(id, ws); notifyRegistry(); break
      }
      case 'container': {
        const old = await requireEmpty(id, ws)
        let cid = arg.containerId
        if (arg.name) cid = (await api.contextualIdentities.create({ name: String(arg.name).trim(), color: 'blue', icon: 'fingerprint' })).cookieStoreId
        if (!await identityExists(cid)) throw Error('Container not found.')
        const next = await api.tabs.create({ windowId: id, cookieStoreId: cid, active: true, ...(old.some(t => t.url === setupUrl) ? { url: setupUrl } : {}) })
        ws.containerId = cid; await save()
        const ids = old.filter(t => t.id !== next.id).map(t => t.id); if (ids.length) await api.tabs.remove(ids); break
      }
      case 'changeIdentity': await replaceIdentity(id, ws, arg); break
      case 'transfer': await transfer(id, ws, arg); break
      case 'initialize': await startBrowsing(id, ws, arg); notifyRegistry(); break
      case 'start': { if (ws.fresh) await startBrowsing(id, ws); break }
      case 'toggle': ws.bookmarksVisible = !ws.bookmarksVisible; await save(); await closeHidden(id, ws); break
      case 'expand': {
        if (!(await treeFor(ws)).nodes.has(arg.bookmarkId)) throw Error('Folder is outside workspace.')
        ws.expanded = ws.expanded.includes(arg.bookmarkId) ? ws.expanded.filter(x => x !== arg.bookmarkId) : [...ws.expanded, arg.bookmarkId]; break
      }
      case 'openBookmark': await openBookmark(id, ws, arg.bookmarkId); break
      case 'saveActiveTab': {
        const tabs = await tabsFor(id, ws)
        const tab = arg.tabId == null ? tabs.find(t => t.active) : tabs.find(t => t.id === arg.tabId)
        if (!tab) throw Error('No tab to save in this workspace.')
        // Repeated shortcuts reveal an existing attachment without moving it
        // out of its folder or replacing its original bookmark URL.
        if (tab.bookmarkId) ws.bookmarksVisible = true
        else await saveTabs(id, ws, [tab.id])
        break
      }
      case 'saveTab': await saveTabs(id, ws, [arg.tabId], arg.parentId); break
      case 'saveTabs': await saveTabs(id, ws, arg.tabIds ?? [], arg.parentId); break
      case 'groupTabs': await saveTabs(id, ws, arg.tabIds ?? [], arg.parentId, arg.name ?? ''); break
      case 'detach': await tabInWindow(arg.tabId); await api.sessions.removeTabValue(arg.tabId, TAB_KEY); break
      case 'activate': {
        const tab = await tabInWindow(arg.tabId)
        if (arg.bookmarkId != null && validBinding(ws, tab, await bindingOf(tab.id), (await treeFor(ws)).nodes) !== arg.bookmarkId) {
          // The row might be stale (tab closed, detached or reattached). Do not
          // activate an unrelated tab or silently navigate to a saved URL.
          throw Error('This live bookmark has changed. Click its updated row to reopen it.')
        }
        await api.tabs.update(tab.id, { active: true }); await closeHidden(id, ws); break
      }
      case 'closeTabs': {
        const ids = [...new Set(arg.tabIds ?? [])]
        for (const tabId of ids) await tabInWindow(tabId)
        if(ids.length) await api.tabs.remove(ids); break
      }
      case 'closeTab': await tabInWindow(arg.tabId); await api.tabs.remove(arg.tabId); break
      case 'newTab': {
        if (!await identityExists(ws.containerId)) throw Error('Container not found.')
        const conf = { windowId: id, cookieStoreId: ws.containerId, active: true }
        if (arg.parentId != null) { await tabInWindow(arg.parentId); conf.openerTabId = arg.parentId }
        const tab = await api.tabs.create(conf)
        if (arg.parentId != null) await api.sessions.setTabValue(tab.id, TREE_KEY, { parentId: arg.parentId, folded: false })
        ws.fresh = false; break
      }
      case 'foldTab': {
        const tab = (await tabsFor(id, ws)).find(t => t.id === arg.tabId)
        if (!tab) throw Error('Tab is not in this workspace.')
        const value = { parentId: tab.parentId, folded: !tab.folded }
        treeOverrides.get(id)?.delete(tab.id)
        await api.sessions.setTabValue(tab.id, TREE_KEY, value); break
      }
      case 'moveTab': {
        const tabs = await tabsFor(id, ws), byId = new Map(tabs.map(t => [t.id, t]))
        const tab = byId.get(arg.tabId), parent = byId.get(arg.parentId)
        if (!tab || tab.bookmarkId || (arg.parentId != null && !parent)) throw Error('Invalid tab move.')
        const seen = new Set([tab.id]); let ancestor = parent
        while (ancestor) {
          if (seen.has(ancestor.id)) throw Error('Cannot move a tab into its own branch.')
          seen.add(ancestor.id); ancestor = byId.get(ancestor.parentId)
        }
        const value = { parentId: parent?.id ?? null, folded: tab.folded }
        treeOverrides.get(id)?.delete(tab.id)
        await api.sessions.setTabValue(tab.id, TREE_KEY, value)
        if (parent) await api.tabs.update(tab.id, { openerTabId: parent.id }).catch(warn)
        break
      }
      case 'folder': {
        const { nodes } = await treeFor(ws), parent = nodes.get(arg.parentId ?? ws.folderId)
        if (!parent || parent.url || parent.type === 'separator') throw Error('Invalid folder.')
        const title = String(arg.name).trim(); if (!title) break
        await api.bookmarks.create({ parentId: parent.id, title }); trees.delete(ws.id); ws.fresh = false; break
      }
      case 'moveBookmark': {
        const { nodes } = await treeFor(ws), node = nodes.get(arg.bookmarkId), parent = nodes.get(arg.parentId)
        if (!node || node.id === ws.folderId || !parent || parent.url || parent.type === 'separator') throw Error('Invalid bookmark move.')
        if (flattenBookmarks(node).has(parent.id)) throw Error('Cannot move a folder into itself.')
        await api.bookmarks.move(node.id, { parentId: parent.id }); ws.expanded = [...new Set([...ws.expanded, parent.id])]; trees.delete(ws.id); break
      }
      case 'restore': await restore(id, ws, arg.workspaceId); break
      case 'archive': {
        const target = registry.workspaces[arg.workspaceId]
        if (target && await openWindowFor(target) === null) { target.status = 'archived'; notifyRegistry() }
        break
      }
      case 'deleteWorkspace': await deleteWorkspace(id, arg.workspaceId, arg.confirmed); return true
      case 'closeWorkspace': await capture(id); await api.windows.remove(id); return true
      default: throw Error('Unknown workspace action.')
    }
    await save(); await capture(id); notify(id); return true
  }
  function refresh(id, fn = async () => {}) {
    return enqueue(async () => { if (!current(id)) return; await fn(); await capture(id); notify(id) })
  }
  function start() {
    const ready = enqueue(async () => {
      registry = (await api.storage.local.get(STORAGE_KEY))[STORAGE_KEY] ?? registry
      await migrateUntitledNames()
      for (const ws of Object.values(registry.workspaces)) if (ws.status === 'open') ws.status = 'closed'
      const wins = await api.windows.getAll({ windowTypes: ['normal'] })
      for (const win of wins) if (isManagedWindow(win)) { await initWindow(win); if (win.focused) lastFocused = win.id }
      await save()
    })
    api.windows.onCreated.addListener(win => {
      const source = lastFocused, inherited = current(source)?.containerId
      if (isManagedWindow(win)) void enqueue(async () => {
        await initWindow(win, inherited ?? current(source)?.containerId, true)
        if (win.focused) lastFocused = win.id
      }).catch(warn)
    })
    api.windows.onFocusChanged.addListener(id => { if (windows.has(id)) lastFocused = id })
    api.windows.onRemoved.addListener(id => { void enqueue(async () => {
      const ws = current(id); windows.delete(id); treeOverrides.delete(id)
      if (ws) { ws.status = [...windows.values()].includes(ws.id) ? 'open' : 'closed'; await save(); notifyRegistry() }
    }).catch(warn) })
    api.tabs.onCreated.addListener(tab => { void refresh(tab.windowId, async () => { await handleNewTab(tab, current(tab.windowId)) }).catch(warn) })
    api.tabs.onActivated.addListener(({ windowId }) => { void refresh(windowId, async () => { await closeHidden(windowId, current(windowId)) }).catch(warn) })
    api.tabs.onUpdated.addListener((_, change, tab) => {
      if (change.url !== undefined || change.title !== undefined || change.pinned !== undefined || change.openerTabId !== undefined || change.discarded !== undefined || change.favIconUrl !== undefined) {
        void refresh(tab.windowId, async () => {
          const ws = current(tab.windowId); if (change.url && !emptyUrl(change.url)) ws.fresh = false
          else if (change.url && change.url !== setupUrl) await handleNewTab(tab, ws)
        }).catch(warn)
      }
    })
    api.tabs.onRemoved.addListener((_, info) => { if (!info.isWindowClosing) void refresh(info.windowId).catch(warn) })
    api.tabs.onMoved.addListener((_, info) => { void refresh(info.windowId).catch(warn) })
    api.tabs.onAttached.addListener((_, info) => { void refresh(info.newWindowId).catch(warn) })
    api.tabs.onDetached.addListener((_, info) => { void refresh(info.oldWindowId).catch(warn) })
    for (const event of [api.bookmarks.onCreated, api.bookmarks.onRemoved, api.bookmarks.onMoved, api.bookmarks.onChanged]) {
      event.addListener(() => { trees.clear(); for (const id of windows.keys()) notify(id) })
    }
    api.runtime.onMessage.addListener(msg => {
      if (msg?.workspaceCommand !== 1 || !Number.isInteger(msg.windowId)) return undefined
      return enqueue(() => command(msg.windowId, msg.workspaceAction, msg.arg)).catch(err => ({ error: String(err.message ?? err) }))
    })
    api.commands.onCommand.addListener((name, tab) => {
      if (name !== 'workspace_toggle_bookmarks' && name !== 'workspace_save_active_tab') return
      if (tab?.incognito) return
      // Open while the keyboard gesture is still live. If already open this is a no-op.
      try { Promise.resolve(api.sidebarAction.open()).catch(warn) } catch (err) { warn(err) }
      void enqueue(async () => {
        // Firefox supplies the tab active at keypress; use its window rather than
        // a later focused window, with a fallback for older browser versions.
        const win = Number.isInteger(tab?.windowId) ? await getWindow(tab.windowId) : await api.windows.getLastFocused()
        if (!isManagedWindow(win) || !current(win.id)) return
        try {
          await command(win.id, name === 'workspace_save_active_tab' ? 'saveActiveTab' : 'toggle', { tabId: tab?.id })
          void api.runtime.sendMessage({ workspaceCommandResult: true, windowId: win.id, error: '' }).catch(() => {})
        } catch (err) {
          void api.runtime.sendMessage({ workspaceCommandResult: true, windowId: win.id, error: String(err.message ?? err) }).catch(() => {})
          warn(err)
        }
      }).catch(warn)
    })
    return ready
  }
  return { start, command: (id, action, arg) => enqueue(() => command(id, action, arg)), idle: () => tail }
}
