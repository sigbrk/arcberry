import { workspacePickerChoices } from './core.mjs'

// The sidebar and native toolbar popup share one keyboard-first picker.
export function createWorkspacePickerPanel({request,state,identityName,isCurrent,submitChoice,cancel:onCancel,onSuccess,onError,focusHintText,searchElement}){
    const ws=state.workspace,move=request.mode==='move',newOnly=!!request.arg.newOnly
    const h=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=text;return el}
    const btn=(text,title,fn,cls='')=>{const el=h('button',cls,text);el.type='button';el.title=title;el.setAttribute('aria-label',title);el.addEventListener('click',fn);return el}
    const panel=h('section','ws-confirm-delete ws-workspace-picker')
    panel.setAttribute('role','group');panel.setAttribute('aria-label',move?'Move to workspace':'Switch workspace')
    const heading=move?(newOnly?'Create workspace from folder':'Move to workspace'):'Switch workspace'
    panel.append(h('p','ws-picker-heading',heading))
    const search=searchElement??h('input','ws-picker-search');search.type='search';search.placeholder='Search workspaces…';search.value=request.query
    search.setAttribute('role','combobox');search.setAttribute('aria-label','Search workspaces');search.setAttribute('aria-autocomplete','list');search.setAttribute('aria-expanded','true')
    const list=h('div','ws-picker-results');list.id='ws-picker-results';list.setAttribute('role','listbox');list.setAttribute('aria-label','Matching workspaces');search.setAttribute('aria-controls',list.id)
    const warning=h('small','ws-warning','Different identity: tabs reopen unloaded or reload.')
    const errorNote=h('small','ws-error',request.error);errorNote.hidden=!request.error;errorNote.setAttribute('role','alert')
    const actions=h('div','ws-line ws-picker-actions')
    const confirm=btn(move?(newOnly?'Create workspace':'Move'):'Switch',move?(newOnly?'Confirm workspace creation':'Confirm workspace transfer'):'Confirm workspace switch',()=>void submit(false),'ws-primary')
    const cancel=btn('Cancel',move?'Cancel transfer':'Cancel workspace switch',onCancel)
    const hints=h('small','ws-picker-hints',move?'↑ ↓ / Ctrl+K J · Enter to move · Shift+Enter to stay · Esc':'↑ ↓ / Ctrl+K J · Enter to switch · Esc')
    const focusHint=h('small','ws-picker-focus-hint ws-warning',focusHintText);focusHint.hidden=document.hasFocus()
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
      if(!isCurrent()||request.busy||!choices.length)return
      const i=choices.findIndex(w=>w.id===request.selectedId)
      request.selectedId=choices[(i+direction+choices.length)%choices.length].id;update(true)
    }
    async function submit(stay){
      if(!isCurrent()||request.busy)return
      const choice=choices.find(w=>w.id===request.selectedId);if(!choice)return
      request.busy=true;request.error='';update();errorNote.hidden=true
      const target={sourceWorkspaceId:request.sourceWorkspaceId,...(choice.id?{workspaceId:choice.id,expectedDestinationContainerId:choice.containerId}:{expectedDestinationContainerId:ws.containerId})}
      try{
        const result=await submitChoice(move?'transfer':'switchWorkspace',move?{...request.arg,...target,stayInSource:stay}:target)
        if(result?.error)throw Error(result.error)
        if(isCurrent())onSuccess(result,stay)
      }catch(err){
        if(!isCurrent())return
        request.busy=false;request.error=String(err.message??err)
        errorNote.textContent=request.error;errorNote.hidden=false;update();search.focus({preventScroll:true})
        onError?.()
      }
    }
    search.addEventListener('input',()=>{request.query=search.value;request.error='';errorNote.hidden=true;update(true,true)})
    panel.addEventListener('keydown',e=>{
      if(e.isComposing)return
      const key=e.key.toLowerCase(),direction=e.key==='ArrowUp'||e.ctrlKey&&!e.altKey&&!e.metaKey&&!e.shiftKey&&key==='k'?-1:e.key==='ArrowDown'||e.ctrlKey&&!e.altKey&&!e.metaKey&&!e.shiftKey&&key==='j'?1:0
      if(direction){e.preventDefault();e.stopPropagation();request.step(direction)}
      else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();onCancel()}
      else if(e.key==='Enter'&&(e.target===search||e.target===confirm||e.target.closest('.ws-picker-result'))){e.preventDefault();e.stopPropagation();if(!e.repeat)void submit(move&&e.shiftKey)}
    })
    update();return panel
  }
