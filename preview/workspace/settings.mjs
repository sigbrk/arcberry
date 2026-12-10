import { appearanceDefaults, normalizeAppearance, folderColors, displayFolderColor, DEFAULT_CONTAINER } from './core.mjs'

const el=id=>document.getElementById(id),controls=el('controls'),notice=el('notice'),error=el('error')
let state=null, busy=false, refreshing=false, refreshPending=false, refreshTimer, imported=null
const msg=async(action,arg={})=>{
  const response=await browser.runtime.sendMessage({profileCommand:1,action,arg})
  if(response?.error)throw Error(response.error)
  if(response===undefined)throw Error('Arcbery settings are unavailable. Reload the extension and reopen Preferences.')
  return response
}
const create=(tag,text,cls)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node}
const button=(label,onClick)=>{const b=create('button',label);b.type='button';b.addEventListener('click',onClick);return b}
function fail(err){error.textContent=String(err?.message??err);error.hidden=false}
function options(select,entries,value){
  select.replaceChildren(...entries.map(([v,label])=>{const o=create('option',label);o.value=String(v);return o}))
  select.value=String(value)
}
const px=(min,max)=>Array.from({length:max-min+1},(_,i)=>[min+i,(min+i)+' px'])
const identityName=id=>id===DEFAULT_CONTAINER?'Default container':state.identities.find(i=>i.cookieStoreId===id)?.name??id
const workspaceLabel=w=>w.name+' · '+identityName(w.containerId)+(w.status==='archived'?' (archived)':'')
function render(){
  const a=state.appearance
  options(el('fontSize'),px(12,22),a.fontSize)
  options(el('rowHeight'),px(Math.max(28,a.fontSize+12),52),a.rowHeight)
  options(el('rowSpacing'),px(0,8),a.rowSpacing)
  options(el('indent'),px(10,30),a.indent)
  const color=displayFolderColor(a.folderColor),colors=folderColors.map(([label,value])=>[value,label])
  if(!colors.some(([v])=>v===color))colors.push([color,'Custom ('+color+')'])
  options(el('folderColor'),colors,color)
  el('treeLines').checked=a.treeLines
  el('showHeader').checked=a.showHeader
  el('closeTabPolicy').value=state.closeTabPolicy
  el('loadedBudget').value=String(state.loadedBudget)
  el('automaticUnloadingPaused').checked=state.automaticUnloadingPaused
  el('navigationSafeMode').checked=state.navigationSafeMode
  el('autoBackupEnabled').checked=state.autoBackup.enabled!==false
  const backup=state.autoBackup
  el('backup-status').textContent=(backup.lastDaily?'Last automatic backup: '+new Date(backup.lastDaily).toLocaleString():'No automatic backup yet.')+(backup.error?' · '+backup.error:'')
  const destination=el('route-workspace'),previous=destination.value
  const destinations=state.workspaces.slice().sort((a,b)=>a.name.localeCompare(b.name))
  options(destination,[['','Choose a workspace'],...destinations.map(w=>[w.id,workspaceLabel(w)])],destinations.some(w=>w.id===previous)?previous:'')
  destination.disabled=!destinations.length;el('route-add').disabled=!destinations.length
  const routes=el('routes');routes.replaceChildren()
  if(!state.domainRoutes.length)routes.append(create('p','No domain rules configured.','hint'))
  for(const r of state.domainRoutes){
    const target=state.workspaces.find(w=>w.id===r.workspaceId)
    const row=create('div',undefined,'record route-record'),detail=create('div')
    detail.append(create('strong',r.domain),create('p',target?workspaceLabel(target):'Unavailable workspace · '+identityName(r.containerId),'hint'))
    const remove=button('Remove',()=>perform(async()=>{await msg('routeDomain',{workspaceId:r.workspaceId,url:'https://'+r.domain,remove:true});return 'Domain rule removed.'}))
    remove.setAttribute('aria-label','Remove rule for '+r.domain+' in '+identityName(r.containerId))
    remove.disabled=!target
    row.append(detail,remove);routes.append(row)
  }
  const recovery=el('recovery');recovery.replaceChildren()
  if(state.transactions.length)recovery.append(create('h3','Interrupted operations'))
  for(const t of state.transactions){
    const row=create('div',undefined,'record')
    row.append(create('strong',t.kind+' · '+new Date(t.startedAt).toLocaleString()))
    if(t.error)row.append(create('p',t.error,'hint'))
    const actions=create('div',undefined,'actions')
    actions.append(button('Download checkpoint',()=>perform(()=>download('transactionBackup',{id:t.id},'arcbery-recovery-'+t.id+'.json'))))
    if(t.hasInput)actions.append(button('Download original import',()=>perform(()=>download('transactionBackup',{id:t.id,input:true},'arcbery-import-'+t.id+'.json'))))
    actions.append(button('Dismiss record…',()=>{if(window.confirm('Remove this recovery checkpoint? Download it first if needed.'))void perform(async()=>{await msg('dismissTransaction',{id:t.id,confirmed:true});return 'Recovery record dismissed.'})}))
    row.append(actions);recovery.append(row)
  }
  el('import-backup').disabled=!imported
}
function schedule(){
  clearTimeout(refreshTimer)
  refreshTimer=setTimeout(()=>void refresh(),120)
}
async function refresh(){
  if(busy||refreshing){refreshPending=true;return}
  refreshing=true
  try{
    const next=await msg('state')
    if(busy){refreshPending=true;return}
    state=next;render();el('retry').hidden=true
    if(notice.textContent==='Loading settings…')notice.textContent='Settings loaded.'
  }catch(err){fail(err);el('retry').hidden=false}
  finally{refreshing=false;if(!busy)controls.disabled=!state;if(refreshPending&&!busy){refreshPending=false;schedule()}}
}
async function perform(task){
  if(busy||!state)return
  busy=true;controls.disabled=true;error.hidden=true;notice.textContent='Saving…'
  try{notice.textContent=(await task())??'Saved.'}
  catch(err){notice.textContent='';fail(err)}
  finally{busy=false;await refresh();controls.disabled=!state}
}
async function saveAppearance(){
  const draft={...state.appearance}
  for(const key of ['fontSize','rowHeight','rowSpacing','indent'])draft[key]=Number(el(key).value)
  const chosenColor=el('folderColor').value
  // Preserve legacy/custom values when editing an unrelated preference.
  draft.folderColor=chosenColor===displayFolderColor(state.appearance.folderColor)?state.appearance.folderColor:chosenColor
  draft.treeLines=el('treeLines').checked;draft.showHeader=el('showHeader').checked
  await msg('appearance',normalizeAppearance(draft));return 'Appearance saved.'
}
for(const key of ['fontSize','rowHeight','rowSpacing','indent','folderColor','treeLines','showHeader'])el(key).addEventListener('change',()=>perform(saveAppearance))
el('reset-appearance').addEventListener('click',()=>perform(async()=>{await msg('appearance',appearanceDefaults);return 'Appearance defaults restored.'}))
for(const [id,action,arg] of [
  ['closeTabPolicy','closeTabPolicy',e=>({policy:e.value})],
  ['loadedBudget','loadedBudget',e=>{const cap=e.valueAsNumber;if(!Number.isInteger(cap)||cap<0||cap>500)throw Error('Enter a whole number from 0 to 500.');return {cap}}],
  ['automaticUnloadingPaused','pauseAutomaticUnloading',e=>({paused:e.checked})],
  ['navigationSafeMode','navigationSafeMode',e=>({enabled:e.checked})],
  ['autoBackupEnabled','autoBackupPolicy',e=>({enabled:e.checked})]
])el(id).addEventListener('change',()=>perform(async()=>{await msg(action,arg(el(id)));return 'Saved.'}))
el('route-form').addEventListener('submit',e=>{
  e.preventDefault()
  void perform(async()=>{
    const input=el('route-domain'),value=input.value.trim(),url=/^https?:\/\//i.test(value)?value:'https://'+value
    await msg('routeDomain',{url,workspaceId:el('route-workspace').value});input.value='';return 'Domain rule saved.'
  })
})
async function download(action,arg,filename){
  const result=await msg(action,arg)
  if(typeof result?.text!=='string')throw Error('Backup data is unavailable.')
  const url=URL.createObjectURL(new Blob([result.text],{type:'application/json'})),link=create('a')
  link.href=url;link.download=filename;document.body.append(link);link.click();link.remove()
  setTimeout(()=>URL.revokeObjectURL(url),1000);return 'Backup download started.'
}
el('export-backup').addEventListener('click',()=>perform(()=>download('exportBackup',{},'arcbery-backup-'+new Date().toISOString().slice(0,10)+'.json')))
el('backup-now').addEventListener('click',()=>perform(async()=>await msg('autoBackupNow')?'Backup saved.':'No backup was created. Check that workspaces and downloads are available.'))
el('backup-file').addEventListener('change',()=>{
  const file=el('backup-file').files?.[0];imported=null;el('import-backup').disabled=true;el('import-status').textContent=''
  if(!file)return
  void perform(async()=>{
    if(file.size>32*1024*1024)throw Error('Backup exceeds 32 MB.')
    const text=await file.text(),result=await msg('verifyBackup',{text})
    imported={text};el('import-status').textContent=file.name+' · '+result.count+' workspaces · '+(result.checksummed?'Checksum verified':'Structure verified')
    return 'Backup validated. Confirm to import.'
  })
})
el('import-backup').addEventListener('click',()=>perform(async()=>{
  if(!imported)return
  const result=await msg('importBackup',imported);imported=null;el('backup-file').value='';el('import-status').textContent=''
  return 'Imported '+result.count+' workspaces.'
}))
el('retry').addEventListener('click',()=>{error.hidden=true;void refresh()})
el('version').textContent=browser.runtime.getManifest?.().version??''
browser.runtime.onMessage.addListener(m=>{if(m?.workspaceSettingsChanged)schedule()})
window.addEventListener('focus',schedule)
await refresh()
