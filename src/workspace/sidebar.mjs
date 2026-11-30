import { DEFAULT_CONTAINER, projectTabs, isBlank } from './core.mjs'
const shell = document.getElementById('workspace-shell')
const classic = document.getElementById('root_container')
const win = await browser.windows.getCurrent()
if (shell && win.type === 'normal' && !win.incognito) init()

function init() {
  let state, error = '', timer, loading = false, refreshAgain = false, lastKey = '', launcher = false, editing = false
  let classicMode = false, search = '', drag = null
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
    try { const result = await msg(action, arg); if (result?.error) throw Error(result.error) }
    catch (err) { error = String(err.message ?? err) }
    lastKey = ''; schedule()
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
      if (key !== lastKey && !editing) { lastKey = key; render() }
    } catch (err) {
      if (!state) {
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
  function startDrag(e, item) {
    drag = item; e.dataTransfer.effectAllowed = 'copyMove'
    e.dataTransfer.setData('application/x-workspace-item', JSON.stringify(item))
  }
  function dropOn(el, handler) {
    el.addEventListener('dragover', e => { if (drag) { e.preventDefault(); e.stopPropagation(); el.classList.add('ws-drop') } })
    el.addEventListener('dragleave', () => el.classList.remove('ws-drop'))
    el.addEventListener('drop', e => {
      if (!drag) return
      e.preventDefault(); e.stopPropagation(); el.classList.remove('ws-drop')
      const item = drag; drag = null; handler(item)
    })
  }
  function render() {
    if (!state) return
    const { workspace: ws, root, tabs, identities, workspaces } = state
    const projection = projectTabs(tabs)
    const active = tabs.find(t => t.active)
    const identityName = id => identities.find(i => i.cookieStoreId === id)?.name ?? (id === DEFAULT_CONTAINER ? 'Default identity' : 'Missing identity')
    const scrolls = Object.fromEntries([...shell.querySelectorAll('.ws-scroll')].map(e => [e.id,e.scrollTop]))
    const header = h('header', 'ws-header'), label = h('div', 'ws-heading')
    label.append(h('strong', '', ws.name), h('small', '', identityName(ws.containerId)))
    header.append(label, btn('▾', 'Workspace launcher and settings', () => { launcher = !launcher; render() }))
    if (classic) header.append(btn('⋯', 'Switch to classic Sidebery', switchClassic))
    const contents = [header]
    if (error) contents.push(h('p', 'ws-error', error))
    const wrong = tabs.filter(t => t.cookieStoreId !== ws.containerId)
    if (wrong.length) contents.push(h('p', 'ws-warning', `${wrong.length} tab(s) use another identity. They are not silently reopened.`))
    const setup = ws.fresh && !tabs.some(t => !isBlank(t.url)) && !root.children?.length
    if (setup || launcher) {
      const section = h('section', 'ws-launcher')
      section.append(field('Rename', ws.name === 'Untitled workspace' ? '' : ws.name, name => run('rename', { name }), 'Workspace name'))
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
        if (!setup && w.status !== 'open') continue
        const row = h('div', 'ws-line')
        row.append(btn(w.name, `${w.status}: ${w.name} · ${identityName(w.containerId)}`, () => run('restore', { workspaceId: w.id }), 'ws-main'), h('small', '', w.status))
        if (w.status === 'closed') row.append(btn('↧', 'Archive workspace', () => run('archive', { workspaceId: w.id })))
        if (w.status !== 'open') row.append(btn('×', 'Delete workspace metadata; keep bookmarks', () => {
          if (confirm(`Delete workspace ${w.name}? Native bookmarks and its container will be retained.`)) run('deleteWorkspace', { workspaceId: w.id })
        }))
        list.append(row)
      }
      if (!list.childElementCount) list.append(h('small', 'ws-note', 'No other workspaces.'))
      section.append(list, btn('Close workspace', 'Save and close this workspace', () => run('closeWorkspace')))
      contents.push(section)
    }
    const bar = h('div', 'ws-section-head')
    bar.append(btn(`${ws.bookmarksVisible ? '▾' : '▸'} Bookmarks`, ws.bookmarksVisible ? 'Collapse bookmarks and close inactive bookmark tabs' : 'Expand bookmarks', () => run('toggle'), 'ws-main'))
    bar.append(btn('★+', 'Save active tab in workspace bookmarks', () => active && run('saveTab', { tabId: active.id })))
    const newFolder = btn('+▱', 'Create a bookmark folder', () => {
      const form = field('Create folder', '', name => run('folder', { name }), 'Folder name'); bar.after(form); form.querySelector('input').focus()
    })
    bar.append(newFolder)
    dropOn(bar, item => item.kind === 'tab' ? run('saveTab', { tabId: item.id, parentId: root.id }) : run('moveBookmark', { bookmarkId: item.id, parentId: root.id }))
    contents.push(bar)
    const renderTab = (t, level, host, seen = new Set()) => {
      if (seen.has(t.id)) return
      seen.add(t.id)
      const children = projection.children.get(t.id) ?? []
      const row = h('div', `ws-line ws-tab${t.active ? ' ws-active' : ''}`)
      row.style.paddingInlineStart = `${Math.min(level,12)*12+4}px`
      row.draggable = true; row.addEventListener('dragstart', e => startDrag(e, { kind:'tab', id:t.id }))
      if (children.length) row.append(btn(t.folded ? '▸' : '▾', 'Toggle child tabs', () => run('foldTab', { tabId: t.id })))
      else row.append(h('span', 'ws-indent', ''))
      if (t.bookmarkId) row.append(h('span', 'ws-live', '●'))
      else if (t.favIconUrl && /^(https?:|data:image\/|moz-anno:)/.test(t.favIconUrl)) {
        const icon = h('img','ws-favicon'); icon.src = t.favIconUrl; icon.alt = ''; icon.draggable = false; row.append(icon)
      } else row.append(h('span', 'ws-icon', t.discarded ? '○' : '◇'))
      const main = btn(t.title || t.url || 'New tab', t.url || 'New tab', () => run('activate', { tabId:t.id }), 'ws-main')
      if (t.active) main.setAttribute('aria-current','page')
      row.append(main, btn('+', 'New child tab', () => run('newTab', { parentId:t.id }), 'ws-row-action'), btn('×', 'Close tab', () => run('closeTab', { tabId:t.id }), 'ws-row-action'))
      dropOn(row, item => { if (item.kind === 'tab') run('moveTab', {tabId:item.id,parentId:t.id}) })
      host.append(row)
      if (!t.folded) for (const child of children) renderTab(child, level+1, host, seen)
    }
    const liveFolderIds = new Set()
    function collectLiveFolders(node) {
      const hasLiveChild = node.children?.map(collectLiveFolders).some(Boolean) ?? false
      if (hasLiveChild) liveFolderIds.add(node.id)
      return hasLiveChild || projection.attached.has(node.id)
    }
    collectLiveFolders(root)
    const renderBookmark = (b, level, host) => {
      if (b.type === 'separator') return
      const folder = !b.url, t = projection.attached.get(b.id)
      const row = h('div', `ws-line ws-bookmark${t?.active?' ws-active':''}`)
      row.style.paddingInlineStart = `${Math.min(level,12)*12+4}px`
      row.draggable = true; row.addEventListener('dragstart', e => startDrag(e, {kind:'bookmark',id:b.id,tabId:t?.id}))
      if (folder) {
        const expanded = ws.expanded.includes(b.id) || liveFolderIds.has(b.id) || !!search
        row.append(btn(expanded?'▾':'▸', 'Toggle folder', () => run('expand',{bookmarkId:b.id})), btn(b.title || 'Folder', b.title || 'Folder', () => run('expand',{bookmarkId:b.id}), 'ws-main'))
        row.append(btn('+▱','Create nested folder', () => { const form = field('Create folder','',name=>run('folder',{name,parentId:b.id}),'Folder name'); row.after(form); form.querySelector('input').focus() }, 'ws-row-action'))
        dropOn(row, item => item.kind==='tab'?run('saveTab',{tabId:item.id,parentId:b.id}):run('moveBookmark',{bookmarkId:item.id,parentId:b.id}))
        host.append(row)
        if (expanded) for (const child of b.children ?? []) renderBookmark(child, level+1, host)
      } else {
        if (search && !`${b.title} ${b.url}`.toLowerCase().includes(search.toLowerCase()) && !t) return
        row.append(h('span',t?'ws-live':'ws-icon',t?'●':'☆'),btn(b.title || b.url,b.url,()=>run('openBookmark',{bookmarkId:b.id}),'ws-main'))
        if (t && projection.children.get(t.id)?.length) row.append(btn(t.folded?'▸':'▾','Toggle child tabs',()=>run('foldTab',{tabId:t.id}),'ws-row-action'))
        if (t) row.append(btn('+','New child tab',()=>run('newTab',{parentId:t.id}),'ws-row-action'),btn('×','Close live tab; retain bookmark',()=>run('closeTab',{tabId:t.id}),'ws-row-action'))
        host.append(row)
        if (t && !t.folded) for (const child of projection.children.get(t.id) ?? []) renderTab(child,level+1,host)
      }
    }
    if (ws.bookmarksVisible) {
      const input = h('input','ws-search'); input.placeholder = 'Search bookmarks'; input.value = search; input.setAttribute('aria-label','Search bookmarks')
      const list = h('div','ws-scroll ws-bookmarks'); list.id='workspace-bookmarks'
      const populate = () => { list.replaceChildren(); for (const b of root.children??[]) renderBookmark(b,0,list); if (!list.childElementCount) list.append(h('p','ws-note','Drag tabs here to save them.')) }
      input.addEventListener('input',()=>{search=input.value;populate()})
      input.addEventListener('focus',()=>editing=true); input.addEventListener('blur',()=>{editing=false;schedule()})
      populate(); contents.push(input,list)
      const divider = h('div','ws-divider'); divider.setAttribute('role','separator'); divider.setAttribute('aria-label','Resize bookmark section'); divider.setAttribute('aria-orientation','horizontal'); divider.tabIndex=0
      let ratio = Number(sessionStorage.getItem(`workspace-shelf:${ws.id}`)) || 0.4
      list.style.flexBasis = `${ratio*100}%`
      const resize = next => { ratio = Math.max(.15,Math.min(.7,next)); list.style.flexBasis=`${ratio*100}%`; sessionStorage.setItem(`workspace-shelf:${ws.id}`,String(ratio)) }
      divider.addEventListener('pointerdown',e=>{divider.setPointerCapture(e.pointerId);e.preventDefault()})
      divider.addEventListener('pointermove',e=>{if(divider.hasPointerCapture(e.pointerId))resize((e.clientY-list.getBoundingClientRect().top)/shell.clientHeight)})
      divider.addEventListener('keydown',e=>{if(e.key==='ArrowUp'||e.key==='ArrowDown'){e.preventDefault();resize(ratio+(e.key==='ArrowUp'?-.05:.05))}})
      contents.push(divider)
    } else if (active?.bookmarkId) {
      const top = h('div','ws-current'); renderTab(active,0,top); contents.push(top)
    }
    // If a folder is folded, an attached tab is still reachable via its bookmark path.
    const tabHeader = h('div','ws-section-head'); tabHeader.append(h('strong','ws-main','Open tabs'),btn('+','New tab in workspace identity',()=>run('newTab')))
    const tabList = h('div','ws-scroll ws-tabs'); tabList.id='workspace-tabs'
    for (const t of projection.roots) renderTab(t,0,tabList)
    const detach = item => { if(item.kind==='bookmark'&&item.tabId)run('detach',{tabId:item.tabId}); else if(item.kind==='tab')run('moveTab',{tabId:item.id,parentId:null}) }
    dropOn(tabHeader,detach); dropOn(tabList,detach)
    contents.push(tabHeader,tabList)
    shell.replaceChildren(...contents)
    for (const el of shell.querySelectorAll('.ws-scroll')) el.scrollTop = scrolls[el.id]??0
  }
  shell.addEventListener('dragend',()=>{drag=null;shell.querySelectorAll('.ws-drop').forEach(el=>el.classList.remove('ws-drop'))})
  shell.addEventListener('keydown',e=>e.stopPropagation())
  browser.runtime.onMessage.addListener(m=>{if(m?.workspaceChanged&&m.windowId===win.id)schedule()})
  refresh()
}
