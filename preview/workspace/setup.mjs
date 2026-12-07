import { DEFAULT_CONTAINER, untitledWorkspaceNumber } from './core.mjs'
const $ = id => document.getElementById(id)
const tab = await browser.tabs.getCurrent()
const winId = tab?.windowId
const form = $('new-workspace'), identity = $('identity'), error = $('error'), status = $('status')
let state, busy = false, pendingDelete = null, refreshing = false, refreshAgain = false
const call = async (action, arg) => {
  const response = await browser.runtime.sendMessage({ workspaceCommand:1, windowId:winId, workspaceAction:action, arg })
  if (!response || response.error) throw Error(response?.error ?? 'Workspace controller is unavailable.')
  return response
}
function showError(e) { error.textContent = String(e.message ?? e); error.hidden = false }
function identityName(id) { return state?.identities.find(i => i.cookieStoreId===id)?.name ?? (id===DEFAULT_CONTAINER?'Default identity':'Missing identity') }
function setBusy(value) {
  busy=value; for(const el of document.querySelectorAll('button,select,input'))el.disabled=value
}
function updateIdentity() {
  const creating = identity.value === 'new'
  $('new-identity').hidden = !creating
  $('identity-name').required = creating
}
async function perform(action,arg) {
  if(busy)return
  error.hidden=true;setBusy(true)
  try { await call(action,arg); setBusy(false); if(action==='deleteWorkspace'||action==='archive'){pendingDelete=null;await refreshWorkspaces()} }
  catch(e){showError(e);setBusy(false)}
  finally { if(refreshAgain&&!busy){refreshAgain=false;void refreshWorkspaces()} }
}
function makeButton(label, title, fn, cls='') {
  const button=document.createElement('button');button.type='button';button.className=cls
  button.textContent=label;button.title=title;button.setAttribute('aria-label',title);button.disabled=busy
  button.addEventListener('click',fn);return button
}
function showWorkspaces() {
  const list=$('restore-list'); list.replaceChildren()
  const term=$('search').value.trim().toLowerCase()
  const all=[...state.workspaces].sort((a,b)=>b.updated-a.updated)
  const items=all.filter(w=>`${w.name} ${w.status} ${identityName(w.containerId)}`.toLowerCase().includes(term))
  const savedCount=all.filter(w=>w.status!=='open').length
  $('restore-count').textContent=`${savedCount} saved · ${all.length-savedCount} open${term?` · ${items.length} matching`:''}`
  // Imported workspaces are saved/closed, not live windows. List them
  // first so active windows cannot hide the restore targets below them.
  for(const [heading,group] of [['Saved workspaces',items.filter(w=>w.status!=='open')],['Open workspaces',items.filter(w=>w.status==='open')]]) {
    if(!group.length)continue
    const label=document.createElement('p');label.className='ws-group-label';label.textContent=`${heading} (${group.length})`;list.append(label)
    for(const w of group){
      const row=document.createElement('div');row.className='ws-choice-row'
      const button=makeButton('',`${w.status==='open'?'Focus':'Restore'} ${w.name}`,()=>perform('restore',{workspaceId:w.id}),'ws-choice')
      const text=document.createElement('span');text.className='ws-choice-text'
      const name=document.createElement('strong');name.textContent=w.name
      const small=document.createElement('small');small.textContent=identityName(w.containerId);text.append(name,small)
      const badge=document.createElement('span');badge.className='ws-status';badge.textContent=w.status==='open'?'Focus window':w.status
      button.append(text,badge);row.append(button)
      if(w.status!=='open') {
        if(w.status==='closed')row.append(makeButton('Archive',`Archive ${w.name}`,()=>perform('archive',{workspaceId:w.id}),'ws-row-button'))
        row.append(makeButton('Delete…',`Delete ${w.name} permanently`,()=>{pendingDelete=w.id;showWorkspaces()},'ws-row-button ws-danger'))
      }
      list.append(row)
      if(pendingDelete===w.id&&w.status!=='open'){
        const panel=document.createElement('div');panel.className='ws-confirm';panel.setAttribute('role','group');panel.setAttribute('aria-label','Confirm permanent deletion')
        const warning=document.createElement('p');warning.textContent=`Delete “${w.name}” and all its saved items permanently?`
        panel.append(warning,makeButton('Cancel','Cancel deletion',()=>{pendingDelete=null;showWorkspaces()}),makeButton('Delete permanently',`Permanently delete ${w.name}`,()=>perform('deleteWorkspace',{workspaceId:w.id,confirmed:true}),'ws-danger'));list.append(panel)
      }
    }
  }
  if(!items.length){const note=document.createElement('p');note.className='hint';note.textContent='No matching workspaces.';list.append(note)}
}
async function refreshWorkspaces(){
  if(busy||refreshing){refreshAgain=true;return}
  refreshing=true
  try{const next=await call('state');if(next.workspace?.fresh){state=next;showWorkspaces()}}
  catch(e){showError(e)}
  finally{refreshing=false;if(refreshAgain&&!busy){refreshAgain=false;void refreshWorkspaces()}}
}
try {
  if(!Number.isInteger(winId))throw Error('Open setup in a normal Firefox window.')
  state=await call('state')
  if(state.unmanaged || !state.workspace?.fresh)throw Error('This window is not an empty new workspace. Close this setup tab to continue browsing.')
  const items=[{cookieStoreId:DEFAULT_CONTAINER,name:'Default identity'},...state.identities,{cookieStoreId:'new',name:'Create new isolated identity…'}]
  for(const i of items){const option=document.createElement('option');option.value=i.cookieStoreId;option.textContent=i.name;identity.append(option)}
  identity.value=state.workspace.containerId
  $('name').placeholder=state.workspace.name
  if(!untitledWorkspaceNumber(state.workspace.name)&&state.workspace.name!=='Untitled workspace')$('name').value=state.workspace.name
  updateIdentity(); form.hidden=false; $('restore-section').hidden=false;status.hidden=true;showWorkspaces()
  identity.addEventListener('change',updateIdentity)
  $('search').addEventListener('input',showWorkspaces)
  browser.runtime.onMessage.addListener(m=>{if(m?.workspaceChanged&&m.windowId===winId)void refreshWorkspaces()})
  window.addEventListener('focus',()=>void refreshWorkspaces())
  form.addEventListener('submit',e=>{e.preventDefault();perform('initialize',{name:$('name').value,containerId:identity.value==='new'?undefined:identity.value,newIdentity:identity.value==='new'?$('identity-name').value:undefined})})
} catch(e){showError(e);status.hidden=true}
