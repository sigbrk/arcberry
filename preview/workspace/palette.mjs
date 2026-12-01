const win=await browser.windows.getCurrent(), input=document.getElementById('query'), list=document.getElementById('results'), error=document.getElementById('error')
const send=async(action,arg={})=>{const response=await browser.runtime.sendMessage({workspaceCommand:1,windowId:win.id,workspaceAction:action,arg});if(response?.error)throw Error(response.error);return response}
let context,rows=[],index=0,revision=0,timer,working=false,renderedText=null
function report(err){error.hidden=false;error.textContent=String(err.message??err)}
function highlight(scroll=true){[...list.children].forEach((el,i)=>el.setAttribute('aria-selected',String(i===index)));if(scroll)list.children[index]?.scrollIntoView({block:'nearest'})}
function render(){list.replaceChildren();for(const [i,r] of rows.entries()){
  const btn=document.createElement('button');btn.type='button';btn.className='result';btn.setAttribute('role','option');btn.tabIndex=-1
  const title=document.createElement('strong');title.textContent=r.title
  const sub=document.createElement('small');sub.textContent=[r.kind==='tab'?'Open tab':r.kind==='bookmark'?'Bookmark':r.kind==='workspace'?'Workspace':r.kind==='navigate'?'Navigate / search':r.kind==='new'?'New tab':'Action',r.workspaceName,r.path,r.url].filter(Boolean).join(' · ')
  btn.append(title,sub);btn.addEventListener('click',()=>choose(i));list.append(btn)
}highlight(false)}
async function refresh(){const rev=++revision;const text=input.value.trim();try{
  const results=await send('paletteSearch',{text});if(rev!==revision)return
  rows=Array.isArray(results)?results:[]
  if(text&&!['@','#','>'].includes(text[0])){
    const direct={kind:'navigate',title:text,url:text}
    const looksLikeUrl=/^(https?:\/\/|about:blank$)/i.test(text)||/^[^\s/:]+(?:\.[^\s/:]+)+(?::\d+)?(?:[/?#][^\s]*)?$/.test(text)
    let exact=false
    if(looksLikeUrl){try{const url=new URL(/^[a-z]+:/i.test(text)?text:'https://'+text).href;exact=rows.some(r=>r.url===url)}catch{}}
    if(looksLikeUrl&&!exact)rows.unshift(direct);else rows.push(direct)
  }
  if(!text&&context?.mode==='new')rows.unshift({kind:'new',title:'New blank tab'})
  renderedText=text;index=0;render()
}catch(err){if(rev===revision)report(err)}}
async function choose(i,forceNew=false){if(working||!context)return;working=true;error.hidden=true;try{
  const text=input.value.trim();if(renderedText!==text){clearTimeout(timer);await refresh();if(renderedText!==text||input.value.trim()!==text)return;i=index}
  const row=rows[i]
  if(row&&['bookmark','tab','workspace','action'].includes(row.kind))await send('paletteChoose',row)
  else if(row?.kind==='navigate'||row?.kind==='new'||(!row&&text&&!['@','#','>'].includes(text[0])))await send('paletteNavigate',{text:row?.kind==='new'?'':text,tabId:context.tabId,newTab:forceNew||context.mode==='new'})
  else {working=false;return}
  window.close()
}catch(err){report(err)}finally{working=false}}
input.addEventListener('input',()=>{revision++;rows=[];render();clearTimeout(timer);timer=setTimeout(refresh,70)})
input.addEventListener('keydown',e=>{if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();if(rows.length){index=(index+(e.key==='ArrowDown'?1:rows.length-1))%rows.length;highlight()}}else if(e.key==='Enter'){e.preventDefault();void choose(index,e.metaKey||e.ctrlKey)}})
document.getElementById('search').addEventListener('submit',e=>{e.preventDefault();void choose(index)})
document.addEventListener('keydown',e=>{if(e.key==='Escape')window.close()})
document.getElementById('sidebar').addEventListener('click',()=>{browser.sidebarAction.toggle().then(()=>window.close(),report)})
try{context=await send('paletteContext');document.getElementById('workspace-name').textContent=context.name+(context.mode==='new'?' · New tab':'');input.focus();await refresh()}catch(err){report(err)}
