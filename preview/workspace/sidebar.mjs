import { DEFAULT_CONTAINER, projectTabs, isBlank } from './core.mjs'
const shell = document.getElementById('workspace-shell')
const classic = document.getElementById('root_container')
const win = await browser.windows.getCurrent()
if (shell && win.type === 'normal' && !win.incognito) init()

function init() {
  let state, error = '', timer, loading = false, refreshAgain = false, lastKey = '', launcher = false, editing = false
  let classicMode = false, search = '', drag = null, menu = null, deleteTarget = null
  let selected = new Set(), anchor = null, visibleOrder = []
  const setupUrl = browser.runtime.getURL('workspace/setup.html')
  const emptyUrl = url => isBlank(url) || url === setupUrl
  const dragType = 'application/x-workspace-item'
  const h = (tag, cls, text) => {
    const el = document.createElement(tag)
    if (cls) el.className = cls
    if (text !== undefined) el.textContent = text
    return el
  }
  const btn = (text, title, fn, cls = '') => {
    const el = h('button', cls, text); el.type = 'button'; el.title = title; el.setAttribute('aria-label', title)
    el.addEventListener('click', fn); return el
  }
  const msg = (action, arg) => browser.runtime.sendMessage({ workspaceCommand: 1, windowId: win.id, workspaceAction: action, arg })
  async function run(action, arg) {
    error = ''
    let ok = false
    try { const result = await msg(action, arg); if (result?.error) throw Error(result.error); ok = true }
    catch (err) { error = String(err.message ?? err) }
    lastKey = ''; schedule(); return ok
  }
  function schedule() { clearTimeout(timer); timer = setTimeout(refresh, 60) }
  async function refresh() {
    if (loading) { refreshAgain = true; return }
    loading = true
    try {
      const next = await msg('state')
      if (!next || next.error) throw Error(next?.error ?? 'Workspace background is not ready.')
      if (next.unmanaged) return
      state = next
      if (!classicMode) { shell.hidden = false; document.body.classList.add('workspace-mode') }
      // Do not destroy controls on irrelevant session writes.
      const { snapshot, updated, ...workspace } = next.workspace
      const key = JSON.stringify([workspace, next.tabs, next.root, next.identities, next.workspaces.map(({updated,...w})=>w), error])
      if (key !== lastKey && !editing && !drag && !menu) { lastKey = key; render() }
    } catch (err) {
      console.error('Workspace sidebar:', err)
      if (!state || !shell.childElementCount) {
        shell.hidden = false; document.body.classList.add('workspace-mode')
        shell.replaceChildren(h('p', 'ws-note', `Workspace initialization: ${err.message}`), btn('Retry', 'Retry workspace initialization', refresh))
        if (classic) shell.append(btn('Classic Sidebery', 'Open classic Sidebery', switchClassic))
        setTimeout(schedule, 1500)
      }
    } finally { loading = false; if (refreshAgain) { refreshAgain = false; schedule() } }
  }
  function switchClassic() {
    if (!classic) return
    classicMode = !classicMode
    shell.hidden = classicMode
    document.body.classList.toggle('workspace-mode', !classicMode)
    let back = document.getElementById('workspace-return')
    if (!back) { back = btn('Workspace view', 'Return to workspace sidebar', switchClassic); back.id = 'workspace-return'; document.body.append(back) }
    back.hidden = !classicMode
    if (!classicMode) schedule()
  }
  function field(label, value, onSubmit, placeholder = '') {
    const form = h('form', 'ws-form'), input = h('input')
    input.value = value; input.placeholder = placeholder; input.setAttribute('aria-label', label)
    const submit = h('button', '', label); submit.type = 'submit'
    form.append(input, submit)
    form.addEventListener('submit', e => { e.preventDefault(); const val = input.value.trim(); if (val) { editing = false; onSubmit(val) } })
    input.addEventListener('focus', () => { editing = true })
    input.addEventListener('blur', () => { editing = false; schedule() })
    return form
  }
  function closeMenu() {
    menu?.remove(); menu = null; schedule()
  }
  function contextMenu(e, items) {
    e.preventDefault(); e.stopPropagation(); closeMenu()
    menu = h('div', 'ws-menu'); menu.setAttribute('role', 'menu')
    for (const [label, action] of items) {
      const item = btn(label, label, () => { closeMenu(); action() }, 'ws-menu-item')
      item.setAttribute('role', 'menuitem'); menu.append(item)
    }
    document.body.append(menu)
    menu.style.left = `${Math.max(4, Math.min(e.clientX, innerWidth - menu.offsetWidth - 4))}px`
    menu.style.top = `${Math.max(4, Math.min(e.clientY, innerHeight - menu.offsetHeight - 4))}px`
    menu.firstElementChild?.focus()
  }
  function inlineRename(title, name) {
    if (editing || !title.isConnected) return
    editing = true
    const input = h('input','ws-title-input'); input.value = name; input.setAttribute('aria-label','Workspace name')
    let finished = false
    const finish = commit => {
      if (finished) return
      finished = true; editing = false
      const next = input.value.trim()
      input.replaceWith(title)
      if (commit && next && next !== name) void run('rename', {name:next})
      else { lastKey = ''; schedule() }
    }
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(e.key === 'Enter') }
    })
    input.addEventListener('blur', () => finish(true))
    title.replaceWith(input); input.focus(); input.select()
  }
  function updateSelection() {
    for (const row of shell.querySelectorAll('[data-tab-id]')) {
      const value = selected.has(Number(row.dataset.tabId))
      row.classList.toggle('ws-selected', value)
      row.setAttribute('aria-selected', String(value))
    }
    const count = shell.querySelector('.ws-selection-count')
    if (count) count.textContent = selected.size > 1 ? `${selected.size} selected` : ''
  }
  function selectTab(e, tab, activate) {
    visibleOrder = [...new Set([...shell.querySelectorAll('[data-tab-id]')].map(row=>Number(row.dataset.tabId)))]
    if (e.shiftKey && anchor !== null && visibleOrder.includes(anchor)) {
      const a = visibleOrder.indexOf(anchor), b = visibleOrder.indexOf(tab.id)
      if (!e.metaKey && !e.ctrlKey) selected.clear()
      if (b >= 0) for (const id of visibleOrder.slice(Math.min(a,b),Math.max(a,b)+1)) selected.add(id)
    } else if (e.metaKey || e.ctrlKey) {
      if (selected.has(tab.id)) selected.delete(tab.id); else selected.add(tab.id)
      anchor = tab.id
    } else {
      selected = new Set([tab.id]); anchor = tab.id; activate()
    }
    updateSelection()
  }
  function groupSelected() {
    const ids = [...selected]
    if (!ids.length) return
    // An inline form keeps folder naming in the sidebar, without the native
    // bookmark popup. Preserve selection if validation or persistence fails.
    const existing = shell.querySelector('.ws-group-form'); if (existing) { existing.querySelector('input').focus(); return }
    const form = field('Create', '', async name => {
      if (await run('groupTabs', {tabIds: ids, name})) { selected.clear(); anchor = null }
      form.remove(); schedule()
    }, 'New bookmark folder name')
    form.classList.add('ws-group-form')
    const input = form.querySelector('input')
    input.addEventListener('keydown', e => { if(e.key === 'Escape'){e.preventDefault(); editing=false; form.remove(); schedule()} })
    shell.querySelector('.ws-header').after(form); input.focus()
  }
  function tabContext(e, tab) {
    if (!selected.has(tab.id)) { selected = new Set([tab.id]); anchor = tab.id; updateSelection() }
    const n = selected.size
    contextMenu(e, [[`Create new folder${n > 1 ? ` (${n} tabs)` : ''}…`, groupSelected],
      ['Save to bookmarks', async () => { if(await run('saveTabs',{tabIds:[...selected]})){selected.clear(); anchor=null; updateSelection()} }]])
  }
  function registerTab(row, tab) {
    row.dataset.tabId = String(tab.id)
    if (!visibleOrder.includes(tab.id)) visibleOrder.push(tab.id)
    row.classList.toggle('ws-selected', selected.has(tab.id))
    row.addEventListener('contextmenu', e => tabContext(e,tab))
  }
  function startDrag(e, item) {
    if (!e.dataTransfer) return
    if (item.kind === 'tab') {
      if (!selected.has(item.id)) { selected = new Set([item.id]); anchor = item.id; updateSelection() }
      item.ids = [...selected]
    }
    drag = {...item, windowId:win.id, workspaceId:state.workspace.id}
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData(dragType, JSON.stringify(drag))
    e.stopPropagation()
  }
  function acceptsDrag(e) {
    // During dragover Firefox exposes types but not necessarily payload data.
    return !!drag || Array.from(e.dataTransfer?.types ?? []).includes(dragType)
  }
  function clearDrag() {
    drag = null; shell.querySelectorAll('.ws-drop').forEach(el=>el.classList.remove('ws-drop')); schedule()
  }
  function dropOn(el, handler) {
    const accept = e => {
      if (!acceptsDrag(e)) return
      e.preventDefault(); e.stopPropagation()
      e.dataTransfer.dropEffect = 'move'; el.classList.add('ws-drop')
    }
    el.addEventListener('dragenter', accept); el.addEventListener('dragover', accept)
    el.addEventListener('dragleave', e => { if (!(e.relatedTarget instanceof Node) || !el.contains(e.relatedTarget)) el.classList.remove('ws-drop') })
    el.addEventListener('drop', e => {
      if (!acceptsDrag(e)) return
      e.preventDefault(); e.stopPropagation()
      let item = drag
      try { const raw = e.dataTransfer.getData(dragType); if (raw) item = JSON.parse(raw) } catch {}
      clearDrag()
      // Only bind live tabs from this workspace; no unsafe URL-only matching.
      if (item?.windowId !== win.id || item.workspaceId !== state.workspace.id) return
      handler(item)
    })
  }
  async function saveDrop(item, parentId) {
    if (item.kind === 'tab') {
      if (await run('saveTabs',{tabIds:item.ids ?? [item.id],parentId})) { selected.clear(); anchor=null; updateSelection() }
    } else if (item.kind === 'bookmark') await run('moveBookmark',{bookmarkId:item.id,parentId})
  }
  function render() {
    if (!state) return
    const { workspace: ws, root, tabs, identities, workspaces } = state
    const visibleTabs = tabs.filter(t => t.url !== setupUrl)
    const projection = projectTabs(visibleTabs, { shelfVisible: ws.bookmarksVisible })
    const active = visibleTabs.find(t => t.active)
    const validIds = new Set(visibleTabs.map(t=>t.id))
    selected = new Set([...selected].filter(id=>validIds.has(id)))
    visibleOrder = []
    const identityName = id => identities.find(i => i.cookieStoreId === id)?.name ?? (id === DEFAULT_CONTAINER ? 'Default identity' : 'Missing identity')
    const scrolls = Object.fromEntries([...shell.querySelectorAll('.ws-scroll')].map(e => [e.id,e.scrollTop]))
    const focusedSearch = document.activeElement?.classList.contains('ws-search') ? document.activeElement : null
    const searchSelection = focusedSearch ? [focusedSearch.selectionStart, focusedSearch.selectionEnd] : null
    shell.classList.toggle('ws-shelf-collapsed', !ws.bookmarksVisible)
    const header = h('header', 'ws-header'), label = h('div', 'ws-heading')
    const title = h('strong', 'ws-title', ws.name)
    title.tabIndex = 0; title.title = 'Right-click for workspace actions'
    title.addEventListener('contextmenu',e=>contextMenu(e,[['Rename',()=>inlineRename(title,ws.name)],['Delete permanently…',()=>{deleteTarget=ws.id;render()}]]))
    title.addEventListener('dblclick',()=>inlineRename(title,ws.name))
    title.addEventListener('keydown',e=>{if(e.key==='F2'){e.preventDefault();inlineRename(title,ws.name)}})
    label.append(title, h('small', '', identityName(ws.containerId)))
    header.append(label)
    // The compact header is the only fixed row in collapsed mode.
    if (!ws.bookmarksVisible) {
      const show = btn('☆', 'Show bookmarks', () => run('toggle'), 'ws-show-bookmarks')
      show.setAttribute('aria-expanded', 'false')
      dropOn(show, item => saveDrop(item, root.id))
      header.append(show, btn('+', 'New tab in workspace identity', () => run('newTab')))
    }
    header.append(btn('▾', 'Workspace launcher and settings', () => { launcher = !launcher; render() }))
    header.append(btn('×','Hide sidebar',()=>browser.sidebarAction.close(),'ws-hide'))
    if (classic) header.append(btn('⋯', 'Switch to classic Sidebery', switchClassic))
    const contents = [header]
    if (error) contents.push(h('p', 'ws-error', error))
    const doomed = deleteTarget === ws.id ? ws : workspaces.find(w=>w.id===deleteTarget)
    if (doomed) {
      const panel=h('section','ws-confirm-delete'); panel.setAttribute('role','group');panel.setAttribute('aria-label','Confirm permanent deletion')
      panel.append(h('p','','Permanently delete “'+doomed.name+'”, all its bookmarks and saved tabs? '+(doomed.id===ws.id?'This window will close. ':'')+'The container will be kept.'))
      const actions=h('div','ws-line')
      actions.append(btn('Cancel','Cancel deletion',()=>{deleteTarget=null;render()}),btn('Delete permanently','Confirm permanent workspace deletion',async()=>{const target=deleteTarget;deleteTarget=null;render();await run('deleteWorkspace',{workspaceId:target,confirmed:true})},'ws-danger'))
      panel.append(actions);contents.push(panel)
    }
    const wrong = tabs.filter(t => t.cookieStoreId !== ws.containerId)
    if (wrong.length) contents.push(h('p', 'ws-warning', `${wrong.length} tab(s) use another identity. They are not silently reopened.`))
    const setup = ws.fresh && !tabs.some(t => !emptyUrl(t.url)) && !root.children?.length
    if ((setup && !tabs.some(t=>t.url===setupUrl)) || launcher) {
      const section = h('section', 'ws-launcher')
      if (setup) {
        const select = h('select'); select.setAttribute('aria-label', 'Workspace container')
        for (const item of [{ cookieStoreId: DEFAULT_CONTAINER, name: 'Default identity' }, ...identities]) {
          const opt = h('option', '', item.name); opt.value = item.cookieStoreId; select.append(opt)
        }
        select.value = ws.containerId
        select.addEventListener('change', () => run('container', { containerId: select.value }))
        section.append(select, field('New identity', '', name => run('container', { name }), 'Container name'), btn('Start browsing', 'Continue with this workspace', () => run('start'), 'ws-primary'))
      }
      section.append(h('div', 'ws-section-label', 'Workspaces'))
      const list = h('div', 'ws-workspaces')
      for (const w of [...workspaces].sort((a,b) => b.updated-a.updated)) {
        const row = h('div', 'ws-line')
        if (setup || w.status === 'open') row.append(btn(w.name, `${w.status==='open'?'Focus existing window':'Restore'}: ${w.name} · ${identityName(w.containerId)}`, () => run('restore', { workspaceId: w.id }), 'ws-main'))
        else { const name=h('span','ws-main',w.name);name.title='Open a new window (⌘N) to restore this workspace';row.append(name) }
        row.append(h('small', '', w.status==='open'?'Focus':w.status))
        if (w.status === 'closed') row.append(btn('↧', 'Archive workspace', () => run('archive', { workspaceId: w.id })))
        if (w.status !== 'open') row.append(btn('×', 'Delete workspace permanently', () => { deleteTarget=w.id;render() },'ws-danger'))
        list.append(row)
      }
      if (!list.childElementCount) list.append(h('small', 'ws-note', 'No other workspaces.'))
      section.append(list, btn('Close workspace', 'Save and close this workspace', () => run('closeWorkspace')), btn('Delete this workspace…', 'Permanently delete this workspace', () => {deleteTarget=ws.id;render()},'ws-danger'))
      contents.push(section)
    }
    const bar = h('div', 'ws-section-head ws-bookmark-head')
    const hideBookmarks = btn('▾ Bookmarks', 'Collapse bookmarks and close inactive bookmark tabs', () => run('toggle'), 'ws-main')
    hideBookmarks.setAttribute('aria-expanded', 'true')
    bar.append(hideBookmarks)
    bar.append(btn('★+', 'Save active tab in workspace bookmarks', () => active && run('saveActiveTab', { tabId: active.id })))
    const newFolder = btn('+▱', 'Create a bookmark folder', () => {
      const form = field('Create folder', '', name => run('folder', { name }), 'Folder name'); bar.after(form); form.querySelector('input').focus()
    })
    bar.append(newFolder)
    dropOn(bar, item => saveDrop(item, root.id))
    // Each boolean describes whether that branch has a following sibling.
    // Draw continuous ancestor trunks, an elbow to this row, and a stem for
    // expanded children. This works across mixed bookmark and tab descendants.
    const decorateTreeRow = (row, path, hasVisibleChildren) => {
      const guides = path.slice(-12)
      row.classList.add('ws-tree-row')
      row.style.setProperty('--ws-depth', String(guides.length))
      const guide = (kind, depth) => {
        const line = h('span', `ws-tree-guide ws-tree-${kind}`)
        line.style.setProperty('--ws-guide-depth', String(depth))
        line.setAttribute('aria-hidden', 'true'); row.append(line)
      }
      for (let i = 0; i < guides.length; i++) {
        if (guides[i]) guide('trunk', i)
      }
      if (guides.length) guide('elbow', guides.length - 1)
      if (hasVisibleChildren) guide('stem', guides.length)
    }
    const renderTab = (t, path, host, seen = new Set()) => {
      if (seen.has(t.id)) return
      seen.add(t.id)
      const children = (projection.children.get(t.id) ?? []).filter(child => !seen.has(child.id))
      const row = h('div', `ws-line ws-tab${t.active ? ' ws-active' : ''}`)
      decorateTreeRow(row, path, !t.folded && children.length > 0)
      registerTab(row,t)
      row.draggable = true; row.addEventListener('dragstart', e => startDrag(e, { kind:'tab', id:t.id }))
      if (children.length) row.append(btn(t.folded ? '▸' : '▾', 'Toggle child tabs', () => run('foldTab', { tabId: t.id }), 'ws-tree-control'))
      else row.append(h('span', 'ws-indent ws-tree-control', ''))
      if (t.bookmarkId) row.append(h('span', 'ws-live', '●'))
      else if (t.favIconUrl && /^(https?:|data:image\/|moz-anno:)/.test(t.favIconUrl)) {
        const icon = h('img','ws-favicon'); icon.src = t.favIconUrl; icon.alt = ''; icon.draggable = false; row.append(icon)
      } else row.append(h('span', 'ws-icon', t.discarded ? '○' : '◇'))
      const main = btn(t.title || t.url || 'New tab', t.url || 'New tab', e => selectTab(e,t,()=>run('activate', { tabId:t.id, ...(t.bookmarkId ? {bookmarkId:t.bookmarkId} : {}) })), 'ws-main')
      if (t.active) main.setAttribute('aria-current','page')
      row.append(main, btn('+', 'New child tab', () => run('newTab', { parentId:t.id }), 'ws-row-action'), btn('×', 'Close tab', () => run('closeTab', { tabId:t.id }), 'ws-row-action'))
      dropOn(row, item => { if (item.kind === 'tab' && (item.ids?.length ?? 1) === 1 && item.id!==t.id) run('moveTab', {tabId:item.id,parentId:t.id}) })
      host.append(row)
      if (!t.folded) children.forEach((child,i) => renderTab(child, [...path,i < children.length-1], host, seen))
    }
    const liveFolderIds = new Set()
    function collectLiveFolders(node) {
      const hasLiveChild = node.children?.map(collectLiveFolders).some(Boolean) ?? false
      if (hasLiveChild) liveFolderIds.add(node.id)
      return hasLiveChild || projection.attached.has(node.id)
    }
    collectLiveFolders(root)
    const visibleBookmark = b => b.type !== 'separator' && (!b.url || !search || projection.attached.has(b.id) || `${b.title} ${b.url}`.toLowerCase().includes(search.toLowerCase()))
    const renderBookmark = (b, path, host) => {
      const folder = !b.url, t = projection.attached.get(b.id)
      const row = h('div', `ws-line ws-bookmark${t?.active?' ws-active':''}`)
      if(t)registerTab(row,t)
      row.draggable = true; row.addEventListener('dragstart', e => startDrag(e, t && selected.has(t.id) && selected.size>1 ? {kind:'tab',id:t.id} : {kind:'bookmark',id:b.id,tabId:t?.id}))
      if (folder) {
        const expanded = ws.expanded.includes(b.id) || liveFolderIds.has(b.id) || !!search
        const children = expanded ? (b.children ?? []).filter(visibleBookmark) : []
        decorateTreeRow(row, path, children.length > 0)
        row.append(btn(expanded?'▾':'▸', 'Toggle folder', () => run('expand',{bookmarkId:b.id}), 'ws-tree-control'), btn(b.title || 'Folder', b.title || 'Folder', () => run('expand',{bookmarkId:b.id}), 'ws-main'))
        row.append(btn('+▱','Create nested folder', () => { const form = field('Create folder','',name=>run('folder',{name,parentId:b.id}),'Folder name'); row.after(form); form.querySelector('input').focus() }, 'ws-row-action'))
        dropOn(row, item => saveDrop(item,b.id))
        host.append(row)
        children.forEach((child,i) => renderBookmark(child,[...path,i < children.length-1],host))
      } else {
        const children = t ? projection.children.get(t.id) ?? [] : []
        decorateTreeRow(row, path, !!t && !t.folded && children.length > 0)
        if (children.length) row.append(btn(t.folded?'▸':'▾','Toggle child tabs',()=>run('foldTab',{tabId:t.id}),'ws-tree-control'))
        row.append(h('span',`${t?'ws-live':'ws-icon'}${children.length?'':' ws-tree-control'}`,t?'●':'☆'))
        // Live rows activate the existing tab ID. Only unopened bookmarks use
        // the open-bookmark command (which may need to navigate a new tab).
        const main = btn(b.title || b.url,b.url,e=>t?selectTab(e,t,()=>run('activate',{tabId:t.id,bookmarkId:b.id})):run('openBookmark',{bookmarkId:b.id}),'ws-main')
        if (t?.active) main.setAttribute('aria-current','page')
        row.append(main)
        if (t) row.append(btn('+','New child tab',()=>run('newTab',{parentId:t.id}),'ws-row-action'),btn('×','Close live tab; retain bookmark',()=>run('closeTab',{tabId:t.id}),'ws-row-action'))
        host.append(row)
        if (t && !t.folded) children.forEach((child,i) => renderTab(child,[...path,i < children.length-1],host))
      }
    }
    if (ws.bookmarksVisible) {
      contents.push(bar)
      const input = h('input','ws-search'); input.placeholder = 'Search bookmarks'; input.value = search; input.setAttribute('aria-label','Search bookmarks')
      const list = h('div','ws-scroll ws-bookmarks'); list.id='workspace-bookmarks'
      dropOn(list, item=>saveDrop(item,root.id))
      const populate = () => { visibleOrder = []; list.replaceChildren(); for (const b of (root.children??[]).filter(visibleBookmark)) renderBookmark(b,[],list); if (!list.childElementCount) list.append(h('p','ws-note','Drag tabs here to save them.')) }
      input.addEventListener('input',()=>{search=input.value;populate()})
      // Search is not a modal edit: keyboard collapse and tab-state updates
      // must still redraw while this field is focused. Restore its caret below.
      populate(); contents.push(input,list)
      const divider = h('div','ws-divider'); divider.setAttribute('role','separator'); divider.setAttribute('aria-label','Resize bookmark section'); divider.setAttribute('aria-orientation','horizontal'); divider.tabIndex=0
      let ratio = Number(sessionStorage.getItem(`workspace-shelf:${ws.id}`))
      list.style.flexBasis = ratio ? `${ratio*100}%` : 'auto'
      if (!ratio) list.style.maxHeight = '40%'
      const resize = next => { ratio = Math.max(.08,Math.min(.7,next)); list.style.maxHeight='70%'; list.style.flexBasis=`${ratio*100}%`; sessionStorage.setItem(`workspace-shelf:${ws.id}`,String(ratio)) }
      divider.addEventListener('pointerdown',e=>{divider.setPointerCapture(e.pointerId);e.preventDefault()})
      divider.addEventListener('pointermove',e=>{if(divider.hasPointerCapture(e.pointerId))resize((e.clientY-list.getBoundingClientRect().top)/shell.clientHeight)})
      divider.addEventListener('keydown',e=>{if(e.key==='ArrowUp'||e.key==='ArrowDown'){e.preventDefault();resize((ratio || list.clientHeight/shell.clientHeight)+(e.key==='ArrowUp'?-.05:.05))}})
      contents.push(divider)
    }
    // If a folder is folded, an attached tab is still reachable via its bookmark path.
    const tabHeader = h('div','ws-section-head'); tabHeader.append(h('strong','ws-main','Open tabs'),h('small','ws-selection-count',selected.size>1?`${selected.size} selected`:''),btn('+','New tab in workspace identity',()=>run('newTab')))
    const tabList = h('div','ws-scroll ws-tabs'); tabList.id='workspace-tabs'
    // Keep the active bookmark as the first row of the same scrolling list.
    // No separate fixed strip, search box or section heading when collapsed.
    if (!ws.bookmarksVisible && active?.bookmarkId) renderTab(active,[],tabList)
    for (const t of projection.roots) renderTab(t,[],tabList)
    const detach = item => { if(item.kind==='bookmark'&&item.tabId)run('detach',{tabId:item.tabId}); else if(item.kind==='tab'&&(item.ids?.length??1)===1)run('moveTab',{tabId:item.id,parentId:null}) }
    dropOn(tabHeader,detach); dropOn(tabList,detach)
    if (ws.bookmarksVisible) contents.push(tabHeader)
    contents.push(tabList)
    shell.replaceChildren(...contents)
    if (searchSelection && ws.bookmarksVisible) {
      const input = shell.querySelector('.ws-search')
      input?.focus({ preventScroll: true }); input?.setSelectionRange(...searchSelection)
    }
    for (const el of shell.querySelectorAll('.ws-scroll')) el.scrollTop = scrolls[el.id]??0
    updateSelection()
  }
  shell.addEventListener('dragend',clearDrag)
  document.addEventListener('pointerdown', e=>{if(menu&&!menu.contains(e.target))closeMenu()})
  document.addEventListener('keydown', e=>{if(e.key==='Escape'&&menu){e.preventDefault();closeMenu();return}})
  shell.addEventListener('keydown',e=>{if(e.key==='Escape'&&!editing){selected.clear();anchor=null;updateSelection()}e.stopPropagation()})
  browser.runtime.onMessage.addListener(m=>{
    if(m?.windowId!==win.id)return
    if(m.workspaceCommandResult){error=m.error??'';lastKey='';schedule()}
    else if(m.workspaceChanged)schedule()
  })
  refresh()
}
