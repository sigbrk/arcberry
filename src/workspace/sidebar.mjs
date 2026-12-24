import { DEFAULT_CONTAINER, projectSidebarRows, collapsedTabDescendantCount, isBlank, domainOf, hasIdentityMismatchWarning, flattenBookmarks, faviconOrigin, normalizeAppearance, folderColors, displayFolderColor, tabDescendants, liveTabBranch, branchShortcutApplies, flattenTabBranch, captureDragSelection, resolveDragSelection, bookmarkSaveMode, bookmarkSaveIntent, selectionRowKeyResolver, sidebarSelectionRange, bookmarkToggleSelection, bookmarkSelectionClaimApplies, workspacePickerChoices, workspaceTransferSelection } from './core.mjs'
const shell = document.getElementById('workspace-shell')
const classic = document.getElementById('root_container')
const win = await browser.windows.getCurrent()
if (shell && win.type === 'normal' && !win.incognito) init()

function init() {
  let state, error = '', status = '', timer, loading = false, refreshAgain = false, lastKey = '', launcher = false, editing = false
  let classicMode = false, drag = null, menu = null, deleteTarget = null
  let picker = null, pickerSequence=0, pendingMerge = null, pendingIdentity = null, renameOpen = false
  let namePrompt=null, namePromptSequence=0
  const otherPanelSelector='.ws-confirm-delete,.ws-launcher,.ws-rename-form'
  const contextualPanelSelector=otherPanelSelector+',.ws-name-form'
  let selected = new Set(), anchor = null, visibleOrder = [], followActiveAnchor = false, branchSelection=false
  let branchShortcutRoot=null, bookmarkSelectionOwner=null, renderedBookmarks=new Map()
  let previousActive=null, previousWorkspace=null, previousShelf=null, previousPanelKey='', lastTitle=null
  let activationIntent=0, activeSignalRevision=0, lastActiveSignal=null, heldPointer=null, pointerReleaseTimer
  let disclosureAnchor=null, folderEditAnchor=null, mismatchReveal=null
  let navigationPort=null,lastPublishedNavigation=null
  let bulkTarget=null, bulkText='', bulkBusy=false
  const peekFolders=new Map()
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
  function publishNavigationOrder(available=!classicMode&&!shell.hidden&&!!state){
    if(!browser.runtime.connect)return
    const message=available?{
      windowId:win.id,workspaceId:state.workspace.id,activeTabId:state.tabs.find(t=>t.active)?.id??null,
      tabIds:[...new Set(visibleOrder.filter(key=>key.startsWith('t:')).map(key=>Number(key.slice(2))))],pickerId:picker?.id??null
    }:{windowId:win.id,available:false}
    const key=JSON.stringify(message)
    if(navigationPort&&key===lastPublishedNavigation)return
    try{
      if(!navigationPort){
        const port=browser.runtime.connect({name:'arcbery-visible-navigation'})
        navigationPort=port
        port.onDisconnect.addListener(()=>{if(navigationPort===port){navigationPort=null;lastPublishedNavigation=null}})
        port.onMessage?.addListener(m=>{
          if(navigationPort!==port)return
          if(m?.workspaceSelectBranchShortcut)selectTabBranch(m)
          else if(m?.workspacePickerShortcut)openShortcutPicker(m)
          else if(m?.workspacePickerStep&&m.workspaceId===state?.workspace.id&&m.pickerId===picker?.id)picker.step?.(m.direction)
        })
      }
      navigationPort.postMessage(message);lastPublishedNavigation=key
    }catch{navigationPort=null;lastPublishedNavigation=null}
  }
  function beginDisclosure(key) {
    return disclosureAnchor={key,workspaceId:state.workspace.id,settled:false}
  }
  function paintActive(tabId,workspaceId){
    if(!state||state.workspace.id!==workspaceId)return
    if(branchShortcutRoot!==tabId)branchShortcutRoot=null
    if(bookmarkSelectionOwner!==tabId)bookmarkSelectionOwner=null
    lastActiveSignal={tabId,workspaceId};activeSignalRevision++
    if(state.tabs.some(t=>t.id===tabId))for(const t of state.tabs)t.active=t.id===tabId
    for(const row of shell.querySelectorAll('[data-tab-id]')){
      const active=Number(row.dataset.tabId)===tabId
      row.classList.toggle('ws-active',active)
      const label=row.querySelector('.ws-main')
      if(active)label?.setAttribute('aria-current','page');else label?.removeAttribute('aria-current')
    }
  }
  async function run(action, arg) {
    const activation=action==='activate'?++activationIntent:null,signalBefore=activeSignalRevision
    const workspaceId=state?.workspace.id
    if(activation!==null)arg={...arg,workspaceId}
    const disclosure=action==='expand'||action==='dismissFolderPeek'?beginDisclosure(bookmarkKey(arg.bookmarkId)):
      action==='foldTab'?beginDisclosure(tabKey(arg.tabId)):null
    error = ''; status = ''
    let ok = false
    if(['closeTab','closeTabs'].includes(action)&&state?.tabs.some(t=>t.protected&&(arg?.includeDescendants?tabDescendants(state.tabs,arg?.tabIds??[arg?.tabId]):new Set(arg?.tabIds??[arg?.tabId])).has(t.id))) {
      if(!window.confirm('Close protected tab(s)?'))return false
      arg={...arg,confirmed:true}
    }
    try {
      const result=await msg(action,arg)
      if(activation!==null&&(activation!==activationIntent||result?.superseded||state?.workspace.id!==workspaceId))return false
      if(result?.error)throw Error(result.error)
      // The native event normally paints first. Retain the ack fallback for
      // older/mock backgrounds, but never overwrite a newer native event.
      if(activation!==null&&activeSignalRevision===signalBefore)paintActive(arg.tabId,workspaceId)
      if(result?.skippedBlank)report(`${result.skippedBlank} blank tab(s) left open.`)
      if(result?.fallback)report(`${result.fallback} tab(s) restored from URL only.`)
      ok=true
    }catch(err){
      if(activation!==null&&activation!==activationIntent)return false
      error=String(err.message??err)
    }
    if(disclosure)disclosure.settled=true
    lastKey = ''; schedule(true); return ok
  }
  // Locate only a currently mismatched tab. Activating it must never imply
  // consent to replace it or change the workspace's container.
  async function goToMismatch(tabId) {
    if(!state.tabs.some(t=>t.id===tabId&&hasIdentityMismatchWarning(t,state.workspace.containerId)))return
    const request=mismatchReveal={workspaceId:state.workspace.id,tabId,ready:false}
    const ok=await run('activate',{tabId})
    if(mismatchReveal!==request)return
    if(!ok){mismatchReveal=null;return}
    request.ready=true;lastKey='';schedule(true)
  }
  let statusTimer
  function report(text) {clearTimeout(statusTimer);status=text;statusTimer=setTimeout(()=>{if(status===text){status='';lastKey='';schedule()}},4500)}
  // A continuous stream of loading events must not postpone painting forever.
  // User-command completions supersede an already scheduled passive refresh.
  function schedule(immediate=false) {
    if(immediate===true){clearTimeout(timer);timer=undefined}
    if(timer!==undefined)return
    timer=setTimeout(()=>{timer=undefined;void refresh()},immediate===true?0:60)
  }
  async function refresh() {
    if (loading) { refreshAgain = true; return }
    loading = true
    const activeAtRequest=activeSignalRevision
    // Keep the anchor through any state read that started before the command
    // completed. A later read is guaranteed to include the disclosure result.
    const completedDisclosure=disclosureAnchor?.settled?disclosureAnchor:null
    const completedFolderEdit=folderEditAnchor?.settled?folderEditAnchor:null
    const completedReveal=mismatchReveal?.ready?mismatchReveal:null
    try {
      const next = await msg('state',{knownTreeRevision:state?.treeRevision,knownFaviconRevision:state?.faviconRevision})
      if (!next || next.error) throw Error(next?.error ?? 'Workspace background is not ready.')
      if (next.unmanaged) {publishNavigationOrder(false);return}
      // A state request begun before a native activation may return old
      // active flags after its slow session reads. The newer signal wins.
      if(activeSignalRevision!==activeAtRequest&&lastActiveSignal?.workspaceId===next.workspace.id&&next.tabs.some(t=>t.id===lastActiveSignal.tabId)){
        for(const t of next.tabs)t.active=t.id===lastActiveSignal.tabId
      }
      if(!next.root && next.treeRevision===state?.treeRevision)next.root=state.root
      if(!next.favicons && next.faviconRevision===state?.faviconRevision)next.favicons=state?.favicons
      // A live bookmark may become an unopened bookmark (or vice versa)
      // during asynchronous tab events. Preserve its logical selection.
      if(state?.workspace.id===next.workspace.id){
        const resolve=selectionRowKeyResolver(next.tabs,new Map(state.tabs.filter(t=>t.bookmarkId).map(t=>[tabKey(t.id),t.bookmarkId])))
        selected=new Set([...selected].map(resolve));anchor=resolve(anchor)
      }
      state = next
      if (!classicMode) { shell.hidden = false; document.body.classList.add('workspace-mode') }
      // Do not destroy controls on irrelevant session writes.
      const { snapshot, updated, ...workspace } = next.workspace
      const key = JSON.stringify([workspace, next.tabs, next.treeRevision??next.root, next.identities, next.workspaces.map(({updated,...w})=>w), next.undoAvailable, next.redoAvailable, next.domainRoutes, next.navigationSafeMode, next.navigationRecording, next.appearance, next.bookmarkPageTitles, next.folderColors, next.peekFolders, next.transactions, next.faviconRevision, error, status])
      // A read begun after activation completed can retire a stale reveal
      // (for example if the target closed or the user switched tabs again).
      if(completedReveal&&mismatchReveal===completedReveal&&(next.workspace.id!==completedReveal.workspaceId||!next.tabs.some(t=>t.id===completedReveal.tabId&&t.active)))mismatchReveal=null
      if ((key !== lastKey||mismatchReveal?.ready) && !editing && !drag && !menu && heldPointer===null) { lastKey = key; render() }
      if(completedDisclosure&&disclosureAnchor===completedDisclosure&&!editing&&!drag&&!menu&&heldPointer===null)disclosureAnchor=null
      if(completedFolderEdit&&folderEditAnchor===completedFolderEdit&&!editing&&!drag&&!menu&&heldPointer===null)folderEditAnchor=null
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
    if(classicMode){picker=null;branchShortcutRoot=null;bookmarkSelectionOwner=null;publishNavigationOrder(false)}
    else {publishNavigationOrder();schedule()}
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
  // Keep naming prompts in the ordinary contextual-pane render path. Reuse
  // the form node across passive redraws so an unfinished name is not lost.
  function openNamePrompt(kind,label,inputLabel,cancelLabel,onSubmit) {
    const form=h('form',`ws-form ws-name-form ws-${kind}-form`),input=h('input'),submit=h('button','',label)
    input.placeholder='Folder name';input.required=true;input.setAttribute('aria-label',inputLabel);submit.type='submit'
    const prompt={key:++namePromptSequence,kind,workspaceId:state.workspace.id,form}
    let busy=false
    const close=()=>{if(namePrompt!==prompt)return;namePrompt=null;editing=false;render();schedule()}
    const cancel=btn('×',cancelLabel,()=>{if(!busy)close()})
    form.append(input,submit,cancel)
    form.addEventListener('focusin',()=>{editing=true})
    form.addEventListener('focusout',e=>{if(!busy&&!form.contains(e.relatedTarget)){editing=false;schedule()}})
    form.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();if(!busy)close()}})
    form.addEventListener('submit',async e=>{
      e.preventDefault();if(busy||namePrompt!==prompt)return
      const name=input.value.trim();if(!name){input.focus();return}
      if(state.workspace.id!==prompt.workspaceId){close();return}
      busy=true;editing=true;submit.disabled=true;cancel.disabled=true
      const folderEdit=folderEditAnchor={workspaceId:prompt.workspaceId,settled:false}
      try{await onSubmit(name)}finally{folderEdit.settled=true;close()}
    })
    namePrompt=prompt;render();input.focus({preventScroll:true})
  }
  function closeMenu() {
    menu?.remove(); menu = null; schedule()
  }
  function contextMenu(e, items, {bottom=false} = {}) {
    e.preventDefault(); e.stopPropagation(); closeMenu()
    menu = h('div', 'ws-menu'); menu.setAttribute('role', 'menu')
    for (const [label, action] of items) {
      const item = btn(label, label, () => { closeMenu(); action() }, 'ws-menu-item')
      item.setAttribute('role', 'menuitem'); menu.append(item)
    }
    document.body.append(menu)
    menu.style.left = `${Math.max(4, Math.min(e.clientX, innerWidth - menu.offsetWidth - 4))}px`
    menu.style.top = `${Math.max(4, Math.min(e.clientY, innerHeight - menu.offsetHeight - 4))}px`
    if(bottom){menu.lastElementChild?.focus();menu.scrollTop=menu.scrollHeight}
    else menu.firstElementChild?.focus()
  }
  const tabKey = id => `t:${id}`
  const bookmarkKey = id => `b:${id}`
  const selectionArgs = () => ({tabIds:[...selected].filter(k=>k.startsWith('t:')).map(k=>Number(k.slice(2))),
    bookmarkIds:[...selected].filter(k=>k.startsWith('b:')).map(k=>k.slice(2))})
  function updateSelection() {
    const resolve=selectionRowKeyResolver(state?.tabs??[],renderedBookmarks)
    for (const row of shell.querySelectorAll('[data-selection-key]')) {
      const value = selected.has(resolve(row.dataset.selectionKey))
      row.classList.toggle('ws-selected', value)
      row.setAttribute('aria-selected', String(value))
    }
    const count = shell.querySelector('.ws-selection-count')
    if (count) {count.hidden=selected.size<2;count.textContent=`${selected.size} selected`;count.title=`${selected.size} selected · Click for actions; Escape clears`}
  }
  function selectItem(e, key, activate) {
    branchShortcutRoot=null;bookmarkSelectionOwner=null
    const resolve=selectionRowKeyResolver(state.tabs,renderedBookmarks)
    key=resolve(key)
    if (e.shiftKey) {
      // Both live and unopened page rows extend from the current visible
      // active tab when no explicit anchor exists. A folder can start its
      // own selection. Resolve through load/unload events mid-gesture.
      const order=[...new Set(visibleOrder.map(resolve))]
      const range=sidebarSelectionRange(state.tabs,state.root,order,anchor,key)
      followActiveAnchor = false
      if (!e.metaKey && !e.ctrlKey) { selected.clear();branchSelection=false }
      for (const item of range.keys) selected.add(item)
      anchor = range.anchor
    } else if (e.metaKey || e.ctrlKey) {
      followActiveAnchor = false
      if (selected.has(key)) selected.delete(key); else selected.add(key)
      anchor = key
    } else {
      selected = new Set([key]); anchor = key; followActiveAnchor=key.startsWith('t:');branchSelection=false; activate()
    }
    updateSelection()
    // macOS mouse clicks need not focus buttons, and modifier selection
    // does not activate a native tab. Give the range an explicit keyboard
    // focus owner so the close command can find the focused sidebar.
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      // Firefox on macOS can retain native page focus even though the
      // selection gesture reached the sidebar. Bind the explicit Cmd+D
      // selection to this active tab until blur/activation/selection change.
      if(!document.hasFocus())window.focus()
      shell.querySelector('.ws-content')?.focus({preventScroll:true})
      if(selected.size)bookmarkSelectionOwner=state.tabs.find(t=>t.active)?.id??null
    }else if(e.target.closest?.('.ws-folder-row'))shell.querySelector('.ws-content')?.focus({preventScroll:true})
  }
  function selectTab(e, tab, activate) { selectItem(e,tabKey(tab.id),activate) }
  function selectForContext(key) {
    bookmarkSelectionOwner=null
    if (!selected.has(key)) { selected = new Set([key]); anchor = key; followActiveAnchor=false;branchSelection=false;branchShortcutRoot=null; updateSelection() }
  }
  function clearSelection() { selected.clear(); anchor=null; followActiveAnchor=false;branchSelection=false;branchShortcutRoot=null;bookmarkSelectionOwner=null; updateSelection() }
  function selectTabBranch(request){
    if(!state||classicMode||shell.hidden||request.workspaceId!==state.workspace.id||editing||drag)return
    const focused=document.hasFocus()
    if(focused&&document.activeElement?.closest('input,textarea,select,[contenteditable=true]'))return
    // An explicit live row selected in the focused sidebar takes precedence.
    // When invoked from the webpage, use the native active tab at keypress.
    const key=focused&&anchor?.startsWith('t:')&&selected.has(anchor)?anchor:null
    const tabId=key?Number(key.slice(2)):request.tabId??state.tabs.find(t=>t.active)?.id
    const plan=liveTabBranch(state.tabs.filter(t=>t.url!==setupUrl),tabId,state.workspace.bookmarksVisible)
    if(!plan)return
    closeMenu();bookmarkSelectionOwner=null
    selected=new Set(plan.branch.map(t=>tabKey(t.id)));anchor=tabKey(tabId);followActiveAnchor=false;branchSelection=true
    // window.focus() only focuses the extension's DOM in some Firefox
    // configurations. Keep the explicit global selection tied to the
    // active native root, not to a stale ordinary sidebar selection.
    branchShortcutRoot=tabId===(request.tabId??state.tabs.find(t=>t.active)?.id)?tabId:null
    updateSelection()
    if(!focused)window.focus()
    shell.querySelector('.ws-content')?.focus({preventScroll:true})
  }
  function selectionShortcutAvailable(m){
    if(!state||classicMode||shell.hidden)return false
    return document.hasFocus()||branchSelection&&branchShortcutApplies(branchShortcutRoot,m.activeTabId,selected,state.tabs)
  }
  const selectionKey = () => JSON.stringify([...selected].sort())
  function closeSelectionArgs() {
    const args={...selectionArgs(),workspaceId:state.workspace.id,selectionKey:selectionKey()}
    const included=new Set(args.tabIds)
    if(state.tabs.some(t=>t.protected&&included.has(t.id))){
      if(!window.confirm('Close protected tab(s)?'))return {ignore:true}
      args.confirmed=true
    }
    return args
  }
  function finishCloseSelection(result,key,workspaceId) {
    if(state?.workspace.id!==workspaceId)return
    if(selectionKey()===key)clearSelection()
    if(result)report(`Closed ${result.closed} tabs · Unloaded ${result.unloaded} tabs · ${result.remaining} retained${Object.keys(result.reasons??{}).length?' ('+Object.entries(result.reasons).map(([reason,n])=>`${n} ${reason}`).join(', ')+')':''}.`)
  }
  async function closeSelectedItems() {
    const args=closeSelectionArgs();if(args.ignore)return
    error='';status=''
    try{const r=await msg('closeSelection',args);if(r?.error)throw Error(r.error);finishCloseSelection(r,args.selectionKey,args.workspaceId)}
    catch(err){error=String(err.message??err)}
    lastKey='';schedule(true)
  }

  async function groupSelected(args=selectionArgs(),forceFolder=false) {
    const {mode,canGroup}=bookmarkSaveMode(state.tabs,state.root,args)
    if(forceFolder?!canGroup:mode==='none')return
    args={...args,source:'sidebar-menu',expectedTree:bookmarkSaveIntent(state.tabs,state.root,args)}
    if(!forceFolder&&mode==='direct'){
      if(await run('saveSelection',args))clearSelection()
      return
    }
    if(namePrompt?.kind==='group'&&namePrompt.workspaceId===state.workspace.id){namePrompt.form.querySelector('input').focus({preventScroll:true});return}
    openNamePrompt('group','Create folder','Folder name','Cancel folder creation',async name=>{
      if(await run('groupTabs',{...args,name}))clearSelection()
    })
  }
  async function copySaveDiagnostics() {
    try {
      const result=await msg('saveDiagnostics')
      if(result?.error)throw Error(result.error)
      await navigator.clipboard.writeText(result.text)
      report('Save diagnostics copied.');lastKey='';schedule()
    }catch(err){error=String(err.message??err);lastKey='';schedule()}
  }
  async function startNavigationDiagnostics() {
    // Firefox requires an actual click for the optional permission prompt.
    try { await browser.permissions?.request({permissions:['webNavigation']}) } catch {}
    try {
      const r=await msg('navigationTraceStart');if(r?.error)throw Error(r.error)
      report(r.webNavigation?'Navigation recording started.':'Recording tab events only.');lastKey='';schedule()
    }catch(err){error=String(err.message??err);lastKey='';schedule()}
  }
  async function copyNavigationDiagnostics() {
    try { const r=await msg('navigationDiagnostics');if(r?.error)throw Error(r.error);await navigator.clipboard.writeText(r.text);report('Navigation diagnostics copied.');lastKey='';schedule() }
    catch(err){error=String(err.message??err);lastKey='';schedule()}
  }
  async function copyUrl(url) {
    error='';status=''
    try {
      if(typeof url!=='string'||!url)throw Error('No URL to copy.')
      await navigator.clipboard.writeText(url)
      report('URL copied.')
    } catch(err) {error=String(err.message??err)}
    lastKey='';schedule()
  }
  async function copyMarkdown(arg) {
    error='';status=''
    try {
      const result=await msg('markdown',arg)
      if(result?.error)throw Error(result.error)
      if(!result?.text)throw Error('No links to copy.')
      await navigator.clipboard.writeText(result.text)
      report('Markdown links copied.')
    } catch(err) {error=String(err.message??err)}
    lastKey='';schedule()
  }
  async function openSettings(){
    try{await browser.runtime.openOptionsPage()}
    catch(err){error=String(err.message??err);lastKey='';schedule(true)}
  }
  function inlineEdit(row,value,label,commit,{selector='.ws-main',placeholder='',extraClass=''}={}) {
    const main=row?.querySelector(selector);if(!main||row.querySelector('.ws-inline-edit'))return
    const input=h('input',`ws-inline-edit ${extraClass}`.trim());input.value=value??'';input.placeholder=placeholder;input.setAttribute('aria-label',label)
    // Suspend row dragging during text editing so native mouse selection and
    // caret placement work without dragging the tab or bookmark itself.
    const wasDraggable=row.draggable
    if(wasDraggable)row.draggable=false
    input.addEventListener('dragstart',e=>e.stopPropagation())
    main.replaceWith(input);editing=true;input.focus();input.select();let finished=false
    const finish=async save=>{if(finished)return;finished=true;editing=false;if(wasDraggable)row.draggable=true;const val=input.value.trim();if(save&&val!==value)await commit(val);lastKey='';schedule()}
    input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();void finish(true)}else if(e.key==='Escape'){e.preventDefault();void finish(false)}e.stopPropagation()});input.addEventListener('blur',()=>void finish(true))
  }
  const bookmarkTitle=b=>state.bookmarkPageTitles?.[b.id]??b.title
  function editBookmark(b,key,row) {
    row??=[...shell.querySelectorAll('[data-bookmark-id]')].find(r=>r.dataset.bookmarkId===b.id)
    inlineEdit(row,key==='title'?bookmarkTitle(b):b[key],key==='title'?'Rename bookmark':'Edit bookmark URL',val=>val&&run('editBookmark',{bookmarkId:b.id,[key]:val}))
  }
  function editTab(t,row) {
    row??=[...shell.querySelectorAll('[data-tab-id]')].find(r=>Number(r.dataset.tabId)===t.id)
    inlineEdit(row,t.title,'Rename tab',title=>run('renameTab',{tabId:t.id,title}))
  }
  // Native click opens/toggles immediately; native dblclick renames. Reuse
  // the last clicked title element on refresh, including unopened -> live
  // transitions, so the second click still reaches the same DOM target.
  function titleClick(candidate,activate,rename,key) {
    const main=lastTitle?.key===key?lastTitle.main:candidate
    if(main!==candidate){
      for(const name of main.getAttributeNames())if(!candidate.hasAttribute(name))main.removeAttribute(name)
      for(const name of candidate.getAttributeNames())main.setAttribute(name,candidate.getAttribute(name))
      if(main.textContent!==candidate.textContent)main.textContent=candidate.textContent
    }
    main.arcberyTitle={activate,rename,key}
    if(main!==candidate)return main
    main.addEventListener('click',e=>{
      const {activate,key}=main.arcberyTitle
      if(e.detail===0||e.shiftKey||e.ctrlKey||e.metaKey||e.altKey){activate(e);return}
      if(e.detail!==1&&lastTitle?.key===key)return
      lastTitle={key,main};activate(e)
    })
    main.addEventListener('dblclick',e=>{lastTitle=null;e.preventDefault();e.stopPropagation();main.arcberyTitle.rename()})
    main.addEventListener('dragstart',()=>{lastTitle=null})
    return main
  }
  function bookmarkActions(b) {
    const nodes=flattenBookmarks(state.root),parent=nodes.get(b.parentId)??[...nodes.values()].find(n=>n.children?.some(c=>c.id===b.id)),siblings=parent?.children??[],index=siblings.findIndex(n=>n.id===b.id)
    return [['Rename…',()=>editBookmark(b,'title')],...(b.url?[
      Object.hasOwn(state.bookmarkPageTitles??{},b.id)?['Keep current title',()=>run('editBookmark',{bookmarkId:b.id,title:bookmarkTitle(b)})]:['Follow page title',()=>run('editBookmark',{bookmarkId:b.id,followTitle:true})],
      ['Edit saved URL…',()=>editBookmark(b,'url')]]:[]),
      ...(index>0?[['Move up',()=>run('moveBookmark',{bookmarkId:b.id,parentId:parent.id,index:index-1})]]:[]),
      ...(index>=0&&index<siblings.length-1?[['Move down',()=>run('moveBookmark',{bookmarkId:b.id,parentId:parent.id,index:index+1})]]:[])]
  }
  function openPicker(mode,arg={}){
    if(!state||classicMode||shell.hidden||editing||drag||picker?.busy||bulkBusy||bulkTarget)return
    closeMenu();launcher=false;pendingMerge=null;pendingIdentity=null;renameOpen=false;deleteTarget=null
    picker={id:++pickerSequence,mode,sourceWorkspaceId:state.workspace.id,arg:structuredClone(mode==='move'?workspaceTransferSelection(state.tabs,arg):arg),query:'',selectedId:null,busy:false,error:''}
    // The picker owns keyboard navigation while visible, but never changes
    // the source selection or activates a tab just to obtain focus.
    render()
    if(!document.hasFocus())window.focus()
    focusPickerSearch()
    // Some Firefox versions focus only the sidebar DOM, not native chrome.
    // Keep the keyboard-only fallback visible until native focus arrives.
    setTimeout(updatePickerFocusHint,100)
  }
  function updatePickerFocusHint(){const hint=shell.querySelector('.ws-picker-focus-hint');if(hint)hint.hidden=document.hasFocus()}
  function focusPickerSearch(){if(picker&&!picker.busy){shell.querySelector('.ws-picker-search')?.focus({preventScroll:true});updatePickerFocusHint()}}
  function offerTransfer(arg){openPicker('move',arg)}
  function openShortcutPicker(m){
    if(!state||m.workspaceId!==state.workspace.id||!['move','switch'].includes(m.mode)||editing||drag||picker?.busy)return
    if(picker?.mode===m.mode){if(!document.hasFocus())window.focus();focusPickerSearch();return}
    if(m.mode==='switch'){openPicker('switch');return}
    const ownsSelection=document.activeElement===shell.querySelector('.ws-content')&&bookmarkSelectionClaimApplies(bookmarkSelectionOwner,m.activeTabId,state.tabs)
    const explicit=m.allowSelection&&(selectionShortcutAvailable(m)||ownsSelection)&&selected.size&&
      !(selected.size===1&&followActiveAnchor&&[...selected][0].startsWith('t:'))
    const activeId=m.activeTabId??state.tabs.find(t=>t.active)?.id
    // A newly opened or webpage-focused sidebar must not use stale selections.
    const source=explicit?selectionArgs():{tabIds:Number.isInteger(activeId)?[activeId]:[]}
    if(!source.tabIds?.length&&!source.bookmarkIds?.length)return
    openPicker('move',source)
  }
  function cancelPicker(){
    if(!picker||picker.busy)return
    picker=null;render();shell.querySelector('.ws-content')?.focus({preventScroll:true})
  }
  function workspacePickerPanel(identityName){
    const request=picker,ws=state.workspace,move=request.mode==='move',newOnly=!!request.arg.newOnly
    const panel=h('section','ws-confirm-delete ws-workspace-picker')
    panel.setAttribute('role','group');panel.setAttribute('aria-label',move?'Move to workspace':'Switch workspace')
    const heading=move?(newOnly?'Create workspace from folder':'Move to workspace'):'Switch workspace'
    panel.append(h('p','ws-picker-heading',heading))
    const search=h('input','ws-picker-search');search.type='search';search.placeholder='Search workspaces…';search.value=request.query
    search.setAttribute('role','combobox');search.setAttribute('aria-label','Search workspaces');search.setAttribute('aria-autocomplete','list');search.setAttribute('aria-expanded','true')
    const list=h('div','ws-picker-results');list.id='ws-picker-results';list.setAttribute('role','listbox');list.setAttribute('aria-label','Matching workspaces');search.setAttribute('aria-controls',list.id)
    const warning=h('small','ws-warning','Different identity: tabs reopen unloaded or reload.')
    const errorNote=h('small','ws-error',request.error);errorNote.hidden=!request.error;errorNote.setAttribute('role','alert')
    const actions=h('div','ws-line ws-picker-actions')
    const confirm=btn(move?(newOnly?'Create workspace':'Move'):'Switch',move?(newOnly?'Confirm workspace creation':'Confirm workspace transfer'):'Confirm workspace switch',()=>void submit(false),'ws-primary')
    const cancel=btn('Cancel',move?'Cancel transfer':'Cancel workspace switch',cancelPicker)
    const hints=h('small','ws-picker-hints',move?'↑ ↓ / Ctrl+K J · Enter to move · Shift+Enter to stay · Esc':'↑ ↓ / Ctrl+K J · Enter to switch · Esc')
    const focusHint=h('small','ws-picker-focus-hint ws-warning','Firefox kept focus outside the sidebar. Use F6 / Shift+F6 to focus it.');focusHint.hidden=document.hasFocus()
    actions.append(confirm,cancel);panel.append(search,list,warning,errorNote,actions,hints,focusHint)
    let choices=[]
    function update(scroll=false,reset=false){
      choices=workspacePickerChoices(state.workspaces,request.query,{includeNew:move,newOnly,currentId:ws.id})
      if(reset||!choices.some(w=>w.id===request.selectedId))request.selectedId=choices[0]?.id??null
      list.replaceChildren()
      const active=choices.find(w=>w.id===request.selectedId)
      for(const [i,w] of choices.entries()){
        const chosen=w.id===request.selectedId
        const item=h('button','ws-picker-result');item.type='button';item.tabIndex=-1;item.id='ws-picker-option-'+i
        item.dataset.workspaceId=w.id;item.setAttribute('role','option');item.setAttribute('aria-selected',String(chosen));item.disabled=request.busy
        const title=h('span','ws-picker-name',w.name),detail=h('small','ws-picker-detail',w.status==='new'?'New window':identityName(w.containerId)+' · '+w.status)
        item.append(title,detail);item.title=w.name+' · '+detail.textContent
        item.addEventListener('mousedown',e=>e.preventDefault())
        item.addEventListener('click',()=>{request.selectedId=w.id;update(true);search.focus({preventScroll:true})})
        list.append(item)
        if(chosen)search.setAttribute('aria-activedescendant',item.id)
      }
      if(!choices.length){search.removeAttribute('aria-activedescendant');list.append(h('p','ws-note','No matching workspaces.'))}
      warning.hidden=!move||!active||active.status==='new'||active.containerId===ws.containerId
      confirm.disabled=!active||request.busy;cancel.disabled=request.busy;search.disabled=request.busy
      if(scroll){const row=list.querySelector('[aria-selected="true"]');if(row){if(row.getBoundingClientRect().top<list.getBoundingClientRect().top)list.scrollTop+=row.getBoundingClientRect().top-list.getBoundingClientRect().top;else if(row.getBoundingClientRect().bottom>list.getBoundingClientRect().bottom)list.scrollTop+=row.getBoundingClientRect().bottom-list.getBoundingClientRect().bottom}}
    }
    request.step=direction=>{
      if(picker!==request||request.busy||!choices.length)return
      const i=choices.findIndex(w=>w.id===request.selectedId)
      request.selectedId=choices[(i+direction+choices.length)%choices.length].id;update(true)
    }
    async function submit(stay){
      if(picker!==request||request.busy||state.workspace.id!==request.sourceWorkspaceId)return
      const choice=choices.find(w=>w.id===request.selectedId);if(!choice)return
      request.busy=true;request.error='';update();errorNote.hidden=true
      const target={sourceWorkspaceId:request.sourceWorkspaceId,...(choice.id?{workspaceId:choice.id,expectedDestinationContainerId:choice.containerId}:{expectedDestinationContainerId:ws.containerId})}
      try{
        const result=await msg(move?'transfer':'switchWorkspace',move?{...request.arg,...target,stayInSource:stay}:target)
        if(result?.error)throw Error(result.error)
        if(picker!==request)return
        picker=null;if(move)clearSelection()
        if(result?.warning)report(result.warning)
        lastKey='';render();schedule(true)
        if(stay)shell.querySelector('.ws-content')?.focus({preventScroll:true})
      }catch(err){
        if(picker!==request)return
        request.busy=false;request.error=String(err.message??err);render();shell.querySelector('.ws-picker-search')?.focus({preventScroll:true})
      }
    }
    search.addEventListener('input',()=>{request.query=search.value;request.error='';errorNote.hidden=true;update(true,true)})
    panel.addEventListener('keydown',e=>{
      if(e.isComposing)return
      const key=e.key.toLowerCase(),direction=e.key==='ArrowUp'||e.ctrlKey&&!e.altKey&&!e.metaKey&&!e.shiftKey&&key==='k'?-1:e.key==='ArrowDown'||e.ctrlKey&&!e.altKey&&!e.metaKey&&!e.shiftKey&&key==='j'?1:0
      if(direction){e.preventDefault();e.stopPropagation();request.step(direction)}
      else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();cancelPicker()}
      else if(e.key==='Enter'&&(e.target===search||e.target===confirm||e.target.closest('.ws-picker-result'))){e.preventDefault();e.stopPropagation();if(!e.repeat)void submit(move&&e.shiftKey)}
    })
    update();return panel
  }
  function reportUnload(r){
    report(`Unloaded ${r.unloaded??0} tabs · ${r.alreadyUnloaded??0} already unloaded · ${r.remaining??0} retained${Object.keys(r.reasons??{}).length?' ('+Object.entries(r.reasons).map(([reason,n])=>`${n} ${reason}`).join(', ')+')':''}.`)
  }
  async function unloadSelectedTabs(args){
    error='';status=''
    try{
      const r=await msg('selectedTabAction',{workspaceId:state.workspace.id,...(args.includeDescendants?{tabId:args.tabId,includeDescendants:true}:{tabIds:args.tabIds}),action:'unload'})
      if(r?.error)throw Error(r.error)
      reportUnload(r)
    }catch(err){error=String(err.message??err)}
    lastKey='';schedule(true)
  }
  function tabActionMenu(args) {
    const tabs=state.tabs.filter(t=>args.tabIds.includes(t.id))
    if(!tabs.length)return []
    const suffix=tabs.length===1?'tab':`${tabs.length} tabs`,allMuted=tabs.every(t=>t.muted),allProtected=tabs.every(t=>t.protected)
    const act=(action,value)=>run('selectedTabAction',{workspaceId:state.workspace.id,tabIds:args.tabIds,action,value})
    return [[`Reload ${suffix}`,()=>act('reload')],[`Hard reload ${suffix}`,()=>act('hardReload')],
      [`Unload ${suffix}`,()=>unloadSelectedTabs(args)],
      [`${allMuted?'Unmute':'Mute'} ${suffix}`,()=>act('mute',!allMuted)],
      [allProtected?`Remove protection from ${suffix}`:`Protect ${suffix} from unloading`,()=>act('protect',!allProtected)]]
  }
  function actOnTab(tab,action) {
    if(selected.size>1&&selected.has(tabKey(tab.id)))return run('selectedTabAction',{workspaceId:state.workspace.id,tabIds:selectionArgs().tabIds,action})
    if(action==='mute')return run('muteTab',{tabId:tab.id})
    if(action==='protect')return run('protectTab',{tabId:tab.id,protected:!tab.protected})
  }
  function closeTabRow(tab,event=null) {
    if(event?.shiftKey)return run('closeTab',{tabId:tab.id,includeDescendants:true})
    if(selected.size>1&&selected.has(tabKey(tab.id)))return closeSelectedItems()
    return run('closeTab',{tabId:tab.id})
  }
  function selectionMenu({includeTransfer=true,saveMode=null}={}) {
    const n=selected.size,args=selectionArgs(),{mode,extend,canGroup}=saveMode??bookmarkSaveMode(state.tabs,state.root,args)
    const label=extend?'Save child tabs':`Save to bookmarks${n>1?` (${n} items)`:''}`
    return [...(mode==='direct'?[[label,()=>groupSelected(args)]]:[]),
      ...(includeTransfer?[['Move to workspace…', () => offerTransfer(args)]]:[]),
      ...(n>1&&canGroup?[['Create folder…',()=>groupSelected(args,true)]]:[]),
      ...(n>1?tabActionMenu(args):[]), ['Copy as Markdown',()=>copyMarkdown(args)],
      ...(n>1?[[args.bookmarkIds.length?'Close selected tabs / unload folders':`Close ${n} tabs`,closeSelectedItems]]:[])]
  }
  function tabContext(e, tab) {
    selectForContext(tabKey(tab.id))
    const n = selected.size, args = selectionArgs(), items = []
    if (n === 1) {
      const saveMode=bookmarkSaveMode(state.tabs,state.root,args)
      // Group an already pinned page near the transfer action, independently
      // of the direct Save child tabs action further down the menu.
      items.push(['Copy URL',()=>copyUrl(tab.url)],
        [tab.muted?'Unmute tab':'Mute tab',()=>run('muteTab',{tabId:tab.id})],
        ['Move to workspace…',()=>offerTransfer(args)],
        ...(tab.bookmarkId&&saveMode.canGroup?[['Create folder…',()=>groupSelected(args,true)]]:[]),
        [tab.protected?'Remove tab protection':'Protect tab from unloading',()=>run('protectTab',{tabId:tab.id,protected:!tab.protected})],
        ['New child tab',()=>run('newTab',{parentId:tab.id})],
        ...(flattenTabBranch(state.tabs,tab.id,state.workspace.bookmarksVisible)?[['Flatten tree',()=>run('flattenTabs',{tabId:tab.id})]]:[]),
        ...tabActionMenu(args).slice(0,3),
        ...(!tab.bookmarkId&&flattenTabBranch(state.tabs,tab.id,state.workspace.bookmarksVisible)?[['Unload tab tree',()=>unloadSelectedTabs({tabId:tab.id,includeDescendants:true})]]:[]),
        ...selectionMenu({includeTransfer:false,saveMode}))
      if(tab.bookmarkId){const b=flattenBookmarks(state.root).get(tab.bookmarkId);if(b)items.push(...bookmarkActions(b));}else items.push(['Rename…',()=>editTab(tab)]);
      if(tab.bookmarkId)items.push(['Reset to original bookmark URL',()=>run('resetBookmark',{tabId:tab.id})],['Remove bookmark (keep tab)',()=>run('removeLiveBookmark',{tabId:tab.id})],['Detach live tab from bookmark',()=>run('detach',{tabId:tab.id})])
      const domain=domainOf(tab.url)
      if(domain) {
        const existing=(state.domainRoutes??[]).find(r=>r.domain===domain&&r.containerId===state.workspace.containerId)
        if(existing?.workspaceId===state.workspace.id)items.push([`Remove routing for ${domain}`,()=>run('routeDomain',{url:tab.url,remove:true})])
        else items.push([`Route ${domain} here`,()=>run('routeDomain',{url:tab.url})])
      }
    } else items.push(...selectionMenu())
    if(n===1&&!args.bookmarkIds.length){
      items.push(['Close tab',()=>run('closeTabs',args)])
      if(state.tabs.some(t=>t.parentId===tab.id))items.push(['Close tab branch',()=>run('closeTabs',{...args,includeDescendants:true})])
    }
    contextMenu(e,items)
  }
  function bookmarkContext(e,b,folderForm) {
    selectForContext(bookmarkKey(b.id))
    if(selected.size>1){contextMenu(e,selectionMenu());return}
    const items=[]
    if(b.url)items.push(['Copy URL',()=>copyUrl(b.url)],['Move to workspace…',()=>offerTransfer({bookmarkId:b.id})],['Create folder…',()=>groupSelected({tabIds:[],bookmarkIds:[b.id]},true)])
    // Repair live descendants of a saved folder without moving that folder.
    if(!b.url&&bookmarkSaveMode(state.tabs,state.root,{bookmarkIds:[b.id]}).extend)items.push(['Save child tabs',()=>groupSelected({tabIds:[],bookmarkIds:[b.id]})])
    items.push(...bookmarkActions(b))
    if(!b.url&&b.children?.some(c=>c.type!=='separator'))items.push(['Flatten tree',()=>run('flattenFolder',{folderId:b.id})])
    if(!b.url)items.push(['Folder color…',()=>contextMenu(e,folderColors.map(([label,color])=>[label,()=>run('folderColor',{folderId:b.id,color})]))],['Create folder…',()=>folderForm(b.id)],['Import links…',()=>openBulk(b.id)],['Unload folder tabs',async()=>{try{const r=await msg('unloadFolder',{folderId:b.id});if(r?.error)throw Error(r.error);report(`Unloaded ${r.unloaded} tabs · ${r.remaining} retained${Object.keys(r.reasons??{}).length?' ('+Object.entries(r.reasons).map(([reason,n])=>`${n} ${reason}`).join(', ')+')':''}.`);lastKey='';schedule()}catch(err){error=String(err.message??err);lastKey='';schedule()}}],['Create workspace from folder…',()=>offerTransfer({folderId:b.id,newOnly:true})],['Move to workspace…',()=>offerTransfer({folderId:b.id})],['Copy as Markdown',()=>copyMarkdown({bookmarkId:b.id})],['Delete folder',()=>deleteFolder(b.id)])
    else items.push(['Copy as Markdown',()=>copyMarkdown({bookmarkId:b.id})],['Remove bookmark',()=>run('removeBookmark',{workspaceId:state.workspace.id,bookmarkId:b.id})])
    contextMenu(e,items)
  }
  async function deleteFolder(folderId) {
    if(await run('deleteFolder',{folderId})) { clearSelection(); status='Folder deleted.'; lastKey='';schedule() }
  }
  function registerItem(row,key) {
    row.dataset.selectionKey=key
    row.classList.toggle('ws-selected', selected.has(key))
    // Modified clicks anywhere on the row body (including an icon or a
    // disclosure button) are selection-only. Keep explicit action buttons
    // and inline text editing independent from range selection.
    const modifierSelection = e => (e.shiftKey||e.metaKey||e.ctrlKey)&&
      !e.target.closest('input,textarea,select,[contenteditable=true],.ws-tab-close,.ws-protection,.ws-audio')
    row.addEventListener('click',e=>{
      if(!modifierSelection(e))return
      e.preventDefault();e.stopImmediatePropagation();selectItem(e,key,()=>{})
    },true)
    row.addEventListener('dblclick',e=>{
      if(modifierSelection(e)){e.preventDefault();e.stopImmediatePropagation()}
    },true)
    // A non-button favicon or the empty part of a row behaves like its
    // title, so a plain click there can also establish a range anchor.
    row.addEventListener('click',e=>{
      if(!e.target.closest('button,input,textarea,select,[contenteditable=true]'))row.querySelector('.ws-main')?.click()
    })
  }
  function registerTab(row, tab) {
    row.dataset.tabId = String(tab.id)
    if(tab.bookmarkId)row.dataset.dragBookmarkId=tab.bookmarkId
    registerItem(row,tabKey(tab.id))
    row.addEventListener('contextmenu', e => tabContext(e,tab))
    row.addEventListener('auxclick', e=>{if(e.button===1){e.preventDefault();closeTabRow(tab)}})
  }
  let dropIndicator=null, dropHighlight=null, dragGesture=null
  function dragSnapshot(row) {
    return captureDragSelection(state.tabs,selected,row.dataset.selectionKey,row.dataset.bookmarkId??row.dataset.dragBookmarkId)
  }
  function dragPayload(snapshot,preferBookmark){
    const {sourceKey,keys,tabIds,bookmarkIds}=resolveDragSelection(state.tabs,snapshot)
    const item=keys.length>1?{kind:'selection',tabIds,bookmarkIds}:
      (sourceKey.startsWith('b:')||preferBookmark&&snapshot.source.startsWith('b:'))?
        {kind:'bookmark',id:snapshot.source.slice(2),...(tabIds.length?{tabId:tabIds[0]}:{})}:{kind:'tab',id:tabIds[0]}
    return {...item,sourceKey,snapshot,preferBookmark,windowId:win.id,workspaceId:state.workspace.id}
  }
  function startDrag(e, preferBookmark=false) {
    if (!e.dataTransfer) return
    branchShortcutRoot=null;bookmarkSelectionOwner=null
    const row=e.currentTarget
    // Native dragstart runs after pointerdown; do not collapse a selected
    // range just because the pressed row was re-identified or activated.
    const snapshot=dragGesture?.row===row&&dragGesture.workspaceId===state.workspace.id?dragGesture.snapshot:dragSnapshot(row)
    drag=dragPayload(snapshot,preferBookmark)
    const {keys,sourceKey}=resolveDragSelection(state.tabs,snapshot)
    if(!selected.has(sourceKey))branchSelection=false
    selected=new Set(keys);anchor=sourceKey;followActiveAnchor=false;updateSelection()
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData(dragType, JSON.stringify(drag))
    e.stopPropagation()
  }
  function acceptsDrag(e) {
    return !!drag || Array.from(e.dataTransfer?.types ?? []).includes(dragType)
  }
  function clearDropIndicator(){dropIndicator?.remove();dropIndicator=null;dropHighlight?.classList.remove('ws-drop-inside');dropHighlight=null}
  function clearDrag() {drag=null;dragGesture=null;clearDropIndicator();schedule()}
  function showDropIndicator(destination){
    clearDropIndicator()
    if(!destination)return
    if(destination.side==='inside'&&destination.row){dropHighlight=destination.row;dropHighlight.classList.add('ws-drop-inside');return}
    let markerRow=destination.row
    if(markerRow&&destination.side==='after'){const depth=Number(markerRow.style.getPropertyValue('--ws-depth'));let next=markerRow.nextElementSibling;while(next?.classList.contains('ws-tree-row')&&Number(next.style.getPropertyValue('--ws-depth'))>depth){markerRow=next;next=next.nextElementSibling}}
    if(!markerRow&&destination.host.id==='workspace-tabs')markerRow=destination.host.querySelector('.ws-tree-row:last-child')
    const rect=markerRow?.getBoundingClientRect()??destination.host.getBoundingClientRect()
    const pane=shell.querySelector('.ws-content')?.getBoundingClientRect()
    const y=destination.side==='before'||!markerRow&&destination.host.id==='workspace-tabs'?rect.top:rect.bottom
    const left=destination.row?.querySelector('.ws-tree-control,.ws-page-icon')?.getBoundingClientRect().left??rect.left
    dropIndicator=h('div','ws-insertion-line');dropIndicator.setAttribute('aria-hidden','true')
    Object.assign(dropIndicator.style,{top:`${Math.round(y)}px`,left:`${Math.round(left)}px`,width:`${Math.max(12,Math.round(rect.right-left))}px`})
    if(!pane||y>=pane.top-2&&y<=pane.bottom+2)document.body.append(dropIndicator)
  }
  // One listener per section, not competing listeners on every row. The
  // exact same destination resolver drives feedback and the actual drop.
  function dropOn(el, resolve, handler) {
    const accept=e=>{
      if(!acceptsDrag(e))return
      const destination=drag?.windowId===win.id&&drag.workspaceId===state.workspace.id?resolve(e,drag):null
      if(!destination){clearDropIndicator();return}
      e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect='move';showDropIndicator(destination)
    }
    el.addEventListener('dragenter',accept);el.addEventListener('dragover',accept)
    el.addEventListener('dragleave',e=>{if(!(e.relatedTarget instanceof Node)||!el.contains(e.relatedTarget))clearDropIndicator()})
    el.addEventListener('drop',e=>{
      if(!acceptsDrag(e))return
      e.preventDefault();e.stopPropagation()
      let item=drag
      // In this sidebar the in-memory drag is authoritative; native drag
      // data can be unavailable or stale. Only decode it as a fallback.
      if(!item)try{const raw=e.dataTransfer.getData(dragType);if(raw)item=JSON.parse(raw)}catch{}
      if(item?.windowId!==win.id||item.workspaceId!==state.workspace.id){clearDrag();return}
      // A saved row may have opened or closed while dragging. Resolve all
      // captured identities again rather than silently dropping that row.
      if(item.snapshot)item=dragPayload(item.snapshot,item.preferBookmark)
      const destination=resolve(e,item);clearDrag()
      if(!destination)return
      void handler(item,destination)
    })
  }
  function dropArgs(item){return item.kind==='selection'?{tabIds:item.tabIds,bookmarkIds:item.bookmarkIds}:item.kind==='tab'?{tabIds:item.ids??[item.id],bookmarkIds:[]}:{tabIds:[],bookmarkIds:[item.id]}}
  async function saveDrop(item,destination){
    if(destination.action==='moveTab')return run('moveTab',{tabId:item.id,parentId:destination.targetTabId})
    const {parentId,anchorBookmarkId,side}=destination
    const placement=anchorBookmarkId?{anchorBookmarkId,side}:undefined
    if(item.kind==='bookmark'){
      if(await run('moveBookmark',{bookmarkId:item.id,parentId,placement,source:'sidebar-drop'}))clearSelection()
    }else{
      const args=dropArgs(item)
      if(await run('saveSelection',{...args,parentId,placement,source:'sidebar-drop',expectedTree:bookmarkSaveIntent(state.tabs,state.root,args)}))clearSelection()
    }
  }
  async function ordinaryDrop(item,destination){
    const args=dropArgs(item)
    if(await run('dropToTabs',{...args,targetTabId:destination.targetTabId??null,side:destination.side}))clearSelection()
  }
  function openBulk(parentId) {bulkTarget=parentId;bulkText='';render();shell.querySelector('.ws-bulk textarea')?.focus({preventScroll:true})}
  function render() {
    if (!state) return
    const { workspace: ws, root, tabs, identities, workspaces } = state
    const visibleTabs = tabs.filter(t => t.url !== setupUrl)
    if(previousWorkspace!==ws.id){if(picker?.sourceWorkspaceId!==ws.id)picker=null;lastTitle=null;peekFolders.clear();previousActive=null;previousShelf=null;selected.clear();anchor=null;followActiveAnchor=false;branchSelection=false;branchShortcutRoot=null;bookmarkSelectionOwner=null;if(namePrompt&&namePrompt.workspaceId!==ws.id){namePrompt=null;editing=false}previousWorkspace=ws.id}
    // Background owns the peek history so global commands also work when the
    // sidebar is closed. The local fallback supports older/mock state replies.
    if(Array.isArray(state.peekFolders)){peekFolders.clear();for(const entry of state.peekFolders)peekFolders.set(...entry)}
    const {projection,active,nodeIndex,expandedSet,tabById,bookmarkParents,activeFolderIds,activeTabAncestors,visibleBookmark,bookmarkRows,tabRows:projectedTabs}=projectSidebarRows(visibleTabs,root,{shelfVisible:ws.bookmarksVisible,expanded:ws.expanded,peekFolders})
    const appearance=normalizeAppearance(state.appearance)
    shell.style.setProperty('--ws-font-size',`${appearance.fontSize}px`);shell.style.setProperty('--ws-row-height',`${appearance.rowHeight}px`);shell.style.setProperty('--ws-tree-step',`${appearance.indent}px`);shell.style.setProperty('--ws-row-spacing',`${appearance.rowSpacing}px`)
    if(appearance.folderColor==='default')shell.style.removeProperty('--ws-folder-color');else shell.style.setProperty('--ws-folder-color',displayFolderColor(appearance.folderColor))
    shell.classList.toggle('ws-no-tree-lines',!appearance.treeLines)
    const validIds = new Set([...visibleTabs.map(t=>tabKey(t.id)), ...[...flattenBookmarks(root).keys()].map(bookmarkKey)])
    selected = new Set([...selected].filter(id=>validIds.has(id)))
    if(branchShortcutRoot!==active?.id)branchShortcutRoot=null
    if(bookmarkSelectionOwner!==active?.id||!selected.size)bookmarkSelectionOwner=null
    visibleOrder = [];renderedBookmarks=new Map()
    const identityName = id => identities.find(i => i.cookieStoreId === id)?.name ?? (id === DEFAULT_CONTAINER ? 'Default identity' : 'Missing identity')
    const hadSidebarFocus=(document.hasFocus()||!!picker&&!!document.activeElement?.closest('.ws-workspace-picker')||bookmarkSelectionOwner!==null&&document.activeElement===shell.querySelector('.ws-content'))&&shell.contains(document.activeElement)
    const focusedTitle=hadSidebarFocus&&document.activeElement===lastTitle?.main?lastTitle.main:null
    const previousPanelFocus=hadSidebarFocus?document.activeElement?.closest(contextualPanelSelector):null
    const previousPanelControl=previousPanelFocus?document.activeElement:null
    const previousPanelLabel=previousPanelControl?.getAttribute('aria-label')
    const previousSearch=previousPanelControl?.classList.contains('ws-picker-search')?previousPanelControl:null
    const previousSearchSelection=previousSearch?[previousSearch.selectionStart,previousSearch.selectionEnd]:null
    const previousPane=shell.querySelector('.ws-content'),oldActive=previousPane?.querySelector('.ws-active');const oldView=previousPane?.getBoundingClientRect(),oldRect=oldActive?.getBoundingClientRect();const wasVisible=!!(oldView&&oldRect&&oldRect.top>=oldView.top&&oldRect.bottom<=oldView.bottom)
    const focusedPane=hadSidebarFocus&&document.activeElement===previousPane
    const scrollTop = previousPane?.scrollTop ?? 0
    const overlayScrollTop=shell.querySelector('.ws-context-overlay')?.scrollTop??0
    // Folder creation may insert rows above the viewport or move a selected
    // row to another section. Anchor to a surviving visible row in the same
    // section, rather than chasing the active tab or an absolute scrollTop.
    const holdFolderEdit=folderEditAnchor?.workspaceId===ws.id&&previousActive===(active?.id??null)
    const folderViewport=holdFolderEdit&&oldView?[...previousPane.querySelectorAll('.ws-tree-row[data-selection-key]')].flatMap(row=>{
      const r=row.getBoundingClientRect()
      return r.bottom>oldView.top&&r.top<oldView.bottom?[{key:row.dataset.selectionKey,section:row.parentElement.id,offset:r.top-oldView.top}]:[]
    }):[]
    // A disclosure is a local edit, not a request to follow the active tab.
    // Measure the old row just before replacing the pane, so manual scrolling
    // while waiting for the command is respected. Do not override activation.
    const holdDisclosure=disclosureAnchor?.workspaceId===ws.id&&previousActive===(active?.id??null)
    const disclosedRow=holdDisclosure&&previousPane?.querySelector(`[data-selection-key="${CSS.escape(disclosureAnchor.key)}"]`)
    const disclosedRect=disclosedRow?.getBoundingClientRect?.()
    const disclosureOffset=disclosedRect&&oldView&&disclosedRect.bottom>oldView.top&&disclosedRect.top<oldView.bottom?disclosedRect.top-oldView.top:null
    const openingNamePrompt=!!namePrompt&&!namePrompt.form.isConnected
    const panelKey=JSON.stringify([namePrompt?.key,launcher,bulkTarget,renameOpen,pendingIdentity,picker?.id,pendingMerge,deleteTarget]);const newPanel=panelKey!==previousPanelKey&&!!(namePrompt||launcher||bulkTarget||renameOpen||pendingIdentity||picker||pendingMerge||deleteTarget);previousPanelKey=panelKey
    const expandingShelf=previousShelf===false&&ws.bookmarksVisible;previousShelf=ws.bookmarksVisible
    shell.classList.toggle('ws-shelf-collapsed', !ws.bookmarksVisible)
    const contents = [], panels = []
    if(namePrompt)panels.push(namePrompt.form)
    const identityChoices = [{cookieStoreId:DEFAULT_CONTAINER,name:'Default identity'},...identities]
    const footer = h('footer','ws-footer')
    const identity = btn(identityName(ws.containerId), 'Change workspace identity', e=>{
      const items = identityChoices.map(i=>[`${i.cookieStoreId===ws.containerId?'✓ ':''}${i.name}`,()=>{
        if(i.cookieStoreId!==ws.containerId || tabs.some(t=>hasIdentityMismatchWarning(t,i.cookieStoreId))) {pendingIdentity={containerId:i.cookieStoreId,nameLabel:i.name};render()}
      }])
      items.push(['Create identity…',()=>{pendingIdentity={create:true};render()}])
      contextMenu(e,items)
    },'ws-identity')
    const color = identities.find(i=>i.cookieStoreId===ws.containerId)?.colorCode
    if(color && /^#[0-9a-f]{6}$/i.test(color)) identity.style.setProperty('--ws-identity-color',color)
    // Keep common actions first and destructive actions last, whether the
    // menu is opened from the header or the optional footer.
    const footerSubmenu = items=>contextMenu({preventDefault(){},stopPropagation(){},clientX:10,clientY:appearance.showHeader?65:innerHeight-50},items)
    const actions = () => [
      ['Delete workspace permanently…',()=>{deleteTarget=ws.id;render()}],
      ...(state.undoAvailable?[['Forget last undo action',()=>run('dismissUndo')]]:[]),
      ...(classic?[['Switch to classic Sidebery',switchClassic]]:[]),
      ['Diagnostics…',()=>footerSubmenu([
        ['Copy save diagnostics',()=>copySaveDiagnostics()],
        ['Copy navigation diagnostics',()=>copyNavigationDiagnostics()],
        [state.navigationRecording?'Stop navigation recording':'Start navigation recording…',()=>state.navigationRecording?run('navigationTraceStop'):startNavigationDiagnostics()]])],
      ['Arcbery settings…',openSettings],
      ['Automatic unloading…',()=>footerSubmenu([0,15,30,60,120].map(minutes=>[`${(ws.unloadMinutes??0)===minutes?'✓ ':''}${minutes?`After ${minutes} minutes`:'Off'}`,()=>run('unloadPolicy',{minutes})]))],
      ...(workspaces.length?[['Move workspace into folder…',()=>{pendingMerge=ws.id;render()}]]:[]),
      ['Rename workspace…',beginWorkspaceRename],
      ['Unload workspace now',()=>run('suspend')],
      ['Previous tab',()=>run('mru')],
      ['Import links…',()=>openBulk(root.id)],
      ...(state.redoAvailable?[['Redo last Arcbery action',()=>run('redo')]]:[]),
      ...(state.undoAvailable?[['Undo last Arcbery action',()=>run('undo')]]:[]),
      ['Manage workspaces…',()=>{launcher=!launcher;render()}],
      ['Switch workspace…',()=>openPicker('switch')],
      ['New tab',()=>run('newTab')],
      ['Create folder…',()=>folderForm(root.id)],
      ['Close workspace',()=>run('closeWorkspace')],
      [ws.bookmarksVisible?'Hide bookmarks':'Show bookmarks',()=>run('toggle')]]
    const manage = e=>contextMenu(e,actions().reverse())
    const savedCount=[...flattenBookmarks(root).values()].filter(n=>n.url).length
    identity.title = `Arcbery ${browser.runtime.getManifest?.().version??'0.32.0'}\nChange identity · Right-click for workspace actions\n${tabs.filter(t=>!t.discarded).length} loaded / ${tabs.length} tabs · ${savedCount} bookmarks · ${tabs.filter(t=>t.protected).length} protected`;
    identity.addEventListener('contextmenu',manage); footer.append(identity)
    const header=h('header','ws-workspace-header'), headerTop=h('div','ws-workspace-header-top')
    function beginWorkspaceRename(){
      if(appearance.showHeader){
        inlineEdit(headerTop,ws.name,'Rename workspace',name=>{if(name&&state.workspace.id===ws.id)return run('rename',{name})},{selector:'.ws-workspace-name',placeholder:'Workspace name',extraClass:'ws-workspace-name'});
      }else{renameOpen=true;render();shell.querySelector('.ws-rename-form input')?.focus({preventScroll:true})}
    }
    const nameButton=btn(ws.name,'Rename workspace',beginWorkspaceRename,'ws-workspace-name');nameButton.title=ws.name+' · Rename workspace'
    const options=btn('⋯','Workspace options',e=>{const r=e.currentTarget.getBoundingClientRect();manage({preventDefault(){},stopPropagation(){},clientX:r.left,clientY:r.bottom})},'ws-workspace-options');options.setAttribute('aria-haspopup','menu')
    headerTop.append(nameButton,options);header.append(headerTop)

    footer.append(btn('', 'Selected items',e=>contextMenu(e,[...selectionMenu(),['Clear selection',clearSelection]]),'ws-selection-count'))
    if(state.navigationSafeMode)footer.append(btn('Paused','Automatic tab actions paused — open Arcbery settings',openSettings,'ws-recovery'))
    if(state.transactions?.length)footer.append(btn('Recovery',`${state.transactions.length} interrupted operation(s) — review recovery checkpoints`,openSettings,'ws-recovery'))
    const mismatchedTabs=tabs.filter(t=>hasIdentityMismatchWarning(t,ws.containerId))
    if(mismatchedTabs.length){
      const warning=btn(`⚠ ${mismatchedTabs.length}`, 'Go to next mismatched tab (right-click for list or repair)',()=>{
        const currentIndex=mismatchedTabs.findIndex(t=>t.active)
        void goToMismatch(mismatchedTabs[(currentIndex+1)%mismatchedTabs.length].id)
      },'ws-identity-mismatch')
      warning.addEventListener('contextmenu',e=>contextMenu(e,[
        ...mismatchedTabs.map(t=>[`${t.title||t.url||'Untitled tab'} · ${identityName(t.cookieStoreId)}`,()=>goToMismatch(t.id)]),
        ['Repair container mismatches…',()=>{pendingIdentity={containerId:ws.containerId,nameLabel:identityName(ws.containerId)};render()}]
      ]))
      footer.append(warning)
    }
    if(status.startsWith('Folder deleted.') && state.undoAvailable) footer.append(btn('Undo','Undo folder deletion',()=>run('undo'),'ws-undo-toast'))
    // Leave workspace operations reachable without any fixed top chrome.
    function folderForm(parentId) {
      openNamePrompt('folder','Create folder','Folder name','Cancel folder creation',async name=>{
        if(await run('folder',{name,parentId})&&state.workspace.id===ws.id&&!state.workspace.bookmarksVisible)await run('toggle')
      })
    }
    if(bulkTarget!==null){
      const panel=h('section','ws-confirm-delete ws-bulk'),area=h('textarea');area.placeholder='https://example.com/\n[Page title](https://example.org/)';area.setAttribute('aria-label','Links to import');area.value=bulkText;area.addEventListener('input',()=>{bulkText=area.value});area.addEventListener('focus',()=>{editing=true});area.addEventListener('blur',()=>{editing=false;schedule()});area.disabled=bulkBusy
      panel.append(h('p','','Import into '+(flattenBookmarks(root).get(bulkTarget)?.title??'workspace')),area,btn('Cancel','Cancel link import',()=>{bulkTarget=null;bulkText='';editing=false;render()}))
      const go=btn(bulkBusy?'Importing…':'Import links','Confirm link import',async()=>{if(bulkBusy)return;bulkBusy=true;editing=false;error='';render();try{const r=await msg('bulkImport',{parentId:bulkTarget,text:bulkText});if(r?.error)throw Error(r.error);report(`Added ${r.added} bookmarks · ${r.skipped} skipped.`);bulkTarget=null;bulkText=''}catch(err){error=String(err.message??err)}finally{bulkBusy=false;lastKey='';schedule()}},'ws-primary');go.disabled=bulkBusy;panel.append(go);panels.push(panel)
    }
    if(renameOpen) {
      const form=field('Rename',ws.name,name=>{renameOpen=false;run('rename',{name})},'Workspace name')
      form.classList.add('ws-rename-form'); panels.push(form)
      form.querySelector('input').addEventListener('keydown',e=>{if(e.key==='Escape'){editing=false;renameOpen=false;render()}})
    }
    if(pendingIdentity) {
      const panel=h('section','ws-confirm-delete')
      panel.append(h('p','', 'Change identity? Tabs will reload; page state may be lost.'))
      const actions=h('div','ws-line')
      if(pendingIdentity.create) panel.append(field('Create and switch','',name=>{pendingIdentity=null;run('changeIdentity',{name})},'Identity name'))
      else actions.append(btn('Switch to '+pendingIdentity.nameLabel,'Confirm identity change',()=>{const {containerId}=pendingIdentity;pendingIdentity=null;run('changeIdentity',{containerId})},'ws-primary'))
      actions.append(btn('Cancel','Cancel identity change',()=>{pendingIdentity=null;render()}));panel.append(actions);panels.push(panel)
    }
    function addDestinationOptions(select,choices){
      for(const w of choices){
        const ambiguous=choices.filter(other=>other.name===w.name).length>1
        const opt=h('option','',ambiguous?`${w.name} · ${identityName(w.containerId)} · ${w.status}`:w.name)
        opt.value=w.id;opt.title=`${identityName(w.containerId)} · ${w.status}`;select.append(opt)
      }
    }
    function identityChangeWarning(panel,select,choices,sourceContainer){
      const note=h('small','ws-warning','Different identity: tabs reopen unloaded or reload.');note.hidden=true
      const update=()=>{const dest=choices.find(w=>w.id===select.value);note.hidden=!dest||dest.containerId===sourceContainer}
      select.addEventListener('change',update);panel.append(note);update()
    }
    if(picker)panels.push(workspacePickerPanel(identityName))
    if(pendingMerge){
      const all=[ws,...workspaces],source=all.find(w=>w.id===pendingMerge)
      if(source){
        const panel=h('section','ws-confirm-delete');panel.append(h('p','',`Move “${source.name}” into…`))
        const select=h('select','ws-destination');select.setAttribute('aria-label','Merge destination workspace')
        const choices=all.filter(w=>w.id!==source.id);addDestinationOptions(select,choices)
        panel.append(select);identityChangeWarning(panel,select,choices,source.containerId)
        const actions=h('div','ws-line');const move=btn('Move workspace','Confirm workspace merge',async()=>{const workspaceId=select.value;if(!workspaceId)return;move.disabled=true;const sourceId=pendingMerge;const ok=await run('mergeWorkspace',{sourceId,workspaceId,confirmed:true});if(ok){pendingMerge=null;launcher=false;clearSelection()}else move.disabled=false;lastKey='';schedule()},'ws-primary')
        move.disabled=!select.options.length;actions.append(move,btn('Cancel','Cancel workspace merge',()=>{pendingMerge=null;render()}));panel.append(actions);panels.push(panel)
      }
    }
    if(ws.restoreNotice){footer.append(btn('⚠',`Some pages were not reopened. ${ws.restoreNotice} Click to dismiss.`,()=>run('dismissRestoreNotice'),'ws-identity-mismatch ws-restore-notice'))}
    if (error) {const notice=h('p','ws-error',error);if(/save diagnostics|Only HTTP\(S\)|No (new )?pages to save|tab tree changed|bookmark hierarchy|descendant is outside|live bookmark could not be attached/i.test(error))notice.append(' ',btn('Copy diagnostics','Copy privacy-safe save diagnostics',copySaveDiagnostics));contents.push(notice)}
    if(status&&!status.startsWith('Folder deleted.')) contents.push(h('p','ws-note',status))
    const doomed = deleteTarget === ws.id ? ws : workspaces.find(w=>w.id===deleteTarget)
    if (doomed) {
      const panel=h('section','ws-confirm-delete'); panel.setAttribute('role','group');panel.setAttribute('aria-label','Confirm permanent deletion')
      panel.append(h('p','','Delete “'+doomed.name+'” and all its saved items permanently?'))
      const actions=h('div','ws-line')
      actions.append(btn('Cancel','Cancel deletion',()=>{deleteTarget=null;render()}),btn('Delete permanently','Confirm permanent workspace deletion',async()=>{const target=deleteTarget;deleteTarget=null;render();await run('deleteWorkspace',{workspaceId:target,confirmed:true})},'ws-danger'))
      panel.append(actions);panels.push(panel)
    }
    // Keep row warnings consistent with the mismatch counter and repair list.
    const markIdentity = (row, tab) => {
      if (!tab || !hasIdentityMismatchWarning(tab, ws.containerId)) return
      const mark = h('span', 'ws-identity-mismatch', '!')
      mark.title = `Actual identity: ${identityName(tab.cookieStoreId)}. This tab does not use the workspace identity.`
      mark.setAttribute('aria-label', mark.title); row.append(mark)
    }
    const folderIcon = (expanded) => {
      const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg')
      svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('class', 'ws-folder-icon')
      const path = document.createElementNS(ns, 'path')
      path.setAttribute('d', expanded ? 'M3 7V5a2 2 0 0 1 2-2h5l3 3h7a2 2 0 0 1 2 2v1h-5a2 2 0 0 0-1.8 1.2L12 18H4a1 1 0 0 1-1-1V7Zm1 13h15a2 2 0 0 0 1.9-1.3l2.3-6.1a1 1 0 0 0-.9-1.4h-5.4l-3.1 7.4a2 2 0 0 1-1.9 1.4H4Z' : 'M3 5a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5Z')
      path.setAttribute('fill', 'currentColor'); svg.append(path); return svg
    }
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
      const head = h('div', 'ws-launcher-head')
      head.append(h('div', 'ws-section-label', 'Workspaces'))
      if (launcher) head.append(btn('Done', 'Done managing workspaces', () => { launcher = false; deleteTarget = null; pendingMerge=null; render() }, 'ws-primary'))
      section.append(head)
      const list = h('div', 'ws-workspaces')
      for (const w of [...workspaces].sort((a,b) => b.updated-a.updated)) {
        const row = h('div', 'ws-line')
        if (setup || w.status === 'open') row.append(btn(w.name, `${w.status==='open'?'Focus existing window':'Restore'}: ${w.name} · ${identityName(w.containerId)}`, () => run('restore', { workspaceId: w.id }), 'ws-main'))
        else { const name=h('span','ws-main',w.name);name.title='Open a new window (⌘N) to restore this workspace';row.append(name) }
        row.append(h('small', '', w.status==='open'?'Focus':w.status))
        row.append(btn('↪','Move workspace into folder: '+w.name,()=>{pendingMerge=w.id;render()}))
        if (w.status === 'closed') row.append(btn('↧', 'Archive workspace', () => run('archive', { workspaceId: w.id })))
        if (w.status !== 'open') row.append(btn('×', 'Delete workspace permanently', () => { deleteTarget=w.id;render() },'ws-danger'))
        list.append(row)
      }
      if (!list.childElementCount) list.append(h('small', 'ws-note', 'No other workspaces.'))
      section.append(list, btn('Close workspace', 'Save and close this workspace', () => run('closeWorkspace')), btn('Delete this workspace…', 'Permanently delete this workspace', () => {deleteTarget=ws.id;render()},'ws-danger'))
      panels.push(section)
    }
    // Each boolean describes whether that branch has a following sibling.
    // Draw continuous ancestor trunks, an elbow to this row, and a stem for
    // expanded children. This works across mixed bookmark and tab descendants.
    const decorateTreeRow = (row, path, hasVisibleChildren) => {
      const guides = path.slice(-12)
      row.classList.add('ws-tree-row');row.classList.toggle('ws-nested',guides.length>0)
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
    // One icon slot per row, regardless of whether it is a folder, a live
    // bookmark or an ordinary tab. Put disclosure inside the same slot so
    // adding children never shifts a tab's title to the right.
    const globeIcon = () => {
      const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg')
      svg.setAttribute('viewBox','0 0 24 24'); svg.setAttribute('class','ws-favicon-fallback')
      svg.setAttribute('aria-hidden','true'); svg.setAttribute('fill','none'); svg.setAttribute('stroke','currentColor'); svg.setAttribute('stroke-width','1.6')
      for (const [tag, attrs] of [['circle',{cx:12,cy:12,r:9}],['ellipse',{cx:12,cy:12,rx:4,ry:9}],['path',{d:'M3 12h18M5 7h14M5 17h14'}]]) {
        const el=document.createElementNS(ns,tag); for(const [key,value] of Object.entries(attrs))el.setAttribute(key,String(value)); svg.append(el)
      }
      return svg
    }
    const tabIcon = (t, saved = null) => {
      // An unopened bookmark and an existing discarded tab are both unloaded.
      // Cached site icons must not make either appear loaded. Never fetch an
      // unopened bookmark's favicon by visiting its page or a third-party service.
      const unloaded = !t || !!t.discarded
      const frame = h('span', `ws-page-icon${unloaded?' ws-page-unloaded':''}`)
      frame.title = !t?'Unopened bookmark':unloaded?'Unloaded tab':'Loaded tab'
      const fallback = t?globeIcon():h('span','ws-icon','☆'); frame.append(fallback)
      const url = t?.favIconUrl??saved?.favIconUrl
      // Only accept image-capable schemes supplied by Firefox's tabs API.
      if (typeof url === 'string' && /^(https?:\/\/|data:image\/|moz-anno:favicon:)/i.test(url)) {
        const icon = h('img','ws-favicon'); icon.alt = ''; icon.draggable = false; icon.referrerPolicy='no-referrer'
        icon.hidden = true
        icon.addEventListener('load',()=>{icon.hidden=false;fallback.setAttribute('hidden','')})
        icon.addEventListener('error',()=>{icon.remove();fallback.removeAttribute('hidden')})
        frame.append(icon); icon.src=url
      }
      return frame
    }
    const tabControl = (t, children, saved = null) => {
      const icon = tabIcon(t, saved)
      if (!t || !children.length) {
        const slot = h('span','ws-tree-control ws-icon-slot'); slot.append(icon); return slot
      }
      const control = btn('', 'Toggle child tabs', e => { e.stopPropagation(); run('foldTab', {tabId:t.id}) }, 'ws-tree-control ws-icon-slot ws-tab-toggle')
      control.setAttribute('aria-expanded', String(!t.folded))
      const disclosure = h('span','ws-tab-disclosure',t.folded?'▸':'▾'); disclosure.setAttribute('aria-hidden','true')
      control.append(icon,disclosure); return control
    }
    const appendCollapsedTabCount = (row,t,children) => {
      // Peek-only rows have no disclosure of their own.
      if(!children.length)return
      const count=collapsedTabDescendantCount(t,projection.children)
      if(!count)return
      const badge=h('span','ws-child-count',String(count))
      badge.title=`${count} child ${count===1?'tab':'tabs'}`
      badge.setAttribute('aria-hidden','true')
      row.querySelector('.ws-tab-toggle')?.setAttribute('aria-description',badge.title)
      row.append(badge)
    }
    const appendTabStatus = (row,t) => {
      if(!t)return
      {
        const lock=btn('',t.protected?'Remove tab protection':'Protect tab from unloading',e=>{e.stopPropagation();actOnTab(t,'protect')},`ws-protection${t.protected?' ws-protected':''}`)
        lock.setAttribute('aria-pressed',String(!!t.protected))
        const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.9');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');svg.setAttribute('aria-hidden','true')
        const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',t.protected?'M7 10V7a5 5 0 0 1 10 0v3 M5 10h14v11H5z M12 14v3':'M7 10V7a5 5 0 0 1 10-1 M5 10h14v11H5z M12 14v3');svg.append(path);lock.append(svg);row.append(lock)
      }
      if(t.audible||t.muted){const audio=btn('',t.muted?'Unmute tab':'Mute playing tab',e=>{e.stopPropagation();actOnTab(t,'mute')},'ws-audio');const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.8');const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',t.muted?'M3 9h4l5-4v14l-5-4H3z M16 9l5 6m0-6-5 6':'M3 9h4l5-4v14l-5-4H3z M16 9a5 5 0 0 1 0 6m3-9a9 9 0 0 1 0 12');svg.append(path);audio.append(svg);row.append(audio)}
      else if(t.loading){const mark=h('span','ws-loading','');mark.title='Loading';row.append(mark)}
    }
    const makeTabRow = (t, path, children, peek = false, inBookmarks = false) => {
      const row = h('div', `ws-line ws-tab${t.active ? ' ws-active' : ''}`)
      decorateTreeRow(row, path, peek || !t.folded && children.length > 0)
      registerTab(row,t)
      row.draggable = true; row.addEventListener('dragstart', e => startDrag(e))
      row.append(tabControl(t, children))
      if(inBookmarks&&!t.bookmarkId){
        row.classList.add('ws-temporary-child')
        const slot=row.querySelector('.ws-page-icon')
        if(slot){const mark=h('span','ws-temporary-status');mark.title='Unsaved child tab';mark.setAttribute('aria-label',mark.title);slot.append(mark)}
      }
      const saved=t.bookmarkId&&nodeIndex.get(t.bookmarkId),label=saved?bookmarkTitle(saved):t.title
      const main = titleClick(btn(label || t.url || 'New tab', t.url || 'New tab', ()=>{}, 'ws-main'),e=>selectTab(e,t,()=>run('activate',{tabId:t.id,...(t.bookmarkId?{bookmarkId:t.bookmarkId}:{})})),()=>saved?editBookmark(saved,'title',row):editTab(t,row),t.bookmarkId?bookmarkKey(t.bookmarkId):tabKey(t.id))
      if (t.active) main.setAttribute('aria-current','page')
      main.draggable = true; row.append(main); appendCollapsedTabCount(row,t,children); markIdentity(row, t); appendTabStatus(row,t)
      const close=btn('×', 'Close tab', e=>{e.stopPropagation();closeTabRow(t,e)}, 'ws-tab-close');close.title='Close tab · Shift-click to close branch';row.append(close)
      return row
    }
    function toggleFolder(b){
      if(peekFolders.has(b.id)&&!activeFolderIds.has(b.id)&&!expandedSet.has(b.id)){
        peekFolders.delete(b.id)
        if(Array.isArray(state.peekFolders))run('dismissFolderPeek',{bookmarkId:b.id})
        else {const disclosure=beginDisclosure(bookmarkKey(b.id));render();if(disclosureAnchor===disclosure)disclosureAnchor=null}
        return
      }
      peekFolders.delete(b.id);run('expand',{bookmarkId:b.id})
    }
    const rowSide=(row,e,inside)=>{const r=row.getBoundingClientRect(),f=(e.clientY-r.top)/Math.max(1,r.height);return inside&&f>=.28&&f<=.72?'inside':f<.5?'before':'after'}
    const hasSource=(item,row)=>{
      if(!item)return false
      const bid=row.dataset.bookmarkId??row.dataset.dragBookmarkId
      const stableKey=bid?bookmarkKey(bid):row.dataset.selectionKey
      return !!item.snapshot?.keys.includes(stableKey)||row.dataset.selectionKey===item.sourceKey||dropArgs(item).tabIds.includes(Number(row.dataset.tabId))||dropArgs(item).bookmarkIds.includes(bid)
    }
    const shelfDestination=(host,e,item)=>{
      const row=e.target.closest?.('.ws-line')
      if(!row||!host.contains(row))return {host,side:'after',parentId:root.id}
      if(hasSource(item,row))return null
      const b=nodeIndex.get(row.dataset.bookmarkId)
      if(b){const side=rowSide(row,e,!b.url);return side==='inside'?{host,row,side,parentId:b.id}:{host,row,side,parentId:bookmarkParents.get(b.id)??root.id,anchorBookmarkId:b.id}}
      // A temporary child can accept a live child drop; its edges instead
      // address the nearest real bookmark's native folder, not a phantom folder.
      const t=tabById.get(Number(row.dataset.tabId)),side=rowSide(row,e,true)
      if(side==='inside'&&item?.kind==='tab'&&(item.ids?.length??1)===1&&!tabById.get(item.id)?.bookmarkId)return {host,row,side,action:'moveTab',targetTabId:t?.id}
      let p=t,seen=new Set();while(p&&!p.bookmarkId&&!seen.has(p.id)){seen.add(p.id);p=tabById.get(p.parentId)}
      const saved=nodeIndex.get(p?.bookmarkId)
      return saved?{host,row,side:side==='before'?'before':'after',parentId:bookmarkParents.get(saved.id)??root.id,anchorBookmarkId:saved.id}:{host,row,side:'after',parentId:root.id}
    }
    const tabsDestination=(host,e,item)=>{
      if(item&&dropArgs(item).bookmarkIds.some(id=>!nodeIndex.get(id)?.url))return null
      const row=e.target.closest?.('.ws-line')
      if(!row||!host.contains(row))return {host,side:'after'}
      if(hasSource(item,row))return null
      const target=tabById.get(Number(row.dataset.tabId))
      if(!target||target.bookmarkId||item&&tabDescendants(tabs,dropArgs(item).tabIds).has(target.id))return null
      return {host,row,side:rowSide(row,e,true),targetTabId:target.id}
    }
    const makeBookmarkRow = (b, path, leafOnly = false, peek = null) => {
      const folder = !b.url, t = projection.attached.get(b.id)
      const row = h('div', `ws-line ws-bookmark${folder ? ' ws-folder-row' : ''}${t?.active?' ws-active':''}`)
      if(t)registerTab(row,t);else registerItem(row,bookmarkKey(b.id))
      row.dataset.bookmarkId = b.id
      row.draggable = true; row.addEventListener('dragstart', e => startDrag(e,true))
      if (folder) {
        const expanded = expandedSet.has(b.id)
        const containsActive = !expanded && activeFolderIds.has(b.id)
        row.classList.toggle('ws-active-branch', containsActive)
        const children = expanded ? (b.children ?? []).filter(visibleBookmark) : []
        decorateTreeRow(row, path, children.length > 0 || !!peek);row.classList.toggle('ws-peek-folder',!!peek)
        const folderTitle = titleClick(btn(b.title || 'Folder', (b.title || 'Folder') + (containsActive ? ' · Contains active tab' : ''), ()=>{}, 'ws-main'),e=>selectItem(e,bookmarkKey(b.id),()=>toggleFolder(b)),()=>editBookmark(b,'title',row),bookmarkKey(b.id))
        // Explicitly draggable title avoids native text/selection drag taking
        // precedence when the drag starts on a button in Firefox.
        folderTitle.draggable = true
        const folderToggle = btn('', 'Toggle folder', e => selectItem(e,bookmarkKey(b.id),()=>toggleFolder(b)), 'ws-tree-control ws-folder-toggle')
        folderToggle.setAttribute('aria-expanded', String(expanded));if(/^#[0-9a-f]{6}$/i.test(state.folderColors?.[b.id]??''))folderToggle.style.setProperty('--ws-folder-color',displayFolderColor(state.folderColors[b.id])); folderToggle.append(folderIcon(expanded||!!peek))
        row.append(folderToggle, folderTitle, btn('×','Delete folder',e=>{e.stopPropagation();deleteFolder(b.id)},'ws-tab-close ws-folder-delete'))
        row.addEventListener('contextmenu',e=>bookmarkContext(e,b,folderForm))
      } else {
        const children = t&&!leafOnly ? projection.children.get(t.id) ?? [] : []
        decorateTreeRow(row, path, !!t && (!t.folded && children.length > 0 || t.folded&&active&&active.id!==t.id&&activeTabAncestors.has(t.id)))
        row.append(tabControl(t, children, {favIconUrl: state.favicons?.[faviconOrigin(b.url)]}))
        // Live rows activate the existing tab ID. Only unopened bookmarks use
        // the open-bookmark command (which may need to navigate a new tab).
        const main = titleClick(btn(bookmarkTitle(b) || b.url,b.url,()=>{},'ws-main'),e=>t?selectTab(e,t,()=>run('activate',{tabId:t.id,bookmarkId:b.id})):selectItem(e,bookmarkKey(b.id),()=>run('openBookmark',{bookmarkId:b.id})),()=>editBookmark(b,'title',row),bookmarkKey(b.id))
        if (t?.active) main.setAttribute('aria-current','page')
        row.append(main); appendCollapsedTabCount(row,t,children); markIdentity(row, t); appendTabStatus(row,t)
        if(t){const close=btn('×', 'Close live bookmark tab', e=>{e.stopPropagation();closeTabRow(t,e)}, 'ws-tab-close');close.title='Close tab · Shift-click to close branch';row.append(close)}
        else {row.addEventListener('contextmenu',e=>bookmarkContext(e,b,folderForm));row.append(btn('×','Remove bookmark',e=>{e.stopPropagation();run('removeBookmark',{workspaceId:state.workspace.id,bookmarkId:b.id})},'ws-tab-close'))}
        main.draggable = true
      }
      return row
    }
    const makeProjectedRow=r=>{
      const key=r.tabId!=null?tabKey(r.tabId):bookmarkKey(r.bookmark.id),bid=r.bookmark?.id??r.tab?.bookmarkId
      if(bid)renderedBookmarks.set(key,bid)
      return {key,make:()=>r.kind==='bookmark'?makeBookmarkRow(r.bookmark,r.path,r.leafOnly,r.peek):makeTabRow(r.tab,r.path,r.children,r.peek,r.inBookmarks)}
    }
    // Use one scroll surface, but mount only visible rows in large sections.
    // Keep logical selection order independent of which rows are in the DOM.
    // Never detach the focused/editing row or the drag source mid-gesture.
    const virtualSections=[], rowSections=[]
    const rowHeight=appearance.rowHeight,rowPitch=rowHeight+appearance.rowSpacing,overscan=12
    function mountSection(host,rows){
      visibleOrder.push(...rows.map(r=>r.key));rowSections.push({host,rows})
      if(rows.length<=200){for(const row of rows)host.append(row.make());return}
      host.classList.add('ws-virtual');host.style.height=`${rows.length*rowPitch-appearance.rowSpacing}px`;host.dataset.rowCount=String(rows.length)
      virtualSections.push({host,rows,mounted:new Map()})
    }
    function updateVirtual(pane){
      const view=pane.getBoundingClientRect()
      for(const {host,rows,mounted} of virtualSections){
        const top=host.getBoundingClientRect().top
        const from=Math.max(0,Math.min(rows.length,Math.floor((view.top-top)/rowPitch)-overscan))
        const to=Math.max(0,Math.min(rows.length,Math.ceil((view.bottom-top)/rowPitch)+overscan))
        for(const [i,node] of mounted){
          if(i>=from&&i<to)continue
          if(node.contains(document.activeElement)||drag&&node.dataset.selectionKey===drag.sourceKey)continue
          node.remove();mounted.delete(i)
        }
        for(let i=from;i<to;i++)if(!mounted.has(i)){
          const row=rows[i].make();row.dataset.virtualIndex=String(i);row.style.top=`${i*rowPitch}px`
          const after=[...mounted.keys()].filter(j=>j>i).sort((a,b)=>a-b)[0]
          host.insertBefore(row,after===undefined?null:mounted.get(after));mounted.set(i,row)
        }
      }
      updateSelection()
    }
    if (ws.bookmarksVisible) {
      const list = h('div','ws-bookmarks'); list.id='workspace-bookmarks'
      dropOn(list,(e,item)=>shelfDestination(list,e,item),saveDrop)
      list.addEventListener('contextmenu', e=>{if(!e.target.closest('.ws-line'))contextMenu(e,[['Create folder…',()=>folderForm(root.id)],['Import links…',()=>openBulk(root.id)],['Hide bookmarks',()=>run('toggle')]])})
      const rows=bookmarkRows.map(makeProjectedRow)
      mountSection(list,rows)
      if (!rows.length) list.append(h('p','ws-note','Drop tabs here'))
      contents.push(list)
      const divider = h('div','ws-divider'); divider.setAttribute('role','separator'); divider.setAttribute('aria-label','Bookmarks and tabs'); divider.setAttribute('aria-orientation','horizontal')
      // The separator is also an always-available root-level destination:
      // top half appends to bookmarks, bottom half inserts at the tab top.
      dropOn(divider,e=>{const r=divider.getBoundingClientRect();return e.clientY<r.top+r.height/2?{host:divider,side:'before',parentId:root.id}:{host:divider,side:'after',tabTop:true}},(item,d)=>d.tabTop?ordinaryDrop(item,{...d,side:'before'}):saveDrop(item,d))
      contents.push(divider)
    }
    // Folded folders hide their descendants without closing native tabs.
    const tabList = h('div','ws-tabs'); tabList.id='workspace-tabs'
    // Keep the active bookmark as the first row of the same scrolling list.
    // No separate fixed strip, search box or section heading when collapsed.
    const tabRows=projectedTabs.map(makeProjectedRow)
    mountSection(tabList,tabRows)
    dropOn(tabList,(e,item)=>tabsDestination(tabList,e,item),ordinaryDrop)
    tabList.addEventListener('contextmenu',e=>{if(!e.target.closest('.ws-line'))manage(e)})
    contents.push(tabList)
    const pane = h('div','ws-content ws-scroll'); pane.id = 'workspace-content'
    pane.tabIndex=-1;pane.append(...contents)
    // Contextual panels float over the list, not inside its scroll surface.
    // A long overlay has its own scrollbar and never changes row positions.
    const frame=h('div','ws-pane-frame'),overlay=panels.length?h('div','ws-context-overlay'):null
    frame.append(pane)
    if(overlay){overlay.append(...panels);frame.append(overlay)}
    if(appearance.showHeader){header.append(footer);shell.replaceChildren(header,frame)}else shell.replaceChildren(frame,footer)
    if(hadSidebarFocus)pane.focus({preventScroll:true})
    pane.scrollTop=scrollTop
    if(overlay)overlay.scrollTop=newPanel?0:overlayScrollTop
    if(holdFolderEdit&&!holdDisclosure){
      for(const {key,section,offset} of folderViewport){
        const match=rowSections.find(({host})=>host.id===section),i=match?.rows.findIndex(r=>r.key===key)??-1
        if(i<0)continue
        const {host}=match,top=host.classList.contains('ws-virtual')?host.getBoundingClientRect().top+i*rowPitch:host.children[i].getBoundingClientRect().top
        pane.scrollTop+=top-pane.getBoundingClientRect().top-offset;break
      }
    }
    // Preserve the clicked folder/parent's position, even when expansion
    // switches the section between ordinary and virtual rendering.
    if(holdDisclosure&&disclosureOffset!==null&&!expandingShelf&&!newPanel){
      for(const {host,rows} of rowSections){const i=rows.findIndex(r=>r.key===disclosureAnchor.key);if(i<0)continue
        const top=host.classList.contains('ws-virtual')?host.getBoundingClientRect().top+i*rowPitch:host.children[i].getBoundingClientRect().top
        pane.scrollTop+=top-pane.getBoundingClientRect().top-disclosureOffset;break}
    }
    // Reveal a newly activated tab, but never pull an unchanged active tab
    // back into view at the expense of a folder/tree disclosure.
    if(!holdDisclosure&&!holdFolderEdit&&!expandingShelf&&!newPanel&&!previousPanelFocus&&active&&(previousActive!==active.id||wasVisible)){for(const {host,rows} of rowSections){const i=rows.findIndex(r=>r.key===tabKey(active.id));if(i<0)continue
      const view=pane.getBoundingClientRect(),row=host.classList.contains('ws-virtual')?null:host.children[i]?.getBoundingClientRect(),top=row?.top??host.getBoundingClientRect().top+i*rowPitch,bottom=row?.bottom??top+rowHeight
      if(top<view.top||bottom>view.bottom)pane.scrollTop+=top-view.top;break}}
    if(expandingShelf&&!holdFolderEdit&&!newPanel&&!namePrompt){const divider=pane.querySelector('.ws-divider');if(divider){const view=pane.getBoundingClientRect(),r=divider.getBoundingClientRect();pane.scrollTop+=r.top+r.height/2-(view.top+view.height/2)}}
    if(newPanel&&overlay){const panel=openingNamePrompt?namePrompt.form:overlay.querySelector(otherPanelSelector)??namePrompt?.form;if(panel){panel.tabIndex=-1;(panel.querySelector('.ws-picker-search')??panel).focus({preventScroll:true});overlay.scrollTop=panel.offsetTop}}
    // A warning click explicitly requests a reveal, even if the tab is
    // already active or the options panel had focus. The normal active-tab
    // projection peeks through folded ancestors without changing disclosure.
    if(mismatchReveal?.ready&&mismatchReveal.workspaceId===ws.id&&active?.id===mismatchReveal.tabId){
      for(const {host,rows} of rowSections){const i=rows.findIndex(r=>r.key===tabKey(active.id));if(i<0)continue
        const view=pane.getBoundingClientRect(),top=host.classList.contains('ws-virtual')?host.getBoundingClientRect().top+i*rowPitch:host.children[i].getBoundingClientRect().top
        if(top<view.top||top+rowHeight>view.bottom)pane.scrollTop+=top-view.top-(view.height-rowHeight)/2
        break
      }
      mismatchReveal=null
    }
    // A single ordinary-click anchor follows native/shortcut activation.
    // Never replace an explicit folder, Cmd-click or Shift-click selection.
    if(followActiveAnchor&&active&&previousActive!==null&&previousActive!==active.id&&anchor===tabKey(previousActive)&&selected.size===1&&selected.has(anchor)){
      anchor=tabKey(active.id);selected=new Set([anchor])
    }
    previousActive=active?.id??null
    if(virtualSections.length){let queued=false;const scheduleVirtual=()=>{if(queued)return;queued=true;requestAnimationFrame(()=>{queued=false;if(pane.isConnected)updateVirtual(pane)})};pane.addEventListener('scroll',scheduleVirtual,{passive:true});pane.addEventListener('focusout',scheduleVirtual);pane.addEventListener('dragend',scheduleVirtual);updateVirtual(pane)}
    if(!newPanel&&previousPanelFocus){
      const panel=[...(overlay?.querySelectorAll(contextualPanelSelector)??[])].find(p=>p.className===previousPanelFocus.className)
      if(panel){panel.tabIndex=-1;const control=panel.contains(previousPanelControl)?previousPanelControl:previousPanelLabel?[...panel.querySelectorAll('[aria-label]')].find(e=>e.getAttribute('aria-label')===previousPanelLabel):null;(control??panel).focus({preventScroll:true});if(previousSearchSelection&&control?.classList.contains('ws-picker-search'))control.setSelectionRange(...previousSearchSelection)}
    }else if(!newPanel&&focusedTitle?.isConnected)focusedTitle.focus({preventScroll:true})
    else if(!newPanel&&focusedPane)pane.focus({preventScroll:true})
    // Offscreen and temporarily hidden selections remain selected until cleared.
    // Range selection and global navigation both use the logical rows rather
    // than just the mounted DOM. A loading event must not change their order.
    updateSelection()
    publishNavigationOrder()
  }
  // Block zoom gestures inside the Arcbery document only. Do not change
  // Firefox's webpage zoom settings or install global browser shortcuts.
  const blockWheelZoom = e => { if (!classicMode && (e.ctrlKey || e.metaKey)) e.preventDefault() }
  document.addEventListener('wheel', blockWheelZoom, { capture:true, passive:false })
  document.addEventListener('keydown', e => {
    if (!classicMode && (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase()==='z' && !e.target.closest?.('input,textarea,select,[contenteditable=true]')) {
      e.preventDefault(); e.stopPropagation(); if(!e.repeat){closeMenu();run(e.shiftKey?'redo':'undo')} return
    }
    if (!classicMode && (e.ctrlKey || e.metaKey) && !e.altKey &&
        (['+','-','=','0'].includes(e.key) || ['NumpadAdd','NumpadSubtract'].includes(e.code))) e.preventDefault()
  }, {capture:true})
  // Loading/title/favicon notifications can redraw a row between pointerdown
  // and click. Hold passive DOM replacement until the click has dispatched.
  function releasePointer(pointerId=heldPointer){
    if(heldPointer===null||heldPointer!==pointerId)return
    clearTimeout(pointerReleaseTimer)
    pointerReleaseTimer=setTimeout(()=>{if(heldPointer!==pointerId)return;heldPointer=null;dragGesture=null;schedule()},0)
  }
  shell.addEventListener('pointerdown',e=>{
    if(!e.isPrimary||e.button!==0)return
    bookmarkSelectionOwner=null
    clearTimeout(pointerReleaseTimer);heldPointer=e.pointerId
    const row=e.target.closest?.('[data-selection-key]')
    dragGesture=row?.draggable&&state?{row,workspaceId:state.workspace.id,snapshot:dragSnapshot(row)}:null
  },true)
  document.addEventListener('pointerup',e=>releasePointer(e.pointerId),true)
  document.addEventListener('pointercancel',e=>releasePointer(e.pointerId),true)
  shell.addEventListener('dragend',e=>{releasePointer();clearDrag(e)})
  window.addEventListener('blur',()=>{bookmarkSelectionOwner=null;releasePointer();clearDropIndicator();updatePickerFocusHint()})
  window.addEventListener('focus',()=>{if(picker)focusPickerSearch()})
  document.addEventListener('pointerdown', e=>{if(menu&&!menu.contains(e.target))closeMenu()})
  document.addEventListener('keydown', e=>{if(e.key==='Escape'&&menu){e.preventDefault();closeMenu();return}})
  shell.addEventListener('keydown',e=>{if(e.key==='Escape'&&!editing){if(picker){e.preventDefault();cancelPicker()}else if(launcher){e.preventDefault();launcher=false;deleteTarget=null;pendingMerge=null;render()}else clearSelection()}e.stopPropagation()})
  browser.runtime.onMessage.addListener(m=>{
    if(m?.windowId!==win.id)return
    if(m.workspaceActiveTab){
      paintActive(m.tabId,m.workspaceId);schedule();return
    }
    if(m.workspaceReorderShortcut){
      if(!selectionShortcutAvailable(m))return
      if(editing||drag||document.activeElement?.closest('input,textarea,select,[contenteditable=true]'))return Promise.resolve({ignore:true})
      if(!selected.size)return
      // These shortcuts move one item (and its existing subtree), not an
      // arbitrary range. Never fall back to the active page for a range.
      if(selected.size!==1)return Promise.resolve({ignore:true})
      const key=[...selected][0],tab=key.startsWith('t:')?state.tabs.find(t=>t.id===Number(key.slice(2))):null
      if(key.startsWith('t:')&&followActiveAnchor)return
      if(!visibleOrder.includes(key))return Promise.resolve({ignore:true})
      const bookmarkId=key.startsWith('b:')?key.slice(2):tab?.bookmarkId
      if(menu){closeMenu();shell.querySelector('.ws-content')?.focus({preventScroll:true})}
      if(bookmarkId)return Promise.resolve({workspaceId:state.workspace.id,bookmarkId})
      if(tab)return Promise.resolve({workspaceId:state.workspace.id,tabId:tab.id})
      return Promise.resolve({ignore:true})
    }
    if(m.workspaceTabActionShortcut){
      if(!selectionShortcutAvailable(m))return
      if(editing||document.activeElement?.closest('input,textarea,select,[contenteditable=true]'))return Promise.resolve({ignore:true})
      if(!selected.size||selected.size===1&&followActiveAnchor&&[...selected][0].startsWith('t:'))return
      const {tabIds}=selectionArgs()
      return Promise.resolve(tabIds.length?{workspaceId:state.workspace.id,tabIds}:{ignore:true})
    }
    if(m.workspaceCloseShortcut){
      if(!selectionShortcutAvailable(m))return
      if(editing||document.activeElement?.closest('input,textarea,select,[contenteditable=true]'))return Promise.resolve({ignore:true})
      if(!selected.size)return
      // A normal click follows the active tab; preserve the native single-tab
      // close behavior in that case. Explicit selections claim the shortcut.
      if(selected.size===1&&followActiveAnchor&&[...selected][0].startsWith('t:'))return
      return Promise.resolve(closeSelectionArgs())
    }
    if(m.workspaceBookmarkShortcut){
      const ownsSelection=state&&previousWorkspace===state.workspace.id&&!classicMode&&!shell.hidden&&document.activeElement===shell.querySelector('.ws-content')&&
        bookmarkSelectionClaimApplies(bookmarkSelectionOwner,m.activeTabId,state.tabs)
      if(!selectionShortcutAvailable(m)&&!ownsSelection)return
      if(editing||drag||document.activeElement?.closest('input,textarea,select,[contenteditable=true]'))return Promise.resolve({ignore:true})
      if(!selected.size||selected.size===1&&followActiveAnchor&&[...selected][0].startsWith('t:'))return
      // Resolve the selected logical rows, not the previous DOM/row order.
      // Inactive saved pages may have no native tab or a discarded one.
      const resolve=selectionRowKeyResolver(state.tabs,renderedBookmarks)
      const keys=[...new Set([...selected].map(resolve))]
      const {bookmarkIds,tabIds}=bookmarkToggleSelection(state.tabs,state.root,keys,visibleOrder.map(resolve))
      if(bookmarkIds?.length){
        if(keys.length===1)return Promise.resolve({workspaceId:state.workspace.id,bookmarkId:bookmarkIds[0]})
        return Promise.resolve({workspaceId:state.workspace.id,bookmarkIds,selectionKey:selectionKey()})
      }
      if(tabIds?.length){
        if(keys.length===1)return Promise.resolve({workspaceId:state.workspace.id,tabId:tabIds[0]})
        return Promise.resolve({workspaceId:state.workspace.id,tabIds,expectedTree:bookmarkSaveIntent(state.tabs,state.root,{tabIds}),selectionKey:selectionKey()})
      }
      return Promise.resolve({ignore:true})
    }
    if(m.workspaceCommandResult){
      error=m.error??''
      if(m.closeResult&&!error)finishCloseSelection(m.closeResult,m.selectionKey,m.workspaceId)
      if(m.unloadResult&&!error&&m.workspaceId===state?.workspace.id)reportUnload(m.unloadResult)
      if(m.pinResult&&!error&&m.workspaceId===state?.workspace.id){
        if(selectionKey()===m.selectionKey)clearSelection()
        report(`Pinned ${m.pinResult.saved} pages.${m.pinResult.skippedBlank?` ${m.pinResult.skippedBlank} blank tabs left open.`:''}`)
      }
      if(m.unpinResult&&!error&&m.workspaceId===state?.workspace.id){
        if(selectionKey()===m.selectionKey)clearSelection()
        report(`Unpinned ${m.unpinResult.unpinned} saved pages.`)
      }
      lastKey='';schedule(true)
    }
    else if(m.workspaceChanged)schedule()
  })
  refresh()
}
