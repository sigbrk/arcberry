// Shared simulated Firefox API for controller and integrated UI tests.
import { WINDOW_KEY } from '../../src/workspace/core.mjs'
export const clone = value => structuredClone(value)
export function mockBrowser() {
  const event = () => ({ handlers: [], addListener(fn) { this.handlers.push(fn) }, emit(...args) { for (const h of this.handlers) h(...args) } })
  const wins = new Map(), tabs = new Map(), nodes = new Map([['unfiled_____', { id: 'unfiled_____', title: 'Other Bookmarks' }]])
  const menuItems = new Map()
  const sessionWindows = new Map(), sessionTabs = new Map(), storage = {}, identities = new Map(), closed = []
  let seq = 10, focused
  const winEvents = Object.fromEntries(['onCreated','onFocusChanged','onRemoved'].map(k=>[k,event()]))
  const tabEvents = Object.fromEntries(['onCreated','onActivated','onUpdated','onRemoved','onMoved','onAttached','onDetached'].map(k=>[k,event()]))
  const bookmarkEvents = Object.fromEntries(['onCreated','onRemoved','onMoved','onChanged'].map(k=>[k,event()]))
  const read = (map,id) => { if(!map.has(id)) throw Error(`Missing ${id}`); return map.get(id) }
  const bookmarkChildren = id => [...nodes.values()].filter(x=>x.parentId===id).sort((a,b)=>(a.index??0)-(b.index??0))
  const placeBookmark=(n,parentId,index)=>{const old=n.parentId,siblings=bookmarkChildren(parentId).filter(x=>x.id!==n.id);n.parentId=parentId;siblings.splice(index??siblings.length,0,n);siblings.forEach((x,i)=>x.index=i);if(old&&old!==parentId)bookmarkChildren(old).forEach((x,i)=>x.index=i)}
  const subtree = id => { const n = clone(read(nodes,id)); if(!n.url)n.children=bookmarkChildren(id).map(x=>subtree(x.id)); return n }
  const session = (map,id) => { if(!map.has(id)) map.set(id,{}); return map.get(id) }
  const ordered = id => [...tabs.values()].filter(t=>t.windowId===id).sort((a,b)=>a.index-b.index)
  const reindex = items => items.forEach((t,i)=>{t.index=i})
  const active = tab => { for(const t of tabs.values()) if(t.windowId===tab.windowId)t.active=t.id===tab.id; tabEvents.onActivated.emit({windowId:tab.windowId,tabId:tab.id}) }
  function addWindow({cookieStoreId='firefox-default',url='about:newtab',incognito=false,type='normal',emit=true,storedId}={}) {
    const win={id:seq++,type,incognito,focused:true,left:100,top:50,width:1200,height:900}; for(const w of wins.values())w.focused=false; wins.set(win.id,win)
    const tab={id:seq++,windowId:win.id,index:0,active:true,cookieStoreId,url,title:url,pinned:false}; tabs.set(tab.id,tab)
    if(storedId)session(sessionWindows,win.id)[WINDOW_KEY]=storedId
    focused=win.id
    if(emit){winEvents.onCreated.emit(clone(win));winEvents.onFocusChanged.emit(win.id);tabEvents.onCreated.emit(clone(tab))}
    return clone(win)
  }
  function seedLegacyBookmark(info) {
    read(nodes,info.parentId)
    const n={id:`b${seq++}`,...info};nodes.set(n.id,n);placeBookmark(n,info.parentId,info.index)
    // Simulate an already-existing native item, not a new bookmark event.
    bookmarkEvents.onChanged.emit(n.id,{title:n.title})
    return clone(n)
  }
  const api = {
    storage:{local:{async get(key){return {[key]:clone(storage[key])}},async set(obj){Object.assign(storage,clone(obj))}}},
    alarms:{onAlarm:event(),create(){}}, runtime:{onMessage:event(),onConnect:event(),getURL(path){return 'moz-extension://workspace-test/'+path},async sendMessage(){}},commands:{onCommand:event()},sidebarAction:{async open(){},async setTitle(){}},
    menus:{onShown:event(),onHidden:event(),onClicked:event(),create(info,callback){
      if(menuItems.has(info.id))throw Error('Duplicate menu ID')
      if(info.parentId)read(menuItems,info.parentId)
      menuItems.set(info.id,clone(info));queueMicrotask(()=>callback?.());return info.id
    },async update(id,info){Object.assign(read(menuItems,id),clone(info))},async remove(id){
      read(menuItems,id);for(const item of [...menuItems.values()])if(item.parentId===id)await api.menus.remove(item.id)
      menuItems.delete(id)
    },async refresh(){}},
    contextualIdentities:{async query(){return clone([...identities.values()])},async get(id){return clone(read(identities,id))},async create(info){const identity={...info,cookieStoreId:`firefox-container-${seq++}`};identities.set(identity.cookieStoreId,identity);return clone(identity)}},
    windows:{...winEvents,async create(info){return addWindow({cookieStoreId:info.cookieStoreId,url:info.url,type:info.type??'normal'})},async get(id){return clone(read(wins,id))},async getAll(){return clone([...wins.values()])},async getLastFocused(){return clone(read(wins,focused))},async update(id,change={focused:true}){const win=read(wins,id);Object.assign(win,change);if(change.focused){for(const w of wins.values())w.focused=w.id===id;focused=id;winEvents.onFocusChanged.emit(id)}return clone(win)},async remove(id){read(wins,id);wins.delete(id);for(const t of [...tabs.values()])if(t.windowId===id){tabs.delete(t.id);tabEvents.onRemoved.emit(t.id,{windowId:id,isWindowClosing:true})}winEvents.onRemoved.emit(id)}},
    sessions:{async getRecentlyClosed(){return clone(closed.map(({tab})=>({tab})))},async restore(sessionId){const i=closed.findIndex(x=>x.tab.sessionId===sessionId);if(i<0)throw Error('Missing closed session');const {tab,data}=closed.splice(i,1)[0];const {id,sessionId:_,...options}=tab;const next=await api.tabs.create(options);sessionTabs.set(next.id,clone(data));return {tab:next}},async getWindowValue(id,key){return clone(session(sessionWindows,id)[key])},async setWindowValue(id,key,value){session(sessionWindows,id)[key]=clone(value)},async getTabValue(id,key){return clone(session(sessionTabs,id)[key])},async setTabValue(id,key,value){session(sessionTabs,id)[key]=clone(value)},async removeTabValue(id,key){delete session(sessionTabs,id)[key]}},
    tabs:{...tabEvents,async reload(id,options={}){const t=read(tabs,id);t.reloads=[...(t.reloads??[]),clone(options)];return},async discard(id){const t=read(tabs,id);if(t.active)throw Error("Active tab");t.discarded=true;tabEvents.onUpdated.emit(id,{discarded:true},clone(t));return clone(t)},async move(id,info){const t=read(tabs,id),old=t.windowId;read(wins,info.windowId);const destination=ordered(info.windowId).filter(x=>x.id!==id);t.windowId=info.windowId;destination.splice(info.index<0?destination.length:info.index,0,t);reindex(destination);if(old!==t.windowId)reindex(ordered(old)); if(old!==t.windowId){tabEvents.onDetached.emit(id,{oldWindowId:old});tabEvents.onAttached.emit(id,{newWindowId:t.windowId});if(t.active)active(t)}else tabEvents.onMoved.emit(id,{windowId:t.windowId});return clone(t)},async query({windowId}){return clone([...tabs.values()].filter(t=>t.windowId===windowId).sort((a,b)=>a.index-b.index))},async get(id){return clone(read(tabs,id))},async create(info){read(wins,info.windowId);const t={id:seq++,index:[...tabs.values()].filter(t=>t.windowId===info.windowId).length,title:info.url??'New tab',url:'about:newtab',pinned:false,active:false,...info};const siblings=ordered(info.windowId);siblings.splice(Math.max(0,t.index),0,t);tabs.set(t.id,t);reindex(siblings);tabEvents.onCreated.emit(clone(t));if(t.active)active(t);return clone(t)},async update(id,change){const t=read(tabs,id);Object.assign(t,change);if('muted'in change)t.mutedInfo={muted:change.muted};if(change.active)active(t);if(Object.keys(change).some(k=>k!=='active'))tabEvents.onUpdated.emit(id,clone(change),clone(t));return clone(t)},async remove(ids){for(const id of Array.isArray(ids)?ids:[ids]){const t=read(tabs,id);closed.unshift({tab:{...clone(t),sessionId:`closed-${seq++}`},data:clone(sessionTabs.get(id)??{})});tabs.delete(id);reindex(ordered(t.windowId));tabEvents.onRemoved.emit(id,{windowId:t.windowId,isWindowClosing:false});if(t.active){const successor=tabs.get(t.successorTabId),next=successor?.windowId===t.windowId?successor:[...tabs.values()].find(x=>x.windowId===t.windowId);if(next)active(next)}}}},
    bookmarks:{...bookmarkEvents,async create(info){read(nodes,info.parentId);const n={id:`b${seq++}`,...info};nodes.set(n.id,n);placeBookmark(n,info.parentId,info.index);bookmarkEvents.onCreated.emit(n.id,clone(n));return clone(n)},async get(id){return [clone(read(nodes,id))]},async getTree(){return[subtree('unfiled_____')]},async getSubTree(id){return[subtree(id)]},async getChildren(id){return subtree(id).children??[]},async update(id,info){const n=read(nodes,id);Object.assign(n,info);bookmarkEvents.onChanged.emit(id,info);return clone(n)},async move(id,info){const n=read(nodes,id);placeBookmark(n,info.parentId??n.parentId,info.index);bookmarkEvents.onMoved.emit(id,info);return clone(n)},async remove(id){if(subtree(id).children?.length)throw Error('Folder not empty');const parent=read(nodes,id).parentId;nodes.delete(id);bookmarkChildren(parent).forEach((x,i)=>x.index=i);bookmarkEvents.onRemoved.emit(id,{})},async removeTree(id){const walk=n=>{for(const child of n.children??[])walk(child);nodes.delete(n.id);bookmarkChildren(n.parentId).forEach((x,i)=>x.index=i);bookmarkEvents.onRemoved.emit(n.id,{})};walk(subtree(id))}},
  }
  return { api, addWindow, seedLegacyBookmark, storage, tabs, wins, nodes, sessionWindows, sessionTabs, identities, menuItems }
}
