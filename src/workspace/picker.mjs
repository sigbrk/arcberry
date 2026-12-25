import { DEFAULT_CONTAINER } from './core.mjs'
import { createWorkspacePickerPanel } from './picker-view.mjs'

const shell=document.getElementById('workspace-shell')
const status=document.getElementById('picker-status')
const searchElement=shell.querySelector('.ws-picker-search')
const port=browser.runtime.connect({name:'arcbery-toolbar-picker'})
let request=null, pending=null, connected=true
const close=()=>{if(!request?.busy)window.close()}
const focusSearch=()=>{
  if(request?.busy)return
  const search=shell.querySelector('.ws-picker-search')
  if(search){search.autofocus=true;search.focus({preventScroll:true})}
  const hint=shell.querySelector('.ws-picker-focus-hint')
  if(hint)hint.hidden=document.hasFocus()
}
const submitChoice=(action,arg)=>new Promise((resolve,reject)=>{
  if(!connected){reject(Error('The picker connection closed. Reopen it.'));return}
  pending={resolve,reject}
  try{port.postMessage({action:'submit',workspaceId:arg.workspaceId??'',stay:arg.stayInSource===true})}
  catch(err){pending=null;reject(err)}
})
// Native Escape also closes the browser panel when DOM focus is elsewhere.
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!e.isComposing){e.preventDefault();e.stopPropagation();close()}
},true)
focusSearch()
window.addEventListener('focus',focusSearch)
window.addEventListener('blur',()=>{const hint=shell.querySelector('.ws-picker-focus-hint');if(hint)hint.hidden=document.hasFocus()})
port.onMessage.addListener(m=>{
  if(m.init&&!request){
    const state=m.init
    request={mode:state.mode,sourceWorkspaceId:state.workspace.id,arg:{},query:searchElement.value,selectedId:null,busy:false,error:''}
    const identityName=id=>state.identities.find(i=>i.cookieStoreId===id)?.name??(id===DEFAULT_CONTAINER?'Default identity':'Missing identity')
    shell.replaceChildren(createWorkspacePickerPanel({
      request,state,identityName,searchElement,isCurrent:()=>connected,submitChoice,cancel:close,
      focusHintText:'Firefox has not focused the popup. Press Tab or click the search field.',
      onSuccess:()=>window.close()
    }))
    focusSearch()
    requestAnimationFrame(focusSearch)
    setTimeout(focusSearch,100)
  }else if(m.result&&pending){
    const {resolve}=pending;pending=null;resolve(m.result)
  }else if(m.direction)request?.step?.(m.direction)
  else if(m.focus)focusSearch()
  else if(m.error){status.textContent=m.error;status.setAttribute('role','alert')}
})
port.onDisconnect.addListener(()=>{
  connected=false
  pending?.reject(Error('The picker connection closed.'));pending=null
  window.close()
})
