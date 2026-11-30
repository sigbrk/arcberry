import { DEFAULT_CONTAINER } from './core.mjs'
const $ = id => document.getElementById(id)
const tab = await browser.tabs.getCurrent()
const winId = tab?.windowId
const form = $('new-workspace'), identity = $('identity'), error = $('error'), status = $('status')
let state, busy = false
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
  $('identity-hint').textContent = creating ? 'Create a new isolated login identity.' : identity.value===state.workspace.containerId ? 'Inherited from your previous window.' : 'Use this existing login identity.'
}
async function perform(action,arg) {
  if(busy)return
  error.hidden=true;setBusy(true)
  try { await call(action,arg); setBusy(false) }
  catch(e){showError(e);setBusy(false)}
}
function showWorkspaces() {
  const list=$('restore-list'); list.replaceChildren()
  const term=$('search').value.trim().toLowerCase()
  const items=[...state.workspaces].sort((a,b)=>b.updated-a.updated).filter(w=>`${w.name} ${w.status} ${identityName(w.containerId)}`.toLowerCase().includes(term))
  for(const w of items){
    const button=document.createElement('button');button.type='button';button.className='ws-choice'
    const text=document.createElement('span');text.className='ws-choice-text'
    const name=document.createElement('strong');name.textContent=w.name
    const small=document.createElement('small');small.textContent=identityName(w.containerId);text.append(name,small)
    const badge=document.createElement('span');badge.className='ws-status';badge.textContent=w.status==='open'?'Focus window':w.status
    button.append(text,badge);button.addEventListener('click',()=>perform('restore',{workspaceId:w.id}));list.append(button)
  }
  if(!items.length){const note=document.createElement('p');note.className='hint';note.textContent='No matching workspaces.';list.append(note)}
}
try {
  if(!Number.isInteger(winId))throw Error('Open setup in a normal Firefox window.')
  state=await call('state')
  if(state.unmanaged || !state.workspace?.fresh)throw Error('This window is not an empty new workspace. Close this setup tab to continue browsing.')
  const items=[{cookieStoreId:DEFAULT_CONTAINER,name:'Default identity'},...state.identities,{cookieStoreId:'new',name:'Create new isolated identity…'}]
  for(const i of items){const option=document.createElement('option');option.value=i.cookieStoreId;option.textContent=i.name;identity.append(option)}
  identity.value=state.workspace.containerId
  if(state.workspace.name!=='Untitled workspace')$('name').value=state.workspace.name
  updateIdentity(); form.hidden=false; $('restore-section').hidden=false;status.hidden=true;showWorkspaces()
  identity.addEventListener('change',updateIdentity)
  $('search').addEventListener('input',showWorkspaces)
  form.addEventListener('submit',e=>{e.preventDefault();perform('initialize',{name:$('name').value,containerId:identity.value==='new'?undefined:identity.value,newIdentity:identity.value==='new'?$('identity-name').value:undefined})})
} catch(e){showError(e);status.hidden=true}
