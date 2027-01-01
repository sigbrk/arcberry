import { backupPaths, dayNumber, weekNumber, writeBackup } from './auto-backup.mjs'
import { BACKUP_FORMAT, portableTree, sealBackup, verifyBackup, verifyImportedTree } from './backup.mjs'
import { DEFAULT_CONTAINER, WINDOW_KEY, TAB_KEY, TREE_KEY, STORAGE_KEY, isBlank, isManagedWindow,
  flattenBookmarks, validBinding, collapsedClosures, matchingTab, canAutoReopen, untitledWorkspaceNumber, domainOf, markdownLinks, inSplitView, isManagementPage, matchesIdentity, hasIdentityMismatchWarning, faviconOrigin, normalizeAppearance, parseLinkImport, tabDescendants, flattenTabBranch, bookmarkSaveMode, bookmarkSaveIntent, bookmarkAttachmentPath, bookmarkTarget, bookmarkUrlKind, titleLooksLikeAddress, canSaveBookmarkUrl, projectTabs, projectSidebarRows, siblingCloseTargets, adjacentCloseTargets, recentCloseTarget, workspacePickerChoices, workspaceTransferSelection } from './core.mjs'

// One writer protects workspace mutations. Interactive commands take precedence
// over view refreshes and maintenance; slow observation reads run outside it.
export function createWorkspaceController(api, { uuid = () => crypto.randomUUID(), warn = console.warn } = {}) {
  let registry = { version: 1, rootId: null, nextUntitledNumber: 1, workspaces: {} }
  const windows = new Map(), trees = new Map(), treeOverrides = new Map(), tabRevisions = new Map()
  const treeEpoch = `${Date.now()}-${Math.random()}`; let treeSequence=0
  // Persist only bookmark-ID-based recovery records; native tab IDs are session-local.
  const TITLE_KEY = 'arcbery.customTitle.v1', TREE_ID_KEY = 'arcbery.treeIdentity.v1'
  const undoLog = [], redoLog = []; let replayingRedo = false
  const internalTabs = new Set(), routeCandidates = new Set()
  // A native tab can initially report about:blank, then reveal its URL later.
  // Track only new mismatched tabs, not every navigation of an existing page.
  const identityCandidates = new Map(), pendingIdentityChecks = new Set()
  const recent = new Map(), saveDiagnostics = new Map()
  const activationRequests = new Map()
  const visibleNavigationQueues=new Map(),visibleNavigationEpochs=new Map(),visibleNavigationWaiters=new Map()
  // The connected sidebar publishes its complete logical row order, including
  // virtual/offscreen rows. Do not reconstruct a different tree while walking.
  // All IDs remain window-scoped; none of this transient state is persisted.
  const displayedNavigation=new Map(),nativeActiveTabs=new Map()
  // UI-only request queued until an opened sidebar publishes its first rows.
  const pendingBranchSelections=new Map(),pendingWorkspacePickers=new Map()
  const toolbarPickers=new Map();let toolbarPickerSequence=0
  let activeSequence=0
  // Owned native successors are session-local, never portable backup data.
  const closeSuccessors=new Map(), closeSuccessorQueues=new Map()
  // New default: return to the last active tab. An explicit native or tree
  // preference remains available and is not silently overwritten.
  const closeTabPolicy=()=>['native','siblings'].includes(registry.closeTabPolicy)?registry.closeTabPolicy:'recent'
  const managedClosePolicy=()=>closeTabPolicy()!=='native'
  const eligibleCloseTab=t=>!t.incognito&&!t.pinned&&!inSplitView(t)&&t.url!==setupUrl
  function queueCloseSuccessors(id,task){
    const pending=closeSuccessorQueues.get(id)
    const run=(pending??Promise.resolve()).catch(()=>{}).then(task)
    closeSuccessorQueues.set(id,run)
    return run.finally(()=>{if(closeSuccessorQueues.get(id)===run)closeSuccessorQueues.delete(id)})
  }
  async function setCloseSuccessor(id,tab,target){
    const owned=closeSuccessors.get(id)??new Map()
    if(target==null&&!owned.has(tab.id))return
    const current=tab.successorTabId??-1,prior=owned.get(tab.id)
    if(target==null){
      // Do not clear a successor subsequently assigned by another extension.
      // Firefox may also have rewired an owned link when its target closed.
      if(current===prior.target||!await api.tabs.get(prior.target).catch(()=>null)){
        const original=prior.original<0?null:await api.tabs.get(prior.original).catch(()=>null)
        const restore=original?.windowId===id&&original.id!==tab.id?original.id:-1
        if(current!==restore)await api.tabs.update(tab.id,{successorTabId:restore})
      }
      owned.delete(tab.id)
    }else{
      if(current!==target)await api.tabs.update(tab.id,{successorTabId:target})
      owned.set(tab.id,{target,original:prior?.original??(current===target?-1:current)})
      closeSuccessors.set(id,owned)
    }
    if(!owned.size)closeSuccessors.delete(id)
  }
  async function writeCloseSuccessor(id,t,target){
    try{await setCloseSuccessor(id,t,target)}catch(err){
      const still=await api.tabs.get(t.id).catch(()=>null),next=target==null?null:await api.tabs.get(target).catch(()=>null)
      if(still?.windowId===id&&(target==null||next?.windowId===id))warn(err)
    }
  }
  function closeFallbacks(id,ws,tabs,live,root,policy,activeId,excluding=[]){
    const byId=new Map(live.map(t=>[t.id,t])),eligibleIds=new Set(live.filter(eligibleCloseTab).map(t=>t.id))
    // Use current native discard/order state even if the tree was projected
    // before a range close or a bookmark unload.
    const projected=tabs.filter(t=>byId.has(t.id)&&t.url!==setupUrl).map(t=>{
      const native=byId.get(t.id)
      return {...t,index:native.index,pinned:native.pinned,discarded:!!native.discarded,splitViewId:native.splitViewId,active:t.id===activeId}
    })
    const skipped=policy==='siblings'?[...excluding,...projected.filter(t=>t.bookmarkId&&t.discarded).map(t=>t.id)]:excluding
    const {tabOrder}=projectSidebarRows(projected,root,{shelfVisible:ws.bookmarksVisible,expanded:ws.expanded,peekFolders:new Map(windowPeeks(id,ws))})
    const siblings=policy==='siblings'?siblingCloseTargets(projected,root,{excluding,activeId,history:recent.get(id)??[]}):new Map()
    const neighbors=adjacentCloseTargets(tabOrder.filter(tid=>eligibleIds.has(tid)),skipped)
    const nativeNeighbors=adjacentCloseTargets(live.filter(eligibleCloseTab).map(t=>t.id),skipped)
    return tid=>{
      const sibling=siblings.get(tid)
      return (eligibleIds.has(sibling)?sibling:null)??neighbors.get(tid)??nativeNeighbors.get(tid)
    }
  }
  function syncCloseSuccessors(id,ws,tabs,excluding=[],onlyTabId=null){
    if(!managedClosePolicy()&&!closeSuccessors.has(id))return
    return queueCloseSuccessors(id,async()=>{
      if(current(id)!==ws)return
      const policy=closeTabPolicy(),live=(await api.tabs.query({windowId:id})).sort((a,b)=>a.index-b.index),byId=new Map(live.map(t=>[t.id,t]))
      const eligible=live.filter(eligibleCloseTab),eligibleIds=new Set(eligible.map(t=>t.id))
      const activeId=currentNavigationActive(id,ws,live)
      if(activeId!=null&&!recent.get(id)?.length)touch(id,activeId)
      let fallback=()=>undefined
      if(policy!=='native'){
        const root=(await readNavigationTree(ws)).root
        fallback=closeFallbacks(id,ws,tabs,live,root,policy,activeId,excluding)
      }
      const owned=closeSuccessors.get(id)
      if(owned)for(const tid of owned.keys())if(!byId.has(tid))owned.delete(tid)
      // Arm the active tab first. Inactive tabs have a local pre-armed
      // fallback, so quick native activate/close need not wait on metadata.
      for(const t of [...live].sort((a,b)=>Number(b.id===activeId)-Number(a.id===activeId))){
        if(onlyTabId!==null&&t.id!==onlyTabId)continue
        let target
        if(policy!=='native'&&eligibleIds.has(t.id)){
          target=(policy==='recent'&&(t.id===activeId||onlyTabId===t.id)?recentCloseTarget(eligible,recent.get(id)??[],t.id,excluding):null)??
            fallback(t.id)
        }
        await writeCloseSuccessor(id,t,target)
      }
    })
  }
  // On activation, prepare the close link immediately using native fields
  // and cached tree metadata, without waiting for background observation.
  function armActiveCloseSuccessor(id,ws,tabId){
    const policy=closeTabPolicy()
    if(policy==='native')return
    void trackObservation(()=>queueCloseSuccessors(id,async()=>{
      const stillActive=()=>current(id)===ws&&closeTabPolicy()===policy&&nativeActiveTabs.get(id)?.tabId===tabId
      if(!stillActive())return
      const live=(await api.tabs.query({windowId:id})).sort((a,b)=>a.index-b.index),tab=live.find(t=>t.id===tabId&&eligibleCloseTab(t))
      if(!tab||!stillActive())return
      let target
      if(policy==='recent')target=recentCloseTarget(live.filter(eligibleCloseTab),recent.get(id)??[],tabId)
      else{
        const tree=trees.get(ws.id)
        if(!tree)return // the full refresh will reconcile an invalidated tree
        const tabs=await tabsFor(id,ws,null,true,tree)
        if(!stillActive()||trees.get(ws.id)!==tree)return
        target=closeFallbacks(id,ws,tabs,live,tree.root,policy,tabId)(tabId)
      }
      if(tab&&target!=null)await writeCloseSuccessor(id,tab,target)
    })).catch(warn)
  }
  // Debugging is explicitly enabled for one managed window, never persisted.
  // Only categorical fields are retained, not actual URLs, titles or error text.
  let navigationTrace = null, navigationListeners = []
  const safeMode = () => registry.navigationSafeMode === true
  const navigationKind = url => bookmarkUrlKind(url,setupUrl)
  const traceFields = t => ({url:navigationKind(t.url),pending:navigationKind(t.pendingUrl),loading:t.status==='loading',discarded:!!t.discarded,active:!!t.active,titleLooksLikeAddress:titleLooksLikeAddress(t.title),identityMatches:t.cookieStoreId===current(t.windowId)?.containerId})
  function traceEvent(windowId,tabId,event,fields={}){
    const trace=navigationTrace
    if(!trace||trace.windowId!==windowId||!current(windowId)||!Number.isInteger(tabId))return
    if(!trace.labels.has(tabId))trace.labels.set(tabId,trace.labels.size+1)
    trace.events.push({ms:Date.now()-trace.started,tab:trace.labels.get(tabId),event,...fields})
    if(trace.events.length>300)trace.events.shift()
  }
  function stopNavigationListeners(){for(const [event,fn] of navigationListeners)event.removeListener(fn);navigationListeners=[]}
  async function startNavigationTrace(id){
    stopNavigationListeners()
    const trace={windowId:id,started:Date.now(),events:[],labels:new Map(),webNavigation:false}
    navigationTrace=trace
    for(const t of await api.tabs.query({windowId:id}))traceEvent(id,t.id,'initial',traceFields(t))
    // Optional read-only permission. It does not permit blocking requests.
    if(await api.permissions?.contains({permissions:['webNavigation']}).catch(()=>false)){
      const nav=api.webNavigation
      if(nav){
        for(const [event,name] of [[nav.onBeforeNavigate,'navigation-start'],[nav.onCommitted,'navigation-commit'],[nav.onCompleted,'navigation-complete'],[nav.onErrorOccurred,'navigation-error']]){
          if(!event?.addListener)continue
          const fn=d=>{
            if(navigationTrace!==trace||d.frameId!==0||!Number.isInteger(d.tabId)||d.tabId<0)return
            const fields={url:navigationKind(d.url)}
            // Only a bounded internal error code, never arbitrary error text.
            if(name==='navigation-error')fields.code=/^(?:NS_ERROR_[A-Z0-9_]+|NS_BINDING_ABORTED|NS_BINDING_REDIRECTED|SEC_ERROR_[A-Z0-9_]+|SSL_ERROR_[A-Z0-9_]+)$/.test(d.error??'')?d.error:'other'
            // Known window mapping avoids a round trip on the usual path.
            if(trace.labels.has(d.tabId))traceEvent(id,d.tabId,name,fields)
            else void api.tabs.get(d.tabId).then(t=>{if(navigationTrace===trace&&!t.incognito&&t.windowId===id)traceEvent(id,d.tabId,name,fields)}).catch(()=>{})
          }
          event.addListener(fn);navigationListeners.push([event,fn])
        }
        trace.webNavigation=navigationListeners.length>0
      }
    }
    return {webNavigation:trace.webNavigation}
  }
  async function navigationReport(id){
    const trace=navigationTrace?.windowId===id?navigationTrace:null
    const active=(await api.tabs.query({windowId:id})).find(t=>t.active)
    return {text:JSON.stringify({version:1,recording:!!trace,webNavigation:!!trace?.webNavigation,safeMode:safeMode(),automaticUnloadingPaused:!!registry.automaticUnloadingPaused,domainRules:(registry.domainRoutes??[]).length,active:active?traceFields(active):null,events:trace?.events??[],save:saveDiagnostics.get(id)??null},null,2)}
  }
  const faviconStorageKey='arcbery.favicons.v1'
  const faviconCache=new Map(), liveIcons=new Map();let faviconDirty=false,faviconRevision=0
  const inlineIcon=url=>typeof url==='string' && /^data:image\/[a-z0-9.+-]+[;,]/i.test(url) && url.length<=8*1024
  const iconKey=(containerId,url)=>{const origin=faviconOrigin(url);return origin?JSON.stringify([containerId,origin]):null}
  function observeIcon(tab, value=tab.favIconUrl) {
    if(!value || typeof value!=='string')return
    const key=iconKey(tab.cookieStoreId,tab.url);if(!key)return
    // Keep native event values when a subsequent tabs.query omits them. Do
    // not fetch closed bookmarks or send their URLs to external services.
    liveIcons.set(tab.id,{url:tab.url,value})
    if(!inlineIcon(value)||faviconCache.get(key)===value)return
    faviconCache.delete(key);faviconCache.set(key,value);faviconDirty=true;faviconRevision++
    while(faviconCache.size>1000)faviconCache.delete(faviconCache.keys().next().value)
  }
  async function persistIcons(){if(faviconDirty){await api.storage.local.set({[faviconStorageKey]:[...faviconCache]});faviconDirty=false}}
  function getIcon(tab){
    observeIcon(tab);const seen=liveIcons.get(tab.id),native=tab.favIconUrl||(seen&&seen.url===tab.url?seen.value:null),cached=faviconCache.get(iconKey(tab.cookieStoreId,tab.url))
    // Do not turn scrolling through unloaded placeholders into icon network requests.
    return tab.discarded&&!inlineIcon(native)?cached:native||cached
  }
  function bookmarkIcons(ws,nodes) {
    const result=Object.create(null)
    for(const n of nodes.values()){const origin=faviconOrigin(n.url);if(origin&&!result[origin]){const cached=faviconCache.get(iconKey(ws.containerId,n.url));if(cached)result[origin]=cached}}
    return result
  }
  const defaultBudget = 150
  const loadedBudget = () => registry.loadedBudget ?? defaultBudget
  function touch(windowId, tabId) {
    if (!Number.isInteger(tabId)) return
    const order = recent.get(windowId) ?? []
    recent.set(windowId, [tabId, ...order.filter(x=>x!==tabId)])
  }
  const canDiscard = t => !t.active && !t.pinned && !t.discarded && !t.audible && !t.attention &&
    t.status!=='loading' && (!t.pendingUrl || t.pendingUrl===t.url) && t.autoDiscardable!==false && !inSplitView(t) && canAutoReopen(t.url) &&
    !Object.values(t.sharingState??{}).some(Boolean)
  async function createRestoredTab(options, tab, lazy = false) {
    // Firefox creates these placeholders without making a network request.
    const discarded = lazy && !options.pinned && canAutoReopen(options.url)
    const next = await createTab({...options,...(discarded?{discarded:true,title:tab.title||options.url}:{})})
    if (tab.customTitle) await setTabValue(next.id,TITLE_KEY,tab.customTitle)
    if (tab.protected || tab.muted) {
      try { await api.tabs.update(next.id,{...(tab.protected?{autoDiscardable:false}:{}),...(tab.muted?{muted:true}:{})}) }
      catch(err) { await api.tabs.remove(next.id).catch(warn); throw err }
    }
    return next
  }
  const durableUndo = entry => ['deleteFolder','deleteBookmark','bookmarkEdit','bookmarkMove','bookmarkGroup','bookmarkFlatten'].includes(entry.kind)
  const pushUndo = entry => { if(!replayingRedo)redoLog.length=0; undoLog.push(entry); if (undoLog.length > 30) undoLog.shift(); notifyRegistry() }
  const lastUndo = ws => [...undoLog].reverse().find(e => e.source === ws.id || e.dest === ws.id)
  const lastRedo = ws => [...redoLog].reverse().find(e => e.source === ws.id || e.dest === ws.id)
  const equal = (a,b) => JSON.stringify(a??null)===JSON.stringify(b??null)
  async function createTab(options) {
    const tab = await api.tabs.create(options)
    internalTabs.add(tab.id);seedNewTabMetadata(tab.id);return tab
  }
  // New root tabs go before existing unpinned tabs, without changing the
  // ordering of restored tabs, pinned tabs, or explicit children.
  async function firstOrdinaryIndex(id) {
    return (await api.tabs.query({windowId:id})).filter(t=>t.pinned).length
  }
  async function placeNativeRootFirst(tab) {
    const live=await api.tabs.get(tab.id).catch(()=>null)
    if(!live || live.pinned || live.openerTabId || live.discarded || live.windowId!==tab.windowId) return
    // A restored or duplicated tab can carry session associations. Preserve
    // those rather than treating every onCreated notification as a fresh root.
    if(await bindingOf(live.id) || await readTabValue(live.id,TREE_KEY) || await readTabValue(live.id,'data').catch(err=>{if(err instanceof SessionMetadataPending)throw err;return null})) return
    const index=await firstOrdinaryIndex(live.windowId)
    if(live.index!==index) await api.tabs.move(live.id,{windowId:live.windowId,index}).catch(warn)
  }
  // Write-ahead recovery records live independently of normal session metadata.
  // An interrupted multi-API operation is never replayed using stale native IDs.
  // Retain validated pre-operation data and import input for non-destructive recovery.
  const journalKey='arcbery.transactions.v1';let transactions=[]
  const persistTransactions=()=>api.storage.local.set({[journalKey]:transactions})
  async function transaction(kind, operation, input=null, scope=null) {
    if(transactions.length>=8)throw Error('Review interrupted operations in Backup / import before starting another bulk operation.')
    const {text}=await exportBackup(scope), record={id:crypto.randomUUID(),kind,startedAt:Date.now(),phase:'prepared',backup:text,...(input?{input}:{})}
    transactions.push(record)
    try{await persistTransactions()}catch(err){transactions.pop();throw err}
    try{
      const result=await operation(record);await save()
      // Persist committed before pruning, so a crash during pruning is harmless.
      record.phase='committed';await persistTransactions();transactions=transactions.filter(t=>t!==record);await persistTransactions().catch(warn);notifyRegistry();return result
    }catch(err){if(err.arcberyNoMutation){transactions=transactions.filter(t=>t!==record);await persistTransactions().catch(warn);notifyRegistry();throw err}record.phase='interrupted';record.error=String(err.message??err).slice(0,500);if(!transactions.includes(record))transactions.push(record);await persistTransactions().catch(warn);notifyRegistry();throw err}
  }
  const setupUrl = api.runtime.getURL('workspace/setup.html')
  const settingsUrl = api.runtime.getURL('workspace/settings.html')
  const toolbarPickerUrl = api.runtime.getURL('workspace/picker.html')
  const emptyUrl = url => isBlank(url) || url === setupUrl
  let lastFocused = null
  const USER=0, VIEW=1, MAINTENANCE=2
  const queues=[[],[],[]], observations=new Set(), idleWaiters=new Set()
  let writing=false, drainScheduled=false
  const hasJobs=()=>queues.some(q=>q.length)
  const userWaiting=()=>queues[USER].length>0
  function checkIdle(){if(!writing&&!drainScheduled&&!hasJobs()&&!observations.size){for(const done of idleWaiters)done();idleWaiters.clear()}}
  function enqueue(fn, priority=USER){
    const result=new Promise((resolve,reject)=>queues[priority].push({fn,resolve,reject}))
    if(!writing&&!drainScheduled){drainScheduled=true;queueMicrotask(drain)}
    // Match the previous queue's error reporting without poisoning later jobs.
    result.catch(err=>{if(err!==staleObservation)warn(err)});return result
  }
  async function drain(){
    drainScheduled=false;writing=true
    try{
      while(hasJobs()){
        const {fn,resolve,reject}=queues.find(q=>q.length).shift()
        try{resolve(await fn())}catch(err){reject(err)}
      }
    }finally{writing=false;checkIdle()}
  }
  function trackObservation(fn){
    const promise=Promise.resolve().then(fn);observations.add(promise)
    const done=()=>{observations.delete(promise);checkIdle()}
    promise.then(done,done);return promise
  }
  function idle(){if(!writing&&!drainScheduled&&!hasJobs()&&!observations.size)return Promise.resolve();return new Promise(resolve=>idleWaiters.add(resolve))}
  // Session metadata belongs to Arcbery and follows a native tab ID until
  // that tab closes. Reuse confirmed fields on the interactive path instead
  // of making five Firefox round trips per tab per command. Restored and
  // duplicated tabs have new IDs and must be observed independently.
  const metadataVersions=new Map();let metadataSequence=0
  const metadataVersion=id=>metadataVersions.get(id)??0
  const navigationMetadata=new Map(),metadataWrites=new Set(),pendingTabMetadata=new Map()
  const metadataFields=new Map([['data','data'],[TREE_KEY,'localTree'],[TITLE_KEY,'customTitle'],[TREE_ID_KEY,'identity'],[TAB_KEY,'binding']])
  const staleObservation=Symbol('stale observation')
  class SessionMetadataPending extends Error {
    constructor(){super('Firefox has not returned the tab session data yet. Retry this action; other tabs remain available.')}
  }
  const cachedMetadata=id=>{
    const entry=navigationMetadata.get(id)
    return !metadataWrites.has(id)&&entry?.version===metadataVersion(id)?entry:null
  }
  const completeMetadata=entry=>!!entry&&[...metadataFields.values()].every(field=>Object.hasOwn(entry,field))
  const ensureMetadataVersion=id=>{
    if(!metadataVersions.has(id))metadataVersions.set(id,++metadataSequence)
    return metadataVersion(id)
  }
  // Only time out read-only IPC. Never race a mutation against a timer:
  // an apparently failed native write might otherwise commit after rollback.
  async function boundedRead(promise,error=new SessionMetadataPending(),ms=700){
    let timer
    try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(error),ms)})])}
    finally{clearTimeout(timer)}
  }
  async function writeTabValue(id,key,value,remove=false){
    const prior=cachedMetadata(id),version=++metadataSequence
    metadataVersions.set(id,version);metadataWrites.add(id)
    try{
      const result=await (remove?api.sessions.removeTabValue(id,key):api.sessions.setTabValue(id,key,value))
      if(metadataVersion(id)===version){
        const nextVersion=++metadataSequence,field=metadataFields.get(key)
        metadataVersions.set(id,nextVersion)
        if(field)navigationMetadata.set(id,{...prior,version:nextVersion,[field]:remove?undefined:structuredClone(value)})
        else navigationMetadata.delete(id)
      }
      return result
    }catch(err){
      if(metadataVersion(id)===version){metadataVersions.set(id,++metadataSequence);navigationMetadata.delete(id)}
      throw err
    }finally{metadataWrites.delete(id)}
  }
  const setTabValue=(id,key,value)=>writeTabValue(id,key,value)
  const removeTabValue=(id,key)=>writeTabValue(id,key,undefined,true)
  async function readTabValue(id,key,fresh=false){
    const field=metadataFields.get(key),cached=cachedMetadata(id)
    if(!fresh&&field&&cached&&Object.hasOwn(cached,field))return cached[field]
    const version=ensureMetadataVersion(id)
    const value=await boundedRead(api.sessions.getTabValue(id,key))
    if(field&&!metadataWrites.has(id)&&metadataVersion(id)===version)
      navigationMetadata.set(id,{...cachedMetadata(id),version,[field]:value})
    return value
  }
  function observeTabMetadata(id){
    const version=ensureMetadataVersion(id),pending=pendingTabMetadata.get(id)
    if(pending?.version===version)return pending.promise
    const previous=cachedMetadata(id)
    // Read each tab independently so one stalled native tab does not prevent
    // all other completed reads from becoming usable by foreground commands.
    const promise=Promise.all([...metadataFields].map(async([key,field])=>{
      try{return [field,await api.sessions.getTabValue(id,key),true]}
      catch(err){
        if(previous&&Object.hasOwn(previous,field))return [field,previous[field],true]
        // Legacy 'data' is optional. Do not cache an unconfirmed absence
        // for any of Arcbery's own fields if Firefox refused the read.
        return [field,undefined,key==='data']
      }
    })).then(fields=>{
      const entry={version}
      for(const [field,value,ok] of fields)if(ok)entry[field]=value
      if(!completeMetadata(entry))
        return api.tabs.get(id).then(()=>{throw new SessionMetadataPending()},()=>{throw staleObservation})
      if(!metadataWrites.has(id)&&metadataVersion(id)===version)navigationMetadata.set(id,entry)
      return entry
    })
    const request={version,promise};pendingTabMetadata.set(id,request)
    const done=()=>{if(pendingTabMetadata.get(id)===request)pendingTabMetadata.delete(id)}
    promise.then(done,done);return promise
  }
  async function readMetadata(tabs,{fresh=false,freshIds=null,background=false}={}){
    return new Map(await Promise.all(tabs.map(async t=>{
      const cached=cachedMetadata(t.id),force=fresh||freshIds?.has(t.id)
      const value=!force&&completeMetadata(cached)?cached:
        background||fresh?await observeTabMetadata(t.id):await boundedRead(observeTabMetadata(t.id))
      if(!background&&!fresh&&(value.version!==metadataVersion(t.id)||metadataWrites.has(t.id)))throw new SessionMetadataPending()
      return [t.id,value]
    })))
  }
  function seedNewTabMetadata(id){
    // tabs.create (unlike sessions.restore or tabs.duplicate) creates a
    // fresh native tab with no pre-existing extension session values.
    const version=++metadataSequence;metadataVersions.set(id,version)
    const entry={version}
    for(const field of metadataFields.values())entry[field]=undefined
    navigationMetadata.set(id,entry)
  }
  async function cachedWindowMetadata(id){
    const tabs=await api.tabs.query({windowId:id}),entries=new Map()
    for(const t of tabs){const cached=cachedMetadata(t.id);if(!completeMetadata(cached))return null;entries.set(t.id,cached)}
    return entries
  }
  // A full fresh scan is reserved for a backup/checkpoint observation.
  // Routine title, favicon and loading events only refresh their own tab;
  // unrelated tabs reuse confirmed fields. Per-tab in-flight reads are shared.
  function observeMetadata(id,freshIds=null){
    return api.tabs.query({windowId:id}).then(tabs=>readMetadata(tabs,{fresh:freshIds===null,freshIds,background:true}))
  }
  // Observation happens outside the mutation writer. Views with complete
  // confirmed metadata need not wait for an already-stalled fresh observation.
  function readAhead(id,fn,priority=MAINTENANCE,freshIds=null){return trackObservation(async()=>{
    for(;;){
      let prepared
      try{
        prepared=priority===VIEW?await cachedWindowMetadata(id):null
        if(!prepared)prepared=await observeMetadata(id,priority===VIEW?new Set():freshIds)
      }catch(err){
        if(!current(id))prepared=new Map()
        else if(err===staleObservation)continue
        else throw err
      }
      try{return await enqueue(()=>fn(prepared),priority)}catch(err){if(err!==staleObservation)throw err}
    }
  })}
  const save = () => { registry.recoveryLog = undoLog.filter(durableUndo).map(({redoTree,redoGroup,...entry})=>entry); return api.storage.local.set({ [STORAGE_KEY]: registry }) }
  const notify = windowId => { void api.runtime.sendMessage({ workspaceChanged: true, windowId }).catch(() => {}) }
  const notifyRegistry = () => { for (const id of windows.keys()) notify(id);void api.runtime.sendMessage({workspaceSettingsChanged:true}).catch(()=>{}) }
  const current = id => registry.workspaces[windows.get(id)]
  // Invalidate the last empty observation synchronously, before queued captures.
  function tabsChanged(id) {
    tabRevisions.set(id, (tabRevisions.get(id) ?? 0) + 1)
    const ws = current(id); if (ws) ws.emptyOnClose = false
  }
  const isEmptyTab = t => !!t.url && !titleLooksLikeAddress(t.title) && emptyUrl(t.url) && (!t.pendingUrl || emptyUrl(t.pendingUrl)) && !t.pinned && !t.bookmarkId
  const getNode = async id => { try { return (await api.bookmarks.get(id))[0] } catch { return null } }
  const getWindow = async id => { try { return await api.windows.get(id) } catch { return null } }
  const bindingOf=async(id,fresh=false)=>{
    try{return await readTabValue(id,TAB_KEY,fresh)}
    catch(err){if(fresh||err instanceof SessionMetadataPending)throw err;return null}
  }
  // Final shared boundary for every Arcbery-created native bookmark. Only
  // validated backup restoration may re-create a previously saved non-web URL.
  async function createNativeBookmark(options, {restoreLegacy=false} = {}) {
    const restricted = Object.hasOwn(options,'url') && !canSaveBookmarkUrl(options.url)
    if(restricted && !restoreLegacy)throw Error('Cannot bookmark this Firefox or non-web page. Only HTTP(S) pages can be saved.')
    const node=await api.bookmarks.create(options)
    if(Object.hasOwn(options,'url') && !restoreLegacy && !canSaveBookmarkUrl(node.url)){
      // Remove only the exact newly created ID, never an existing bookmark.
      await api.bookmarks.remove(node.id)
      throw Error('Firefox returned a non-web bookmark. Only HTTP(S) pages can be saved.')
    }
    return node
  }
  async function rootFolder() {
    if (registry.rootId && await getNode(registry.rootId)) return registry.rootId
    registry.rootId = (await createNativeBookmark({ parentId: 'unfiled_____', title: 'Workspaces' })).id
    await save(); return registry.rootId
  }
  async function folderFor(ws) {
    if (ws.folderId && await getNode(ws.folderId)) return ws.folderId
    ws.folderId = (await createNativeBookmark({ parentId: await rootFolder(), title: ws.name })).id
    trees.delete(ws.id); await save(); return ws.folderId
  }
  async function treeFor(ws) {
    const folderId = await folderFor(ws)
    if (!trees.has(ws.id)) {
      const root = (await api.bookmarks.getSubTree(folderId))[0]
      trees.set(ws.id, { root, nodes: flattenBookmarks(root), revision: `${treeEpoch}:${++treeSequence}` })
    }
    return trees.get(ws.id)
  }
  // Read-only traversal never creates or repairs bookmark folders or
  // holds the mutation writer if the cached tree was invalidated.
  async function readNavigationTree(ws){
    const cached=trees.get(ws.id)
    if(cached)return cached
    const root=(await api.bookmarks.getSubTree(ws.folderId))[0]
    return {root,nodes:flattenBookmarks(root)}
  }
  async function identityExists(id) {
    if (id === DEFAULT_CONTAINER) return true
    try { return !!(await api.contextualIdentities.get(id)) } catch { return false }
  }
  async function tabsFor(windowId, ws, prepared=null, navigationOnly=false, navigationTree=null) {
    const tabs=(await api.tabs.query({windowId})).sort((a,b)=>a.index-b.index)
    if(prepared&&(prepared.size!==tabs.length||tabs.some(t=>prepared.get(t.id)?.version!==metadataVersion(t.id))))throw staleObservation
    const { nodes } = navigationOnly?(navigationTree??await readNavigationTree(ws)):await treeFor(ws)
    const ids = new Set(tabs.map(t => t.id))
    const overrides = treeOverrides.get(windowId) ?? new Map()
    // Stable session values survive native Undo Close Tab, whose numeric
    // Firefox tab IDs are new. Keep the stable parent even when it is closed.
    // Native fields (active, order, URL, opener, discarded) are still live.
    // A new child not yet observed uses its native opener until its session
    // metadata arrives. The ordinary reconciliation below remains authoritative.
    const values=navigationOnly?new Map(tabs.map(t=>[t.id,navigationMetadata.get(t.id)??{}])):prepared??await readMetadata(tabs)
    if(!navigationOnly)for(const [tid,value] of values)if(!metadataWrites.has(tid)&&value.version===metadataVersion(tid)&&completeMetadata(value))navigationMetadata.set(tid,value)
    const metadata=tabs.map(t=>{
      const {data,localTree,customTitle,identity,binding}=values.get(t.id)
      const override=overrides.get(t.id)??localTree
      const preferred=override&&'parentId'in override?override.parentId:data&&'parentId'in data?data.parentId:t.openerTabId
      return {t,data,override,customTitle,identity,preferred,binding}
    })
    const stable=new Map(),usedKeys=new Set(),byKey=new Map()
    // Duplication copies session data too. Prefer the original live tab when
    // both copies are present, then give the duplicate its own stable key.
    for(const m of [...metadata].sort((a,b)=>Number(b.identity?.nativeId===b.t.id)-Number(a.identity?.nativeId===a.t.id))){
      let key=m.identity?.key
      if(typeof key!=='string'||usedKeys.has(key)){key=crypto.randomUUID();if(m.identity?.key)m.identity=undefined}
      usedKeys.add(key);stable.set(m.t.id,key);byKey.set(key,m.t.id)
    }
    // Retain stable ancestry, not just the immediate parent's native ID.
    // Closing an intermediate node promotes its children to the nearest
    // surviving ancestor. Keeping the missing parent's key allows native or
    // Arcbery undo to reconnect the original tree without moving live tabs.
    const priorByKey=new Map((ws.snapshot??[]).filter(t=>t.treeKey).map(t=>[t.treeKey,t]))
    const priorById=new Map((ws.snapshot??[]).map(t=>[t.id,t]))
    const priorLineage=key=>{
      const chain=[],seen=new Set();let t=priorByKey.get(key)
      while(t?.treeKey&&!seen.has(t.treeKey)){seen.add(t.treeKey);chain.push(t.treeKey);t=priorById.get(t.parentId)}
      return chain
    }
    const refs=new Map(metadata.map(({t,data,override,identity,preferred})=>{
      const key=stable.get(t.id)
      // Firefox may rewrite an opener when a tab is reordered or moved.
      // Once observed, that relationship belongs to the Arcbery tree; only
      // an explicit tree edit (local or legacy session data) can replace it.
      const explicitParent=override&&'parentId'in override||data&&'parentId'in data
      const sameRef=!!identity?.parentKey&&(!explicitParent||preferred===identity.parentNativeId||preferred===undefined)
      let parentKey=sameRef?identity.parentKey:ids.has(preferred)&&preferred!==t.id?stable.get(preferred):null
      if(parentKey===key)parentKey=null
      const tail=sameRef&&parentKey?(Array.isArray(identity.ancestorKeys)&&identity.ancestorKeys[0]===parentKey?identity.ancestorKeys:priorLineage(parentKey)):[]
      return [key,{sameRef,parentKey,parentNativeId:byKey.get(parentKey)??(parentKey?identity?.parentNativeId:null),candidates:parentKey?[parentKey,...tail.slice(1)]:[]}]
    }))
    const lineage=key=>{
      const chain=[],seen=new Set([key]);let candidates=refs.get(key)?.candidates??[]
      while(candidates.length){const [ancestor,...rest]=candidates;if(seen.has(ancestor))break;seen.add(ancestor);chain.push(ancestor);candidates=refs.get(ancestor)?.candidates??rest}
      return chain
    }
    const result=await Promise.all(metadata.map(async ({t,data,override,customTitle,identity,preferred,binding})=>{
      const key=stable.get(t.id),ref=refs.get(key),ancestorKeys=lineage(key)
      const parentId=byKey.get(ancestorKeys.find(k=>byKey.has(k)))??null
      const directParentId=byKey.get(ref.parentKey)??null
      const next={key,nativeId:t.id,parentKey:ref.parentKey,parentNativeId:ref.parentNativeId,...(ancestorKeys.length>1?{ancestorKeys}:{})}
      // Only rewrite the direct association when its original parent returns,
      // not when the displayed parent is a temporary surviving ancestor.
      if(!navigationOnly&&directParentId!==null&&preferred!==directParentId&&ref.sameRef){const value={parentId:directParentId,folded:!!(override?.folded??data?.folded)};await setTabValue(t.id,TREE_KEY,value);overrides.delete(t.id)}
      if(!navigationOnly&&JSON.stringify(next)!==JSON.stringify(identity))await setTabValue(t.id,TREE_ID_KEY,next).catch(warn)
      const bookmarkId=validBinding(ws,t,binding,nodes)
      // Explicit Follow page title can opt in even after a tab was renamed
      // before pinning. Its ordinary-tab custom name remains available if unpinned.
      const follows=bookmarkId&&autoTitleRecord(nodes.get(bookmarkId))
      return {id:t.id,treeKey:next.key,index:t.index,url:t.url??'',title:(follows?t.title:customTitle||t.title)||'',...(customTitle?{customTitle}:{}),active:!!t.active,pinned:!!t.pinned,
        discarded:!!t.discarded,splitViewId:t.splitViewId,favIconUrl:navigationOnly?undefined:getIcon(t),cookieStoreId:t.cookieStoreId,
        protected:t.autoDiscardable===false,audible:!!t.audible,muted:!!t.mutedInfo?.muted,loading:t.status==='loading',
        parentId,folded:!!(override?.folded??data?.folded),...(t.pendingUrl?{pendingUrl:t.pendingUrl}:{}),
        bookmarkId}
    }))
    // Firefox's duplicate-tab/session restore can copy session values. Retain one attachment;
    // the other tabs stay visible as ordinary tabs instead of being silently closed.
    const used = new Set()
    for (const tab of [...result].sort((a, b) => Number(b.active) - Number(a.active))) {
      if (!tab.bookmarkId) continue
      if (used.has(tab.bookmarkId)) {
        if(!navigationOnly)await removeTabValue(tab.id, TAB_KEY).catch(warn)
        tab.bookmarkId = null
      } else used.add(tab.bookmarkId)
    }
    return result
  }
  // Only positively identified default titles follow the page. Legacy
  // bookmarks have no title-provenance flag and remain fixed until opted in.
  // The native saved title and URL are never rewritten by automatic updates.
  function autoTitleRecord(node){
    const record=registry.autoBookmarkTitles?.[node?.id]
    return node?.url&&record?.baseTitle===node.title&&record?.baseUrl===node.url&&typeof record.title==='string'?record:null
  }
  function setAutoTitle(node,title=node.title){
    (registry.autoBookmarkTitles??={})[node.id]={baseTitle:node.title,baseUrl:node.url,title:typeof title==='string'&&title.trim()&&title.length<=16384?title:node.url}
  }
  function restoreAutoTitle(id,record){
    if(record)(registry.autoBookmarkTitles??={})[id]=structuredClone(record)
    else if(registry.autoBookmarkTitles)delete registry.autoBookmarkTitles[id]
  }
  function sameTitleUrl(a,b){
    if(a===b)return true
    try{return new URL(a).href===new URL(b).href}catch{return false}
  }
  function pageTitleFor(node,tab){
    // A bookmark is a saved resource, not an alias for every unrelated page
    // visited in the same native tab. Never persist a transient loading title.
    if(!tab||tab.discarded||tab.loading||!sameTitleUrl(tab.url,node.url)||
      tab.pendingUrl&&!sameTitleUrl(tab.pendingUrl,node.url))return null
    const title=typeof tab.title==='string'?tab.title.trim():''
    return title&&title.length<=16384&&!titleLooksLikeAddress(title)?title:null
  }
  function bookmarkPageTitles(nodes,tabs=[]){
    const result=Object.create(null),records=registry.autoBookmarkTitles
    if(!records)return result
    const attached=new Map(tabs.filter(t=>t.bookmarkId).map(t=>[t.bookmarkId,t]))
    const ids=Object.keys(records),candidates=ids.length<nodes.size?ids:nodes.keys()
    for(const id of candidates){
      const n=nodes.get(id),record=autoTitleRecord(n)
      if(record)result[id]=pageTitleFor(n,attached.get(id))??record.title
    }
    return result
  }
  function reconcilePageTitles(nodes,tabs){
    let changed=false
    for(const [id,title] of Object.entries(bookmarkPageTitles(nodes,tabs))){
      const record=registry.autoBookmarkTitles[id]
      if(record.title!==title){record.title=title;changed=true}
    }
    return changed
  }
  async function capture(id,prepared=null,{successors=true}={}) {
    const ws = current(id)
    if (!ws || !await getWindow(id)) return
    const revision = tabRevisions.get(id) ?? 0
    const all = await tabsFor(id, ws, prepared)
    if (!all.length || revision !== (tabRevisions.get(id) ?? 0)) {
      ws.emptyOnClose = false; return // an uncertain observation cannot justify deletion
    }
    const tabs = all.filter(t => t.url !== setupUrl || !isEmptyTab(t))
    ws.emptyOnClose = all.every(isEmptyTab)
    const snapshot = tabs.map(({ favIconUrl, audible, loading, ...t }) => t)
    const titlesChanged=registry.autoBookmarkTitles&&reconcilePageTitles((trees.get(ws.id)??await treeFor(ws)).nodes,tabs)
    // A picker window is not a new numbered workspace until it is kept.
    const committed = ws.pendingUntitledName && (hasWorkspaceContent(all) || (await treeFor(ws)).root.children?.length)
      ? await commitProvisionalName(ws) : false
    await persistIcons()
    if (committed || titlesChanged || JSON.stringify(snapshot) !== JSON.stringify(ws.snapshot)) {ws.snapshot = snapshot; ws.updated = Date.now(); await save()}
    if (committed) notifyRegistry()
    if(successors)await syncCloseSuccessors(id,ws,all)
    return all
  }
  async function captureAfterAction(id){
    const ws=current(id);if(!ws)return
    const prepared=await cachedWindowMetadata(id)
    let captured=false
    if(prepared){
      try{captured=!!await capture(id,prepared,{successors:false})}
      catch(err){if(err!==staleObservation&&!(err instanceof SessionMetadataPending))throw err}
    }
    if(!captured)ws.emptyOnClose=false
    notify(id)
    // A completed mutation must not wait for an unrelated new tab's session
    // metadata merely to rebuild the persisted snapshot and close successors.
    if(!captured||managedClosePolicy())void refresh(id).catch(warn)
  }
  async function bindWindow(id, ws) {
    if ([...windows].some(([owner, workspaceId]) => owner !== id && workspaceId === ws.id)) {
      throw Error('Workspace already belongs to another window.')
    }
    await api.sessions.setWindowValue(id, WINDOW_KEY, ws.id)
    windows.set(id, ws.id); ws.status = 'open'; ws.emptyOnClose = false; delete ws.nativeSessionId; await save()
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
  async function numberUntitledWorkspace(ws) {
    const name = allocateUntitledName()
    const folder = ws.folderId ? await getNode(ws.folderId) : null
    // Rename only a clearly owned root-level folder with the old default
    // title. Do not overwrite externally renamed or moved bookmark folders.
    if (folder && registry.rootId && folder.parentId === registry.rootId &&
        !folder.url && folder.title === ws.name &&
        !Object.values(registry.workspaces).some(other => other.id !== ws.id && other.folderId === folder.id)) {
      try { await api.bookmarks.update(folder.id, { title: name }) } catch (err) { warn(err) }
    }
    ws.name = name; trees.delete(ws.id)
  }
  const hasWorkspaceContent = tabs => tabs.some(t => t.pinned || t.bookmarkId || (t.url && !emptyUrl(t.url)) || (t.pendingUrl && !emptyUrl(t.pendingUrl)))
  async function commitProvisionalName(ws) {
    if (!ws.pendingUntitledName) return false
    if (ws.name === 'Untitled workspace') await numberUntitledWorkspace(ws)
    delete ws.pendingUntitledName; ws.fresh = false
    for (const [id, owner] of windows) if (owner === ws.id) await setTitle(id, ws)
    return true
  }
  async function commitRetainedName(ws) {
    // Cleanup/restore can preserve a provisional workspace if real content
    // arrived while the window was closing. Number it only if content remains.
    if (!registry.workspaces[ws.id] || !ws.pendingUntitledName) return
    const folder = ws.folderId ? await getNode(ws.folderId) : null
    if (hasWorkspaceContent(ws.snapshot ?? []) || (folder && (await api.bookmarks.getChildren(folder.id)).length)) await commitProvisionalName(ws)
  }
  async function migrateUntitledNames() {
    for (const ws of Object.values(registry.workspaces)) {
      if (ws.pendingUntitledName) { await commitRetainedName(ws); continue }
      if (ws.name === 'Untitled workspace') await numberUntitledWorkspace(ws)
    }
    await save()
  }
  async function newWorkspace(win, inherited, fresh) {
    const tabs = await api.tabs.query({ windowId: win.id })
    const proposed = inherited ?? tabs.find(t => t.active)?.cookieStoreId ?? DEFAULT_CONTAINER
    const containerId = await identityExists(proposed) ? proposed : DEFAULT_CONTAINER
    const ws = { id: uuid(), name: fresh ? 'Untitled workspace' : allocateUntitledName(), containerId, folderId: null, status: 'open',
      ...(fresh ? {pendingUntitledName: true} : {}), fresh, bookmarksVisible: false, expanded: [], snapshot: [], updated: Date.now() }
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
    if (fresh && !storedId) {
      await prepareNewWindow(win.id, ws)
      // The first tab can predate the window's onCreated handler. The newly
      // bound workspace, not the tab's guessed identity, owns its destination.
      for (const t of await api.tabs.query({windowId:win.id})) {
        if (t.cookieStoreId!==ws.containerId && !matchesIdentity(t,ws.containerId)) {
          identityCandidates.set(t.id,{windowId:win.id,workspaceId:ws.id})
          await correctNativeIdentity(t.id,ws,true)
        }
      }
    }
    await closeHidden(win.id, ws); await capture(win.id); notify(win.id); return ws
  }
  // Only offer setup on a newly opened, genuinely empty normal window. A URL
  // supplied by an external application or link is never replaced.
  async function prepareNewWindow(id, ws) {
    if (safeMode() || !ws?.fresh || ws.setupOffered) return false
    const tabs = await api.tabs.query({ windowId: id })
    if (tabs.some(t => t.url === setupUrl)) { ws.setupOffered = true; return true }
    if (tabs.length !== 1) return false
    const t = tabs[0]
    if (!['about:newtab', 'about:home'].includes(t.url) || titleLooksLikeAddress(t.title) || t.pinned || t.openerTabId ||
        (t.pendingUrl && t.pendingUrl !== t.url)) return false
    if (!await identityExists(ws.containerId)) return false
    const live = await api.tabs.get(t.id).catch(() => null)
    if (!live || titleLooksLikeAddress(live.title) || live.status==='loading' || live.url !== t.url || (live.pendingUrl && live.pendingUrl !== live.url)) return false
    // Always create the replacement before closing the original; avoid racing
    // native navigation and preserve it if the user has already started browsing.
    if (live.cookieStoreId === ws.containerId) {
      traceEvent(id,live.id,'arcbery-setup');await api.tabs.update(live.id, { url: setupUrl })
    } else {
      traceEvent(id,live.id,'arcbery-setup-replace');const replacement = await createTab({ windowId: id, index: live.index,
        active: false, cookieStoreId: ws.containerId, url: setupUrl })
      const latest = await api.tabs.get(live.id).catch(() => null)
      if (!safeMode() && latest?.url === live.url && !titleLooksLikeAddress(latest.title) && latest.status!=='loading' && (!latest.pendingUrl || latest.pendingUrl === latest.url)) {
        if(latest.active) await api.tabs.update(replacement.id,{active:true})
        await api.tabs.remove(live.id)
      } else if (latest) {
        await api.tabs.remove(replacement.id); return false
      }
    }
    ws.setupOffered = true; await save(); return true
  }
  // Firefox cannot change a live tab's cookie store. Recreate newly opened
  // web tabs in their workspace identity; do not infer URLs from titles or
  // touch existing/restored browsing sessions. This is post-creation routing,
  // not a guarantee against an initial request in the original cookie store.
  function nativeIdentityTarget(tab, allowBlank=false) {
    if (!tab || tab.incognito || inSplitView(tab) || tab.audible || Object.values(tab.sharingState??{}).some(Boolean)) return null
    if (tab.pendingUrl && tab.pendingUrl!==tab.url)
      return canSaveBookmarkUrl(tab.pendingUrl)?tab.pendingUrl:null
    if (canSaveBookmarkUrl(tab.url)) return tab.url
    // about:blank can be a placeholder for an external URL. Wait for Firefox
    // to supply the actual address rather than closing the placeholder.
    if (allowBlank && ['about:newtab','about:home'].includes(tab.url) &&
        !tab.pinned && !tab.openerTabId && !tab.discarded && !titleLooksLikeAddress(tab.title) && tab.status!=='loading' &&
        (!tab.pendingUrl || tab.pendingUrl===tab.url)) return tab.url
    return null
  }
  async function correctNativeIdentity(tabId, ws, allowBlank=false) {
    const candidate=identityCandidates.get(tabId)
    if(!candidate)return
    const live=await api.tabs.get(tabId).catch(()=>null)
    const owner=()=>current(candidate.windowId)===ws && ws.id===candidate.workspaceId && ws.containerId===destination
    const destination=ws?.containerId
    if(!live||!ws||safeMode()||!owner()||live.windowId!==candidate.windowId||live.incognito||matchesIdentity(live,destination)) {
      identityCandidates.delete(tabId);return
    }
    const url=nativeIdentityTarget(live,allowBlank)
    if(!url){
      // Keep waiting only for an unresolved/blank initial navigation. A
      // privileged or local page cannot be safely recreated by this API.
      const target=live.pendingUrl&&!isBlank(live.pendingUrl)?live.pendingUrl:live.url
      if(!isBlank(target)&&!canSaveBookmarkUrl(target))identityCandidates.delete(tabId)
      return
    }
    if(!await identityExists(destination)){identityCandidates.delete(tabId);return}
    // Fresh mismatched tabs are exceptional. Reconcile their metadata and
    // capture direct children before changing the native ID.
    const tabs=await tabsFor(live.windowId,ws), old=tabs.find(t=>t.id===tabId)
    if(!old){identityCandidates.delete(tabId);return}
    const [{localTree,identity,binding,data}]=[...(await readMetadata([live])).values()]
    const stillSame=t=>!!t&&owner()&&!safeMode()&&t.windowId===live.windowId&&t.cookieStoreId===live.cookieStoreId&&nativeIdentityTarget(t,allowBlank)===url
    const before=await api.tabs.get(tabId).catch(()=>null)
    if(!stillSame(before))return
    const undo=[];let replacement, removing=false
    const wasRouteCandidate=routeCandidates.has(tabId)
    try {
      traceEvent(live.windowId,tabId,'arcbery-identity-replace')
      // Fresh ordinary roots retain Arcbery's established newest-first
      // insertion rule; a late correction keeps the existing row position.
      const freshRoot=allowBlank&&!ws.fresh&&!before.pinned&&!before.openerTabId&&!before.discarded&&!binding&&!localTree&&!data&&old.parentId==null
      const options={windowId:live.windowId,cookieStoreId:destination,index:freshRoot?await firstOrdinaryIndex(live.windowId):before.index,active:false,pinned:!!before.pinned}
      if(canSaveBookmarkUrl(url))options.url=url
      replacement=await createRestoredTab(options,old,!!before.discarded)
      if(replacement.cookieStoreId!==destination||replacement.windowId!==live.windowId)throw Error('Firefox did not create the tab in the workspace identity.')
      // Preserve stable tree keys, explicit roots, custom titles, and any
      // valid existing bookmark binding, without copying cookies or page state.
      if(identity)await setTabValue(replacement.id,TREE_ID_KEY,{...identity,nativeId:replacement.id})
      await setTabValue(replacement.id,TREE_KEY,localTree??{parentId:identity?.parentNativeId??old.parentId,folded:old.folded})
      if(binding?.workspaceId===ws.id&&(await treeFor(ws)).nodes.get(binding.bookmarkId)?.url)await setTabValue(replacement.id,TAB_KEY,binding)
      const latest=await api.tabs.get(tabId).catch(()=>null)
      if(!stillSame(latest)){await api.tabs.remove(replacement.id);return}
      // Reparent direct descendants explicitly, including children whose
      // opener would otherwise be cleared by Firefox when the original closes.
      for(const child of tabs.filter(t=>t.parentId===tabId)){
        const currentChild=await api.tabs.get(child.id).catch(()=>null)
        if(currentChild?.windowId===live.windowId)await setTree(live.windowId,child.id,{parentId:replacement.id,folded:child.folded},undo)
      }
      const final=await api.tabs.get(tabId).catch(()=>null)
      if(!stillSame(final)){await rollbackChanges(undo);await api.tabs.remove(replacement.id);return}
      if(final.active)await api.tabs.update(replacement.id,{active:true})
      // Recheck after activation so a concurrent address-bar navigation is
      // never silently overwritten by an earlier observed destination.
      const afterActivation=await api.tabs.get(tabId).catch(()=>null)
      if(!stillSame(afterActivation)){
        await rollbackChanges(undo)
        if(afterActivation&&(await api.tabs.get(replacement.id).catch(()=>null))?.active)await api.tabs.update(tabId,{active:true}).catch(()=>{})
        await api.tabs.remove(replacement.id);return
      }
      removing=true;await api.tabs.remove(tabId)
      if(await api.tabs.get(tabId).catch(()=>null))throw Error('Firefox retained the original tab; identity correction was cancelled.')
      identityCandidates.delete(tabId)
      treeOverrides.get(live.windowId)?.delete(tabId)
      if(wasRouteCandidate)routeCandidates.add(replacement.id)
      if(canSaveBookmarkUrl(url))ws.fresh=false
      return replacement
    } catch(err) {
      identityCandidates.delete(tabId)
      // If removal already succeeded (or its outcome is uncertain), retain
      // the replacement. Otherwise roll back, preserving the original tab.
      const original=await api.tabs.get(tabId).catch(()=>null)
      if(!removing||original){
        await rollbackChanges(undo)
        if(replacement){
          if(original&&(await api.tabs.get(replacement.id).catch(()=>null))?.active)await api.tabs.update(tabId,{active:true}).catch(()=>{})
          await api.tabs.remove(replacement.id).catch(warn)
        }
      }
      warn(err)
    }
  }
  async function handleNewTab(tab, ws, restored=false) {
    if (restored) return
    if (await prepareNewWindow(tab.windowId, ws)) return
    const live=await api.tabs.get(tab.id).catch(()=>null)
    if(!live||safeMode()||restored||live.windowId!==tab.windowId||matchesIdentity(live,ws.containerId))return
    identityCandidates.set(tab.id,{windowId:tab.windowId,workspaceId:ws.id})
    return await correctNativeIdentity(tab.id,ws,true)
  }
  async function closeHidden(id, ws, observed=null, background=false) {
    if (safeMode() || registry.automaticUnloadingPaused || ws.bookmarksVisible) return
    const tabs = observed??await tabsFor(id, ws)
    const active = tabs.find(t => t.active)
    if (!active) return
    const ids = collapsedClosures(tabs, active.id, (await treeFor(ws)).nodes)
    // Discard rather than close: Firefox preserves history and refuses pages
    // with a beforeunload prompt. Unsuccessful discards remain visible.
    for (const tid of ids) {
      if(background&&userWaiting()){void refresh(id,true).catch(warn);break}
      try {
        const t = await api.tabs.get(tid)
        if(t.windowId===id && canDiscard(t)){traceEvent(id,tid,'arcbery-collapse-discard');await api.tabs.discard(tid)}
      } catch {}
    }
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
    if(/^(javascript|data|vbscript):/i.test(bookmark.url))throw Error('This saved URL must be opened manually in Firefox.')
    const tabs = await tabsFor(id, ws)
    let tab = matchingTab(tabs, bookmark, ws.containerId)
    if (!tab) {
      if (!await identityExists(ws.containerId)) throw Error('Workspace container no longer exists.')
      try {
        tab = await createTab({ windowId: id, cookieStoreId: ws.containerId, url: bookmark.url, active: true })
      } catch (err) {
        if (!canAutoReopen(bookmark.url) && /illegal url|privileged|not allowed|access denied/i.test(String(err.message ?? err))) {
          throw Error('Firefox cannot reopen this saved browser page. Remove the bookmark without opening it, or open the page manually.')
        }
        throw err
      }
    }
    // An already attached tab needs no new URL or session write. In particular,
    // do not navigate privileged browser pages or lose a tab's current history.
    if (tab.bookmarkId !== bookmarkId) {
      await setTabValue(tab.id, TAB_KEY, { workspaceId: ws.id, bookmarkId })
    }
    await api.tabs.update(tab.id, { active: true })
    ws.fresh = false; await closeHidden(id, ws)
  }
  function bookmarkSelection(ws, nodes, bookmarkIds, { allowRoot = false } = {}) {
    const chosen = [...new Set(bookmarkIds)].map(bid => nodes.get(bid))
    if (chosen.some(n => !n || (!allowRoot && n.id === ws.folderId) || n.type === 'separator')) {
      throw Error('Choose bookmarks or folders in this workspace.')
    }
    const branches = chosen.map(node => ({ node, branch: flattenBookmarks(node) }))
    const roots = branches.filter(a => !branches.some(b => b !== a && b.branch.has(a.node.id)))
    const branch = new Map(roots.flatMap(r => [...r.branch]))
    if (Object.values(registry.workspaces).some(w => w.id !== ws.id && branch.has(w.folderId))) {
      throw Error('Folder contains another workspace.')
    }
    return { roots: roots.map(r => r.node), branch }
  }
  async function bookmarkDropIndex(parentId,placement,movingId=null) {
    if(!placement)return undefined
    if(!['before','after'].includes(placement.side)||typeof placement.anchorBookmarkId!=='string')throw Error('Invalid bookmark drop position.')
    const children=(await api.bookmarks.getChildren(parentId)).filter(n=>n.id!==movingId)
    const i=children.findIndex(n=>n.id===placement.anchorBookmarkId)
    if(i<0)throw Error('The destination bookmark moved. Retry the drop.')
    return i+(placement.side==='after'?1:0)
  }
  // The same native branch writer serves grouping, pinning, and workspace
  // consolidation. A non-leaf tab becomes a folder containing its original
  // page first, then each child branch. Live tab IDs are never changed here.
  async function writeNativeTabBranch(tab, parentId, plan) {
    if (plan.visited.has(tab.id)) return
    plan.visited.add(tab.id)
    const saved = plan.existing(tab), kids = plan.children.get(tab.id) ?? []
    const keepLocation = saved && plan.keepLocation(tab, saved)
    let dest = keepLocation ? saved.parentId : parentId
    if (kids.length) {
      // Extend an existing native branch rather than nesting a second folder
      // with the same title inside it. Never move unrelated native folders.
      const reused = saved && plan.branchFolder?.(tab,saved,dest,keepLocation)
      const folder = reused || await plan.create({parentId:dest,title:saved?.title||tab.title||tab.url,
        ...(keepLocation && Number.isInteger(saved.index) ? {index:saved.index} : {})})
      plan.recordFolder?.(tab,folder,reused?folder.parentId:dest)
      dest = folder.id
    }
    if (saved || !plan.skip?.(tab)) {
      if(!saved&&!canSaveBookmarkUrl(tab.url))throw Error('Cannot bookmark this Firefox or non-web page. Only HTTP(S) pages can be saved.')
      const bookmark = saved ?? await plan.create({parentId:dest,title:tab.title||tab.url,url:tab.url})
      if (saved && (saved.parentId !== dest || plan.reposition?.(saved,dest))) await plan.move(saved,dest)
      await plan.bind(tab,bookmark,dest)
    }
    for (const child of kids) await writeNativeTabBranch(child,dest,plan)
  }
  // A named group belongs in the deepest common containing native folder.
  // Use the explicit selection, not all implicitly included descendants.
  // Temporary live children inherit the folder of their nearest saved ancestor.
  function groupParentId(tabs, root, tabIds, bookmarkIds) {
    const parents=new Map(), byTab=new Map(tabs.map(t=>[t.id,t]))
    for(const node of flattenBookmarks(root).values())for(const child of node.children??[])parents.set(child.id,node.id)
    const containingFolders=bid=>{
      const path=[]
      for(let p=parents.get(bid);p!==undefined;p=parents.get(p))path.push(p)
      return path.length?path:[root.id]
    }
    const tabFolders=tid=>{
      const seen=new Set()
      for(let t=byTab.get(tid);t&&!seen.has(t.id);t=byTab.get(t.parentId)){
        seen.add(t.id)
        if(t.bookmarkId&&parents.has(t.bookmarkId))return containingFolders(t.bookmarkId)
      }
      return [root.id]
    }
    const paths=[...tabIds.map(tabFolders),...bookmarkIds.map(containingFolders)]
    return paths[0]?.find(id=>paths.every(path=>path.includes(id)))??root.id
  }
  async function saveTabs(id, ws, tabIds, parentId, folderName, bookmarkIds = [], expectedTree = null, source = null, placement = null) {
    trees.delete(ws.id)
    const diagnostics = {version:api.runtime.getManifest?.().version??'0.32.0',stage:'preflight',source:['sidebar-menu','sidebar-drop','shortcut'].includes(source)?source:'command',explicitTabCount:tabIds.length,explicitBookmarkCount:bookmarkIds.length,rows:[]}
    saveDiagnostics.set(id,diagnostics)
    if(api.runtime.getBrowserInfo) { try{diagnostics.firefox=(await api.runtime.getBrowserInfo()).version}catch{} }
    const tabs = await tabsFor(id, ws), ids = new Set(tabIds)
    let writesStarted=false
    try {
    const explicitlySelected = tabs.filter(t => ids.has(t.id))
    if ((!ids.size && !bookmarkIds.length) || explicitlySelected.length !== ids.size) throw Error('Select tabs or bookmarks in this workspace.')
    const { nodes,root } = await treeFor(ws)
    if(expectedTree!==null && JSON.stringify(bookmarkSaveIntent(tabs,root,{tabIds,bookmarkIds}))!==JSON.stringify(expectedTree))throw Error('The tab tree changed. Retry saving the branch.')
    const title = folderName === undefined ? null : String(folderName).trim()
    if (title === '') throw Error('Enter a folder name.')
    // An explicit named group of one saved page belongs alongside that
    // page, not at the shelf root. Ordinary direct pinning is unchanged.
    const singleSavedId=ids.size===1&&!bookmarkIds.length?explicitlySelected[0].bookmarkId:
      !ids.size&&new Set(bookmarkIds).size===1?bookmarkIds[0]:null
    const singleSaved=nodes.get(singleSavedId)
    const parent = nodes.get(parentId ?? (title!==null && (ids.size+new Set(bookmarkIds).size>1||singleSaved?.url) ? groupParentId(tabs,root,tabIds,bookmarkIds) : ws.folderId))
    if (!parent || parent.url || parent.type === 'separator') throw Error('Choose a workspace folder.')
    const { roots, branch } = bookmarkSelection(ws, nodes, bookmarkIds)
    if (branch.has(parent.id)) throw Error('Cannot move a folder into itself or its descendants.')
    if(placement){await bookmarkDropIndex(parent.id,placement);if(branch.has(placement.anchorBookmarkId))throw Error('Cannot drop a selection onto itself.')}
    // Saved folders already encode their own hierarchy. Treat their attached
    // tabs as anchors, and include any unsaved live descendants below them.
    // A selected native leaf is handled by the branch writer, not moved twice.
    const selectedFolders = roots.filter(n=>!n.url)
    const insideFolder = new Set(selectedFolders.flatMap(n=>[...flattenBookmarks(n).keys()]))
    const seeds = [...ids, ...tabs.filter(t=>branch.has(t.bookmarkId)).map(t=>t.id)]
    const included = tabDescendants(tabs,seeds)
    // When pinning one ordinary child directly, extend the closest saved
    // ancestor in place. Explicit drop destinations and named groups still
    // take precedence. Do not silently save its unrelated siblings.
    const attachPath = title===null&&parentId==null ? bookmarkAttachmentPath(tabs,{tabIds,bookmarkIds}) : []
    const originalIncluded=new Set(included)
    for(const tid of attachPath)included.add(tid)
    const selected = tabs.filter(t=>included.has(t.id))
    const anchors = new Set(selected.filter(t=>insideFolder.has(t.bookmarkId)).map(t=>t.id))
    // Read each selected tab again at the moment of the operation. The
    // sidebar snapshot and Firefox's bulk query may be behind navigation.
    // Never treat an absent address as a blank page or invent one from a title.
    diagnostics.stage='resolve'; diagnostics.selectedCount=selected.length
    const ordinal=new Map(selected.map((t,i)=>[t.id,i+1])), targets=new Map()
    for(const t of selected){
      const native=await api.tabs.get(t.id).catch(()=>null)
      if(!native||native.windowId!==id){diagnostics.stage='tab-changed';throw Error('A selected tab moved or closed. Retry the save. Nothing changed.')}
      const actualBinding=validBinding(ws,native,await bindingOf(t.id),nodes)
      if(actualBinding!==t.bookmarkId){diagnostics.stage='binding-changed';throw Error('A selected bookmark changed. Retry the save. Nothing changed.')}
      // Save existing bookmarks by their original native bookmark IDs, even
      // when their attached page is blank or is failing to navigate.
      const queryTarget=bookmarkTarget(t,setupUrl)
      const target=t.bookmarkId?{kind:'page',url:nodes.get(t.bookmarkId).url,source:'bookmark'}:queryTarget.kind==='restricted'?queryTarget:bookmarkTarget(native,setupUrl)
      targets.set(t.id,target)
      if(diagnostics.rows.length<250)diagnostics.rows.push({row:ordinal.get(t.id),parent:ordinal.get(t.parentId)??null,explicit:ids.has(t.id),attached:!!t.bookmarkId,queryUrl:bookmarkUrlKind(t.url,setupUrl),getUrl:bookmarkUrlKind(native.url,setupUrl),pending:bookmarkUrlKind(native.pendingUrl,setupUrl),loading:native.status==='loading',discarded:!!native.discarded,titleLooksLikeAddress:titleLooksLikeAddress(native.title),identityMatches:matchesIdentity(native,ws.containerId),target:target.kind,source:target.source??target.reason??null})
      t.cookieStoreId=native.cookieStoreId
      // Only the local save plan is updated, not Firefox's tab URL.
      if(target.kind==='page'&&!t.bookmarkId)t.url=target.url
      if(!t.customTitle&&native.title)t.title=native.title
    }
    diagnostics.counts={pages:selected.filter(t=>targets.get(t.id).kind==='page').length,blank:selected.filter(t=>targets.get(t.id).kind==='blank').length,unresolved:selected.filter(t=>targets.get(t.id).kind==='unresolved').length,restricted:selected.filter(t=>targets.get(t.id).kind==='restricted').length}
    if(diagnostics.counts.restricted){
      diagnostics.stage='restricted-url'
      throw Error('Cannot bookmark this Firefox or non-web page. Only HTTP(S) pages can be saved. Nothing changed.')
    }
    if(diagnostics.counts.unresolved){
      diagnostics.stage='address-unavailable'
      if(selected.some(t=>targets.get(t.id).reason==='loading'))throw Error('A selected tab is still navigating and has no usable address. Nothing changed. Retry after navigation, or copy save diagnostics.')
      throw Error(`${diagnostics.counts.unresolved} selected tab(s) have no usable address from Firefox. Nothing changed. Open the affected pages and retry, or copy save diagnostics.`)
    }
    const blank=t=>targets.get(t.id)?.kind==='blank'
    if (selected.some(t=>!blank(t)&&!matchesIdentity(t,ws.containerId,nodes.get(t.bookmarkId)?.url??t.url))){diagnostics.stage='identity-mismatch';throw Error('Selected tabs use another identity. Repair the workspace identity first.')}
    if(!roots.length&&selected.filter(t=>originalIncluded.has(t.id)).every(blank)){diagnostics.stage='only-blank';throw Error('No pages to save. Blank tabs stay open.')}
    // A folder-level repair must retain its existing native location; it is
    // not a request to move the folder to the workspace root.
    const repairFolder = title===null && parentId==null && roots.length===1 && !roots[0].url && !ids.size
    if(title===null&&parentId==null&&(repairFolder||!roots.length&&ids.size===1&&explicitlySelected[0]?.bookmarkId)&&selected.every(t=>t.bookmarkId||blank(t))){diagnostics.stage='no-new-pages';throw Error('No new pages to save. Blank tabs stay open.')}
    diagnostics.stage='plan'
    // Prune genuinely blank leaves and entirely blank subtrees. A blank
    // intermediate node is represented only by a folder if it leads to a
    // meaningful page; never create a bookmark for the blank page itself.
    const allById=new Map(selected.map(t=>[t.id,t])), retained=new Set()
    for(const t of selected.filter(t=>!blank(t))){let p=t;while(p&&!retained.has(p.id)){retained.add(p.id);p=allById.get(p.parentId)}}
    const forest=selected.filter(t=>retained.has(t.id))
    const byId = new Map(forest.map(t=>[t.id,t])), children = new Map(), treeRoots = []
    for (const t of forest) {
      if (anchors.has(t.id)||!byId.has(t.parentId)) treeRoots.push(t)
      else { const list=children.get(t.parentId)??[]; list.push(t); children.set(t.parentId,list) }
    }
    // Validate the entire selected forest before native mutations. Overlapping
    // tab selections share a single branch; a cycle is never silently flattened.
    const planned = new Set()
    function visit(t){if(planned.has(t.id))throw Error('Tab branch contains a cycle.');planned.add(t.id);for(const child of children.get(t.id)??[])visit(child)}
    for (const t of treeRoots) visit(t)
    if (planned.size!==forest.length) throw Error('Tab branch contains a cycle.')
    const seenBookmarks = new Set(), existing = new Map()
    // Two distinct open tabs can have the same URL. Preserve both when
    // grouping; only reuse an unbound native bookmark once.
    const occupied=new Map(tabs.filter(t=>t.bookmarkId).map(t=>[t.bookmarkId,t.id]))
    for (const t of forest) {
      const attached=nodes.get(t.bookmarkId)
      const reused=!blank(t)&&title===null&&!children.get(t.id)?.length&&!byId.has(t.parentId)?parent.children?.find(b=>b.id!==placement?.anchorBookmarkId&&b.url===t.url&&!branch.has(b.id)&&!seenBookmarks.has(b.id)&&(!occupied.has(b.id)||occupied.get(b.id)===t.id)):null
      const b=attached??reused
      if(b){if(seenBookmarks.has(b.id)||occupied.has(b.id)&&occupied.get(b.id)!==t.id)throw Error('Bookmark is attached to another tab.');seenBookmarks.add(b.id);existing.set(t.id,b)}
    }
    // Check again when the actual attachment is made: a tab can navigate
    // while an earlier folder/bookmark operation is awaiting Firefox.
    async function verifyNewTarget(t) {
      if(t.bookmarkId || blank(t))return
      const live=await api.tabs.get(t.id).catch(()=>null), target=live&&bookmarkTarget(live,setupUrl)
      if(target?.kind==='restricted')throw Error('Cannot bookmark this Firefox or non-web page. Only HTTP(S) pages can be saved.')
      if(!live || live.windowId!==id || target?.kind!=='page' || target.url!==t.url)throw Error('Tab address changed while saving. Retry after navigation. Copy save diagnostics if needed.')
    }
    const undo=[],moves=[],added=[],bindings=new Map(),expectedParents=new Map(),bindingChanges=[],branchFolders=new Map()
    const expandedFolders=new Set()
    // Advance the insertion cursor after each top-level item, preserving
    // multi-selection order and leaving nested children at their own indices.
    // A named folder wrapping a single pinned page replaces that page at
    // its current position. An explicit drag/drop placement still wins.
    let cursor=placement??(title!==null&&parentId==null&&singleSaved?.url&&singleSaved.parentId===parent.id
      ?{anchorBookmarkId:singleSaved.id,side:'before'}:null)
    const placeOptions=async (parentId,movingId=null)=>{
      if(!cursor||parentId!==parent.id)return {}
      return {index:await bookmarkDropIndex(parentId,cursor,movingId)}
    }
    const advance=(n,pid)=>{if(cursor&&pid===parent.id)cursor={anchorBookmarkId:n.id,side:'after'}}
    const create=async options=>{const where=await placeOptions(options.parentId);writesStarted=true;const n=await createNativeBookmark({...options,...where});undo.push(()=>api.bookmarks.remove(n.id));if(where.index!==undefined&&(await api.bookmarks.getChildren(options.parentId))[where.index]?.id!==n.id)throw Error('Firefox did not insert the bookmark at the requested position.');advance(n,options.parentId);added.push({id:n.id,parentId:options.parentId,title:n.title,url:n.url});expectedParents.set(n.id,options.parentId);if(options.url&&!n.url)throw Error('Firefox did not create the page bookmark.');return n}
    const move=async (n,dest)=>{
      const where=await placeOptions(dest,n.id)
      if(n.parentId===dest&&where.index===undefined)return
      const before=await getNode(n.id);if(!before)throw Error('Bookmark moved or disappeared.')
      writesStarted=true;const previous={parentId:before.parentId,...(Number.isInteger(before.index)?{index:before.index}:{})}
      undo.push(()=>api.bookmarks.move(n.id,previous));moves.push({id:n.id,previous,afterParent:dest})
      const moved=await api.bookmarks.move(n.id,{parentId:dest,...where})
      const check=await getNode(n.id)
      if(check?.parentId!==dest||where.index!==undefined&&(await api.bookmarks.getChildren(dest))[where.index]?.id!==n.id)throw Error('Firefox did not move the bookmark to the requested position.')
      advance(moved,dest);expectedParents.set(n.id,dest)
    }
    let dest=parent
    try {
      diagnostics.stage='write'
      if(title!==null)dest=await create({parentId:parent.id,title})
      for(const node of roots)if(!repairFolder&&(!node.url||!seenBookmarks.has(node.id)))await move(node,dest.id)
      // Explicit destination or multi-root grouping controls location. A
      // single previously saved branch stays where it is when adding children.
      const extending=title===null&&parentId==null&&treeRoots.length===1&&!!treeRoots[0].bookmarkId
      const plan={children,visited:new Set(),existing:t=>existing.get(t.id),reposition:(b,dest)=>!!cursor&&dest===parent.id&&cursor.anchorBookmarkId!==b.id,keepLocation:t=>anchors.has(t.id)||extending&&t.id===treeRoots[0].id,create,move,skip:blank,
        branchFolder:(t,b,dest,keepLocation)=>{
          const folder=nodes.get(b.parentId)
          // Structural evidence of an existing generated branch: its page
          // is first and its name matches the saved page. Only reuse locally.
          if(folder&&folder.id!==ws.folderId&&folder.children?.[0]?.id===b.id&&folder.title===b.title&&
            (keepLocation?folder.id===dest:folder.parentId===dest))return folder
          return null
        },
        recordFolder:(t,folder,pid)=>{branchFolders.set(t.id,folder.id);if(!expectedParents.has(folder.id))expectedParents.set(folder.id,pid);expandedFolders.add(folder.id)},
        bind:async(t,b,parentId)=>{await verifyNewTarget(t);const prior=await bindingOf(t.id),next={workspaceId:ws.id,bookmarkId:b.id};if(prior?.workspaceId!==ws.id||prior?.bookmarkId!==b.id){writesStarted=true;await setBinding(t.id,next,undo);bindingChanges.push({tabId:t.id,prior,next})}bindings.set(t.id,b.id);expectedParents.set(b.id,parentId)}}
      for(const t of treeRoots)await writeNativeTabBranch(t,dest.id,plan)
      // Verify the actual native hierarchy, not merely the presence of tabs
      // under the outer folder. A live tree must survive closing every tab.
      diagnostics.stage='verify'
      const actual=flattenBookmarks((await api.bookmarks.getSubTree(dest.id))[0])
      if([...branch.keys()].some(bid=>!actual.has(bid)))throw Error('Not all selected bookmarks reached the folder.')
      for(const t of selected.filter(t=>!blank(t))){const binding=await bindingOf(t.id,true);if(binding?.workspaceId!==ws.id||binding.bookmarkId!==bindings.get(t.id)||!actual.get(binding.bookmarkId)?.url)throw Error('Not all selected tabs reached the folder.')}
      for(const [bid,pid] of expectedParents){if(actual.get(bid)?.parentId!==pid)throw Error('Native bookmark hierarchy could not be verified.')}
      // Independently verify every non-leaf tab is represented by a real
      // native folder and every child is under that folder (not a UI-only
      // child of a live bookmark). Verify visible attachments against fresh
      // Firefox tab data, including container identity.
      const nativeTabs=new Map((await api.tabs.query({windowId:id})).map(t=>[t.id,t]))
      for(const t of selected){
        const kids=children.get(t.id)??[],folderId=branchFolders.get(t.id),bid=bindings.get(t.id)
        if(kids.length){
          const folder=actual.get(folderId)
          if(!folder||folder.url||!Array.isArray(folder.children)||bid&&actual.get(bid)?.parentId!==folderId)throw Error('A tab branch is missing its native folder.')
          for(const child of kids){const childNode=branchFolders.get(child.id)??bindings.get(child.id);if(childNode&&actual.get(childNode)?.parentId!==folderId)throw Error('A descendant is outside its native parent folder.')}
        }
        if(!blank(t)){
          await verifyNewTarget(t)
          const live=nativeTabs.get(t.id)
          if(!live||validBinding(ws,live,await bindingOf(t.id),actual)!==bid)throw Error('A live bookmark could not be attached. Retry saving the branch.')
        }
      }
    } catch(err) {diagnostics.failureStage=diagnostics.stage;diagnostics.stage='rolled-back';await rollbackChanges(undo);throw err}
    // Register only bookmarks actually created by this successful save.
    // A reused bookmark can have a deliberately chosen title; leave it fixed.
    const newPages=new Map(added.filter(n=>n.url).map(n=>[n.id,n]))
    for(const t of selected){const n=newPages.get(bindings.get(t.id));if(n&&!t.customTitle)setAutoTitle(n)}
    diagnostics.stage='complete';diagnostics.saved=bindings.size;diagnostics.nativeFolders=branchFolders.size
    ws.bookmarksVisible=true;ws.fresh=false
    // A drag into a collapsed folder must leave its disclosure unchanged.
    // The shared sidebar projection reveals the active descendant as a peek.
    // Newly created branch folders may still expand within an open destination.
    const reveal=source==='sidebar-drop'?[]:[dest.id,parent.id,...expandedFolders]
    ws.expanded=[...new Set([...ws.expanded,...reveal,...added.filter(n=>!n.url).map(n=>n.id)])]
    trees.delete(ws.id)
    if(moves.length||added.length||bindingChanges.length)pushUndo({kind:'bookmarkGroup',source:ws.id,moves,added,bindingChanges,epoch:treeEpoch})
    return {saved:bindings.size,skippedBlank:selected.filter(blank).length}
    }catch(err){if(!writesStarted)err.arcberyNoMutation=true;throw err}
  }
  async function bulkImport(ws,parentId,links) {
    const {nodes}=await treeFor(ws),parent=nodes.get(parentId??ws.folderId)
    if(!parent||parent.url||parent.type==='separator')throw Error('Choose a bookmark folder.')
    const seen=new Set((parent.children??[]).filter(n=>n.url).map(n=>n.url)),added=[];let skipped=0
    try{for(const link of links){if(seen.has(link.url)){skipped++;continue}const n=await createNativeBookmark({parentId:parent.id,...link});added.push({id:n.id,parentId:n.parentId,title:n.title,url:n.url});seen.add(link.url)}}
    catch(err){for(const n of added.reverse())await api.bookmarks.remove(n.id).catch(warn);trees.delete(ws.id);throw err}
    if(added.length)pushUndo({kind:'bookmarkGroup',source:ws.id,moves:[],added})
    ws.bookmarksVisible=true;ws.fresh=false;ws.expanded=[...new Set([...ws.expanded,parent.id])];trees.delete(ws.id)
    if(added.length)await commitProvisionalName(ws)
    return {added:added.length,skipped}
  }
  async function saveBranch(id,ws,arg) {
    return saveTabs(id,ws,[arg.tabId],arg.parentId,undefined)
  }
  async function pinTabs(id,ws,arg,{smart=false}={}) {
    const ids=arg.tabIds??[], bookmarks=arg.bookmarkIds??[]
    const tabs=await tabsFor(id,ws)
    let name=arg.name?.trim()||undefined
    if(smart && arg.parentId==null){
      const {mode}=bookmarkSaveMode(tabs,(await treeFor(ws)).root,arg)
      if(mode==='none'&&!ids.some(tid=>tabs.some(t=>t.id===tid&&!t.bookmarkId)))throw Error('Choose unsaved tabs or multiple independent items.')
      if(mode==='group'&&!name)throw Error('Enter a folder name.')
      if(mode==='direct')name=undefined // never wrap a single tree in another folder
    }
    const saveSelection=async()=>{const result=await saveTabs(id,ws,ids,arg.parentId,name,bookmarks,arg.expectedTree??null,arg.source??null,arg.placement??null);await save();await captureAfterAction(id);return result}
    if(name||bookmarks.length||ids.length>1||bookmarkAttachmentPath(tabs,{tabIds:ids,bookmarkIds:bookmarks}).length||tabDescendants(tabs,ids).size>ids.length)return transaction('pin tab branch',saveSelection,null,[ws.id])
    return saveSelection()
  }
  // Include all descendants even when a branch is folded, offscreen, or has
  // native bookmarks attached. A saved bookmark's original URL wins.
  async function copySelectionMarkdown(id,ws,arg) {
    const {nodes}=await treeFor(ws),tabs=await tabsFor(id,ws)
    const explicitIds=[...(arg.bookmarkIds??[]),...(arg.bookmarkId!=null?[arg.bookmarkId]:[])]
    const {roots,branch}=bookmarkSelection(ws,nodes,explicitIds)
    const ids=new Set(arg.tabIds??[]),byId=new Map(tabs.map(t=>[t.id,t])),byBookmark=new Map(tabs.filter(t=>t.bookmarkId).map(t=>[t.bookmarkId,t])),children=new Map()
    if([...ids].some(tid=>!byId.has(tid))||!ids.size&&!roots.length)throw Error('Choose tabs or bookmarks in this workspace.')
    for(const t of tabs){const list=children.get(t.parentId)??[];list.push(t);children.set(t.parentId,list)}
    const selectedAncestors=new Set([...ids,...tabs.filter(t=>branch.has(t.bookmarkId)).map(t=>t.id)])
    const visitedTabs=new Set(),visitedBookmarks=new Set()
    function visitTab(t){
      if(visitedTabs.has(t.id))return null
      const saved=nodes.get(t.bookmarkId);if(saved&&visitedBookmarks.has(saved.id))return null
      if(saved&&branch.has(saved.id))return null // emitted at its native folder location
      visitedTabs.add(t.id);if(saved)visitedBookmarks.add(saved.id)
      return {...(saved??t),children:(children.get(t.id)??[]).map(visitTab).filter(Boolean)}
    }
    function visitBookmark(b){
      if(visitedBookmarks.has(b.id))return null;visitedBookmarks.add(b.id)
      const tab=byBookmark.get(b.id);if(tab)visitedTabs.add(tab.id)
      return {...b,children:[...(b.children??[]).map(visitBookmark).filter(Boolean),...(tab?(children.get(tab.id)??[]).map(visitTab).filter(Boolean):[])]}
    }
    const output=roots.map(visitBookmark).filter(Boolean)
    function hasSelectedAncestor(t){const seen=new Set([t.id]);let p=byId.get(t.parentId);while(p&&!seen.has(p.id)){if(selectedAncestors.has(p.id))return true;seen.add(p.id);p=byId.get(p.parentId)}return false}
    const chosen=tabs.filter(t=>ids.has(t.id)&&!branch.has(t.bookmarkId))
    for(const t of chosen.filter(t=>!hasSelectedAncestor(t))) {const n=visitTab(t);if(n)output.push(n)}
    // Broken/cyclic trees should not cause an explicitly selected item to vanish.
    for(const t of chosen){const n=visitTab(t);if(n)output.push(n)}
    return {text:markdownLinks({children:output})}
  }
  async function recoveryFolder() {
    let trash = registry.deletedFoldersId ? await getNode(registry.deletedFoldersId) : null
    if (!trash || trash.url || trash.parentId !== 'unfiled_____' || trash.id === registry.rootId ||
        Object.values(registry.workspaces).some(w => w.folderId === trash.id)) {
      trash = await createNativeBookmark({parentId:'unfiled_____', title:'Arcbery — Deleted folders'})
      registry.deletedFoldersId = trash.id; await save()
    }
    return trash
  }
  async function deleteFolder(id, ws, folderId, leaf=false, options={}) {
    // Soft-delete by moving native IDs outside all workspace roots. This keeps
    // even deeply nested bookmarks recoverable after an extension restart.
    trees.delete(ws.id)
    const { nodes } = await treeFor(ws), folder = nodes.get(folderId)
    if (!folder || !!folder.url!==leaf || folder.type === 'separator' || folder.id === ws.folderId) throw Error(leaf?'Choose a workspace bookmark.':'Choose a nested workspace folder.')
    const { branch } = bookmarkSelection(ws, nodes, [folderId])
    const trash = await recoveryFolder()
    if(nodes.has(trash.id)) throw Error('Deleted-folders location overlaps this workspace.')
    const previous = {parentId:folder.parentId,...(Number.isInteger(folder.index)?{index:folder.index}:{})}
    const expanded = ws.expanded.filter(bid => branch.has(bid))
    // Preserve raw tab bindings while the folder is in trash; validBinding
    // ignores IDs outside the workspace, so the tabs appear as ordinary tabs.
    // On undo only unchanged bindings can reattach, never overwrite new ones.
    await api.bookmarks.move(folder.id,{parentId:trash.id})
    options.rollback?.push(async()=>{
      await api.bookmarks.move(folder.id,previous)
      ws.expanded=[...new Set([...ws.expanded,...expanded])]
    })
    const moved = (await api.bookmarks.get(folder.id))[0]
    if (moved?.parentId !== trash.id) throw Error('Firefox did not remove the folder from this workspace.')
    trees.delete(ws.id)
    ws.expanded = ws.expanded.filter(bid => !branch.has(bid))
    const entry={kind:leaf?'deleteBookmark':'deleteFolder',source:ws.id,folderId,trashId:trash.id,previous,expanded}
    if(options.entries)options.entries.push(entry);else pushUndo(entry)
  }
  async function undoFolderDeletion(ws, entry) {
    trees.delete(ws.id)
    const { nodes } = await treeFor(ws)
    const parent = nodes.get(entry.previous.parentId), folder = await getNode(entry.folderId)
    if (!parent || parent.url || parent.type === 'separator') throw Error('Original folder location no longer exists. Recover it from Other Bookmarks → Arcbery — Deleted folders.')
    if (!folder || folder.parentId !== entry.trashId) throw Error('Deleted folder has already been moved or removed.')
    const subtree=(await api.bookmarks.getSubTree(folder.id))[0],branch=flattenBookmarks(subtree)
    entry.redoTree=portableTree(subtree)
    if (Object.values(registry.workspaces).some(w=>branch.has(w.folderId))) throw Error('Deleted folder contains a workspace; undo refused.')
    await api.bookmarks.move(folder.id,entry.previous)
    if ((await api.bookmarks.get(folder.id))[0]?.parentId !== parent.id) throw Error('Firefox did not restore the folder.')
    trees.delete(ws.id)
    ws.expanded = [...new Set([...ws.expanded,...entry.expanded,parent.id])]
    ws.bookmarksVisible = true
    const pos=entry.tabPosition
    if(pos){
      const wid=[...windows].find(([,workspaceId])=>workspaceId===ws.id)?.[0]
      if(wid!=null){
        const tabs=await tabsFor(wid,ws)
        const t=tabs.find(t=>pos.treeKey?t.treeKey===pos.treeKey:pos.epoch===treeEpoch&&t.id===pos.id)
        if(t&&!tabs.some(other=>other.id!==t.id&&other.bookmarkId===entry.folderId)){
          const binding=await bindingOf(t.id)
          if((!binding&&pos.binding)||(binding?.workspaceId===ws.id&&binding?.bookmarkId===entry.folderId)){
            if(!binding)await setBinding(t.id,pos.binding,[])
            const parent=pos.parentKey?tabs.find(t=>t.treeKey===pos.parentKey)?.id:pos.epoch===treeEpoch?tabs.find(t=>t.id===pos.parentId)?.id:null
            await setTree(wid,t.id,{parentId:parent??null,folded:pos.folded},[])
            await api.tabs.move(t.id,{windowId:wid,index:Math.min(pos.index,tabs.length-1)}).catch(warn)
          }
        }
      }
    }
  }
  async function removeLiveBookmark(ws, tab, options={}) {
    // A live bookmark is identified solely by its native bookmark ID, not
    // its URL, immediate parent, visibility, or depth in the tab tree.
    trees.delete(ws.id)
    const {nodes}=await treeFor(ws), bookmark=nodes.get(tab.bookmarkId)
    const live=await api.tabs.get(tab.id),binding=await bindingOf(tab.id)
    if(!bookmark?.url || bookmark.id===ws.folderId || binding?.workspaceId!==ws.id || binding.bookmarkId!==bookmark.id || current(live.windowId)?.id!==ws.id)throw Error('Tab has no live bookmark in this workspace.')
    const trash=await recoveryFolder()
    if(nodes.has(trash.id))throw Error('Deleted-folders location overlaps this workspace.')
    const previous={parentId:bookmark.parentId,...(Number.isInteger(bookmark.index)?{index:bookmark.index}:{})}
    const parentIdentity=tab.parentId!=null?await readTabValue(tab.parentId,TREE_ID_KEY):null
    const tabPosition={epoch:treeEpoch,id:tab.id,treeKey:tab.treeKey,windowId:live.windowId,index:live.index,parentId:tab.parentId,parentKey:parentIdentity?.key,folded:tab.folded,binding}
    const rollback=options.rollback??[]
    try{
      // Move first, then clear the attachment explicitly. If anything fails,
      // put the exact bookmark back; never remove an unrelated duplicate URL.
      await api.bookmarks.move(bookmark.id,{parentId:trash.id})
      rollback.push(()=>api.bookmarks.move(bookmark.id,previous))
      if((await api.bookmarks.get(bookmark.id))[0]?.parentId!==trash.id || flattenBookmarks((await api.bookmarks.getSubTree(ws.folderId))[0]).has(bookmark.id))throw Error('Firefox did not remove the bookmark from this workspace.')
      await setBinding(tab.id,null,rollback)
      if(await bindingOf(tab.id,true))throw Error('Firefox did not detach the bookmark.')
      if(options.placement)await placeOrdinaryTab(live.windowId,ws,tab,options.placement,rollback)
      else {
        await setTree(live.windowId,tab.id,{parentId:null,folded:tab.folded},rollback)
        const index=await firstOrdinaryIndex(live.windowId)
        const destIndex=live.pinned?0:index
        rollback.push(()=>api.tabs.move(tab.id,{windowId:live.windowId,index:live.index}))
        await api.tabs.move(tab.id,{windowId:live.windowId,index:destIndex})
      }
    }catch(err){if(!options.rollback)await rollbackChanges(rollback);throw err}
    trees.delete(ws.id)
    const entry={kind:'deleteBookmark',source:ws.id,folderId:bookmark.id,trashId:trash.id,previous,expanded:[],tabPosition,placement:options.placement}
    if(options.entries)options.entries.push(entry);else pushUndo(entry)
  }
  // Move a real live tab by a relative sibling/child destination. The
  // bookmark shelf uses native bookmark order; ordinary rows use Firefox's
  // tab order plus the persisted parent ID. Preserve the original tab ID.
  async function placeOrdinaryTab(id,ws,tab,placement,rollback){
    const all=await tabsFor(id,ws),byId=new Map(all.map(t=>[t.id,t])),live=byId.get(tab.id)
    if(!live||live.bookmarkId)throw Error('Detach the saved bookmark before moving the tab.')
    const {side,targetTabId}=placement
    if(!['before','after','inside'].includes(side))throw Error('Invalid tab drop position.')
    const target=targetTabId==null?null:byId.get(targetTabId)
    if(targetTabId!=null&&!target)throw Error('The destination tab closed. Retry the drop.')
    if(target&&tabDescendants(all,[live.id]).has(target.id))throw Error('Cannot move a tab into its own branch.')
    for(let p=target,seen=new Set();p&&!seen.has(p.id);p=byId.get(p.parentId)){
      seen.add(p.id);if(p.bookmarkId)throw Error('Choose a destination in the ordinary tab list.')
    }
    if(inSplitView(live)||target&&inSplitView(target))throw Error('Separate split-view tabs before reordering.')
    if(target&&live.pinned!==target.pinned)throw Error('Unpin the native Firefox tab before moving between pinned and ordinary tabs.')
    const parentId=target?(side==='inside'?target.id:target.parentId):null
    const order=(await api.tabs.query({windowId:id})).filter(t=>t.id!==live.id)
    const pinned=order.filter(t=>t.pinned).length
    const index=target?order.findIndex(t=>t.id===target.id)+(side==='before'?0:1):side==='before'?(live.pinned?0:pinned):(live.pinned?pinned:order.length)
    if(index<0)throw Error('The destination tab moved. Retry the drop.')
    const value={parentId,folded:live.folded}
    await setTree(id,live.id,value,rollback)
    rollback.push(()=>api.tabs.move(live.id,{windowId:id,index:live.index}))
    await api.tabs.move(live.id,{windowId:id,index})
    if((await api.tabs.get(live.id)).index!==index)throw Error('Firefox did not move the tab to the requested position.')
    return {kind:'edit',source:ws.id,epoch:treeEpoch,edit:'tree',tabId:live.id,before:{parentId:live.parentId,folded:live.folded},after:value,beforeIndex:live.index,afterIndex:index}
  }
  async function dropToTabs(id,ws,arg){
    trees.delete(ws.id)
    const {nodes}=await treeFor(ws),all=await tabsFor(id,ws),byId=new Map(all.map(t=>[t.id,t]))
    const selectedIds=new Set(arg.tabIds??[]),savedIds=new Set(arg.bookmarkIds??[])
    if(!selectedIds.size&&!savedIds.size)throw Error('Choose tabs or bookmarks to move.')
    for(const tid of selectedIds)if(!byId.has(tid))throw Error('A selected tab closed. Retry the drop.')
    for(const bid of savedIds){const b=nodes.get(bid);if(!b?.url)throw Error('Folders stay in bookmarks. Select their individual bookmarks to unpin.')}
    const leaves=[]
    for(const bid of savedIds){
      const live=all.find(t=>t.bookmarkId===bid)
      if(live)selectedIds.add(live.id)
      else{const b=nodes.get(bid);if(!arg.removeUnopened&&!canAutoReopen(b.url))throw Error('Firefox cannot reopen this saved page. Open it manually before unpinning.');leaves.push(b)}
    }
    const branch=tabDescendants(all,[...selectedIds])
    if(arg.targetTabId!=null&&branch.has(arg.targetTabId))throw Error('Cannot move a selection into itself.')
    if(arg.targetTabId!=null&&!byId.has(arg.targetTabId))throw Error('The destination tab closed. Retry the drop.')
    if(!['before','after','inside'].includes(arg.side))throw Error('Invalid drop position.')
    // Ordinary selected descendants travel with their selected ancestor.
    // Explicitly selected saved leaves are individually unpinned.
    const chosen=all.filter(t=>selectedIds.has(t.id)&&(t.bookmarkId||!(()=>{let p=byId.get(t.parentId),seen=new Set();while(p&&!seen.has(p.id)){if(selectedIds.has(p.id))return true;seen.add(p.id);p=byId.get(p.parentId)}return false})()))
    const mutation=async()=>{
    const rollback=[],entries=[],created=[]
    let placement={side:arg.side,targetTabId:arg.targetTabId??null}
    const advance=tid=>{placement={side:'after',targetTabId:tid}}
    // Cmd+D can detach bookmarks backed by both Firefox-native pinned and
    // unpinned tabs. Keep a separate insertion anchor in each partition;
    // a native pinned tab cannot be a placement target for an unpinned one.
    const partitionAnchors=new Map()
    try{
      for(const tab of chosen){
        if(arg.removeUnopened)placement=partitionAnchors.has(tab.pinned)?{side:'after',targetTabId:partitionAnchors.get(tab.pinned)}:{side:'before',targetTabId:null}
        if(tab.bookmarkId)await removeLiveBookmark(ws,tab,{placement,rollback,entries})
        else entries.push(await placeOrdinaryTab(id,ws,tab,placement,rollback))
        if(arg.removeUnopened)partitionAnchors.set(tab.pinned,tab.id)
        advance(tab.id)
      }
      for(const b of leaves){
        if(arg.removeUnopened){
          // Match a single Cmd+D on an unopened bookmark. The original native
          // ID goes to recovery and no tab is created or navigated.
          await deleteFolder(id,ws,b.id,true,{rollback,entries})
          continue
        }
        // Do not steal a tab attached to a different bookmark with the same URL.
        let t=(await tabsFor(id,ws)).find(t=>!t.bookmarkId&&!selectedIds.has(t.id)&&t.id!==arg.targetTabId&&t.url===b.url&&matchesIdentity(t,ws.containerId,b.url))
        if(!t){const n=await createTab({windowId:id,cookieStoreId:ws.containerId,url:b.url,title:b.title||b.url,discarded:true,active:false});created.push(n.id);t=(await tabsFor(id,ws)).find(t=>t.id===n.id)}
        if(!t||t.url!==b.url||!matchesIdentity(t,ws.containerId,b.url))throw Error('Firefox has not opened the bookmark. The original is retained; retry after navigation.')
        selectedIds.add(t.id)
        await setBinding(t.id,{workspaceId:ws.id,bookmarkId:b.id},rollback)
        await removeLiveBookmark(ws,{...t,bookmarkId:b.id},{placement,rollback,entries});advance(t.id)
      }
    }catch(err){const restored=await rollbackChanges(rollback);let leftovers=false;for(const tid of created){const t=await api.tabs.get(tid).catch(()=>null);if(t&&t.discarded&&!t.active&&leaves.some(b=>b.url===t.url)){try{await api.tabs.remove(tid)}catch(e){warn(e);leftovers=true}}else if(t)leftovers=true}if(restored&&!leftovers)err.arcberyNoMutation=true;throw err}
    if(entries.length===1)pushUndo(entries[0]);else if(entries.length)pushUndo({kind:'dropTabs',source:ws.id,entries,replayArgs:structuredClone(arg)})
    trees.delete(ws.id)
    return true
    }
    return leaves.length||chosen.some(t=>t.bookmarkId)?transaction(arg.removeUnopened?'unpin selected bookmarks':'move into tab list',mutation,null,[ws.id]):mutation()
  }
  async function unpinSelection(id,ws,arg){
    if(arg.workspaceId!==ws.id)throw Error('The selected workspace changed. Select the bookmarks again.')
    if(!Array.isArray(arg.bookmarkIds)||!arg.bookmarkIds.length)throw Error('Select saved pages to unpin.')
    const bookmarkIds=[...new Set(arg.bookmarkIds)]
    // Resolve exact bookmark IDs (including live attachments) again inside the
    // mutation queue. Never use URLs or the browser's active tab as a fallback.
    await dropToTabs(id,ws,{bookmarkIds,side:'before',removeUnopened:true})
    await save();await captureAfterAction(id)
    return {unpinned:bookmarkIds.length}
  }
  // Change the whole branch in a single undoable edit. Native indices are
  // adjusted only where needed to retain the previous depth-first row order.
  async function flattenTabs(id,ws,tabId){
    const tabs=await tabsFor(id,ws),plan=flattenTabBranch(tabs,tabId,ws.bookmarksVisible)
    if(!plan)throw Error('Choose a tab with child tabs.')
    const {branch,parentId}=plan,ids=new Set(branch.map(t=>t.id)),beforeOrder=tabs.map(t=>t.id),afterOrder=[]
    // Firefox's native pin partition cannot be crossed by a tabs.move call.
    for(const pinned of [true,false]){
      const partition=tabs.filter(t=>t.pinned===pinned),members=branch.filter(t=>t.pinned===pinned)
      if(!members.length){afterOrder.push(...partition.map(t=>t.id));continue}
      const anchor=members[0],prefix=partition.filter(t=>t.index<anchor.index&&!ids.has(t.id))
      afterOrder.push(...prefix.map(t=>t.id),...members.map(t=>t.id),...partition.filter(t=>t.index>=anchor.index&&!ids.has(t.id)).map(t=>t.id))
    }
    const before=branch.map(t=>({tabId:t.id,parentId:t.parentId,folded:t.folded}))
    const after=before.map((t,i)=>({...t,parentId:i===0?t.parentId:parentId,folded:false}))
    const entry={kind:'edit',source:ws.id,epoch:treeEpoch,edit:'flattenTabs',before,after,beforeOrder,afterOrder}
    await applyFlattenTabs(id,ws,entry,false);pushUndo(entry)
  }
  async function applyFlattenTabs(id,ws,e,reverse){
    const tabs=await tabsFor(id,ws),byId=new Map(tabs.map(t=>[t.id,t]))
    const expected=reverse?e.after:e.before,target=reverse?e.before:e.after
    const expectedOrder=reverse?e.afterOrder:e.beforeOrder,targetOrder=reverse?e.beforeOrder:e.afterOrder
    const reorder=!equal(expectedOrder,targetOrder),ids=new Set(target.map(t=>t.tabId)),rollback=[]
    if(expected.some(t=>{const live=byId.get(t.tabId);return !live||live.parentId!==t.parentId||live.folded!==t.folded}))throw Error('Tab tree changed; flatten undo/redo refused.')
    if(reorder&&!equal(tabs.map(t=>t.id),expectedOrder))throw Error('Tab order changed; flatten undo/redo refused.')
    if(reorder&&tabs.some(t=>ids.has(t.id)&&inSplitView(t)))throw Error('Separate split-view tabs before reordering this tree.')
    const parents=new Map(tabs.map(t=>[t.id,t.parentId]))
    for(const t of target){if(t.parentId!=null&&!byId.has(t.parentId))throw Error('Original parent closed.');parents.set(t.tabId,t.parentId)}
    for(const t of target){const seen=new Set();let p=t.tabId;while(p!=null){if(seen.has(p))throw Error('Tab tree would contain a cycle.');seen.add(p);p=parents.get(p)}}
    try{
      for(const t of target){
        const live=byId.get(t.tabId)
        if(t.parentId!==live.parentId||t.folded!==live.folded)await setTree(id,t.tabId,{parentId:t.parentId,folded:t.folded},rollback)
      }
      if(reorder){
        // Work backwards, placing each branch member before its next desired
        // neighbour. Unrelated tabs keep their relative native order.
        for(let i=targetOrder.length-1;i>=0;i--){
          const tid=targetOrder[i];if(!ids.has(tid))continue
          const order=(await api.tabs.query({windowId:id})).sort((a,b)=>a.index-b.index)
          const old=order.find(t=>t.id===tid)
          if(!old)throw Error('Tab closed while flattening.')
          const remaining=order.filter(t=>t.id!==tid)
          const index=i===targetOrder.length-1?remaining.length:remaining.findIndex(t=>t.id===targetOrder[i+1])
          if(index<0)throw Error('Tab order changed while flattening.')
          if(index!==old.index){rollback.push(()=>api.tabs.move(tid,{windowId:id,index:old.index}));await api.tabs.move(tid,{windowId:id,index})}
        }
        if(!equal((await api.tabs.query({windowId:id})).sort((a,b)=>a.index-b.index).map(t=>t.id),targetOrder))throw Error('Firefox did not preserve the requested tab order.')
      }
    }catch(err){await rollbackChanges(rollback);throw err}
  }

  // Dissolve a saved folder in-place. Move its leaves (including separators)
  // in depth-first order; retain the empty folder structure in recovery so
  // undo restores the original native IDs, titles and folder colors.
  async function flattenFolder(ws,folderId){
    trees.delete(ws.id)
    const {nodes}=await treeFor(ws),folder=nodes.get(folderId),parent=nodes.get(folder?.parentId)
    if(!folder||folder.id===ws.folderId||folder.url||folder.type==='separator'||!folder.children?.some(c=>c.type!=='separator')||!parent)throw Error('Choose a folder with child items.')
    return transaction('flatten bookmark folder',async()=>{
      const trash=await recoveryFolder(),folders=[],leaves=[]
      if(nodes.has(trash.id))throw Error('Deleted-folders location overlaps this workspace.')
      function collect(n){if(n.url||n.type==='separator')leaves.push(n);else{folders.push(n);for(const c of n.children??[])collect(c)}}
      collect(folder)
      const parentIds=[parent.id,...folders.map(n=>n.id)]
      const snapshot=()=>Promise.all(parentIds.map(async id=>({id,children:(await api.bookmarks.getChildren(id)).map(n=>n.id)})))
      const before=await snapshot(),moves=[],rollback=[],expanded=ws.expanded.filter(bid=>folders.some(n=>n.id===bid))
      if(!equal(before,[parent,...folders].map(n=>({id:n.id,children:(n.children??[]).map(c=>c.id)})))){const err=Error('Folder contents changed. Retry flattening.');err.arcberyNoMutation=true;throw err}
      const folderIds=new Set(folders.map(n=>n.id))
      const desired=before.map(({id,children},i)=>({id,children:i?children.filter(cid=>folderIds.has(cid)):children.flatMap(cid=>cid===folder.id?leaves.map(n=>n.id):[cid])}))
      const move=async(n,parentId,index)=>{
        const prior=await getNode(n.id)
        if(!prior||prior.parentId!==n.parentId)throw Error('Bookmark moved while flattening.')
        const previous={parentId:prior.parentId,index:prior.index},next={parentId,...(Number.isInteger(index)?{index}:{})}
        rollback.push(()=>api.bookmarks.move(n.id,previous));await api.bookmarks.move(n.id,next)
        const actual=await getNode(n.id)
        if(actual?.parentId!==parentId||Number.isInteger(index)&&actual.index!==index)throw Error('Firefox did not move the bookmark to the requested position.')
        moves.push({id:n.id,previous,next})
      }
      try{
        const index=before[0].children.indexOf(folder.id)
        if(index<0)throw Error('Folder moved. Retry flattening.')
        for(const [i,n] of leaves.entries())await move(n,parent.id,index+i)
        await move(folder,trash.id)
        const after=await snapshot()
        if(!equal(after,desired))throw Error('Folder contents changed while flattening.')
        ws.expanded=ws.expanded.filter(bid=>!folderIds.has(bid));trees.delete(ws.id)
        pushUndo({kind:'bookmarkFlatten',source:ws.id,folderId,trashId:trash.id,expanded,before,after,moves})
      }catch(err){if(await rollbackChanges(rollback))err.arcberyNoMutation=true;throw err}
      return true
    },null,[ws.id])
  }
  async function replayBookmarkFlatten(ws,e,reverse){
    trees.delete(ws.id)
    const {nodes}=await treeFor(ws),expected=reverse?e.after:e.before,target=reverse?e.before:e.after
    const root=await getNode(e.folderId),trash=await getNode(e.trashId),parentId=e.moves.at(-1).previous.parentId
    if(!trash||trash.url||trash.parentId!=='unfiled_____'||nodes.has(trash.id)||!nodes.has(parentId)||root?.parentId!==(reverse?e.trashId:parentId))throw Error('Folder location changed; flatten undo/redo refused.')
    for(const {id,children} of expected)if(!equal((await api.bookmarks.getChildren(id)).map(n=>n.id),children))throw Error('Folder contents changed; flatten undo/redo refused.')
    const rollback=[]
    try{
      for(const m of reverse?[...e.moves].reverse():e.moves){
        const current=await getNode(m.id),position=reverse?m.previous:m.next
        if(!current||current.parentId!==(reverse?m.next.parentId:m.previous.parentId))throw Error('Bookmark moved.')
        rollback.push(()=>api.bookmarks.move(m.id,{parentId:current.parentId,index:current.index}))
        await api.bookmarks.move(m.id,position)
        const actual=await getNode(m.id)
        if(actual?.parentId!==position.parentId||Number.isInteger(position.index)&&actual.index!==position.index)throw Error('Firefox did not restore the bookmark position.')
      }
      for(const {id,children} of target)if(!equal((await api.bookmarks.getChildren(id)).map(n=>n.id),children))throw Error('Firefox did not restore the folder order.')
    }catch(err){await rollbackChanges(rollback);throw err}
    const folderIds=new Set(e.before.slice(1).map(p=>p.id))
    ws.expanded=reverse?[...new Set([...ws.expanded,...e.expanded])]:ws.expanded.filter(bid=>!folderIds.has(bid))
    trees.delete(ws.id)
  }
  async function editBookmark(ws,arg) {
    trees.delete(ws.id)
    const {nodes}=await treeFor(ws),n=nodes.get(arg.bookmarkId)
    if(!n||n.id===ws.folderId||n.type==='separator')throw Error('Choose a workspace bookmark or folder.')
    const change={},previous={},beforeAuto=autoTitleRecord(n)
    if(typeof arg.title==='string') {if(!arg.title.trim())throw Error('Title is required.');change.title=arg.title.trim();previous.title=n.title}
    if(arg.url!==undefined) {if(!n.url||!canSaveBookmarkUrl(arg.url))throw Error('Enter an HTTP or HTTPS URL.');change.url=arg.url;previous.url=n.url}
    if(arg.followTitle===true&&(!n.url||Object.keys(change).length))throw Error('Choose a page bookmark to follow its page title.')
    if(!Object.keys(change).length&&arg.followTitle!==true)return
    if(arg.followTitle===true&&beforeAuto)return
    if(Object.keys(change).length){
      const updated=await api.bookmarks.update(n.id,change)
      for(const k of Object.keys(change))if(updated?.[k]!==undefined)change[k]=updated[k]
      restoreAutoTitle(n.id,null)
    }else setAutoTitle(n)
    const afterAuto=autoTitleRecord({...n,...change})
    trees.delete(ws.id)
    pushUndo({kind:'bookmarkEdit',source:ws.id,bookmarkId:n.id,previous,change,
      previousAutoTitle:beforeAuto?structuredClone(beforeAuto):null,nextAutoTitle:afterAuto?structuredClone(afterAuto):null})
  }
  async function moveBookmark(ws,arg) {
    trees.delete(ws.id)
    const {nodes}=await treeFor(ws),node=nodes.get(arg.bookmarkId),parent=nodes.get(arg.parentId)
    if(!node||node.id===ws.folderId||!parent||parent.url||parent.type==='separator')throw Error('Invalid bookmark move.')
    bookmarkSelection(ws,nodes,[node.id])
    if(flattenBookmarks(node).has(parent.id))throw Error('Cannot move a folder into itself.')
    const previous={parentId:node.parentId,...(Number.isInteger(node.index)?{index:node.index}:{})}
    const options={parentId:parent.id}
    if(arg.placement)options.index=await bookmarkDropIndex(parent.id,arg.placement,node.id)
    else if(Number.isInteger(arg.index)){if(arg.index<0||arg.index>(parent.children??[]).length)throw Error('Invalid position.');options.index=arg.index}
    try{await api.bookmarks.move(node.id,options);const check=await getNode(node.id);if(check?.parentId!==parent.id||arg.placement&&(await api.bookmarks.getChildren(parent.id))[options.index]?.id!==node.id)throw Error('Firefox did not move the bookmark to the requested position.')}catch(err){await api.bookmarks.move(node.id,previous).catch(warn);trees.delete(ws.id);throw err}
    const moved=await getNode(node.id)
    // Single saved-tab/bookmark drags use this path instead of saveTabs.
    if(!['sidebar-drop','shortcut'].includes(arg.source))ws.expanded=[...new Set([...ws.expanded,parent.id])]
    trees.delete(ws.id)
    pushUndo({kind:'bookmarkMove',source:ws.id,bookmarkId:node.id,previous,afterParent:parent.id,afterIndex:moved.index})
  }
  // Reorder only within the existing sibling list. In particular, a saved
  // tab is a native bookmark row, and a temporary child under a saved tab
  // is still a live tab. Neither operation should pin, detach or reparent it.
  async function moveTabIndex(id,tabId,from,to){
    const tab=await api.tabs.get(tabId)
    if(tab.windowId!==id||tab.index!==from)throw Error('Tab order changed. Retry the move.')
    if(inSplitView(tab))throw Error('Separate split-view tabs before reordering.')
    try{
      await api.tabs.move(tabId,{windowId:id,index:to})
      const moved=await api.tabs.get(tabId)
      if(moved.windowId!==id||moved.index!==to)throw Error('Firefox did not move the tab to the requested position.')
    }catch(err){
      const live=await api.tabs.get(tabId).catch(()=>null)
      if(live?.windowId===id&&live.index!==from)await api.tabs.move(tabId,{windowId:id,index:from}).catch(warn)
      throw err
    }
  }
  async function reorderItem(id,ws,arg){
    if(arg.workspaceId!=null&&arg.workspaceId!==ws.id)throw Error('Workspace selection changed. Select the item again.')
    if(![-1,1].includes(arg.direction))throw Error('Invalid move direction.')
    let bookmarkId=arg.bookmarkId,tab,tabs
    if(bookmarkId==null){
      tabs=await tabsFor(id,ws)
      tab=arg.tabId==null?tabs.find(t=>t.active):tabs.find(t=>t.id===arg.tabId)
      if(!tab||tab.url===setupUrl)return false
      bookmarkId=tab.bookmarkId
    }
    if(bookmarkId!=null){
      const {nodes}=await treeFor(ws),node=nodes.get(bookmarkId),parent=nodes.get(node?.parentId)
      if(!node||node.id===ws.folderId||!parent||node.type==='separator')throw Error('Choose a bookmark or folder in this workspace.')
      const siblings=(parent.children??[]).filter(n=>n.type!=='separator'),index=siblings.findIndex(n=>n.id===bookmarkId)
      const neighbor=index<0?null:siblings[index+arg.direction]
      if(!neighbor)return false
      await moveBookmark(ws,{bookmarkId,parentId:parent.id,source:'shortcut',placement:{anchorBookmarkId:neighbor.id,side:arg.direction<0?'before':'after'}})
      return true
    }
    // Project with the shelf present to keep temporary children of bookmarks
    // in their real tree even when the shelf itself is hidden.
    const {roots,children}=projectTabs(tabs,{shelfVisible:true}),branch=children.get(tab.parentId)??[]
    const siblings=(branch.some(t=>t.id===tab.id)?branch:roots).filter(t=>t.url!==setupUrl)
    const index=siblings.findIndex(t=>t.id===tab.id),neighbor=index<0?null:siblings[index+arg.direction]
    if(!neighbor||neighbor.pinned!==tab.pinned)return false
    if(inSplitView(neighbor))throw Error('Separate split-view tabs before reordering.')
    await moveTabIndex(id,tab.id,tab.index,neighbor.index)
    // Only the native order changed. Undo must not rewrite any tree links.
    rememberEdit(ws,{edit:'tabOrder',tabId:tab.id,before:tab.index,after:neighbor.index})
    return true
  }
  async function undoBookmarkChange(ws,entry) {
    trees.delete(ws.id)
    const {nodes}=await treeFor(ws)
    if(entry.kind==='bookmarkEdit') {
      const n=nodes.get(entry.bookmarkId)
      if(!n||Object.entries(entry.change).some(([key,value])=>n[key]!==value))throw Error('Bookmark changed since editing; undo refused.')
      if(Object.hasOwn(entry,'nextAutoTitle')&&!!autoTitleRecord(n)!==!!entry.nextAutoTitle)throw Error('Bookmark title mode changed; undo refused.')
      const restored={...n,...entry.previous}
      if(entry.previousAutoTitle&&(restored.title!==entry.previousAutoTitle.baseTitle||restored.url!==entry.previousAutoTitle.baseUrl))throw Error('Saved bookmark changed; undo refused.')
      if(Object.keys(entry.previous).length)await api.bookmarks.update(n.id,entry.previous)
      if(Object.hasOwn(entry,'previousAutoTitle'))restoreAutoTitle(n.id,entry.previousAutoTitle)
    } else if(entry.kind==='bookmarkMove') {
      const n=nodes.get(entry.bookmarkId),p=nodes.get(entry.previous.parentId)
      if(!n||n.parentId!==entry.afterParent||(Number.isInteger(entry.afterIndex)&&n.index!==entry.afterIndex)||!p||p.url||flattenBookmarks(n).has(p.id))throw Error('Bookmark location changed; undo refused.')
      await api.bookmarks.move(n.id,entry.previous)
    } else if(entry.kind==='bookmarkGroup') {
      const additions=new Set(entry.added.map(a=>a.id)),moved=new Set(entry.moves.map(m=>m.id))
      for(const m of entry.moves){const n=nodes.get(m.id),p=nodes.get(m.previous.parentId);if(!n||n.parentId!==m.afterParent||!p||p.url||additions.has(p.id)||flattenBookmarks(n).has(p.id))throw Error('Group contents changed; undo refused.')}
      for(const a of entry.added){const n=nodes.get(a.id);if(!n||n.parentId!==a.parentId||n.title!==a.title||n.url!==a.url||(n.children??[]).some(c=>!additions.has(c.id)&&!moved.has(c.id)))throw Error('Group contents changed; undo refused.')}
      const trash=await recoveryFolder(),rollback=[]
      entry.redoGroup={trashId:trash.id,positions:[...entry.added.filter(a=>!additions.has(a.parentId)),...entry.moves].map(a=>{const n=nodes.get(a.id);return {id:n.id,parentId:n.parentId,index:n.index}})}
      try {
        for(const m of [...entry.moves].reverse()){const n=nodes.get(m.id);rollback.push({id:m.id,parentId:n.parentId,index:n.index});await api.bookmarks.move(m.id,m.previous)}
        for(const a of entry.added.filter(a=>!additions.has(a.parentId))){const n=nodes.get(a.id);rollback.push({id:a.id,parentId:n.parentId,index:n.index});await api.bookmarks.move(a.id,{parentId:trash.id})}
      } catch(err){for(const {id,parentId,index} of rollback.reverse())await api.bookmarks.move(id,{parentId,...(Number.isInteger(index)?{index}:{})}).catch(warn);throw err}
      if(entry.epoch===treeEpoch)for(const change of entry.bindingChanges??[]){const t=await api.tabs.get(change.tabId).catch(()=>null),binding=t&&await bindingOf(t.id);if(t&&current(t.windowId)?.id===ws.id&&binding?.workspaceId===change.next.workspaceId&&binding?.bookmarkId===change.next.bookmarkId)await setBinding(t.id,change.prior,[])}
    }
    trees.delete(ws.id)
  }
  async function startBrowsing(id, ws, arg = {}) {
    const old = await requireEmpty(id, ws)
    let cid = arg.containerId ?? ws.containerId
    if (arg.newIdentity?.trim()) cid = (await api.contextualIdentities.create({ name: arg.newIdentity.trim(), color: 'blue', icon: 'fingerprint' })).cookieStoreId
    if (!await identityExists(cid)) throw Error('Container not found.')
    const name = String(arg.name ?? ws.name).trim() || ws.name
    const next = await createTab({ windowId: id, cookieStoreId: cid, active: true })
    if (name !== ws.name) await api.bookmarks.update(await folderFor(ws), { title: name })
    ws.containerId = cid; ws.name = name; ws.fresh = false; await commitProvisionalName(ws); await save(); await setTitle(id, ws)
    // Re-check the old tabs before removal. Do not close a tab that the user
    // navigated away from the setup page while this action was in flight.
    for (const t of old) {
      const live = await api.tabs.get(t.id).catch(() => null)
      if (live && emptyUrl(live.url) && (!live.pendingUrl || emptyUrl(live.pendingUrl))) await api.tabs.remove(live.id)
    }
    return next
  }
  async function rememberClosedWindow(id,ws) {
    const before=await api.sessions.getRecentlyClosed?.().catch(()=>[])??[]
    await capture(id)
    await api.windows.remove(id)
    const after=await api.sessions.getRecentlyClosed?.().catch(()=>[])??[]
    const prior=new Set(before.map(s=>s.window?.sessionId).filter(Boolean))
    const expected=(ws.snapshot??[]).map(t=>[t.url,t.cookieStoreId])
    const candidates=after.filter(s=>s.window?.sessionId&&!prior.has(s.window.sessionId)&&Array.isArray(s.window.tabs)&&JSON.stringify(s.window.tabs.map(t=>[t.url,t.cookieStoreId]))===JSON.stringify(expected))
    ws.nativeSessionId=candidates.length===1?candidates[0].window.sessionId:null
    await save()
  }
  async function restoreNativeWindow(id,from,target) {
    if(!target.nativeSessionId||!api.sessions.getRecentlyClosed||!api.sessions.restore)return false
    const available=await api.sessions.getRecentlyClosed().catch(()=>[])
    if(!available.some(s=>s.window?.sessionId===target.nativeSessionId)){delete target.nativeSessionId;return false}
    const oldSnapshot=target.snapshot??[]
    await requireEmpty(id,from)
    const result=await api.sessions.restore(target.nativeSessionId)
    const restored=result?.window
    if(!isManagedWindow(restored))throw Error('Firefox did not restore a normal window.')
    // Never bind a restored window until its own persistent workspace marker
    // confirms that it is the requested workspace. Do not close unknown windows.
    if(await api.sessions.getWindowValue(restored.id,WINDOW_KEY)!==target.id)throw Error('Firefox restored a window with a different workspace marker; it has been left open.')
    const tabs=await api.tabs.query({windowId:restored.id})
    const map=new Map();for(const t of tabs){const saved=oldSnapshot.find(x=>x.index===t.index&&x.url===t.url&&x.cookieStoreId===t.cookieStoreId);if(saved)map.set(saved.id,t.id)}
    const tree=new Map()
    for(const t of oldSnapshot){const tid=map.get(t.id);if(tid===undefined)continue;const value={parentId:map.get(t.parentId)??null,folded:!!t.folded};tree.set(tid,value);await setTabValue(tid,TREE_KEY,value);if(t.protected)await api.tabs.update(tid,{autoDiscardable:false}).catch(warn)}
    treeOverrides.set(restored.id,tree)
    await bindWindow(restored.id,target);delete target.nativeSessionId;target.fresh=false
    await capture(restored.id)
    try {await requireEmpty(id,from);await api.windows.remove(id)}catch{} // preserve a placeholder that received new content
    await api.windows.update(restored.id,{focused:true});await save();notifyRegistry();return true
  }
  async function focusWorkspaceWindow(openId,target){
    for(let attempt=0;attempt<3;attempt++){
      const live=(await api.windows.getAll({windowTypes:['normal']})).find(w=>w.id===openId&&isManagedWindow(w))
      if(!live||current(openId)!==target)throw Error('The selected workspace window is no longer available.')
      if(live.focused&&live.state!=='minimized'){lastFocused=openId;return true}
      try{
        if(live.state==='minimized')await api.windows.update(openId,{state:'normal'})
        await api.windows.update(openId,{focused:true})
      }catch(err){
        if(attempt===2)throw err
      }
      const confirmed=async()=>{
        const w=(await api.windows.getAll({windowTypes:['normal']})).find(w=>w.id===openId&&isManagedWindow(w))
        return w?.focused&&w.state!=='minimized'&&current(openId)===target
      }
      if(await confirmed()){lastFocused=openId;return true}
      // Window-manager transitions can complete after the update response.
      // Allow confirmation even after the final attempt, without delaying
      // the normal immediate-focus path.
      await new Promise(resolve=>setTimeout(resolve,100*(attempt+1)))
      if(await confirmed()){lastFocused=openId;return true}
    }
    throw Error('Firefox did not focus the selected workspace window. Retry from the launcher.')
  }
  async function focusExistingWorkspace(id,from,openId,target){
    // Raise the existing window before consulting potentially slow session
    // metadata in the provisional launcher. A failed focus never closes it.
    await focusWorkspaceWindow(openId,target)
    if(!from.fresh||!from.pendingUntitledName||current(id)!==from)return
    let empty
    const revision=tabRevisions.get(id)??0
    try{empty=await requireEmpty(id,from)}catch{return}
    if(!empty.length||!empty.every(isEmptyTab))return
    const live=await api.tabs.query({windowId:id})
    if(!live.length||!live.every(isEmptyTab)||current(id)!==from||!from.fresh||(tabRevisions.get(id)??0)!==revision)return
    const windowsNow=await api.windows.getAll({windowTypes:['normal']})
    if(!windowsNow.some(w=>w.id===openId&&w.focused&&isManagedWindow(w))||current(openId)!==target)return
    if(current(id)!==from||!from.fresh||(tabRevisions.get(id)??0)!==revision)return
    // Preserve a last verified empty snapshot for the ordinary cleanup guard.
    from.snapshot=empty;from.emptyOnClose=true
    await api.windows.remove(id)
    if((await api.windows.getAll({windowTypes:['normal']})).some(w=>w.id===id))throw Error('Firefox did not close the empty launcher window.')
    windows.delete(id);treeOverrides.delete(id);from.status='closed'
    // Closing a window can cause the OS to raise a different window again.
    // Reassert the intended target before doing any bookkeeping.
    try{await focusWorkspaceWindow(openId,target)}
    finally{
      try{await cleanupEmptyClosed(from);await commitRetainedName(from)}catch(err){warn(err)}
      await save();notifyRegistry()
    }
  }
  async function restore(id, from, targetId) {
    const target = registry.workspaces[targetId]
    if (!target) throw Error('Workspace no longer exists.')
    if (target.id === from.id) return
    const openId = await openWindowFor(target)
    if(openId!==null)return focusExistingWorkspace(id,from,openId,target)
    if(await restoreNativeWindow(id,from,target))return
    const oldTabs = await requireEmpty(id, from)
    if (!await identityExists(target.containerId)) throw Error('The saved container no longer exists.')
    await folderFor(target)
    const created = [], idMap = new Map(), protectedTabs=[]
    try {
      for (const tab of target.snapshot ?? []) {
        // URL-only restoration creates new tabs in the workspace identity,
        // even when an older snapshot recorded a mismatched cookie store.
        const containerId = target.containerId
        const options = { windowId: id, cookieStoreId: containerId, active: false, pinned: tab.pinned }
        const restoreUrl = emptyUrl(tab.url) && tab.pendingUrl && !emptyUrl(tab.pendingUrl) ? tab.pendingUrl : tab.url
        if (restoreUrl && !emptyUrl(restoreUrl)) {
          if(!canAutoReopen(restoreUrl)) { protectedTabs.push({...tab,url:restoreUrl});continue }
          options.url = restoreUrl
        }
        if (idMap.has(tab.parentId) && !tab.pinned) options.openerTabId = idMap.get(tab.parentId)
        const next = await createRestoredTab(options, tab, !tab.active && !tab.protected)
        created.push(next.id); idMap.set(tab.id, next.id)
        if (tab.bookmarkId && (await treeFor(target)).nodes.get(tab.bookmarkId)?.url) {
          await setTabValue(next.id, TAB_KEY, { workspaceId: target.id, bookmarkId: tab.bookmarkId })
        }
        if (tab.active) await api.tabs.update(next.id, { active: true })
      }
      if (!created.length) created.push((await createTab({ windowId: id, cookieStoreId: target.containerId, active: true })).id)
      // Second pass handles opener parents that appear later in the snapshot.
      const restoredTree = new Map()
      for (const tab of target.snapshot ?? []) {
        const child = idMap.get(tab.id), parent = idMap.get(tab.parentId)
        if (!child) continue
        restoredTree.set(child, { parentId: parent ?? null, folded: tab.folded })
        await setTabValue(child, TREE_KEY, restoredTree.get(child))
        if (parent && !tab.pinned) await api.tabs.update(child, { openerTabId: parent }).catch(() => {})
      }
      // Never convert restricted session pages into new unusable bookmarks.
      // Existing saved entries survive; native session restore is preferred.
      if(protectedTabs.length) {
        target.restoreNotice=`${protectedTabs.length} browser page(s) could not reopen automatically. Reopen them manually if needed. Existing bookmarks were preserved.`
      } else delete target.restoreNotice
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
    await commitRetainedName(from)
    if (oldTabs.length) await api.tabs.remove(oldTabs.map(t => t.id)).catch(warn)
    await closeHidden(id, target)
    notifyRegistry()
  }
  async function ensureWorkspaceWindow(target) {
    let id=await openWindowFor(target)
    if(id===null){
      if(!await identityExists(target.containerId))throw Error('The destination container no longer exists.')
      // Restore in a separate provisional window. Native session
      // restoration may return a different window ID.
      const win=await api.windows.create({type:'normal',cookieStoreId:target.containerId,focused:false})
      if(!isManagedWindow(win))throw Error('Firefox did not create a normal workspace window.')
      const provisional=await newWorkspace(win,target.containerId,true)
      try{
        await capture(win.id,null,{successors:false})
        await restore(win.id,provisional,target.id)
      }catch(err){
        // Don't leave an unnecessary launcher on a failed restore, but
        // never close a window that has received browsing content meanwhile.
        if(current(win.id)===provisional)try{
          const revision=tabRevisions.get(win.id)??0,empty=await requireEmpty(win.id,provisional)
          const native=await api.tabs.query({windowId:win.id})
          if(empty.length&&empty.every(isEmptyTab)&&native.length&&native.every(isEmptyTab)&&
            current(win.id)===provisional&&(tabRevisions.get(win.id)??0)===revision){
            provisional.snapshot=empty;provisional.emptyOnClose=true;await api.windows.remove(win.id)
          }
        }catch{}
        throw err
      }
      id=await openWindowFor(target)
    }
    if(id===null||current(id)!==target||!isManagedWindow(await getWindow(id)))
      throw Error('The destination workspace could not be opened.')
    return id
  }
  async function switchWorkspace(id,ws,arg){
    if(arg.sourceWorkspaceId!==ws.id)throw Error('The source workspace changed. Open the picker again.')
    const target=registry.workspaces[arg.workspaceId]
    if(!target||target.id===ws.id||target.pendingUntitledName)throw Error('Choose another workspace.')
    if(arg.expectedDestinationContainerId!==target.containerId)throw Error('The destination identity changed. Select the workspace again.')
    const destId=await ensureWorkspaceWindow(target)
    await focusWorkspaceWindow(destId,target)
    return true
  }
  // The native link menu is an explicit workspace choice, not an identity
  // mismatch or a domain-routing candidate. Open in the destination's actual
  // container from the first request; never recreate or move a source tab.
  async function openLinkInWorkspace(source,sourceWorkspaceId,targetId,containerId,url) {
    if(!canSaveBookmarkUrl(url))throw Error('Only HTTP(S) links can be opened in a workspace.')
    const live=await api.tabs.get(source.id).catch(()=>null)
    if(!live||live.incognito||live.windowId!==source.windowId||
      !isManagedWindow(await getWindow(source.windowId))||current(source.windowId)?.id!==sourceWorkspaceId)
      throw Error('The source workspace changed. Open the link menu again.')
    const target=registry.workspaces[targetId]
    if(!target||target.id===sourceWorkspaceId||target.pendingUntitledName||target.containerId!==containerId)
      throw Error('The destination workspace or container changed. Open the link menu again.')
    if(!await identityExists(containerId))throw Error('The destination container no longer exists.')
    const id=await ensureWorkspaceWindow(target)
    const index=id===null?null:await firstOrdinaryIndex(id)
    if(id===null||current(id)!==target||target.containerId!==containerId||
      !isManagedWindow(await getWindow(id))||!await identityExists(containerId))
      throw Error('The destination workspace or container is no longer available.')
    const tab=await createTab({windowId:id,cookieStoreId:containerId,index,url,active:true})
    if(tab.windowId!==id||tab.cookieStoreId!==containerId)
      throw Error('Firefox opened the link outside its requested workspace. The tab has been left open.')
    target.fresh=false
    notify(id);void refresh(id).catch(warn)
    try{await focusWorkspaceWindow(id,target)}
    catch{throw Error('Link opened in the destination workspace, but Firefox could not focus its window.')}
    return true
  }
  function installWorkspaceLinkMenu(ready){
    const menus=api.menus
    if(!menus?.onShown||!menus.onHidden||!menus.onClicked)return
    const parentId='arcbery-open-link-workspace',prefix=parentId+':'
    const contexts=['link'],targetUrlPatterns=['http://*/*','https://*/*']
    // IDs encode both workspace and the container shown at menu creation.
    // A stale click can never silently select a newly assigned identity.
    const menuId=ws=>prefix+JSON.stringify([ws.id,ws.containerId])
    const createMenu=props=>new Promise((resolve,reject)=>{
      menus.create(props,()=>api.runtime.lastError?reject(Error(api.runtime.lastError.message)):resolve())
    })
    const children=new Set()
    let generation=0,lastSignature='',visible=false
    // Hidden between menus, especially in private and non-workspace windows.
    // Only the extension-owned subtree is modified; native menus stay intact.
    let queue=createMenu({id:parentId,title:'Open Link in Workspace',contexts,targetUrlPatterns,visible:false})
    void trackObservation(()=>queue).catch(warn)
    function schedule(info,tab){
      const turn=++generation
      const task=queue.catch(()=>{}).then(async()=>{
        if(turn!==generation)return
        const show=!!info?.contexts?.includes('link')&&tab&&!tab.incognito&&current(tab.windowId)
        const wasVisible=visible
        if(visible){await menus.update(parentId,{visible:false});visible=false}
        if(!show||info.linkUrl!==undefined&&!canSaveBookmarkUrl(info.linkUrl)){
          if(info&&wasVisible&&turn===generation)await menus.refresh()
          return
        }
        await ready
        const source=current(tab.windowId)
        if(!source||turn!==generation)return
        const open=new Set(windows.values())
        const status=ws=>open.has(ws.id)?0:ws.status==='archived'?2:1
        const targets=Object.values(registry.workspaces).filter(ws=>ws.id!==source.id&&!ws.pendingUntitledName)
          .sort((a,b)=>status(a)-status(b)||a.name.localeCompare(b.name)||a.id.localeCompare(b.id))
        if(!targets.length){await menus.refresh();return}
        const counts=new Map()
        for(const ws of targets)counts.set(ws.name,(counts.get(ws.name)??0)+1)
        const identities=targets.some(ws=>counts.get(ws.name)>1)
          ? await boundedRead(api.contextualIdentities.query({}),Error('Container names unavailable.'),150).catch(()=>[]) : []
        const identityNames=new Map(identities.map(i=>[i.cookieStoreId,i.name]))
        const labels=new Map()
        const items=targets.map(ws=>{
          let title=ws.name+(counts.get(ws.name)>1?' — '+(identityNames.get(ws.containerId)??ws.containerId):'')+
            (status(ws)===0?'':status(ws)===1?' (closed)':' (archived)')
          const count=(labels.get(title)??0)+1;labels.set(title,count)
          if(count>1)title+=' ('+count+')'
          return {id:menuId(ws),title:title.replaceAll('&','&&')}
        })
        if(turn!==generation)return
        const signature=JSON.stringify(items)
        if(signature!==lastSignature){
          lastSignature=''
          for(const id of [...children]){await menus.remove(id);children.delete(id)}
          // Create in display order; callbacks acknowledge actual registration.
          for(const item of items){
            await createMenu({...item,parentId,contexts,targetUrlPatterns});children.add(item.id)
          }
          lastSignature=signature
        }
        if(turn!==generation)return
        await menus.update(parentId,{visible:true});visible=true
        if(turn===generation)await menus.refresh()
      })
      queue=task
      void trackObservation(()=>task).catch(warn)
    }
    menus.onShown.addListener(schedule)
    menus.onHidden.addListener(()=>schedule(null,null))
    menus.onClicked.addListener((info,tab)=>{
      if(typeof info?.menuItemId!=='string'||!info.menuItemId.startsWith(prefix)||!tab||tab.incognito)return
      let target
      try{target=JSON.parse(info.menuItemId.slice(prefix.length))}catch{return}
      const source=current(tab.windowId)
      if(!source||!Array.isArray(target)||target.length!==2||!target.every(x=>typeof x==='string')||!Number.isInteger(tab.id))return
      const url=info.linkUrl
      // Do not depend on the menu still being visible: Firefox may dispatch
      // onHidden before onClicked. Revalidate both workspaces in the writer.
      void enqueue(()=>openLinkInWorkspace(tab,source.id,target[0],target[1],url)).then(
        ()=>api.runtime.sendMessage({workspaceCommandResult:true,windowId:tab.windowId,error:''}).catch(()=>{}),
        err=>api.runtime.sendMessage({workspaceCommandResult:true,windowId:tab.windowId,error:String(err.message??err)}).catch(()=>{}))
    })
  }
  // Never remove a container, or recursively delete anything during cleanup.
  // The window must have been observed empty before it closed; a pending or
  // unsaved navigation is deliberately not considered an empty workspace.
  async function cleanupEmptyClosed(ws) {
    if (ws.status !== 'closed' || !ws.emptyOnClose || !Array.isArray(ws.snapshot) ||
        !ws.snapshot.every(isEmptyTab) || await openWindowFor(ws) !== null) return false
    if (!ws.folderId || !registry.rootId) return false
    const folder = await getNode(ws.folderId)
    if (!folder || folder.url || folder.type === 'separator' || folder.parentId !== registry.rootId ||
        Object.values(registry.workspaces).some(w => w.id !== ws.id && w.folderId === folder.id)) return false
    if ((await api.bookmarks.getChildren(folder.id)).length) return false
    // Nonrecursive remove also refuses if something was added during the check.
    await api.bookmarks.remove(folder.id)
    forgetWorkspace(ws)
    return true
  }
  function forgetWorkspace(target) {
    delete registry.workspaces[target.id]; trees.delete(target.id)
    registry.domainRoutes=(registry.domainRoutes??[]).filter(r=>r.workspaceId!==target.id)
    for(const log of [undoLog,redoLog])for(let i=log.length-1;i>=0;i--) if(log[i].source===target.id||log[i].dest===target.id) log.splice(i,1)
  }
  // Only explicit confirmation can remove nonempty native bookmarks and the snapshot.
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
      await automaticBackup('before-change')
      if (owner !== null) {
        await api.windows.remove(owner)
        windows.delete(owner); treeOverrides.delete(owner); target.status = 'closed'
        await save(); notifyRegistry()
      }
      if (folder) await api.bookmarks.removeTree(folderId)
    } else {
      await automaticBackup('before-change')
      if(owner!==null){await api.windows.remove(owner);windows.delete(owner);treeOverrides.delete(owner);target.status='closed';await save();notifyRegistry()}
    }
    forgetWorkspace(target)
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
    const prior=await readTabValue(tabId,TREE_KEY),priorIdentity=await readTabValue(tabId,TREE_ID_KEY)
    undo.push(async () => {
      if (prior == null) await removeTabValue(tabId, TREE_KEY)
      else await setTabValue(tabId, TREE_KEY, prior)
      if(priorIdentity)await setTabValue(tabId,TREE_ID_KEY,priorIdentity)
      if (priorOverride) overrides?.set(tabId, priorOverride)
    })
    await setTabValue(tabId, TREE_KEY, value)
    if(priorIdentity){const parent=value.parentId!=null?await readTabValue(value.parentId,TREE_ID_KEY):null;const {ancestorKeys:oldAncestors,...identity}=priorIdentity;const ancestorKeys=parent?.key?[parent.key,...(parent.ancestorKeys??(parent.parentKey?[parent.parentKey]:[]))]:[];await setTabValue(tabId,TREE_ID_KEY,{...identity,parentKey:parent?.key??null,parentNativeId:value.parentId??null,...(ancestorKeys.length>1?{ancestorKeys}:{})})}
    overrides?.delete(tabId)
  }
  async function setBinding(tabId, value, undo) {
    const prior = await bindingOf(tabId)
    if (value) await setTabValue(tabId, TAB_KEY, value)
    else await removeTabValue(tabId, TAB_KEY)
    undo.push(() => prior ? setTabValue(tabId, TAB_KEY, prior) : removeTabValue(tabId, TAB_KEY))
  }
  async function rollbackChanges(undo) {
    let ok=true;for (const fn of undo.reverse()) { try { await fn() } catch (err) { ok=false;warn(err) } }
    trees.clear();return ok
  }
  async function replaceIdentity(id, ws, arg) {
    let cid = arg.containerId
    const old = await tabsFor(id, ws)
    if (arg.name?.trim()) {
      // Check restricted URLs before creating an unused container.
      old.filter(t => !isManagementPage(t.url)).forEach(t => reopenOptions(t, id, 'pending'))
      cid = (await api.contextualIdentities.create({ name: arg.name.trim(), color: 'blue', icon: 'fingerprint' })).cookieStoreId
    }
    if (!await identityExists(cid)) throw Error('Container not found.')
    // Native browser-management pages cannot be recreated by WebExtensions.
    // Leave them in their actual cookie store, even if it differs from the
    // workspace default. Never extend this exception to ordinary web pages.
    // Same-container repair is limited to warned-about tabs, whereas an
    // explicit identity change retains the stricter reopening safeguards.
    const repair = cid === ws.containerId
    if (repair && old.some(t => hasIdentityMismatchWarning(t, cid) && t.pendingUrl && t.pendingUrl !== t.url && !isBlank(t.pendingUrl)))
      throw Error('Wait for pending navigation to finish before repairing container mismatches.')
    const recreate = old.filter(t => t.cookieStoreId !== cid && !isManagementPage(t.url) && (!repair || hasIdentityMismatchWarning(t, cid)))
    if (recreate.some(inSplitView)) throw Error('Separate the split view in Firefox before changing identity.')
    recreate.forEach(t => reopenOptions(t, id, cid))
    if (!recreate.length) { ws.containerId = cid; await save(); notifyRegistry(); return }
    const undo = [], map = new Map(old.map(t => [t.id, t.id]))
    const previous = ws.containerId
    try {
      for (const t of recreate) {
        const native = await api.tabs.get(t.id)
        const next = await createRestoredTab({ ...reopenOptions(t, id, cid), index: native.index }, t, !t.active && !t.protected && t.discarded)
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
  async function transfer(id, ws, arg, reverse = null, autoRoute = false, replayPromotion = false) {
    if(arg.sourceWorkspaceId!=null&&arg.sourceWorkspaceId!==ws.id)throw Error('The source workspace changed. Open the picker again.')
    trees.delete(ws.id)
    const source = await tabsFor(id, ws), { nodes } = await treeFor(ws)
    const folder = arg.folderId ? nodes.get(arg.folderId) : null
    if (arg.folderId && (!folder || (folder.id === ws.folderId && !reverse?.promoted) || folder.url || folder.type === 'separator')) throw Error('Choose a bookmark folder in this workspace.')
    const bookmark = arg.bookmarkId ? nodes.get(arg.bookmarkId) : null
    if (arg.bookmarkId && (!bookmark?.url || folder)) throw Error('Choose a saved bookmark in this workspace.')
    const explicitIds = [...(arg.bookmarkIds ?? []), ...(folder ? [folder.id] : []), ...(bookmark ? [bookmark.id] : [])]
    const explicit = bookmarkSelection(ws, nodes, explicitIds, {allowRoot: !!reverse?.promoted})
    const branch = explicit.roots.length ? explicit.branch : null
    const ids = new Set([...(arg.tabIds ?? []), ...(branch ? source.filter(t => t.bookmarkId && branch.has(t.bookmarkId)).map(t=>t.id) : [])])
    if (branch || !(reverse?.autoRoute ?? autoRoute)) {
      // A manual move carries the selected live branches, including folded
      // descendants. Independently saved bookmark rows are separate roots,
      // so they move only when explicitly selected or inside a selected folder.
      for(const tid of tabDescendants(source.filter(t=>!t.bookmarkId||ids.has(t.id)),ids))ids.add(tid)
    }
    const selected = source.filter(t => ids.has(t.id))
    if (selected.some(inSplitView)) throw Error('Separate the split view in Firefox before moving these tabs.')
    if (reverse && branch && (branch.size!==reverse.branchIds.length || reverse.branchIds.some(id=>!branch.has(id)))) throw Error('The folder contents changed; undo refused.')
    if (reverse && (selected.length !== reverse.moved.length || selected.some(t => !reverse.moved.includes(t.id)))) throw Error('The transferred folder has changed; undo refused.')
    if ((!branch && !ids.size) || selected.length !== ids.size || selected.some(t => t.url === setupUrl)) throw Error('Select tabs in this workspace.')
    let dest = arg.workspaceId ? registry.workspaces[arg.workspaceId] : null
    if (arg.workspaceId && (!dest || dest.id === ws.id)) throw Error('Choose another workspace.')
    const cid = dest?.containerId ?? ws.containerId
    if(arg.expectedDestinationContainerId!=null&&arg.expectedDestinationContainerId!==cid)throw Error('The destination identity changed. Select the workspace again.')
    if (!await identityExists(cid)) throw Error('Destination identity no longer exists.')
    selected.filter(t => t.cookieStoreId !== cid).forEach(t => reopenOptions(t, id, cid))
    const destName = String(arg.name ?? folder?.title ?? '').trim()
    let destId = dest ? await ensureWorkspaceWindow(dest) : null, placeholder = null
    if (destId === null) {
      const win = await api.windows.create({ type: 'normal', cookieStoreId: cid, focused: false })
      destId = win.id
      dest = await newWorkspace(win, cid, true); dest.fresh = false
      placeholder = (await api.tabs.query({ windowId: destId }))[0]?.id
      if (destName) { await api.bookmarks.update(await folderFor(dest), { title: destName }); dest.name = destName; await setTitle(destId, dest) }
    }
    if (placeholder == null && dest.fresh) {
      const existing = await api.tabs.query({windowId:destId})
      if (existing.length === 1 && emptyUrl(existing[0].url) && (!existing[0].pendingUrl || emptyUrl(existing[0].pendingUrl))) placeholder=existing[0].id
    }
    // Move native bookmark nodes (not copies). Keep bookmark IDs and URLs.
    const destRoot = await folderFor(dest)
    const movingNodes = [...explicit.roots, ...selected.filter(t=>t.bookmarkId && !branch?.has(t.bookmarkId)).map(t=>nodes.get(t.bookmarkId))]
    const sourceRootNode = (await api.bookmarks.getSubTree(ws.folderId))[0]
    const destRootNode = (await api.bookmarks.getSubTree(destRoot))[0]
    if(replayPromotion&&(!folder||destRootNode.children?.length))throw Error('The destination workspace is no longer empty; redo refused.')
    const sourceNodes = flattenBookmarks(sourceRootNode), destinationNodes = flattenBookmarks(destRootNode)
    if (sourceNodes.has(destRoot) || destinationNodes.has(ws.folderId)) throw Error('Workspace bookmark folders overlap. Transfer refused.')
    if (movingNodes.some(n=>sourceNodes.get(n.id)?.parentId !== n.parentId || !sourceNodes.has(n.id)) ||
        (branch && [...branch.keys()].some(bid=>!sourceNodes.has(bid)))) throw Error('The source bookmarks changed. Retry the transfer.')
    const undo = [], map = new Map(), replacements = []
    const oldVisible = dest.bookmarksVisible, oldExpanded = dest.expanded, oldFresh = dest.fresh, oldFolder = dest.folderId, sourceFresh = ws.fresh
    const oldSourceFolder = ws.folderId
    const originalNodes = movingNodes.map(n => ({id:n.id, parentId:n.parentId, index:n.index}))
    const originalTrees = source.map(t=>({id:t.id,parentId:t.parentId,folded:t.folded}))
    const sourceContainer = ws.containerId, destContainer = dest.containerId
    if (reverse) {
      const targetNodes = (await treeFor(dest)).nodes
      if (originalNodes.length !== reverse.nodes.length || originalNodes.some(n=>!reverse.nodes.some(r=>r.id===n.id))) throw Error('The transferred bookmarks have changed; undo refused.')
      for (const node of reverse.nodes) {
        const parent = targetNodes.get(node.parentId)
        if (!parent || parent.url || parent.type === 'separator') throw Error('Original bookmark folder is no longer available.')
      }
    }
    let sourceBlank = null, promoted = false
    try {
      // A move of the last source tab must not accidentally close its window.
      if (selected.length && selected.length === source.length) {
        sourceBlank = (await createTab({windowId:id,cookieStoreId:ws.containerId,active:true})).id
        undo.push(() => api.tabs.remove(sourceBlank))
      }
      // Insert manual transfers in source order at the native pin boundary.
      // Use the same cursor for moved and recreated tabs in mixed containers.
      // Originals stay available for rollback until all writes are verified.
      let cursor=!reverse&&!autoRoute&&selected.length?await firstOrdinaryIndex(destId):null
      for (const t of selected) {
        const index=cursor!==null?cursor++:t.pinned?await firstOrdinaryIndex(destId):undefined
        if(t.cookieStoreId!==cid){
          const options=reopenOptions(t,destId,cid)
          if(index!==undefined)options.index=index
          const next=await createRestoredTab(options,t,t.discarded&&!t.protected)
          map.set(t.id,next.id);replacements.push(t.id);undo.push(()=>api.tabs.remove(next.id))
        }else{
          const native=await api.tabs.get(t.id)
          await api.tabs.move(t.id,{windowId:destId,index:index??-1})
          undo.push(()=>api.tabs.move(t.id,{windowId:id,index:native.index}))
          if((await api.tabs.get(t.id)).windowId!==destId)throw Error('Firefox did not move the tab.')
          map.set(t.id,t.id)
        }
      }
      // For a folder promoted into a new workspace, use that folder itself as
      // the workspace root. Existing destinations receive it as a nested folder.
      promoted = !!folder && (!arg.workspaceId||replayPromotion) && movingNodes.length === 1 && (!(arg.tabIds?.length)||replayPromotion) && explicit.roots.length === 1
      for (const node of movingNodes) {
        const previous = {parentId:node.parentId}; if(Number.isInteger(node.index))previous.index=node.index
        const prior = reverse?.nodes.find(n=>n.id===node.id)
        const target = prior ? {parentId:prior.parentId,...(Number.isInteger(prior.index)?{index:prior.index}:{})} : {parentId:promoted ? await rootFolder() : destRoot}
        undo.push(()=>api.bookmarks.move(node.id,previous))
        await api.bookmarks.move(node.id, target)
        const [moved] = await api.bookmarks.get(node.id)
        if (moved?.parentId !== target.parentId) throw Error('Firefox did not move the bookmark. Transfer cancelled.')
      }
      if (promoted) dest.folderId = folder.id
      if (reverse?.promoted) {
        // Returning a promoted root to its former parent leaves its workspace
        // intact with a new, empty native folder, rather than deleting a window.
        const replacement = await createNativeBookmark({parentId:await rootFolder(),title:ws.name})
        ws.folderId = replacement.id; undo.push(()=>api.bookmarks.remove(replacement.id))
      }
      for (const t of selected) {
        const next = map.get(t.id)
        await setBinding(next,t.bookmarkId ? {workspaceId:dest.id,bookmarkId:t.bookmarkId}:null,undo)
        await setTree(destId,next,{parentId:map.get(t.parentId)??null,folded:t.folded},undo)
      }
      for (const t of source) if (!ids.has(t.id) && ids.has(t.parentId)) await setTree(id,t.id,{parentId:null,folded:t.folded},undo)
      if (reverse) {
        const originalToCurrent = new Map(reverse.originalIds.map((old,i)=>[old,map.get(reverse.moved[i])]))
        const destTabs = await tabsFor(destId,dest), destById = new Map(destTabs.map(t=>[t.id,t]))
        for (const t of reverse.trees) {
          const mapped = originalToCurrent.get(t.id) ?? t.id
          const live = destById.get(mapped)
          if (!live || (!originalToCurrent.has(t.id) && !(originalToCurrent.has(t.parentId) && live.parentId == null))) continue
          const parentId = originalToCurrent.get(t.parentId) ?? t.parentId
          await setTree(destId,mapped,{parentId:destById.has(parentId)?parentId:null,folded:t.folded},undo)
        }
      }
      if (movingNodes.length) {
        dest.bookmarksVisible = true
        if (branch) dest.expanded = [...new Set([...dest.expanded, ...ws.expanded.filter(x=>branch.has(x)), ...explicit.roots.filter(n=>!n.url).map(n=>n.id)])]
      }
      // Verify using fresh native subtrees, not possibly stale UI caches. A
      // successful move must have exactly one owning workspace, by native ID.
      const movedSource = flattenBookmarks((await api.bookmarks.getSubTree(ws.folderId))[0])
      const movedDest = flattenBookmarks((await api.bookmarks.getSubTree(dest.folderId))[0])
      const movedIds = [...new Set([...(branch?.keys() ?? []), ...movingNodes.map(n=>n.id)])]
      if (movedIds.some(bid=>movedSource.has(bid) || !movedDest.has(bid))) {
        throw Error('Bookmark transfer could not be verified. Attempting rollback.')
      }
      dest.fresh = false; ws.fresh = false
      trees.delete(ws.id); trees.delete(dest.id)
      const active = selected.find(t=>t.active) ?? selected[0]
      if (active && (!autoRoute || active.active)) await api.tabs.update(map.get(active.id),{active:true})
      await save()
    } catch(err) {
      dest.bookmarksVisible=oldVisible;dest.expanded=oldExpanded;dest.fresh=oldFresh;dest.folderId=oldFolder;ws.fresh=sourceFresh;ws.folderId=oldSourceFolder
      await rollbackChanges(undo); trees.delete(ws.id); trees.delete(dest.id); await save(); notifyRegistry(); throw err
    }
    // Commit: originals with changed identities are no longer needed. If a
    // removal fails, retain the new copies rather than risking data loss.
    if (replacements.length) await api.tabs.remove(replacements)
    if (placeholder != null) {
      const live = await api.tabs.get(placeholder).catch(()=>null)
      if (live && emptyUrl(live.url) && (!live.pendingUrl || emptyUrl(live.pendingUrl))) {
        if (selected.length) await api.tabs.remove(placeholder)
        else if (live.url === setupUrl) {
          await createTab({windowId:destId,cookieStoreId:cid,active:true}); await api.tabs.remove(placeholder)
        }
      }
    }
    if (promoted && !(await api.bookmarks.getChildren(destRoot)).length) await api.bookmarks.remove(destRoot).catch(warn)
    await capture(destId); await capture(id)
    if (!reverse && selected.every(t=>t.cookieStoreId===sourceContainer)) pushUndo({kind:'transfer',source:ws.id,dest:dest.id,
      sourceContainer,destContainer, folderId:folder?.id, bookmarkId:bookmark?.id, bookmarkIds:arg.bookmarkIds, promoted, autoRoute, nodes:originalNodes, trees:originalTrees,
      originalIds:selected.map(t=>t.id), moved:selected.map(t=>map.get(t.id)), branchIds:branch?[...branch.keys()]:[]})
    if (!autoRoute || selected.some(t=>t.active)) {
      // A picker transfer is already committed. A window-manager failure
      // must not make it seem as if the move itself needs to be retried.
      const stay=arg.stayInSource===true&&!reverse&&!autoRoute
      if(arg.sourceWorkspaceId!=null||stay){
        try{await focusWorkspaceWindow(stay?id:destId,stay?ws:dest)}
        catch{map.focusWarning='Items moved, but Firefox could not focus the requested workspace window.'}
      }else{await api.windows.update(destId,{focused:true});lastFocused=destId}
    }
    notifyRegistry()
    return map
  }
  // Turn the entire source workspace into a native folder. Existing bookmark
  // IDs survive. Ordinary tab branches become real folders and saved links.
  async function mergeWorkspace(source,dest) {
    if(!source||!dest||source.id===dest.id)throw Error('Choose two different workspaces.')
    if(!await identityExists(dest.containerId))throw Error('Destination identity no longer exists.')
    let sourceId=await openWindowFor(source),destId=await openWindowFor(dest)
    trees.delete(source.id);trees.delete(dest.id)
    const {root:sourceRoot,nodes:sourceNodes}=await treeFor(source),{root:destRoot,nodes:destNodes}=await treeFor(dest)
    if(sourceRoot.parentId!==registry.rootId||destRoot.parentId!==registry.rootId||sourceNodes.has(destRoot.id)||destNodes.has(sourceRoot.id)||Object.values(registry.workspaces).some(w=>w.id!==source.id&&sourceNodes.has(w.folderId)))throw Error('Workspace bookmark roots overlap or have been moved externally.')
    const original=sourceId===null?source.snapshot??[]:await tabsFor(sourceId,source)
    if(sourceId!==null&&original.some(t=>t.pendingUrl&&t.pendingUrl!==t.url))throw Error('Wait for pending source navigations to finish before merging.')
    const selected=original.filter(t=>!emptyUrl(t.url)||t.bookmarkId||t.pinned||t.protected).map(t=>({...t,url:t.url||'about:blank',bookmarkId:sourceNodes.get(t.bookmarkId)?.url?t.bookmarkId:null}))
    if(sourceId!==null&&selected.some(inSplitView))throw Error('Separate split views before merging the workspace.')
    if(selected.some(t=>!t.bookmarkId&&!canSaveBookmarkUrl(t.url))||sourceId===null&&selected.some(t=>t.bookmarkId&&!canAutoReopen(t.url)&&!emptyUrl(t.url)&&sourceNodes.get(t.bookmarkId)?.url!==t.url)){
      const err=Error('Cannot save Firefox or non-web pages during workspace consolidation. Close or remove those tabs from the source session first. Nothing changed.');err.arcberyNoMutation=true;throw err
    }
    // Preserve live native tabs when possible. Restricted content in another
    // identity cannot safely be recreated; don't silently close it.
    if(sourceId!==null)for(const t of selected)if(t.cookieStoreId!==dest.containerId&&!isManagementPage(t.url))reopenOptions(t,sourceId,dest.containerId)
    await automaticBackup('before-change')
    // A live source needs a live destination so same-identity pages can move
    // intact. If both workspaces are closed, merge their snapshots offline.
    if(sourceId!==null&&destId===null){
      const win=await api.windows.create({type:'normal',cookieStoreId:dest.containerId,focused:false})
      const provisional=await newWorkspace(win,dest.containerId,true)
      await restore(win.id,provisional,dest.id)
      destId=await openWindowFor(dest)
      if(destId===null)throw Error('Could not restore destination workspace.')
    }
    const beforeSource={...source},beforeDest={...dest},undo=[],bindings=new Map(),mapped=new Map(),visited=new Set()
    const oldDestActive=destId===null?null:(await api.tabs.query({windowId:destId})).find(t=>t.active)?.id
    const byId=new Map(selected.map(t=>[t.id,t])),children=new Map()
    for(const t of selected)if(!t.bookmarkId){const list=children.get(t.parentId)??[];list.push(t);children.set(t.parentId,list)}
    const createBookmark=async options=>{const b=await createNativeBookmark(options);undo.push(()=>api.bookmarks.remove(b.id));return b}
    const moveBookmarkNative=async (node,parentId,index)=>{
      const previous={parentId:node.parentId,...(Number.isInteger(node.index)?{index:node.index}:{})}
      undo.push(()=>api.bookmarks.move(node.id,previous))
      await api.bookmarks.move(node.id,{parentId,...(Number.isInteger(index)?{index}:{})})
      if((await api.bookmarks.get(node.id))[0]?.parentId!==parentId)throw Error('Firefox did not move a workspace bookmark.')
    }
    const newAutomaticTitles=new Map()
    const branchPlan={children,visited,existing:t=>sourceNodes.get(t.bookmarkId),keepLocation:()=>true,
      create:createBookmark,move:moveBookmarkNative,bind:async(t,b)=>{
        bindings.set(t.id,b.id);if(!sourceNodes.has(b.id)&&!t.customTitle)newAutomaticTitles.set(b.id,b)
      }}
    const saveTabTree=(t,parentId)=>writeNativeTabBranch(t,parentId,branchPlan)
    let placeholder=null,replacementRoot=null,committed=false,retainedPages=0
    const originalsById=new Map(original.map(t=>[t.id,t]))
    async function verifyRemainingSource(){
      if(sourceId===null)return
      const live=await api.tabs.query({windowId:sourceId})
      const expected=new Set(original.filter(t=>mapped.get(t.id)!==t.id).map(t=>t.id));if(placeholder!==null)expected.add(placeholder)
      if(live.some(t=>!expected.has(t.id))||live.length!==expected.size||live.some(t=>t.id===placeholder?!isEmptyTab(t):t.url!==originalsById.get(t.id)?.url||t.pendingUrl&&t.pendingUrl!==t.url))throw Error('Source tabs changed during the merge. No source window was closed; inspect the recovery checkpoint.')
    }
    try{
      // Saved items retain their existing native location. Ordinary children
      // of a saved tab get a real wrapper folder at that location.
      for(const t of selected.filter(t=>t.bookmarkId||!byId.has(t.parentId)))await saveTabTree(t,sourceRoot.id)
      for(const t of selected)await saveTabTree(t,sourceRoot.id)
      if(destId!==null){
        if(sourceId!==null&&selected.length&&selected.length===original.length){
          placeholder=(await createTab({windowId:sourceId,cookieStoreId:source.containerId,active:true})).id
          undo.push(()=>api.tabs.remove(placeholder))
        }
        // Recreate cross-identity tabs directly unloaded, without making
        // requests to the saved pages. Preserve native management tabs when
        // their bookmark also refers to a management page.
        for(const t of selected){
          const same=sourceId!==null&&(t.cookieStoreId===dest.containerId||isManagementPage(t.url)&&isManagementPage(sourceNodes.get(t.bookmarkId)?.url??t.url))
          if(same)continue
          if(!canAutoReopen(t.url)&&!emptyUrl(t.url)){
            if(sourceId!==null)throw Error('A restricted page cannot be moved into the destination identity. Close it first.')
            retainedPages++;continue
          }
          const next=await createRestoredTab({ ...reopenOptions(t,destId,dest.containerId),pinned:false },t,true)
          undo.push(()=>api.tabs.remove(next.id));mapped.set(t.id,next.id)
        }
        if(sourceId!==null)for(const t of selected){
          if(mapped.has(t.id))continue
          const native=await api.tabs.get(t.id)
          const index=t.pinned?(await api.tabs.query({windowId:destId})).filter(x=>x.pinned).length:-1
          await api.tabs.move(t.id,{windowId:destId,index})
          undo.push(()=>api.tabs.move(t.id,{windowId:sourceId,index:native.index}))
          if((await api.tabs.get(t.id)).windowId!==destId)throw Error('Firefox did not move the source tab.')
          mapped.set(t.id,t.id)
        }
        for(const t of selected){const next=mapped.get(t.id);if(next==null)continue
          await setBinding(next,{workspaceId:dest.id,bookmarkId:bindings.get(t.id)},undo)
          await setTree(destId,next,{parentId:mapped.get(t.parentId)??null,folded:!!t.folded},undo)
          const binding=await bindingOf(next,true);if(binding?.workspaceId!==dest.id||binding.bookmarkId!==bindings.get(t.id))throw Error('Destination tab binding could not be verified.')
        }
        if(oldDestActive!=null)await api.tabs.update(oldDestActive,{active:true})
      }else{
        // No live window: preserve tab URLs and tree relations in a lazy
        // snapshot with IDs unique within the destination. Native session
        // restore must not bypass this newly combined snapshot.
        const existing=dest.snapshot??[];let next=Math.max(0,...existing.map(t=>t.id))+1
        if(existing.length+selected.length>10000||!Number.isSafeInteger(next+selected.length))throw Error('Merged workspace exceeds the saved-tab limit.')
        for(const t of selected)mapped.set(t.id,next++)
        dest.snapshot=[...existing,...selected.map((t,i)=>({...t,id:mapped.get(t.id),index:existing.length+i,active:false,pinned:false,discarded:canAutoReopen(t.url),cookieStoreId:dest.containerId,parentId:mapped.get(t.parentId)??null,bookmarkId:bindings.get(t.id)}))]
        delete dest.nativeSessionId
      }
      await verifyRemainingSource()
      const expectedTree=portableTree((await api.bookmarks.getSubTree(sourceRoot.id))[0])
      await moveBookmarkNative(sourceRoot,destRoot.id)
      const actual=flattenBookmarks((await api.bookmarks.getSubTree(destRoot.id))[0]);
      const merged=actual.get(sourceRoot.id)
      if(merged?.parentId!==destRoot.id||[...sourceNodes.keys(),...bindings.values()].some(bid=>!actual.has(bid))||JSON.stringify(portableTree(merged))!==JSON.stringify(expectedTree))throw Error('Merged workspace tree could not be verified.')
      if(destId!==null){const live=await api.tabs.query({windowId:destId});if([...mapped.values()].some(tid=>!live.some(t=>t.id===tid)))throw Error('Merged tabs could not be verified.')}
      // Keep a separate source root through commit so a close failure/crash
      // can never leave two registered workspaces owning the same folder.
      replacementRoot=await createBookmark({parentId:registry.rootId,title:source.name})
      source.folderId=replacementRoot.id;source.expanded=[];source.fresh=false;delete source.nativeSessionId
      if(sourceId!==null){const remaining=await api.tabs.query({windowId:sourceId}),keep=new Set(remaining.map(t=>t.id));source.snapshot=original.filter(t=>keep.has(t.id)).map(t=>({...t,bookmarkId:null,parentId:keep.has(t.parentId)?t.parentId:null}))}else source.snapshot=[]
      dest.fresh=false;dest.bookmarksVisible=true;dest.updated=Date.now()
      // Collapse the new outer folder by default; retain all inner expansion states.
      dest.expanded=[...new Set([...dest.expanded,...beforeSource.expanded.filter(bid=>bid!==sourceRoot.id&&actual.has(bid))])]
      if(retainedPages)dest.restoreNotice=`${retainedPages} restricted browser page(s) could not reopen. Their existing bookmarks were preserved.`
      trees.delete(source.id);trees.delete(dest.id)
      if(destId!==null){const all=await tabsFor(destId,dest),byTab=new Map(all.map(t=>[t.id,t]));if([...mapped].some(([old,tid])=>byTab.get(tid)?.bookmarkId!==bindings.get(old)))throw Error('Destination bookmark attachments could not be verified.');dest.snapshot=all.map(({favIconUrl,audible,loading,...t})=>t)}
      for(const n of newAutomaticTitles.values())setAutoTitle(n)
      await save();committed=true
      // No destructive step before verified, persisted destination. After
      // commit retain destination even if closing the old window fails.
      await verifyRemainingSource()
      if(sourceId!==null){await api.windows.remove(sourceId);if((await api.windows.getAll({windowTypes:['normal']})).some(w=>w.id===sourceId))throw Error('Destination was saved, but Firefox did not close the source window.')
        windows.delete(sourceId);treeOverrides.delete(sourceId);source.status='closed'}
      if((await api.bookmarks.getChildren(replacementRoot.id)).length)throw Error('New bookmarks appeared in the source. Destination saved; source retained.')
      await api.bookmarks.remove(replacementRoot.id)
      forgetWorkspace(source);await save();notifyRegistry()
      if(destId!==null){await capture(destId);await api.windows.update(destId,{focused:true}).catch(warn);lastFocused=destId}
      return {folderId:sourceRoot.id,bookmarks:actual.size,transferredTabs:mapped.size,retainedPages}
    }catch(err){
      if(!committed){for(const id of newAutomaticTitles.keys())restoreAutoTitle(id,null);Object.assign(source,beforeSource);Object.assign(dest,beforeDest);if(!('nativeSessionId'in beforeSource))delete source.nativeSessionId;if(!('nativeSessionId'in beforeDest))delete dest.nativeSessionId;await rollbackChanges(undo);await save().catch(warn)}
      notifyRegistry();throw err
    }
  }
  async function undoTransfer(entry) {
    const source = registry.workspaces[entry.source], dest = registry.workspaces[entry.dest]
    if (!source || !dest || source.containerId!==entry.sourceContainer || dest.containerId!==entry.destContainer) throw Error('Workspace identities have changed; undo refused.')
    const sourceId = await openWindowFor(source), destId = await openWindowFor(dest)
    if (sourceId===null || destId===null) throw Error('Reopen both workspaces before undoing this transfer.')
    const tabs = await tabsFor(destId,dest), {nodes} = await treeFor(dest)
    if (entry.moved.some(id=>!tabs.some(t=>t.id===id && t.cookieStoreId===dest.containerId))) throw Error('A transferred tab was closed or moved; undo refused.')
    if (entry.nodes.some(n=>!nodes.has(n.id))) throw Error('A transferred bookmark was removed; undo refused.')
    const map=await transfer(destId,dest,{workspaceId:source.id,folderId:entry.folderId,bookmarkId:entry.bookmarkId,bookmarkIds:entry.bookmarkIds,tabIds:entry.moved},entry)
    entry.redoIds=entry.moved.map(tid=>map.get(tid))
    remapHistory(source.id,new Map(entry.originalIds.map((tid,i)=>[tid,entry.redoIds[i]])),entry)
  }
  async function closeWithUndo(id, ws, ids, confirmed = false, includeDescendants = false) {
    const tabs=await tabsFor(id,ws), requested=new Set(ids)
    if(!requested.size||[...requested].some(tid=>!tabs.some(t=>t.id===tid)))throw Error('Select tabs in this workspace.')
    const included=includeDescendants?tabDescendants(tabs,requested):requested,selected=tabs.filter(t=>included.has(t.id))
    if(!confirmed&&selected.some(t=>t.protected))throw Error('Confirm closure of protected tabs first.')
    // Preserve titles observed during the close preflight, even if the last
    // background title refresh has not yet completed.
    if(registry.autoBookmarkTitles)reconcilePageTitles((trees.get(ws.id)??await treeFor(ws)).nodes,selected)
    // Keep the workspace available for undo even when the whole branch is
    // the last thing open. Native Cmd+W / window close remain untouched.
    let placeholder
    if(selected.length===tabs.length)placeholder=await createTab({windowId:id,cookieStoreId:ws.containerId,active:true,index:await firstOrdinaryIndex(id)})
    const records=[]
    try {
      const ordered=[...selected].reverse()
      if(managedClosePolicy())ordered.sort((a,b)=>Number(a.active)-Number(b.active))
      for(const tab of ordered){
        if(!placeholder&&managedClosePolicy()&&(await api.tabs.get(tab.id).catch(()=>null))?.active)await syncCloseSuccessors(id,ws,tabs,included,tab.id)
        const before=await api.sessions.getRecentlyClosed?.().catch(()=>[])??[]
        await api.tabs.remove(tab.id)
        if(await api.tabs.get(tab.id).catch(()=>null))throw Error('Firefox refused to close a tab.')
        const after=await api.sessions.getRecentlyClosed?.().catch(()=>[])??[],prior=new Set(before.map(x=>x.tab?.sessionId))
        const candidates=after.filter(({tab:t})=>t?.sessionId&&!prior.has(t.sessionId)&&(!Number.isInteger(t.windowId)||t.windowId===id)&&(!t.url||t.url===tab.url)&&(!t.cookieStoreId||t.cookieStoreId===tab.cookieStoreId))
        // Firefox may omit fields on recently closed tabs or evict old
        // sessions. Retain our own URL/tree record even in that case.
        records.push({sessionId:candidates.length===1?candidates[0].tab.sessionId:null,tab})
      }
    }finally{if(records.length)pushUndo({kind:'close',source:ws.id,records,placeholderId:placeholder?.id,includeDescendants})}
  }
  async function undoClose(id, ws, entry) {
    const available=await api.sessions.getRecentlyClosed?.().catch(()=>[])??[]
    const existingTabs=await tabsFor(id,ws),byKey=new Map(existingTabs.map(t=>[t.treeKey,t]))
    const existingFor=r=>byKey.get(r.tab.treeKey)
    for(const wid of windows.keys())if(wid!==id){for(const t of await api.tabs.query({windowId:wid})){const meta=await readTabValue(t.id,TREE_ID_KEY);if(meta&&entry.records.some(r=>r.tab.treeKey===meta.key))throw Error('A tab from this branch was reopened in another workspace. Move it back before undo.')}}
    const hasNative=r=>r.sessionId&&available.some(x=>x.tab?.sessionId===r.sessionId)
    // Fail before restoring anything when a restricted URL cannot be reopened.
    for(const r of entry.records)if(!existingFor(r)&&!hasNative(r)&&!canAutoReopen(r.tab.url)&&!isBlank(r.tab.url))throw Error('Firefox no longer has a session for a restricted browser page. Restore it manually.')
    const restored=new Map(),existingBindings=new Map(existingTabs.filter(t=>t.bookmarkId).map(t=>[t.bookmarkId,t.id]));let fallback=0
    for(const r of [...entry.records].sort((a,b)=>a.tab.index-b.tab.index)){
      let tab
      if(existingFor(r)){tab=await api.tabs.get(existingFor(r).id)}
      else if(hasNative(r)){const result=await api.sessions.restore(r.sessionId);tab=result.tab;if(!tab)throw Error('Firefox did not restore a tab.');if(tab.windowId!==id){await api.tabs.move(tab.id,{windowId:id,index:-1});tab=await api.tabs.get(tab.id)}}
      else {tab=await createRestoredTab({windowId:id,cookieStoreId:r.tab.cookieStoreId,active:false,url:isBlank(r.tab.url)?'about:blank':r.tab.url},r.tab,true);fallback++}
      internalTabs.add(tab.id);restored.set(r.tab.id,tab.id)
      if(r.tab.treeKey)await setTabValue(tab.id,TREE_ID_KEY,{key:r.tab.treeKey,nativeId:tab.id,parentKey:null,parentNativeId:null})
      if(r.tab.protected)await api.tabs.update(tab.id,{autoDiscardable:false}).catch(warn)
      if(r.tab.customTitle)await setTabValue(tab.id,TITLE_KEY,r.tab.customTitle)
      const saved=r.tab.bookmarkId?(await treeFor(ws)).nodes.get(r.tab.bookmarkId):null
      if(saved?.url&&matchesIdentity(tab,ws.containerId,saved.url)&&(!existingBindings.has(saved.id)||existingBindings.get(saved.id)===tab.id)){await setTabValue(tab.id,TAB_KEY,{workspaceId:ws.id,bookmarkId:saved.id});existingBindings.set(saved.id,tab.id);ws.bookmarksVisible=true}
      else if(!existingFor(r))await removeTabValue(tab.id,TAB_KEY)
      // Keep original sibling ordering on both native and URL-only restores.
      const all=await api.tabs.query({windowId:id});const index=Math.min(r.tab.index,all.length-1);if(tab.index!==index)await api.tabs.move(tab.id,{windowId:id,index}).catch(warn)
    }
    const live=new Set((await api.tabs.query({windowId:id})).map(t=>t.id))
    for(const r of entry.records){const parentId=restored.get(r.tab.parentId)??r.tab.parentId;await setTree(id,restored.get(r.tab.id),{parentId:live.has(parentId)?parentId:null,folded:r.tab.folded},[])}
    const active=entry.records.find(r=>r.tab.active);if(active)await api.tabs.update(restored.get(active.tab.id),{active:true})
    const placeholder=entry.placeholderId&&await api.tabs.get(entry.placeholderId).catch(()=>null)
    if(placeholder?.windowId===id&&isBlank(placeholder.url)&&!await bindingOf(placeholder.id))await api.tabs.remove(placeholder.id)
    // Both histories must follow native tab ID changes.
    remapHistory(ws.id,restored,entry)
    return {restored:restored.size,fallback}
  }
  function remapHistory(workspaceId,map,skip){
    const remap=x=>map.get(x)??x
    const visit=e=>{if(e===skip)return;if(e.tabId!=null)e.tabId=remap(e.tabId);if(e.parentId!=null)e.parentId=remap(e.parentId);if(e.replayArgs){if(e.replayArgs.tabIds)e.replayArgs.tabIds=e.replayArgs.tabIds.map(remap);if(e.replayArgs.targetTabId!=null)e.replayArgs.targetTabId=remap(e.replayArgs.targetTabId);}if(e.placement?.targetTabId!=null)e.placement.targetTabId=remap(e.placement.targetTabId);if(e.tabPosition?.epoch===treeEpoch){e.tabPosition.id=remap(e.tabPosition.id);e.tabPosition.parentId=remap(e.tabPosition.parentId)}for(const b of e.bindingChanges??[])b.tabId=remap(b.tabId);if(e.edit==='tree'){e.before.parentId=remap(e.before.parentId);e.after.parentId=remap(e.after.parentId)}if(e.edit==='flattenTabs'){for(const t of [...e.before,...e.after]){t.tabId=remap(t.tabId);t.parentId=remap(t.parentId)}e.beforeOrder=e.beforeOrder.map(remap);e.afterOrder=e.afterOrder.map(remap)}if(e.kind==='close')for(const r of e.records)r.tab.parentId=remap(r.tab.parentId);if(e.kind==='transfer'&&e.source===workspaceId){e.originalIds=e.originalIds.map(remap);if(e.redoIds)e.redoIds=e.redoIds.map(remap);for(const t of e.trees){t.id=remap(t.id);t.parentId=remap(t.parentId)}}if(e.kind==='transfer'&&e.dest===workspaceId)e.moved=e.moved.map(remap);for(const sub of e.entries??[])visit(sub)}
    for(const log of [undoLog,redoLog])for(const e of log)if(e.source===workspaceId||e.dest===workspaceId)visit(e)
  }
  function rememberEdit(ws,edit){pushUndo({kind:'edit',source:ws.id,epoch:treeEpoch,...edit})}
  async function undoEdit(id,ws,e){
    if(e.kind!=='edit'||e.epoch!==treeEpoch)throw Error('This edit is no longer undoable.')
    if(e.edit==='workspaceName'){if(ws.name!==e.after)throw Error('Workspace was renamed again.');await api.bookmarks.update(ws.folderId,{title:e.before});ws.name=e.before;await setTitle(id,ws);trees.delete(ws.id);return}
    if(e.edit==='workspaceSetting'){if(JSON.stringify(ws[e.key])!==JSON.stringify(e.after))throw Error('Setting has changed.');ws[e.key]=e.before;return}
    if(e.edit==='registrySetting'){if(JSON.stringify(registry[e.key])!==JSON.stringify(e.after))throw Error('Setting has changed.');registry[e.key]=e.before;return}
    if(e.edit==='autoBackupEnabled'){if((registry.autoBackup?.enabled!==false)!==e.after)throw Error('Backup setting changed.');registry.autoBackup={...registry.autoBackup,enabled:e.before};return}
    if(e.edit==='folderColor'){const colors=registry.folderColors??={};if(colors[e.folderId]!==e.after)throw Error('Folder color has changed.');if(e.before===undefined)delete colors[e.folderId];else colors[e.folderId]=e.before;return}
    if(e.edit==='archive'){const target=registry.workspaces[e.target];if(!target||target.status!==(e.after??'archived'))throw Error('Workspace has changed.');target.status=e.before;return}
    if(e.edit==='flattenTabs')return applyFlattenTabs(id,ws,e,true)
    if(e.edit==='tabProperties'){
      const muted=e.property==='muted',read=t=>muted?!!t.mutedInfo?.muted:t.autoDiscardable===false,completed=[]
      for(const change of e.after){
        const t=await api.tabs.get(change.tabId).catch(()=>null)
        if(!t||t.windowId!==id||read(t)!==change.value)throw Error('Selected tab state changed; undo/redo refused.')
      }
      try{for(const change of e.before){await api.tabs.update(change.tabId,{[e.property]:muted?change.value:!change.value});completed.push(change.tabId)}}
      catch(err){for(const change of e.after.filter(x=>completed.includes(x.tabId)))await api.tabs.update(change.tabId,{[e.property]:muted?change.value:!change.value}).catch(warn);throw err}
      return
    }
    const t=await api.tabs.get(e.tabId).catch(()=>null)
    if(!t||t.windowId!==id)throw Error('Tab no longer belongs to this workspace.')
    if(e.edit==='tabOrder')return moveTabIndex(id,t.id,e.after,e.before)
    if(e.edit==='title'){const current=await readTabValue(t.id,TITLE_KEY);if(current!==e.after)throw Error('Tab title has changed.');if(e.before)await setTabValue(t.id,TITLE_KEY,e.before);else await removeTabValue(t.id,TITLE_KEY);return}
    if(e.edit==='tree'){const all=await tabsFor(id,ws),live=all.find(tab=>tab.id===t.id);if(live.parentId!==e.after.parentId||live.folded!==e.after.folded)throw Error('Tab tree changed.');const ids=new Set(all.map(t=>t.id));if(e.before.parentId!=null&&(!ids.has(e.before.parentId)||tabDescendants(all,[t.id]).has(e.before.parentId)))throw Error('Original parent is closed or would create a cycle.');const rollback=[];try{await setTree(id,t.id,e.before,rollback);if(Number.isInteger(e.beforeIndex)){rollback.push(()=>api.tabs.move(t.id,{windowId:id,index:live.index}));await api.tabs.move(t.id,{windowId:id,index:Math.min(e.beforeIndex,all.length-1)})}}catch(err){await rollbackChanges(rollback);throw err}return}
    if(e.edit==='binding'){const binding=await bindingOf(t.id);if(!equal(binding,e.after))throw Error('Tab bookmark has changed.');if(e.before){if(!(await treeFor(ws)).nodes.has(e.before.bookmarkId))throw Error('Original bookmark is missing.');if((await tabsFor(id,ws)).some(tab=>tab.id!==t.id&&tab.bookmarkId===e.before.bookmarkId))throw Error('Bookmark is already open.')}await setBinding(t.id,e.before,[]);return}
    if(e.edit==='protect'){if((t.autoDiscardable===false)!==e.after)throw Error('Protection has changed.');await api.tabs.update(t.id,{autoDiscardable:!e.before});return}
    if(e.edit==='mute'){if(!!t.mutedInfo?.muted!==e.after)throw Error('Mute state has changed.');await api.tabs.update(t.id,{muted:e.before});return}
    if(e.edit==='newTab'){if(!isBlank(t.url)||await bindingOf(t.id)||(await tabsFor(id,ws)).some(tab=>tab.parentId===t.id))throw Error('New tab now contains work; close it manually.');if((await api.tabs.query({windowId:id})).length===1)throw Error('Cannot undo the last remaining tab.');await api.tabs.remove(t.id);return}
    throw Error('Unsupported undo action.')
  }
  async function undoLast(id, ws) {
    let result=true
    const entry = lastUndo(ws)
    if(!entry) throw Error('No Arcbery action to undo. Firefox’s native Undo Close Tab also remains available.')
    if(entry.kind==='transfer') await transaction('undo transfer',()=>undoTransfer(entry),null,[entry.source,entry.dest])
    else {
      if(entry.kind==='deleteFolder'||entry.kind==='deleteBookmark') await undoFolderDeletion(ws,entry)
      else if(['bookmarkEdit','bookmarkMove','bookmarkGroup'].includes(entry.kind)) await undoBookmarkChange(ws,entry)
      else if(entry.kind==='bookmarkFlatten')await replayBookmarkFlatten(ws,entry,true)
      else if(entry.kind==='dropTabs'){
        const undone=[]
        try{for(const e of [...entry.entries].reverse()){if(e.kind==='deleteBookmark')await undoFolderDeletion(ws,e);else await undoEdit(id,ws,e);undone.push(e)}}
        catch(err){if(undone.length){entry.entries.splice(entry.entries.length-undone.length);delete entry.replayArgs;redoLog.push(...undone);while(redoLog.length>30)redoLog.shift();await save();await captureAfterAction(id);notifyRegistry()}throw err}
      }
      else if(entry.kind==='close') result=await undoClose(id,ws,entry)
      else await undoEdit(id,ws,entry)
      await save();await captureAfterAction(id)
    }
    undoLog.splice(undoLog.indexOf(entry),1);redoLog.push(entry);if(redoLog.length>30)redoLog.shift();await save();notifyRegistry();return result
  }
  async function redoBookmarkGroup(ws,e){
    trees.delete(ws.id);const {nodes}=await treeFor(ws),plan=e.redoGroup
    if(!plan)throw Error('Original grouping positions are unavailable.')
    const added=new Set(e.added.map(n=>n.id)),moved=new Set(e.moves.map(n=>n.id))
    for(const a of e.added){const n=await getNode(a.id);if(!n||n.title!==a.title||n.url!==a.url||n.parentId!==(added.has(a.parentId)?a.parentId:plan.trashId))throw Error('Recovered bookmarks changed; redo refused.');if(!n.url&&(await api.bookmarks.getChildren(n.id)).some(c=>!added.has(c.id)))throw Error('Recovered folder contains new items; redo refused.')}
    for(const m of e.moves){const n=nodes.get(m.id);if(!n||n.parentId!==m.previous.parentId)throw Error('Bookmark location changed; redo refused.')}
    for(const pos of plan.positions)if(!nodes.has(pos.parentId)&&!added.has(pos.parentId)&&!moved.has(pos.parentId))throw Error('Original destination missing.')
    const rollback=[]
    try{
      // Parents created by the original group already exist in recovery. Restore
      // them before their moved children, then establish the final sibling order.
      for(const p of plan.positions.filter(p=>added.has(p.id))){const n=await getNode(p.id);rollback.push(()=>api.bookmarks.move(n.id,{parentId:n.parentId,index:n.index}));await api.bookmarks.move(n.id,{parentId:p.parentId})}
      for(const p of plan.positions.filter(p=>moved.has(p.id))){const n=await getNode(p.id);rollback.push(()=>api.bookmarks.move(n.id,{parentId:n.parentId,index:n.index}));await api.bookmarks.move(n.id,{parentId:p.parentId})}
      for(const p of [...plan.positions].sort((a,b)=>a.index-b.index)){const n=await getNode(p.id);if(n.index!==p.index){rollback.push(()=>api.bookmarks.move(n.id,{parentId:n.parentId,index:n.index}));await api.bookmarks.move(n.id,{parentId:p.parentId,index:p.index})}}
      if(e.epoch===treeEpoch)for(const change of e.bindingChanges??[]){const t=await api.tabs.get(change.tabId).catch(()=>null);if(!t||current(t.windowId)?.id!==ws.id)continue;if(!equal(await bindingOf(t.id),change.prior))throw Error('Tab bookmark changed; redo refused.');await setBinding(t.id,change.next,rollback)}
      for(const p of plan.positions){const n=await getNode(p.id);if(n?.parentId!==p.parentId||(Number.isInteger(p.index)&&n.index!==p.index))throw Error('Firefox did not restore the grouping.')}
    }catch(err){await rollbackChanges(rollback);trees.delete(ws.id);throw err}
    ws.bookmarksVisible=true;trees.delete(ws.id);pushUndo(e)
  }
  async function redoEntry(id,ws,e){
    if(e.kind==='bookmarkGroup')return redoBookmarkGroup(ws,e)
    if(e.kind==='bookmarkFlatten'){await replayBookmarkFlatten(ws,e,false);pushUndo(e);return}
    if(e.edit==='flattenTabs'){if(e.epoch!==treeEpoch)throw Error('This edit is no longer redoable.');await applyFlattenTabs(id,ws,e,false);pushUndo(e);return}
    if(e.kind==='bookmarkEdit'||e.kind==='bookmarkMove'){
      const inverse=e.kind==='bookmarkEdit'?{...e,previous:e.change,change:e.previous,...(Object.hasOwn(e,'previousAutoTitle')?{previousAutoTitle:e.nextAutoTitle,nextAutoTitle:e.previousAutoTitle}:{})}:{...e,previous:{parentId:e.afterParent,index:e.afterIndex},afterParent:e.previous.parentId,afterIndex:e.previous.index}
      await undoBookmarkChange(ws,inverse);pushUndo(e);return
    }
    if(e.kind==='deleteFolder'||e.kind==='deleteBookmark'){
      const n=(await treeFor(ws)).nodes.get(e.folderId);if(!n||n.parentId!==e.previous.parentId||e.redoTree&&!equal(portableTree(n),e.redoTree))throw Error('Restored bookmark changed; redo refused.')
      if(e.tabPosition){const tabs=await tabsFor(id,ws),t=tabs.find(t=>t.treeKey===e.tabPosition.treeKey||e.tabPosition.epoch===treeEpoch&&t.id===e.tabPosition.id);if(!t||t.bookmarkId!==e.folderId)throw Error('Restored tab changed; redo refused.');await removeLiveBookmark(ws,t,{placement:e.placement})}
      else await deleteFolder(id,ws,e.folderId,e.kind==='deleteBookmark')
      return
    }
    if(e.kind==='close'){
      const tabs=await tabsFor(id,ws),restored=e.records.map(r=>tabs.find(t=>t.treeKey===r.tab.treeKey));if(restored.some((t,i)=>!t||(t.url!==e.records[i].tab.url&&!(isBlank(t.url)&&isBlank(e.records[i].tab.url)))||t.cookieStoreId!==e.records[i].tab.cookieStoreId||t.protected&&!e.records[i].tab.protected))throw Error('Restored tabs changed; redo refused.')
      const ids=restored.map(t=>t.id);if(e.includeDescendants&&tabDescendants(tabs,ids).size!==ids.length)throw Error('New child tabs exist; redo refused.')
      await closeWithUndo(id,ws,ids,true,e.includeDescendants===true);return
    }
    if(e.kind==='transfer'){
      const source=registry.workspaces[e.source],dest=registry.workspaces[e.dest];if(!source||!dest||source.containerId!==e.sourceContainer||dest.containerId!==e.destContainer)throw Error('Workspace identities changed; redo refused.')
      const sid=await openWindowFor(source),did=await openWindowFor(dest);if(sid===null||did===null)throw Error('Reopen both workspaces before redoing this transfer.')
      const tabs=await tabsFor(sid,source),{nodes}=await treeFor(source)
      if(e.redoIds.some(tid=>!tabs.some(t=>t.id===tid&&t.cookieStoreId===source.containerId))||e.nodes.some(n=>nodes.get(n.id)?.parentId!==n.parentId))throw Error('Transferred items changed; redo refused.')
      const explicit=[...(e.bookmarkIds??[]),...(e.folderId?[e.folderId]:[]),...(e.bookmarkId?[e.bookmarkId]:[])],branch=explicit.length?bookmarkSelection(source,nodes,explicit).branch:null
      if(branch&&(branch.size!==e.branchIds.length||e.branchIds.some(bid=>!branch.has(bid))))throw Error('Folder contents changed; redo refused.')
      if(branch&&tabs.some(t=>branch.has(t.bookmarkId)&&!e.redoIds.includes(t.id)))throw Error('New live bookmark tabs exist; redo refused.')
      const redoIds=new Set(e.redoIds)
      if((branch||!e.autoRoute)&&tabDescendants(tabs.filter(t=>!t.bookmarkId||redoIds.has(t.id)),redoIds).size!==redoIds.size)throw Error('New child tabs exist; redo refused.')
      const map=await transaction('redo transfer',()=>transfer(sid,source,{workspaceId:dest.id,folderId:e.folderId,bookmarkId:e.bookmarkId,bookmarkIds:e.bookmarkIds,tabIds:e.redoIds},null,!!e.autoRoute,e.promoted),null,[source.id,dest.id]);remapHistory(dest.id,new Map(e.moved.map((tid,i)=>[tid,map.get(e.redoIds[i])])),e);return
    }
    if(e.kind==='dropTabs'){
      if(e.replayArgs){
        const tabs=await tabsFor(id,ws),{nodes}=await treeFor(ws)
        for(const sub of e.entries){if(sub.kind==='deleteBookmark'){
          const n=nodes.get(sub.folderId),t=sub.tabPosition?tabs.find(t=>t.treeKey===sub.tabPosition.treeKey||sub.tabPosition.epoch===treeEpoch&&t.id===sub.tabPosition.id):null
          if((sub.tabPosition?(!t||t.bookmarkId!==sub.folderId):tabs.some(t=>t.bookmarkId===sub.folderId))||!n||n.parentId!==sub.previous.parentId||sub.redoTree&&!equal(portableTree(n),sub.redoTree))throw Error('Restored selection changed; redo refused.')}
          else {const t=tabs.find(t=>t.id===sub.tabId);if(!t||t.parentId!==sub.before.parentId||t.folded!==sub.before.folded)throw Error('Tab tree changed; redo refused.')}}
        return dropToTabs(id,ws,e.replayArgs)
      }
      // Only a partially completed earlier undo can produce this fallback.
      // Keep the remaining redo actions individually if replay is interrupted.
      while(e.entries.length){await redoEntry(id,ws,e.entries[0]);e.entries.shift()}
      return
    }
    if(e.edit==='newTab'){if(e.parentId!=null&&!(await tabsFor(id,ws)).some(t=>t.id===e.parentId))throw Error('Original parent is closed.');const old=e.tabId;await command(id,'newTab',{parentId:e.parentId});const entry=undoLog.at(-1);remapHistory(ws.id,new Map([[old,entry.tabId]]),e);return}
    await undoEdit(id,ws,{...e,before:e.after,after:e.before,beforeIndex:e.afterIndex});pushUndo(e)
  }
  async function redoLast(id,ws){
    const entry=lastRedo(ws);if(!entry)throw Error('No Arcbery action to redo.')
    replayingRedo=true
    const prior=new Set(undoLog)
    try{await redoEntry(id,ws,entry);redoLog.splice(redoLog.indexOf(entry),1);await save();await captureAfterAction(id);notifyRegistry();return true}
    catch(err){if(entry.kind==='close'&&undoLog.some(e=>!prior.has(e))){redoLog.splice(redoLog.indexOf(entry),1);await save();await captureAfterAction(id);notifyRegistry()}throw err}
    finally{replayingRedo=false}
  }
  async function discardIfEligible(id, tabId, cutoff = Infinity) {
    try {
      const live = await api.tabs.get(tabId)
      if (live.windowId!==id || !canDiscard(live) || (cutoff!==Infinity && (!Number.isFinite(live.lastAccessed)||live.lastAccessed>cutoff))) return false
      traceEvent(id,tabId,'arcbery-discard');await api.tabs.discard(tabId)
      return !!(await api.tabs.get(tabId)).discarded
    } catch { return false }
  }
  async function unloadFolder(id,ws,folderId) {
    const {nodes}=await treeFor(ws),folder=nodes.get(folderId)
    if(!folder||folder.url||folder.type==='separator')throw Error('Choose a workspace folder.')
    const branch=flattenBookmarks(folder),tabs=await tabsFor(id,ws)
    const selected=tabDescendants(tabs,tabs.filter(t=>branch.has(t.bookmarkId)).map(t=>t.id))
    const result=await unloadTabIds(id,ws,selected)
    await captureAfterAction(id);return result
  }
  async function unloadTabIds(id,ws,selected) {
    const initial=await api.tabs.query({windowId:id}),active=initial.find(t=>t.active&&selected.has(t.id))
    // Firefox cannot discard its selected tab. For an explicit tab or folder unload,
    // switch to a tab outside the folder (or a blank) before discarding it.
    if(active&&canDiscard({...active,active:false})){
      const outside=initial.filter(t=>!selected.has(t.id)&&!t.discarded).sort((a,b)=>(b.lastAccessed??0)-(a.lastAccessed??0))[0]
      if(outside)await api.tabs.update(outside.id,{active:true})
      else await createTab({windowId:id,cookieStoreId:ws.containerId,active:true,index:await firstOrdinaryIndex(id)})
    }
    let unloaded=0,alreadyUnloaded=0;const reasons={}
    for(const tid of selected){
      const t=await api.tabs.get(tid).catch(()=>null)
      if(!t||t.windowId!==id)continue
      if(t.discarded){alreadyUnloaded++;continue}
      if(await discardIfEligible(id,tid)){unloaded++;continue}
      const live=await api.tabs.get(tid).catch(()=>null);if(!live||live.windowId!==id)continue
      if(live.discarded){unloaded++;continue}
      const reason=live.autoDiscardable===false?'protected':live.active?'active':live.pinned?'native pinned':live.audible||Object.values(live.sharingState??{}).some(Boolean)?'media or sharing':inSplitView(live)?'split view':live.status==='loading'||live.pendingUrl&&live.pendingUrl!==live.url?'loading':!canAutoReopen(live.url)?'browser page':live.attention?'needs attention':'Firefox refused'
      reasons[reason]=(reasons[reason]??0)+1
    }
    return {unloaded,alreadyUnloaded,remaining:Object.values(reasons).reduce((a,b)=>a+b,0),reasons}
  }
  // Explicit tab selections close only the requested tabs, promoting surviving children.
  // Resolve only explicitly selected live tabs. Never expand folder selections
  // or substitute the active tab for an explicit bookmark-only selection.
  async function selectedTabAction(id,ws,arg){
    if(arg.workspaceId!=null&&arg.workspaceId!==ws.id)throw Error('Workspace selection changed. Select items again.')
    let branchIds=null
    if(arg.action==='unload'&&arg.includeDescendants===true){
      if(!Number.isInteger(arg.tabId))throw Error('Choose a tab tree to unload.')
      const plan=flattenTabBranch(await tabsFor(id,ws),arg.tabId,ws.bookmarksVisible)
      if(!plan||plan.branch[0].bookmarkId)throw Error('Choose an unpinned tab with child tabs.')
      branchIds=plan.branch.map(t=>t.id)
    }
    const all=await api.tabs.query({windowId:id}),byId=new Map(all.map(t=>[t.id,t]))
    const requested=branchIds??(Array.isArray(arg.tabIds)?[...new Set(arg.tabIds)]:[arg.tabId??all.find(t=>t.active)?.id].filter(Number.isInteger))
    if(requested.some(tid=>!byId.has(tid)))throw Error('Tab selection changed. Select items again.')
    const targets=requested.map(tid=>byId.get(tid))
    if(!targets.length)return {affected:0}
    const action=arg.action
    if(action==='unload'){
      const result=await unloadTabIds(id,ws,new Set(requested))
      await captureAfterAction(id)
      return result
    }
    if(action==='reload'||action==='hardReload'){
      const results=await Promise.allSettled(targets.map(t=>api.tabs.reload(t.id,{bypassCache:action==='hardReload'})))
      const failed=results.filter(r=>r.status==='rejected').length
      if(failed)throw Error(`Reloaded ${targets.length-failed} of ${targets.length} selected tabs; Firefox refused ${failed}.`)
      return {affected:targets.length}
    }
    if(action!=='mute'&&action!=='protect')throw Error('Unknown selected-tab action.')
    const property=action==='mute'?'muted':'autoDiscardable'
    const read=t=>action==='mute'?!!t.mutedInfo?.muted:t.autoDiscardable===false
    const value=typeof arg.value==='boolean'?arg.value:targets.some(t=>!read(t))
    const changes=[]
    try{
      for(const t of targets){
        const live=await api.tabs.get(t.id)
        if(live.windowId!==id)throw Error('Tab selection changed. Select items again.')
        const before=read(live);if(before===value)continue
        await api.tabs.update(t.id,{[property]:action==='mute'?value:!value})
        changes.push({tabId:t.id,before,after:value})
      }
    }finally{
      if(changes.length)rememberEdit(ws,{edit:'tabProperties',property,before:changes.map(({tabId,before})=>({tabId,value:before})),after:changes.map(({tabId,after})=>({tabId,value:after}))})
    }
    return {affected:targets.length}
  }
  // Folder selections are non-destructive: discard their live descendants,
  // excluding tabs already covered by the explicit close operation.
  async function closeSelection(id,ws,arg) {
    if(arg.workspaceId!==ws.id)throw Error('Workspace selection changed. Select items again.')
    const tabs=await tabsFor(id,ws),requested=[...new Set(arg.tabIds??[])],bookmarkIds=[...new Set(arg.bookmarkIds??[])]
    if(requested.some(tid=>!tabs.some(t=>t.id===tid)))throw Error('Tab selection changed. Select items again.')
    const {nodes}=await treeFor(ws),folderBookmarks=new Set()
    for(const bid of bookmarkIds){
      const node=nodes.get(bid)
      if(!node||bid===ws.folderId||node.type==='separator')throw Error('Bookmark selection changed. Select items again.')
      if(!node.url)for(const key of flattenBookmarks(node).keys())folderBookmarks.add(key)
    }
    const closing=new Set(requested)
    const unloading=tabDescendants(tabs,tabs.filter(t=>folderBookmarks.has(t.bookmarkId)).map(t=>t.id))
    for(const tid of closing)unloading.delete(tid)
    if(requested.length)await closeWithUndo(id,ws,requested,arg.confirmed===true)
    const result=unloading.size?await unloadTabIds(id,ws,unloading):{unloaded:0,alreadyUnloaded:0,remaining:0,reasons:{}}
    await save();await captureAfterAction(id)
    return {closed:closing.size,...result}
  }
  async function suspendWorkspace(id) {
    for (const tab of await api.tabs.query({windowId:id})) if(canDiscard(tab)) await discardIfEligible(id,tab.id)
  }
  async function unloadIdle(now=Date.now(),background=false) {
    if(safeMode() || registry.automaticUnloadingPaused)return
    let loaded=0; const eligible=[]
    // Global soft cap: protected and otherwise ineligible tabs consume the
    // budget but are never evicted. The cap may be exceeded when necessary.
    for(const [id,workspaceId] of windows) {
      if(background&&userWaiting())return
      const ws=registry.workspaces[workspaceId], minutes=ws?.unloadMinutes??0
      const tabs=await api.tabs.query({windowId:id}).catch(()=>[])
      for(const t of tabs) {
        if(background&&userWaiting())return
        if(t.discarded)continue
        loaded++
        if(!canDiscard(t))continue
        const last=Number.isFinite(t.lastAccessed)?t.lastAccessed:now
        if(minutes && last<=now-minutes*60000 && await discardIfEligible(id,t.id,now-minutes*60000)) {loaded--;continue}
        eligible.push({id,tabId:t.id,last})
      }
    }
    const cap=loadedBudget()
    if(!cap)return
    for(const t of eligible.sort((a,b)=>a.last-b.last)) {
      if(loaded<=cap||background&&userWaiting())break
      if(await discardIfEligible(t.id,t.tabId))loaded--
    }
  }
  async function mruTabs(id) {
    const tabs=await api.tabs.query({windowId:id}), order=recent.get(id)??[], rank=new Map(order.map((t,i)=>[t,i]))
    return tabs.sort((a,b)=>Number(b.active)-Number(a.active) ||
      (rank.get(a.id)??Infinity)-(rank.get(b.id)??Infinity) || (b.lastAccessed??0)-(a.lastAccessed??0))
  }
  async function maybeRoute(tabId) {
    if(!routeCandidates.has(tabId)) return
    if(safeMode()){routeCandidates.delete(tabId);return}
    const tab = await api.tabs.get(tabId).catch(()=>null)
    if(!tab) {routeCandidates.delete(tabId);return}
    // Do not transfer tabs while navigation is still in progress.
    if(tab.status==='loading')return
    const host = domainOf(tab.url)
    if(!host) {if(!isBlank(tab.url)) routeCandidates.delete(tabId);return}
    routeCandidates.delete(tabId)
    const ws = current(tab.windowId)
    if(!ws || ws.fresh || tab.pinned || inSplitView(tab) || tab.cookieStoreId!==ws.containerId) return
    // Exact host wins, then the most specific configured parent domain. Scope
    // routing to the current cookie store; never silently cross login identities.
    const rules = (registry.domainRoutes??[]).filter(r=>(host===r.domain || host.endsWith('.'+r.domain)) && r.containerId===ws.containerId && registry.workspaces[r.workspaceId]?.containerId===ws.containerId).sort((a,b)=>b.domain.length-a.domain.length)
    const target = rules[0]?.workspaceId
    if(target && target!==ws.id && !await bindingOf(tab.id)){traceEvent(tab.windowId,tab.id,'arcbery-route');await transfer(tab.windowId,ws,{workspaceId:target,tabIds:[tab.id]},null,true)}
  }
  async function exportBackup(scope=null,prepared=null) {
    for(const id of windows.keys()) if(!scope||scope.includes(current(id)?.id)){
      if(prepared&&!prepared.has(id))throw staleObservation
      await capture(id,prepared?.get(id))
    }
    const identities = (await api.contextualIdentities.query({})).map(i=>({id:i.cookieStoreId,name:i.name,color:i.color,icon:i.icon}))
    const workspaces=[]
    for(const ws of Object.values(registry.workspaces)) {
      if(scope&&!scope.includes(ws.id))continue
      const {root,nodes}=await treeFor(ws)
      const tabs=(ws.snapshot??[]).filter(t=>!emptyUrl(t.url)||t.pendingUrl&&!emptyUrl(t.pendingUrl)).map(({treeKey,...t})=>({...t,url:emptyUrl(t.url)&&t.pendingUrl?t.pendingUrl:t.url,bookmarkId:nodes.has(t.bookmarkId)?t.bookmarkId:null}))
      for(const cid of [ws.containerId,...tabs.map(t=>t.cookieStoreId)].filter(Boolean)) {
        if(cid!==DEFAULT_CONTAINER&&!identities.some(i=>i.id===cid))identities.push({id:cid,name:'Missing identity '+cid,color:'blue',icon:'fingerprint'})
      }
      const ids=new Set(tabs.map(t=>t.id));for(const t of tabs)if(!ids.has(t.parentId))t.parentId=null
      const pageTitles=bookmarkPageTitles(nodes)
      workspaces.push({id:ws.id,name:ws.name,containerId:ws.containerId,status:ws.status,...(Object.keys(pageTitles).length?{bookmarkPageTitles:pageTitles}:{}),bookmarksVisible:!!ws.bookmarksVisible,expanded:(ws.expanded??[]).filter(bid=>nodes.get(bid)&&!nodes.get(bid).url&&nodes.get(bid).type!=='separator'),unloadMinutes:ws.unloadMinutes??0,folderColors:Object.fromEntries(Object.entries(registry.folderColors??{}).filter(([id])=>nodes.get(id)&&!nodes.get(id).url&&nodes.get(id).type!=='separator')),tabs,root:portableTree(root)})
    }
    const trash=registry.deletedFoldersId&&await getNode(registry.deletedFoldersId)
    return {text:await sealBackup({format:BACKUP_FORMAT,version:1,createdAt:new Date().toISOString(),identities,workspaces,routes:(registry.domainRoutes??[]).filter(r=>!scope||scope.includes(r.workspaceId)),...(!scope&&trash?{trash:portableTree((await api.bookmarks.getSubTree(trash.id))[0])}:{})})}
  }
  let scheduledBackupRunning=false
  async function prepareBackup(kind,force,now,prepared=null) {
    if(!api.downloads?.download)return null
    const settings=registry.autoBackup??={enabled:true}
    if(settings.enabled===false&&!force&&kind==='scheduled')return null
    if(!force&&kind==='scheduled'&&settings.lastDaily&&dayNumber(settings.lastDaily)===dayNumber(now))return null
    const {text}=await exportBackup(null,prepared), data=JSON.parse(text)
    if(!data.workspaces.length)return null
    delete data.createdAt;delete data.integrity
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(data))))).map(x=>x.toString(16).padStart(2,'0')).join('')
    if(!force&&kind==='scheduled'&&settings.digest===digest&&settings.lastWeekly&&weekNumber(settings.lastWeekly)===weekNumber(now))return null
    const namespace=registry.backupNamespace??=crypto.randomUUID()
    const paths=backupPaths(namespace,now,kind,settings.checkpointSequence??0);await save()
    return {kind,text,paths,now,digest,weekly:!settings.lastWeekly||weekNumber(settings.lastWeekly)!==weekNumber(now)}
  }
  async function writePreparedBackup(plan) {
    if(plan.kind==='before-change')await writeBackup(api,plan.paths.checkpoint,plan.text)
    else {await writeBackup(api,plan.paths.daily,plan.text);if(plan.weekly)await writeBackup(api,plan.paths.weekly,plan.text)}
  }
  async function finishBackup(plan,err) {
    const settings=registry.autoBackup??={enabled:true}
    if(err)settings.error=String(err.message??err)
    else {
      if(plan.kind==='before-change')settings.checkpointSequence=(settings.checkpointSequence??0)+1
      else {settings.lastDaily=plan.now;settings.digest=plan.digest;if(plan.weekly)settings.lastWeekly=plan.now}
      delete settings.error
    }
    await save();notifyRegistry()
  }
  async function automaticBackup(kind='scheduled',force=false,now=Date.now()) {
    if(kind==='scheduled'&&scheduledBackupRunning)throw Error('A scheduled backup is already running.')
    try {
      const plan=await prepareBackup(kind,force,now);if(!plan)return false
      await writePreparedBackup(plan);await finishBackup(plan);return true
    }catch(err){await finishBackup(null,err);throw err}
  }
  async function runScheduledBackup() {
    if(scheduledBackupRunning)return
    scheduledBackupRunning=true
    try {
      // Snapshot under the single writer, but never wait on downloads while
      // holding it. New tabs and sidebar commands remain responsive.
      let plan
      for(;;){
        const now=Date.now(),settings=registry.autoBackup
        if(settings?.enabled===false||settings?.lastDaily&&dayNumber(settings.lastDaily)===dayNumber(now))return
        const prepared=new Map(await Promise.all([...windows.keys()].map(async id=>{try{return [id,await observeMetadata(id)]}catch(err){if(current(id))throw err;return [id,new Map()]}})))
        try{plan=await enqueue(()=>prepareBackup('scheduled',false,now,prepared),MAINTENANCE);break}catch(err){if(err!==staleObservation)throw err}
      }
      if(!plan)return
      await writePreparedBackup(plan);await enqueue(()=>finishBackup(plan),MAINTENANCE)
    }catch(err){await enqueue(()=>finishBackup(null,err),MAINTENANCE).catch(warn)}
    finally{scheduledBackupRunning=false}
  }
  async function importBackup(input,record=null) {
    // Fully validate before mutation. Always merge as new closed workspaces,
    // never overwrite existing folders, tabs, identities or cookies.
    const backup=await verifyBackup(input), createdRoots=[], createdIds=[], idMap=new Map([[DEFAULT_CONTAINER,DEFAULT_CONTAINER]]), workspaceMap=new Map()
    const rootId=await rootFolder()
    const names=new Set(Object.values(registry.workspaces).map(w=>w.name))
    const used=new Set(backup.workspaces.flatMap(w=>[w.containerId,...w.tabs.map(t=>t.cookieStoreId)]))
    const previousRoutes=registry.domainRoutes??[]
    const previousTrash=registry.deletedFoldersId
    const createdIdentities=[];const previousFolderColors={...registry.folderColors},previousAutoTitles={...registry.autoBookmarkTitles}
    const colors=new Set(['blue','turquoise','green','yellow','orange','red','pink','purple','toolbar']), icons=new Set(['fingerprint','briefcase','dollar','cart','circle','gift','vacation','food','fruit','pet','tree','chill','fence'])
    const copyChildren=async (node,parent,map)=>{
      for(const child of node.children??[]) {
        const n=await createNativeBookmark({parentId:parent,...(child.type==='separator'?{type:'separator'}:{title:child.title,...(child.url?{url:child.url}:{})})},{restoreLegacy:true})
        map.set(child.id,n.id);if(child.children)await copyChildren(child,n.id,map)
      }
    }
    try {
      for(const i of backup.identities.filter(i=>used.has(i.id))) {
        const identity=await api.contextualIdentities.create({name:i.name,color:colors.has(i.color)?i.color:'blue',icon:icons.has(i.icon)?i.icon:'fingerprint'})
        idMap.set(i.id,identity.cookieStoreId);createdIdentities.push(identity.cookieStoreId)
        if(record){record.createdIdentities=[...createdIdentities];await persistTransactions()}
      }
      for(const w of backup.workspaces) {
        let name=w.name,n=1;while(names.has(name))name=`${w.name} (${++n})`;names.add(name)
        const id=uuid(),folder=await createNativeBookmark({parentId:rootId,title:name});createdRoots.push(folder.id)
        if(record){record.createdRoots=[...createdRoots];await persistTransactions()}
        const map=new Map([[w.root.id,folder.id]]);await copyChildren(w.root,folder.id,map)
        const importedRoot=(await api.bookmarks.getSubTree(folder.id))[0]
        verifyImportedTree(w.root,importedRoot,map,true,`workspace ${createdIds.length+1}, root`)
        const importedNodes=flattenBookmarks(importedRoot)
        for(const [oldId,title] of Object.entries(w.bookmarkPageTitles??{})){const n=importedNodes.get(map.get(oldId));if(n?.url)setAutoTitle(n,title)}
        const ws={id,name,containerId:idMap.get(w.containerId),folderId:folder.id,status:w.status==='archived'?'archived':'closed',fresh:false,bookmarksVisible:!!w.bookmarksVisible,expanded:(w.expanded??[]).map(x=>map.get(x)).filter(Boolean),unloadMinutes:[0,15,30,60,120].includes(w.unloadMinutes)?w.unloadMinutes:0,snapshot:w.tabs.map(t=>({id:t.id,index:Number.isInteger(t.index)?t.index:0,title:t.title??'',...(typeof t.customTitle==='string'&&t.customTitle?{customTitle:t.customTitle}:{}),url:t.url,active:!!t.active,pinned:!!t.pinned,protected:!!t.protected,muted:!!t.muted,discarded:!!t.discarded,folded:!!t.folded,parentId:Number.isInteger(t.parentId)?t.parentId:null,cookieStoreId:idMap.get(t.cookieStoreId??w.containerId),bookmarkId:map.get(t.bookmarkId)??null})),updated:Date.now()}
        registry.workspaces[id]=ws;createdIds.push(id);workspaceMap.set(w.id,id)
        for(const [oldId,color] of Object.entries(w.folderColors??{})){if(map.has(oldId))(registry.folderColors??={})[map.get(oldId)]=color}
        // Publish only fully verified workspaces; a crash cannot expose a partial tree as complete.
        await save();if(record){record.completedWorkspaces=createdIds.length;await persistTransactions()}
      }
      if(backup.trash?.children?.length) {
        const trash=await recoveryFolder();const imported=await createNativeBookmark({parentId:trash.id,title:'Imported recovery items'});createdRoots.push(imported.id)
        const map=new Map([[backup.trash.id,imported.id]]);await copyChildren(backup.trash,imported.id,map);verifyImportedTree(backup.trash,(await api.bookmarks.getSubTree(imported.id))[0],map,true,'recovery root')
      }
      // Do not override existing domain routing rules.
      registry.domainRoutes=[...previousRoutes]
      for(const r of backup.routes??[]) {
        const cid=idMap.get(r.containerId),wid=workspaceMap.get(r.workspaceId)
        if(!wid||!cid||registry.workspaces[wid].containerId!==cid||registry.domainRoutes.some(x=>x.domain===r.domain&&x.containerId===cid))continue
        registry.domainRoutes.push({domain:r.domain,containerId:cid,workspaceId:wid})
      }
      await save();notifyRegistry();return {count:createdIds.length}
    } catch(err) {
      for(const id of createdIds)forgetWorkspace(registry.workspaces[id])
      registry.domainRoutes=previousRoutes;registry.folderColors=previousFolderColors;registry.autoBookmarkTitles=previousAutoTitles
      for(const id of createdRoots.reverse())await api.bookmarks.removeTree(id).catch(warn)
      // Remove only identities created by this import, never existing ones.
      if(api.contextualIdentities.remove)for(const cid of createdIdentities)await api.contextualIdentities.remove(cid).catch(warn)
      if(!previousTrash&&registry.deletedFoldersId){const t=registry.deletedFoldersId;try{if(!(await api.bookmarks.getChildren(t)).length){await api.bookmarks.remove(t);delete registry.deletedFoldersId}}catch{}}
      await save();throw err
    }
  }
  async function scopedSearch(id,ws,text) {
    const query=String(text??'').trim().toLowerCase();if(!query)return []
    const {nodes}=await treeFor(ws),tabs=await tabsFor(id,ws),results=[]
    const paths=new Map(), visit=(n,path)=>{paths.set(n.id,path);for(const c of n.children??[])visit(c,n.id===ws.folderId?path:[...path,n.title??''])};visit(nodes.get(ws.folderId),[])
    const terms=query.split(/\s+/),match=(title,url,path)=>terms.every(q=>`${title??''} ${url??''} ${(path??[]).join(' / ')}`.toLowerCase().includes(q))
    const pageTitles=bookmarkPageTitles(nodes,tabs)
    for(const t of tabs){const path=paths.get(t.bookmarkId),title=pageTitles[t.bookmarkId]??nodes.get(t.bookmarkId)?.title??t.title;if(!emptyUrl(t.url)&&match(`${title} ${t.title}`,t.url,path))results.push({kind:'tab',id:t.id,title,url:t.url,path:path?.join(' / ')})}
    const attached=new Set(tabs.map(t=>t.bookmarkId)),openUrls=new Set(results.filter(r=>r.kind==='tab'&&tabs.some(t=>t.id===r.id&&matchesIdentity(t,ws.containerId))).map(t=>t.url))
    for(const b of nodes.values()){const path=paths.get(b.id),title=pageTitles[b.id]??b.title;if(b.url&&!attached.has(b.id)&&!openUrls.has(b.url)&&match(title,b.url,path))results.push({kind:'bookmark',id:b.id,title,url:b.url,path:path?.join(' / ')})}
    return results.slice(0,12)
  }
  // Transient, window-scoped state; never imported or persisted. Reset when
  // a window changes workspace. Shared with the sidebar's logical projection.
  const sidebarPeeks=new Map()
  function windowPeeks(id,ws){let entry=sidebarPeeks.get(id);if(entry?.workspaceId!==ws.id){entry={workspaceId:ws.id,folders:new Map()};sidebarPeeks.set(id,entry)}return entry.folders}
  function sidebarRows(id,ws,tabs,root){return projectSidebarRows(tabs.filter(t=>t.url!==setupUrl),root,{shelfVisible:ws.bookmarksVisible,expanded:ws.expanded,peekFolders:windowPeeks(id,ws)})}
  const pickerWorkspaces=ws=>Object.values(registry.workspaces).filter(w=>w.id!==ws.id).map(w=>({
    id:w.id,name:w.name,status:[...windows.values()].includes(w.id)?'open':w.status==='archived'?'archived':'closed',
    containerId:w.containerId,updated:w.updated,pendingUntitledName:!!w.pendingUntitledName
  }))
  async function state(id, knownTreeRevision, knownFaviconRevision, prepared=null) {
    const ws = current(id)
    if (!ws) return { unmanaged: true }
    const tabs=await tabsFor(id,ws,prepared)
    const [{root,nodes,revision},identities]=await Promise.all([treeFor(ws),api.contextualIdentities.query({})])
    const {snapshot,...workspace}=ws
    sidebarRows(id,ws,tabs,root)
    const iconRevision=`${ws.containerId}:${faviconRevision}`
    return { workspace, bookmarkPageTitles:bookmarkPageTitles(nodes,tabs), peekFolders:[...windowPeeks(id,ws)], ...(knownTreeRevision===revision?{}:{root}), treeRevision:revision, tabs, identities, identityMismatchCount:tabs.filter(t=>hasIdentityMismatchWarning(t,ws.containerId)).length, loadedBudget:loadedBudget(), automaticUnloadingPaused:!!registry.automaticUnloadingPaused, navigationSafeMode:safeMode(), navigationRecording:navigationTrace?.windowId===id, autoBackup:{enabled:true,...registry.autoBackup}, appearance:normalizeAppearance(registry.appearance), closeTabPolicy:closeTabPolicy(), folderColors:Object.fromEntries(Object.entries(registry.folderColors??{}).filter(([id])=>nodes.has(id))), transactions:transactions.filter(t=>t.phase!=='committed').map(({id,kind,startedAt,phase,error,input,createdRoots,completedWorkspaces})=>({id,kind,startedAt,phase,error,hasInput:!!input,createdRoots,completedWorkspaces})), faviconRevision:iconRevision, ...(knownTreeRevision===revision&&knownFaviconRevision===iconRevision?{}:{favicons:bookmarkIcons(ws,nodes)}), undoAvailable: !!lastUndo(ws), redoAvailable: !!lastRedo(ws), domainRoutes: registry.domainRoutes ?? [],
      workspaces:pickerWorkspaces(ws) }
  }
  // Profile settings have a separate, window-independent entry point, but
  // all writes still pass through the same serialized registry command queue.
  async function profileSettingsState(){
    const identities=await api.contextualIdentities.query({})
    return {
      appearance:normalizeAppearance(registry.appearance),
      closeTabPolicy:closeTabPolicy(),loadedBudget:loadedBudget(),
      automaticUnloadingPaused:!!registry.automaticUnloadingPaused,navigationSafeMode:safeMode(),
      autoBackup:{enabled:true,...registry.autoBackup},
      domainRoutes:structuredClone(registry.domainRoutes??[]),
      workspaces:Object.values(registry.workspaces).map(w=>({id:w.id,name:w.name,containerId:w.containerId,status:w.status})),
      identities:identities.map(i=>({cookieStoreId:i.cookieStoreId,name:i.name})),
      transactions:transactions.filter(t=>t.phase!=='committed').map(t=>({id:t.id,kind:t.kind,startedAt:t.startedAt,error:t.error,hasInput:!!t.input}))
    }
  }
  async function profileCommand(action,arg={},ws=null){
    const record=edit=>{if(ws)rememberEdit(ws,edit)}
    switch(action){
      case 'state': return profileSettingsState()
      case 'appearance': {
        const before=registry.appearance,after=normalizeAppearance(arg)
        registry.appearance=after;record({edit:'registrySetting',key:'appearance',before,after})
        break
      }
      case 'closeTabPolicy': {
        if(!['native','siblings','recent'].includes(arg.policy))throw Error('Invalid tab close behavior.')
        registry.closeTabPolicy=arg.policy;await save()
        for(const wid of windows.keys()){
          const workspace=current(wid);if(!workspace)continue
          if(closeTabPolicy()==='native')await syncCloseSuccessors(wid,workspace,[])
          else {const tree=await readNavigationTree(workspace);await syncCloseSuccessors(wid,workspace,await tabsFor(wid,workspace,null,true,tree))}
        }
        notifyRegistry();return true
      }
      case 'loadedBudget': {
        const cap=arg.cap
        if(!Number.isSafeInteger(cap)||cap<0||cap>500)throw Error('Invalid loaded-tab budget.')
        const before=registry.loadedBudget;registry.loadedBudget=cap;record({edit:'registrySetting',key:'loadedBudget',before,after:cap})
        await save();await unloadIdle();notifyRegistry();return true
      }
      case 'pauseAutomaticUnloading': {
        const before=registry.automaticUnloadingPaused,after=arg.paused===true
        registry.automaticUnloadingPaused=after;record({edit:'registrySetting',key:'automaticUnloadingPaused',before,after})
        break
      }
      case 'navigationSafeMode': {
        registry.navigationSafeMode=arg.enabled===true;if(safeMode())routeCandidates.clear();break
      }
      case 'autoBackupPolicy': {
        const before=registry.autoBackup?.enabled!==false
        registry.autoBackup={...(registry.autoBackup??{}),enabled:arg.enabled===true}
        record({edit:'autoBackupEnabled',before,after:registry.autoBackup.enabled});break
      }
      case 'autoBackupNow': return automaticBackup('scheduled',true)
      case 'exportBackup': return exportBackup()
      case 'verifyBackup': {const b=await verifyBackup(arg.text);return {count:b.workspaces.length,checksummed:!!b.integrity}}
      case 'importBackup': {await verifyBackup(arg.text);return transaction('import',record=>importBackup(arg.text,record),arg.text)}
      case 'transactionBackup': {
        const t=transactions.find(t=>t.id===arg.id);if(!t)throw Error('Recovery record not found.')
        const text=arg.input?t.input:t.backup;if(typeof text!=='string')throw Error('Recovery file not available.')
        return {text}
      }
      case 'dismissTransaction': {
        if(arg.confirmed!==true)throw Error('Confirm recovery record removal.')
        transactions=transactions.filter(t=>t.id!==arg.id);await persistTransactions();notifyRegistry();return true
      }
      case 'routeDomain': {
        const host=domainOf(String(arg.url??''))
        if(!host)throw Error('Only HTTP(S) domains can be routed.')
        const target=ws??registry.workspaces[arg.workspaceId]
        if(!target)throw Error('Choose an existing destination workspace.')
        const routes=registry.domainRoutes??[]
        registry.domainRoutes=routes.filter(r=>!(r.domain===host&&r.containerId===target.containerId&&(arg.remove!==true||r.workspaceId===target.id)))
        if(arg.remove!==true)registry.domainRoutes.push({domain:host,containerId:target.containerId,workspaceId:target.id})
        record({edit:'registrySetting',key:'domainRoutes',before:routes,after:structuredClone(registry.domainRoutes)});break
      }
      default: throw Error('Unknown profile settings action.')
    }
    await save();notifyRegistry();return true
  }
  // Selecting an existing native tab must not be serialized behind session
  // persistence, automatic unloading, or a slow earlier tabs.update response.
  // A later click invalidates any earlier request still awaiting validation.
  async function activateTab(id,ws,arg,fromWalker=false){
    if(!fromWalker)cancelVisibleNavigation(id)
    const ticket={dispatched:false};activationRequests.set(id,ticket)
    const latest=()=>activationRequests.get(id)===ticket
    const superseded=()=>({superseded:true})
    const requireTab=async()=>{
      if(current(id)!==ws||arg.workspaceId!=null&&arg.workspaceId!==ws.id)throw Error('Workspace has changed.')
      const tab=await api.tabs.get(arg.tabId)
      if(tab.windowId!==id||tab.incognito||current(id)!==ws)throw Error('Tab is in another workspace.')
      if(fromWalker&&tab.url===setupUrl)throw Error('The workspace setup page is not a navigable tab.')
      return tab
    }
    let tab=await requireTab()
    if(!latest())return superseded()
    if(arg.bookmarkId!=null){
      for(;;){
        const version=metadataVersion(tab.id),cached=navigationMetadata.get(tab.id),tree=trees.get(ws.id)
        // A complete, current observation is safe for this read-only action.
        // All Arcbery session writes invalidate its version before awaiting.
        // On a cache miss, validate the exact live binding outside the writer.
        const cachedBinding=cached?.version===version&&Object.hasOwn(cached,'binding')
        const binding=cachedBinding?cached.binding:await bindingOf(tab.id)
        if(!latest())return superseded()
        const nodes=tree?.nodes??flattenBookmarks((await api.bookmarks.getSubTree(ws.folderId))[0])
        if(!latest())return superseded()
        if(!cachedBinding||!tree)tab=await requireTab()
        if(!latest())return superseded()
        if(current(id)!==ws)throw Error('Workspace has changed.')
        if(version!==metadataVersion(tab.id)||tree&&trees.get(ws.id)!==tree)continue
        if(validBinding(ws,tab,binding,trees.get(ws.id)?.nodes??nodes)!==arg.bookmarkId)
          throw Error('This live bookmark has changed. Click its updated row to reopen it.')
        break
      }
    }
    if(!latest())return superseded()
    traceEvent(id,tab.id,'arcbery-activate')
    const before=nativeActiveTabs.get(id)
    ticket.dispatched=true
    const updated=await api.tabs.update(tab.id,{active:true})
    // Never let an earlier update response replace a more recent native
    // activation event. Some versions resolve update before onActivated.
    if(!fromWalker&&latest()&&updated?.active&&current(id)===ws&&nativeActiveTabs.get(id)===before)
      confirmObservedActivation(id,ws,tab.id)
    return latest()?true:superseded()
  }
  // An acknowledged update or a targeted native read can establish the
  // activation even when Firefox delays/omits onActivated. Paint it just as
  // the native event would, rather than leaving a stale active row or MRU.
  function confirmObservedActivation(id,ws,tabId){
    if(current(id)!==ws)return false
    const signal=nativeActiveTabs.get(id)
    if(signal?.workspaceId===ws.id&&signal.tabId===tabId)return true
    touch(id,tabId)
    nativeActiveTabs.set(id,{tabId,workspaceId:ws.id,sequence:++activeSequence})
    armActiveCloseSuccessor(id,ws,tabId)
    void api.runtime.sendMessage({workspaceActiveTab:true,windowId:id,workspaceId:ws.id,tabId}).catch(()=>{})
    void refresh(id,true).catch(warn)
    return true
  }
  function cancelVisibleNavigation(id){
    visibleNavigationEpochs.set(id,(visibleNavigationEpochs.get(id)??0)+1)
    visibleNavigationWaiters.get(id)?.resolve({superseded:true})
    visibleNavigationQueues.delete(id)
    // Queued steps from the earlier sequence check their epoch before
    // dispatching. A new sequence never waits on their abandoned reads.
  }
  function currentNavigationActive(id,ws,tabs){
    const signal=nativeActiveTabs.get(id)
    return signal?.workspaceId===ws.id&&tabs.some(t=>t.id===signal.tabId)?signal.tabId:tabs.find(t=>t.active)?.id
  }
  function deliverBranchSelection(id){
    const request=pendingBranchSelections.get(id),view=displayedNavigation.get(id)
    if(!request)return false
    if(request.workspaceId!==current(id)?.id||Date.now()>request.expires){pendingBranchSelections.delete(id);return false}
    if(view?.workspaceId!==request.workspaceId)return false
    try{
      view.port.postMessage({workspaceSelectBranchShortcut:true,workspaceId:request.workspaceId,tabId:request.tabId})
      pendingBranchSelections.delete(id);return true
    }catch{return false}
  }
  function queueBranchSelection(id,tabId){
    const ws=current(id)
    if(!ws)return false
    pendingBranchSelections.set(id,{workspaceId:ws.id,tabId,expires:Date.now()+10000})
    return deliverBranchSelection(id)
  }
  function deliverWorkspacePicker(id){
    const request=pendingWorkspacePickers.get(id),view=displayedNavigation.get(id)
    if(!request)return false
    if(request.workspaceId!==current(id)?.id||Date.now()>request.expires){pendingWorkspacePickers.delete(id);return false}
    if(view?.workspaceId!==request.workspaceId)return false
    try{
      view.port.postMessage({workspacePickerShortcut:true,workspaceId:request.workspaceId,mode:request.mode,activeTabId:request.tabId,allowSelection:request.allowSelection,...(request.source?{source:request.source}:{})})
      pendingWorkspacePickers.delete(id);return true
    }catch{return false}
  }
  function queueWorkspacePicker(id,mode,tabId,source=null){
    const ws=current(id)
    if(!ws)return false
    const existing=displayedNavigation.get(id)?.workspaceId===ws.id
    const request={workspaceId:ws.id,mode,tabId,allowSelection:existing,source,expires:Date.now()+10000}
    pendingWorkspacePickers.set(id,request)
    if(deliverWorkspacePicker(id))return true
    request.allowSelection=false
    return false
  }
  // Keyboard commands use a native browser-action panel, not a new OS
  // window. Temporarily attach the popup only to the originating window;
  // ordinary toolbar clicks continue to toggle the sidebar after dismissal.
  async function releaseToolbarPicker(session){
    const id=session.id
    if(toolbarPickers.get(id)!==session||session.closing)return
    session.closing=true;clearTimeout(session.timer)
    try{await api.browserAction.setPopup({windowId:id,popup:null})}
    catch(err){if(current(id))warn(err)}
    finally{if(toolbarPickers.get(id)===session)toolbarPickers.delete(id)}
  }
  function postPicker(session,message){
    try{session.port?.postMessage(message)}catch{}
  }
  function openSidebarPicker(id,mode,tabId,source=null){
    if(!queueWorkspacePicker(id,mode,tabId,source)){
      try{Promise.resolve(api.sidebarAction.open()).catch(warn)}catch(err){warn(err)}
    }
  }
  function openToolbarPicker(id,mode,tabId){
    const ws=current(id);if(!ws)return
    // A contextual sidebar picker already owns this window’s navigation.
    if(Number.isInteger(displayedNavigation.get(id)?.pickerId)||!api.browserAction?.openPopup||!api.browserAction?.setPopup){
      openSidebarPicker(id,mode,tabId);return
    }
    const existing=toolbarPickers.get(id)
    if(existing){if(!existing.closing)postPicker(existing,{focus:true});return}
    // Capture explicit logical selections before Firefox moves native focus.
    // Selection belongs to the sidebar even while its navigation port is
    // reconnecting. The window-scoped listener checks focus and ownership.
    const askSelection=activeTabId=>mode==='move'?api.runtime.sendMessage({
      workspacePickerSelection:true,windowId:id,workspaceId:ws.id,activeTabId,allowSelection:true
    }).catch(()=>undefined):null
    const selection=Number.isInteger(tabId)?askSelection(tabId):null
    const session={id,mode,workspaceId:ws.id,url:toolbarPickerUrl+'#'+(++toolbarPickerSequence),port:null,closing:false,busy:false}
    toolbarPickers.set(id,session)
    void trackObservation(async()=>{
      try{
        if(mode==='move'&&!Number.isInteger(tabId))tabId=(await api.tabs.query({windowId:id})).find(t=>t.active)?.id
        const reply=selection??askSelection(tabId)
        const captured=reply?await boundedRead(reply,new Error('Arcbery sidebar did not return its selection. Retry the shortcut.')).catch(err=>{
          void api.runtime.sendMessage({workspaceCommandResult:true,windowId:id,error:String(err.message??err)}).catch(()=>{})
          return {ignore:true}
        }):null
        if(captured?.ignore||mode==='move'&&!Number.isInteger(tabId)||current(id)!==ws||session.closing){
          if(toolbarPickers.get(id)===session&&!session.closing)toolbarPickers.delete(id);return
        }
        if(captured?.workspaceId&&captured.workspaceId!==ws.id)throw Error('The source workspace changed. Open the picker again.')
        session.arg=mode==='move'?(captured?.arg??workspaceTransferSelection(ws.snapshot??[],{tabIds:[tabId]})):{}
        session.selectionKey=captured?.selectionKey??null
        session.workspace={id:ws.id,containerId:ws.containerId}
        session.workspaces=pickerWorkspaces(ws)
        await api.browserAction.setPopup({windowId:id,popup:session.url})
        if(session.closing)return
        // No indefinite stale action on a failed launch or abandoned preload.
        session.timer=setTimeout(()=>{if(!session.port)void releaseToolbarPicker(session)},5000)
        session.timer.unref?.()
        await api.browserAction.openPopup({windowId:id})
      }catch(err){
        await releaseToolbarPicker(session)
        // E.g. older Firefox requires a user gesture or the toolbar is hidden.
        // Don't open a sidebar in a different window if focus changed.
        const focused=await api.windows.getLastFocused().catch(()=>null)
        if(focused?.id===id&&current(id)===ws)openSidebarPicker(id,mode,tabId,session.arg?{arg:session.arg}:null)
        else warn(err)
      }
    }).catch(warn)
  }
  function connectToolbarPicker(port){
    const session=[...toolbarPickers.values()].find(s=>s.url===port.sender?.url)
    if(!session||session.closing||session.port||!session.arg)return
    session.port=port;clearTimeout(session.timer)
    port.onDisconnect.addListener(()=>void releaseToolbarPicker(session))
    port.onMessage.addListener(message=>{
      if(session.closing||session.busy||session.done||message?.action!=='submit')return
      const move=session.mode==='move',choice=workspacePickerChoices(session.workspaces,'',{includeNew:move,currentId:session.workspaceId}).find(w=>w.id===message.workspaceId)
      if(!choice){postPicker(session,{result:{error:'Choose a workspace.'}});return}
      session.busy=true
      const target={sourceWorkspaceId:session.workspaceId,...(choice.id?{workspaceId:choice.id,expectedDestinationContainerId:choice.containerId}:{expectedDestinationContainerId:session.workspace.containerId})}
      void trackObservation(async()=>{
        try{
          const result=await requestCommand(session.id,move?'transfer':'switchWorkspace',move?{...session.arg,...target,stayInSource:message.stay===true}:target)
          session.done=true
          if(move)void api.runtime.sendMessage({workspaceCommandResult:true,windowId:session.id,workspaceId:session.workspaceId,selectionKey:session.selectionKey,pickerMoveResult:result}).catch(()=>{})
          postPicker(session,{result})
        }catch(err){postPicker(session,{result:{error:String(err.message??err)}})}
        finally{session.busy=false}
      }).catch(warn)
    })
    void api.contextualIdentities.query({}).then(identities=>{
      if(!session.closing)postPicker(session,{init:{mode:session.mode,workspace:session.workspace,workspaces:session.workspaces,identities}})
    }).catch(err=>postPicker(session,{error:String(err.message??err)}))
  }
  function stepWorkspacePicker(id,ws,direction){
    const session=toolbarPickers.get(id)
    if(session?.workspaceId===ws.id&&!session.closing){postPicker(session,{direction});return true}
    const view=displayedNavigation.get(id)
    if(view?.workspaceId!==ws.id||!Number.isInteger(view.pickerId))return false
    try{view.port.postMessage({workspacePickerStep:true,workspaceId:ws.id,pickerId:view.pickerId,direction});return true}catch{return false}
  }
  function connectNavigationSidebar(port){
    if(port.name==='arcbery-toolbar-picker'){connectToolbarPicker(port);return}
    if(port.name!=='arcbery-visible-navigation')return
    // runtime.onConnect is extension-local; additionally require our sidebar
    // document, not a content script or an arbitrary extension page.
    const url=port.sender?.url?.split(/[?#]/,1)[0]
    if(url!==api.runtime.getURL('sidebar.html')&&url!==api.runtime.getURL('sidebar/sidebar.html'))return
    let windowId=null
    const clear=()=>{if(windowId!==null&&displayedNavigation.get(windowId)?.port===port)displayedNavigation.delete(windowId)}
    port.onMessage.addListener(message=>{
      if(!Number.isInteger(message?.windowId)||windowId!==null&&windowId!==message.windowId)return
      windowId=message.windowId
      const ws=current(windowId)
      if(message.available===false){clear();return}
      if(!ws||message.workspaceId!==ws.id||!Array.isArray(message.tabIds)||
        !message.tabIds.every(tid=>Number.isInteger(tid)&&tid>=0))return
      displayedNavigation.set(windowId,{port,workspaceId:ws.id,tabIds:[...new Set(message.tabIds)],activeTabId:Number.isInteger(message.activeTabId)?message.activeTabId:null,pickerId:Number.isInteger(message.pickerId)?message.pickerId:null})
      deliverBranchSelection(windowId);deliverWorkspacePicker(windowId)
    })
    port.onDisconnect.addListener(clear)
  }
  // A targeted read can confirm the active row while a slow whole-window
  // query or session reconciliation is stalled. Undefined means IPC timed
  // out, null means the tab no longer exists or could not be read.
  const readNavigationTab=tid=>boundedRead(api.tabs.get(tid).catch(()=>null),new Error('Tab read timed out.'),150).catch(()=>undefined)
  function cachedNavigationOrder(id,ws,activeId){
    const root=trees.get(ws.id)?.root,tabs=ws.snapshot??[]
    if(!root||activeId==null||!tabs.some(t=>t.id===activeId))return null
    const {tabOrder}=projectSidebarRows(tabs.filter(t=>t.url!==setupUrl).map(t=>({...t,active:t.id===activeId})),root,
      {shelfVisible:ws.bookmarksVisible,expanded:ws.expanded,peekFolders:new Map(windowPeeks(id,ws))})
    return tabOrder.includes(activeId)?{tabOrder,activeId,source:'cached-projection'}:null
  }
  async function navigationOrder(id,ws,activeHint){
    const currentDisplay=()=>{const entry=displayedNavigation.get(id);return entry?.workspaceId===ws.id?entry:null}
    const displayed=currentDisplay()
    let rows=displayed?.tabIds
    const signalBefore=nativeActiveTabs.get(id)
    const signalId=signalBefore?.workspaceId===ws.id?signalBefore.tabId:null
    let verifiedActive=null, knownInactive=null
    // The shortcut callback's native tab is only a hint (queued keypresses
    // can carry the previous active tab). A fresh targeted read verifies it.
    // Never wait for a bulk query when the rendered logical order suffices.
    for(const tid of [...new Set([signalId,activeHint,displayed?.activeTabId])]){
      if(!Number.isInteger(tid))continue
      const actual=await readNavigationTab(tid)
      const signal=nativeActiveTabs.get(id)
      if(signal!==signalBefore&&signal?.workspaceId===ws.id){
        verifiedActive=signal.tabId;break
      }
      if(actual?.windowId===id&&actual.active&&!actual.incognito){
        verifiedActive=tid;confirmObservedActivation(id,ws,tid);break
      }
      if(tid===signalId){
        if(actual===undefined&&rows?.includes(tid)){verifiedActive=tid;break}
        knownInactive=tid
      }
    }
    rows=currentDisplay()?.tabIds
    if(rows?.includes(verifiedActive))return {tabOrder:rows,activeId:verifiedActive,source:'sidebar'}
    let native
    try{native=await boundedRead(api.tabs.query({windowId:id}),new Error('Firefox did not return the current tab list. Retry navigation.'))}
    catch(err){
      const latest=nativeActiveTabs.get(id),active=latest?.workspaceId===ws.id&&latest!==signalBefore?latest.tabId:verifiedActive
      const order=cachedNavigationOrder(id,ws,active);if(order)return order;throw err
    }
    const signal=nativeActiveTabs.get(id)
    let activeId=signal!==signalBefore&&signal?.workspaceId===ws.id?signal.tabId:verifiedActive??currentNavigationActive(id,ws,native)
    // If Firefox's event cache disagrees with a targeted native read, do not
    // keep navigating from the stale row merely because it is still alive.
    if(verifiedActive==null&&activeId===knownInactive){
      const reported=native.find(t=>t.active&&t.id!==knownInactive)?.id
      const actual=reported!=null?await readNavigationTab(reported):null
      activeId=actual?.windowId===id&&actual.active&&!actual.incognito?actual.id:undefined
      if(activeId==null){
        // Rare stale query flags: read live candidates in bounded batches.
        // The current window's actual active tab must win over old signals.
        const candidates=native.filter(t=>t.id!==knownInactive&&t.id!==reported),until=Date.now()+450
        for(let i=0;i<candidates.length&&activeId==null&&Date.now()<until;i+=16){
          if(nativeActiveTabs.get(id)!==signal){
            const newer=nativeActiveTabs.get(id)
            if(newer?.workspaceId===ws.id){activeId=newer.tabId;break}
          }
          const actuals=await Promise.all(candidates.slice(i,i+16).map(t=>readNavigationTab(t.id)))
          activeId=actuals.find(t=>t?.windowId===id&&t.active&&!t.incognito)?.id
        }
      }
      const newer=nativeActiveTabs.get(id)
      if(newer!==signal&&newer?.workspaceId===ws.id)activeId=newer.tabId
      if(activeId!=null)confirmObservedActivation(id,ws,activeId)
      else throw Error('Firefox did not identify the active tab. Retry navigation.')
    }
    const liveIds=new Set(native.filter(t=>!t.incognito&&t.url!==setupUrl).map(t=>t.id))
    rows=currentDisplay()?.tabIds
    if(rows){
      const tabOrder=rows.filter(tid=>liveIds.has(tid))
      if(tabOrder.includes(activeId))return {tabOrder,activeId,source:'sidebar'}
    }
    try{
      const tree=await boundedRead(readNavigationTree(ws),new Error('Firefox did not return the bookmark tree. Retry navigation.'))
      const tabs=await boundedRead(tabsFor(id,ws,null,true,tree),new Error('Firefox did not return the current tree tabs. Retry navigation.'))
      const latest=nativeActiveTabs.get(id)
      const confirmed=latest!==signal&&latest?.workspaceId===ws.id?latest.tabId:activeId
      if(confirmed!=null)for(const t of tabs)t.active=t.id===confirmed
      const {tabOrder}=sidebarRows(id,ws,tabs,tree.root)
      return {tabOrder,activeId:confirmed,source:'projection'}
    }catch(err){
      const latest=nativeActiveTabs.get(id),active=latest?.workspaceId===ws.id&&latest!==signal?latest.tabId:activeId
      const order=cachedNavigationOrder(id,ws,active);if(order)return order;throw err
    }
  }
  async function activateVisibleStep(id,ws,tabId){
    let resolve,finished=false,probeTimer
    const changed=new Promise(r=>resolve=r)
    const waiter={tabId,resolve}
    visibleNavigationWaiters.set(id,waiter)
    const pending=activateTab(id,ws,{tabId},true)
    const ticket=activationRequests.get(id),latest=()=>current(id)===ws&&activationRequests.get(id)===ticket
    waiter.ticket=ticket
    const observed=trackObservation(async()=>{
      try{
        const result=await pending
        if(result?.superseded||!latest())return {superseded:true}
        if(nativeActiveTabs.get(id)?.tabId===tabId)return true
        // A void/early API acknowledgement alone doesn't establish activation.
        // Leave confirmation to the native event or targeted probe below.
        return changed
      }catch(err){return latest()?{unavailable:true,error:err}:{superseded:true}}
    })
    // Do not wait for tabs.update to finish before checking active state.
    // Firefox may already have selected a discarded/loading tab even though
    // both the update reply and activation event are delayed.
    const probe=async()=>{
      if(finished||!latest())return
      const before=nativeActiveTabs.get(id),actual=await readNavigationTab(tabId)
      if(finished||!latest())return
      if(actual?.windowId===id&&actual.active&&!actual.incognito&&actual.url!==setupUrl&&nativeActiveTabs.get(id)===before){
        confirmObservedActivation(id,ws,tabId);traceEvent(id,tabId,'walker-probe-confirmed');resolve(true);return
      }
      probeTimer=setTimeout(probe,45)
    }
    probeTimer=setTimeout(probe,35)
    const timer=setTimeout(()=>resolve({unavailable:true,unconfirmed:true}),750)
    try{
      const result=await Promise.race([changed,observed])
      if(result?.unavailable){
        // Invalidate a not-yet-dispatched activation before trying another
        // row. Already-dispatched native mutations cannot be cancelled.
        if(activationRequests.get(id)===ticket)activationRequests.delete(id)
        traceEvent(id,tabId,result.unconfirmed?'walker-unconfirmed':'walker-refused')
      }
      if(result===true)traceEvent(id,tabId,'walker-confirmed')
      return result
    }finally{
      finished=true;clearTimeout(timer);clearTimeout(probeTimer);if(visibleNavigationWaiters.get(id)===waiter)visibleNavigationWaiters.delete(id)
    }
  }
  function requestVisibleNavigation(id,ws,action,activeHint=null){
    const epoch=visibleNavigationEpochs.get(id)??0
    const currentSequence=()=>current(id)===ws&&(visibleNavigationEpochs.get(id)??0)===epoch
    const previous=visibleNavigationQueues.get(id)??Promise.resolve()
    const task=previous.catch(()=>{}).then(async()=>{
      if(!currentSequence())return {superseded:true}
      const {tabOrder,activeId,source}=await navigationOrder(id,ws,activeHint)
      if(!currentSequence())return {superseded:true}
      const direction=action==='previousVisibleTab'?-1:1,index=tabOrder.indexOf(activeId)
      if(Number.isInteger(activeId))traceEvent(id,activeId,'walker-order',{direction,source,row:index+1,count:tabOrder.length})
      if(!tabOrder.length)return true
      // A stale/vanished row or a native refusal must not trap every
      // subsequent keypress at the same boundary. Try the next row in
      // exactly the requested direction, without repeatedly trying a row.
      const start=index<0?(direction<0?tabOrder.length: -1):index,deadline=Date.now()+1500
      let failed=false
      for(let step=1;step<=tabOrder.length;step++){
        if(!currentSequence())return {superseded:true}
        const next=tabOrder[(start+direction*step+tabOrder.length)%tabOrder.length]
        if(next===activeId)break
        traceEvent(id,next,'walker-target',{direction,source,row:tabOrder.indexOf(next)+1,count:tabOrder.length})
        const result=await activateVisibleStep(id,ws,next)
        if(result===true||result?.superseded)return result
        if(!result?.unavailable)break
        // Confirmation can arrive just after the bounded wait. Check once
        // before passing an actually selected tab, instead of double-stepping.
        if(result.unconfirmed||nativeActiveTabs.get(id)?.tabId===next){
          const actual=await readNavigationTab(next)
          if(!currentSequence())return {superseded:true}
          if(actual?.windowId===id&&actual.active&&!actual.incognito&&actual.url!==setupUrl){
            confirmObservedActivation(id,ws,next);traceEvent(id,next,'walker-confirmed');return true
          }
        }
        failed=true;traceEvent(id,next,'walker-skip',{direction,source,row:tabOrder.indexOf(next)+1,count:tabOrder.length})
        if(Date.now()>=deadline)break
        // A separate native activation may have superseded the failed step.
        // Don't override a deliberate switch to some other actual active tab.
        const signal=nativeActiveTabs.get(id)
        if(signal?.workspaceId===ws.id&&signal.tabId!==activeId&&signal.tabId!==next){
          const actual=await readNavigationTab(signal.tabId)
          if(actual?.windowId===id&&actual.active)return {superseded:true}
        }
      }
      if(failed)throw Error('Firefox could not activate another visible tab. Retry navigation.')
      return true
    })
    visibleNavigationQueues.set(id,task)
    const done=()=>{if(visibleNavigationQueues.get(id)===task)visibleNavigationQueues.delete(id)}
    task.then(done,done)
    // Independent of structural metadata and earlier native update replies.
    return trackObservation(()=>task)
  }
  async function command(id, action, arg = {}) {
    const ws = current(id)
    if (action === 'state') {
      if (!ws) { const win = await getWindow(id); if (isManagedWindow(win)) await initWindow(win, current(lastFocused)?.containerId, true) }
      return state(id,arg.knownTreeRevision,arg.knownFaviconRevision)
    }
    if (!ws) throw Error('Not a managed workspace window.')
    const tabInWindow = async tabId => {
      const tab = await api.tabs.get(tabId)
      if (tab.windowId !== id) throw Error('Tab is in another workspace.')
      return tab
    }
    switch (action) {
      case 'navigationTraceStart': {const result=await startNavigationTrace(id);notify(id);return result}
      case 'navigationTraceStop': {stopNavigationListeners();navigationTrace=null;notifyRegistry();return true}
      case 'navigationDiagnostics': return navigationReport(id)
      case 'navigationSafeMode': return profileCommand(action,arg,ws)
      case 'saveDiagnostics': {
        const report=saveDiagnostics.get(id)??{version:api.runtime.getManifest?.().version??'0.32.0',stage:'no-save-command'}
        const active=(await tabsFor(id,ws)).find(t=>t.active), nodes=(await treeFor(ws)).nodes
        const activeTab=active?{url:bookmarkUrlKind(active.url,setupUrl),nativePinned:!!active.pinned,attached:!!active.bookmarkId,savedUrl:bookmarkUrlKind(nodes.get(active.bookmarkId)?.url,setupUrl)}:null
        return {text:JSON.stringify({...report,activeTab},null,2)}
      }
      case 'exportBackup':
      case 'autoBackupPolicy':
      case 'autoBackupNow':
      case 'importBackup':
      case 'verifyBackup':
      case 'transactionBackup':
      case 'dismissTransaction':
      case 'appearance': return profileCommand(action,arg,ws)
      case 'folderColor': {const node=(await treeFor(ws)).nodes.get(arg.folderId);if(!node||node.url||node.type==='separator')throw Error('Choose a workspace folder.');const colors=registry.folderColors??={},before=colors[node.id];if(arg.color==='default')delete colors[node.id];else{if(!/^#[0-9a-f]{6}$/i.test(arg.color??''))throw Error('Invalid folder color.');colors[node.id]=arg.color}rememberEdit(ws,{edit:'folderColor',folderId:node.id,before,after:colors[node.id]});await save();notifyRegistry();return true}
      case 'unloadFolder': return unloadFolder(id,ws,arg.folderId)
      case 'closeTabPolicy': return profileCommand(action,arg,ws)
      case 'selectedTabAction': {const result=await selectedTabAction(id,ws,arg);await save();notify(id);return result}
      case 'closeSelection': return closeSelection(id,ws,arg)
      // With no explicit sidebar selection, retain native single-tab closure,
      // rather than closing a whole tree or using an old sidebar selection.
      case 'closeCurrentTab': {
        const tab=arg.tabId!=null?await tabInWindow(arg.tabId):(await api.tabs.query({windowId:id})).find(t=>t.active)
        if(tab&&!tab.pinned){
          if(managedClosePolicy()){
            const tree=await readNavigationTree(ws)
            await syncCloseSuccessors(id,ws,await tabsFor(id,ws,null,true,tree),[tab.id],tab.id)
          }
          await api.tabs.remove(tab.id)
        }
        return true
      }
      case 'saveBranch': return transaction('save branch',async()=>{await saveBranch(id,ws,arg);await save();await captureAfterAction(id);return true},null,[ws.id])
      case 'bulkImport': {const links=parseLinkImport(arg.text);return transaction('link import',async()=>{const result=await bulkImport(ws,arg.parentId,links);await save();notify(id);return result},null,[ws.id])}
      case 'search': return scopedSearch(id,ws,arg.text)
      case 'dismissRestoreNotice': delete ws.restoreNotice;break
      case 'rename': {
        const name = String(arg.name).trim(); if (!name) break
        const before=ws.name;if(name===before)break;await api.bookmarks.update(await folderFor(ws), { title: name }); ws.name = name;rememberEdit(ws,{edit:'workspaceName',before,after:name}); await setTitle(id, ws); notifyRegistry(); break
      }
      case 'container': {
        const old = await requireEmpty(id, ws)
        let cid = arg.containerId
        if (arg.name) cid = (await api.contextualIdentities.create({ name: String(arg.name).trim(), color: 'blue', icon: 'fingerprint' })).cookieStoreId
        if (!await identityExists(cid)) throw Error('Container not found.')
        const next = await createTab({ windowId: id, cookieStoreId: cid, active: true, ...(old.some(t => t.url === setupUrl) ? { url: setupUrl } : {}) })
        ws.containerId = cid; await save()
        const ids = old.filter(t => t.id !== next.id).map(t => t.id); if (ids.length) await api.tabs.remove(ids); break
      }
      case 'undo': return undoLast(id,ws)
      case 'redo': return redoLast(id,ws)
      case 'dismissUndo': { const entry=lastUndo(ws); if(entry)undoLog.splice(undoLog.indexOf(entry),1); await save(); notifyRegistry();return true }
      case 'protectTab': {
        const t=await tabInWindow(arg.tabId)
        const before=t.autoDiscardable===false,after=!!arg.protected;await api.tabs.update(t.id,{autoDiscardable:!after});if(before!==after)rememberEdit(ws,{edit:'protect',tabId:t.id,before,after});break
      }
      case 'muteTab': {
        const t=await tabInWindow(arg.tabId),before=!!t.mutedInfo?.muted;await api.tabs.update(t.id,{muted:!before});rememberEdit(ws,{edit:'mute',tabId:t.id,before,after:!before});break
      }
      case 'loadedBudget':
      case 'pauseAutomaticUnloading': return profileCommand(action,arg,ws)
      case 'suspend': await suspendWorkspace(id);break
      case 'previousVisibleTab':
      case 'nextVisibleTab': return requestVisibleNavigation(id,ws,action)
      case 'mru': {
        const tabs=await mruTabs(id);const next=tabs.find(t=>!t.active)
        if(next)await api.tabs.update(next.id,{active:true});break
      }
      case 'unloadPolicy': {
        const minutes=Number(arg.minutes)
        if(![0,15,30,60,120].includes(minutes)) throw Error('Invalid unload interval.')
        const before=ws.unloadMinutes;ws.unloadMinutes=minutes;rememberEdit(ws,{edit:'workspaceSetting',key:'unloadMinutes',before,after:minutes});break
      }
      case 'routeDomain': return profileCommand(action,arg,ws)
      case 'markdown': return copySelectionMarkdown(id,ws,arg)
      case 'resetBookmark': {
        const t=await tabInWindow(arg.tabId), {nodes}=await treeFor(ws)
        const bookmarkId=validBinding(ws,t,await bindingOf(t.id),nodes)
        const b=nodes.get(bookmarkId)
        if(!b?.url || !canAutoReopen(b.url)) throw Error('This bookmark cannot be reset by an extension.')
        if(t.url!==b.url) await api.tabs.update(t.id,{url:b.url})
        await api.tabs.update(t.id,{active:true});break
      }
      case 'changeIdentity': return transaction('identity change',async()=>{const before=ws.containerId;await replaceIdentity(id,ws,arg);if(before!==ws.containerId)registry.domainRoutes=(registry.domainRoutes??[]).filter(r=>r.workspaceId!==ws.id);await save();await captureAfterAction(id);notifyRegistry();return true},null,[ws.id])
      case 'transfer': {
        if(arg.sourceWorkspaceId!=null&&arg.sourceWorkspaceId!==ws.id)throw Error('The source workspace changed. Open the picker again.')
        const target=arg.workspaceId?registry.workspaces[arg.workspaceId]:ws
        if(arg.sourceWorkspaceId!=null&&(!target||arg.workspaceId&&(target.id===ws.id||target.pendingUntitledName)||arg.expectedDestinationContainerId!==target.containerId))throw Error('The destination workspace or identity changed. Select the workspace again.')
        return transaction('workspace transfer',async()=>{const moved=await transfer(id,ws,arg);return moved.focusWarning?{warning:moved.focusWarning}:true},null,[ws.id,arg.workspaceId])
      }
      case 'switchWorkspace': return switchWorkspace(id,ws,arg)
      case 'mergeWorkspace': {
        const source=registry.workspaces[arg.sourceId??ws.id],dest=registry.workspaces[arg.workspaceId]
        if(arg.confirmed!==true||!source||!dest||source.id===dest.id)throw Error('Confirm moving a workspace into a different workspace folder.')
        return transaction('merge workspace into folder',()=>mergeWorkspace(source,dest),null,[source.id,dest.id])
      }
      case 'initialize': await startBrowsing(id, ws, arg); notifyRegistry(); break
      case 'start': { if (ws.fresh) await startBrowsing(id, ws); break }
      case 'toggle': ws.bookmarksVisible = !ws.bookmarksVisible; await save(); notify(id); void refresh(id,!ws.bookmarksVisible).catch(warn); return true
      case 'dismissFolderPeek': {windowPeeks(id,ws).delete(arg.bookmarkId);notify(id);return true}
      case 'expand': {
        if (!(await treeFor(ws)).nodes.has(arg.bookmarkId)) throw Error('Folder is outside workspace.')
        windowPeeks(id,ws).delete(arg.bookmarkId)
        ws.expanded = ws.expanded.includes(arg.bookmarkId) ? ws.expanded.filter(x => x !== arg.bookmarkId) : [...ws.expanded, arg.bookmarkId]; break
      }
      case 'openBookmark': await openBookmark(id, ws, arg.bookmarkId); break
      case 'saveActiveTab': {
        if(arg.workspaceId!=null&&arg.workspaceId!==ws.id)throw Error('The selected workspace changed. Select the tab again.')
        trees.delete(ws.id)
        const tabs = await tabsFor(id, ws)
        const tab = arg.tabId == null ? tabs.find(t => t.active) : tabs.find(t => t.id === arg.tabId)
        if (!tab) throw Error('No tab to save in this workspace.')
        // Toggle shelf membership, not just native bookmark membership.
        // A temporary descendant already belongs to the shelf by ancestry;
        // move its live subtree to ordinary tabs without writing bookmarks.
        // Explicit save commands still persist the selected native branch.
        if (tab.bookmarkId) await removeLiveBookmark(ws, tab)
        else if (bookmarkAttachmentPath(tabs,{tabIds:[tab.id]}).length) await dropToTabs(id,ws,{tabIds:[tab.id],side:'before'})
        else return pinTabs(id,ws,{tabIds:[tab.id],source:'shortcut'})
        break
      }
      case 'pinSelection': {
        if(arg.workspaceId!==ws.id)throw Error('The selected workspace changed. Select the tabs again.')
        if(!Array.isArray(arg.tabIds)||!arg.tabIds.length)throw Error('Select unsaved tabs to pin.')
        // Use the existing atomic forest writer without forcing a named group.
        return pinTabs(id,ws,{tabIds:arg.tabIds,expectedTree:arg.expectedTree,source:'shortcut'})
      }
      case 'unpinSelection': return unpinSelection(id,ws,arg)
      case 'removeBookmark': {
        // A selected saved entry is a bookmark ID, not the browser's active
        // tab. Never try to open its URL just to remove it.
        if (arg.workspaceId !== ws.id) throw Error('The selected workspace changed. Select the bookmark again.')
        trees.delete(ws.id)
        const b=(await treeFor(ws)).nodes.get(arg.bookmarkId)
        if (!b?.url || b.type==='separator') throw Error('Select a saved bookmark in this workspace.')
        const attached=(await tabsFor(id,ws)).find(t=>t.bookmarkId===b.id)
        if(attached)await removeLiveBookmark(ws,attached)
        else await deleteFolder(id,ws,b.id,true)
        break
      }
      case 'removeLiveBookmark': {
        trees.delete(ws.id)
        const tab = (await tabsFor(id, ws)).find(t => t.id === arg.tabId)
        if (!tab?.bookmarkId) throw Error('Tab has no live bookmark in this workspace.')
        await removeLiveBookmark(ws, tab); break
      }
      case 'saveSelection': return pinTabs(id,ws,arg,{smart:true})
      case 'saveTab': return pinTabs(id,ws,{tabIds:[arg.tabId],parentId:arg.parentId})
      case 'saveTabs': return pinTabs(id,ws,arg)
      case 'groupTabs': return pinTabs(id,ws,arg)
      case 'flattenTabs': await flattenTabs(id,ws,arg.tabId);break
      case 'flattenFolder': await flattenFolder(ws,arg.folderId);break
      case 'deleteFolder': await deleteFolder(id, ws, arg.folderId); break
      case 'deleteBookmark': await deleteFolder(id,ws,arg.bookmarkId,true);break
      case 'editBookmark': await editBookmark(ws,arg);break
      case 'renameTab': {
        const tab=await tabInWindow(arg.tabId),{nodes}=await treeFor(ws)
        const bookmarkId=validBinding(ws,tab,await bindingOf(tab.id),nodes)
        if(bookmarkId){await editBookmark(ws,{bookmarkId,title:arg.title});break}
        const title=String(arg.title??'').trim();if(title.length>4096)throw Error('Title is too long.')
        const before=await readTabValue(tab.id,TITLE_KEY),after=title||undefined
        if(before===after)break
        if(after)await setTabValue(tab.id,TITLE_KEY,after);else await removeTabValue(tab.id,TITLE_KEY)
        rememberEdit(ws,{edit:'title',tabId:tab.id,before,after});break
      }
      case 'detach': {await tabInWindow(arg.tabId);const before=await bindingOf(arg.tabId);if(before){await removeTabValue(arg.tabId,TAB_KEY);rememberEdit(ws,{edit:'binding',tabId:arg.tabId,before})}break}
      case 'activate': return activateTab(id,ws,arg)
      case 'closeTabs': {
        const ids = [...new Set(arg.tabIds ?? [])]
        for (const tabId of ids) await tabInWindow(tabId)
        if(ids.length) await closeWithUndo(id,ws,ids,arg.confirmed===true,arg.includeDescendants===true); break
      }
      case 'closeTab': await tabInWindow(arg.tabId); await closeWithUndo(id,ws,[arg.tabId],arg.confirmed===true,arg.includeDescendants===true); break
      case 'newTab': {
        if (!await identityExists(ws.containerId)) throw Error('Container not found.')
        const conf = { windowId: id, cookieStoreId: ws.containerId, active: true }
        if (arg.parentId != null) { await tabInWindow(arg.parentId); conf.openerTabId = arg.parentId }
        else conf.index=await firstOrdinaryIndex(id)
        const tab = await createTab(conf)
        routeCandidates.add(tab.id)
        if (arg.parentId != null) await setTabValue(tab.id, TREE_KEY, { parentId: arg.parentId, folded: false })
        rememberEdit(ws,{edit:'newTab',tabId:tab.id,parentId:arg.parentId??null});ws.fresh = false; break
      }
      case 'foldTab': {
        const tab = (await tabsFor(id, ws)).find(t => t.id === arg.tabId)
        if (!tab) throw Error('Tab is not in this workspace.')
        const value = { parentId: tab.parentId, folded: !tab.folded }
        treeOverrides.get(id)?.delete(tab.id)
        await setTabValue(tab.id, TREE_KEY, value); break
      }
      case 'moveTab': {
        const tabs = await tabsFor(id, ws), byId = new Map(tabs.map(t => [t.id, t]))
        const tab = byId.get(arg.tabId), parent = byId.get(arg.parentId)
        if (!tab || tab.bookmarkId || (arg.parentId != null && !parent)) throw Error('Invalid tab move.')
        const seen = new Set([tab.id]); let ancestor = parent, inBookmarks=false
        while (ancestor) {
          if(ancestor.bookmarkId)inBookmarks=true
          if (seen.has(ancestor.id)) throw Error('Cannot move a tab into its own branch.')
          seen.add(ancestor.id); ancestor = byId.get(ancestor.parentId)
        }
        // A drop onto an unsaved child displayed inside the bookmark shelf
        // is a tree move, not a native bookmark save. Do not let this path
        // make a privileged page appear to have been pinned.
        if(inBookmarks){
          for(const tid of tabDescendants(tabs,[tab.id])){
            const child=byId.get(tid);if(child?.bookmarkId)continue
            const live=await tabInWindow(tid)
            if(bookmarkTarget(child,setupUrl).kind==='restricted'||bookmarkTarget(live,setupUrl).kind==='restricted'){
              saveDiagnostics.set(id,{version:api.runtime.getManifest?.().version??'0.32.0',source:'sidebar-drop',stage:'restricted-tree-move',queryUrl:bookmarkUrlKind(child.url,setupUrl),getUrl:bookmarkUrlKind(live.url,setupUrl)})
              throw Error('Cannot move this Firefox or non-web page into bookmarks. Only HTTP(S) pages can be saved.')
            }
          }
        }
        const value = { parentId: parent?.id ?? null, folded: tab.folded }
        await setTree(id,tab.id,value,[])
        if (parent) await api.tabs.update(tab.id, { openerTabId: parent.id }).catch(warn)
        rememberEdit(ws,{edit:'tree',tabId:tab.id,before:{parentId:tab.parentId,folded:tab.folded},after:value});break
      }
      case 'folder': {
        const { nodes } = await treeFor(ws), parent = nodes.get(arg.parentId ?? ws.folderId)
        if (!parent || parent.url || parent.type === 'separator') throw Error('Invalid folder.')
        const title = String(arg.name).trim(); if (!title) break
        const n=await createNativeBookmark({ parentId: parent.id, title });pushUndo({kind:'bookmarkGroup',source:ws.id,moves:[],added:[{id:n.id,parentId:parent.id,title:n.title,url:n.url}]});trees.delete(ws.id); ws.fresh = false; break
      }
      case 'dropToTabs': await dropToTabs(id,ws,arg);break
      case 'moveBookmark': await moveBookmark(ws,arg);break
      case 'reorderItem': {
        const moved=await reorderItem(id,ws,arg)
        if(moved){await save();await captureAfterAction(id)}
        return {moved}
      }
      case 'restore': await restore(id, ws, arg.workspaceId); break
      case 'archive': {
        const target = registry.workspaces[arg.workspaceId]
        if (target && await openWindowFor(target) === null && target.status!=='archived') {const before=target.status;target.status = 'archived';rememberEdit(ws,{edit:'archive',target:target.id,before,after:'archived'});notifyRegistry() }
        break
      }
      case 'deleteWorkspace': await deleteWorkspace(id, arg.workspaceId, arg.confirmed); return true
      case 'closeWorkspace': await rememberClosedWindow(id,ws); return true
      default: throw Error('Unknown workspace action.')
    }
    await save()
    if(['expand','rename','dismissRestoreNotice'].includes(action)){notify(id);return true}
    if(['renameTab','foldTab','newTab','mru'].includes(action)){notify(id);void refresh(id).catch(warn);return true}
    await captureAfterAction(id);return true
  }
  // Structural user commands still use the writer; existing-tab selection
  // has a separate read-only path so a loading tab cannot lock navigation.
  // Track it for idle()/tests without making the writer wait.
  function requestCommand(id,action,arg={}){
    const ws=current(id)
    if(action==='activate'&&ws){
      const task=activateTab(id,ws,arg)
      const result=trackObservation(()=>task);result.catch(warn);return result
    }
    if((action==='previousVisibleTab'||action==='nextVisibleTab')&&ws)return requestVisibleNavigation(id,ws,action)
    if(action==='mru'&&ws)return trackObservation(async()=>{
      const tabs=await mruTabs(id),next=tabs.find(t=>!t.active)
      return next?activateTab(id,ws,{tabId:next.id}):true
    })
    if(action==='selectedTabAction'&&ws&&['reload','hardReload'].includes(arg.action))
      return trackObservation(()=>selectedTabAction(id,ws,arg))
    if(action==='state'&&ws)return readAhead(id,prepared=>state(id,arg.knownTreeRevision,arg.knownFaviconRevision,prepared),VIEW)
    return enqueue(()=>command(id,action,arg))
  }
  const pendingRefresh = new Map()
  function refresh(id,collapse=false,changedTabId=null) {
    if(!current(id))return Promise.resolve()
    const pending=pendingRefresh.get(id)
    if(pending){pending.dirty=true;pending.collapse ||= collapse;if(changedTabId!=null)pending.changed.add(changedTabId);return pending.promise}
    const batch={dirty:true,collapse,changed:new Set(changedTabId==null?[]:[changedTabId]),promise:null};pendingRefresh.set(id,batch)
    batch.promise=trackObservation(async()=>{
      try{
        while(batch.dirty&&current(id)){
          batch.dirty=false
          const changed=batch.changed;batch.changed=new Set()
          await readAhead(id,async prepared=>{
            const ws=current(id);if(!ws)return
            const all=await capture(id,prepared)
            if(all&&batch.collapse){batch.collapse=false;await closeHidden(id,ws,all,true)}
            notify(id)
          },MAINTENANCE,changed)
        }
      }finally{pendingRefresh.delete(id)}
    });return batch.promise
  }
  // Structural native events retain FIFO ordering with user commands. They
  // may establish a tab's identity or workspace; their observation is deferred.
  function nativeTask(id,fn,priority=USER,changedTabId=null){return enqueue(async()=>{
    try{await fn()}finally{if(current(id))void refresh(id,false,changedTabId).catch(warn)}
  },priority)}
  function queueIdentityCheck(tab) {
    if(!identityCandidates.has(tab.id)||pendingIdentityChecks.has(tab.id))return
    pendingIdentityChecks.add(tab.id)
    void nativeTask(tab.windowId,async()=>{
      pendingIdentityChecks.delete(tab.id)
      const ws=current(tab.windowId);if(!ws){identityCandidates.delete(tab.id);return}
      const replacement=await correctNativeIdentity(tab.id,ws)
      if(replacement)await maybeRoute(replacement.id)
    }).catch(warn)
  }
  const pendingUpdates=new Map()
  function queueTabUpdate(tab,change){
    const existing=pendingUpdates.get(tab.id)
    if(existing){if(change.url!==undefined&&change.url!==existing.tab.url)delete existing.change.favIconUrl;Object.assign(existing.change,change);existing.tab=tab;existing.nonempty ||= !!change.url&&!emptyUrl(change.url);existing.completed ||= change.status==='complete';return}
    const update={tab,change:{...change},nonempty:!!change.url&&!emptyUrl(change.url),completed:change.status==='complete'}
    pendingUpdates.set(tab.id,update)
    void nativeTask(tab.windowId,async()=>{
      pendingUpdates.delete(tab.id)
      const {tab:latest,change}=update,ws=current(latest.windowId)
      if(!ws)return
      if(change.url&&liveIcons.get(latest.id)?.url!==change.url)liveIcons.delete(latest.id)
      if(change.favIconUrl)observeIcon(latest,change.favIconUrl)
      if(update.nonempty)ws.fresh=false
      else if(ws.fresh&&!ws.setupOffered&&((change.url&&change.url!==setupUrl)||(update.completed&&isBlank(latest.url))))await prepareNewWindow(latest.windowId,ws)
      if(change.url||update.completed)await maybeRoute(latest.id)
    },current(tab.windowId)?.fresh?USER:MAINTENANCE,tab.id).catch(warn)
  }
  function start() {
    const ready = enqueue(async () => {
      registry = (await api.storage.local.get(STORAGE_KEY))[STORAGE_KEY] ?? registry
      const journal=(await api.storage.local.get(journalKey))[journalKey];if(Array.isArray(journal)){transactions=journal.filter(t=>t.phase!=='committed').map(t=>({...t,phase:'interrupted'}));await persistTransactions()}
      // Absent values use the new 150-tab default; keep explicit user limits.
      const cache=(await api.storage.local.get(faviconStorageKey))[faviconStorageKey]
      if(Array.isArray(cache))for(const [key,value] of cache.slice(-1000))if(typeof key==='string'&&inlineIcon(value))faviconCache.set(key,value)
      undoLog.push(...(registry.recoveryLog??[]).filter(durableUndo).slice(-30))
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
      cancelVisibleNavigation(id);visibleNavigationQueues.delete(id)
      // Retain the bumped epoch until queued jobs have seen cancellation.
      const toolbarPicker=toolbarPickers.get(id);if(toolbarPicker)void releaseToolbarPicker(toolbarPicker);
      activationRequests.delete(id);displayedNavigation.delete(id);pendingBranchSelections.delete(id);pendingWorkspacePickers.delete(id);nativeActiveTabs.delete(id);closeSuccessors.delete(id);const ws = current(id); if(navigationTrace?.windowId===id){stopNavigationListeners();navigationTrace=null} windows.delete(id); treeOverrides.delete(id); tabRevisions.delete(id); recent.delete(id); saveDiagnostics.delete(id); sidebarPeeks.delete(id)
      for(const [tid,candidate] of identityCandidates)if(candidate.windowId===id){identityCandidates.delete(tid);pendingIdentityChecks.delete(tid)}
      if (ws) {
        ws.status = [...windows.values()].includes(ws.id) ? 'open' : 'closed'
        try { await cleanupEmptyClosed(ws); await commitRetainedName(ws) } catch (err) { warn(err) }
        await save(); notifyRegistry()
      }
    }).catch(warn) })
    api.tabs.onCreated.addListener(tab => {
      const existing = !!current(tab.windowId)
      if(tab.incognito)return
      traceEvent(tab.windowId,tab.id,'tab-created',traceFields(tab))
      tabsChanged(tab.windowId)
      void trackObservation(async()=>{
        const owner=await enqueue(()=>{
          const internal=internalTabs.delete(tab.id),ws=current(tab.windowId)
          if(internal||!ws)return null
          if(existing&&!ws.fresh&&Number.isInteger(tab.openerTabId)&&tab.cookieStoreId===ws.containerId&&
            !(registry.domainRoutes??[]).some(r=>r.containerId===ws.containerId&&r.workspaceId!==ws.id&&registry.workspaces[r.workspaceId]?.containerId===ws.containerId))return null
          return ws
        })
        if(!owner){if(current(tab.windowId))void refresh(tab.windowId).catch(warn);return}
        // A native restore/duplicate may carry session data. Do not assume
        // an unknown tab is fresh, but never wait for that read in the writer.
        let observed=await observeTabMetadata(tab.id)
        let restored=!!observed.identity&&observed.identity.nativeId!==tab.id
        while(observed.version!==metadataVersion(tab.id)){
          if(!await api.tabs.get(tab.id).catch(()=>null)||current(tab.windowId)!==owner)return
          observed=await observeTabMetadata(tab.id)
          restored ||= !!observed.identity&&observed.identity.nativeId!==tab.id
        }
        await nativeTask(tab.windowId,async()=>{
          const ws=current(tab.windowId),live=await api.tabs.get(tab.id).catch(()=>null)
          if(ws!==owner||!live||live.windowId!==tab.windowId)return
          const metadata=cachedMetadata(tab.id)
          if(!completeMetadata(metadata))return
          // A background observation may already have assigned a stable ID
          // to this newly created native tab. Only a copied ID is a restore.
          restored ||= !!metadata.identity&&metadata.identity.nativeId!==tab.id
          const replacement=await handleNewTab(live,ws,restored)
          if(existing&&!restored&&!live.pinned){
            const candidate=replacement?.id??live.id
            if(!safeMode()&&!current(tab.windowId)?.fresh)await placeNativeRootFirst(replacement??live)
            routeCandidates.add(candidate);await maybeRoute(candidate)
          }
        })
      }).catch(err=>{if(err!==staleObservation)warn(err)})
    })
    api.tabs.onActivated.addListener(({ windowId,tabId }) => {
      touch(windowId,tabId);traceEvent(windowId,tabId,'tab-activated')
      const ws=current(windowId)
      if(ws){nativeActiveTabs.set(windowId,{tabId,workspaceId:ws.id,sequence:++activeSequence});armActiveCloseSuccessor(windowId,ws,tabId)}
      const waiter=visibleNavigationWaiters.get(windowId)
      if(waiter?.tabId===tabId&&waiter.ticket?.dispatched)waiter.resolve(true)
      // The sidebar need not wait for a full tree observation to show the
      // native active tab. Structural projection still follows via refresh.
      if(ws)void api.runtime.sendMessage({workspaceActiveTab:true,windowId,workspaceId:ws.id,tabId}).catch(()=>{})
      void refresh(windowId,true).catch(warn)
    })
    api.tabs.onUpdated.addListener((_, change, tab) => {
      if(tab.incognito)return
      if(change.url!==undefined||change.pendingUrl!==undefined||change.status!==undefined||change.splitViewId!==undefined)queueIdentityCheck(tab)
      if (change.url !== undefined || change.pendingUrl !== undefined || change.title !== undefined || change.pinned !== undefined || change.openerTabId !== undefined || change.discarded !== undefined || change.favIconUrl !== undefined || change.splitViewId !== undefined || change.audible !== undefined || change.mutedInfo !== undefined || change.autoDiscardable !== undefined || change.status !== undefined) {
        if (change.url !== undefined || change.pendingUrl !== undefined || change.pinned !== undefined) tabsChanged(tab.windowId)
        if(!tab.incognito&&(change.url!==undefined||change.pendingUrl!==undefined||change.status!==undefined||change.discarded!==undefined))traceEvent(tab.windowId,tab.id,'tab-updated',traceFields(tab))
        // Title/loading/audio-only events need no individual writer job. Batch
        // their observation, and coalesce URL/favicon/route work per tab.
        if(change.url!==undefined||change.favIconUrl!==undefined||change.status==='complete'&&(routeCandidates.has(tab.id)||current(tab.windowId)?.fresh))queueTabUpdate(tab,change)
        else void refresh(tab.windowId,false,tab.id).catch(warn)
      }
    })
    api.tabs.onRemoved.addListener((tabId, info) => { traceEvent(info.windowId,tabId,'tab-removed');if(nativeActiveTabs.get(info.windowId)?.tabId===tabId)nativeActiveTabs.delete(info.windowId);routeCandidates.delete(tabId);internalTabs.delete(tabId);identityCandidates.delete(tabId);pendingIdentityChecks.delete(tabId);liveIcons.delete(tabId);metadataVersions.delete(tabId);navigationMetadata.delete(tabId);pendingTabMetadata.delete(tabId);if(recent.has(info.windowId))recent.set(info.windowId,recent.get(info.windowId).filter(t=>t!==tabId)); if (!info.isWindowClosing) { tabsChanged(info.windowId); void refresh(info.windowId).catch(warn) } })
    api.tabs.onMoved.addListener((_, info) => { void refresh(info.windowId).catch(warn) })
    api.tabs.onAttached.addListener((_, info) => { tabsChanged(info.newWindowId); void refresh(info.newWindowId).catch(warn) })
    api.tabs.onDetached.addListener((tabId, info) => { if(nativeActiveTabs.get(info.oldWindowId)?.tabId===tabId)nativeActiveTabs.delete(info.oldWindowId);identityCandidates.delete(tabId); tabsChanged(info.oldWindowId); void refresh(info.oldWindowId).catch(warn) })
    api.bookmarks.onChanged.addListener((id,change)=>{
      if(!registry.autoBookmarkTitles?.[id]||change?.title===undefined&&change?.url===undefined)return
      void enqueue(async()=>{
        const record=registry.autoBookmarkTitles?.[id];if(!record)return
        const n=await getNode(id)
        if(!autoTitleRecord(n)){restoreAutoTitle(id,null);await save();notifyRegistry()}
      },MAINTENANCE).catch(warn)
    })
    api.bookmarks.onRemoved.addListener(id=>{
      if(!registry.autoBookmarkTitles?.[id])return
      void enqueue(async()=>{
        if(registry.autoBookmarkTitles?.[id]&&!await getNode(id)){restoreAutoTitle(id,null);await save()}
      },MAINTENANCE).catch(warn)
    })
    let bookmarkNotifyTimer
    for (const event of [api.bookmarks.onCreated, api.bookmarks.onRemoved, api.bookmarks.onMoved, api.bookmarks.onChanged]) {
      event.addListener(() => {trees.clear();clearTimeout(bookmarkNotifyTimer);bookmarkNotifyTimer=setTimeout(()=>{for(const id of windows.keys()){notify(id);if(managedClosePolicy())void refresh(id).catch(warn)}},80)})
    }
    if(api.alarms && api.tabs.discard) {
      api.alarms.onAlarm.addListener(alarm=>{if(alarm.name==='arcbery-idle-unload')void enqueue(()=>unloadIdle(Date.now(),true),MAINTENANCE).catch(warn)})
      api.alarms.create('arcbery-idle-unload',{periodInMinutes:1})
      if(api.downloads?.download){api.alarms.onAlarm.addListener(alarm=>{if(alarm.name==='arcbery-auto-backup')void runScheduledBackup().catch(warn)});api.alarms.create('arcbery-auto-backup',{delayInMinutes:1,periodInMinutes:60})}
    }
    installWorkspaceLinkMenu(ready)
    api.runtime.onConnect?.addListener(connectNavigationSidebar)
    api.runtime.onMessage.addListener((msg,sender) => {
      if(msg?.profileCommand===1){
        // Only the dedicated extension page may use the windowless interface.
        if(sender?.url?.split(/[?#]/,1)[0]!==settingsUrl)return undefined
        return enqueue(()=>profileCommand(msg.action,msg.arg)).catch(err=>({error:String(err.message??err)}))
      }
      if (msg?.workspaceCommand !== 1 || !Number.isInteger(msg.windowId)) return undefined
      return requestCommand(msg.windowId,msg.workspaceAction,msg.arg).catch(err => ({ error: String(err.message ?? err) }))
    })
    if(api.omnibox) {
      const esc=s=>String(s??'').replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]))
      api.omnibox.setDefaultSuggestion({description:'Search tabs and bookmarks in this workspace'})
      const focused=async()=>{const win=await api.windows.getLastFocused();return isManagedWindow(win)&&current(win.id)?win.id:null}
      const token=(ws,r)=>`arcbery:${encodeURIComponent(ws.id)}:${r.kind}:${encodeURIComponent(r.id)}`
      api.omnibox.onInputChanged.addListener((text,suggest)=>{void enqueue(async()=>{
        const id=await focused();if(id===null){suggest([]);return}
        const ws=current(id),results=await scopedSearch(id,ws,text)
        suggest(results.map(r=>({content:token(ws,r),description:esc(r.title||r.url)+' — '+esc(r.path?r.path+' / '+r.url:r.url)})))
      },VIEW).catch(warn)})
      api.omnibox.onInputEntered.addListener(text=>{void enqueue(async()=>{
        const id=await focused();if(id===null)return
        const ws=current(id),parts=text.split(':');let r
        if(parts.length===4&&parts[0]==='arcbery'&&decodeURIComponent(parts[1])===ws.id){r={kind:parts[2],id:decodeURIComponent(parts[3])}}
        else r=(await scopedSearch(id,ws,text))[0]
        if(r?.kind==='tab')await command(id,'activate',{tabId:Number(r.id)})
        else if(r?.kind==='bookmark')await command(id,'openBookmark',{bookmarkId:String(r.id)})
      }).catch(warn)})
    }
    api.commands.onCommand.addListener((name, tab) => {
      if (!['workspace_toggle_bookmarks','workspace_save_active_tab','workspace_close_selection','workspace_close_workspace','workspace_undo','workspace_redo','workspace_new_tab','workspace_mru','workspace_previous_visible_tab','workspace_next_visible_tab','workspace_move_item_up','workspace_move_item_down','workspace_move_to_workspace','workspace_switch_workspace','workspace_select_tab_branch','workspace_reload_selection','workspace_hard_reload_selection','workspace_unload_selection','workspace_mute_selection','workspace_protect_selection'].includes(name)) return
      if (tab?.incognito) return
      if(name==='workspace_move_to_workspace'||name==='workspace_switch_workspace'){
        const mode=name==='workspace_move_to_workspace'?'move':'switch'
        if(Number.isInteger(tab?.windowId))openToolbarPicker(tab.windowId,mode,tab.id)
        else void api.windows.getLastFocused().then(win=>{if(isManagedWindow(win))openToolbarPicker(win.id,mode,tab?.id)}).catch(warn)
        return
      }
      if(name==='workspace_select_tab_branch'){
        // Opening a closed sidebar requires the native keyboard user gesture.
        // Deliver immediately to an existing sidebar, or when its port is
        // initialized; no polling or persisted selections.
        const open=()=>{try{Promise.resolve(api.sidebarAction.open()).catch(warn)}catch(err){warn(err)}}
        if(Number.isInteger(tab?.windowId)){
          if(current(tab.windowId)&&!queueBranchSelection(tab.windowId,tab.id))open()
        }else{
          open()
          void api.windows.getLastFocused().then(win=>{if(isManagedWindow(win))queueBranchSelection(win.id,tab?.id)}).catch(warn)
        }
        return
      }
      // The global keyboard walker has its own ordered, nonblocking queue.
      // Do not serialize it behind background metadata or native updates.
      if(name==='workspace_previous_visible_tab'||name==='workspace_next_visible_tab'){
        const action=name==='workspace_previous_visible_tab'?'previousVisibleTab':'nextVisibleTab'
        const dispatch=id=>{
          const ws=current(id);if(!ws)return
          if(stepWorkspacePicker(id,ws,action==='previousVisibleTab'?-1:1))return
          if(Number.isInteger(tab?.id))traceEvent(id,tab.id,'walker-key',{direction:action==='previousVisibleTab'?-1:1})
          void requestVisibleNavigation(id,ws,action,tab?.id).then(
            ()=>api.runtime.sendMessage({workspaceCommandResult:true,windowId:id,error:''}).catch(()=>{}),
            err=>{warn(err);return api.runtime.sendMessage({workspaceCommandResult:true,windowId:id,error:String(err.message??err)}).catch(()=>{})})
        }
        if(Number.isInteger(tab?.windowId))dispatch(tab.windowId)
        else void api.windows.getLastFocused().then(win=>{if(isManagedWindow(win))dispatch(win.id)}).catch(warn)
        return
      }
      // Ask the existing sidebar for its selection without changing focus.
      // Ordinary selections require sidebar focus. A branch selected using
      // the global shortcut may also claim the exact same active native tab.
      const tabAction=({workspace_reload_selection:'reload',workspace_hard_reload_selection:'hardReload',workspace_unload_selection:'unload',workspace_mute_selection:'mute',workspace_protect_selection:'protect'})[name]
      const reorderDirection=name==='workspace_move_item_up'?-1:name==='workspace_move_item_down'?1:0
      const selectionMessage = reorderDirection?'workspaceReorderShortcut':tabAction?'workspaceTabActionShortcut':name==='workspace_save_active_tab'?'workspaceBookmarkShortcut':name==='workspace_close_selection'?'workspaceCloseShortcut':null
      const selection = selectionMessage && Number.isInteger(tab?.windowId)&&Number.isInteger(tab?.id)
        ? api.runtime.sendMessage({[selectionMessage]:true,windowId:tab.windowId,activeTabId:tab.id}).catch(()=>undefined)
        : null
      // Do not open/focus the sidebar during a bookmark toggle: that could
      // make a stale sidebar selection override a webpage-focused shortcut.
      // The separate sidebar and shelf commands remain available.
      try { if(name==='workspace_toggle_bookmarks')Promise.resolve(api.sidebarAction.open()).catch(warn) } catch (err) { warn(err) }
      void trackObservation(async () => {
        // Firefox supplies the tab active at keypress; use its window rather than
        // a later focused window, with a fallback for older browser versions.
        const win = Number.isInteger(tab?.windowId) ? await getWindow(tab.windowId) : await api.windows.getLastFocused()
        if (!isManagedWindow(win) || !current(win.id)) return
        try {
          const activeTabId=tab?.id??(selectionMessage?(await api.tabs.query({windowId:win.id})).find(t=>t.active)?.id:undefined)
          const selectionReply=selection??(selectionMessage?api.runtime.sendMessage({[selectionMessage]:true,windowId:win.id,activeTabId}).catch(()=>undefined):null)
          const target=selectionReply?await boundedRead(selectionReply,new Error('Arcbery sidebar did not return its selection. Retry the shortcut.')):undefined
          if(target?.ignore)return
          if(reorderDirection){
            await requestCommand(win.id,'reorderItem',{...(target?.workspaceId?target:{tabId:tab?.id}),direction:reorderDirection})
            void api.runtime.sendMessage({workspaceCommandResult:true,windowId:win.id,error:''}).catch(()=>{})
            return
          }
          if(tabAction){
            const workspaceId=current(win.id)?.id
            const result=await requestCommand(win.id,'selectedTabAction',{...(target?.workspaceId?target:{tabId:tab?.id}),action:tabAction})
            void api.runtime.sendMessage({workspaceCommandResult:true,windowId:win.id,error:'',...(tabAction==='unload'?{unloadResult:result,workspaceId}:{})}).catch(()=>{})
            return
          }
          if(name==='workspace_close_workspace'){
            // Same saved-window closure as the workspace header menu. No
            // sidebar focus or selection is required.
            await requestCommand(win.id,'closeWorkspace')
            return
          }
          if(name==='workspace_close_selection'){
            const result=target?.workspaceId?await requestCommand(win.id,'closeSelection',target):await requestCommand(win.id,'closeCurrentTab',{tabId:tab?.id})
            void api.runtime.sendMessage({workspaceCommandResult:true,windowId:win.id,error:'',...(target?.workspaceId?{closeResult:result,selectionKey:target.selectionKey,workspaceId:target.workspaceId}:{})}).catch(()=>{})
            return
          }
          if(name==='workspace_save_active_tab'&&Array.isArray(target?.bookmarkIds)){
            const result=await requestCommand(win.id,'unpinSelection',target)
            void api.runtime.sendMessage({workspaceCommandResult:true,windowId:win.id,error:'',unpinResult:result,selectionKey:target.selectionKey,workspaceId:target.workspaceId}).catch(()=>{})
            return
          }
          if(name==='workspace_save_active_tab'&&Array.isArray(target?.tabIds)){
            const result=await requestCommand(win.id,'pinSelection',target)
            void api.runtime.sendMessage({workspaceCommandResult:true,windowId:win.id,error:'',pinResult:result,selectionKey:target.selectionKey,workspaceId:target.workspaceId}).catch(()=>{})
            return
          }
          if(target?.bookmarkId)await requestCommand(win.id,'removeBookmark',{workspaceId:target.workspaceId,bookmarkId:target.bookmarkId})
          else if(name==='workspace_save_active_tab'&&target?.workspaceId){
            // Explicit single-row selection must never fall back to a different
            // active tab if the workspace changed before the command ran.
            if(!Number.isInteger(target.tabId))throw Error('Select a tab or saved page again.')
            await requestCommand(win.id,'saveActiveTab',{workspaceId:target.workspaceId,tabId:target.tabId})
          }else await requestCommand(win.id, name === 'workspace_save_active_tab' ? 'saveActiveTab' : name==='workspace_undo'?'undo':name==='workspace_redo'?'redo':name==='workspace_new_tab'?'newTab':name==='workspace_mru'?'mru':'toggle', { tabId:tab?.id })
          void api.runtime.sendMessage({ workspaceCommandResult: true, windowId: win.id, error: '' }).catch(() => {})
        } catch (err) {
          void api.runtime.sendMessage({ workspaceCommandResult: true, windowId: win.id, error: String(err.message ?? err) }).catch(() => {})
          warn(err)
        }
      }).catch(warn)
    })
    return ready
  }
  return { start, unloadIdle: (now) => enqueue(()=>unloadIdle(now)), command: requestCommand, idle }
}
