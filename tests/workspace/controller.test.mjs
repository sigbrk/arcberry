import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWorkspaceController } from '../../src/workspace/controller.mjs'
import { TAB_KEY, WINDOW_KEY, STORAGE_KEY, matchingTab, matchesIdentity, hasIdentityMismatchWarning, projectTabs, projectSidebarRows, collapsedTabDescendantCount, liveTabBranch, branchShortcutApplies, captureDragSelection, resolveDragSelection, selectionRowKeyResolver, sidebarSelectionRange, bookmarkToggleSelection, bookmarkSelectionClaimApplies, workspacePickerChoices, workspaceTransferSelection, bookmarkSaveMode, bookmarkSaveIntent, TREE_KEY, siblingCloseTargets, adjacentCloseTargets, recentCloseTarget } from '../../src/workspace/core.mjs'

import { mockBrowser, clone } from './mock-browser.mjs'

async function fixture() {
  const mock=mockBrowser(), errors=[]
  const identity=await mock.api.contextualIdentities.create({name:'Work',color:'blue',icon:'fingerprint'})
  const first=mock.addWindow({emit:false,cookieStoreId:identity.cookieStoreId,url:'https://example.org/'})
  let seq=0
  const controller=createWorkspaceController(mock.api,{uuid:()=>`ws-${++seq}`,warn:e=>errors.push(e)})
  await controller.start();await controller.idle()
  const cmd=(id,action,arg)=>controller.command(id,action,arg)
  const state=id=>cmd(id,'state')
  const settle=async()=>{for(let i=0;i<12;i++)await controller.idle();assert.deepEqual(errors,[])}
  return {...mock,identity,first,controller,cmd,state,settle,errors}
}
test('new normal windows inherit the focused workspace container; private windows do not',async()=>{
  const f=await fixture();const second=f.addWindow();await f.settle();const s=await f.state(second.id)
  assert.equal(s.workspace.containerId,f.identity.cookieStoreId);assert.equal(s.workspace.fresh,true)
  assert.equal(s.tabs.length,1);assert.equal(s.tabs[0].cookieStoreId,f.identity.cookieStoreId);assert.equal(s.tabs[0].url,f.api.runtime.getURL('workspace/setup.html'))
  assert.notEqual(s.workspace.id,(await f.state(f.first.id)).workspace.id)
  const privateWin=f.addWindow({incognito:true});await f.settle();assert.equal((await f.state(privateWin.id)).unmanaged,true)
})
test('saved bookmark attaches once, survives navigation, and reuses the same tab',async()=>{
  const f=await fixture(), id=f.first.id;await f.cmd(id,'toggle');let s=await f.state(id)
  const initial=s.tabs[0];await f.cmd(id,'saveTab',{tabId:initial.id});await f.settle();s=await f.state(id)
  const b=s.root.children[0];assert.equal(s.tabs[0].bookmarkId,b.id)
  await f.api.tabs.update(initial.id,{url:'https://example.org/other'});await f.settle()
  await f.cmd(id,'openBookmark',{bookmarkId:b.id});await f.settle();s=await f.state(id)
  assert.equal(s.tabs.length,1);assert.equal(s.tabs[0].url,'https://example.org/other');assert.equal(s.root.children[0].url,'https://example.org/')
  await f.cmd(id,'newTab');await f.settle();s=await f.state(id);assert.equal(s.tabs.length,2)
  await f.cmd(id,'closeTab',{tabId:initial.id});await f.settle();s=await f.state(id);assert.equal(s.root.children.length,1)
  await f.cmd(id,'openBookmark',{bookmarkId:b.id});await f.settle();s=await f.state(id);assert.equal(s.tabs.length,2);assert.equal(s.tabs.find(t=>t.bookmarkId===b.id).url,b.url)
})
test('collapse discards inactive bookmark tabs and preserves history, active and child tabs',async()=>{
  const f=await fixture(), id=f.first.id;await f.cmd(id,'toggle');let s=await f.state(id)
  await f.cmd(id,'saveTab',{tabId:s.tabs[0].id});const first=s.tabs[0].id
  const next=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://second.example/',active:true});await f.settle()
  await f.cmd(id,'saveTab',{tabId:next.id});await f.cmd(id,'newTab',{parentId:next.id});await f.settle();s=await f.state(id)
  const child=s.tabs.find(t=>t.parentId===next.id);assert.ok(child)
  await f.cmd(id,'activate',{tabId:next.id});await f.cmd(id,'toggle');await f.settle();s=await f.state(id)
  assert.equal(s.workspace.bookmarksVisible,false);assert.ok(s.tabs.find(t=>t.id===first).discarded);assert.ok(s.tabs.some(t=>t.id===next.id));assert.ok(s.tabs.some(t=>t.id===child.id));assert.equal(s.root.children.length,2)
  const p=projectTabs(s.tabs,{shelfVisible:false});assert.equal(p.attached.size,1);assert.equal(p.children.get(next.id)[0].id,child.id)
  await f.cmd(id,'activate',{tabId:child.id});await f.settle();s=await f.state(id);assert.equal(s.tabs.length,3);assert.ok(s.tabs.find(t=>t.id===next.id).discarded);assert.equal(s.tabs.find(t=>t.active).id,child.id);assert.ok(projectTabs(s.tabs,{shelfVisible:false}).roots.some(t=>t.id===child.id));assert.equal(s.root.children.length,2)
})
test('restore archived workspace in fresh window with session and bookmark IDs intact',async()=>{
  const f=await fixture(), id=f.first.id;await f.cmd(id,'rename',{name:'Project A'});await f.cmd(id,'toggle');let s=await f.state(id)
  await f.cmd(id,'saveTab',{tabId:s.tabs[0].id});await f.cmd(id,'newTab',{parentId:s.tabs[0].id});await f.settle();s=await f.state(id)
  const wsId=s.workspace.id, rootId=s.root.id, bookmarkId=s.root.children[0].id
  await f.cmd(id,'closeWorkspace');await f.settle();assert.equal(f.storage[STORAGE_KEY].workspaces[wsId].status,'closed')
  const fresh=f.addWindow();await f.settle();await f.cmd(fresh.id,'archive',{workspaceId:wsId});await f.cmd(fresh.id,'restore',{workspaceId:wsId});await f.settle();s=await f.state(fresh.id)
  assert.equal(s.workspace.id,wsId);assert.equal(s.root.id,rootId);assert.equal(s.tabs.length,2);assert.equal(s.tabs.find(t=>t.bookmarkId).bookmarkId,bookmarkId);assert.equal(s.tabs.find(t=>!t.bookmarkId).parentId,s.tabs.find(t=>t.bookmarkId).id)
  assert.equal(Object.keys(f.storage[STORAGE_KEY].workspaces).length,1)
})
test('bookmark matches never cross container and reuse exact URL without modifying it',()=>{
  const bookmark={id:'b1',url:'https://x.test/#fragment'}
  assert.equal(matchingTab([{id:1,url:bookmark.url,cookieStoreId:'other'}],bookmark,'work'),undefined)
  assert.equal(matchingTab([{id:2,url:'https://x.test/',cookieStoreId:'work'}],bookmark,'work'),undefined)
  assert.equal(matchingTab([{id:3,url:bookmark.url,cookieStoreId:'work',bookmarkId:'b2'}],bookmark,'work').id,3)
})
test('other workspace bookmark IDs are rejected and containers can be changed only in a fresh empty workspace',async()=>{
  const f=await fixture();await f.cmd(f.first.id,'toggle');const s=await f.state(f.first.id);await f.cmd(f.first.id,'saveTab',{tabId:s.tabs[0].id});const b=(await f.state(f.first.id)).root.children[0]
  const fresh=f.addWindow();await f.settle();await assert.rejects(f.cmd(fresh.id,'openBookmark',{bookmarkId:b.id}),/not in this workspace/)
  // Rejections are surfaced by the queue as well as to the caller; no settle() after deliberate errors.
  await f.cmd(fresh.id,'container',{containerId:'firefox-default'});const after=await f.state(fresh.id);assert.equal(after.workspace.containerId,'firefox-default');assert.equal(after.tabs.every(t=>t.cookieStoreId==='firefox-default'),true)
})

test('late native new-tab URL offers setup even if the initial URL was about:blank',async()=>{
  const f=await fixture(), w=f.addWindow({url:'about:blank'});await f.settle()
  let s=await f.state(w.id);assert.equal(s.tabs[0].url,'about:blank')
  await f.api.tabs.update(s.tabs[0].id,{url:'about:newtab'});await f.settle();s=await f.state(w.id)
  assert.equal(s.tabs.length,1);assert.equal(s.tabs[0].url,f.api.runtime.getURL('workspace/setup.html'))
  assert.equal(s.tabs[0].cookieStoreId,f.identity.cookieStoreId);assert.equal(s.workspace.fresh,true)
})
test('new window with a real URL is not replaced with the setup page',async()=>{
  const f=await fixture(), w=f.addWindow({url:'https://external.example/'});await f.settle()
  const s=await f.state(w.id);assert.equal(s.tabs.length,1);assert.equal(s.tabs[0].url,'https://external.example/');assert.equal(s.tabs[0].cookieStoreId,s.workspace.containerId)
})
test('setup submits chosen name and new identity, replacing only the blank setup tab',async()=>{
  const f=await fixture(), w=f.addWindow();await f.settle();const before=await f.state(w.id)
  await f.cmd(w.id,'initialize',{name:'New project',newIdentity:'Client B'});await f.settle()
  const s=await f.state(w.id);assert.equal(s.workspace.id,before.workspace.id);assert.equal(s.workspace.name,'New project')
  assert.equal(s.workspace.fresh,false);assert.equal(s.root.title,'New project');assert.equal(s.tabs.length,1)
  assert.equal(s.tabs[0].url,'about:newtab');assert.equal(s.tabs[0].cookieStoreId,s.workspace.containerId)
  assert.equal(s.identities.find(i=>i.cookieStoreId===s.workspace.containerId).name,'Client B')
  assert.notEqual(s.tabs[0].id,before.tabs[0].id)
})
test('bulk group expands bookmarks and attaches all selected tabs without recreating or closing them',async()=>{
  const f=await fixture(), id=f.first.id;let s=await f.state(id)
  assert.equal(s.workspace.bookmarksVisible,false)
  const a=s.tabs[0], b=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://example.net/',active:true})
  const child=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://child.example/',openerTabId:a.id,active:false})
  await f.settle();await f.cmd(id,'groupTabs',{tabIds:[a.id,b.id],name:'Project docs'});await f.settle();s=await f.state(id)
  assert.equal(s.workspace.bookmarksVisible,true);assert.equal(s.tabs.length,3)
  assert.equal(s.root.children.length,1);const folder=s.root.children[0]
  assert.equal(folder.title,'Project docs');assert.equal(folder.children.length,2);assert.ok(s.workspace.expanded.includes(folder.id))
  assert.deepEqual(s.tabs.filter(t=>t.bookmarkId).map(t=>t.id).sort(),[a.id,b.id,child.id].sort())
  const branch=folder.children.find(n=>!n.url);assert.deepEqual(branch.children.map(n=>n.url),[a.url,child.url]);assert.ok(folder.children.some(n=>n.url===b.url))
  assert.equal(s.tabs.find(t=>t.id===b.id).active,true);assert.equal(s.tabs.find(t=>t.id===child.id).parentId,a.id)
  assert.equal(projectTabs(s.tabs).roots.length,0);assert.equal(projectTabs(s.tabs).children.has(a.id),false)
  // Preserve the original bookmark URL on re-grouping an attached tab after navigation.
  await f.api.tabs.update(a.id,{url:'https://example.org/navigated'});await f.settle()
  await f.cmd(id,'groupTabs',{tabIds:[a.id],name:'Moved'});await f.settle();s=await f.state(id)
  const movedBranch=s.root.children[0].children.find(n=>n.id===branch.id).children.find(n=>n.title==='Moved').children[0];const moved=movedBranch.children[0];assert.equal(moved.url,a.url);assert.equal(movedBranch.children[1].url,child.url)
  assert.equal(s.tabs.find(t=>t.id===a.id).bookmarkId,moved.id);assert.equal(s.tabs.find(t=>t.id===a.id).url,'https://example.org/navigated')
})
test('saving a tab to the collapsed shelf reveals it rather than closing it',async()=>{
  const f=await fixture(), id=f.first.id;const a=(await f.state(id)).tabs[0]
  await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://active.example/',active:true});await f.settle()
  await f.cmd(id,'saveTabs',{tabIds:[a.id]});await f.settle();const s=await f.state(id)
  assert.equal(s.workspace.bookmarksVisible,true);assert.equal(s.tabs.length,2);assert.ok(s.tabs.find(t=>t.id===a.id).bookmarkId)
})
test('bulk group rejects wrong-container selections but preserves duplicate pages',async()=>{
  const f=await fixture(), id=f.first.id;const a=(await f.state(id)).tabs[0]
  // The diagnostics pause deliberately leaves the mismatched tab in place.
  await f.cmd(id,'navigationSafeMode',{enabled:true})
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:'firefox-default',url:'https://b.example/',active:false})
  const dup=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:a.url,active:false});await f.settle()
  await assert.rejects(f.cmd(id,'groupTabs',{tabIds:[a.id,b.id],name:'Bad'}),/workspace identity/);assert.match(String(f.errors.pop()),/workspace identity/)
  assert.equal((await f.state(id)).root.children.length,0)
  await f.cmd(id,'saveSelection',{tabIds:[a.id,dup.id],name:'Duplicate pages'});await f.settle();const s=await f.state(id);assert.equal(s.root.children[0].children.length,2);assert.ok(s.tabs.find(t=>t.id===a.id).bookmarkId!==s.tabs.find(t=>t.id===dup.id).bookmarkId);assert.equal(s.tabs.length,3);assert.equal(s.tabs.find(t=>t.id===b.id).bookmarkId,null)
})
test('bulk group rolls back partial bookmark writes and leaves original live tabs intact',async()=>{
  const f=await fixture(), id=f.first.id;const a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://b.example/',active:true});await f.settle()
  const create=f.api.bookmarks.create;f.api.bookmarks.create=async info=>{if(info.url===b.url)throw Error('Write failed');return create(info)}
  await assert.rejects(f.cmd(id,'groupTabs',{tabIds:[a.id,b.id],name:'Failed group'}),/Write failed/)
  const s=await f.state(id);assert.equal(s.root.children.length,0);assert.equal(s.tabs.length,2);assert.ok(s.tabs.every(t=>!t.bookmarkId))
})

test('bookmark shortcut toggles nested live bookmarks without closing or navigating the tab',async()=>{
  const f=await fixture(), id=f.first.id;let s=await f.state(id);const t=await f.api.tabs.get(s.tabs[0].id)
  let opened=0;f.api.sidebarAction.open=async()=>{opened++}
  f.api.commands.onCommand.emit('workspace_save_active_tab',t);await f.settle();s=await f.state(id)
  assert.equal(opened,0);assert.equal(s.workspace.bookmarksVisible,true);assert.equal(s.tabs.length,1)
  const bookmarkId=s.root.children[0].id;assert.equal(s.tabs[0].bookmarkId,bookmarkId)
  await f.cmd(id,'groupTabs',{tabIds:[t.id],name:'Nested'});await f.cmd(id,'toggle')
  await f.api.tabs.update(t.id,{url:'https://example.org/navigated'});await f.settle()
  f.api.commands.onCommand.emit('workspace_save_active_tab',t);await f.settle();s=await f.state(id)
  assert.equal(opened,0);assert.equal(s.workspace.bookmarksVisible,false);assert.equal(s.root.children.length,1)
  assert.equal(s.root.children[0].title,'Nested');assert.equal(s.root.children[0].children.length,0)
  assert.equal(f.nodes.get(bookmarkId).parentId,f.storage[STORAGE_KEY].deletedFoldersId);assert.equal(s.tabs[0].bookmarkId,null)
  assert.equal(s.tabs[0].id,t.id);assert.equal(s.tabs[0].url,'https://example.org/navigated')
  assert.equal(s.tabs[0].active,true)
  f.api.commands.onCommand.emit('workspace_save_active_tab',t);await f.settle();s=await f.state(id)
  assert.equal(s.workspace.bookmarksVisible,true);assert.equal(s.tabs[0].id,t.id)
  assert.equal(s.root.children.find(b=>b.url)?.url,'https://example.org/navigated')
})
test('bookmark shortcut uses keypress window and tab even if a different window has focus',async()=>{
  const f=await fixture(), id=f.first.id;const a=await f.api.tabs.get((await f.state(id)).tabs[0].id)
  const other=f.addWindow({url:'https://other.example/',cookieStoreId:f.identity.cookieStoreId});await f.settle()
  f.api.commands.onCommand.emit('workspace_save_active_tab',a);await f.settle()
  assert.equal((await f.state(id)).root.children.length,1);assert.equal((await f.state(other.id)).root.children.length,0)
  f.api.commands.onCommand.emit('workspace_toggle_bookmarks',a);await f.settle()
  assert.equal((await f.state(id)).workspace.bookmarksVisible,false);assert.equal((await f.state(other.id)).workspace.bookmarksVisible,false)
})
test('save shortcut leaves blank tabs and private windows unchanged',async()=>{
  const f=await fixture(), id=f.first.id;await f.cmd(id,'newTab');await f.settle()
  const a=(await f.state(id)).tabs.find(t=>t.active)
  await assert.rejects(f.cmd(id,'saveActiveTab',{tabId:a.id}),/No pages to save/)
  const before=await f.state(id);assert.equal(before.root.children.length,0)
  const privateWin=f.addWindow({incognito:true,url:'https://private.example/'});await f.controller.idle()
  let opened=0;f.api.sidebarAction.open=async()=>{opened++}
  const privateTab=(await f.api.tabs.query({windowId:privateWin.id}))[0]
  f.api.commands.onCommand.emit('workspace_save_active_tab',{...privateTab,incognito:true});await f.controller.idle()
  assert.equal(opened,0);assert.equal((await f.state(privateWin.id)).unmanaged,true)
})


test('selecting an open workspace focuses its existing window and removes only the empty provisional workspace',async()=>{
  const f=await fixture(), id=f.first.id;let s=await f.state(id);await f.cmd(id,'rename',{name:'Project'});await f.cmd(id,'saveActiveTab');await f.settle();s=await f.state(id)
  const fresh=f.addWindow();await f.settle();const placeholder=await f.state(fresh.id)
  await f.cmd(fresh.id,'restore',{workspaceId:s.workspace.id});await f.settle()
  assert.equal(f.wins.has(fresh.id),false);assert.equal((await f.api.windows.getLastFocused()).id,id)
  assert.equal(f.nodes.has(placeholder.root.id),false);assert.equal(Object.keys(f.storage[STORAGE_KEY].workspaces).length,1)
  const after=await f.state(id);assert.equal(after.workspace.id,s.workspace.id);assert.deepEqual(after.root,s.root);assert.deepEqual(after.tabs,s.tabs)
})
test('focusing an open workspace from a populated window preserves both independent workspaces',async()=>{
  const f=await fixture(), id=f.first.id;const target=await f.state(id)
  const second=f.addWindow({url:'https://another.example/',cookieStoreId:f.identity.cookieStoreId});await f.settle();const before=await f.state(second.id)
  await f.cmd(second.id,'restore',{workspaceId:target.workspace.id});await f.settle()
  assert.equal(f.wins.size,2);assert.equal((await f.api.windows.getLastFocused()).id,id)
  const after=await f.state(second.id);assert.equal(after.workspace.id,before.workspace.id);assert.deepEqual(after.tabs,before.tabs)
})
test('a failed individual window lookup cannot cause another owner to be bound',async()=>{
  const f=await fixture(), id=f.first.id;const target=await f.state(id);const fresh=f.addWindow();await f.settle()
  const get=f.api.windows.get;f.api.windows.get=async key=>{if(key===id)throw Error('Transient lookup failure');return get(key)}
  await f.cmd(fresh.id,'restore',{workspaceId:target.workspace.id});await f.settle()
  assert.equal(f.wins.size,1);assert.equal(f.wins.has(id),true);assert.equal(f.sessionWindows.get(id)[WINDOW_KEY],target.workspace.id)
})
test('simultaneous restore requests for a closed workspace produce one live window',async()=>{
  const f=await fixture(), id=f.first.id;const target=await f.state(id);await f.cmd(id,'closeWorkspace');await f.settle()
  const a=f.addWindow(), b=f.addWindow();await f.settle()
  await Promise.all([f.cmd(a.id,'restore',{workspaceId:target.workspace.id}),f.cmd(b.id,'restore',{workspaceId:target.workspace.id})]);await f.settle()
  assert.equal(f.wins.size,1);assert.equal((await f.state(a.id)).workspace.id,target.workspace.id);assert.equal(f.wins.has(b.id),false)
  assert.equal(Object.keys(f.storage[STORAGE_KEY].workspaces).length,1)
})
test('duplicate native window session IDs are assigned separate workspace folders',async()=>{
  const f=await fixture(), target=await f.state(f.first.id);const dup=f.addWindow({storedId:target.workspace.id,url:'https://duplicate.example/',cookieStoreId:f.identity.cookieStoreId});await f.settle()
  const after=await f.state(dup.id);assert.notEqual(after.workspace.id,target.workspace.id);assert.notEqual(after.root.id,target.root.id)
  assert.equal(f.sessionWindows.get(dup.id)[WINDOW_KEY],after.workspace.id);assert.equal((await f.state(f.first.id)).workspace.id,target.workspace.id)
})
test('deleting a closed workspace recursively removes its bookmarks and snapshot, not its shared container or other workspaces',async()=>{
  const f=await fixture(),id=f.first.id;let s=await f.state(id);await f.cmd(id,'groupTabs',{tabIds:[s.tabs[0].id],name:'Nested'});await f.settle();s=await f.state(id)
  const doomedIds=[s.root.id,s.root.children[0].id,s.root.children[0].children[0].id]
  const other=f.addWindow({url:'https://other.example/',cookieStoreId:f.identity.cookieStoreId});await f.settle();await f.cmd(other.id,'saveActiveTab');await f.settle();const keep=await f.state(other.id)
  await f.cmd(id,'closeWorkspace');await f.settle();await f.cmd(other.id,'deleteWorkspace',{workspaceId:s.workspace.id,confirmed:true});await f.settle()
  assert.equal(f.storage[STORAGE_KEY].workspaces[s.workspace.id],undefined);assert.ok(doomedIds.every(bid=>!f.nodes.has(bid)))
  assert.deepEqual((await f.state(other.id)).root,{...keep.root,index:0});assert.ok(f.identities.has(f.identity.cookieStoreId));assert.equal((await f.state(other.id)).workspaces.length,0)
})
test('deleting the current workspace closes its window and removes its native folder and snapshot',async()=>{
  const f=await fixture(),id=f.first.id;await f.cmd(id,'saveActiveTab');await f.settle();const s=await f.state(id)
  const other=f.addWindow();await f.settle();await f.cmd(id,'deleteWorkspace',{workspaceId:s.workspace.id,confirmed:true});await f.settle()
  assert.equal(f.wins.has(id),false);assert.equal(f.wins.has(other.id),true);assert.equal(f.nodes.has(s.root.id),false);assert.equal(f.storage[STORAGE_KEY].workspaces[s.workspace.id],undefined)
  assert.ok(!(await f.state(other.id)).workspaces.some(w=>w.id===s.workspace.id));assert.ok(f.identities.has(f.identity.cookieStoreId))
})
test('deletion requires confirmation and refuses an open workspace owned by a different window',async()=>{
  const f=await fixture(),id=f.first.id;await f.cmd(id,'saveActiveTab');await f.settle();const s=await f.state(id)
  const other=f.addWindow();await f.settle();await assert.rejects(f.cmd(id,'deleteWorkspace',{workspaceId:s.workspace.id}),/Confirm permanent/)
  await assert.rejects(f.cmd(other.id,'deleteWorkspace',{workspaceId:s.workspace.id,confirmed:true}),/Focus that workspace/)
  assert.equal(f.wins.size,2);assert.ok(f.nodes.has(s.root.id));assert.ok(f.nodes.has(s.root.children[0].id));assert.ok(f.storage[STORAGE_KEY].workspaces[s.workspace.id])
})
test('deletion refuses a moved folder or a folder containing another registered workspace',async()=>{
  const f=await fixture(),id=f.first.id;const s=await f.state(id);const other=f.addWindow();await f.settle();const b=await f.state(other.id)
  await f.api.bookmarks.move(b.root.id,{parentId:s.root.id})
  await assert.rejects(f.cmd(id,'deleteWorkspace',{workspaceId:s.workspace.id,confirmed:true}),/Another workspace uses/)
  await assert.rejects(f.cmd(other.id,'deleteWorkspace',{workspaceId:b.workspace.id,confirmed:true}),/moved outside Workspaces/)
  assert.equal(f.wins.size,2);assert.ok(f.nodes.has(s.root.id));assert.ok(f.nodes.has(b.root.id))
})
test('if recursive bookmark deletion fails, retain workspace metadata instead of reporting success',async()=>{
  const f=await fixture(),id=f.first.id;await f.cmd(id,'saveActiveTab');await f.settle();const s=await f.state(id)
  const other=f.addWindow();await f.settle();await f.cmd(id,'closeWorkspace');await f.settle()
  f.api.bookmarks.removeTree=async()=>{throw Error('Bookmark write failed')}
  await assert.rejects(f.cmd(other.id,'deleteWorkspace',{workspaceId:s.workspace.id,confirmed:true}),/Bookmark write failed/)
  assert.ok(f.storage[STORAGE_KEY].workspaces[s.workspace.id]);assert.ok(f.nodes.has(s.root.children[0].id))
})

test('clicking a live bookmark from an ordinary tab activates the same tab ID without navigating',async()=>{
  const f=await fixture(), id=f.first.id, a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:a.id});await f.settle()
  const bookmark=(await f.state(id)).root.children[0]
  await f.api.tabs.update(a.id,{url:'https://example.org/another-page'});await f.settle()
  const other=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://ordinary.example/',active:true});await f.settle()
  const create=f.api.tabs.create, update=f.api.tabs.update, calls=[]
  f.api.tabs.create=async info=>{calls.push(['create',info]);return create(info)}
  f.api.tabs.update=async (tabId,info)=>{calls.push(['update',tabId,info]);return update(tabId,info)}
  await f.cmd(id,'activate',{tabId:a.id,bookmarkId:bookmark.id});await f.settle()
  let s=await f.state(id)
  assert.deepEqual(calls,[['update',a.id,{active:true}]])
  assert.equal(s.tabs.length,2);assert.equal(s.tabs.find(t=>t.active).id,a.id)
  assert.equal(s.tabs.find(t=>t.id===a.id).url,'https://example.org/another-page')
  assert.equal(s.root.children[0].url,a.url)
  await f.cmd(id,'activate',{tabId:other.id});await f.settle();calls.length=0
  await f.cmd(id,'openBookmark',{bookmarkId:bookmark.id});await f.settle()
  assert.deepEqual(calls,[['update',a.id,{active:true}]])
})

test('restricted Firefox pages remain reachable after bookmark collapse; switching back never attempts to reopen the URL',async()=>{
  const f=await fixture(), id=f.first.id, a=(await f.state(id)).tabs[0]
  const privileged='about:debugging#/runtime/this-firefox'
  await f.api.tabs.update(a.id,{url:privileged});await f.settle()
  const bookmark=f.seedLegacyBookmark({parentId:(await f.state(id)).root.id,title:'Legacy debugging bookmark',url:privileged});await f.settle()
  await f.cmd(id,'openBookmark',{bookmarkId:bookmark.id});if(!(await f.state(id)).workspace.bookmarksVisible)await f.cmd(id,'toggle');await f.settle()
  const other=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://ordinary.example/',active:true});await f.settle()
  const create=f.api.tabs.create;f.api.tabs.create=async info=>{if(info.url===privileged)throw Error(`Illegal URL: ${privileged}`);return create(info)}
  await f.cmd(id,'toggle');await f.settle()
  let s=await f.state(id)
  assert.equal(s.workspace.bookmarksVisible,false);assert.equal(s.tabs.length,2)
  const collapsed=projectTabs(s.tabs,{shelfVisible:false})
  assert.equal(collapsed.attached.size,0);assert.ok(collapsed.roots.some(t=>t.id===a.id))
  await f.cmd(id,'activate',{tabId:a.id,bookmarkId:bookmark.id});await f.settle()
  s=await f.state(id);assert.equal(s.tabs.find(t=>t.active).id,a.id)
  assert.equal(projectTabs(s.tabs,{shelfVisible:false}).attached.get(bookmark.id).id,a.id)
  await f.cmd(id,'activate',{tabId:other.id});await f.cmd(id,'toggle');await f.settle()
  await f.cmd(id,'openBookmark',{bookmarkId:bookmark.id});await f.settle()
  assert.equal((await f.state(id)).tabs.find(t=>t.active).id,a.id)
})

test('collapse also preserves an HTTP bookmark whose live tab has navigated to a protected page',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveActiveTab');await f.settle()
  await f.api.tabs.update(a.id,{url:'about:config'});await f.settle()
  const web=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://web.example/',active:true});await f.settle()
  await f.cmd(id,'saveActiveTab');await f.settle()
  await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://ordinary.example/',active:true});await f.settle()
  await f.cmd(id,'toggle');await f.settle()
  const s=await f.state(id)
  assert.ok(s.tabs.some(t=>t.id===a.id));assert.ok(s.tabs.find(t=>t.id===web.id).discarded)
  assert.equal(s.root.children.length,2)
})

test('closed restricted bookmark explains the Firefox limitation and reattaches a manually reopened page',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  const privileged='about:debugging#/runtime/this-firefox'
  await f.api.tabs.update(a.id,{url:privileged});await f.settle()
  const bookmark=f.seedLegacyBookmark({parentId:(await f.state(id)).root.id,title:'Legacy debugging bookmark',url:privileged});await f.settle()
  await f.cmd(id,'openBookmark',{bookmarkId:bookmark.id});if(!(await f.state(id)).workspace.bookmarksVisible)await f.cmd(id,'toggle');await f.settle()
  await f.cmd(id,'newTab');await f.cmd(id,'closeTab',{tabId:a.id});await f.settle()
  const create=f.api.tabs.create;f.api.tabs.create=async info=>{if(info.url===privileged)throw Error(`Illegal URL: ${privileged}`);return create(info)}
  await assert.rejects(f.cmd(id,'openBookmark',{bookmarkId:bookmark.id}),/Remove the bookmark without opening it/)
  const manual=await create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:privileged,active:true})
  await f.controller.idle();await f.cmd(id,'openBookmark',{bookmarkId:bookmark.id});await f.controller.idle()
  const s=await f.state(id);assert.equal(s.tabs.find(t=>t.active).id,manual.id);assert.equal(s.tabs.find(t=>t.id===manual.id).bookmarkId,bookmark.id)
})

test('stale live-bookmark rows cannot activate unrelated or detached tabs',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveActiveTab');await f.settle()
  const bookmark=(await f.state(id)).root.children[0]
  const other=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://ordinary.example/',active:true});await f.settle()
  await f.cmd(id,'detach',{tabId:a.id});await f.settle()
  await assert.rejects(f.cmd(id,'activate',{tabId:a.id,bookmarkId:bookmark.id}),/live bookmark has changed/)
  assert.equal((await f.state(id)).tabs.find(t=>t.active).id,other.id)
})

test('unnamed workspaces receive unique persistent numbers, even after rename or deletion', async()=>{
  const f=await fixture(), first=f.first.id
  let s=await f.state(first)
  assert.equal(s.workspace.name,'Untitled workspace 1');assert.equal(s.root.title,s.workspace.name)
  const second=f.addWindow();await f.settle();s=await f.state(second.id)
  assert.equal(s.workspace.name,'Untitled workspace');assert.equal(f.storage[STORAGE_KEY].nextUntitledNumber,2)
  await f.cmd(second.id,'initialize',{name:''});await f.settle();s=await f.state(second.id)
  assert.equal(s.workspace.name,'Untitled workspace 2');assert.equal(s.root.title,s.workspace.name)
  await f.cmd(first,'rename',{name:'Project'});await f.settle()
  await f.cmd(second.id,'deleteWorkspace',{workspaceId:s.workspace.id,confirmed:true});await f.settle()
  const third=f.addWindow();await f.settle();await f.cmd(third.id,'initialize',{name:''});await f.settle();s=await f.state(third.id)
  assert.equal(s.workspace.name,'Untitled workspace 3');assert.equal(f.storage[STORAGE_KEY].nextUntitledNumber,4)
  await f.cmd(first,'rename',{name:'Untitled workspace 12'});await f.settle()
  const fourth=f.addWindow();await f.settle();await f.cmd(fourth.id,'initialize',{name:''});await f.settle();s=await f.state(fourth.id)
  assert.equal(s.workspace.name,'Untitled workspace 13')
})

test('opening, dismissing and restoring picker windows never advances the untitled counter',async()=>{
  const f=await fixture(), id=(await f.state(f.first.id)).workspace.id
  const next=()=>f.storage[STORAGE_KEY].nextUntitledNumber
  assert.equal(next(),2)
  for(let i=0;i<2;i++){
    const picker=f.addWindow();await f.settle()
    assert.equal((await f.state(picker.id)).workspace.name,'Untitled workspace');assert.equal(next(),2)
    await f.cmd(picker.id,'restore',{workspaceId:id});await f.settle()
    assert.equal(next(),2);assert.equal(Object.keys(f.storage[STORAGE_KEY].workspaces).length,1)
  }
  const unused=f.addWindow();await f.settle();await f.cmd(unused.id,'closeWorkspace');await f.settle();assert.equal(next(),2)
  await f.cmd(f.first.id,'closeWorkspace');await f.settle()
  const picker=f.addWindow();await f.settle();await f.cmd(picker.id,'restore',{workspaceId:id});await f.settle()
  assert.equal(next(),2);assert.equal(Object.keys(f.storage[STORAGE_KEY].workspaces).length,1)
})

test('concurrent pickers are numbered in commitment order; named workspaces use no number',async()=>{
  const f=await fixture(), a=f.addWindow(), b=f.addWindow(), c=f.addWindow();await f.settle()
  const next=()=>f.storage[STORAGE_KEY].nextUntitledNumber
  assert.equal(next(),2)
  await f.cmd(c.id,'initialize',{name:'Named project'});await f.settle();assert.equal(next(),2)
  await f.cmd(b.id,'initialize',{name:''});await f.settle()
  let s=await f.state(b.id);assert.equal(s.workspace.name,'Untitled workspace 2');assert.equal(s.root.title,s.workspace.name)
  await f.cmd(a.id,'initialize',{name:''});await f.settle()
  s=await f.state(a.id);assert.equal(s.workspace.name,'Untitled workspace 3');assert.equal(s.root.title,s.workspace.name);assert.equal(next(),4)
})

test('browsing without the picker and saving bookmark-only content both commit a name',async()=>{
  const f=await fixture(), direct=f.addWindow();await f.settle()
  const tab=(await f.state(direct.id)).tabs[0]
  await f.api.tabs.update(tab.id,{url:'https://example.com/direct'});await f.settle()
  let s=await f.state(direct.id);assert.equal(s.workspace.name,'Untitled workspace 2');assert.equal(s.root.title,s.workspace.name);assert.equal(s.workspace.fresh,false)
  const saved=f.addWindow();await f.settle();await f.cmd(saved.id,'folder',{name:'Saved links'});await f.settle()
  s=await f.state(saved.id);assert.equal(s.workspace.name,'Untitled workspace 3');assert.equal(s.root.title,s.workspace.name);assert.equal(s.root.children[0].title,'Saved links');assert.equal(f.storage[STORAGE_KEY].nextUntitledNumber,4)
})

test('pending untitled names survive a controller restart without consuming a number',async()=>{
  const f=await fixture(), picker=f.addWindow();await f.settle();const pending=await f.state(picker.id)
  const r=mockBrowser();for(const [id,node] of f.nodes)r.nodes.set(id,clone(node));r.storage[STORAGE_KEY]=clone(f.storage[STORAGE_KEY])
  for(const [id,identity] of f.identities)r.identities.set(id,clone(identity))
  const w=r.addWindow({emit:false,storedId:pending.workspace.id,url:r.api.runtime.getURL('workspace/setup.html'),cookieStoreId:pending.workspace.containerId})
  const c=createWorkspaceController(r.api,{uuid:()=> 'new-id'});await c.start();await c.idle()
  assert.equal((await c.command(w.id,'state')).workspace.name,'Untitled workspace');assert.equal(r.storage[STORAGE_KEY].nextUntitledNumber,2)
  await c.command(w.id,'initialize',{name:''});await c.idle()
  const s=await c.command(w.id,'state');assert.equal(s.workspace.name,'Untitled workspace 2');assert.equal(s.root.title,s.workspace.name);assert.equal(r.storage[STORAGE_KEY].nextUntitledNumber,3)
})

test('migrate old unnamed workspaces without replacing their IDs or bookmark trees, and preserve the counter on restart',async()=>{
  const m=mockBrowser(), root=await m.api.bookmarks.create({parentId:'unfiled_____',title:'Workspaces'})
  const make=async(id,name,status)=>{
    const folder=await m.api.bookmarks.create({parentId:root.id,title:name})
    return {id,name,status,folderId:folder.id,containerId:'firefox-default',fresh:false,bookmarksVisible:false,expanded:[],snapshot:[],updated:1}
  }
  const one=await make('legacy-1','Untitled workspace','closed'), two=await make('legacy-2','Untitled workspace','archived'), named=await make('named','Project','closed'), numbered=await make('numbered','Untitled workspace 7','closed')
  const b=await m.api.bookmarks.create({parentId:one.folderId,title:'Keep',url:'https://example.com/'})
  m.storage[STORAGE_KEY]={version:1,rootId:root.id,workspaces:{[one.id]:one,[two.id]:two,[named.id]:named,[numbered.id]:numbered}}
  const win=m.addWindow({emit:false,storedId:one.id,url:'https://example.com/'})
  const c=createWorkspaceController(m.api,{uuid:()=> 'new-id'})
  await c.start();await c.idle()
  const s=await c.command(win.id,'state')
  assert.equal(s.workspace.id,one.id);assert.equal(s.workspace.name,'Untitled workspace 8');assert.equal(s.root.id,one.folderId);assert.equal(s.root.title,s.workspace.name);assert.equal(s.root.children[0].id,b.id)
  const saved=m.storage[STORAGE_KEY]
  assert.equal(saved.workspaces[two.id].name,'Untitled workspace 9');assert.equal(saved.workspaces[two.id].status,'archived');assert.equal(saved.workspaces[named.id].name,'Project');assert.equal(saved.nextUntitledNumber,10)
  // A new background controller uses the saved registry, with fresh event listeners.
  const r=mockBrowser();for(const [id,node] of m.nodes)r.nodes.set(id,clone(node));r.storage[STORAGE_KEY]=clone(saved)
  const restored=r.addWindow({emit:false,storedId:one.id,url:'https://example.com/'})
  const next=r.addWindow({emit:false,url:'about:newtab'})
  const c2=createWorkspaceController(r.api,{uuid:()=> 'new-id'})
  await c2.start();await c2.idle()
  assert.equal((await c2.command(restored.id,'state')).workspace.name,'Untitled workspace 8')
  assert.equal((await c2.command(next.id,'state')).workspace.name,'Untitled workspace 10')
})

test('move selected same-identity tabs to a new workspace without reloading; keep the source window and subtree', async()=>{
  const f=await fixture(), id=f.first.id, a=(await f.state(id)).tabs[0]
  await f.cmd(id,'newTab',{parentId:a.id});await f.settle()
  const child=(await f.state(id)).tabs.find(t=>t.id!==a.id)
  await f.api.tabs.update(child.id,{url:'https://example.org/child'});await f.settle()
  await f.cmd(id,'transfer',{tabIds:[a.id,child.id]});await f.settle()
  const destId=[...f.wins.keys()].find(x=>x!==id), target=await f.state(destId), src=await f.state(id)
  assert.equal(target.workspace.containerId,f.identity.cookieStoreId)
  assert.notEqual(target.workspace.id,src.workspace.id)
  assert.deepEqual(new Set(target.tabs.map(t=>t.id)),new Set([a.id,child.id]))
  assert.equal(target.tabs.find(t=>t.id===child.id).parentId,a.id)
  assert.equal(src.tabs.length,1);assert.ok(src.tabs[0].url.startsWith('about:'))
})

test('change identity recreates live tabs and preserves bookmark URLs, active tab and tree',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveActiveTab');await f.settle()
  const bookmark=(await f.state(id)).root.children[0]
  await f.api.tabs.update(a.id,{url:'https://example.org/navigated'});await f.settle()
  await f.cmd(id,'newTab',{parentId:a.id});await f.settle()
  const child=(await f.state(id)).tabs.find(t=>t.id!==a.id)
  await f.api.tabs.update(child.id,{url:'https://example.org/child'});await f.settle()
  const other=await f.api.contextualIdentities.create({name:'Other'})
  await f.cmd(id,'changeIdentity',{containerId:other.cookieStoreId});await f.settle()
  const s=await f.state(id), newParent=s.tabs.find(t=>t.bookmarkId===bookmark.id),newChild=s.tabs.find(t=>t.url.endsWith('/child'))
  assert.equal(s.workspace.containerId,other.cookieStoreId);assert.equal(s.tabs.length,2)
  assert.ok(s.tabs.every(t=>t.cookieStoreId===other.cookieStoreId));assert.ok(!f.tabs.has(a.id)&&!f.tabs.has(child.id))
  assert.equal(newParent.url,'https://example.org/navigated');assert.equal(s.root.children[0].url,bookmark.url)
  assert.equal(newChild.parentId,newParent.id);assert.equal(newChild.active,true)
})

test('transfer live bookmarks to existing other-identity workspace without changing saved URL',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveActiveTab');await f.settle();const bookmark=(await f.state(id)).root.children[0]
  await f.api.tabs.update(a.id,{url:'https://example.org/current'});await f.settle()
  const second=f.addWindow();await f.settle();await f.cmd(second.id,'initialize',{newIdentity:'Other'});await f.settle()
  const target=(await f.state(second.id)).workspace
  await f.cmd(id,'transfer',{tabIds:[a.id],workspaceId:target.id});await f.settle()
  const s=await f.state(second.id),src=await f.state(id),t=s.tabs.find(x=>x.bookmarkId===bookmark.id)
  assert.equal(s.workspace.id,target.id);assert.equal(f.wins.size,2);assert.ok(t)
  assert.notEqual(t.id,a.id);assert.equal(t.cookieStoreId,target.containerId);assert.equal(t.url,'https://example.org/current')
  assert.equal(s.root.children.find(b=>b.id===bookmark.id).url,bookmark.url);assert.equal(src.root.children.length,0)
})

test('nested folder promotion creates a window named after the folder and preserves native IDs and live descendants',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'groupTabs',{tabIds:[a.id],name:'Project'});await f.settle()
  const folder=(await f.state(id)).root.children[0], bookmark=folder.children[0]
  await f.cmd(id,'folder',{name:'Nested',parentId:folder.id});await f.settle()
  const nested=(await f.state(id)).root.children[0].children.find(b=>b.title==='Nested')
  await f.cmd(id,'moveBookmark',{bookmarkId:bookmark.id,parentId:nested.id});await f.settle()
  await f.cmd(id,'newTab',{parentId:a.id});await f.settle()
  const child=(await f.state(id)).tabs.find(t=>t.id!==a.id)
  await f.cmd(id,'transfer',{folderId:folder.id});await f.settle()
  const destId=[...f.wins.keys()].find(x=>x!==id),s=await f.state(destId),src=await f.state(id)
  assert.equal(s.workspace.name,'Project');assert.equal(s.root.id,folder.id)
  assert.equal(s.root.children[0].id,nested.id);assert.equal(s.root.children[0].children[0].id,bookmark.id)
  assert.equal(s.tabs.find(t=>t.id===a.id).bookmarkId,bookmark.id);assert.equal(s.tabs.find(t=>t.id===child.id).parentId,a.id)
  assert.equal(src.root.children.length,0)
})

test('move folder into another folder and refuse cycles; transfer a closed folder to an existing closed workspace',async()=>{
  const f=await fixture(),id=f.first.id
  await f.cmd(id,'folder',{name:'One'});await f.cmd(id,'folder',{name:'Two'});await f.settle()
  const [one,two]=(await f.state(id)).root.children
  await f.cmd(id,'moveBookmark',{bookmarkId:two.id,parentId:one.id});await f.settle()
  assert.equal((await f.state(id)).root.children[0].children[0].id,two.id)
  await assert.rejects(f.cmd(id,'moveBookmark',{bookmarkId:one.id,parentId:two.id}),/into itself/)
  // Expected rejection is logged by the mock background; use idle rather than settle.
  const w=f.addWindow();await f.controller.idle();await f.cmd(w.id,'initialize',{name:'Destination'});await f.controller.idle()
  // Retain a meaningful tab so the destination is not automatically cleaned up.
  await f.api.tabs.update((await f.state(w.id)).tabs[0].id,{url:'https://destination.example/'});await f.controller.idle()
  const dest=(await f.state(w.id)).workspace;await f.cmd(w.id,'closeWorkspace');await f.controller.idle()
  await f.cmd(id,'transfer',{folderId:one.id,workspaceId:dest.id});await f.controller.idle()
  const destId=[...f.wins.keys()].find(x=>x!==id),s=await f.state(destId)
  assert.equal(s.workspace.id,dest.id);assert.equal(s.root.children[0].id,one.id);assert.equal(s.root.children[0].children[0].id,two.id)
  assert.equal((await f.state(id)).root.children.length,0)
})

test('changing identity with non-management restricted URLs is refused before altering tabs',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.api.tabs.update(a.id,{url:'file:///private/document.html'});await f.settle()
  const before=await f.state(id)
  await assert.rejects(f.cmd(id,'changeIdentity',{containerId:'firefox-default'}),/Cannot reopen/)
  const after=await f.state(id)
  assert.equal(after.workspace.containerId,before.workspace.containerId);assert.deepEqual(after.tabs,before.tabs)
})

test('failed cross-identity tab creation preserves source tabs and bookmark tree',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveActiveTab');await f.settle()
  const w=f.addWindow();await f.settle();await f.cmd(w.id,'initialize',{newIdentity:'Other'});await f.settle()
  const dest=(await f.state(w.id)).workspace,before=await f.state(id),create=f.api.tabs.create
  f.api.tabs.create=async info=>{if(info.windowId===w.id&&info.url==='https://example.org/')throw Error('Injected creation error');return create(info)}
  await assert.rejects(f.cmd(id,'transfer',{tabIds:[a.id],workspaceId:dest.id}),/Injected creation error/)
  await f.controller.idle();const after=await f.state(id)
  assert.equal(after.tabs.length,1);assert.equal(after.tabs[0].id,a.id);assert.equal(after.tabs[0].bookmarkId,before.tabs[0].bookmarkId)
  assert.deepEqual(after.root,before.root);assert.equal((await f.state(w.id)).root.children.length,0)
})

test('reset live bookmark restores original URL on the same tab; Markdown copies saved not navigated URL',async()=>{
  const f=await fixture(), id=f.first.id, tab=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:tab.id});await f.api.tabs.update(tab.id,{url:'https://example.org/changed'});await f.settle()
  assert.equal((await f.cmd(id,'markdown',{tabIds:[tab.id]})).text,'- [https://example.org/](<https://example.org/>)')
  await f.cmd(id,'resetBookmark',{tabId:tab.id});await f.settle()
  assert.equal((await f.api.tabs.get(tab.id)).url,'https://example.org/');assert.equal((await f.state(id)).tabs.length,1)
})
test('Markdown export retains nested folder hierarchy and escapes titles',async()=>{
  const f=await fixture(), id=f.first.id, tab=(await f.state(id)).tabs[0]
  await f.cmd(id,'groupTabs',{tabIds:[tab.id],name:'[Research]'});const s=await f.state(id),folder=s.root.children[0]
  const child=await f.api.bookmarks.create({parentId:folder.id,title:'Sub *folder*'});await f.api.bookmarks.create({parentId:child.id,title:'One\n[link]',url:'https://example.com/a(b)'})
  const {text}=await f.cmd(id,'markdown',{bookmarkId:folder.id})
  assert.match(text,/^- \*\*\\\[Research\\\]\*\*/);assert.ok(text.includes('  - **Sub \\*folder\\***'));assert.ok(text.includes('    - [One \\[link\\]](<https://example.com/a(b)>)'))
})
test('undo explicit tab closure restores native session and bookmark attachment',async()=>{
  const f=await fixture(), id=f.first.id, tab=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:tab.id});const bookmarkId=(await f.state(id)).tabs[0].bookmarkId
  await f.cmd(id,'newTab');await f.cmd(id,'closeTab',{tabId:tab.id});await f.settle();assert.equal((await f.state(id)).undoAvailable,true)
  await f.cmd(id,'undo');await f.settle();const s=await f.state(id)
  assert.equal(s.tabs.length,2);assert.equal(s.tabs.find(t=>t.bookmarkId===bookmarkId).url,tab.url);assert.equal(s.undoAvailable,true) // previous new-tab and bookmark-save edits remain undoable
})
test('undo same-container transfer returns exact tab and bookmark to original folder',async()=>{
  const f=await fixture(), id=f.first.id, tab=(await f.state(id)).tabs[0]
  await f.cmd(id,'groupTabs',{tabIds:[tab.id],name:'Original'});const folder=(await f.state(id)).root.children[0]
  await f.cmd(id,'transfer',{tabIds:[tab.id],name:'Destination'});await f.settle()
  const destId=[...f.wins.keys()].find(x=>x!==id);assert.ok((await f.state(destId)).undoAvailable)
  await f.cmd(destId,'undo');await f.settle()
  assert.equal((await f.api.tabs.get(tab.id)).windowId,id);assert.equal((await f.api.bookmarks.get(folder.children[0].id))[0].parentId,folder.id)
  assert.equal((await f.state(id)).undoAvailable,true) // grouping remains undoable
})
test('undo folder promotion returns the original nested folder and attached live tab',async()=>{
  const f=await fixture(), id=f.first.id, tab=(await f.state(id)).tabs[0]
  await f.cmd(id,'groupTabs',{tabIds:[tab.id],name:'Promoted'});const folder=(await f.state(id)).root.children[0]
  await f.cmd(id,'transfer',{folderId:folder.id});await f.settle();const destId=[...f.wins.keys()].find(x=>x!==id)
  assert.equal((await f.state(destId)).root.id,folder.id)
  await f.cmd(destId,'undo');await f.settle()
  const source=await f.state(id), dest=await f.state(destId)
  assert.equal(source.root.children[0].id,folder.id);assert.equal(source.tabs.find(t=>t.id===tab.id).bookmarkId,folder.children[0].id);assert.notEqual(dest.root.id,folder.id);assert.equal(dest.root.children.length,0)
})
test('undo cross-container transfer recreates tab in original identity and returns its bookmark',async()=>{
  const f=await fixture(), id=f.first.id, t=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:t.id});const bookmark=(await f.state(id)).root.children[0]
  const second=f.addWindow();await f.settle();await f.cmd(second.id,'initialize',{name:'Personal',containerId:'firefox-default'})
  const dest=await f.state(second.id);await f.cmd(id,'transfer',{tabIds:[t.id],workspaceId:dest.workspace.id});await f.settle()
  await f.cmd(second.id,'undo');await f.settle();const s=await f.state(id)
  const restored=s.tabs.find(t=>t.bookmarkId===bookmark.id);assert.ok(restored);assert.equal(restored.cookieStoreId,f.identity.cookieStoreId);assert.notEqual(restored.id,t.id);assert.equal(s.root.children[0].id,bookmark.id)
})
test('undo refuses to move a promoted folder whose contents changed',async()=>{
  const f=await fixture(), id=f.first.id, t=(await f.state(id)).tabs[0]
  await f.cmd(id,'groupTabs',{tabIds:[t.id],name:'Original'});const folder=(await f.state(id)).root.children[0]
  await f.cmd(id,'transfer',{folderId:folder.id});await f.settle();const destId=[...f.wins.keys()].find(x=>x!==id)
  await f.api.bookmarks.create({parentId:folder.id,title:'New work'});await f.settle();await assert.rejects(f.cmd(destId,'undo'),/folder contents changed/)
  assert.equal((await f.api.tabs.get(t.id)).windowId,destId);assert.equal((await f.state(destId)).root.children.length,2)
})
test('idle unloading is opt-in and protects active, audible, pinned, shared, loading, split and recent tabs',async()=>{
  const f=await fixture(), id=f.first.id, now=1_000_000_000, cid=f.identity.cookieStoreId
  const make=opts=>f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://example.net/',lastAccessed:now-60*60000,...opts})
  const eligible=await make({}), protectedTabs=await Promise.all([{pinned:true},{audible:true},{sharingState:{camera:true}},{status:'loading'},{splitViewId:2},{lastAccessed:now-60_000},{autoDiscardable:false},{url:'about:debugging'}].map(make));await f.settle()
  await f.controller.unloadIdle(now);assert.equal((await f.api.tabs.get(eligible.id)).discarded,undefined)
  await f.cmd(id,'unloadPolicy',{minutes:30});await f.controller.unloadIdle(now);await f.settle()
  assert.equal((await f.api.tabs.get(eligible.id)).discarded,true);for(const t of protectedTabs)assert.ok(!(await f.api.tabs.get(t.id)).discarded)
})
test('domain routing only moves the first web navigation of a new tab in the matching identity',async()=>{
  const f=await fixture(), id=f.first.id, cid=f.identity.cookieStoreId
  const second=f.addWindow();await f.settle();await f.cmd(second.id,'initialize',{name:'Docs',containerId:cid});await f.cmd(second.id,'routeDomain',{url:'https://example.net/'})
  const existing=(await f.state(id)).tabs[0];await f.api.tabs.update(existing.id,{url:'https://example.net/already-open'});await f.settle();assert.equal((await f.api.tabs.get(existing.id)).windowId,id)
  const t=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'about:newtab',active:true});await f.settle()
  await f.api.tabs.update(t.id,{url:'https://sub.example.net/new'});await f.settle();assert.equal((await f.api.tabs.get(t.id)).windowId,second.id)
  const third=f.addWindow();await f.settle();await f.cmd(third.id,'initialize',{containerId:'firefox-default'});const isolated=await f.api.tabs.create({windowId:third.id,cookieStoreId:'firefox-default',url:'https://example.net/',active:true});await f.settle();assert.equal((await f.api.tabs.get(isolated.id)).windowId,third.id)
})
test('split members survive collapse and cannot be individually transferred',async()=>{
  const f=await fixture(), id=f.first.id, cid=f.identity.cookieStoreId, first=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:first.id});await f.api.tabs.update(first.id,{splitViewId:7})
  await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://second.example/',active:true,splitViewId:7});await f.settle()
  await f.cmd(id,'toggle');await f.settle();assert.ok((await f.state(id)).tabs.some(t=>t.id===first.id))
  await assert.rejects(f.cmd(id,'transfer',{tabIds:[first.id]}),/Separate the split view/)
})


test('identity changes preserve Firefox management tabs and migrate web tabs with bookmark associations',async()=>{
  const f=await fixture(),id=f.first.id,original=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveActiveTab');await f.settle()
  const b=(await f.state(id)).root.children[0]
  const url='about:debugging#/runtime/this-firefox'
  const debug=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url,active:true});await f.settle()
  const debugBookmark=f.seedLegacyBookmark({parentId:(await f.state(id)).root.id,title:'Legacy debugging bookmark',url});await f.settle()
  await f.cmd(id,'openBookmark',{bookmarkId:debugBookmark.id});await f.settle()
  const create=f.api.tabs.create;f.api.tabs.create=async info=>{if(info.url===url)throw Error('Illegal URL');return create(info)}
  await f.cmd(id,'changeIdentity',{containerId:'firefox-default'});await f.settle()
  let s=await f.state(id)
  assert.equal(s.workspace.containerId,'firefox-default');assert.equal(s.tabs.length,2)
  const kept=s.tabs.find(t=>t.id===debug.id),web=s.tabs.find(t=>t.bookmarkId===b.id)
  assert.equal(kept.cookieStoreId,f.identity.cookieStoreId);assert.equal(kept.bookmarkId,debugBookmark.id);assert.ok(kept.active)
  assert.notEqual(web.id,original.id);assert.equal(web.cookieStoreId,'firefox-default');assert.equal(web.url,original.url)
  await f.cmd(id,'activate',{tabId:web.id});await f.cmd(id,'openBookmark',{bookmarkId:debugBookmark.id});await f.settle()
  assert.ok((await f.state(id)).tabs.find(t=>t.id===debug.id).active)
  // A later ordinary web navigation must not get the management-page exception.
  await f.api.tabs.update(debug.id,{url:'https://private.example/'});await f.settle()
  s=await f.state(id);assert.equal(s.tabs.find(t=>t.id===debug.id).bookmarkId,null)
  assert.equal(matchingTab(s.tabs,{id:'x',url:'https://private.example/'},'firefox-default'),undefined)
  await assert.rejects(f.cmd(id,'saveActiveTab',{tabId:debug.id}),/workspace identity/)
})

test('creating a new identity with only management pages preserves native tabs and supports later new tabs',async()=>{
  const f=await fixture(),id=f.first.id,t=(await f.state(id)).tabs[0]
  await f.api.tabs.update(t.id,{url:'about:addons'});await f.settle();const legacy=f.seedLegacyBookmark({parentId:(await f.state(id)).root.id,title:'Legacy add-ons bookmark',url:'about:addons'});await f.settle();await f.cmd(id,'openBookmark',{bookmarkId:legacy.id});await f.settle()
  await f.cmd(id,'changeIdentity',{name:'Second'});await f.settle()
  let s=await f.state(id);assert.notEqual(s.workspace.containerId,f.identity.cookieStoreId)
  assert.equal(s.tabs.length,1);assert.equal(s.tabs[0].id,t.id);assert.ok(s.tabs[0].bookmarkId)
  const cid=s.workspace.containerId;await f.cmd(id,'newTab');await f.settle()
  s=await f.state(id);assert.equal(s.tabs.find(t=>t.active).cookieStoreId,cid)
})

test('native tab closure removes the live tab but retains the original bookmark and can reopen it',async()=>{
  const f=await fixture(),id=f.first.id,t=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveActiveTab');await f.settle();const bookmark=(await f.state(id)).root.children[0]
  await f.api.tabs.update(t.id,{url:'https://example.org/changed'});await f.settle()
  await f.cmd(id,'newTab');await f.cmd(id,'activate',{tabId:t.id});await f.settle()
  // Native Cmd+W is a Firefox close, not an Arcbery command.
  await f.api.tabs.remove(t.id);await f.settle();let s=await f.state(id)
  assert.ok(!s.tabs.some(t=>t.bookmarkId===bookmark.id))
  assert.equal(s.root.children[0].url,bookmark.url);assert.ok(!f.tabs.has(t.id))
  await f.cmd(id,'openBookmark',{bookmarkId:bookmark.id});await f.settle();s=await f.state(id)
  assert.equal(s.tabs.find(t=>t.bookmarkId===bookmark.id).url,bookmark.url)
})

test('explicit remove-bookmark command preserves the live tab and refuses a stale request',async()=>{
  const f=await fixture(),id=f.first.id,t=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveActiveTab');await f.settle();await f.cmd(id,'removeLiveBookmark',{tabId:t.id});await f.settle()
  let s=await f.state(id);assert.equal(s.root.children.length,0);assert.equal(s.tabs[0].id,t.id);assert.equal(s.tabs[0].bookmarkId,null)
  await assert.rejects(f.cmd(id,'removeLiveBookmark',{tabId:t.id}),/no live bookmark/)
  s=await f.state(id);assert.equal(s.root.children.length,0)
})


test('failed bookmark deletion preserves the live binding and tab',async()=>{
  const f=await fixture(),id=f.first.id,t=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveActiveTab');await f.settle();const before=await f.state(id)
  const move=f.api.bookmarks.move;f.api.bookmarks.move=async (bid,options)=>{if(bid===before.tabs[0].bookmarkId)throw Error('Write failed');return move(bid,options)}
  await assert.rejects(f.cmd(id,'saveActiveTab'),/Write failed/)
  const after=await f.state(id);assert.deepEqual(after.root,before.root);assert.deepEqual(after.tabs,before.tabs)
})


test('closing an unused new workspace removes its empty native root and metadata, even for a unique identity',async()=>{
  const f=await fixture(),win=f.addWindow();await f.settle();await f.cmd(win.id,'initialize',{newIdentity:'Disposable project'});await f.settle()
  const before=await f.state(win.id),cid=before.workspace.containerId
  assert.notEqual(cid,f.identity.cookieStoreId)
  assert.equal(before.workspace.emptyOnClose,true)
  await f.api.windows.remove(win.id);await f.settle()
  assert.equal(f.storage[STORAGE_KEY].workspaces[before.workspace.id],undefined)
  assert.equal(f.nodes.has(before.root.id),false);assert.ok(f.identities.has(cid))
  assert.equal(Object.keys(f.storage[STORAGE_KEY].workspaces).length,1)
})
test('closing a fresh setup window removes the empty workspace but does not delete its inherited identity',async()=>{
  const f=await fixture(),win=f.addWindow();await f.settle();const before=await f.state(win.id)
  assert.equal(before.workspace.emptyOnClose,true)
  await f.cmd(win.id,'closeWorkspace');await f.settle()
  assert.equal(f.storage[STORAGE_KEY].workspaces[before.workspace.id],undefined);assert.ok(f.identities.has(f.identity.cookieStoreId))
})
test('cleanup preserves a workspace with saved bookmarks even when all live tabs are blank',async()=>{
  const f=await fixture(),id=f.first.id,t=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:t.id});await f.cmd(id,'newTab');await f.cmd(id,'closeTab',{tabId:t.id});await f.settle()
  const s=await f.state(id);assert.equal(s.workspace.emptyOnClose,true)
  await f.cmd(id,'closeWorkspace');await f.settle()
  assert.equal(f.storage[STORAGE_KEY].workspaces[s.workspace.id].status,'closed');assert.ok(f.nodes.has(s.root.children[0].id))
})
test('cleanup preserves pending navigations and pinned blank tabs',async()=>{
  const f=await fixture()
  for(const patch of [{pendingUrl:'https://pending.example/'},{pinned:true}]) {
    const w=f.addWindow();await f.settle();await f.cmd(w.id,'initialize',{});await f.settle()
    const t=(await f.state(w.id)).tabs[0];await f.api.tabs.update(t.id,patch);await f.settle()
    const before=await f.state(w.id);assert.equal(before.workspace.emptyOnClose,false)
    await f.cmd(w.id,'closeWorkspace');await f.settle();assert.equal(f.storage[STORAGE_KEY].workspaces[before.workspace.id].status,'closed')
  }
})
test('cleanup refuses to delete a nonempty folder added during close and retains its workspace',async()=>{
  const f=await fixture(),w=f.addWindow();await f.settle();const s=await f.state(w.id)
  const remove=f.api.bookmarks.remove
  f.api.bookmarks.remove=async bid=>{if(bid===s.root.id)await f.api.bookmarks.create({parentId:bid,title:'Added concurrently',url:'https://keep.example/'});return remove(bid)}
  await f.api.windows.remove(w.id);await f.controller.idle()
  assert.equal(f.storage[STORAGE_KEY].workspaces[s.workspace.id].status,'closed');assert.equal((await f.api.bookmarks.getChildren(s.root.id)).length,1)
})
test('navigation immediately before native window close invalidates the empty snapshot',async()=>{
  const f=await fixture(),w=f.addWindow();await f.settle();await f.cmd(w.id,'initialize',{});await f.settle()
  const before=await f.state(w.id);assert.equal(before.workspace.emptyOnClose,true)
  await f.api.tabs.update(before.tabs[0].id,{url:'https://new.example/'});await f.api.windows.remove(w.id);await f.controller.idle()
  assert.ok(f.storage[STORAGE_KEY].workspaces[before.workspace.id]);assert.ok(f.nodes.has(before.root.id))
})
test('move an unopened bookmark by native ID to a new workspace and undo it without opening a tab',async()=>{
  const f=await fixture(),id=f.first.id,s=await f.state(id)
  const b=await f.api.bookmarks.create({parentId:s.root.id,title:'Saved link',url:'https://saved.example/'})
  const another=await f.api.bookmarks.create({parentId:s.root.id,title:'Independent copy',url:b.url});await f.settle()
  await f.cmd(id,'transfer',{bookmarkId:b.id});await f.settle()
  const destId=[...f.wins.keys()].find(x=>x!==id),d=await f.state(destId)
  assert.deepEqual((await f.state(id)).root.children.map(n=>n.id),[another.id]);assert.deepEqual(d.root.children.map(n=>n.id),[b.id])
  assert.equal(d.tabs.some(t=>t.url===b.url),false)
  await f.cmd(destId,'undo');await f.settle()
  assert.deepEqual(new Set((await f.state(id)).root.children.map(n=>n.id)),new Set([another.id,b.id]));assert.equal((await f.state(destId)).root.children.length,0)
})
test('a silently ignored bookmark move is detected and rolls back live tab transfer',async()=>{
  const f=await fixture(),id=f.first.id;await f.cmd(id,'saveActiveTab');await f.settle();const s=await f.state(id),b=s.root.children[0]
  const move=f.api.bookmarks.move
  f.api.bookmarks.move=async (bid,info)=>bid===b.id&&info.parentId!==s.root.id?(await f.api.bookmarks.get(bid))[0]:move(bid,info)
  await assert.rejects(f.cmd(id,'transfer',{tabIds:[s.tabs[0].id]}),/did not move the bookmark/);await f.controller.idle()
  const after=await f.state(id);assert.equal(after.root.children[0].id,b.id);assert.equal(after.tabs[0].bookmarkId,b.id);assert.ok(after.tabs.some(t=>t.id===s.tabs[0].id))
  const destId=[...f.wins.keys()].find(x=>x!==id);assert.equal((await f.state(destId)).root.children.length,0)
})
test('failed second bookmark move rolls back the first move, all tabs and bookmark bindings',async()=>{
  const f=await fixture(),id=f.first.id;await f.cmd(id,'saveActiveTab');await f.settle()
  const t=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://second.example/',active:true});await f.settle();await f.cmd(id,'saveTab',{tabId:t.id});await f.settle()
  const s=await f.state(id),[a,b]=s.root.children,move=f.api.bookmarks.move
  f.api.bookmarks.move=async(bid,info)=>{if(bid===b.id&&info.parentId!==s.root.id)throw Error('Injected bookmark failure');return move(bid,info)}
  await assert.rejects(f.cmd(id,'transfer',{tabIds:s.tabs.map(t=>t.id)}),/Injected bookmark failure/);await f.controller.idle()
  const after=await f.state(id);assert.deepEqual(new Set(after.root.children.map(n=>n.id)),new Set([a.id,b.id]))
  assert.deepEqual(new Set(after.tabs.map(t=>t.bookmarkId)),new Set([a.id,b.id]))
  const destId=[...f.wins.keys()].find(x=>x!==id);assert.equal((await f.state(destId)).root.children.length,0)
})


test('explicit last-tab closure keeps a blank tab for undo, empty window closure still cleans up',async()=>{
  const f=await fixture(),id=f.first.id,s=await f.state(id),remove=f.api.tabs.remove
  f.api.tabs.remove=async ids=>{await remove(ids);if(f.wins.has(id)&&!(await f.api.tabs.query({windowId:id})).length)await f.api.windows.remove(id)}
  await f.cmd(id,'closeTab',{tabId:s.tabs[0].id});await f.settle()
  assert.ok(f.wins.has(id));assert.equal((await f.state(id)).tabs.length,1);assert.ok((await f.state(id)).undoAvailable);await f.cmd(id,'closeWorkspace');await f.settle();assert.equal(f.storage[STORAGE_KEY].workspaces[s.workspace.id],undefined);assert.ok(f.identities.has(f.identity.cookieStoreId))
})
test('explicit last live bookmark closure preserves saved bookmark and keeps a blank tab for undo',async()=>{
  const f=await fixture(),id=f.first.id;await f.cmd(id,'saveActiveTab');await f.settle();const s=await f.state(id),remove=f.api.tabs.remove
  f.api.tabs.remove=async ids=>{await remove(ids);if(f.wins.has(id)&&!(await f.api.tabs.query({windowId:id})).length)await f.api.windows.remove(id)}
  await f.cmd(id,'closeTab',{tabId:s.tabs[0].id});await f.settle()
  const saved=f.storage[STORAGE_KEY].workspaces[s.workspace.id];assert.equal(saved.status,'open');assert.equal(saved.snapshot.length,1);assert.equal(saved.snapshot[0].bookmarkId,null);assert.ok(f.nodes.has(s.root.children[0].id));await f.cmd(id,'undo');await f.settle();assert.equal((await f.state(id)).tabs[0].bookmarkId,s.root.children[0].id)
})


test('collapsing a parent bookmark folder preserves live descendants, nested disclosure, and saved state',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'groupTabs',{tabIds:[a.id],name:'Parent'});await f.settle()
  const parent=(await f.state(id)).root.children[0], bookmark=parent.children[0]
  await f.cmd(id,'folder',{name:'Nested',parentId:parent.id});await f.settle()
  const nested=(await f.state(id)).root.children[0].children.find(b=>b.title==='Nested')
  await f.cmd(id,'moveBookmark',{bookmarkId:bookmark.id,parentId:nested.id});await f.settle()
  await f.cmd(id,'newTab',{parentId:a.id});await f.settle()
  let s=await f.state(id);const ids=s.tabs.map(t=>t.id).sort(),wsId=s.workspace.id
  assert.ok(s.workspace.expanded.includes(parent.id));assert.ok(s.workspace.expanded.includes(nested.id))
  await f.cmd(id,'expand',{bookmarkId:parent.id});await f.settle();s=await f.state(id)
  assert.ok(!s.workspace.expanded.includes(parent.id));assert.ok(s.workspace.expanded.includes(nested.id))
  assert.ok(!f.storage[STORAGE_KEY].workspaces[wsId].expanded.includes(parent.id))
  assert.deepEqual(s.tabs.map(t=>t.id).sort(),ids);assert.equal(s.tabs.find(t=>t.id===a.id).bookmarkId,bookmark.id)
  await f.cmd(id,'activate',{tabId:a.id,bookmarkId:bookmark.id});await f.settle();s=await f.state(id)
  assert.equal(s.tabs.find(t=>t.id===a.id).active,true);assert.ok(!s.workspace.expanded.includes(parent.id))
  await f.cmd(id,'expand',{bookmarkId:parent.id});await f.settle();s=await f.state(id)
  assert.ok(s.workspace.expanded.includes(parent.id));assert.ok(s.workspace.expanded.includes(nested.id))
  assert.deepEqual(s.tabs.map(t=>t.id).sort(),ids)
})

test('group selected folders and tabs, without duplicating selected descendants or closing live tabs', async()=>{
  const f=await fixture(), id=f.first.id, tab=(await f.state(id)).tabs[0]
  await f.cmd(id,'groupTabs',{tabIds:[tab.id],name:'Old folder'})
  let s=await f.state(id), folder=s.root.children[0], live=folder.children[0]
  await f.cmd(id,'folder',{name:'Nested',parentId:folder.id})
  const child=await f.api.bookmarks.create({parentId:folder.id,title:'Saved',url:'https://saved.example/'})
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://second.example/'})
  await f.settle()
  await f.cmd(id,'groupTabs',{tabIds:[tab.id,b.id],bookmarkIds:[folder.id,child.id],name:'Grouped'})
  await f.settle();s=await f.state(id)
  assert.equal(s.root.children.length,1)
  const group=s.root.children[0];assert.equal(group.title,'Grouped');assert.equal(group.children.length,2)
  const moved=group.children.find(x=>x.id===folder.id)
  assert.ok(moved.children.some(x=>x.id===live.id));assert.ok(moved.children.some(x=>x.id===child.id))
  assert.equal(s.tabs.find(t=>t.id===tab.id).bookmarkId,live.id)
  assert.ok(s.tabs.find(t=>t.id===b.id).bookmarkId);assert.equal(s.tabs.length,2)
})
test('group selected bookmarks inside their existing nested folder and preserve undo and redo',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'folder',{name:'Outer'});const outer=(await f.state(id)).root.children[0]
  await f.cmd(id,'folder',{name:'Inner',parentId:outer.id});const inner=(await f.state(id)).root.children[0].children[0]
  await f.cmd(id,'saveTab',{tabId:a.id,parentId:inner.id})
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://second.example/',active:false})
  await f.settle();await f.cmd(id,'saveTab',{tabId:b.id,parentId:inner.id})
  const saved=await f.api.bookmarks.create({parentId:inner.id,title:'Unopened',url:'https://unopened.example/'})
  const untouched=await f.api.bookmarks.create({parentId:inner.id,title:'Keep',url:'https://keep.example/'})
  await f.settle();const before=await f.state(id),ids=before.tabs.map(t=>t.bookmarkId),args={tabIds:[a.id,b.id],bookmarkIds:[saved.id]}
  await f.cmd(id,'saveSelection',{...args,name:'Grouped',source:'sidebar-menu',expectedTree:bookmarkSaveIntent(before.tabs,before.root,args)});await f.settle()
  let s=await f.state(id);assert.equal(s.root.children.length,1);assert.equal(s.root.children[0].id,outer.id)
  const contents=s.root.children[0].children[0].children, group=contents.find(n=>!n.url)
  assert.equal(group.title,'Grouped');assert.equal(group.parentId,inner.id);assert.equal(contents.length,2);assert.ok(contents.some(n=>n.id===untouched.id))
  assert.deepEqual(new Set(group.children.map(n=>n.id)),new Set([...ids,saved.id]));assert.deepEqual(new Set(s.tabs.map(t=>t.id)),new Set([a.id,b.id]));assert.ok(s.workspace.expanded.includes(group.id))
  await f.cmd(id,'undo');await f.settle();s=await f.state(id);assert.deepEqual(s.root,before.root)
  await f.cmd(id,'redo');await f.settle();s=await f.state(id);assert.equal(s.root.children[0].children[0].children.find(n=>!n.url).id,group.id)
})

test('group a single live pinned page in place and preserve its bookmark, tab and undo history',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:a.id});await f.settle()
  const {root,tabs}=await f.state(id),original=tabs[0].bookmarkId
  const left=await f.api.bookmarks.create({parentId:root.id,title:'Before',url:'https://before.example/',index:0})
  const right=await f.api.bookmarks.create({parentId:root.id,title:'After',url:'https://after.example/'})
  await f.api.tabs.update(a.id,{url:'https://example.org/navigated'});await f.settle()
  const before=await f.state(id),args={tabIds:[a.id],bookmarkIds:[]}
  assert.equal(bookmarkSaveMode(before.tabs,before.root,args).mode,'none')
  await f.cmd(id,'groupTabs',{...args,name:'Tweets',source:'sidebar-menu',expectedTree:bookmarkSaveIntent(before.tabs,before.root,args)});await f.settle()
  let s=await f.state(id),group=s.root.children.find(n=>n.title==='Tweets')
  assert.deepEqual(s.root.children.map(n=>n.id),[left.id,group.id,right.id])
  assert.deepEqual(group.children.map(n=>n.id),[original]);assert.equal(group.children[0].url,a.url)
  assert.equal(s.tabs.length,1);assert.equal(s.tabs[0].id,a.id);assert.equal(s.tabs[0].bookmarkId,original)
  assert.equal(s.tabs[0].url,'https://example.org/navigated');assert.equal(s.tabs[0].active,true)
  assert.ok(s.workspace.expanded.includes(group.id))
  await f.cmd(id,'undo');await f.settle();s=await f.state(id)
  assert.deepEqual(s.root,before.root);assert.equal(s.tabs[0].bookmarkId,original);assert.equal(s.tabs[0].id,a.id)
  await f.cmd(id,'redo');await f.settle();s=await f.state(id)
  assert.deepEqual(s.root.children.map(n=>n.id),[left.id,group.id,right.id])
  assert.equal(s.root.children[1].children[0].id,original);assert.equal(s.tabs[0].bookmarkId,original)
})
test('group a single unopened pinned page inside its existing folder without opening it',async()=>{
  const f=await fixture(),id=f.first.id
  await f.cmd(id,'folder',{name:'Research'});const parent=(await f.state(id)).root.children[0]
  const left=await f.api.bookmarks.create({parentId:parent.id,title:'Before',url:'https://before.example/'})
  const saved=await f.api.bookmarks.create({parentId:parent.id,title:'Tweet',url:'https://tweet.example/'})
  const right=await f.api.bookmarks.create({parentId:parent.id,title:'After',url:'https://after.example/'})
  await f.settle()
  const before=await f.state(id),args={tabIds:[],bookmarkIds:[saved.id]}
  await f.cmd(id,'groupTabs',{...args,name:'Tweets',source:'sidebar-menu',expectedTree:bookmarkSaveIntent(before.tabs,before.root,args)});await f.settle()
  let s=await f.state(id),group=s.root.children[0].children.find(n=>n.title==='Tweets')
  assert.equal(s.root.children.length,1);assert.equal(group.parentId,parent.id)
  assert.deepEqual(s.root.children[0].children.map(n=>n.id),[left.id,group.id,right.id])
  assert.deepEqual(group.children.map(n=>n.id),[saved.id]);assert.deepEqual(s.tabs.map(t=>t.id),before.tabs.map(t=>t.id));assert.ok(!s.tabs.some(t=>t.bookmarkId===saved.id))
  await f.cmd(id,'undo');await f.settle();assert.deepEqual((await f.state(id)).root,before.root)
  await f.cmd(id,'redo');await f.settle();s=await f.state(id)
  assert.deepEqual(s.root.children[0].children.map(n=>n.id),[left.id,group.id,right.id]);assert.equal(s.root.children[0].children[1].children[0].id,saved.id)
})
test('explicitly grouping a saved parent also saves descendants without changing the direct save action',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:a.id});const original=(await f.state(id)).tabs[0].bookmarkId
  const child=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://child.example/',openerTabId:a.id,active:false})
  await f.settle();const before=await f.state(id),args={tabIds:[a.id]}
  assert.equal(bookmarkSaveMode(before.tabs,before.root,args).extend,true)
  await f.cmd(id,'groupTabs',{...args,name:'Tweets',expectedTree:bookmarkSaveIntent(before.tabs,before.root,args)});await f.settle()
  let s=await f.state(id),group=s.root.children[0]
  assert.equal(group.title,'Tweets');assert.ok(group.children[0].children.some(n=>n.id===original))
  assert.ok(group.children[0].children.some(n=>n.url===child.url));assert.equal(s.tabs.find(t=>t.id===a.id).bookmarkId,original)
  assert.ok(s.tabs.find(t=>t.id===child.id).bookmarkId)
  await f.cmd(id,'undo');await f.settle();s=await f.state(id)
  assert.deepEqual(s.root,before.root);assert.equal(s.tabs.find(t=>t.id===child.id).bookmarkId,null)
})

test('explicit folder creation accepts four nested pinned tabs even when smart saving sees one already-saved root',async()=>{
  const f=await fixture(),id=f.first.id,cookieStoreId=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId,url:'https://b.example/',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId,url:'https://c.example/',openerTabId:b.id,active:false})
  const d=await f.api.tabs.create({windowId:id,cookieStoreId,url:'https://d.example/',openerTabId:c.id,active:false})
  await f.settle();await f.cmd(id,'saveSelection',{tabIds:[a.id]});await f.settle()
  const before=await f.state(id),args={tabIds:[a.id,b.id,c.id,d.id]}
  const mode=bookmarkSaveMode(before.tabs,before.root,args)
  assert.equal(mode.roots,1);assert.equal(mode.mode,'none');assert.equal(mode.canGroup,true)
  const original=new Map(before.tabs.map(t=>[t.id,t.bookmarkId]))
  await f.cmd(id,'groupTabs',{...args,name:'Four nested tabs',source:'sidebar-menu',expectedTree:bookmarkSaveIntent(before.tabs,before.root,args)});await f.settle()
  let s=await f.state(id),outer=s.root.children[0],group=outer.children.find(n=>n.title==='Four nested tabs')
  assert.ok(group);const pages=[]
  const walk=n=>{if(n.url)pages.push(n.id);for(const child of n.children??[])walk(child)}
  walk(group);assert.deepEqual(new Set(pages),new Set(original.values()));assert.equal(pages.length,4)
  assert.deepEqual(new Map(s.tabs.map(t=>[t.id,t.bookmarkId])),original)
  assert.deepEqual(s.tabs.map(t=>[t.id,t.parentId]),before.tabs.map(t=>[t.id,t.parentId]))
  assert.ok(s.workspace.expanded.includes(group.id))
  await f.cmd(id,'undo');await f.settle();s=await f.state(id);assert.deepEqual(s.root,before.root)
  await f.cmd(id,'redo');await f.settle();s=await f.state(id)
  assert.equal(s.root.children[0].children.find(n=>n.title==='Four nested tabs').id,group.id)
  assert.deepEqual(new Map(s.tabs.map(t=>[t.id,t.bookmarkId])),original)
})
test('group temporary live bookmark children in their containing folder without moving the saved parent',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'folder',{name:'Research'});const folder=(await f.state(id)).root.children[0]
  await f.cmd(id,'saveTab',{tabId:a.id,parentId:folder.id});const parent=(await f.state(id)).tabs.find(t=>t.id===a.id).bookmarkId
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child-b.example/',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child-c.example/',openerTabId:a.id,active:false})
  await f.settle();await f.cmd(id,'saveSelection',{tabIds:[b.id,c.id],name:'Children'});await f.settle()
  const s=await f.state(id),children=s.root.children[0].children,group=children.find(n=>!n.url)
  assert.equal(s.root.children.length,1);assert.equal(group.title,'Children');assert.equal(group.parentId,folder.id);assert.ok(children.some(n=>n.id===parent));assert.deepEqual(new Set(group.children.map(n=>n.url)),new Set([b.url,c.url]));assert.equal(s.tabs.length,3)
})

test('group across nested folders at their common ancestor, with explicit destinations taking precedence',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'folder',{name:'Outer'});const outer=(await f.state(id)).root.children[0]
  await f.cmd(id,'folder',{name:'Left',parentId:outer.id});await f.cmd(id,'folder',{name:'Right',parentId:outer.id})
  const [left,right]=(await f.state(id)).root.children[0].children
  await f.cmd(id,'saveTab',{tabId:a.id,parentId:left.id})
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://right.example/',active:false});await f.settle();await f.cmd(id,'saveTab',{tabId:b.id,parentId:right.id})
  await f.cmd(id,'saveSelection',{tabIds:[a.id,b.id],name:'Common'});await f.settle()
  let s=await f.state(id);assert.equal(s.root.children.length,1);assert.equal(s.root.children[0].children.find(n=>n.title==='Common').parentId,outer.id)
  const rootId=s.root.id
  await f.cmd(id,'groupTabs',{tabIds:[a.id,b.id],name:'Explicit root',parentId:rootId});await f.settle()
  s=await f.state(id);assert.equal(s.root.children.find(n=>n.title==='Explicit root').parentId,rootId)
})

test('mixed folder and tab transfer and undo preserve original bookmark IDs and hierarchy',async()=>{
  const f=await fixture(),id=f.first.id, t=(await f.state(id)).tabs[0]
  await f.cmd(id,'groupTabs',{tabIds:[t.id],name:'Folder'})
  const folder=(await f.state(id)).root.children[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://other.example/'})
  await f.settle();await f.cmd(id,'transfer',{bookmarkIds:[folder.id,folder.children[0].id],tabIds:[b.id]});await f.settle()
  const destId=[...f.wins.keys()].find(x=>x!==id)
  assert.equal((await f.state(id)).root.children.length,0)
  assert.equal((await f.state(destId)).root.children[0].id,folder.id)
  assert.ok((await f.state(destId)).tabs.some(x=>x.id===b.id))
  await f.cmd(destId,'undo');await f.settle();const s=await f.state(id)
  assert.equal(s.root.children[0].id,folder.id);assert.equal(s.tabs.find(x=>x.id===t.id).bookmarkId,folder.children[0].id)
  assert.ok(s.tabs.some(x=>x.id===b.id));assert.equal((await f.state(destId)).root.children.length,0)
})
test('folder delete is recoverable with native IDs; live tabs stay open and undo reattaches without reload',async()=>{
  const f=await fixture(),id=f.first.id,t=(await f.state(id)).tabs[0]
  await f.cmd(id,'groupTabs',{tabIds:[t.id],name:'Important'});let s=await f.state(id)
  const folder=s.root.children[0], b=folder.children[0]
  await f.cmd(id,'folder',{parentId:folder.id,name:'Nested'})
  await f.api.tabs.update(t.id,{url:'https://example.org/changed'})
  await f.settle();await f.cmd(id,'deleteFolder',{folderId:folder.id});await f.settle();s=await f.state(id)
  const trash=f.storage[STORAGE_KEY].deletedFoldersId
  assert.equal(s.root.children.length,0);assert.equal(f.nodes.get(folder.id).parentId,trash)
  assert.equal(f.nodes.get(b.id).parentId,folder.id);assert.equal(s.tabs[0].id,t.id);assert.equal(s.tabs[0].bookmarkId,null)
  assert.equal(s.tabs[0].url,'https://example.org/changed');assert.ok(s.undoAvailable)
  await f.cmd(id,'undo');await f.settle();s=await f.state(id)
  assert.equal(s.root.children[0].id,folder.id);assert.equal(s.root.children[0].children.length,2)
  assert.equal(s.tabs[0].bookmarkId,b.id);assert.equal(s.tabs[0].id,t.id);assert.equal(s.tabs[0].url,'https://example.org/changed')
  assert.ok(s.workspace.expanded.includes(folder.id));assert.equal(s.undoAvailable,true) // original grouping remains undoable
})
test('undo folder deletion does not overwrite a new bookmark binding',async()=>{
  const f=await fixture(),id=f.first.id,t=(await f.state(id)).tabs[0]
  await f.cmd(id,'groupTabs',{tabIds:[t.id],name:'Original'});const folder=(await f.state(id)).root.children[0]
  await f.cmd(id,'deleteFolder',{folderId:folder.id});await f.cmd(id,'saveTab',{tabId:t.id});await f.settle()
  const newBinding=(await f.state(id)).tabs[0].bookmarkId
  // An external modification is not an Arcbery edit. Dismiss the new save's
  // undo record to specifically test the older deletion recovery.
  await f.cmd(id,'dismissUndo');await f.cmd(id,'undo');await f.settle();const s=await f.state(id)
  assert.equal(s.tabs[0].bookmarkId,newBinding);assert.ok(s.root.children.some(n=>n.id===folder.id))
})
test('deleted folder survives controller restart as native recovery data',async()=>{
  const f=await fixture(),id=f.first.id,t=(await f.state(id)).tabs[0]
  await f.cmd(id,'groupTabs',{tabIds:[t.id],name:'Recoverable'});const folder=(await f.state(id)).root.children[0]
  await f.cmd(id,'deleteFolder',{folderId:folder.id});await f.settle()
  const controller=createWorkspaceController(f.api,{uuid:()=> 'new-workspace',warn:()=>{}})
  await controller.start();await controller.idle()
  const s=await controller.command(id,'state'),trash=f.storage[STORAGE_KEY].deletedFoldersId
  assert.equal(s.root.children.length,0);assert.equal(s.undoAvailable,true)
  assert.equal(f.nodes.get(folder.id).parentId,trash);assert.ok(f.nodes.has(folder.children[0].id))
  await controller.command(id,'undo');assert.equal((await controller.command(id,'state')).root.children[0].id,folder.id)
})
test('failed folder deletion leaves original folder and no undo entry',async()=>{
  const f=await fixture(),id=f.first.id,t=(await f.state(id)).tabs[0]
  await f.cmd(id,'groupTabs',{tabIds:[t.id],name:'Keep'});const folder=(await f.state(id)).root.children[0]
  const move=f.api.bookmarks.move;f.api.bookmarks.move=async (bid,arg)=>bid===folder.id?f.api.bookmarks.get(bid).then(([n])=>n):move(bid,arg)
  await assert.rejects(f.cmd(id,'deleteFolder',{folderId:folder.id}),/did not remove/)
  const s=await f.state(id);assert.equal(s.root.children[0].id,folder.id);assert.equal(s.tabs[0].bookmarkId,folder.children[0].id);assert.equal(s.undoAvailable,true);assert.equal(f.storage[STORAGE_KEY].recoveryLog.at(-1).kind,'bookmarkGroup')
})
test('folder grouping rejects cycles and other-workspace IDs before mutation',async()=>{
  const f=await fixture(),id=f.first.id,t=(await f.state(id)).tabs[0]
  await f.cmd(id,'groupTabs',{tabIds:[t.id],name:'Outer'});const folder=(await f.state(id)).root.children[0]
  await f.cmd(id,'folder',{parentId:folder.id,name:'Inner'});await f.settle()
  const inner=(await f.state(id)).root.children[0].children.find(n=>n.title==='Inner')
  await assert.rejects(f.cmd(id,'groupTabs',{bookmarkIds:[folder.id],parentId:inner.id,name:'Cycle'}),/itself or its descendants/)
  assert.equal((await f.state(id)).root.children[0].id,folder.id)
  const other=f.addWindow();await f.controller.idle();await f.cmd(other.id,'folder',{name:'Other'})
  const foreign=(await f.state(other.id)).root.children[0].id
  await assert.rejects(f.cmd(id,'deleteFolder',{folderId:foreign}),/nested workspace folder/)
  await assert.rejects(f.cmd(id,'groupTabs',{bookmarkIds:[foreign],name:'Foreign'}),/in this workspace/)
})
test('Markdown mixed selection includes nested folder only once',async()=>{
  const f=await fixture(),id=f.first.id,t=(await f.state(id)).tabs[0]
  await f.cmd(id,'groupTabs',{tabIds:[t.id],name:'Docs'});const folder=(await f.state(id)).root.children[0]
  const text=(await f.cmd(id,'markdown',{bookmarkIds:[folder.id,folder.children[0].id],tabIds:[t.id]})).text
  assert.equal((text.match(/\(<https:\/\/example.org\/>\)/g)??[]).length,1);assert.match(text,/\*\*Docs\*\*/)
})


test('collapse leaves protected or unsaved tabs open and visible when Firefox refuses discard',async()=>{
  const f=await fixture(),id=f.first.id,t=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveActiveTab');await f.cmd(id,'newTab');await f.settle()
  f.api.tabs.discard=async()=>{throw Error('beforeunload')}
  await f.cmd(id,'toggle');await f.settle();const s=await f.state(id)
  assert.ok(s.tabs.some(x=>x.id===t.id&&!x.discarded));assert.ok(projectTabs(s.tabs,{shelfVisible:false}).roots.some(x=>x.id===t.id))
})
test('backup roundtrip remaps IDs and retains nested bookmarks, tab trees, shared identities and routes',async()=>{
  const f=await fixture(),id=f.first.id,t=(await f.state(id)).tabs[0]
  await f.cmd(id,'rename',{name:'Project'});await f.cmd(id,'groupTabs',{tabIds:[t.id],name:'Nested'});await f.cmd(id,'newTab',{parentId:t.id});await f.settle()
  const child=(await f.state(id)).tabs.find(x=>x.parentId===t.id);await f.api.tabs.update(child.id,{url:'https://child.example/'})
  await f.cmd(id,'routeDomain',{url:'https://example.org/'});const second=f.addWindow();await f.settle();await f.cmd(second.id,'initialize',{name:'Shared project'});await f.settle()
  const original=await f.state(id),backup=await f.cmd(id,'exportBackup');const obj=JSON.parse(backup.text)
  assert.equal(obj.format,'arcbery-workspaces');assert.equal(obj.workspaces.length,2)
  const result=await f.cmd(id,'importBackup',{text:backup.text});await f.settle();assert.equal(result.count,2)
  const registry=f.storage[STORAGE_KEY],imported=Object.values(registry.workspaces).filter(w=>!obj.workspaces.some(o=>o.id===w.id))
  assert.equal(imported.length,2);assert.ok(imported.every(w=>w.status==='closed'))
  assert.equal(imported[0].containerId,imported[1].containerId);assert.notEqual(imported[0].containerId,f.identity.cookieStoreId)
  const w=imported.find(x=>x.name.startsWith('Project '));const newRoot=(await f.api.bookmarks.getSubTree(w.folderId))[0]
  assert.equal(newRoot.children[0].title,'Nested');assert.equal(newRoot.children[0].children[0].url,t.url)
  assert.notEqual(newRoot.children[0].children[0].id,original.root.children[0].children[0].id)
  assert.equal(w.snapshot.find(x=>x.id===t.id).bookmarkId,newRoot.children[0].children[0].id)
  assert.equal(w.snapshot.find(x=>x.id===child.id).parentId,t.id)
  assert.ok(registry.domainRoutes.some(r=>r.workspaceId===w.id&&r.containerId===w.containerId))
  assert.equal((await f.state(id)).root.children[0].id,original.root.children[0].id)
})
test('invalid backup is rejected before any writes; import failure rolls back native folders',async()=>{
  const f=await fixture(),id=f.first.id,t=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveActiveTab');const backup=JSON.parse((await f.cmd(id,'exportBackup')).text),size=f.nodes.size
  const bad=clone(backup);bad.workspaces[0].root.children.push(clone(bad.workspaces[0].root.children[0]))
  await assert.rejects(f.cmd(id,'importBackup',{text:JSON.stringify(bad)}),/duplicate/);assert.equal(f.nodes.size,size)
  const create=f.api.bookmarks.create;f.api.bookmarks.create=async opts=>{if(opts.url===t.url)throw Error('native failure');return create(opts)}
  await assert.rejects(f.cmd(id,'importBackup',{text:JSON.stringify(backup)}),/native failure/)
  assert.equal(f.nodes.size,size);assert.equal(Object.keys(f.storage[STORAGE_KEY].workspaces).length,1)
})
test('unbookmark, edit, reorder and group undo preserve native IDs; recovery persists after restart',async()=>{
  const f=await fixture(),id=f.first.id,t=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveActiveTab');let s=await f.state(id),bid=s.root.children[0].id
  await f.cmd(id,'removeLiveBookmark',{tabId:t.id});await f.cmd(id,'undo');s=await f.state(id)
  assert.equal(s.tabs[0].bookmarkId,bid)
  await f.cmd(id,'editBookmark',{bookmarkId:bid,title:'New title',url:'https://new.example/'});s=await f.state(id)
  assert.equal(s.tabs[0].url,t.url);assert.equal(s.root.children[0].url,'https://new.example/')
  await f.cmd(id,'undo');assert.equal((await f.state(id)).root.children[0].url,t.url)
  await f.cmd(id,'folder',{name:'Target'});s=await f.state(id);const dest=s.root.children.find(x=>!x.url)
  await f.cmd(id,'moveBookmark',{bookmarkId:bid,parentId:dest.id,index:0});await f.cmd(id,'undo');assert.equal((await f.api.bookmarks.get(bid))[0].parentId,s.root.id)
  await f.cmd(id,'groupTabs',{tabIds:[t.id],name:'New group'});await f.settle()
  const restarted=createWorkspaceController(f.api,{uuid:()=> 'unused',warn:()=>{}});await restarted.start();await restarted.command(id,'undo')
  s=await restarted.command(id,'state');assert.equal(s.root.children.find(x=>x.id===bid).id,bid);assert.equal(s.tabs[0].bookmarkId,bid)
})
test('scoped search excludes other workspaces and deduplicates attached bookmark rows',async()=>{
  const f=await fixture(),id=f.first.id;await f.cmd(id,'saveActiveTab');const second=f.addWindow();await f.settle();await f.cmd(second.id,'initialize',{name:'Other'});await f.settle()
  await f.api.tabs.update((await f.state(second.id)).tabs[0].id,{url:'https://example.org/secret'});await f.settle()
  const result=await f.cmd(id,'search',{text:'example.org'});assert.equal(result.length,1);assert.equal(result[0].kind,'tab');assert.equal(result[0].url,'https://example.org/')
})

test('state delta omits unchanged bookmark tree and reports identity mismatches',async()=>{
  const f=await fixture(),id=f.first.id;const before=await f.state(id)
  const unchanged=await f.cmd(id,'state',{knownTreeRevision:before.treeRevision})
  assert.equal(unchanged.root,undefined);assert.equal(unchanged.treeRevision,before.treeRevision)
  await f.cmd(id,'navigationSafeMode',{enabled:true})
  await f.api.tabs.create({windowId:id,cookieStoreId:'firefox-default',url:'https://other-identity.example/',active:true});await f.settle()
  assert.equal((await f.state(id)).identityMismatchCount,1)
  await f.cmd(id,'folder',{name:'Changed'});const updated=await f.cmd(id,'state',{knownTreeRevision:before.treeRevision})
  assert.ok(updated.root);assert.notEqual(updated.treeRevision,before.treeRevision)
})
test('URL fallback skips restricted pages without creating unusable bookmarks or blocking workspace restore',async()=>{
  const f=await fixture(),id=f.first.id,original=await f.state(id)
  await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'about:debugging',active:true});await f.settle()
  await f.cmd(id,'closeWorkspace');await f.settle();const fresh=f.addWindow();await f.settle()
  await f.cmd(fresh.id,'restore',{workspaceId:original.workspace.id});await f.settle();const s=await f.state(fresh.id)
  assert.ok(s.tabs.some(t=>t.url==='https://example.org/'));assert.ok(s.workspace.restoreNotice)
  assert.deepEqual(s.root,original.root);assert.match(s.workspace.restoreNotice,/Existing bookmarks were preserved/)
  await f.cmd(fresh.id,'dismissRestoreNotice');assert.equal((await f.state(fresh.id)).workspace.restoreNotice,undefined)
})
test('explicit workspace close prefers a recorded native window session and verifies the restored workspace marker',async()=>{
  const f=await fixture(),id=f.first.id,original=await f.state(id),wsid=original.workspace.id
  await f.cmd(id,'saveActiveTab');await f.cmd(id,'newTab',{parentId:original.tabs[0].id});await f.settle()
  const before=await f.state(id),child=before.tabs.find(t=>t.parentId===original.tabs[0].id)
  await f.api.tabs.update(child.id,{url:'https://child.example/'});await f.settle()
  const nativeRemove=f.api.windows.remove,nativeRecent=f.api.sessions.getRecentlyClosed,nativeRestore=f.api.sessions.restore
  let recorded=null,restoredId,restoredCalls=0,bindings
  f.api.windows.remove=async wid=>{if(wid===id){const tabs=await f.api.tabs.query({windowId:wid});bindings=new Map(tabs.map(t=>[t.id,clone(f.sessionTabs.get(t.id)??{})]));recorded={window:{id:wid,type:'normal',incognito:false,sessionId:'native-window-session',tabs}}}return nativeRemove(wid)}
  f.api.sessions.getRecentlyClosed=async()=>[...(recorded?[clone(recorded)]:[]),...await nativeRecent()]
  f.api.sessions.restore=async sid=>{
    if(sid!=='native-window-session')return nativeRestore(sid)
    restoredCalls++;const tabs=recorded.window.tabs;recorded=null
    const restored=f.addWindow({emit:false,storedId:wsid,cookieStoreId:tabs[0].cookieStoreId,url:tabs[0].url});restoredId=restored.id
    const first=(await f.api.tabs.query({windowId:restored.id}))[0];f.sessionTabs.set(first.id,bindings.get(tabs[0].id));
    for(const t of tabs.slice(1)){const next=await f.api.tabs.create({windowId:restored.id,cookieStoreId:t.cookieStoreId,url:t.url,active:t.active});f.sessionTabs.set(next.id,bindings.get(t.id))}
    return {window:restored}
  }
  await f.cmd(id,'closeWorkspace');await f.settle();assert.equal(f.storage[STORAGE_KEY].workspaces[wsid].nativeSessionId,'native-window-session')
  const fresh=f.addWindow();await f.settle();await f.cmd(fresh.id,'restore',{workspaceId:wsid});await f.settle()
  assert.equal(restoredCalls,1);assert.ok(!f.wins.has(fresh.id));const s=await f.state(restoredId)
  assert.equal(s.workspace.id,wsid);assert.equal(s.tabs.length,2);assert.equal(s.tabs.find(t=>t.url==='https://child.example/').parentId,s.tabs.find(t=>t.bookmarkId).id)
})

test('global loaded-tab budget counts protected and active tabs before evicting oldest eligible tabs across windows',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId
  const other=f.addWindow();await f.settle();await f.cmd(other.id,'initialize',{name:'Other',containerId:cid})
  const base=Date.now()-100000
  const a=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://old.example/',lastAccessed:base})
  const b=await f.api.tabs.create({windowId:other.id,cookieStoreId:cid,url:'https://newer.example/',lastAccessed:base+1000})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://protected.example/',lastAccessed:base-1000})
  const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://newest.example/',lastAccessed:base+2000})
  await f.settle();await f.cmd(id,'protectTab',{tabId:c.id,protected:true});await f.cmd(id,'loadedBudget',{cap:4});await f.settle()
  assert.equal((await f.api.tabs.get(a.id)).discarded,true);assert.equal((await f.api.tabs.get(b.id)).discarded,true)
  assert.ok(!(await f.api.tabs.get(c.id)).discarded);assert.ok(!(await f.api.tabs.get(d.id)).discarded)
  assert.equal([...f.tabs.values()].filter(t=>!t.discarded).length,4)
  await f.cmd(id,'loadedBudget',{cap:1});await f.settle()
  assert.ok(!(await f.api.tabs.get(c.id)).discarded);assert.equal([...f.tabs.values()].filter(t=>!t.discarded).length,3)
})
test('protected tab closure requires confirmation; suspension does not close or unload protected or audible tabs',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId
  const a=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://a.example/'})
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://b.example/',audible:true})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://c.example/'})
  await f.settle();await f.cmd(id,'protectTab',{tabId:a.id,protected:true});await f.cmd(id,'suspend');await f.settle()
  assert.equal((await f.api.tabs.get(c.id)).discarded,true);assert.ok(!(await f.api.tabs.get(a.id)).discarded);assert.ok(!(await f.api.tabs.get(b.id)).discarded)
  await assert.rejects(f.cmd(id,'closeTab',{tabId:a.id}),/Confirm closure/);assert.match(String(f.errors.pop()),/Confirm closure/);assert.ok(f.tabs.has(a.id))
  await f.cmd(id,'closeTab',{tabId:a.id,confirmed:true});assert.ok(!f.tabs.has(a.id))
})
test('URL fallback creates inactive tabs discarded and preserves tab protection',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId
  const a=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://a.example/',title:'A'})
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://b.example/',title:'B'})
  await f.settle();await f.cmd(id,'protectTab',{tabId:b.id,protected:true});const original=await f.state(id)
  await f.cmd(id,'closeWorkspace');await f.settle();const fresh=f.addWindow();await f.settle();await f.cmd(fresh.id,'restore',{workspaceId:original.workspace.id});await f.settle()
  const s=await f.state(fresh.id),lazy=s.tabs.find(t=>t.url===a.url),protectedTab=s.tabs.find(t=>t.url===b.url)
  assert.equal(lazy.discarded,true);assert.equal(lazy.title,'A');assert.equal(protectedTab.protected,true);assert.equal(protectedTab.discarded,false)
})
test('MRU alternates between recently activated tabs, not their native index',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,first=(await f.state(id)).tabs[0]
  const a=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://a.example/',active:true})
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://b.example/',active:true})
  await f.cmd(id,'activate',{tabId:first.id});await f.cmd(id,'activate',{tabId:b.id});await f.cmd(id,'mru');assert.ok((await f.api.tabs.get(first.id)).active)
  await f.cmd(id,'mru');assert.ok((await f.api.tabs.get(b.id)).active);assert.ok(!(await f.api.tabs.get(a.id)).active)
})
test('native inline favicon cache persists after closing a bookmark tab and is scoped to container',async()=>{
  const f=await fixture(),id=f.first.id,first=(await f.state(id)).tabs[0],icon='data:image/png;base64,iVBORw0KGgo='
  await f.api.tabs.update(first.id,{favIconUrl:icon});await f.settle();await f.cmd(id,'saveActiveTab');await f.cmd(id,'newTab');await f.cmd(id,'closeTab',{tabId:first.id});await f.settle()
  let s=await f.state(id);assert.equal(s.favicons['https://example.org'],icon);assert.ok(f.storage['arcbery.favicons.v1'].some(x=>x[1]===icon))
  const other=f.addWindow();await f.settle();await f.cmd(other.id,'initialize',{name:'Personal',containerId:'firefox-default'});const os=await f.state(other.id)
  await f.api.bookmarks.create({parentId:os.root.id,title:'Same origin',url:'https://example.org/'});s=await f.state(other.id);assert.equal(s.favicons['https://example.org'],undefined)
})
test('automatic backup waits for completed disk downloads and saves recovery before permanent deletion',async()=>{
  const f=await fixture(),id=f.first.id,ws=(await f.state(id)).workspace;const files=[]
  f.api.downloads={onChanged:{addListener(){},removeListener(){}},async download(opts){files.push({...opts,text:await(await fetch(opts.url)).text()});return files.length},async search(){return[{state:'complete'}]}}
  await f.cmd(id,'autoBackupNow');assert.equal(files.length,2);assert.ok(files[0].filename.includes('/daily-'));assert.ok(files[1].filename.includes('/weekly-'))
  assert.equal(JSON.parse(files[0].text).workspaces[0].id,ws.id);assert.equal(files[0].saveAs,false);assert.ok((await f.state(id)).autoBackup.lastDaily)
  await f.cmd(id,'deleteWorkspace',{workspaceId:ws.id,confirmed:true});await f.settle();assert.equal(files.length,3);assert.ok(files[2].filename.includes('/before-change-'));assert.equal(JSON.parse(files[2].text).workspaces[0].id,ws.id)
})
test('failed pre-deletion backup refuses permanent deletion rather than claiming recoverability',async()=>{
  const f=await fixture(),id=f.first.id,ws=(await f.state(id)).workspace
  f.api.downloads={onChanged:{addListener(){},removeListener(){}},async download(){return 1},async search(){return[{state:'interrupted',error:'disk full'}]}}
  await assert.rejects(f.cmd(id,'deleteWorkspace',{workspaceId:ws.id,confirmed:true}),/disk full/)
  assert.ok(f.wins.has(id));assert.ok(f.nodes.has(ws.folderId));assert.ok(f.storage[STORAGE_KEY].workspaces[ws.id]);assert.equal((await f.state(id)).autoBackup.error,'disk full')
})

test('v0.17 default is 150, explicit budget changes remain respected, and pause prevents automatic unload',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId
  assert.equal((await f.state(id)).loadedBudget,150)
  const a=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://a.example/',active:false,lastAccessed:1})
  await f.settle();await f.cmd(id,'pauseAutomaticUnloading',{paused:true});await f.cmd(id,'loadedBudget',{cap:1});await f.settle()
  assert.equal((await f.state(id)).automaticUnloadingPaused,true)
  assert.ok(!f.tabs.get(a.id).discarded)
  await f.cmd(id,'pauseAutomaticUnloading',{paused:false});await f.controller.unloadIdle();await f.settle()
  assert.equal((await f.state(id)).loadedBudget,1);assert.equal(f.tabs.get(a.id).discarded,true)
})
test('ordinary new tabs appear first; pinned tabs and nested child relationships are preserved',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,original=(await f.state(id)).tabs[0]
  const pinned=await f.api.tabs.create({windowId:id,cookieStoreId:cid,index:0,pinned:true,url:'https://pinned.example/'})
  await f.settle();await f.cmd(id,'newTab');await f.settle();let s=await f.state(id)
  const fresh=s.tabs.find(t=>t.active);assert.equal(s.tabs[0].id,pinned.id);assert.equal(s.tabs[1].id,fresh.id)
  await f.cmd(id,'newTab',{parentId:original.id});await f.settle();s=await f.state(id)
  assert.equal(s.tabs.find(t=>t.active).parentId,original.id)
  const native=await f.api.tabs.create({windowId:id,cookieStoreId:cid,active:true,url:'https://new.example/'})
  await f.settle();s=await f.state(id);assert.equal(s.tabs[1].id,native.id)
})
test('a native tab with a known pending web URL is recreated in the workspace identity, not as a blank page',async()=>{
  const f=await fixture(),id=f.first.id
  const tab=await f.api.tabs.create({windowId:id,cookieStoreId:'firefox-default',url:'about:newtab',active:true,status:'loading',pendingUrl:'https://destination.example/'})
  await f.settle();const state=await f.state(id),replacement=state.tabs.find(t=>t.active)
  assert.ok(!f.tabs.has(tab.id));assert.equal(replacement.url,'https://destination.example/');assert.equal(replacement.cookieStoreId,state.workspace.containerId);assert.equal(state.identityMismatchCount,0)
})
test('pending navigations are protected from automatic discards',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId
  const tab=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://old.example/',pendingUrl:'https://loading.example/',status:'complete',active:false,lastAccessed:1})
  await f.settle();await f.cmd(id,'loadedBudget',{cap:1});await f.settle();assert.ok(!f.tabs.get(tab.id).discarded)
})
test('retired palette shortcuts do not create windows, tabs or change workspace state',async()=>{
  const f=await fixture(),id=f.first.id,tab=(await f.state(id)).tabs[0],calls=[]
  f.api.browserAction={async openPopup(opts){calls.push(opts)}}
  const before=await f.state(id)
  for(const command of ['workspace_palette_current','workspace_palette_new'])f.api.commands.onCommand.emit(command,{id:tab.id,windowId:id})
  await f.settle();assert.equal(calls.length,0);assert.equal(f.wins.size,1);assert.deepEqual((await f.state(id)).tabs,before.tabs)
})
test('scheduled backup waits for downloads outside the workspace command queue',async()=>{
  const f=mockBrowser(),w=f.addWindow({emit:false,url:'https://example.test/'});let release,started=false,complete=false
  f.api.downloads={onChanged:{addListener(){},removeListener(){}},async download(){if(!started){started=true;await new Promise(r=>{release=r})}return 1},async search(){return[{state:'complete'}]}}
  const controller=createWorkspaceController(f.api,{uuid:()=> 'ws-scheduled',warn:()=>{}});await controller.start()
  f.api.alarms.onAlarm.emit({name:'arcbery-auto-backup'})
  for(let i=0;i<50&&!started;i++)await new Promise(r=>setTimeout(r,2));assert.ok(started)
  try{
    await Promise.race([controller.command(w.id,'newTab').then(()=>{complete=true}),new Promise((_,rej)=>setTimeout(()=>rej(Error('Command blocked on background download')),200))]);assert.equal(complete,true)
  }finally{release?.()}
  for(let i=0;i<100&&!f.storage[STORAGE_KEY].autoBackup?.lastDaily;i++)await new Promise(r=>setTimeout(r,2))
  assert.ok(f.storage[STORAGE_KEY].autoBackup.lastDaily)
})

test('save full nested tab branch preserves hierarchy, original bookmark URLs and live tab IDs',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0];await f.cmd(id,'saveActiveTab');const original=(await f.state(id)).root.children[0]
  await f.api.tabs.update(a.id,{url:'https://example.org/navigated'});await f.cmd(id,'newTab',{parentId:a.id});let s=await f.state(id);const b=s.tabs.find(t=>t.parentId===a.id);await f.api.tabs.update(b.id,{url:'https://b.example/'});await f.cmd(id,'newTab',{parentId:b.id});s=await f.state(id);const c=s.tabs.find(t=>t.parentId===b.id);await f.api.tabs.update(c.id,{url:'https://c.example/'});await f.settle()
  await f.cmd(id,'saveBranch',{tabId:a.id});await f.settle();s=await f.state(id);const folder=s.root.children.find(n=>!n.url);assert.equal(folder.children[0].id,original.id);assert.equal(folder.children[0].url,original.url);assert.equal(folder.children[1].children[0].url,'https://b.example/');assert.equal(folder.children[1].children[1].url,'https://c.example/');assert.deepEqual(new Set(s.tabs.map(t=>t.id)),new Set([a.id,b.id,c.id]));assert.equal(s.tabs.filter(t=>t.bookmarkId).length,3);assert.equal(s.tabs.find(t=>t.id===a.id).url,'https://example.org/navigated');assert.deepEqual(f.storage['arcbery.transactions.v1'],[])
  await f.cmd(id,'undo');s=await f.state(id);assert.equal(s.root.children[0].id,original.id);assert.equal(s.tabs.length,3)
})
test('bulk import validates everything, deduplicates locally, preserves titles and creates no tabs',async()=>{
  const f=await fixture(),id=f.first.id;await f.cmd(id,'folder',{name:'Research'});let s=await f.state(id);const parent=s.root.children[0].id,before=f.tabs.size
  await assert.rejects(f.cmd(id,'bulkImport',{parentId:parent,text:'https://good.example/\nnot a URL'}),/line\(s\) 2/);assert.equal((await f.state(id)).root.children[0].children.length,0)
  const result=await f.cmd(id,'bulkImport',{parentId:parent,text:'- [Docs](<https://docs.example/path_(a)>)\nhttps://another.example/\nhttps://another.example/'});assert.deepEqual(result,{added:2,skipped:1});s=await f.state(id);assert.equal(s.root.children[0].children[0].title,'Docs');assert.equal(f.tabs.size,before);await f.cmd(id,'undo');assert.equal((await f.state(id)).root.children[0].children.length,0)
})
test('folder-aware search returns attached and unopened bookmarks by ancestor path',async()=>{
  const f=await fixture(),id=f.first.id;await f.cmd(id,'folder',{name:'Databases'});let s=await f.state(id);const root=s.root.children[0];await f.cmd(id,'folder',{parentId:root.id,name:'PostgreSQL'});s=await f.state(id);const child=s.root.children[0].children[0];await f.cmd(id,'saveTab',{tabId:s.tabs[0].id,parentId:child.id});await f.cmd(id,'bulkImport',{parentId:child.id,text:'[Guide](https://guide.example/)'});const results=await f.cmd(id,'search',{text:'databases postgresql'});assert.equal(results.length,2);assert.ok(results.every(r=>r.path==='Databases / PostgreSQL'));assert.ok(results.some(r=>r.kind==='tab'));assert.ok(results.some(r=>r.kind==='bookmark'))
})
test('recursive folder unloading switches away from the active branch and excludes protected and unrelated tabs',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId;await f.cmd(id,'folder',{name:'Folder'});let s=await f.state(id);const folder=s.root.children[0];const a=s.tabs[0];await f.cmd(id,'saveTab',{tabId:a.id,parentId:folder.id});const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://b.example/',active:false,openerTabId:a.id});const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://c.example/',active:false,openerTabId:a.id,autoDiscardable:false});const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://d.example/',active:false});await f.settle();const r=await f.cmd(id,'unloadFolder',{folderId:folder.id});assert.equal(r.unloaded,2);assert.equal(r.remaining,1);assert.deepEqual(r.reasons,{protected:1});assert.ok(f.tabs.get(b.id).discarded);assert.ok(f.tabs.get(a.id).discarded&&!f.tabs.get(c.id).discarded&&!f.tabs.get(d.id).discarded);assert.ok(f.tabs.get(d.id).active)
})
test('appearance settings survive restart and individual folder colors remap on import',async()=>{
  const f=await fixture(),id=f.first.id;await f.cmd(id,'folder',{name:'Color'});const folder=(await f.state(id)).root.children[0];await f.cmd(id,'appearance',{fontSize:20,rowHeight:30,indent:25,folderColor:'#d8ab62',treeLines:false});await f.cmd(id,'folderColor',{folderId:folder.id,color:'#b99be0'});let s=await f.state(id);assert.equal(s.appearance.rowHeight,32);assert.equal(s.folderColors[folder.id],'#b99be0');const backup=await f.cmd(id,'exportBackup');await f.cmd(id,'importBackup',{text:backup.text});const registry=f.storage[STORAGE_KEY],imported=Object.values(registry.workspaces).find(w=>w.id!==s.workspace.id);const tree=(await f.api.bookmarks.getSubTree(imported.folderId))[0];assert.equal(registry.folderColors[tree.children[0].id],'#b99be0');const restarted=createWorkspaceController(f.api,{warn:()=>{}});await restarted.start();s=await restarted.command(id,'state');assert.equal(s.appearance.fontSize,20);assert.equal(s.appearance.treeLines,false)
})
test('backup integrity rejects changed content, cyclic parent references, and false attachment targets',async()=>{
  const f=await fixture(),id=f.first.id;const {text}=await f.cmd(id,'exportBackup'),data=JSON.parse(text);assert.equal((await f.cmd(id,'verifyBackup',{text})).checksummed,true);const altered=clone(data);altered.workspaces[0].name='Tampered';await assert.rejects(f.cmd(id,'verifyBackup',{text:JSON.stringify(altered)}),/checksum mismatch/);delete data.integrity;data.workspaces[0].tabs[0].parentId=data.workspaces[0].tabs[0].id;await assert.rejects(f.cmd(id,'importBackup',{text:JSON.stringify(data)}),/cyclic tab tree/);data.workspaces[0].tabs[0].parentId=null;data.workspaces[0].tabs[0].bookmarkId=data.workspaces[0].root.id;await assert.rejects(f.cmd(id,'verifyBackup',{text:JSON.stringify(data)}),/bookmark attachment/)
})
test('eleven-workspace import tolerates Firefox URL serialization in the eighth workspace',async()=>{
  const f=await fixture(),id=f.first.id
  const urls=['https://EXAMPLE.org:443','https://bücher.example/café?q=one two#section','https://example.org/a/../b','https://example.org/?x=1&x=2#fragment']
  const workspaces=Array.from({length:11},(_,i)=>({id:`import-${i}`,name:`Imported ${i+1}`,containerId:'firefox-default',root:{id:'root',title:'Root',children:i===7?[{id:'folder',title:'Nested',children:urls.map((url,j)=>({id:`link-${j}`,title:`Link ${j}`,url}))}]:[{id:'link',title:'Link',url:'https://example.org/'}]},tabs:[],expanded:[],bookmarksVisible:true}))
  const text=JSON.stringify({format:'arcbery-workspaces',version:1,identities:[],workspaces})
  const create=f.api.bookmarks.create
  f.api.bookmarks.create=async options=>create(options.url?{...options,url:new URL(options.url).href}:options)
  const result=await f.cmd(id,'importBackup',{text});await f.settle();assert.equal(result.count,11)
  const imported=Object.values(f.storage[STORAGE_KEY].workspaces).find(w=>w.name==='Imported 8')
  const tree=(await f.api.bookmarks.getSubTree(imported.folderId))[0]
  assert.deepEqual(tree.children[0].children.map(n=>n.url),urls.map(url=>new URL(url).href))
  assert.equal(f.storage['arcbery.transactions.v1'].length,0)
})
test('all eleven imported workspaces are discoverable and restorable from a fresh window',async()=>{
  const f=await fixture(),id=f.first.id
  const workspaces=Array.from({length:11},(_,i)=>({id:`import-${i}`,name:`Imported ${i+1}`,containerId:'firefox-default',status:i===10?'archived':'closed',root:{id:'root',title:'Root',children:[{id:'link',title:'Link',url:`https://example.org/${i}`}]},tabs:[],expanded:[],bookmarksVisible:true}))
  const text=JSON.stringify({format:'arcbery-workspaces',version:1,identities:[],workspaces})
  const before=f.addWindow();await f.settle();assert.equal((await f.state(before.id)).workspaces.some(w=>w.name==='Imported 1'),false)
  assert.equal((await f.cmd(id,'importBackup',{text})).count,11);await f.settle()
  const fresh=f.addWindow();await f.settle()
  const first=(await f.state(id)).workspaces.filter(w=>w.name.startsWith('Imported '))
  assert.equal(first.length,11)
  for(const win of [before,fresh]){
    const state=await f.state(win.id);assert.equal(state.workspace.fresh,true)
    assert.deepEqual(state.workspaces.filter(w=>w.name.startsWith('Imported ')),first)
    assert.equal(state.workspaces.filter(w=>w.name.startsWith('Imported ')&&w.status==='closed').length,10)
    assert.equal(state.workspaces.filter(w=>w.name.startsWith('Imported ')&&w.status==='archived').length,1)
  }
  const target=first.find(w=>w.name==='Imported 11');await f.cmd(fresh.id,'restore',{workspaceId:target.id});await f.settle()
  const state=await f.state(fresh.id);assert.equal(state.workspace.id,target.id);assert.equal(state.root.children[0].url,'https://example.org/10')
  assert.equal(state.workspace.containerId,'firefox-default');assert.equal(state.workspace.fresh,false)
})
test('a real URL mismatch in workspace eight reports the location and rolls back the whole import',async()=>{
  const f=await fixture(),id=f.first.id,size=f.nodes.size,initial=Object.keys(f.storage[STORAGE_KEY].workspaces)
  const url='https://example.org/?token=private#anchor'
  const workspaces=Array.from({length:11},(_,i)=>({id:`import-${i}`,name:`Imported ${i+1}`,containerId:'firefox-default',root:{id:'root',title:'Root',children:[{id:'folder',title:'Folder',children:[{id:'link',title:'Link',url:i===7?url:'https://example.org/'}]}]},tabs:[]}))
  const text=JSON.stringify({format:'arcbery-workspaces',version:1,identities:[],workspaces})
  const create=f.api.bookmarks.create
  f.api.bookmarks.create=async options=>create(options.url===url?{...options,url:'https://example.org/?token=private#changed'}:options)
  await assert.rejects(f.cmd(id,'importBackup',{text}),/imported bookmark type or URL mismatch \(workspace 8, root\/1\/1\)/)
  assert.equal(f.nodes.size,size);assert.deepEqual(Object.keys(f.storage[STORAGE_KEY].workspaces),initial)
  const tx=f.storage['arcbery.transactions.v1'][0];assert.equal(tx.completedWorkspaces,7);assert.equal(tx.phase,'interrupted');assert.ok(!tx.error.includes('private'))
  await f.cmd(id,'dismissTransaction',{id:tx.id,confirmed:true})
  f.api.bookmarks.create=create
  assert.equal((await f.cmd(id,'importBackup',{text})).count,11)
  assert.equal(Object.keys(f.storage[STORAGE_KEY].workspaces).length,initial.length+11)
})
test('import read-back detects native store corruption and rolls back',async()=>{
  const f=await fixture(),id=f.first.id;await f.cmd(id,'saveActiveTab');const {text}=await f.cmd(id,'exportBackup'),size=f.nodes.size;const create=f.api.bookmarks.create;f.api.bookmarks.create=async options=>create(options.url?{...options,url:'https://wrong.example/'}:options);await assert.rejects(f.cmd(id,'importBackup',{text}),/imported bookmark type or URL mismatch/);assert.equal(f.nodes.size,size);const records=f.storage['arcbery.transactions.v1'];assert.equal(records.length,1);assert.equal(records[0].input,text);assert.equal(records[0].phase,'interrupted')
})
test('write-ahead checkpoint is durable before mutation, interrupted record survives restart and can be downloaded',async()=>{
  const f=await fixture(),id=f.first.id;await f.cmd(id,'saveActiveTab');const before=(await f.state(id)).root.children[0];const move=f.api.bookmarks.move;f.api.bookmarks.move=async (...args)=>{const journal=f.storage['arcbery.transactions.v1'];assert.equal(journal.at(-1).phase,'prepared');assert.ok(JSON.parse(journal.at(-1).backup).integrity);throw Error('simulated interrupted transfer')};await assert.rejects(f.cmd(id,'transfer',{bookmarkId:before.id}),/simulated interrupted transfer/);f.api.bookmarks.move=move;await f.controller.idle();const restarted=createWorkspaceController(f.api,{warn:()=>{}});await restarted.start();const s=await restarted.command(id,'state');assert.equal(s.transactions.length,1);const tx=s.transactions[0];assert.equal(tx.phase,'interrupted');const cp=await restarted.command(id,'transactionBackup',{id:tx.id});assert.equal(JSON.parse(cp.text).workspaces[0].root.children[0].id,before.id);assert.equal((await restarted.command(id,'verifyBackup',{text:cp.text})).checksummed,true);assert.ok(f.nodes.has(before.id));await restarted.command(id,'dismissTransaction',{id:tx.id,confirmed:true});assert.equal((await restarted.command(id,'state')).transactions.length,0)
})
test('checkpoint storage failure prevents bulk mutation',async()=>{
  const f=await fixture(),id=f.first.id,size=f.nodes.size,store=f.api.storage.local.set;f.api.storage.local.set=async value=>{if('arcbery.transactions.v1' in value)throw Error('disk write failed');return store(value)};await assert.rejects(f.cmd(id,'bulkImport',{text:'https://safe.example/'}),/disk write failed/);assert.equal(f.nodes.size,size)
})
test('startup detects a prepared journal as interrupted and never replays native mutations',async()=>{
  const f=await fixture(),id=f.first.id,backup=(await f.cmd(id,'exportBackup')).text,size=f.nodes.size
  f.storage['arcbery.transactions.v1']=[{id:'prepared',kind:'identity change',phase:'prepared',backup,startedAt:1},{id:'committed',kind:'workspace transfer',phase:'committed',backup,startedAt:1}]
  const restarted=createWorkspaceController(f.api,{warn:()=>{}});await restarted.start();const s=await restarted.command(id,'state');assert.equal(s.transactions.length,1);assert.equal(s.transactions[0].id,'prepared');assert.equal(s.transactions[0].phase,'interrupted');assert.equal(f.nodes.size,size);assert.equal((await restarted.command(id,'transactionBackup',{id:'prepared'})).text,backup)
})

test('mixed grouping verifies selected closed folder, live bookmark, and ordinary tab together',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId
  const a=(await f.state(id)).tabs[0];await f.cmd(id,'saveTab',{tabId:a.id});await f.cmd(id,'folder',{name:'Old folder'})
  let s=await f.state(id);const saved=s.root.children.find(x=>x.url),folder=s.root.children.find(x=>!x.url)
  await f.cmd(id,'bulkImport',{parentId:folder.id,text:'https://closed.example/'})
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://regular.example/',active:false});await f.settle()
  await f.cmd(id,'groupTabs',{tabIds:[a.id,b.id],bookmarkIds:[folder.id],name:'Everything'});await f.settle();s=await f.state(id)
  assert.equal(s.root.children.length,1);const group=s.root.children[0];assert.equal(group.title,'Everything');assert.deepEqual(new Set(group.children.map(x=>x.id)),new Set([folder.id,saved.id,s.tabs.find(t=>t.id===b.id).bookmarkId]));assert.equal(group.children.find(x=>x.id===folder.id).children[0].url,'https://closed.example/');assert.equal(s.tabs.find(t=>t.id===a.id).bookmarkId,saved.id)
})
test('group verifies actual attachment write and rolls back if Firefox ignores it',async()=>{
  const f=await fixture(),id=f.first.id;const s=await f.state(id),a=s.tabs[0];await f.cmd(id,'folder',{name:'Original'});const folder=(await f.state(id)).root.children[0]
  const set=f.api.sessions.setTabValue;f.api.sessions.setTabValue=async(tid,key,value)=>{if(key===TAB_KEY)return;return set(tid,key,value)}
  await assert.rejects(f.cmd(id,'groupTabs',{tabIds:[a.id],bookmarkIds:[folder.id],name:'Mixed'}),/Not all selected tabs/);f.api.sessions.setTabValue=set;await f.controller.idle()
  const after=await f.state(id);assert.equal(after.root.children.length,1);assert.equal(after.root.children[0].id,folder.id);assert.equal(after.tabs[0].bookmarkId,null)
})
test('Markdown export includes folded tab branches and saved URLs without duplicate descendants',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',active:false,openerTabId:a.id});const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://grandchild.example/',active:false,openerTabId:b.id});await f.settle()
  await f.cmd(id,'foldTab',{tabId:a.id});const text=(await f.cmd(id,'markdown',{tabIds:[a.id,b.id]})).text;assert.equal(text.split('\n').length,3);assert.match(text,/\n  - .*child\.example/);assert.match(text,/\n    - .*grandchild\.example/)
  await f.cmd(id,'saveTab',{tabId:a.id});await f.settle();const s=await f.state(id),folder=s.root.children.find(n=>!n.url);assert.ok(folder);assert.equal(folder.children[1].children[1].url,'https://grandchild.example/');await f.api.tabs.update(b.id,{url:'https://navigated.example/'});await f.settle()
  const mixed=(await f.cmd(id,'markdown',{bookmarkIds:[folder.id],tabIds:[a.id,b.id,c.id]})).text;assert.ok(!mixed.includes('navigated.example'));assert.equal((mixed.match(/<https:\/\/child\.example\/>/g)||[]).length,1);assert.equal((mixed.match(/<https:\/\/grandchild\.example\/>/g)||[]).length,1)
})
test('shortcut pins full tab branch into native folders and retains live tab IDs',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0];const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://branch.example/',active:false,openerTabId:a.id});await f.settle();await f.cmd(id,'saveActiveTab',{tabId:a.id});await f.settle();const s=await f.state(id),folder=s.root.children[0];assert.ok(folder.children);assert.deepEqual(folder.children.map(n=>n.url),[a.url,b.url]);assert.ok(s.tabs.every(t=>t.bookmarkId));assert.deepEqual(new Set(s.tabs.map(t=>t.id)),new Set([a.id,b.id]))
})
test('folder unloading follows nested live descendants, creates blank only if no outside tab, and reports browser refusal',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0];await f.cmd(id,'groupTabs',{tabIds:[a.id],name:'Outer'});let s=await f.state(id);const outer=s.root.children[0];await f.cmd(id,'folder',{parentId:outer.id,name:'Inner'});s=await f.state(id);const inner=s.root.children[0].children.find(n=>!n.url)
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://inner.example/',active:false,openerTabId:a.id});await f.settle();await f.cmd(id,'saveTab',{tabId:b.id,parentId:inner.id});const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://refuse.example/',active:false,openerTabId:b.id});await f.settle()
  const discard=f.api.tabs.discard;f.api.tabs.discard=async(tid)=>{if(tid===c.id)return;return discard(tid)};const r=await f.cmd(id,'unloadFolder',{folderId:outer.id});await f.settle();assert.equal(r.unloaded,2);assert.equal(r.remaining,1);assert.deepEqual(r.reasons,{'Firefox refused':1});assert.ok(f.tabs.get(a.id).discarded&&f.tabs.get(b.id).discarded&&!f.tabs.get(c.id).discarded);assert.ok([...f.tabs.values()].some(t=>t.active&&t.url==='about:newtab'));assert.equal((await f.state(id)).tabs.length,4)
})

test('workspace merge moves native folder and same-identity live tabs intact, including ordinary tree branches',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0];await f.cmd(id,'rename',{name:'Research'});await f.cmd(id,'groupTabs',{tabIds:[a.id],name:'Saved'});let s=await f.state(id),source=s.workspace,root=s.root.id,oldBookmark=s.tabs[0].bookmarkId
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',active:false,openerTabId:a.id});const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://ordinary.example/',active:false});await f.settle()
  const destWin=f.addWindow({cookieStoreId:cid,url:'https://destination.example/'});await f.settle();const target=(await f.state(destWin.id)).workspace
  const result=await f.cmd(id,'mergeWorkspace',{workspaceId:target.id,confirmed:true});await f.settle();s=await f.state(destWin.id);assert.equal(result.folderId,root);assert.equal(result.transferredTabs,3);assert.equal(f.wins.has(id),false);assert.ok(!f.storage[STORAGE_KEY].workspaces[source.id]);assert.equal(f.nodes.get(root).parentId,s.root.id);const nested=s.root.children.find(n=>n.id===root);assert.equal(nested.title,'Research');assert.ok(s.tabs.find(t=>t.id===a.id).bookmarkId===oldBookmark);assert.ok(s.tabs.find(t=>t.id===b.id).bookmarkId);assert.ok(s.tabs.find(t=>t.id===c.id).bookmarkId);assert.equal(s.tabs.find(t=>t.id===b.id).parentId,a.id);assert.equal(s.tabs.filter(t=>[a.id,b.id,c.id].includes(t.id)).length,3);assert.equal(f.storage['arcbery.transactions.v1'].length,0)
})
test('workspace merge into another identity recreates unloaded tabs and preserves the saved original URL',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0];await f.cmd(id,'saveTab',{tabId:a.id});let s=await f.state(id),source=s.workspace,bookmark=s.tabs[0].bookmarkId;await f.api.tabs.update(a.id,{url:'https://current.example/'});await f.cmd(id,'protectTab',{tabId:a.id,protected:true});await f.settle()
  const targetWin=f.addWindow();await f.settle();await f.cmd(targetWin.id,'initialize',{containerId:'firefox-default'});await f.settle();let d=await f.state(targetWin.id);assert.equal(d.workspace.containerId,'firefox-default');await f.cmd(id,'mergeWorkspace',{workspaceId:d.workspace.id,confirmed:true});await f.settle();d=await f.state(targetWin.id);const moved=d.tabs.find(t=>t.bookmarkId===bookmark);assert.ok(moved&&moved.id!==a.id);assert.ok(moved.discarded&&moved.protected);assert.equal(moved.cookieStoreId,'firefox-default');assert.equal(moved.url,'https://current.example/');assert.equal(f.nodes.get(bookmark).url,a.url);assert.ok(!f.wins.has(id)&&!f.storage[STORAGE_KEY].workspaces[source.id]);assert.ok(f.identities.has(f.identity.cookieStoreId));assert.ok(!f.tabs.has(a.id))
})
test('closed workspaces can merge without creating windows; saved snapshots and original IDs survive',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId;const sourceWin=f.addWindow({cookieStoreId:cid,url:'https://source.example/'});await f.settle();let s=await f.state(sourceWin.id);const source=s.workspace;await f.cmd(sourceWin.id,'saveTab',{tabId:s.tabs[0].id});const sourceBookmark=(await f.state(sourceWin.id)).tabs[0].bookmarkId;await f.cmd(sourceWin.id,'closeWorkspace');await f.settle()
  const targetWin=f.addWindow({cookieStoreId:cid,url:'https://target.example/'});await f.settle();const target=(await f.state(targetWin.id)).workspace;await f.cmd(targetWin.id,'closeWorkspace');await f.settle();const before=f.wins.size
  await f.cmd(id,'mergeWorkspace',{sourceId:source.id,workspaceId:target.id,confirmed:true});await f.settle();assert.equal(f.wins.size,before);const dest=f.storage[STORAGE_KEY].workspaces[target.id];assert.ok(dest&&!f.storage[STORAGE_KEY].workspaces[source.id]);assert.equal(f.nodes.get(source.folderId).parentId,dest.folderId);assert.ok(dest.snapshot.some(t=>t.bookmarkId===sourceBookmark&&t.discarded));assert.ok(dest.snapshot.some(t=>t.url==='https://target.example/'));assert.equal(new Set(dest.snapshot.map(t=>t.id)).size,dest.snapshot.length);assert.ok(!dest.nativeSessionId)
  const backup=await f.cmd(id,'exportBackup');assert.ok((await f.cmd(id,'verifyBackup',{text:backup.text})).checksummed)
})
test('workspace merge rolls back on failed native root move without closing source or deleting bookmarks',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0];await f.cmd(id,'saveTab',{tabId:a.id});const source=(await f.state(id)).workspace,root=source.folderId,bid=(await f.state(id)).tabs[0].bookmarkId
  const targetWin=f.addWindow({cookieStoreId:cid,url:'https://dest.example/'});await f.settle();const target=(await f.state(targetWin.id)).workspace;const move=f.api.bookmarks.move;f.api.bookmarks.move=async(b,opts)=>{if(b===root&&opts.parentId===target.folderId)return f.api.bookmarks.get(b).then(x=>x[0]);return move(b,opts)}
  await assert.rejects(f.cmd(id,'mergeWorkspace',{workspaceId:target.id,confirmed:true}),/did not move/);f.api.bookmarks.move=move;await f.controller.idle();assert.ok(f.wins.has(id));assert.equal(f.nodes.get(root).parentId,f.storage[STORAGE_KEY].rootId);assert.equal(f.tabs.get(a.id).windowId,id);assert.equal((await f.state(id)).tabs.find(t=>t.id===a.id).bookmarkId,bid);assert.ok(f.storage[STORAGE_KEY].workspaces[source.id]);assert.equal(f.storage['arcbery.transactions.v1'].at(-1).phase,'interrupted')
})
test('merge retains verified destination and source recovery when closing the old window fails',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0];await f.cmd(id,'saveTab',{tabId:a.id});const s=await f.state(id),source=s.workspace,root=s.root.id,bid=s.tabs[0].bookmarkId
  const destWin=f.addWindow({cookieStoreId:cid,url:'https://destination.example/'});await f.settle();const dest=(await f.state(destWin.id)).workspace
  const remove=f.api.windows.remove;f.api.windows.remove=async wid=>{if(wid===id)throw Error('Window close refused');return remove(wid)}
  await assert.rejects(f.cmd(id,'mergeWorkspace',{workspaceId:dest.id,confirmed:true}),/Window close refused/);f.api.windows.remove=remove;await f.controller.idle()
  const state=await f.state(destWin.id);assert.ok(state.tabs.some(t=>t.id===a.id&&t.bookmarkId===bid));assert.equal(f.nodes.get(root).parentId,dest.folderId);assert.ok(f.wins.has(id));assert.notEqual(f.storage[STORAGE_KEY].workspaces[source.id].folderId,root);assert.equal(f.storage['arcbery.transactions.v1'].at(-1).phase,'interrupted')
})


test('grouping a selected root and overlapping descendants writes a durable native folder for every subtree',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://branch.example/',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://grandchild.example/',openerTabId:b.id,active:false})
  const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://sibling.example/',openerTabId:a.id,active:false})
  await f.settle();await f.cmd(id,'groupTabs',{tabIds:[a.id,b.id,c.id],name:'Research'});await f.settle()
  let s=await f.state(id),outer=s.root.children[0],branch=outer.children[0],nested=branch.children.find(n=>!n.url)
  assert.equal(outer.title,'Research');assert.equal(outer.children.length,1);assert.equal(branch.title,a.title)
  assert.deepEqual(branch.children.filter(n=>n.url).map(n=>n.url),[a.url,d.url]);assert.deepEqual(nested.children.map(n=>n.url),[b.url,c.url])
  assert.equal(new Set(s.tabs.map(t=>t.bookmarkId)).size,4);assert.ok(s.tabs.every(t=>t.bookmarkId));assert.deepEqual(new Set(s.tabs.map(t=>t.id)),new Set([a.id,b.id,c.id,d.id]))
  const tree=clone(s.root);await f.cmd(id,'newTab');for(const tid of [a.id,b.id,c.id,d.id])await f.api.tabs.remove(tid);await f.settle();s=await f.state(id);assert.deepEqual(s.root,tree);assert.equal(s.tabs.length,1)
})

test('mixed grouping preserves selected saved folders and includes unsaved branches below their live bookmarks',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'groupTabs',{tabIds:[a.id],name:'Saved'});let s=await f.state(id),saved=s.root.children[0],bmark=saved.children[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://grandchild.example/',openerTabId:b.id,active:false})
  const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://other.example/',active:false})
  await f.settle();await f.cmd(id,'groupTabs',{tabIds:[a.id,b.id,d.id],bookmarkIds:[saved.id,bmark.id],name:'Mixed research'});await f.settle();s=await f.state(id)
  const outer=s.root.children[0],preserved=outer.children.find(n=>n.id===saved.id),branch=preserved.children[0],nested=branch.children.find(n=>!n.url)
  assert.equal(branch.children[0].id,bmark.id);assert.deepEqual(nested.children.map(n=>n.url),[b.url,c.url]);assert.ok(outer.children.some(n=>n.url===d.url));assert.ok(s.tabs.every(t=>t.bookmarkId))
  await f.cmd(id,'undo');await f.settle();s=await f.state(id);assert.equal(s.root.children[0].id,saved.id);assert.deepEqual(s.root.children[0].children.map(n=>n.id),[bmark.id]);assert.equal(s.tabs.find(t=>t.id===a.id).bookmarkId,bmark.id);assert.equal(s.tabs.length,4)
})

test('grouped native subtree rejects a misplaced descendant and rolls back all added folders and bindings',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0],root=(await f.state(id)).root
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:a.id,active:false})
  await f.settle();const create=f.api.bookmarks.create
  f.api.bookmarks.create=async info=>create(info.url===b.url?{...info,parentId:root.id}:info)
  await assert.rejects(f.cmd(id,'groupTabs',{tabIds:[a.id],name:'Failed nested group'}),/Not all selected tabs|hierarchy could not be verified/)
  f.api.bookmarks.create=create;await f.controller.idle();const s=await f.state(id);assert.equal(s.root.children.length,0);assert.equal(s.tabs.length,2);assert.ok(s.tabs.every(t=>!t.bookmarkId))
})


// v0.23 regressions: test the single public action used by the sidebar.
test('saveSelection accepts nested duplicate URLs and blank descendants without dropping research',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0];const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:a.url,openerTabId:a.id,active:false});const blank=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'about:blank',openerTabId:b.id,active:false});const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://grandchild.example/',openerTabId:blank.id,active:false});await f.settle();const r=await f.cmd(id,'saveSelection',{tabIds:[a.id],name:'Research'});await f.settle();const s=await f.state(id),branch=s.root.children[0],nested=branch.children[1],underBlank=nested.children[1];assert.equal(branch.title,a.title);assert.equal(s.root.children.length,1);assert.equal(r.saved,3);assert.equal(r.skippedBlank,1);assert.equal(branch.children[0].url,a.url);assert.equal(nested.children[0].url,b.url);assert.equal(underBlank.children[0].url,c.url);assert.equal(s.tabs.find(t=>t.id===blank.id).bookmarkId,null);await f.cmd(id,'undo');await f.settle();assert.equal((await f.state(id)).root.children.length,0);assert.ok((await f.state(id)).tabs.every(t=>!t.bookmarkId))
})
test('unpinning an attached child places it at top of ordinary tabs and undo restores original location',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0];const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:a.id,active:true});await f.settle();await f.cmd(id,'saveSelection',{tabIds:[a.id]});await f.cmd(id,'newTab');await f.settle();const before=(await f.state(id)).tabs.find(t=>t.id===b.id);await f.cmd(id,'saveActiveTab',{tabId:b.id});await f.settle();let s=await f.state(id),t=s.tabs.find(t=>t.id===b.id);assert.equal(t.parentId,null);assert.equal(t.bookmarkId,null);assert.equal(t.index,0);await f.cmd(id,'undo');await f.settle();t=(await f.state(id)).tabs.find(t=>t.id===b.id);assert.equal(t.bookmarkId,before.bookmarkId);assert.equal(t.parentId,a.id);assert.equal(t.index,before.index)
})
test('closing a parent closes every descendant and one undo restores the full tree and original order',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0];const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:a.id,active:false});const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://grandchild.example/',openerTabId:b.id,active:true});await f.settle();await f.cmd(id,'renameTab',{tabId:b.id,title:'Custom child'});await f.cmd(id,'saveSelection',{tabIds:[a.id]});const before=await f.state(id);await f.cmd(id,'closeTab',{tabId:a.id,includeDescendants:true});await f.settle();assert.ok(!f.tabs.has(a.id)&&!f.tabs.has(b.id)&&!f.tabs.has(c.id));assert.equal((await f.state(id)).tabs.length,1);await f.cmd(id,'undo');await f.settle();const after=await f.state(id);assert.equal(after.tabs.length,3);const byUrl=new Map(after.tabs.map(t=>[t.url,t]));assert.equal(byUrl.get(b.url).parentId,byUrl.get(a.url).id);assert.equal(byUrl.get(c.url).parentId,byUrl.get(b.url).id);assert.equal(byUrl.get(b.url).title,'Custom child');assert.ok(byUrl.get(c.url).active);assert.deepEqual(after.tabs.map(t=>t.url),before.tabs.map(t=>t.url));assert.deepEqual(after.tabs.map(t=>t.bookmarkId),before.tabs.map(t=>t.bookmarkId));await f.cmd(id,'undo');await f.settle();assert.ok((await f.state(id)).tabs.every(t=>!t.bookmarkId));await f.cmd(id,'undo');await f.settle();assert.notEqual((await f.state(id)).tabs.find(t=>t.url===b.url).title,'Custom child')
})
test('native reopen of a parent reconnects surviving children to its new tab ID',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0];const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:a.id,active:true});await f.settle();await f.api.tabs.remove(a.id);await f.settle();assert.equal((await f.state(id)).tabs.find(t=>t.id===b.id).parentId,null);const session=(await f.api.sessions.getRecentlyClosed())[0];const {tab:p}=await f.api.sessions.restore(session.tab.sessionId);await f.settle();assert.notEqual(p.id,a.id);assert.equal((await f.state(id)).tabs.find(t=>t.id===b.id).parentId,p.id)
})
test('native reopen of part of a closed branch followed by Arcbery undo does not duplicate tabs',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0];const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:a.id,active:false});const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://grandchild.example/',openerTabId:b.id,active:false});await f.settle();await f.cmd(id,'closeTabs',{tabIds:[a.id,b.id],includeDescendants:true});await f.settle();const closed=await f.api.sessions.getRecentlyClosed();const restored=await f.api.sessions.restore(closed.find(r=>r.tab.url===b.url).tab.sessionId);await f.settle();await f.cmd(id,'undo');await f.settle();const tabs=(await f.state(id)).tabs,byUrl=new Map(tabs.map(t=>[t.url,t]));assert.equal(tabs.length,3);assert.equal(byUrl.get(b.url).id,restored.tab.id);assert.equal(byUrl.get(b.url).parentId,byUrl.get(a.url).id);assert.equal(byUrl.get(c.url).parentId,byUrl.get(b.url).id)
})
test('branch close falls back to URLs when native closed-session metadata is missing',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0];const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:a.id,active:false});await f.settle();f.api.sessions.getRecentlyClosed=async()=>[];await f.cmd(id,'closeTab',{tabId:a.id,includeDescendants:true});const r=await f.cmd(id,'undo');await f.settle();const tabs=(await f.state(id)).tabs,byUrl=new Map(tabs.map(t=>[t.url,t]));assert.equal(r.fallback,2);assert.equal(byUrl.get(b.url).parentId,byUrl.get(a.url).id);assert.equal(tabs.length,2)
})
test('protected descendants require confirmation before any branch tab is closed',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0];const b=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://protected.example/',openerTabId:a.id,autoDiscardable:false});await f.settle();await assert.rejects(f.cmd(id,'closeTab',{tabId:a.id,includeDescendants:true}),/Confirm closure/);assert.match(String(f.errors.pop()),/Confirm closure/);assert.ok(f.tabs.has(a.id)&&f.tabs.has(b.id));await f.cmd(id,'closeTab',{tabId:a.id,confirmed:true,includeDescendants:true});await f.cmd(id,'undo');await f.settle();assert.ok((await f.state(id)).tabs.find(t=>t.url===b.url).protected)
})
test('rename ordinary tabs, new folders, settings and bookmark save have individual undo records',async()=>{
  const f=await fixture(),id=f.first.id,t=(await f.state(id)).tabs[0];await f.cmd(id,'renameTab',{tabId:t.id,title:'Renamed'});await f.api.tabs.update(t.id,{title:'Browser changed'});await f.settle();assert.equal((await f.state(id)).tabs[0].title,'Renamed');await f.cmd(id,'undo');assert.equal((await f.state(id)).tabs[0].title,'Browser changed');await f.cmd(id,'saveSelection',{tabIds:[t.id]});await f.cmd(id,'folder',{name:'Folder'});await f.cmd(id,'folderColor',{folderId:(await f.state(id)).root.children.find(n=>!n.url).id,color:'#f04d4d'});await f.cmd(id,'undo');assert.deepEqual((await f.state(id)).folderColors,{});await f.cmd(id,'undo');assert.equal((await f.state(id)).root.children.length,1);await f.cmd(id,'undo');assert.equal((await f.state(id)).root.children.length,0)
})

// v0.24: exercise the public smart save action, the native folder shape, and
// the actual browser command event, not just helper functions.
test('smart save: single leaf, single deep tree, overlapping selections, and multiple independent roots',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const leaf=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://leaf.example/',active:false})
  await f.settle();await f.cmd(id,'saveSelection',{tabIds:[leaf.id],name:'stale wrapper'})
  let s=await f.state(id);assert.equal(s.root.children.length,1);assert.equal(s.root.children[0].url,leaf.url)
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://grandchild.example/',openerTabId:b.id,active:false})
  await f.settle();await f.cmd(id,'saveSelection',{tabIds:[a.id,b.id,c.id],name:'stale wrapper'})
  s=await f.state(id);const branch=s.root.children.find(n=>!n.url)
  assert.equal(branch.title,a.title);assert.deepEqual(branch.children.map(n=>n.title),[a.title,b.title]);assert.deepEqual(branch.children[1].children.map(n=>n.url),[b.url,c.url]);assert.equal(s.root.children.length,2)
  const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://sibling1.example/',active:false})
  const e=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://sibling2.example/',active:false})
  await f.settle();await assert.rejects(f.cmd(id,'saveSelection',{tabIds:[d.id,e.id]}),/Enter a folder name/);f.errors.length=0
  await f.cmd(id,'saveSelection',{tabIds:[d.id,e.id],name:'Siblings'});await f.settle();s=await f.state(id)
  assert.deepEqual(new Set(s.root.children.find(n=>n.title==='Siblings').children.map(n=>n.url)),new Set([d.url,e.url]));assert.equal(s.tabs.length,6)
  await assert.rejects(f.cmd(id,'saveSelection',{tabIds:[leaf.id]}),/Choose unsaved tabs/);f.errors.length=0
  assert.equal((await f.state(id)).root.children.length,3)
})
test('smart selection policy deduplicates explicit descendants of selected native folders',()=>{
  const root={id:'root',children:[{id:'folder',children:[{id:'nested',children:[{id:'b',url:'https://b.example/'}]}]},{id:'leaf',url:'https://leaf.example/'}]}
  const tabs=[{id:1,bookmarkId:'b'},{id:2,parentId:1,url:'about:blank'},{id:3}]
  assert.equal(bookmarkSaveMode(tabs,root,{tabIds:[1]}).mode,'none')
  assert.equal(bookmarkSaveMode(tabs,root,{bookmarkIds:['folder','nested','b'],tabIds:[1]}).mode,'none')
  assert.equal(bookmarkSaveMode(tabs,root,{bookmarkIds:['folder'],tabIds:[2]}).mode,'direct')
  assert.equal(bookmarkSaveMode(tabs,root,{bookmarkIds:['folder'],tabIds:[2,3]}).mode,'group')
  assert.equal(bookmarkSaveMode(tabs,root,{bookmarkIds:['leaf','folder']}).mode,'group')
})
test('explicit folder availability is independent of smart save mode and rejects ineligible selections',()=>{
  const root={id:'root',children:[{id:'folder',children:[{id:'a',url:'https://a.example/'},{id:'b',url:'https://b.example/'}]}]}
  const tabs=[{id:1,bookmarkId:'a'},{id:2,bookmarkId:'b',parentId:1},{id:3,url:'https://c.example/'},{id:4,url:'https://d.example/',parentId:3},{id:5,url:'about:config'},{id:6,url:'about:blank'}]
  for(const args of [{tabIds:[1]},{tabIds:[1,2]},{tabIds:[3,4]},{tabIds:[1],bookmarkIds:['folder']},{bookmarkIds:['a']}] )assert.equal(bookmarkSaveMode(tabs,root,args).canGroup,true)
  for(const args of [{tabIds:[3]},{bookmarkIds:['folder']},{tabIds:[1,5]},{tabIds:[6]}])assert.equal(bookmarkSaveMode(tabs,root,args).canGroup,false)
})
test('shortcut unpins a deeply nested live bookmark by ID, preserves duplicates and children, clears association, and undo restores location',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://leaf.example/',openerTabId:b.id,active:true})
  const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',active:false})
  await f.settle();await f.cmd(id,'saveSelection',{tabIds:[a.id]});await f.cmd(id,'saveSelection',{tabIds:[d.id]});await f.settle()
  const before=await f.state(id),original=before.tabs.find(t=>t.id===b.id),duplicate=before.tabs.find(t=>t.id===d.id),oldParent=f.nodes.get(original.bookmarkId).parentId
  await f.api.tabs.update(b.id,{active:true,url:'https://child.example/navigated'});await f.settle()
  f.api.commands.onCommand.emit('workspace_save_active_tab',await f.api.tabs.get(b.id));await f.settle()
  let s=await f.state(id),t=s.tabs.find(t=>t.id===b.id)
  assert.equal(t.bookmarkId,null);assert.equal(t.parentId,null);assert.equal(t.index,0);assert.equal(t.url,'https://child.example/navigated');assert.equal(await f.api.sessions.getTabValue(b.id,TAB_KEY),undefined)
  assert.equal(s.tabs.find(t=>t.id===c.id).parentId,b.id);assert.ok(s.tabs.find(t=>t.id===c.id).bookmarkId);assert.equal(s.tabs.find(t=>t.id===d.id).bookmarkId,duplicate.bookmarkId);assert.equal(f.nodes.get(original.bookmarkId).parentId,f.storage[STORAGE_KEY].deletedFoldersId)
  await f.cmd(id,'undo');await f.settle();s=await f.state(id);t=s.tabs.find(t=>t.id===b.id);assert.equal(t.bookmarkId,original.bookmarkId);assert.equal(t.parentId,a.id);assert.equal(f.nodes.get(original.bookmarkId).parentId,oldParent)
  assert.equal(s.tabs.length,4)
})
test('failed nested detach rolls back bookmark move and leaves binding intact',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],b=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://child.example/',openerTabId:a.id,active:true})
  await f.settle();await f.cmd(id,'saveSelection',{tabIds:[a.id]});const before=await f.state(id)
  const remove=f.api.sessions.removeTabValue;f.api.sessions.removeTabValue=async(tid,key)=>{if(tid===b.id&&key===TAB_KEY)throw Error('Detach failed');return remove(tid,key)}
  await assert.rejects(f.cmd(id,'saveActiveTab',{tabId:b.id}),/Detach failed/);f.errors.length=0;f.api.sessions.removeTabValue=remove
  const after=await f.state(id);assert.deepEqual(after.root,before.root);assert.equal(after.tabs.find(t=>t.id===b.id).bookmarkId,before.tabs.find(t=>t.id===b.id).bookmarkId)
})

test('extend a pinned parent in place with recursively saved children and reuse its branch folder on subsequent saves',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'folder',{name:'Existing research'});let s=await f.state(id),outer=s.root.children[0];await f.cmd(id,'saveTab',{tabId:a.id,parentId:outer.id});await f.settle()
  const original=(await f.state(id)).tabs[0].bookmarkId
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://b.example/',title:'B',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://c.example/',title:'C',openerTabId:b.id,active:false})
  const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://d.example/',title:'D',openerTabId:c.id,active:false})
  await f.settle();s=await f.state(id);assert.equal(bookmarkSaveMode(s.tabs,s.root,{tabIds:[a.id]}).extend,true)
  await f.cmd(id,'saveSelection',{tabIds:[a.id],expectedTree:bookmarkSaveIntent(s.tabs,s.root,{tabIds:[a.id]})});await f.settle();s=await f.state(id)
  const branch=s.root.children[0].children[0],nested=branch.children[1],deep=nested.children[1]
  assert.equal(s.root.children.length,1);assert.equal(branch.children[0].id,original);assert.equal(nested.title,'B');assert.equal(deep.title,'C');assert.deepEqual(deep.children.map(n=>n.url),[c.url,d.url]);assert.ok(s.tabs.every(t=>t.bookmarkId));assert.equal(bookmarkSaveMode(s.tabs,s.root,{tabIds:[a.id]}).mode,'none')
  const e=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://e.example/',title:'E',openerTabId:c.id,active:false});await f.settle()
  await f.cmd(id,'saveSelection',{tabIds:[a.id]});await f.settle();s=await f.state(id)
  const again=s.root.children[0].children[0];assert.equal(again.id,branch.id);assert.equal(again.children[1].id,nested.id);assert.equal(again.children[1].children[1].id,deep.id)
  assert.deepEqual(again.children[1].children[1].children.map(n=>n.url),[c.url,d.url,e.url]);assert.ok(s.tabs.every(t=>t.bookmarkId));assert.equal(projectTabs(s.tabs).children.size,0)
  await f.cmd(id,'undo');await f.settle();s=await f.state(id);assert.deepEqual(s.root.children[0].children[0],branch);assert.equal(s.tabs.find(t=>t.id===e.id).bookmarkId,null)
})
test('save rejects a stale sidebar branch instead of flattening or omitting descendants',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://b.example/',openerTabId:a.id,active:false});await f.settle();const before=await f.state(id),expectedTree=bookmarkSaveIntent(before.tabs,before.root,{tabIds:[a.id]})
  await f.cmd(id,'moveTab',{tabId:b.id,parentId:null});await f.settle()
  await assert.rejects(f.cmd(id,'saveSelection',{tabIds:[a.id],expectedTree}),/tab tree changed/);f.errors.length=0
  const s=await f.state(id);assert.equal(s.root.children.length,0);assert.ok(s.tabs.every(t=>!t.bookmarkId));assert.equal(s.transactions.length,0)
})
test('save keeps explicit parent metadata even if another session field cannot be read',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://b.example/',active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://c.example/',active:false})
  await f.settle();await f.cmd(id,'moveTab',{tabId:b.id,parentId:a.id});await f.cmd(id,'moveTab',{tabId:c.id,parentId:b.id});await f.settle()
  // Firefox may omit openerTabId. Arcbery's own persisted tree is authoritative.
  delete f.tabs.get(b.id).openerTabId;delete f.tabs.get(c.id).openerTabId
  const get=f.api.sessions.getTabValue;f.api.sessions.getTabValue=async(tid,key)=>{if(key==='data')throw Error('Unavailable optional data');return get(tid,key)}
  await f.cmd(id,'saveSelection',{tabIds:[a.id]});await f.settle();const s=await f.state(id)
  assert.equal(s.root.children[0].children[1].children[1].url,c.url);assert.ok(s.tabs.every(t=>t.bookmarkId))
})
test('do not silently skip a descendant whose initial URL is still loading',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'about:blank',status:'loading',openerTabId:a.id,active:false});await f.settle()
  await assert.rejects(f.cmd(id,'saveSelection',{tabIds:[a.id]}),/still navigating/);f.errors.length=0;assert.equal((await f.state(id)).root.children.length,0)
  await f.api.tabs.update(b.id,{url:'https://loaded.example/',status:'complete'});await f.settle();await f.cmd(id,'saveSelection',{tabIds:[a.id]});await f.settle();assert.equal((await f.state(id)).root.children[0].children[1].url,'https://loaded.example/')
})

test('save a native folder in place: convert all ordinary descendants even when tabs.query supplies stale blank URLs',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'folder',{name:'Outer'});let s=await f.state(id);const outer=s.root.children[0]
  await f.cmd(id,'folder',{name:'Inner',parentId:outer.id});s=await f.state(id);const inner=s.root.children[0].children[0]
  await f.cmd(id,'saveTab',{tabId:a.id,parentId:inner.id});await f.settle()
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',title:'Child',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://leaf.example/',title:'Leaf',openerTabId:b.id,active:false})
  const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://sibling.example/',title:'Sibling',openerTabId:a.id,active:false})
  await f.settle();const query=f.api.tabs.query;f.api.tabs.query=async opts=>(await query(opts)).map(t=>[b.id,c.id,d.id].includes(t.id)?{...t,url:'about:blank'}:t)
  s=await f.state(id);assert.equal(bookmarkSaveMode(s.tabs,s.root,{bookmarkIds:[inner.id]}).extend,true)
  const result=await f.cmd(id,'saveSelection',{bookmarkIds:[inner.id],expectedTree:bookmarkSaveIntent(s.tabs,s.root,{bookmarkIds:[inner.id]})})
  await f.settle();s=await f.state(id);assert.equal(result.saved,4);assert.equal(result.skippedBlank,0)
  const preserved=s.root.children[0].children[0];assert.equal(preserved.id,inner.id);assert.equal(s.root.children.length,1);const branch=preserved.children[0]
  assert.equal(branch.children[0].url,a.url);assert.deepEqual(branch.children[1].children.map(n=>n.url),[b.url,c.url]);assert.equal(branch.children[2].url,d.url)
  assert.ok(s.tabs.every(t=>t.bookmarkId));assert.equal(projectTabs(s.tabs).children.size,0)
  const report=JSON.parse((await f.cmd(id,'saveDiagnostics')).text);assert.equal(report.stage,'complete');assert.equal(report.counts.unresolved,0);assert.equal(report.rows.filter(r=>r.queryUrl==='blank'&&r.getUrl==='web').length,3)
})
test('save uses committed URLs rather than blank pending URLs, and recovers explicit pending and network-error destinations',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/path?x=1#frag',pendingUrl:'about:blank',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'about:blank',pendingUrl:'https://pending.example/path',status:'loading',openerTabId:b.id,active:false})
  const failed='https://failed.example/path?x=1#frag';const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'about:neterror?e=dnsNotFound&u='+encodeURIComponent(failed),title:'Failed page',openerTabId:b.id,active:false})
  await f.settle();const result=await f.cmd(id,'saveSelection',{tabIds:[a.id]});await f.settle();const s=await f.state(id)
  const branch=s.root.children[0].children[1];assert.deepEqual(branch.children.map(n=>n.url),[b.url,c.pendingUrl,failed]);assert.equal(result.saved,4);assert.equal(result.skippedBlank,0)
  assert.ok(s.tabs.every(t=>t.bookmarkId));assert.equal(f.tabs.get(c.id).url,'about:blank');assert.equal(f.tabs.get(d.id).url,d.url)
  const report=JSON.parse((await f.cmd(id,'saveDiagnostics')).text);assert.equal(report.stage,'complete');assert.ok(report.rows.some(r=>r.source==='pending'));assert.ok(report.rows.some(r=>r.source==='error-target'))
  assert.ok(!JSON.stringify(report).includes('example'));assert.ok(!JSON.stringify(report).includes('Failed page'))
})
test('an unresolved URL-like title prevents partial saving and diagnostics contain no addresses or titles',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:a.id});await f.settle();const before=(await f.state(id)).root
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'about:blank',title:'private.example/path?token=SECRET',status:'complete',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://actual.example/',openerTabId:a.id,active:false});await f.settle()
  await assert.rejects(f.cmd(id,'saveSelection',{tabIds:[a.id]}),/no usable address from Firefox/);f.errors.length=0;await f.settle();let s=await f.state(id)
  assert.deepEqual(s.root,before);assert.equal(s.tabs.find(t=>t.id===c.id).bookmarkId,null);assert.equal(s.transactions.length,0)
  const text=(await f.cmd(id,'saveDiagnostics')).text,report=JSON.parse(text);assert.equal(report.stage,'address-unavailable');assert.equal(report.counts.unresolved,1);assert.ok(report.rows.some(r=>r.titleLooksLikeAddress&&r.target==='unresolved'));assert.ok(!/private\.example|actual\.example|SECRET/.test(text))
  await f.api.tabs.update(b.id,{url:'https://resolved.example/',status:'complete'});await f.settle();await f.cmd(id,'saveSelection',{tabIds:[a.id]});await f.settle();s=await f.state(id);assert.ok(s.tabs.every(t=>t.bookmarkId));assert.equal(s.root.children[0].children.length,3)
})
test('missing URL is not considered blank even when no title is exposed',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:undefined,title:'',openerTabId:a.id,active:false});await f.settle()
  await assert.rejects(f.cmd(id,'saveSelection',{tabIds:[a.id]}),/no usable address from Firefox/);f.errors.length=0;assert.equal((await f.state(id)).root.children.length,0)
  const report=JSON.parse((await f.cmd(id,'saveDiagnostics')).text);assert.equal(report.counts.unresolved,1);assert.equal(report.rows.find(r=>r.target==='unresolved').getUrl,'missing')
})

test('pin a temporary descendant of a saved bookmark in place without saving unrelated siblings',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const {root}=await f.state(id),outer=await f.api.bookmarks.create({parentId:root.id,title:'Research'})
  await f.cmd(id,'saveTab',{tabId:a.id,parentId:outer.id});await f.settle()
  const original=(await f.state(id)).tabs.find(t=>t.id===a.id).bookmarkId
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://middle.example/',title:'Middle',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://leaf.example/',title:'Leaf',openerTabId:b.id,active:false})
  const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://unrelated.example/',title:'Unrelated',openerTabId:a.id,active:false})
  await f.settle();let s=await f.state(id)
  const expected=bookmarkSaveIntent(s.tabs,s.root,{tabIds:[c.id]})
  assert.deepEqual(expected.map(t=>t.id).sort((a,b)=>a-b),[a.id,b.id,c.id].sort((a,b)=>a-b))
  await f.cmd(id,'saveSelection',{tabIds:[c.id],expectedTree:expected});await f.settle();s=await f.state(id)
  assert.equal(s.root.children.length,1);assert.equal(s.root.children[0].id,outer.id)
  const parent=s.root.children[0].children[0],middle=parent.children[1]
  assert.equal(parent.children[0].id,original);assert.equal(middle.title,'Middle');assert.deepEqual(middle.children.map(n=>n.url),[b.url,c.url])
  assert.equal(s.tabs.find(t=>t.id===d.id).bookmarkId,null)
  await f.cmd(id,'saveSelection',{tabIds:[d.id]});await f.settle();s=await f.state(id)
  assert.equal(s.root.children[0].children[0].id,parent.id);assert.equal(s.root.children[0].children[0].children[2].url,d.url)
  assert.ok(s.tabs.every(t=>t.bookmarkId))
  await f.cmd(id,'undo');await f.settle();s=await f.state(id);assert.equal(s.tabs.find(t=>t.id===d.id).bookmarkId,null);assert.equal(s.root.children[0].children[0].children.length,2)
})
test('shortcut unpins a temporary child of a saved root without creating a native folder; undo and redo preserve the live tab',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveActiveTab',{tabId:a.id});await f.settle()
  const child=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://temporary.example/',openerTabId:a.id,active:true});await f.settle()
  const before=await f.state(id),native=clone([...f.nodes]),original=before.tabs.find(t=>t.id===child.id)
  assert.equal(original.parentId,a.id);assert.equal(original.bookmarkId,null)
  f.api.commands.onCommand.emit('workspace_save_active_tab',await f.api.tabs.get(child.id));await f.settle()
  let s=await f.state(id),t=s.tabs.find(t=>t.id===child.id)
  assert.deepEqual(s.root,before.root);assert.deepEqual([...f.nodes],native)
  assert.equal(t.parentId,null);assert.equal(t.bookmarkId,null);assert.equal(t.index,0);assert.equal(t.active,true);assert.equal(t.url,child.url)
  assert.deepEqual(new Set(s.tabs.map(t=>t.id)),new Set([a.id,child.id]))
  assert.ok(projectTabs(s.tabs).roots.some(t=>t.id===child.id))
  await f.cmd(id,'undo');await f.settle();s=await f.state(id);t=s.tabs.find(t=>t.id===child.id)
  assert.equal(t.parentId,a.id);assert.equal(t.index,original.index);assert.deepEqual(s.root,before.root)
  await f.cmd(id,'redo');await f.settle();s=await f.state(id);t=s.tabs.find(t=>t.id===child.id)
  assert.equal(t.parentId,null);assert.equal(t.index,0);assert.deepEqual([...f.nodes],native)
})
test('unpinning a deeper temporary branch preserves its descendants and siblings even with the shelf collapsed',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveActiveTab',{tabId:a.id})
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://parent.example/',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://branch.example/',openerTabId:b.id,active:true})
  const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://leaf.example/',openerTabId:c.id,active:false})
  const sibling=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://sibling.example/',openerTabId:b.id,active:false})
  await f.settle();await f.cmd(id,'foldTab',{tabId:c.id});await f.cmd(id,'toggle');await f.settle()
  const before=await f.state(id),native=clone([...f.nodes]);assert.equal(before.workspace.bookmarksVisible,false)
  await f.cmd(id,'saveActiveTab',{tabId:c.id});await f.settle()
  const s=await f.state(id),byId=new Map(s.tabs.map(t=>[t.id,t]))
  assert.deepEqual([...f.nodes],native);assert.deepEqual(s.root,before.root);assert.equal(s.workspace.bookmarksVisible,false)
  assert.equal(byId.get(c.id).parentId,null);assert.equal(byId.get(c.id).folded,true);assert.equal(byId.get(c.id).active,true)
  assert.equal(byId.get(d.id).parentId,c.id);assert.equal(byId.get(sibling.id).parentId,b.id);assert.equal(byId.get(b.id).parentId,a.id)
  assert.ok([b,c,d,sibling].every(t=>!byId.get(t.id).bookmarkId))
})
test('temporary blank children can be unpinned; explicit Save child tabs still creates the native tree',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveActiveTab',{tabId:a.id});await f.settle()
  const child=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'about:newtab',openerTabId:a.id,active:true});await f.settle()
  const before=await f.state(id),native=clone([...f.nodes])
  await f.cmd(id,'saveActiveTab',{tabId:child.id});await f.settle();assert.equal((await f.state(id)).tabs.find(t=>t.id===child.id).parentId,null);assert.deepEqual([...f.nodes],native)
  await f.cmd(id,'undo');await f.settle();await f.api.tabs.update(child.id,{url:'https://save-child.example/'});await f.settle()
  let s=await f.state(id);assert.equal(bookmarkSaveMode(s.tabs,s.root,{tabIds:[a.id]}).extend,true)
  await f.cmd(id,'saveSelection',{tabIds:[a.id]});await f.settle();s=await f.state(id)
  assert.deepEqual(s.root.children[0].children.map(n=>n.url),[a.url,'https://save-child.example/']);assert.equal(s.root.children[0].children[0].id,before.root.children[0].id)
  assert.ok(s.tabs.every(t=>t.bookmarkId))
})

test('confirmed blank descendant stays unsaved and blank-only subbranches create no folders',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:a.id});await f.settle();const before=(await f.state(id)).root
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'about:newtab',title:'New Tab',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'about:blank#empty',title:'New Tab',openerTabId:b.id,active:false})
  await f.settle();let s=await f.state(id);assert.equal(bookmarkSaveMode(s.tabs,s.root,{tabIds:[b.id]}).mode,'none')
  await assert.rejects(f.cmd(id,'saveTab',{tabId:b.id}),/No pages to save/);f.errors.length=0;assert.deepEqual((await f.state(id)).root,before)
  const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://research.example/',openerTabId:a.id,active:false})
  await f.settle();const result=await f.cmd(id,'saveSelection',{tabIds:[a.id]});await f.settle();s=await f.state(id)
  assert.equal(result.skippedBlank,2);assert.equal(s.root.children[0].children.length,2);assert.equal(s.root.children[0].children[1].url,d.url)
  for(const t of [b,c])assert.equal(s.tabs.find(x=>x.id===t.id).bookmarkId,null)
})
test('late native navigation waits for a known destination before correcting identity',async()=>{
  const f=await fixture(),id=f.first.id
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:'firefox-default',url:'about:blank',title:'New Tab',active:true,status:'loading'})
  await f.settle();await f.api.tabs.update(b.id,{url:'about:newtab',title:'New Tab',status:'complete'});await f.settle()
  assert.ok(f.tabs.has(b.id));await f.api.tabs.update(b.id,{url:'https://example.test/',status:'complete'});await f.settle();const state=await f.state(id),replacement=state.tabs.find(t=>t.active);assert.ok(!f.tabs.has(b.id));assert.equal(replacement.url,'https://example.test/');assert.equal(replacement.cookieStoreId,state.workspace.containerId)
})
test('navigation diagnostics pause automatic actions and redact browsing data',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId
  await f.cmd(id,'navigationSafeMode',{enabled:true});await f.cmd(id,'navigationTraceStart')
  const t=await f.api.tabs.create({windowId:id,cookieStoreId:'firefox-default',url:'about:newtab',active:true});await f.settle();assert.ok(f.tabs.has(t.id))
  await f.api.tabs.update(t.id,{url:'https://private.example/path?secret=SECRET',title:'Private title',status:'complete'});await f.settle();assert.ok(f.tabs.has(t.id))
  let report=JSON.parse((await f.cmd(id,'navigationDiagnostics')).text)
  assert.equal(report.safeMode,true);assert.equal(report.recording,true);assert.ok(report.events.some(e=>e.event==='tab-updated'&&e.url==='web'));assert.ok(!/private\.example|SECRET|Private title/.test(JSON.stringify(report)))
  await f.cmd(id,'navigationTraceStop');report=JSON.parse((await f.cmd(id,'navigationDiagnostics')).text);assert.equal(report.recording,false);assert.deepEqual(report.events,[])
  await f.cmd(id,'navigationSafeMode',{enabled:false});assert.equal((await f.state(id)).navigationSafeMode,false)
})

test('focused saved-bookmark shortcut removes a closed privileged bookmark without opening it or mutating the active tab, and undo restores exact ID',async()=>{
  const f=await fixture(),id=f.first.id,s=await f.state(id),active=s.tabs[0],url='about:debugging#/runtime/this-firefox'
  const folder=await f.api.bookmarks.create({parentId:s.root.id,title:'Nested'})
  const b=f.seedLegacyBookmark({parentId:folder.id,title:'Debugging',url})
  const duplicate=f.seedLegacyBookmark({parentId:s.root.id,title:'Other copy',url})
  await f.settle()
  let attempted=0;const create=f.api.tabs.create
  f.api.tabs.create=async opts=>{if(opts.url===url){attempted++;throw Error('Illegal URL')}return create(opts)}
  await assert.rejects(f.cmd(id,'openBookmark',{bookmarkId:b.id}),/cannot reopen this saved browser page/)
  f.errors.splice(0)
  assert.equal(attempted,1)
  const send=f.api.runtime.sendMessage;f.api.runtime.sendMessage=async m=>m.workspaceBookmarkShortcut?{workspaceId:s.workspace.id,bookmarkId:b.id}:send(m)
  f.api.commands.onCommand.emit('workspace_save_active_tab',await f.api.tabs.get(active.id));await f.settle()
  let after=await f.state(id)
  assert.equal(attempted,1);assert.deepEqual(after.tabs.map(t=>[t.id,t.url,t.bookmarkId,t.active]),[[active.id,active.url,null,true]])
  assert.equal(after.root.children.find(n=>n.id===folder.id).children.length,0)
  assert.equal(after.root.children.find(n=>n.id===duplicate.id).url,url)
  assert.equal(f.nodes.get(b.id).parentId,f.storage[STORAGE_KEY].deletedFoldersId)
  await f.cmd(id,'undo');await f.settle();after=await f.state(id)
  assert.equal(after.root.children.find(n=>n.id===folder.id).children[0].id,b.id);assert.equal(attempted,1)
})

test('remove saved bookmark rejects stale workspace, and removes a newly attached tab by exact bookmark ID without navigation',async()=>{
  const f=await fixture(),id=f.first.id,s=await f.state(id),t=s.tabs[0]
  await f.cmd(id,'saveTab',{tabId:t.id});await f.settle()
  const b=(await f.state(id)).root.children[0]
  await assert.rejects(f.cmd(id,'removeBookmark',{workspaceId:'stale-workspace',bookmarkId:b.id}),/selected workspace changed/)
  f.errors.splice(0)
  assert.equal((await f.state(id)).tabs[0].bookmarkId,b.id)
  await f.cmd(id,'removeBookmark',{workspaceId:s.workspace.id,bookmarkId:b.id});await f.settle()
  const after=await f.state(id);assert.equal(after.tabs[0].id,t.id);assert.equal(after.tabs[0].url,t.url);assert.equal(after.tabs[0].bookmarkId,null)
  await f.cmd(id,'undo');await f.settle();assert.equal((await f.state(id)).tabs[0].bookmarkId,b.id)
})

test('focused bookmark shortcut may ignore folder or editor selections without pinning the active tab',async()=>{
  const f=await fixture(),id=f.first.id,s=await f.state(id),t=await f.api.tabs.get(s.tabs[0].id)
  const send=f.api.runtime.sendMessage;f.api.runtime.sendMessage=async m=>m.workspaceBookmarkShortcut?{ignore:true}:send(m)
  f.api.commands.onCommand.emit('workspace_save_active_tab',t);await f.settle();assert.equal((await f.state(id)).root.children.length,0)
  f.api.runtime.sendMessage=send
  f.api.commands.onCommand.emit('workspace_save_active_tab',t);await f.settle();assert.equal((await f.state(id)).tabs[0].bookmarkId,(await f.state(id)).root.children[0].id)
})

test('privileged and non-web tabs cannot become new bookmarks via any pin command',async()=>{
  const f=await fixture(),id=f.first.id,t=(await f.state(id)).tabs[0]
  const restricted=['about:debugging#/runtime/this-firefox','ABOUT:CONFIG','about:addons','about:preferences','chrome://browser/content/browser.xhtml','file:///tmp/report.html','moz-extension://another/page.html','data:text/html,hello','javascript:void(0)','blob:https://example.org/local','resource://gre/modules/Test.sys.mjs']
  for(const url of restricted){
    await f.api.tabs.update(t.id,{url,title:'Restricted',status:'complete'});await f.settle()
    const before=await f.state(id)
    assert.equal(bookmarkSaveMode(before.tabs,before.root,{tabIds:[t.id]}).mode,'none',url)
    await assert.rejects(f.cmd(id,'saveActiveTab',{tabId:t.id}),/Only HTTP\(S\)/);f.errors.length=0
    const after=await f.state(id)
    assert.deepEqual(after.root,before.root);assert.equal(after.tabs[0].bookmarkId,null);assert.equal(after.tabs[0].url,url)
  }
  for(const [action,arg] of [['saveTab',{tabId:t.id}],['saveTabs',{tabIds:[t.id]}],['groupTabs',{tabIds:[t.id],name:'New folder'}],['saveBranch',{tabId:t.id}],['saveSelection',{tabIds:[t.id]}],['saveSelection',{tabIds:[t.id],parentId:(await f.state(id)).root.id}]]){
    await assert.rejects(f.cmd(id,action,arg),/Only HTTP\(S\)/);f.errors.length=0
    const s=await f.state(id);assert.equal(s.root.children.length,0);assert.equal(s.transactions.length,0)
  }
  await f.api.tabs.update(t.id,{url:'https://example.org/allowed'});await f.settle();await f.cmd(id,'saveActiveTab');await f.settle();assert.equal((await f.state(id)).root.children[0].url,'https://example.org/allowed')
})

test('mixed tree save with restricted descendants refuses atomically, including stale query URLs',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  await f.cmd(id,'saveActiveTab');await f.settle()
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://research.example/',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'about:debugging',openerTabId:b.id,active:false})
  await f.settle();const before=await f.state(id)
  const query=f.api.tabs.query;f.api.tabs.query=async opts=>(await query(opts)).map(t=>t.id===c.id?{...t,url:'https://old.example/'}:t)
  for(const [action,arg] of [['saveSelection',{tabIds:[a.id]}],['saveSelection',{tabIds:[b.id],parentId:before.root.id}],['groupTabs',{tabIds:[b.id,c.id],name:'Research'}]]){
    await assert.rejects(f.cmd(id,action,arg),/Only HTTP\(S\)/);f.errors.length=0
    const after=await f.state(id);assert.deepEqual(after.root,before.root);assert.deepEqual(after.tabs.map(t=>[t.id,t.bookmarkId]),before.tabs.map(t=>[t.id,t.bookmarkId]));assert.equal(after.transactions.length,0)
    const report=JSON.parse((await f.cmd(id,'saveDiagnostics')).text);assert.equal(report.counts.restricted,1);assert.equal(report.stage,'restricted-url');assert.ok(!JSON.stringify(report).includes('about:debugging'))
  }
  f.api.tabs.query=query;await f.api.tabs.update(c.id,{url:'https://child.example/'});await f.settle();await f.cmd(id,'saveSelection',{tabIds:[a.id]});await f.settle();assert.ok((await f.state(id)).tabs.every(t=>t.bookmarkId))
})

test('legacy restricted bookmarks remain attachable and recoverable; new ones cannot be created by editing or pasting',async()=>{
  const f=await fixture(),id=f.first.id,s=await f.state(id),a=s.tabs[0]
  const legacy=f.seedLegacyBookmark({parentId:s.root.id,title:'Old browser page',url:'about:debugging'});await f.settle()
  await f.api.tabs.update(a.id,{url:legacy.url});await f.settle();await f.cmd(id,'openBookmark',{bookmarkId:legacy.id});await f.settle()
  assert.equal((await f.state(id)).tabs[0].bookmarkId,legacy.id)
  await f.cmd(id,'saveActiveTab',{tabId:a.id});await f.settle();assert.equal((await f.state(id)).tabs[0].bookmarkId,null)
  await f.cmd(id,'undo');await f.settle();assert.equal((await f.state(id)).tabs[0].bookmarkId,legacy.id)
  await assert.rejects(f.cmd(id,'editBookmark',{bookmarkId:legacy.id,url:'about:config'}),/HTTP or HTTPS/);f.errors.length=0
  await assert.rejects(f.cmd(id,'bulkImport',{text:'https://safe.example/\nabout:config'}),/Invalid HTTP/);f.errors.length=0
  assert.deepEqual((await f.state(id)).root.children.map(n=>[n.id,n.url]),[[legacy.id,legacy.url]])
  const backup=await f.cmd(id,'exportBackup');const result=await f.cmd(id,'importBackup',{text:backup.text});assert.equal(result.count,1);await f.settle()
  assert.deepEqual((await f.state(id)).root.children.map(n=>[n.id,n.url]),[[legacy.id,legacy.url]])
  assert.equal([...f.nodes.values()].filter(n=>n.url===legacy.url).length,2)
})

test('workspace consolidation cannot manufacture restricted bookmarks from ordinary tabs',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  const dest=f.addWindow();await f.settle();const beforeDest=await f.state(dest.id)
  await f.api.tabs.update(a.id,{url:'about:config',status:'complete'});await f.settle();const before=await f.state(id)
  await assert.rejects(f.cmd(id,'mergeWorkspace',{workspaceId:beforeDest.workspace.id,confirmed:true}),/Cannot save Firefox or non-web/);f.errors.length=0;await f.settle()
  assert.deepEqual((await f.state(id)).root,before.root);assert.deepEqual((await f.state(dest.id)).root,beforeDest.root);assert.ok(f.tabs.has(a.id));assert.equal((await f.state(id)).transactions.length,0)
})

test('native bookmark changes are not intercepted or relocated by Arcbery',async()=>{
  const f=await fixture(),id=f.first.id,s=await f.state(id)
  const folder=await f.api.bookmarks.create({parentId:s.root.id,title:'Native folder'})
  const bookmark=await f.api.bookmarks.create({parentId:folder.id,title:'Native bookmark',url:'about:config'})
  await f.settle();assert.equal(f.nodes.get(bookmark.id).parentId,folder.id)
  const backup=await f.cmd(id,'exportBackup');await f.cmd(id,'importBackup',{text:backup.text});await f.settle()
  assert.equal([...f.nodes.values()].filter(n=>n.url==='about:config').length,2)
  assert.equal(f.nodes.get(bookmark.id).parentId,folder.id)
})

test('save menu rejects mixed branches containing restricted unsaved descendants',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'about:config',openerTabId:a.id,active:false})
  await f.settle();const s=await f.state(id)
  for(const tabIds of [[a.id],[a.id,b.id],[b.id]])assert.equal(bookmarkSaveMode(s.tabs,s.root,{tabIds}).mode,'none')
})

test('a restricted page cannot be dropped onto an ordinary child of a live bookmark',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  await f.cmd(id,'saveActiveTab');await f.settle()
  const child=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:a.id,active:false})
  const restricted=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'about:config',active:false})
  await f.settle();const before=await f.state(id)
  await assert.rejects(f.cmd(id,'moveTab',{tabId:restricted.id,parentId:child.id}),/Only HTTP\(S\)/);f.errors.length=0
  const after=await f.state(id);assert.deepEqual(after.root,before.root);assert.equal(after.tabs.find(t=>t.id===restricted.id).parentId,null)
  assert.equal(after.tabs.find(t=>t.id===restricted.id).bookmarkId,null)
})

test('navigation to a privileged page during bookmark creation rolls back instead of attaching stale web bookmark',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],before=await f.state(id)
  const create=f.api.bookmarks.create
  f.api.bookmarks.create=async opts=>{const b=await create(opts);if(opts.url)await f.api.tabs.update(a.id,{url:'about:config',status:'complete'});return b}
  await assert.rejects(f.cmd(id,'saveSelection',{tabIds:[a.id],source:'sidebar-drop',parentId:before.root.id}),/Only HTTP\(S\)/);f.errors.length=0
  await f.settle();const after=await f.state(id);assert.deepEqual(after.root,before.root);assert.equal(after.tabs[0].bookmarkId,null);assert.equal(after.tabs[0].url,'about:config')
  const report=JSON.parse((await f.cmd(id,'saveDiagnostics')).text);assert.equal(report.source,'sidebar-drop');assert.equal(report.stage,'rolled-back')
})

test('restricted URL in query cannot be overridden by an outdated web URL from tabs.get',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.api.tabs.update(a.id,{url:'about:config',status:'complete'});await f.settle();const before=await f.state(id)
  const get=f.api.tabs.get;f.api.tabs.get=async tid=>({...await get(tid),url:'https://stale.example/'})
  await assert.rejects(f.cmd(id,'saveSelection',{tabIds:[a.id],source:'sidebar-menu'}),/Only HTTP\(S\)/);f.errors.length=0
  assert.deepEqual((await f.state(id)).root,before.root)
})

test('redacted diagnostics distinguish native pinned tabs and legacy attachments even without an Arcbery save command',async()=>{
  const f=await fixture(),id=f.first.id,s=await f.state(id),a=s.tabs[0]
  await f.api.tabs.update(a.id,{url:'about:debugging#/runtime/this-firefox',pinned:true});await f.settle()
  let report=JSON.parse((await f.cmd(id,'saveDiagnostics')).text)
  assert.equal(report.stage,'no-save-command');assert.deepEqual(report.activeTab,{url:'other',nativePinned:true,attached:false,savedUrl:'missing'})
  const legacy=f.seedLegacyBookmark({parentId:s.root.id,title:'Existing browser page',url:'about:debugging#/runtime/this-firefox'})
  await f.cmd(id,'openBookmark',{bookmarkId:legacy.id});await f.settle()
  report=JSON.parse((await f.cmd(id,'saveDiagnostics')).text);assert.deepEqual(report.activeTab,{url:'other',nativePinned:true,attached:true,savedUrl:'other'});assert.ok(!JSON.stringify(report).includes('about:debugging'))
})

test('shelf drops save and reorder at native root and nested sibling positions, with undo',async()=>{
  const f=await fixture(),id=f.first.id;let s=await f.state(id),a=s.tabs[0].id,root=s.root.id
  const b=await f.api.bookmarks.create({parentId:root,title:'B',url:'https://b.example/'})
  const c=await f.api.bookmarks.create({parentId:root,title:'C',url:'https://c.example/'})
  await f.settle()
  await f.cmd(id,'saveSelection',{tabIds:[a],parentId:root,placement:{anchorBookmarkId:c.id,side:'before'},source:'sidebar-drop'});await f.settle()
  s=await f.state(id);const saved=s.tabs.find(t=>t.id===a).bookmarkId
  assert.deepEqual(s.root.children.map(n=>n.id),[b.id,saved,c.id])
  await f.cmd(id,'moveBookmark',{bookmarkId:c.id,parentId:root,placement:{anchorBookmarkId:b.id,side:'before'}});await f.settle()
  assert.deepEqual((await f.state(id)).root.children.map(n=>n.id),[c.id,b.id,saved])
  await f.cmd(id,'undo');await f.settle();assert.deepEqual((await f.state(id)).root.children.map(n=>n.id),[b.id,saved,c.id])
  await f.cmd(id,'undo');await f.settle();s=await f.state(id);assert.deepEqual(s.root.children.map(n=>n.id),[b.id,c.id]);assert.equal(s.tabs.find(t=>t.id===a).bookmarkId,null)
})
test('dropping an active ordinary tab into a collapsed folder reveals only its peek, including after redo',async()=>{
  const f=await fixture(),id=f.first.id,cookieStoreId=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId,url:'https://existing.example/',active:false})
  await f.cmd(id,'folder',{name:'Destination'});const folder=(await f.state(id)).root.children[0]
  await f.cmd(id,'saveTab',{tabId:b.id,parentId:folder.id})
  const unopened=await f.api.bookmarks.create({parentId:folder.id,title:'Unopened',url:'https://unopened.example/'})
  await f.cmd(id,'expand',{bookmarkId:folder.id});await f.settle()
  const before=await f.state(id),args={tabIds:[a.id],bookmarkIds:[]}
  assert.ok(!before.workspace.expanded.includes(folder.id));assert.deepEqual(before.peekFolders,[])
  await f.cmd(id,'saveSelection',{...args,parentId:folder.id,source:'sidebar-drop',expectedTree:bookmarkSaveIntent(before.tabs,before.root,args)});await f.settle()
  const check=s=>{
    assert.deepEqual(s.workspace.expanded,before.workspace.expanded)
    assert.deepEqual(s.peekFolders,[[folder.id,a.id]])
    const live=s.tabs.find(t=>t.id===a.id),saved=live.bookmarkId
    assert.equal(live.active,true);assert.ok(saved);assert.equal(s.tabs.length,2)
    assert.equal(s.root.children[0].children.length,3);assert.ok(s.root.children[0].children.some(n=>n.id===unopened.id))
    const rows=projectSidebarRows(s.tabs,s.root,{shelfVisible:true,expanded:s.workspace.expanded,peekFolders:new Map(s.peekFolders)})
    assert.deepEqual(rows.bookmarkRows.map(r=>r.bookmark.id),[folder.id,saved]);assert.deepEqual(rows.tabOrder,[a.id])
    return saved
  }
  const saved=check(await f.state(id))
  await f.cmd(id,'undo');await f.settle()
  let s=await f.state(id);assert.deepEqual(s.root,before.root);assert.deepEqual(s.peekFolders,[]);assert.equal(s.tabs.find(t=>t.id===a.id).bookmarkId,null)
  await f.cmd(id,'redo');await f.settle();assert.equal(check(await f.state(id)),saved)
})
test('dropping a live tree into a collapsed folder peeks at its active child rather than opening the tree',async()=>{
  const f=await fixture(),id=f.first.id,cookieStoreId=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const child=await f.api.tabs.create({windowId:id,cookieStoreId,url:'https://child.example/',openerTabId:a.id,active:true})
  await f.cmd(id,'folder',{name:'Destination'});const folder=(await f.state(id)).root.children[0]
  await f.settle();const before=await f.state(id)
  assert.ok(!before.workspace.expanded.includes(folder.id))
  await f.cmd(id,'saveSelection',{tabIds:[a.id],parentId:folder.id,source:'sidebar-drop'});await f.settle()
  const s=await f.state(id),branch=s.root.children[0].children[0],active=s.tabs.find(t=>t.id===child.id)
  assert.ok(!s.workspace.expanded.includes(folder.id));assert.ok(s.workspace.expanded.includes(branch.id))
  assert.deepEqual(s.peekFolders,[[folder.id,child.id]]);assert.equal(active.active,true)
  assert.equal(branch.children.length,2);assert.equal(branch.children[1].id,active.bookmarkId)
  const rows=projectSidebarRows(s.tabs,s.root,{shelfVisible:true,expanded:s.workspace.expanded,peekFolders:new Map(s.peekFolders)})
  assert.deepEqual(rows.bookmarkRows.map(r=>r.bookmark.id),[folder.id,active.bookmarkId]);assert.deepEqual(rows.tabOrder,[child.id])
})
test('dropping an already pinned active tab into a collapsed nested folder preserves its bookmark and disclosure',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:a.id});const saved=(await f.state(id)).tabs[0].bookmarkId
  await f.cmd(id,'folder',{name:'Outer'});let s=await f.state(id),outer=s.root.children.find(n=>!n.url)
  await f.cmd(id,'folder',{name:'Inner',parentId:outer.id});s=await f.state(id);const inner=s.root.children.find(n=>n.id===outer.id).children[0]
  const unopened=await f.api.bookmarks.create({parentId:inner.id,title:'Other',url:'https://other.example/'})
  await f.cmd(id,'expand',{bookmarkId:outer.id});await f.api.tabs.update(a.id,{url:'https://example.org/navigated'});await f.settle()
  const before=await f.state(id)
  assert.ok(before.workspace.expanded.includes(outer.id));assert.ok(!before.workspace.expanded.includes(inner.id))
  await f.cmd(id,'moveBookmark',{bookmarkId:saved,parentId:inner.id,source:'sidebar-drop'});await f.settle()
  const check=s=>{
    assert.deepEqual(s.workspace.expanded,before.workspace.expanded);assert.deepEqual(s.peekFolders,[[inner.id,a.id]])
    const t=s.tabs.find(t=>t.id===a.id)
    assert.equal(t.bookmarkId,saved);assert.equal(t.url,'https://example.org/navigated');assert.equal(t.active,true)
    const children=s.root.children.find(n=>n.id===outer.id).children[0].children
    assert.deepEqual(children.map(n=>n.id),[unopened.id,saved]);assert.equal(children[1].url,a.url)
    const rows=projectSidebarRows(s.tabs,s.root,{shelfVisible:true,expanded:s.workspace.expanded,peekFolders:new Map(s.peekFolders)})
    assert.deepEqual(rows.bookmarkRows.map(r=>r.bookmark.id),[outer.id,inner.id,saved]);assert.deepEqual(rows.tabOrder,[a.id])
  }
  check(await f.state(id))
  await f.cmd(id,'undo');await f.settle();assert.deepEqual((await f.state(id)).root,before.root);assert.deepEqual((await f.state(id)).peekFolders,[])
  await f.cmd(id,'redo');await f.settle();check(await f.state(id))
})
test('inactive and mixed sidebar drops preserve existing disclosure without selecting dropped tabs',async()=>{
  const f=await fixture(),id=f.first.id,cookieStoreId=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId,url:'https://b.example/',active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId,url:'https://c.example/',active:false})
  await f.cmd(id,'saveTab',{tabId:c.id})
  await f.cmd(id,'folder',{name:'Destination'});const folder=(await f.state(id)).root.children.find(n=>!n.url)
  await f.settle();const before=await f.state(id),saved=before.tabs.find(t=>t.id===c.id).bookmarkId
  assert.ok(!before.workspace.expanded.includes(folder.id))
  // A range containing an ordinary tab and attached bookmark follows the forest writer.
  await f.cmd(id,'saveSelection',{tabIds:[b.id,c.id],parentId:folder.id,source:'sidebar-drop'});await f.settle()
  let s=await f.state(id)
  assert.deepEqual(s.workspace.expanded,before.workspace.expanded);assert.deepEqual(s.peekFolders,[])
  assert.equal(s.tabs.find(t=>t.active).id,a.id);assert.equal(s.tabs.find(t=>t.id===c.id).bookmarkId,saved)
  assert.equal(s.root.children[0].children.length,2)
  assert.deepEqual(projectSidebarRows(s.tabs,s.root,{shelfVisible:true,expanded:s.workspace.expanded,peekFolders:new Map(s.peekFolders)}).tabOrder,[a.id])
  // Dropping into an already expanded folder leaves it expanded.
  await f.cmd(id,'expand',{bookmarkId:folder.id});await f.cmd(id,'saveSelection',{tabIds:[a.id],parentId:folder.id,source:'sidebar-drop'});await f.settle()
  s=await f.state(id);assert.ok(s.workspace.expanded.includes(folder.id));assert.deepEqual(s.peekFolders,[])
  assert.deepEqual(new Set(projectSidebarRows(s.tabs,s.root,{shelfVisible:true,expanded:s.workspace.expanded}).tabOrder),new Set([a.id,b.id,c.id]))
})
test('drop live nested bookmark into ordinary tray preserves tab ID, reorders and undo restores original bookmark',async()=>{
  const f=await fixture(),id=f.first.id;let s=await f.state(id),a=s.tabs[0].id
  await f.cmd(id,'groupTabs',{tabIds:[a],name:'Folder'});await f.settle();s=await f.state(id);const bid=s.tabs[0].bookmarkId,folder=s.root.children[0].id
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://b.example/',active:false});await f.settle()
  await f.cmd(id,'dropToTabs',{bookmarkIds:[bid],targetTabId:b.id,side:'after'});await f.settle();s=await f.state(id)
  assert.equal(s.tabs.find(t=>t.id===a).bookmarkId,null);assert.equal(s.tabs.find(t=>t.id===a).parentId,null);assert.equal(s.root.children[0].children.length,0)
  assert.deepEqual(s.tabs.map(t=>t.id),[b.id,a]);assert.equal((await f.api.tabs.get(a)).url,'https://example.org/')
  await f.cmd(id,'undo');await f.settle();s=await f.state(id);assert.equal(s.tabs.find(t=>t.id===a).bookmarkId,bid);assert.equal(s.root.children[0].id,folder);assert.equal(s.root.children[0].children[0].id,bid)
})
test('drop unopened web bookmark creates an unloaded ordinary tab and undo preserves bookmark identity',async()=>{
  const f=await fixture(),id=f.first.id;let s=await f.state(id),a=s.tabs[0].id
  const b=await f.api.bookmarks.create({parentId:s.root.id,title:'Saved',url:'https://saved.example/'});await f.settle()
  await f.cmd(id,'dropToTabs',{bookmarkIds:[b.id],targetTabId:a,side:'before'});await f.settle();s=await f.state(id)
  const t=s.tabs[0];assert.equal(t.url,b.url);assert.ok(t.discarded);assert.equal(t.bookmarkId,null);assert.equal(s.root.children.length,0)
  await f.cmd(id,'undo');await f.settle();s=await f.state(id);assert.equal(s.root.children[0].id,b.id);assert.equal(s.tabs.find(x=>x.id===t.id).bookmarkId,b.id)
})
test('ordinary drag reorders siblings or nests and undo restores both parent and order',async()=>{
  const f=await fixture(),id=f.first.id;const a=(await f.state(id)).tabs[0].id
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://b.example/',active:false});await f.settle()
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://c.example/',active:false});await f.settle()
  const original=(await f.state(id)).tabs.map(t=>t.id)
  await f.cmd(id,'dropToTabs',{tabIds:[a],targetTabId:c.id,side:'inside'});await f.settle();assert.equal((await f.state(id)).tabs.find(t=>t.id===a).parentId,c.id)
  await f.cmd(id,'undo');await f.settle();assert.deepEqual((await f.state(id)).tabs.map(t=>t.id),original);assert.equal((await f.state(id)).tabs.find(t=>t.id===a).parentId,null)
  await f.cmd(id,'dropToTabs',{tabIds:[a],targetTabId:b.id,side:'before'});await f.settle();const moved=(await f.state(id)).tabs;assert.equal(moved.find(t=>t.id===a).index,moved.find(t=>t.id===b.id).index-1)
})
test('reorder shortcuts move the active root with its entire displayed branch and undo/redo native order only',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://b.example/',active:false})
  await f.settle()
  const first=projectTabs((await f.state(id)).tabs).roots[0],second=first.id===a.id?b:a
  const child=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:first.id,active:false})
  await f.settle();await f.api.tabs.update(first.id,{active:true});await f.settle()
  const s=await f.state(id),initialOrder=s.tabs.map(t=>t.id),parents=s.tabs.map(t=>[t.id,t.parentId]).sort((a,b)=>a[0]-b[0])
  const roots=async()=>projectTabs((await f.state(id)).tabs).roots.map(t=>t.id)
  assert.deepEqual(await roots(),[first.id,second.id])
  await shortcutResult(f,'workspace_move_item_down',await f.api.tabs.get(first.id));await f.settle()
  assert.deepEqual(await roots(),[second.id,first.id])
  const after=await f.state(id)
  assert.deepEqual(after.tabs.map(t=>[t.id,t.parentId]).sort((a,b)=>a[0]-b[0]),parents)
  assert.equal(after.tabs.find(t=>t.id===child.id).parentId,first.id)
  assert.ok(f.tabs.get(first.id).active)
  assert.deepEqual(await f.cmd(id,'reorderItem',{direction:1,tabId:first.id}),{moved:false})
  await f.cmd(id,'undo');await f.settle();assert.deepEqual((await f.state(id)).tabs.map(t=>t.id),initialOrder)
  await f.cmd(id,'redo');await f.settle();assert.deepEqual(await roots(),[second.id,first.id])
  await shortcutResult(f,'workspace_move_item_up',await f.api.tabs.get(first.id));await f.settle()
  assert.deepEqual(await roots(),[first.id,second.id])
})
test('explicit selected temporary children reorder within a saved tab without changing attachment or parent',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,parent=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:parent.id});await f.settle()
  const a=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://a.example/',openerTabId:parent.id,active:false})
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://b.example/',openerTabId:parent.id,active:false})
  const outsider=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://outside.example/',active:true})
  await f.settle()
  const s=await f.state(id),bookmarkId=s.tabs.find(t=>t.id===parent.id).bookmarkId
  const siblings=async()=>projectTabs((await f.state(id)).tabs).children.get(parent.id).map(t=>t.id)
  assert.deepEqual(await siblings(),[a.id,b.id])
  f.api.runtime.sendMessage=async m=>m.workspaceReorderShortcut?{workspaceId:s.workspace.id,tabId:b.id}:undefined
  await shortcutResult(f,'workspace_move_item_up',await f.api.tabs.get(outsider.id));await f.settle()
  assert.deepEqual(await siblings(),[b.id,a.id])
  assert.deepEqual(await f.cmd(id,'reorderItem',{workspaceId:s.workspace.id,tabId:b.id,direction:-1}),{moved:false})
  const after=await f.state(id)
  assert.equal(after.tabs.find(t=>t.id===parent.id).bookmarkId,bookmarkId)
  assert.ok(after.tabs.filter(t=>[a.id,b.id].includes(t.id)).every(t=>!t.bookmarkId&&t.parentId===parent.id))
  assert.ok(f.tabs.get(outsider.id).active)
  await f.cmd(id,'undo');await f.settle();assert.deepEqual(await siblings(),[a.id,b.id])
})
test('reorder shortcuts move live and unopened bookmarks and folders in native sibling order without opening or reparenting',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'folder',{name:'Folder'});await f.settle()
  const folder=(await f.state(id)).root.children[0]
  const child=await f.api.bookmarks.create({parentId:folder.id,url:'https://child.example/',title:'Child'})
  await f.cmd(id,'saveTab',{tabId:a.id});await f.settle()
  let s=await f.state(id),saved=s.tabs.find(t=>t.id===a.id).bookmarkId
  const unopened=await f.api.bookmarks.create({parentId:s.root.id,title:'Unopened',url:'https://unopened.example/'})
  await f.settle();s=await f.state(id)
  const before=s.root.children.map(n=>n.id),expanded=s.workspace.expanded.slice()
  assert.deepEqual(before,[folder.id,saved,unopened.id])
  const order=async()=> (await f.state(id)).root.children.map(n=>n.id)
  const nativeIndex=f.tabs.get(a.id).index
  await shortcutResult(f,'workspace_move_item_up',await f.api.tabs.get(a.id));await f.settle()
  assert.deepEqual(await order(),[saved,folder.id,unopened.id])
  assert.equal(f.tabs.get(a.id).index,nativeIndex)
  let selected=unopened.id
  f.api.runtime.sendMessage=async m=>m.workspaceReorderShortcut?{workspaceId:s.workspace.id,bookmarkId:selected}:undefined
  await shortcutResult(f,'workspace_move_item_up',await f.api.tabs.get(a.id));await f.settle()
  assert.deepEqual(await order(),[saved,unopened.id,folder.id])
  selected=folder.id
  await shortcutResult(f,'workspace_move_item_up',await f.api.tabs.get(a.id));await f.settle()
  assert.deepEqual(await order(),[saved,folder.id,unopened.id])
  await shortcutResult(f,'workspace_move_item_down',await f.api.tabs.get(a.id));await f.settle()
  assert.deepEqual(await order(),[saved,unopened.id,folder.id])
  assert.deepEqual(await f.cmd(id,'reorderItem',{workspaceId:s.workspace.id,bookmarkId:folder.id,direction:1}),{moved:false})
  const after=await f.state(id)
  assert.equal(after.tabs.length,1);assert.ok(f.tabs.get(a.id).active)
  assert.equal(after.tabs[0].bookmarkId,saved)
  assert.equal(after.root.children.find(n=>n.id===folder.id).children[0].id,child.id)
  assert.deepEqual(after.workspace.expanded,expanded)
  await f.cmd(id,'undo');await f.settle();assert.deepEqual(await order(),[saved,folder.id,unopened.id])
  await f.cmd(id,'redo');await f.settle();assert.deepEqual(await order(),[saved,unopened.id,folder.id])
})
test('reorder shortcut ignores explicitly ineligible selection and refuses stale workspace targets',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://b.example/',active:false});await f.settle()
  const before=(await f.state(id)).tabs.map(t=>t.id)
  f.api.runtime.sendMessage=async m=>m.workspaceReorderShortcut?{ignore:true}:undefined
  f.api.commands.onCommand.emit('workspace_move_item_up',await f.api.tabs.get(a.id));await f.settle()
  assert.deepEqual((await f.state(id)).tabs.map(t=>t.id),before)
  await assert.rejects(f.cmd(id,'reorderItem',{workspaceId:'old',tabId:a.id,direction:-1}),/Workspace selection changed/)
  assert.match(String(f.errors.pop()),/Workspace selection changed/)
  assert.deepEqual((await f.state(id)).tabs.map(t=>t.id),before)
})
test('keyboard reorder skips invisible native bookmark separators and retains nested folder membership',async()=>{
  const f=await fixture(),id=f.first.id
  await f.cmd(id,'folder',{name:'Folder'});const folder=(await f.state(id)).root.children[0]
  const a=await f.api.bookmarks.create({parentId:folder.id,title:'A',url:'https://a.example/'}),separator=await f.api.bookmarks.create({parentId:folder.id,type:'separator'})
  const nested=await f.api.bookmarks.create({parentId:folder.id,title:'Nested'}),leaf=await f.api.bookmarks.create({parentId:nested.id,title:'Leaf',url:'https://leaf.example/'})
  await f.settle()
  const children=async()=> (await f.api.bookmarks.getChildren(folder.id)).map(n=>n.id)
  assert.deepEqual(await children(),[a.id,separator.id,nested.id])
  await f.cmd(id,'reorderItem',{bookmarkId:a.id,direction:1});await f.settle()
  assert.deepEqual(await children(),[separator.id,nested.id,a.id])
  assert.equal((await f.api.bookmarks.getChildren(nested.id))[0].id,leaf.id)
  assert.equal((await f.state(id)).workspace.expanded.includes(folder.id),false)
  await f.cmd(id,'undo');await f.settle();assert.deepEqual(await children(),[a.id,separator.id,nested.id])
})
test('keyboard reorder does not record an undo for a refused native tab move',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId
  await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://neighbor.example/',active:false});await f.settle()
  const before=await f.state(id),source=before.tabs[0],move=f.api.tabs.move
  try{
    f.api.tabs.move=async()=>[]
    await assert.rejects(f.cmd(id,'reorderItem',{tabId:source.id,direction:1}),/Firefox did not move/)
    assert.match(String(f.errors.pop()),/Firefox did not move/)
    const after=await f.state(id)
    assert.deepEqual(after.tabs.map(t=>t.id),before.tabs.map(t=>t.id))
    assert.equal(after.undoAvailable,before.undoAvailable)
  }finally{f.api.tabs.move=move}
  await f.settle()
})
test('failed native unpin drop rolls back bookmark and attachment and keeps tab open',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0].id;await f.cmd(id,'saveActiveTab');await f.settle();const before=await f.state(id),bid=before.tabs[0].bookmarkId
  const move=f.api.tabs.move;let failed=false;f.api.tabs.move=async(t,opts)=>{if(!failed){failed=true;throw Error('Native move rejected')}return move(t,opts)}
  await assert.rejects(f.cmd(id,'dropToTabs',{bookmarkIds:[bid],side:'before'}),/Native move rejected/)
  const after=await f.state(id);assert.equal(after.root.children[0].id,bid);assert.equal(after.tabs.find(t=>t.id===a).bookmarkId,bid);assert.equal(after.transactions.length,0)
})
test('multi-selection unpin drops keep all live tabs and one undo restores both saved entries',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0].id
  await f.cmd(id,'saveActiveTab');await f.settle()
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://b.example/',active:false});await f.settle();await f.cmd(id,'saveTab',{tabId:b.id});await f.settle()
  const before=await f.state(id),ids=before.root.children.map(n=>n.id)
  await f.cmd(id,'dropToTabs',{tabIds:[a,b.id],side:'before'});await f.settle();let s=await f.state(id);assert.equal(s.root.children.length,0);assert.ok(s.tabs.every(t=>!t.bookmarkId))
  await f.cmd(id,'undo');await f.settle();s=await f.state(id);assert.deepEqual(s.root.children.map(n=>n.id),ids);assert.equal(s.tabs.find(t=>t.id===a).bookmarkId,before.tabs.find(t=>t.id===a).bookmarkId)
})

test('import preserves container names and only numbers colliding workspace names',async()=>{
  const f=await fixture(),id=f.first.id;await f.cmd(id,'rename',{name:'Project'});const {text}=await f.cmd(id,'exportBackup');await f.cmd(id,'importBackup',{text});await f.settle();const s=await f.state(id),copy=s.workspaces.find(w=>w.name==='Project (2)');assert.ok(copy);assert.notEqual(copy.containerId,f.identity.cookieStoreId);assert.equal(s.identities.find(i=>i.cookieStoreId===copy.containerId).name,'Work')
})
test('redo renames, settings, and invalidates redo after a new edit',async()=>{
  const f=await fixture(),id=f.first.id,t=(await f.state(id)).tabs[0];await f.cmd(id,'rename',{name:'Project'});await f.cmd(id,'renameTab',{tabId:t.id,title:'Renamed'});await f.cmd(id,'appearance',{fontSize:15,rowHeight:36,rowSpacing:5,showHeader:false});await f.cmd(id,'undo');assert.equal((await f.state(id)).appearance.rowSpacing,3);await f.cmd(id,'undo');await f.cmd(id,'undo');assert.ok((await f.state(id)).redoAvailable);await f.cmd(id,'redo');await f.cmd(id,'redo');await f.cmd(id,'redo');let s=await f.state(id);assert.equal(s.workspace.name,'Project');assert.equal(s.tabs[0].title,'Renamed');assert.equal(s.appearance.rowSpacing,5);assert.equal(s.appearance.showHeader,false);assert.equal(s.redoAvailable,false);await f.cmd(id,'undo');await f.cmd(id,'rename',{name:'New branch'});assert.equal((await f.state(id)).redoAvailable,false);await f.settle()
})
test('redo restores same native bookmark IDs, group bindings, edits, and folder deletion',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0];await f.cmd(id,'groupTabs',{tabIds:[a.id],name:'Research'});let s=await f.state(id);const folder=s.root.children[0],bid=s.tabs[0].bookmarkId;await f.cmd(id,'undo');assert.equal((await f.state(id)).root.children.length,0);await f.cmd(id,'redo');s=await f.state(id);assert.equal(s.root.children[0].id,folder.id);assert.equal(s.tabs[0].bookmarkId,bid);await f.cmd(id,'editBookmark',{bookmarkId:folder.id,title:'Renamed'});await f.cmd(id,'undo');await f.cmd(id,'redo');assert.equal((await f.state(id)).root.children[0].title,'Renamed');await f.cmd(id,'deleteFolder',{folderId:folder.id});await f.cmd(id,'undo');await f.cmd(id,'redo');assert.equal((await f.state(id)).root.children.length,0);await f.cmd(id,'undo');assert.equal((await f.state(id)).root.children[0].id,folder.id);await f.settle()
})
test('redo tab tree move, closure and repeated undo restore stable identity',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0];const b=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://child.example/',active:false});await f.settle();await f.cmd(id,'dropToTabs',{tabIds:[b.id],targetTabId:a.id,side:'inside'});const after=(await f.state(id)).tabs.map(t=>[t.url,t.parentId!=null,t.index]);await f.cmd(id,'undo');await f.cmd(id,'redo');assert.deepEqual((await f.state(id)).tabs.map(t=>[t.url,t.parentId!=null,t.index]),after);await f.cmd(id,'closeTab',{tabId:a.id,includeDescendants:true});await f.cmd(id,'undo');await f.cmd(id,'redo');assert.equal((await f.state(id)).tabs.length,1);await f.cmd(id,'undo');const s=await f.state(id);assert.equal(s.tabs.length,2);assert.equal(s.tabs.find(t=>t.url===b.url).parentId,s.tabs.find(t=>t.url===a.url).id);await f.settle()
})
test('redo cross-container transfer preserves native bookmarks and intended identity',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0];await f.cmd(id,'saveActiveTab');const bid=(await f.state(id)).tabs[0].bookmarkId;const d=f.addWindow();await f.settle();await f.cmd(d.id,'initialize',{newIdentity:'Other'});const dest=await f.state(d.id);await f.cmd(id,'transfer',{workspaceId:dest.workspace.id,tabIds:[a.id]});await f.cmd(d.id,'undo');assert.equal((await f.state(id)).root.children[0].id,bid);await f.cmd(id,'redo');const moved=await f.state(d.id);assert.equal(moved.root.children[0].id,bid);assert.equal(moved.tabs.find(t=>t.bookmarkId===bid).cookieStoreId,dest.workspace.containerId);await f.cmd(d.id,'undo');assert.equal((await f.state(id)).root.children[0].id,bid);await f.settle()
})
test('redo folder promotion returns to original destination workspace',async()=>{
  const f=await fixture(),id=f.first.id;await f.cmd(id,'folder',{name:'Folder'});const folder=(await f.state(id)).root.children[0];await f.cmd(id,'transfer',{folderId:folder.id});await f.settle();const did=[...f.wins.keys()].find(w=>w!==id),dest=await f.state(did);assert.equal(dest.root.id,folder.id);await f.cmd(did,'undo');await f.cmd(id,'redo');const s=await f.state(did);assert.equal(s.workspace.id,dest.workspace.id);assert.equal(s.root.id,folder.id);await f.cmd(did,'undo');assert.equal((await f.state(id)).root.children[0].id,folder.id);await f.settle()
})
test('redo compound unpin restores ordinary placement and keeps native IDs',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0];await f.cmd(id,'saveActiveTab');const b=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://b.example/',active:false});await f.settle();await f.cmd(id,'saveTab',{tabId:b.id});const before=await f.state(id),ids=before.root.children.map(n=>n.id);await f.cmd(id,'dropToTabs',{tabIds:[a.id,b.id],side:'before'});await f.cmd(id,'undo');await f.cmd(id,'redo');let s=await f.state(id);assert.equal(s.root.children.length,0);assert.ok(s.tabs.every(t=>!t.bookmarkId));await f.cmd(id,'undo');s=await f.state(id);assert.deepEqual(s.root.children.map(n=>n.id),ids);await f.settle()
})
test('direct workspace new-tab shortcut creates exactly one native tab without opening sidebar',async()=>{
  const f=await fixture(),id=f.first.id,active=(await f.state(id)).tabs[0],create=f.api.tabs.create;let calls=[],opened=0;f.api.tabs.create=async args=>{calls.push(args);return create(args)};f.api.sidebarAction.open=async()=>opened++;f.api.commands.onCommand.emit('workspace_new_tab',await f.api.tabs.get(active.id));await f.settle();assert.equal(calls.length,1);assert.equal(calls[0].cookieStoreId,f.identity.cookieStoreId);assert.equal(calls[0].active,true);assert.equal(opened,0);const t=(await f.state(id)).tabs.find(t=>t.active);assert.ok(t.id!==active.id);await f.cmd(id,'undo');await f.cmd(id,'redo');assert.equal((await f.state(id)).tabs.length,2);await f.settle()
})


test('sidebar projection follows bookmark order, tree order, retained peeks and shelf visibility',()=>{
  const root={id:'root',children:[{id:'folder',children:[{id:'b1',url:'https://a.example/'},{id:'closed',url:'https://closed.example/'},{id:'b2',url:'https://b.example/'}]}]}
  const tabs=[{id:3},{id:2,bookmarkId:'b2'},{id:4,parentId:3},{id:1,bookmarkId:'b1',active:true},{id:5,parentId:1}]
  const peeks=new Map(),opts={shelfVisible:true,expanded:['folder'],peekFolders:peeks}
  assert.deepEqual(projectSidebarRows(tabs,root,opts).tabOrder,[1,5,2,3,4])
  opts.expanded=[];assert.deepEqual(projectSidebarRows(tabs,root,opts).tabOrder,[1,3,4]);assert.equal(peeks.get('folder'),1)
  tabs[3].active=false;tabs[0].active=true
  assert.deepEqual(projectSidebarRows(tabs,root,opts).tabOrder,[1,3,4]);peeks.delete('folder')
  assert.deepEqual(projectSidebarRows(tabs,root,opts).tabOrder,[3,4])
  tabs[0].folded=true;assert.deepEqual(projectSidebarRows(tabs,root,opts).tabOrder,[3])
  tabs[0].active=false;tabs[2].active=true;assert.deepEqual(projectSidebarRows(tabs,root,opts).tabOrder,[3,4])
  tabs[3].discarded=true;tabs[1].discarded=true
  assert.deepEqual(projectSidebarRows(tabs,root,{shelfVisible:false}).tabOrder,[3,4,5])
})
test('collapsed tab counts include nested live descendants, not other shelf entries, and refresh with the tree',()=>{
  const root={id:'root',children:[{id:'saved',url:'https://saved.example/'},{id:'other',url:'https://other.example/'}]}
  let tabs=[{id:1,folded:true},{id:2,parentId:1,folded:true},{id:3,parentId:2,discarded:true},{id:4,parentId:1,active:true},
    {id:5,bookmarkId:'saved',folded:true},{id:6,parentId:5},{id:7,parentId:6},{id:8,bookmarkId:'other',parentId:1},{id:9,folded:true}]
  const counts=()=>{const {projection}=projectSidebarRows(tabs,root);return tabs.map(t=>collapsedTabDescendantCount(t,projection.children))}
  assert.deepEqual(counts(),[3,1,0,0,2,0,0,0,0])
  // An active child can peek through a collapsed ancestor; the badge still
  // reports the entire subtree, and expanding the branch removes the count.
  assert.ok(projectSidebarRows(tabs,root).tabOrder.includes(4))
  tabs[0].folded=false;assert.equal(counts()[0],0)
  tabs[0].folded=true;tabs=tabs.filter(t=>t.id!==3)
  assert.deepEqual(counts().slice(0,3),[2,0,0])
  tabs.find(t=>t.id===7).parentId=null
  assert.equal(counts()[3],1)
})
test('global visible-tab navigation follows bookmark/tree projection, wraps, and does not move or create tabs',async()=>{
  const f=await fixture(),id=f.first.id,cookieStoreId=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const add=async(name,openerTabId)=>f.api.tabs.create({windowId:id,cookieStoreId,url:`https://${name}.example/`,openerTabId,active:false})
  const b=await add('b'),c=await add('c',a.id),d=await add('d');await f.settle()
  // Establish the intended underlying order explicitly. Native root insertion
  // is newest-first; this test isolates traversal from native creation timing.
  await f.api.tabs.move(d.id,{windowId:id,index:3});await f.settle()
  await f.cmd(id,'saveTab',{tabId:b.id});await f.settle();let s=await f.state(id)
  await f.cmd(id,'bulkImport',{parentId:s.root.id,text:'https://unopened.example/'});await f.settle()
  const active=async()=> (await f.state(id)).tabs.find(t=>t.active).id
  const native=(await f.api.tabs.query({windowId:id})).map(t=>t.id)
  assert.deepEqual(projectSidebarRows(s.tabs,s.root,{shelfVisible:true,expanded:s.workspace.expanded}).tabOrder,[b.id,a.id,c.id,d.id])
  await f.cmd(id,'activate',{tabId:b.id});await f.settle()
  const key=await f.api.tabs.get(b.id);let sidebarOpens=0;f.api.sidebarAction.open=async()=>sidebarOpens++
  f.api.commands.onCommand.emit('workspace_next_visible_tab',key);f.api.commands.onCommand.emit('workspace_next_visible_tab',key);await f.settle();assert.equal(await active(),c.id)
  await f.cmd(id,'nextVisibleTab');assert.equal(await active(),d.id)
  await f.cmd(id,'nextVisibleTab');assert.equal(await active(),b.id)
  await f.cmd(id,'previousVisibleTab');assert.equal(await active(),d.id)
  await f.cmd(id,'foldTab',{tabId:a.id});await f.cmd(id,'previousVisibleTab');assert.equal(await active(),a.id)
  await f.cmd(id,'previousVisibleTab');assert.equal(await active(),b.id)
  assert.deepEqual((await f.api.tabs.query({windowId:id})).map(t=>t.id),native);assert.equal(sidebarOpens,0);await f.settle()
})
test('collapsed bookmark peek history is shared between sidebar state and navigation',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'folder',{name:'Folder'});let s=await f.state(id);const folder=s.root.children[0]
  await f.cmd(id,'saveTab',{tabId:a.id,parentId:folder.id});await f.settle()
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://other.example/',active:false});await f.settle()
  s=await f.state(id);if(s.workspace.expanded.includes(folder.id))await f.cmd(id,'expand',{bookmarkId:folder.id})
  assert.deepEqual((await f.state(id)).peekFolders,[[folder.id,a.id]])
  await f.cmd(id,'nextVisibleTab');assert.equal((await f.state(id)).tabs.find(t=>t.active).id,b.id)
  assert.deepEqual((await f.state(id)).peekFolders,[[folder.id,a.id]])
  await f.cmd(id,'previousVisibleTab');assert.equal((await f.state(id)).tabs.find(t=>t.active).id,a.id)
  await f.cmd(id,'nextVisibleTab');await f.cmd(id,'dismissFolderPeek',{bookmarkId:folder.id});assert.deepEqual((await f.state(id)).peekFolders,[])
  await f.cmd(id,'previousVisibleTab');assert.equal((await f.state(id)).tabs.find(t=>t.active).id,b.id);await f.settle()
})

// Deterministic latency regressions: the gate stays closed until the tested
// action finishes. A timeout is a deadlock detector, not a speed benchmark.
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
async function beforeDeadline(promise,label){
  let timer
  try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label+' waited for background metadata')),1200)})])}
  finally{clearTimeout(timer)}
}
async function shortcutResult(f,name,tab){
  const result=deferred(),send=f.api.runtime.sendMessage
  f.api.runtime.sendMessage=async msg=>{if(msg.workspaceCommandResult){result.resolve(msg);return}return send(msg)}
  try{f.api.commands.onCommand.emit(name,tab);const response=await beforeDeadline(result.promise,name);assert.equal(response.error,'');return response}
  finally{f.api.runtime.sendMessage=send}
}

// A gate on every session read of a new or loading child must not prevent
// interactive navigation. No simulated wall-clock speedup is assumed.
test('new native bookmark child does not hold the writer during session metadata reads',async()=>{
  const f=await fixture(),id=f.first.id,parent=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  await f.cmd(id,'saveTab',{tabId:parent.id});await f.settle()
  const other=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://other.example/',active:false});await f.settle()
  const known=new Set(f.tabs.keys()),get=f.api.sessions.getTabValue,started=deferred(),release=deferred()
  let child
  f.api.sessions.getTabValue=async(tid,key)=>{if(!known.has(tid)){started.resolve();await release.promise}return get(tid,key)}
  try{
    child=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:parent.id,status:'loading',active:false})
    await beforeDeadline(started.promise,'child metadata read')
    // The actual sidebar message dispatcher must remain responsive.
    const runtime=f.api.runtime.onMessage.handlers[0]
    assert.equal(await beforeDeadline(runtime({workspaceCommand:1,windowId:id,workspaceAction:'activate',arg:{tabId:child.id}}),'click child'),true)
    assert.equal(f.tabs.get(child.id).active,true)
    await shortcutResult(f,'workspace_next_visible_tab',await f.api.tabs.get(child.id));assert.equal(f.tabs.get(other.id).active,true)
    await shortcutResult(f,'workspace_previous_visible_tab',await f.api.tabs.get(other.id));assert.equal(f.tabs.get(child.id).active,true)
    await shortcutResult(f,'workspace_previous_visible_tab',await f.api.tabs.get(child.id));assert.equal(f.tabs.get(parent.id).active,true)
  }finally{release.resolve();f.api.sessions.getTabValue=get;await f.settle()}
  const s=await f.state(id);assert.equal(s.tabs.find(t=>t.id===child.id).parentId,parent.id);assert.equal(s.tabs.find(t=>t.id===child.id).bookmarkId,null)
})

test('navigation of an observed bookmark branch does not reread a loading child or persist tree metadata',async()=>{
  const f=await fixture(),id=f.first.id,parent=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  await f.cmd(id,'saveTab',{tabId:parent.id});await f.settle()
  const child=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:parent.id,active:false})
  const grandchild=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://grandchild.example/',openerTabId:child.id,active:false})
  const other=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://other.example/',active:false});await f.settle()
  await f.cmd(id,'foldTab',{tabId:child.id});await f.settle()
  const get=f.api.sessions.getTabValue,set=f.api.sessions.setTabValue,started=deferred(),release=deferred();let reads=0,writes=0
  f.api.sessions.getTabValue=async(tid,key)=>{if(tid===child.id){reads++;started.resolve();await release.promise}return get(tid,key)}
  f.api.sessions.setTabValue=async(...args)=>{writes++;return set(...args)}
  try{
    await f.api.tabs.update(child.id,{status:'loading'});await beforeDeadline(started.promise,'same-window metadata observation')
    const before=reads
    await beforeDeadline(f.cmd(id,'nextVisibleTab'),'navigate into child');assert.equal(f.tabs.get(child.id).active,true)
    await beforeDeadline(f.cmd(id,'nextVisibleTab'),'skip folded grandchild');assert.equal(f.tabs.get(other.id).active,true)
    for(let i=0;i<30;i++)await f.api.tabs.update(child.id,{title:'Loading '+i,status:'loading'})
    await beforeDeadline(f.cmd(id,'previousVisibleTab'),'navigate back to child');assert.equal(f.tabs.get(child.id).active,true)
    assert.equal(reads,before,'navigation must not issue its own session reads');assert.equal(writes,0,'navigation must not reconcile persisted tree metadata')
  }finally{release.resolve();f.api.sessions.getTabValue=get;f.api.sessions.setTabValue=set;await f.settle()}
  const s=await f.state(id);assert.ok(s.tabs.find(t=>t.id===child.id).folded);assert.equal(s.tabs.find(t=>t.id===grandchild.id).parentId,child.id)
})

test('all sidebar actions and Arcbery shortcuts bypass an unrelated blocked maintenance/state read',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  const child=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:a.id,active:false})
  await f.cmd(id,'folder',{name:'Folder'});const folder=(await f.state(id)).root.children[0]
  const other=f.addWindow({cookieStoreId:cid,url:'https://other.example/'});await f.settle()
  const otherTab=(await f.state(other.id)).tabs[0]
  const get=f.api.sessions.getTabValue,started=deferred(),release=deferred();let blocked=false,reads=0
  f.api.sessions.getTabValue=async(tid,key)=>{if(tid===otherTab.id){reads++;if(!blocked){blocked=true;started.resolve();await release.promise}}return get(tid,key)}
  let view
  try{
    await f.api.tabs.update(otherTab.id,{status:'loading'});await beforeDeadline(started.promise,'maintenance start')
    view=f.state(other.id) // same in-flight observation, not another read storm
    for(let i=0;i<100;i++)await f.api.tabs.update(otherTab.id,{title:'Loading '+i,status:'loading'})
    const before=reads
    // Exercise the real message dispatcher as well as the test-facing API.
    const runtime=f.api.runtime.onMessage.handlers[0]
    const command=(action,arg)=>runtime({workspaceCommand:1,windowId:id,workspaceAction:action,arg})
    await beforeDeadline(command('activate',{tabId:child.id}),'activation');assert.equal(f.tabs.get(child.id).active,true)
    assert.equal(await beforeDeadline(command('expand',{bookmarkId:folder.id}),'folder expansion'),true)
    assert.equal(await beforeDeadline(command('foldTab',{tabId:a.id}),'tree folding'),true)
    assert.equal(await beforeDeadline(command('renameTab',{tabId:child.id,title:'Renamed child'}),'tab rename'),true)
    assert.equal(await beforeDeadline(command('editBookmark',{bookmarkId:folder.id,title:'Renamed folder'}),'folder rename'),true)
    await shortcutResult(f,'workspace_save_active_tab',await f.api.tabs.get(child.id))
    assert.ok(await f.api.sessions.getTabValue(child.id,TAB_KEY))
    await shortcutResult(f,'workspace_save_active_tab',await f.api.tabs.get(child.id))
    assert.equal(await f.api.sessions.getTabValue(child.id,TAB_KEY),undefined)
    await shortcutResult(f,'workspace_new_tab',await f.api.tabs.get(child.id))
    const next=(await f.api.tabs.query({windowId:id})).find(t=>t.active)
    assert.notEqual(next.id,child.id);assert.equal(next.cookieStoreId,cid)
    await shortcutResult(f,'workspace_next_visible_tab',next)
    assert.notEqual((await f.api.tabs.query({windowId:id})).find(t=>t.active).id,next.id)
    await shortcutResult(f,'workspace_toggle_bookmarks',await f.api.tabs.get(child.id))
    assert.equal(reads,before,'updates and state polling share the in-flight read')
  }finally{release.resolve();f.api.sessions.getTabValue=get;await view;await f.settle()}
  const s=await f.state(id)
  assert.equal(s.root.children.find(n=>n.id===folder.id).title,'Renamed folder')
  assert.equal(s.tabs.find(t=>t.id===child.id).title,'Renamed child')
  assert.ok(s.tabs.find(t=>t.id===a.id).folded)
})

test('activation, new tabs and folder disclosure do not wait for metadata of a different loading tab in the same window',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  const other=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://loading.example/',active:false})
  await f.cmd(id,'folder',{name:'Folder'});await f.settle();const folder=(await f.state(id)).root.children[0]
  const get=f.api.sessions.getTabValue,started=deferred(),release=deferred();let blocked=false
  f.api.sessions.getTabValue=async(tid,key)=>{if(tid===other.id&&!blocked){blocked=true;started.resolve();await release.promise}return get(tid,key)}
  try{
    await f.api.tabs.update(other.id,{status:'loading'});await beforeDeadline(started.promise,'maintenance start')
    await beforeDeadline(f.cmd(id,'activate',{tabId:a.id}),'same-window activation');assert.equal(f.tabs.get(a.id).active,true)
    await beforeDeadline(f.cmd(id,'expand',{bookmarkId:folder.id}),'same-window disclosure')
    await shortcutResult(f,'workspace_new_tab',await f.api.tabs.get(a.id))
    assert.equal((await f.api.tabs.query({windowId:id})).length,3)
  }finally{release.resolve();f.api.sessions.getTabValue=get;await f.settle()}
})

test('a prefetched observation cannot overwrite a later rename, fold or bookmark binding',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  const child=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://child.example/',openerTabId:a.id,active:false});await f.settle()
  const get=f.api.sessions.getTabValue,started=deferred(),release=deferred();let blocked=false
  f.api.sessions.getTabValue=async(tid,key)=>{
    const value=await get(tid,key)
    if(tid===a.id&&key==='arcbery.customTitle.v1'&&!blocked){blocked=true;started.resolve();await release.promise}
    return value
  }
  let view
  try{
    await f.api.tabs.update(a.id,{title:'Native title'});await beforeDeadline(started.promise,'observation start')
    view=f.state(id)
    await beforeDeadline(f.cmd(id,'renameTab',{tabId:a.id,title:'Latest title'}),'rename')
    await beforeDeadline(f.cmd(id,'foldTab',{tabId:a.id}),'fold')
    await beforeDeadline(f.cmd(id,'saveTab',{tabId:child.id}),'pin')
  }finally{release.resolve();f.api.sessions.getTabValue=get;await f.settle()}
  const observed=await view,s=await f.state(id),persisted=f.storage[STORAGE_KEY].workspaces[s.workspace.id].snapshot
  assert.ok(observed.tabs.some(t=>t.id===a.id)) // a cached view may finish before the later mutations
  for(const tabs of [s.tabs,persisted]){
    assert.equal(tabs.find(t=>t.id===a.id).title,'Latest title');assert.equal(tabs.find(t=>t.id===a.id).folded,true)
    assert.ok(tabs.find(t=>t.id===child.id).bookmarkId)
  }
})

test('metadata prefetched during an in-flight session write is invalidated at write completion',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],get=f.api.sessions.getTabValue,set=f.api.sessions.setTabValue
  const writeStarted=deferred(),readStarted=deferred(),release=deferred();let writingTitle=false
  f.api.sessions.setTabValue=async(tid,key,value)=>{if(tid===a.id&&key==='arcbery.customTitle.v1'){writingTitle=true;writeStarted.resolve();await release.promise}return set(tid,key,value)}
  f.api.sessions.getTabValue=async(tid,key)=>{const value=await get(tid,key);if(writingTitle&&tid===a.id&&key==='arcbery.customTitle.v1')readStarted.resolve();return value}
  const rename=f.cmd(id,'renameTab',{tabId:a.id,title:'After write'});let view
  try{
    await beforeDeadline(writeStarted.promise,'write start');view=f.state(id);await beforeDeadline(readStarted.promise,'read during write')
  }finally{release.resolve();await rename;f.api.sessions.getTabValue=get;f.api.sessions.setTabValue=set;await f.settle()}
  assert.equal((await view).tabs[0].title,'After write')
  const s=await f.state(id);assert.equal(f.storage[STORAGE_KEY].workspaces[s.workspace.id].snapshot[0].title,'After write')
})

test('scheduled backup metadata collection does not hold the interactive writer',async()=>{
  const f=mockBrowser(),w=f.addWindow({emit:false,url:'https://first.example/'}),other=f.addWindow({emit:false,url:'https://backup.example/'})
  f.api.downloads={onChanged:{addListener(){},removeListener(){}},async download(){return 1},async search(){return [{state:'complete'}]}}
  let seq=0;const controller=createWorkspaceController(f.api,{uuid:()=>`backup-ws-${++seq}`,warn:()=>{}});await controller.start();await controller.idle()
  const tab=(await f.api.tabs.query({windowId:other.id}))[0],get=f.api.sessions.getTabValue,started=deferred(),release=deferred();let blocked=false
  f.api.sessions.getTabValue=async(tid,key)=>{if(tid===tab.id&&!blocked){blocked=true;started.resolve();await release.promise}return get(tid,key)}
  try{
    f.api.alarms.onAlarm.emit({name:'arcbery-auto-backup'});await beforeDeadline(started.promise,'backup read start')
    await beforeDeadline(controller.command(w.id,'newTab'),'new tab during backup')
    assert.equal((await f.api.tabs.query({windowId:w.id})).length,2)
  }finally{release.resolve();f.api.sessions.getTabValue=get;await controller.idle()}
  for(let i=0;i<100&&!f.storage[STORAGE_KEY].autoBackup?.lastDaily;i++)await new Promise(r=>setTimeout(r,2))
  assert.ok(f.storage[STORAGE_KEY].autoBackup.lastDaily)
})

test('mixed selection closes explicit branches, unloads folder descendants once, and preserves saved bookmarks',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'folder',{name:'Outer'});let s=await f.state(id);const outer=s.root.children[0]
  await f.cmd(id,'folder',{name:'Inner',parentId:outer.id});s=await f.state(id);const inner=s.root.children[0].children[0]
  await f.cmd(id,'saveTab',{tabId:a.id,parentId:inner.id})
  const child=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://temporary.example/',openerTabId:a.id,active:false})
  const protectedTab=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://protected.example/',openerTabId:a.id,active:false,autoDiscardable:false})
  const savedClose=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://selected-bookmark.example/',active:false})
  await f.settle();await f.cmd(id,'saveTab',{tabId:savedClose.id,parentId:outer.id})
  const ordinary=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://ordinary.example/',active:false})
  const ordinaryChild=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://ordinary-child.example/',openerTabId:ordinary.id,active:false})
  const outside=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://outside.example/',active:false})
  await f.cmd(id,'bulkImport',{parentId:inner.id,text:'https://unopened.example/'})
  await f.settle();s=await f.state(id);const root=clone(s.root),unopened=s.root.children[0].children[0].children.find(n=>n.url==='https://unopened.example/')
  let discardCalls=[];const discard=f.api.tabs.discard;f.api.tabs.discard=async tid=>{discardCalls.push(tid);return discard(tid)}
  const r=await f.cmd(id,'closeSelection',{workspaceId:s.workspace.id,tabIds:[ordinary.id,ordinaryChild.id,savedClose.id],bookmarkIds:[outer.id,inner.id,unopened.id]});await f.settle()
  assert.equal(r.closed,3);assert.equal(r.unloaded,2);assert.deepEqual(r.reasons,{protected:1});assert.equal(r.remaining,1)
  assert.deepEqual(new Set(discardCalls),new Set([a.id,child.id]));assert.equal(discardCalls.length,2)
  assert.ok(f.tabs.get(a.id).discarded&&f.tabs.get(child.id).discarded&&!f.tabs.get(protectedTab.id).discarded&&!f.tabs.get(outside.id).discarded)
  for(const t of [ordinary,ordinaryChild,savedClose])assert.ok(!f.tabs.has(t.id))
  assert.deepEqual((await f.state(id)).root,root)
  await f.cmd(id,'undo');await f.settle();s=await f.state(id);assert.ok(s.tabs.some(t=>t.url===savedClose.url&&t.bookmarkId));assert.ok(s.tabs.some(t=>t.url===ordinaryChild.url));assert.deepEqual(s.root,root)
  await f.cmd(id,'redo');await f.settle();assert.ok(!(await f.state(id)).tabs.some(t=>t.url===ordinary.url||t.url===savedClose.url));assert.deepEqual((await f.state(id)).root,root)
})

test('folder-only close selection unloads active descendants, ignores unopened bookmarks, and never deletes folders',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'folder',{name:'Folder'});let s=await f.state(id);const folder=s.root.children[0]
  await f.cmd(id,'saveTab',{tabId:a.id,parentId:folder.id});await f.cmd(id,'bulkImport',{parentId:folder.id,text:'https://unopened.example/'})
  s=await f.state(id);const root=clone(s.root),unopened=s.root.children[0].children.find(n=>n.url==='https://unopened.example/')
  const noOp=await f.cmd(id,'closeSelection',{workspaceId:s.workspace.id,bookmarkIds:[unopened.id]});assert.equal(noOp.closed,0);assert.equal(noOp.unloaded,0);assert.equal(f.tabs.size,1);assert.ok(f.tabs.get(a.id).active)
  const r=await f.cmd(id,'closeSelection',{workspaceId:s.workspace.id,bookmarkIds:[folder.id]});await f.settle();assert.equal(r.closed,0);assert.equal(r.unloaded,1);assert.ok(f.tabs.get(a.id).discarded);assert.ok([...f.tabs.values()].some(t=>t.active&&t.id!==a.id));assert.deepEqual((await f.state(id)).root,root)
})

test('close selection refuses stale workspace or bookmark IDs and requires protected-tab confirmation before any mutation',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://protected.example/',active:false,autoDiscardable:false,openerTabId:a.id});await f.settle();const s=await f.state(id)
  for(const [arg,pattern] of [[{workspaceId:'other',tabIds:[a.id]},/Workspace selection changed/],[{workspaceId:s.workspace.id,tabIds:[a.id],bookmarkIds:['missing']},/Bookmark selection changed/],[{workspaceId:s.workspace.id,tabIds:[a.id,b.id]},/Confirm closure/]])await assert.rejects(f.cmd(id,'closeSelection',arg),pattern)
  assert.equal(f.errors.length,3);f.errors.length=0 // expected refusals are also logged by the dispatcher
  assert.ok(f.tabs.has(a.id)&&f.tabs.has(b.id));const r=await f.cmd(id,'closeSelection',{workspaceId:s.workspace.id,tabIds:[a.id,b.id],confirmed:true});await f.settle();assert.equal(r.closed,2);assert.equal(f.tabs.size,1);assert.ok(!f.tabs.has(a.id)&&!f.tabs.has(b.id));assert.ok([...f.tabs.values()][0].active)
})

test('close shortcut uses sidebar selection, otherwise closes only the native active tab',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://b.example/',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://c.example/',active:false})
  const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://d.example/',active:false});await f.settle();const s=await f.state(id),send=f.api.runtime.sendMessage
  let target={workspaceId:s.workspace.id,tabIds:[c.id,d.id],bookmarkIds:[],selectionKey:'test'},response
  f.api.runtime.sendMessage=async m=>{if(m.workspaceCloseShortcut)return target;if(m.workspaceCommandResult)response=m;return send(m)}
  f.api.commands.onCommand.emit('workspace_close_selection',await f.api.tabs.get(a.id));await f.settle();assert.equal(response.closeResult.closed,2);assert.equal(response.selectionKey,'test');assert.ok(f.tabs.has(a.id)&&f.tabs.has(b.id));assert.ok(!f.tabs.has(c.id)&&!f.tabs.has(d.id))
  target={ignore:true};f.api.commands.onCommand.emit('workspace_close_selection',await f.api.tabs.get(a.id));await f.settle();assert.ok(f.tabs.has(a.id))
  target=undefined;f.api.commands.onCommand.emit('workspace_close_selection',await f.api.tabs.get(a.id));await f.settle();assert.ok(!f.tabs.has(a.id)&&f.tabs.has(b.id));assert.equal(response.error,'')
})

test('closing an intermediate tab preserves and promotes its children, including folded and protected ones; undo and redo restore the topology',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,root=(await f.state(id)).tabs[0]
  const make=(url,parent,extra={})=>f.api.tabs.create({windowId:id,cookieStoreId:cid,url:`https://${url}.example/`,openerTabId:parent.id,active:false,...extra})
  const mid=await make('mid',root),child=await make('child',mid,{autoDiscardable:false}),grand=await make('grand',child),other=await make('other',mid),sibling=await make('sibling',root)
  await f.settle();await f.cmd(id,'foldTab',{tabId:child.id});await f.settle()
  const before=(await f.state(id)).tabs
  await f.cmd(id,'closeTab',{tabId:mid.id});await f.settle()
  let tabs=(await f.state(id)).tabs,byId=new Map(tabs.map(t=>[t.id,t]))
  assert.deepEqual(tabs.map(t=>t.id),before.filter(t=>t.id!==mid.id).map(t=>t.id))
  assert.equal(byId.get(child.id).parentId,root.id);assert.equal(byId.get(other.id).parentId,root.id);assert.equal(byId.get(sibling.id).parentId,root.id)
  assert.equal(byId.get(grand.id).parentId,child.id);assert.ok(byId.get(child.id).protected&&byId.get(child.id).folded)
  await f.cmd(id,'undo');await f.settle();tabs=(await f.state(id)).tabs;const restored=tabs.find(t=>t.url===mid.url)
  assert.equal(restored.parentId,root.id);assert.equal(tabs.find(t=>t.id===child.id).parentId,restored.id);assert.equal(tabs.find(t=>t.id===other.id).parentId,restored.id)
  assert.deepEqual(tabs.map(t=>t.url),before.map(t=>t.url))
  await f.cmd(id,'redo');await f.settle();tabs=(await f.state(id)).tabs
  assert.equal(tabs.find(t=>t.id===child.id).parentId,root.id);assert.equal(tabs.find(t=>t.id===grand.id).parentId,child.id);assert.ok(!tabs.some(t=>t.url===mid.url))
})

test('native close and remapped Cmd+W promote surviving descendants to the nearest live ancestor and native undo reconnects them',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://b.example/',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://c.example/',openerTabId:b.id,active:false})
  const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://d.example/',openerTabId:c.id,active:true})
  await f.settle();await f.api.tabs.remove(c.id);await f.settle();assert.equal((await f.state(id)).tabs.find(t=>t.id===d.id).parentId,b.id)
  f.api.commands.onCommand.emit('workspace_close_selection',await f.api.tabs.get(b.id));await f.settle()
  assert.equal((await f.state(id)).tabs.find(t=>t.id===d.id).parentId,a.id)
  const closed=await f.api.sessions.getRecentlyClosed(),restoredB=(await f.api.sessions.restore(closed.find(r=>r.tab.url===b.url).tab.sessionId)).tab;await f.settle()
  assert.equal((await f.state(id)).tabs.find(t=>t.id===d.id).parentId,restoredB.id)
  const restoredC=(await f.api.sessions.restore(closed.find(r=>r.tab.url===c.url).tab.sessionId)).tab;await f.settle()
  const tabs=(await f.state(id)).tabs;assert.equal(tabs.find(t=>t.id===restoredC.id).parentId,restoredB.id);assert.equal(tabs.find(t=>t.id===d.id).parentId,restoredC.id)
})

test('closing selected adjacent intermediate tabs keeps an unselected descendant under its saved bookmark ancestor',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:a.id});await f.settle()
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://b.example/',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://c.example/',openerTabId:b.id,active:false})
  const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://d.example/',openerTabId:c.id,active:true})
  await f.settle();const before=await f.state(id)
  const result=await f.cmd(id,'closeSelection',{workspaceId:before.workspace.id,tabIds:[b.id,c.id]});await f.settle();const after=await f.state(id)
  assert.equal(result.closed,2);assert.equal(after.tabs.length,2);assert.equal(after.tabs.find(t=>t.id===d.id).parentId,a.id);assert.deepEqual(after.root,before.root)
  await f.cmd(id,'undo');await f.settle();const tabs=(await f.state(id)).tabs,byUrl=new Map(tabs.map(t=>[t.url,t]));assert.equal(byUrl.get(d.url).parentId,byUrl.get(c.url).id);assert.equal(byUrl.get(c.url).parentId,byUrl.get(b.url).id);assert.equal(byUrl.get(b.url).parentId,a.id)
  await f.cmd(id,'redo');await f.settle();assert.equal((await f.state(id)).tabs.find(t=>t.id===d.id).parentId,a.id)
})

test('intentional reparenting after a close prevents a later native restore from reclaiming the child',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://b.example/',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://c.example/',openerTabId:b.id,active:false})
  const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://d.example/',active:true});await f.settle()
  await f.api.tabs.remove(b.id);await f.settle();assert.equal((await f.state(id)).tabs.find(t=>t.id===c.id).parentId,a.id)
  await f.cmd(id,'dropToTabs',{tabIds:[c.id],targetTabId:d.id,side:'inside'});await f.settle()
  const closed=(await f.api.sessions.getRecentlyClosed()).find(r=>r.tab.url===b.url);await f.api.sessions.restore(closed.tab.sessionId);await f.settle()
  assert.equal((await f.state(id)).tabs.find(t=>t.id===c.id).parentId,d.id)
})

test('dragging an intermediate node to the root carries its full subtree even if Firefox rewrites openers',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://branch.example/',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:b.id,active:false})
  const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://grandchild.example/',openerTabId:c.id,active:false})
  const e=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://sibling.example/',openerTabId:a.id,active:false})
  const target=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://target.example/',active:true});await f.settle()
  await f.cmd(id,'foldTab',{tabId:d.id});await f.settle()
  const original=await f.state(id),originalOrder=original.tabs.map(t=>t.id)
  assert.equal(original.tabs.find(t=>t.id===c.id).parentId,b.id)
  assert.equal((await f.api.sessions.getTabValue(c.id,TREE_KEY))?.parentId,undefined)
  const nativeMove=f.api.tabs.move
  f.api.tabs.move=async(tid,opts)=>{
    const result=await nativeMove(tid,opts)
    // Model Firefox changing the native opener of an ordinary, unedited
    // child during a tab-strip reorder. Arcbery's tree must not follow it.
    if(tid===b.id)await f.api.tabs.update(c.id,{openerTabId:a.id})
    return result
  }
  const assertBranch=async(parent)=>{const s=await f.state(id),byId=new Map(s.tabs.map(t=>[t.id,t]));assert.equal(byId.get(b.id).parentId,parent);assert.equal(byId.get(c.id).parentId,b.id);assert.equal(byId.get(d.id).parentId,c.id);assert.equal(byId.get(e.id).parentId,a.id);assert.equal(byId.get(d.id).folded,true);assert.deepEqual(new Set(s.tabs.map(t=>t.id)),new Set(originalOrder));return s}
  await f.cmd(id,'dropToTabs',{tabIds:[b.id],targetTabId:target.id,side:'after'});await f.settle()
  let s=await assertBranch(null)
  const rows=projectSidebarRows(s.tabs,s.root).tabRows.map(r=>({id:r.tabId,depth:r.path.length}))
  const i=rows.findIndex(r=>r.id===b.id);assert.deepEqual(rows.slice(i-1,i+3),[{id:target.id,depth:0},{id:b.id,depth:0},{id:c.id,depth:1},{id:d.id,depth:2}])
  await f.cmd(id,'undo');await f.settle();s=await assertBranch(a.id);assert.deepEqual(s.tabs.map(t=>t.id),originalOrder)
  await f.cmd(id,'redo');await f.settle();await assertBranch(null)
})

test('dragging a temporary intermediate child out of bookmarks moves its live subtree without changing saved bookmarks',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:a.id});await f.settle()
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://branch.example/',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:b.id,active:false})
  const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://grandchild.example/',openerTabId:c.id,active:false})
  const target=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://target.example/',active:true});await f.settle()
  const before=await f.state(id)
  const nativeMove=f.api.tabs.move;f.api.tabs.move=async(tid,opts)=>{const result=await nativeMove(tid,opts);if(tid===b.id)await f.api.tabs.update(c.id,{openerTabId:a.id});return result}
  await f.cmd(id,'dropToTabs',{tabIds:[b.id],targetTabId:target.id,side:'after'});await f.settle()
  const s=await f.state(id),p=projectSidebarRows(s.tabs,s.root,{shelfVisible:true,expanded:s.workspace.expanded})
  assert.deepEqual(s.root,before.root);assert.deepEqual(p.bookmarkRows.map(r=>r.tabId),[a.id]);assert.deepEqual(p.tabRows.map(r=>[r.tabId,r.path.length]),[[target.id,0],[b.id,0],[c.id,1],[d.id,2]])
  await f.cmd(id,'undo');await f.settle();const undone=await f.state(id);assert.deepEqual(undone.root,before.root);assert.equal(undone.tabs.find(t=>t.id===b.id).parentId,a.id);assert.equal(undone.tabs.find(t=>t.id===c.id).parentId,b.id)
})

for(const differentIdentity of [false,true])test(`moving only the intermediate tab to a ${differentIdentity?'different':'same'}-container workspace carries all its ordinary descendants and supports undo/redo`,async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://branch.example/',openerTabId:a.id,active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:b.id,active:false})
  const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://grandchild.example/',openerTabId:c.id,active:false})
  const e=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://sibling.example/',openerTabId:a.id,active:true});await f.settle()
  await f.cmd(id,'foldTab',{tabId:b.id});await f.settle()
  const dest=f.addWindow();await f.settle();await f.cmd(dest.id,'initialize',differentIdentity?{newIdentity:'Other'}:{containerId:cid});await f.settle()
  const workspaceId=(await f.state(dest.id)).workspace.id
  await f.cmd(id,'transfer',{workspaceId,tabIds:[b.id]});await f.settle()
  const checkDestination=async()=>{const src=await f.state(id),s=await f.state(dest.id),byUrl=new Map(s.tabs.map(t=>[t.url,t])),root=byUrl.get(b.url),child=byUrl.get(c.url),grandchild=byUrl.get(d.url);assert.ok(root&&child&&grandchild);assert.equal(root.parentId,null);assert.equal(child.parentId,root.id);assert.equal(grandchild.parentId,child.id);assert.equal(root.folded,true);assert.ok([root,child,grandchild].every(t=>t.cookieStoreId===s.workspace.containerId));if(!differentIdentity)assert.deepEqual([root.id,child.id,grandchild.id],[b.id,c.id,d.id]);assert.deepEqual(new Set(src.tabs.map(t=>t.id)),new Set([a.id,e.id]));assert.equal(src.tabs.find(t=>t.id===e.id).parentId,a.id)}
  await checkDestination()
  await f.cmd(dest.id,'undo');await f.settle()
  const src=await f.state(id),byUrl=new Map(src.tabs.map(t=>[t.url,t]));assert.equal(byUrl.get(b.url).parentId,a.id);assert.equal(byUrl.get(c.url).parentId,byUrl.get(b.url).id);assert.equal(byUrl.get(d.url).parentId,byUrl.get(c.url).id);assert.ok(!(await f.state(dest.id)).tabs.some(t=>[b.url,c.url,d.url].includes(t.url)))
  await f.cmd(id,'redo');await f.settle();await checkDestination()
})

// v0.50: Native browser / external-app launches must use the actual target
// window's workspace, regardless of the cookie store selected by Firefox.
for(const wrong of ['default','named'])test(`external HTTP(S) tabs guessed into the ${wrong} container are corrected in the receiving window`,async()=>{
  const f=await fixture(),source=f.first.id,cid=f.identity.cookieStoreId
  const dest=f.addWindow();await f.settle();await f.cmd(dest.id,'initialize',{newIdentity:'Other'});await f.settle()
  const target=(await f.state(dest.id)).workspace.containerId
  // Focus a different window: the actual receiving window owns routing.
  await f.api.windows.update(source,{focused:true});await f.settle()
  const url='https://github.com/settings/ssh/new?source=external#section'
  const old=await f.api.tabs.create({windowId:dest.id,cookieStoreId:wrong==='default'?'firefox-default':cid,url,active:true,status:'loading'})
  await f.settle();const state=await f.state(dest.id),matching=state.tabs.filter(t=>t.url===url)
  assert.equal(matching.length,1);assert.notEqual(matching[0].id,old.id);assert.equal(matching[0].cookieStoreId,target);assert.ok(matching[0].active);assert.equal(state.identityMismatchCount,0);assert.equal((await f.state(source)).tabs.length,1)
})
test('a default-identity workspace also corrects tabs guessed into named containers',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId
  const w=f.addWindow();await f.settle();await f.cmd(w.id,'initialize',{containerId:'firefox-default'});await f.settle()
  const old=await f.api.tabs.create({windowId:w.id,cookieStoreId:cid,url:'https://external.example/',active:false});await f.settle()
  const s=await f.state(w.id),t=s.tabs.find(t=>t.url===old.url);assert.ok(t&&!t.active);assert.equal(t.cookieStoreId,'firefox-default');assert.ok(!f.tabs.has(old.id))
})
test('native correction preserves correct-container tabs, parent/child relations and inactive state',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,root=(await f.state(id)).tabs[0]
  const child=await f.api.tabs.create({windowId:id,cookieStoreId:'firefox-default',url:'https://child.example/',openerTabId:root.id,active:false})
  const grandchild=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://grandchild.example/',openerTabId:child.id,active:false})
  await f.settle();const s=await f.state(id),c=s.tabs.find(t=>t.url===child.url),g=s.tabs.find(t=>t.url===grandchild.url)
  assert.equal(c.cookieStoreId,cid);assert.equal(c.parentId,root.id);assert.equal(g.parentId,c.id);assert.equal(g.id,grandchild.id);assert.equal(s.tabs.find(t=>t.active).id,root.id);assert.equal(s.identityMismatchCount,0)
})
test('late URL correction preserves an intervening navigation rather than closing the original address',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId
  const old=await f.api.tabs.create({windowId:id,cookieStoreId:'firefox-default',url:'about:blank',active:true,status:'loading'});await f.settle()
  const create=f.api.tabs.create;let changed=false
  f.api.tabs.create=async opts=>{const next=await create(opts);if(!changed&&opts.url==='https://old.example/'){changed=true;await f.api.tabs.update(old.id,{url:'https://new.example/',status:'complete'})}return next}
  await f.api.tabs.update(old.id,{url:'https://old.example/',status:'loading'});await f.settle()
  const s=await f.state(id);assert.ok(changed);assert.equal(s.tabs.filter(t=>t.url==='https://old.example/').length,0);const t=s.tabs.find(t=>t.active);assert.equal(t.url,'https://new.example/');assert.equal(t.cookieStoreId,cid);assert.ok(!f.tabs.has(old.id))
})
test('failed identity replacement leaves the original URL and container visible for manual repair',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,create=f.api.tabs.create
  f.api.tabs.create=async opts=>{if(opts.cookieStoreId===cid&&opts.url==='https://unavailable.example/')throw Error('Creation failed');return create(opts)}
  const old=await f.api.tabs.create({windowId:id,cookieStoreId:'firefox-default',url:'https://unavailable.example/',active:true});await f.controller.idle();assert.ok(f.errors.some(e=>String(e).includes('Creation failed')));f.errors.length=0
  const s=await f.state(id);assert.equal(s.tabs.find(t=>t.active).id,old.id);assert.equal(s.identityMismatchCount,1);assert.equal(s.tabs.length,2);await f.settle()
})
test('automatic identity correction does not touch private windows, privileged pages, or existing sessions',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId
  const p=f.addWindow({incognito:true,url:'https://private.example/'});await f.settle();assert.equal((await f.state(p.id)).unmanaged,true)
  const management=await f.api.tabs.create({windowId:id,cookieStoreId:'firefox-default',url:'about:config',active:false});const local=await f.api.tabs.create({windowId:id,cookieStoreId:'firefox-default',url:'file:///tmp/local.html',active:false});await f.settle()
  assert.ok(f.tabs.has(management.id)&&f.tabs.has(local.id));assert.equal((await f.state(id)).identityMismatchCount,0)
  await f.api.tabs.update(local.id,{url:'https://later.example/'});await f.settle();assert.ok(f.tabs.has(local.id));assert.equal((await f.state(id)).identityMismatchCount,1)
})

test('native pages and local files are exempt only from identity warnings',()=>{
  const tab={cookieStoreId:'firefox-default'}
  const exempt=['about:debugging#/runtime/this-firefox','about:config','about:blank','about:newtab','about:home','about:downloads','ABOUT:preferences#privacy','file:///tmp/document.html','FILE:///tmp/document.pdf','chrome://browser/content/browser.xhtml','resource://gre/modules/test.mjs','moz-extension://extension/page.html']
  const warned=['https://example.org/','http://example.org/','about:reader?url=https://example.org/','about:neterror?e=connectionFailure','about:certerror','about:blocked','about:httpsonlyerror','about:tabcrashed','about:srcdoc','view-source:https://example.org','blob:https://example.org/id','data:text/html,test','',undefined]
  for(const url of exempt) {
    assert.equal(hasIdentityMismatchWarning({...tab,url},'work'),false,url)
    assert.equal(hasIdentityMismatchWarning({...tab,url,pendingUrl:'https://example.org/'},'work'),true,url)
  }
  for(const url of warned) {
    assert.equal(hasIdentityMismatchWarning({...tab,url},'work'),true,url)
    assert.equal(hasIdentityMismatchWarning({...tab,url},tab.cookieStoreId),false,url)
  }
  assert.equal(hasIdentityMismatchWarning({...tab,url:'file:///tmp/a',pendingUrl:'about:config'},'work'),false)
  assert.equal(matchesIdentity({...tab,url:'file:///tmp/a'},'work'),false)
  assert.equal(matchesIdentity({...tab,url:'moz-extension://extension/page.html'},'work'),false)
  assert.equal(matchesIdentity({...tab,url:'about:config'},'work'),true)
})
test('repairing mismatches leaves exempt tabs and their actual containers intact',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId
  await f.cmd(id,'navigationSafeMode',{enabled:true})
  const local=[]
  for(const url of ['file:///tmp/local.html','about:downloads','about:config','moz-extension://extension/page.html']) {
    local.push(await f.api.tabs.create({windowId:id,cookieStoreId:'firefox-default',url,active:false}))
  }
  const wrong=await f.api.tabs.create({windowId:id,cookieStoreId:'firefox-default',url:'https://wrong.example/',active:true});await f.settle()
  assert.equal((await f.state(id)).identityMismatchCount,1)
  await f.cmd(id,'changeIdentity',{containerId:cid});await f.settle()
  const s=await f.state(id)
  assert.equal(s.identityMismatchCount,0)
  for(const t of local) {
    const after=s.tabs.find(u=>u.id===t.id)
    assert.equal(after.cookieStoreId,t.cookieStoreId);assert.equal(after.url,t.url)
  }
  assert.ok(!f.tabs.has(wrong.id));assert.equal(s.tabs.find(t=>t.url===wrong.url).cookieStoreId,cid)
})
test('pending web navigation warns on exempt pages and prevents premature identity repair',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId
  await f.cmd(id,'navigationSafeMode',{enabled:true})
  const t=await f.api.tabs.create({windowId:id,cookieStoreId:'firefox-default',url:'about:blank',pendingUrl:'https://pending.example/',status:'loading',active:true});await f.settle()
  assert.equal((await f.state(id)).identityMismatchCount,1)
  await assert.rejects(f.cmd(id,'changeIdentity',{containerId:cid}),/Wait for pending navigation/)
  assert.ok(f.tabs.has(t.id))
})
test('corrected native root tabs retain newest-first insertion without shifting pinned tabs',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId
  const pinned=await f.api.tabs.create({windowId:id,cookieStoreId:cid,index:0,pinned:true,url:'https://pinned.example/'});await f.settle()
  const old=await f.api.tabs.create({windowId:id,cookieStoreId:'firefox-default',url:'https://external.example/',active:true});await f.settle()
  const s=await f.state(id);assert.equal(s.tabs[0].id,pinned.id);assert.equal(s.tabs[1].url,old.url);assert.equal(s.tabs[1].cookieStoreId,cid)
})
test('a refused native close rolls back a replacement instead of leaving duplicate tabs',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,remove=f.api.tabs.remove
  f.api.tabs.remove=async tid=>{if(f.tabs.get(tid)?.cookieStoreId==='firefox-default')return;return remove(tid)}
  const old=await f.api.tabs.create({windowId:id,cookieStoreId:'firefox-default',url:'https://retain.example/',active:true});await f.controller.idle()
  assert.ok(f.errors.some(e=>String(e).includes('retained the original tab')));f.errors.length=0
  const s=await f.state(id);assert.equal(s.tabs.length,2);assert.equal(s.tabs.find(t=>t.active).id,old.id);assert.equal(s.identityMismatchCount,1);await f.settle()
})
test('URL-only workspace restoration corrects old snapshot container mismatches',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId
  await f.cmd(id,'navigationSafeMode',{enabled:true});const old=await f.api.tabs.create({windowId:id,cookieStoreId:'firefox-default',url:'https://legacy.example/',active:true});await f.settle()
  const saved=(await f.state(id)).workspace.id;await f.cmd(id,'closeWorkspace');await f.settle()
  const w=f.addWindow();await f.settle();await f.cmd(w.id,'navigationSafeMode',{enabled:false});await f.cmd(w.id,'restore',{workspaceId:saved});await f.settle()
  const s=await f.state(w.id);assert.equal(s.workspace.id,saved);assert.equal(s.tabs.find(t=>t.url===old.url).cookieStoreId,cid);assert.equal(s.identityMismatchCount,0)
})

test('sibling close policy: previous sibling, next sibling, parent, excluding closing ranges and unrelated roots',()=>{
  const tabs=[{id:1,index:0},{id:2,index:1,parentId:1},{id:3,index:2,parentId:1},{id:4,index:3,parentId:1},{id:5,index:4,parentId:2},{id:6,index:5},{id:7,index:6,parentId:1,pinned:true}]
  assert.deepEqual([...siblingCloseTargets(tabs,null)],[[2,3],[3,2],[4,3],[5,2]])
  assert.equal(siblingCloseTargets(tabs,null,{excluding:[2,3]}).get(3),4)
  assert.equal(siblingCloseTargets(tabs,null,{excluding:[2,3,4]}).get(3),1)
  const root={id:'root',children:[{id:'folder',children:[{id:'b',url:'https://b.example'},{id:'a',url:'https://a.example'}]}]}
  assert.deepEqual([...siblingCloseTargets([{id:10,index:0,bookmarkId:'a'},{id:11,index:1,bookmarkId:'b'}],root)],[[11,10],[10,11]])
})
test('exhausted sibling groups prefer observed MRU over a parent or unloaded bookmark',()=>{
  const tabs=[{id:1,index:0},{id:2,index:1,parentId:1},{id:3,index:2,parentId:1},{id:4,index:3}]
  assert.equal(siblingCloseTargets(tabs,null,{activeId:2,history:[2,4,1]}).get(2),3)
  assert.equal(siblingCloseTargets(tabs,null,{activeId:2,history:[2,3,4,1],excluding:[2,3]}).get(2),4)
  assert.equal(siblingCloseTargets(tabs.filter(t=>t.id!==1&&t.id!==3),null,{activeId:2,history:[2,4,1],excluding:[1,2,3]}).get(2),4)
  const root={id:'root',children:[{id:'folder',children:['a','b','c','unopened'].map(id=>({id,url:'https://'+id+'.example/'}))}]}
  const saved=[{id:10,index:0,bookmarkId:'a'}, {id:11,index:1,bookmarkId:'b',discarded:true}, {id:12,index:2,bookmarkId:'c'}, {id:13,index:3}]
  assert.equal(siblingCloseTargets(saved,root,{activeId:10,history:[10,11,13]}).get(10),12)
  assert.equal(siblingCloseTargets(saved,root,{activeId:10,history:[10,11,13],excluding:[12]}).get(10),13)
  assert.equal(siblingCloseTargets(saved,root,{activeId:10,history:[10,11],excluding:[12]}).has(10),false)
})
test('selected-tab shortcuts reload, hard reload and mute only explicit live tabs; stale selection never falls back',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://b.example/',active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://c.example/',active:false})
  await f.settle();const ws=(await f.state(id)).workspace
  let target={workspaceId:ws.id,tabIds:[b.id,c.id]}
  f.api.runtime.sendMessage=async m=>m.workspaceTabActionShortcut?target:undefined
  await shortcutResult(f,'workspace_reload_selection',await f.api.tabs.get(a.id))
  await shortcutResult(f,'workspace_hard_reload_selection',await f.api.tabs.get(a.id))
  assert.deepEqual(f.tabs.get(b.id).reloads,[{bypassCache:false},{bypassCache:true}])
  assert.deepEqual(f.tabs.get(c.id).reloads,f.tabs.get(b.id).reloads);assert.equal(f.tabs.get(a.id).reloads,undefined)
  await shortcutResult(f,'workspace_mute_selection',await f.api.tabs.get(a.id))
  assert.ok(f.tabs.get(b.id).mutedInfo.muted&&f.tabs.get(c.id).mutedInfo.muted)
  await f.cmd(id,'undo');assert.ok(!f.tabs.get(b.id).mutedInfo.muted&&!f.tabs.get(c.id).mutedInfo.muted)
  await f.cmd(id,'redo');assert.ok(f.tabs.get(b.id).mutedInfo.muted&&f.tabs.get(c.id).mutedInfo.muted)
  await shortcutResult(f,'workspace_mute_selection',await f.api.tabs.get(a.id));assert.ok(!f.tabs.get(b.id).mutedInfo.muted&&!f.tabs.get(c.id).mutedInfo.muted)
  await shortcutResult(f,'workspace_protect_selection',await f.api.tabs.get(a.id));assert.equal(f.tabs.get(b.id).autoDiscardable,false);assert.equal(f.tabs.get(c.id).autoDiscardable,false)
  target=undefined;await shortcutResult(f,'workspace_reload_selection',await f.api.tabs.get(a.id));assert.deepEqual(f.tabs.get(a.id).reloads,[{bypassCache:false}])
  await assert.rejects(f.cmd(id,'selectedTabAction',{workspaceId:ws.id,tabIds:[b.id,999999],action:'reload'}),/selection changed/)
  assert.equal(f.tabs.get(b.id).reloads.length,2)
  await f.settle()
})
test('MRU close targets skip closed or excluded tabs and otherwise prefer the nearest visible row',()=>{
  const tabs=[{id:1,lastAccessed:10},{id:2,lastAccessed:30},{id:3,lastAccessed:20},{id:4,lastAccessed:30}]
  assert.equal(recentCloseTarget(tabs,[3,99,1],3),1)
  assert.equal(recentCloseTarget(tabs,[2,3,1],2,[3]),1)
  assert.equal(recentCloseTarget(tabs,[],2),null)
  assert.equal(recentCloseTarget(tabs,[],1),null)
  assert.deepEqual([...adjacentCloseTargets([4,2,1,3],[2,1])],[[4,3],[2,4],[1,4],[3,4]])
  assert.equal(adjacentCloseTargets([4,2,1,3]).get(4),2)
})
test('default close policy returns to the last active live tab for native and Arcbery close commands',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const make=name=>f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://'+name+'.example/',active:false})
  const b=await make('b'),c=await make('c'),d=await make('d')
  await f.settle()
  assert.equal((await f.state(id)).closeTabPolicy,'recent')
  await f.api.tabs.update(c.id,{active:true});await f.settle()
  await f.api.tabs.update(b.id,{active:true});await f.settle()
  assert.equal(f.tabs.get(b.id).successorTabId,c.id)
  await f.api.tabs.remove(b.id);await f.settle();assert.ok(f.tabs.get(c.id).active)
  await f.api.tabs.update(d.id,{active:true});await f.settle()
  await f.cmd(id,'closeTab',{tabId:d.id});await f.settle();assert.ok(f.tabs.get(c.id).active)
  await f.cmd(id,'closeCurrentTab',{tabId:c.id});await f.settle();assert.ok(f.tabs.get(a.id).active)
})
test('activation arms the native MRU successor even while unrelated session metadata is blocked',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://b.example/',active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://c.example/',active:false})
  const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://d.example/',active:false})
  await f.settle();await f.api.tabs.update(d.id,{active:true});await f.settle()
  assert.equal(f.tabs.get(b.id).successorTabId,c.id) // inactive neighbor, not MRU
  const known=new Set(f.tabs.keys()),get=f.api.sessions.getTabValue,update=f.api.tabs.update
  const started=deferred(),release=deferred(),armed=deferred()
  f.api.sessions.getTabValue=async(tid,key)=>{if(!known.has(tid)){started.resolve();await release.promise}return get(tid,key)}
  f.api.tabs.update=async(tid,change)=>{const result=await update(tid,change);if(tid===b.id&&change.successorTabId===d.id)armed.resolve();return result}
  try{
    await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://pending.example/',active:false})
    await beforeDeadline(started.promise,'blocked session metadata')
    await f.api.tabs.update(b.id,{active:true})
    await beforeDeadline(armed.promise,'native close successor')
    await f.api.tabs.remove(b.id);assert.ok(f.tabs.get(d.id).active)
  }finally{release.resolve();f.api.sessions.getTabValue=get;f.api.tabs.update=update;await f.settle()}
})
test('default range close excludes every selected tab and respects the existing activation history',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://b.example/',active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://c.example/',active:false})
  const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://d.example/',active:false})
  await f.settle()
  for(const t of [c,b,d]){await f.api.tabs.update(t.id,{active:true});await f.settle()}
  await f.cmd(id,'closeTabs',{tabIds:[b.id,d.id]});await f.settle()
  assert.ok(f.tabs.get(c.id).active);assert.ok(f.tabs.has(a.id));assert.ok(!f.tabs.has(b.id)&&!f.tabs.has(d.id))
})
test('no observed previous tab falls back to adjacent sidebar rows, including root bookmarks',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://b.example/',active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://c.example/',active:false})
  await f.settle()
  f.tabs.get(b.id).lastAccessed=9999999999999
  // Only the startup tab has been active. Force shelf order to differ
  // from native strip order and verify the native close link follows it.
  await f.cmd(id,'saveTabs',{tabIds:[a.id,c.id]});await f.settle()
  let state=await f.state(id)
  const order=projectSidebarRows(state.tabs,state.root,{shelfVisible:true,expanded:state.workspace.expanded}).tabOrder
  assert.ok(order.includes(a.id)&&order.includes(b.id)&&order.includes(c.id))
  const expected=adjacentCloseTargets(order,[a.id]).get(a.id)
  assert.equal(expected,c.id)
  assert.notEqual(expected,adjacentCloseTargets(state.tabs.map(t=>t.id),[a.id]).get(a.id))
  assert.equal(f.tabs.get(a.id).successorTabId,expected)
  await f.api.tabs.remove(a.id);await f.settle();assert.ok(f.tabs.get(expected).active)
})
test('opt-in sibling policy handles closing siblings, range exclusion and restores explicit Firefox behavior',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  const make=(name,parent)=>f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://'+name+'.example/',openerTabId:parent?.id,active:false})
  const b=await make('b',a),c=await make('c',a),d=await make('d',a),other=await make('other')
  await f.settle();assert.equal((await f.state(id)).closeTabPolicy,'recent')
  await f.cmd(id,'closeTabPolicy',{policy:'siblings'});await f.settle()
  assert.equal(f.tabs.get(c.id).successorTabId,b.id);assert.equal(f.tabs.get(b.id).successorTabId,c.id)
  await f.api.tabs.update(c.id,{active:true});await f.api.tabs.remove(c.id);await f.settle();assert.ok(f.tabs.get(b.id).active)
  await f.cmd(id,'closeTab',{tabId:b.id});await f.settle();assert.ok(f.tabs.get(d.id).active)
  assert.equal(f.tabs.get(d.id).successorTabId,a.id)
  await f.cmd(id,'closeTabPolicy',{policy:'native'});await f.settle();assert.equal(f.tabs.get(d.id).successorTabId,-1);assert.equal((await f.state(id)).closeTabPolicy,'native')
  assert.ok(f.tabs.has(other.id))
})
test('closing the last live child returns to the pre-branch MRU, not its parent or a nearby root',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,parent=(await f.state(id)).tabs[0]
  const make=(name,opener)=>f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://'+name+'.example/',openerTabId:opener?.id,active:false})
  const origin=await make('origin'),b=await make('b',parent),c=await make('c',parent),d=await make('d',parent),neighbor=await make('neighbor')
  await f.settle();await f.cmd(id,'closeTabPolicy',{policy:'siblings'})
  await f.api.tabs.update(origin.id,{active:true});await f.api.tabs.update(c.id,{active:true});await f.settle()
  assert.equal(f.tabs.get(c.id).successorTabId,b.id)
  await f.api.tabs.remove(c.id);await f.settle();assert.ok(f.tabs.get(b.id).active)
  await f.cmd(id,'closeTab',{tabId:b.id});await f.settle();assert.ok(f.tabs.get(d.id).active)
  assert.equal(f.tabs.get(d.id).successorTabId,origin.id)
  await f.cmd(id,'closeCurrentTab',{tabId:d.id});await f.settle()
  assert.ok(f.tabs.get(origin.id).active&&f.tabs.has(parent.id)&&f.tabs.has(neighbor.id))
})
test('range close exhausts the child group and excludes the entire range from MRU',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,parent=(await f.state(id)).tabs[0]
  const make=(name,opener)=>f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://'+name+'.example/',openerTabId:opener?.id,active:false})
  const origin=await make('origin'),b=await make('b',parent),c=await make('c',parent),other=await make('other')
  await f.settle();await f.cmd(id,'closeTabPolicy',{policy:'siblings'})
  for(const t of [origin,b,c]){await f.api.tabs.update(t.id,{active:true});await f.settle()}
  await f.cmd(id,'closeTabs',{tabIds:[parent.id,b.id,c.id]});await f.settle()
  assert.ok(f.tabs.get(origin.id).active&&f.tabs.has(other.id))
  assert.ok(!f.tabs.has(parent.id)&&!f.tabs.has(b.id)&&!f.tabs.has(c.id))
})
test('pinned folder sibling succession skips closed and discarded bookmarks, then restores the outside MRU',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,origin=(await f.state(id)).tabs[0]
  const make=name=>f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://'+name+'.example/',active:false})
  const a=await make('a'),unloaded=await make('unloaded'),closed=await make('closed'),b=await make('b'),neighbor=await make('neighbor')
  await f.settle();await f.cmd(id,'groupTabs',{tabIds:[a.id,unloaded.id,closed.id,b.id],name:'Reading'});await f.settle()
  const folder=(await f.state(id)).root.children[0]
  await f.cmd(id,'expand',{bookmarkId:folder.id});await f.settle()
  await f.cmd(id,'closeTab',{tabId:closed.id});await f.settle()
  await f.cmd(id,'closeTabPolicy',{policy:'siblings'})
  for(const t of [origin,unloaded,b]){await f.api.tabs.update(t.id,{active:true});await f.settle()}
  await f.api.tabs.discard(unloaded.id);await f.settle()
  assert.equal(f.tabs.get(b.id).successorTabId,a.id)
  await f.api.tabs.remove(b.id);await f.settle();assert.ok(f.tabs.get(a.id).active)
  assert.equal(f.tabs.get(a.id).successorTabId,origin.id)
  await f.cmd(id,'closeTab',{tabId:a.id});await f.settle()
  const after=await f.state(id)
  assert.ok(f.tabs.get(origin.id).active&&f.tabs.get(unloaded.id).discarded&&f.tabs.has(neighbor.id))
  assert.equal(after.root.children[0].children.length,4)
  assert.equal(after.workspace.expanded.includes(folder.id),false)
})
test('the last pinned child still returns to MRU with the whole shelf hidden',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,origin=(await f.state(id)).tabs[0]
  const a=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://a.example/',active:false})
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://b.example/',active:false})
  const neighbor=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://neighbor.example/',active:false})
  await f.settle();await f.cmd(id,'groupTabs',{tabIds:[a.id,b.id],name:'Reading'});await f.settle()
  await f.cmd(id,'closeTabPolicy',{policy:'siblings'})
  for(const t of [origin,b,a]){await f.api.tabs.update(t.id,{active:true});await f.settle()}
  await f.cmd(id,'toggle');await f.settle()
  assert.equal((await f.state(id)).workspace.bookmarksVisible,false)
  assert.ok(f.tabs.get(b.id).discarded)
  assert.equal(f.tabs.get(a.id).successorTabId,origin.id)
  await f.api.tabs.remove(a.id);await f.settle()
  assert.ok(f.tabs.get(origin.id).active&&f.tabs.get(b.id).discarded&&f.tabs.has(neighbor.id))
})
test('last-child MRU successor is armed on activation even while unrelated session metadata is blocked',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,parent=(await f.state(id)).tabs[0]
  const child=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:parent.id,active:false})
  const origin=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://origin.example/',active:true})
  await f.settle();await f.cmd(id,'closeTabPolicy',{policy:'siblings'});await f.settle()
  assert.equal(f.tabs.get(child.id).successorTabId,parent.id)
  const known=new Set(f.tabs.keys()),get=f.api.sessions.getTabValue,update=f.api.tabs.update
  const started=deferred(),release=deferred(),armed=deferred()
  f.api.sessions.getTabValue=async(tid,key)=>{if(!known.has(tid)){started.resolve();await release.promise}return get(tid,key)}
  f.api.tabs.update=async(tid,change)=>{const result=await update(tid,change);if(tid===child.id&&change.successorTabId===origin.id)armed.resolve();return result}
  try{
    await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://pending.example/',active:false})
    await beforeDeadline(started.promise,'blocked session metadata')
    await f.api.tabs.update(child.id,{active:true})
    await beforeDeadline(armed.promise,'last child close successor')
    await f.api.tabs.remove(child.id);assert.ok(f.tabs.get(origin.id).active)
  }finally{release.resolve();f.api.sessions.getTabValue=get;f.api.tabs.update=update;await f.settle()}
})

test('native preferences command is windowless, profile-wide and restricted to the options page',async()=>{
  const f=mockBrowser(),controller=createWorkspaceController(f.api,{warn:()=>{}})
  await controller.start();await controller.idle()
  const listener=f.api.runtime.onMessage.handlers[0],sender={url:f.api.runtime.getURL('workspace/settings.html')}
  const settings=(action,arg={})=>listener({profileCommand:1,action,arg},sender)
  assert.equal(listener({profileCommand:1,action:'state'},{url:'https://example.org/'}),undefined)
  const defaults=await settings('state');assert.equal(defaults.closeTabPolicy,'recent');assert.equal(defaults.loadedBudget,150);assert.equal(defaults.workspaces.length,0)
  assert.equal(await settings('appearance',{fontSize:19,rowHeight:44,showHeader:false}),true)
  assert.equal(await settings('closeTabPolicy',{policy:'siblings'}),true)
  assert.equal(await settings('loadedBudget',{cap:75}),true)
  assert.equal(await settings('pauseAutomaticUnloading',{paused:true}),true)
  assert.equal(await settings('navigationSafeMode',{enabled:true}),true)
  assert.equal(await settings('autoBackupPolicy',{enabled:false}),true)
  const result=await settings('state')
  assert.equal(result.appearance.fontSize,19);assert.equal(result.appearance.rowHeight,44);assert.equal(result.appearance.showHeader,false)
  assert.equal(result.closeTabPolicy,'siblings');assert.equal(result.loadedBudget,75)
  assert.ok(result.automaticUnloadingPaused&&result.navigationSafeMode);assert.equal(result.autoBackup.enabled,false)
  assert.equal(f.storage[STORAGE_KEY].closeTabPolicy,'siblings')
  assert.match((await settings('loadedBudget',{cap:501})).error,/Invalid loaded-tab budget/)
  assert.match((await settings('deleteWorkspace',{})).error,/Unknown profile settings action/)
  assert.equal((await settings('state')).loadedBudget,75)
  const restarted=createWorkspaceController(f.api,{warn:()=>{}});await restarted.start()
  const persisted=await f.api.runtime.onMessage.handlers.at(-1)({profileCommand:1,action:'state'},sender)
  assert.equal(persisted.closeTabPolicy,'siblings');assert.equal(persisted.loadedBudget,75);assert.equal(persisted.autoBackup.enabled,false)
})
test('profile preferences notify every workspace and global domain rules retain container and destination scoping',async()=>{
  const f=await fixture(),a=f.first.id,b=f.addWindow({cookieStoreId:f.identity.cookieStoreId,url:'https://second.example/'}).id
  await f.settle();const ws=(await f.state(b)).workspace,messages=[],send=f.api.runtime.sendMessage
  f.api.runtime.sendMessage=async m=>{messages.push(m);return send(m)}
  const listener=f.api.runtime.onMessage.handlers[0],sender={url:f.api.runtime.getURL('workspace/settings.html')}
  const settings=(action,arg={})=>listener({profileCommand:1,action,arg},sender)
  await settings('appearance',{fontSize:19,rowHeight:44})
  await settings('closeTabPolicy',{policy:'siblings'})
  assert.equal((await f.state(a)).appearance.rowHeight,44);assert.equal((await f.state(b)).appearance.rowHeight,44)
  assert.equal((await f.state(a)).closeTabPolicy,'siblings');assert.equal((await f.state(b)).closeTabPolicy,'siblings')
  assert.ok(messages.some(m=>m.workspaceChanged&&m.windowId===a)&&messages.some(m=>m.workspaceChanged&&m.windowId===b)&&messages.some(m=>m.workspaceSettingsChanged))
  assert.equal(await settings('routeDomain',{workspaceId:ws.id,url:'https://docs.example/path'}),true)
  const state=await settings('state')
  assert.ok(state.workspaces.some(w=>w.id===ws.id))
  assert.deepEqual(state.domainRoutes,[{domain:'docs.example',containerId:ws.containerId,workspaceId:ws.id}])
  assert.equal(await settings('routeDomain',{workspaceId:ws.id,url:'https://docs.example',remove:true}),true)
  assert.deepEqual((await settings('state')).domainRoutes,[])
  await f.settle()
})

test('a loading tab activation response cannot block a later click or restore an older selection',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://loading.example/',active:false,status:'loading'})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://other.example/',active:false})
  await f.settle()
  const update=f.api.tabs.update,started=deferred(),release=deferred(),messages=[]
  const send=f.api.runtime.sendMessage
  f.api.runtime.sendMessage=async m=>{messages.push(m);return send(m)}
  f.api.tabs.update=async(tid,change)=>{
    const result=await update(tid,change)
    if(tid===b.id&&change.active){started.resolve();await release.promise}
    return result
  }
  const click=tabId=>f.api.runtime.onMessage.handlers[0]({workspaceCommand:1,windowId:id,workspaceAction:'activate',arg:{tabId}})
  const first=click(b.id)
  try{
    await beforeDeadline(started.promise,'first native activation')
    assert.ok(f.tabs.get(b.id).active)
    assert.ok(messages.some(m=>m.workspaceActiveTab&&m.tabId===b.id))
    assert.equal(await beforeDeadline(click(c.id),'switch away while first activation response is pending'),true)
    assert.ok(f.tabs.get(c.id).active)
    assert.ok(messages.some(m=>m.workspaceActiveTab&&m.tabId===c.id))
    assert.equal(f.tabs.get(b.id).status,'loading')
  }finally{release.resolve();f.api.tabs.update=update;await first;await f.settle()}
  assert.deepEqual(await first,{superseded:true});assert.ok(f.tabs.get(c.id).active)
})
test('explicit tab activation bypasses a blocked session write and validates live bookmark rows without stale activations',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  await f.cmd(id,'saveTab',{tabId:a.id});await f.settle()
  const bookmark=(await f.state(id)).root.children[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://other.example/',active:true})
  await f.settle()
  const set=f.api.sessions.setTabValue,started=deferred(),release=deferred()
  f.api.sessions.setTabValue=async(tid,key,value)=>{if(tid===b.id&&key==='arcbery.customTitle.v1'){started.resolve();await release.promise}return set(tid,key,value)}
  const pending=f.cmd(id,'renameTab',{tabId:b.id,title:'Slow session write'})
  try{
    await beforeDeadline(started.promise,'session write')
    assert.equal(await beforeDeadline(f.cmd(id,'activate',{tabId:a.id,bookmarkId:bookmark.id}),'activate live bookmark during write'),true)
    assert.ok(f.tabs.get(a.id).active)
    assert.equal(await beforeDeadline(f.cmd(id,'activate',{tabId:b.id}),'switch back during write'),true)
    assert.ok(f.tabs.get(b.id).active)
  }finally{release.resolve();await pending;f.api.sessions.setTabValue=set;await f.settle()}
})

test('repeated previous and next shortcuts continue through a loading tab before its activation response resolves',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://loading.example/',status:'loading',active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://last.example/',active:false})
  await f.settle()
  for(const [index,tid] of [a.id,b.id,c.id].entries())await f.api.tabs.move(tid,{windowId:id,index})
  await f.settle();await f.cmd(id,'activate',{tabId:c.id});await f.settle()
  const update=f.api.tabs.update,started=deferred(),release=deferred()
  f.api.tabs.update=async(tid,change)=>{
    const result=await update(tid,change)
    if(tid===b.id&&change.active){started.resolve();await release.promise}
    return result
  }
  try{
    // The first previous command reaches the loading tab but its API reply
    // remains gated. Neither direction may wait for the reply.
    await shortcutResult(f,'workspace_previous_visible_tab',await f.api.tabs.get(c.id))
    await beforeDeadline(started.promise,'loading tab activation')
    assert.ok(f.tabs.get(b.id).active)
    await shortcutResult(f,'workspace_previous_visible_tab',await f.api.tabs.get(b.id))
    assert.ok(f.tabs.get(a.id).active)
    await shortcutResult(f,'workspace_previous_visible_tab',await f.api.tabs.get(a.id))
    assert.ok(f.tabs.get(c.id).active)
    await shortcutResult(f,'workspace_next_visible_tab',await f.api.tabs.get(c.id))
    assert.ok(f.tabs.get(a.id).active)
    await shortcutResult(f,'workspace_next_visible_tab',await f.api.tabs.get(a.id))
    assert.ok(f.tabs.get(b.id).active)
    await shortcutResult(f,'workspace_next_visible_tab',await f.api.tabs.get(b.id))
    assert.ok(f.tabs.get(c.id).active)
    assert.equal(f.tabs.get(b.id).status,'loading')
  }finally{release.resolve();f.api.tabs.update=update;await f.settle()}
  assert.ok(f.tabs.get(c.id).active)
})
test('rapid queued backward steps preserve order and bypass a blocked session write',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://middle.example/',active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://last.example/',active:true})
  await f.settle()
  for(const [index,tid] of [a.id,b.id,c.id].entries())await f.api.tabs.move(tid,{windowId:id,index})
  await f.settle()
  const set=f.api.sessions.setTabValue,started=deferred(),release=deferred()
  f.api.sessions.setTabValue=async(tid,key,value)=>{
    if(tid===b.id&&key==='arcbery.customTitle.v1'){started.resolve();await release.promise}
    return set(tid,key,value)
  }
  const write=f.cmd(id,'renameTab',{tabId:b.id,title:'Slow write'})
  try{
    await beforeDeadline(started.promise,'session write')
    await beforeDeadline(Promise.all([f.cmd(id,'previousVisibleTab'),f.cmd(id,'previousVisibleTab')]),'two backward steps')
    assert.ok(f.tabs.get(a.id).active)
    await shortcutResult(f,'workspace_next_visible_tab',await f.api.tabs.get(a.id))
    assert.ok(f.tabs.get(b.id).active)
  }finally{release.resolve();await write;f.api.sessions.setTabValue=set;await f.settle()}
})

test('all ordinary actions use confirmed metadata while unrelated loading-tab reads are continuously blocked',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const slow=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://slow.example/',active:false})
  const target=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://target.example/',active:true})
  await f.settle();const get=f.api.sessions.getTabValue,started=deferred(),release=deferred();let reads=0
  f.api.sessions.getTabValue=async(tid,key)=>{
    if(tid===slow.id){reads++;started.resolve();await release.promise}
    return get(tid,key)
  }
  try{
    await f.api.tabs.update(slow.id,{status:'loading'})
    await beforeDeadline(started.promise,'loading observation')
    await f.api.tabs.update(target.id,{status:'loading'})
    const key=()=>f.api.tabs.get(target.id)
    await shortcutResult(f,'workspace_save_active_tab',await key())
    assert.ok(await get(target.id,TAB_KEY),'loading tab with resolved URL was saved')
    const saved=await beforeDeadline(f.state(id),'cached view while unrelated session reads are blocked')
    assert.ok(saved.tabs.find(t=>t.id===target.id).bookmarkId)
    await shortcutResult(f,'workspace_save_active_tab',await key())
    assert.equal(await get(target.id,TAB_KEY),undefined)
    const cmd=(action,arg)=>beforeDeadline(f.cmd(id,action,arg),action)
    await cmd('renameTab',{tabId:target.id,title:'Still loading'})
    await cmd('foldTab',{tabId:target.id})
    await cmd('folder',{name:'New folder'})
    const folder=(await cmd('state',{})).root.children.find(b=>b.title==='New folder')
    await cmd('expand',{bookmarkId:folder.id})
    await cmd('editBookmark',{bookmarkId:folder.id,title:'Renamed folder'})
    await cmd('protectTab',{tabId:target.id,protected:true})
    await cmd('muteTab',{tabId:target.id})
    await shortcutResult(f,'workspace_reload_selection',await key())
    await shortcutResult(f,'workspace_hard_reload_selection',await key())
    await cmd('undo');await cmd('redo')
    await shortcutResult(f,'workspace_toggle_bookmarks',await key())
    await shortcutResult(f,'workspace_new_tab',await key())
    await cmd('activate',{tabId:target.id})
    await shortcutResult(f,'workspace_previous_visible_tab',await key())
    await shortcutResult(f,'workspace_next_visible_tab',await f.api.tabs.get([...f.tabs.values()].find(x=>x.active&&x.windowId===id).id))
    await cmd('closeTab',{tabId:a.id})
    assert.ok(!f.tabs.has(a.id));assert.equal(f.tabs.get(slow.id).status,'loading')
    assert.ok(reads>=1)
  }finally{release.resolve();f.api.sessions.getTabValue=get;await f.settle()}
})
test('a newly created native root awaiting session metadata cannot hold the mutation writer',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  const known=new Set(f.tabs.keys()),get=f.api.sessions.getTabValue,started=deferred(),release=deferred()
  f.api.sessions.getTabValue=async(tid,key)=>{if(!known.has(tid)){started.resolve();await release.promise}return get(tid,key)}
  try{
    const slow=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://new-loading.example/',status:'loading',active:false})
    await beforeDeadline(started.promise,'new root session observation')
    await beforeDeadline(f.cmd(id,'folder',{name:'Unblocked'}),'folder while new root is unobserved')
    await beforeDeadline(f.cmd(id,'renameTab',{tabId:a.id,title:'Rename while loading'}),'rename while new root is unobserved')
    await beforeDeadline(f.cmd(id,'muteTab',{tabId:a.id}),'mute while new root is unobserved')
    await beforeDeadline(f.cmd(id,'protectTab',{tabId:a.id,protected:true}),'protect while new root is unobserved')
    await beforeDeadline(f.cmd(id,'activate',{tabId:slow.id}),'select new root')
    await beforeDeadline(f.cmd(id,'activate',{tabId:a.id}),'leave new root')
    await shortcutResult(f,'workspace_new_tab',await f.api.tabs.get(a.id))
    assert.ok(f.tabs.has(slow.id))
  }finally{release.resolve();f.api.sessions.getTabValue=get;await f.settle()}
})
test('a delayed native reload response cannot block another shortcut',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  const reload=f.api.tabs.reload,started=deferred(),release=deferred()
  f.api.tabs.reload=async(...args)=>{started.resolve();await release.promise;return reload(...args)}
  const pending=f.cmd(id,'selectedTabAction',{tabId:a.id,action:'reload'})
  try{
    await beforeDeadline(started.promise,'native reload response')
    await shortcutResult(f,'workspace_save_active_tab',await f.api.tabs.get(a.id))
    assert.ok(await f.api.sessions.getTabValue(a.id,TAB_KEY))
    await beforeDeadline(f.cmd(id,'newTab'),'new tab during delayed reload')
  }finally{release.resolve();await pending;f.api.tabs.reload=reload;await f.settle()}
})

test('loading event refreshes only the affected tab, not all session metadata in the workspace',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://loading.example/',active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://unrelated.example/',active:false})
  await f.settle()
  const get=f.api.sessions.getTabValue,reads=[]
  f.api.sessions.getTabValue=async(tid,key)=>{reads.push(tid);return get(tid,key)}
  try{
    await f.api.tabs.update(b.id,{status:'loading',title:'Loading'})
    await f.settle()
    assert.ok(reads.includes(b.id))
    assert.ok(!reads.includes(a.id)&&!reads.includes(c.id),'unrelated session metadata must not be reread')
    reads.length=0
    await f.cmd(id,'activate',{tabId:b.id})
    await f.settle()
    assert.equal(reads.length,0,'activation does not reread session metadata')
  }finally{f.api.sessions.getTabValue=get;await f.settle()}
})

function connectDisplayedOrder(f,id,workspaceId,tabIds){
  const onMessage={handlers:[],addListener(fn){this.handlers.push(fn)}},
    onDisconnect={handlers:[],addListener(fn){this.handlers.push(fn)}}
  const messages=[]
  const port={name:'arcbery-visible-navigation',sender:{url:f.api.runtime.getURL('sidebar.html')},onMessage,onDisconnect,postMessage:m=>messages.push(m)}
  f.api.runtime.onConnect.emit(port)
  const publish=(ids,pickerId=null)=>onMessage.handlers.forEach(fn=>fn({windowId:id,workspaceId,tabIds:ids,pickerId}))
  publish(tabIds)
  return {publish,messages,disconnect:()=>onDisconnect.handlers.forEach(fn=>fn())}
}
test('up and down follow the actual displayed folder and child-tab order during stale background projection',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,first=(await f.state(id)).tabs[0]
  await f.cmd(id,'folder',{name:'docsrc'});let s=await f.state(id)
  const folder=s.root.children.find(b=>b.title==='docsrc')
  await f.cmd(id,'saveTab',{tabId:first.id,parentId:folder.id})
  const second=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://second.example/',active:false})
  const third=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://third.example/',active:false})
  await f.settle()
  await f.cmd(id,'saveTab',{tabId:second.id,parentId:folder.id})
  await f.cmd(id,'saveTab',{tabId:third.id,parentId:folder.id})
  const child=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://nested.example/',openerTabId:third.id,active:false,autoDiscardable:false,status:'loading'})
  const ordinary=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://ordinary.example/',active:true})
  const last=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://last.example/',active:false})
  await f.settle();s=await f.state(id)
  if(!s.workspace.expanded.includes(folder.id))await f.cmd(id,'expand',{bookmarkId:folder.id})
  // Simulate the rendered layout still showing the expanded branch while
  // the controller has received a newer collapsed-tree state.
  const displayed=[first.id,second.id,third.id,child.id,ordinary.id,last.id]
  const connection=connectDisplayedOrder(f,id,s.workspace.id,displayed)
  await f.cmd(id,'expand',{bookmarkId:folder.id});await f.settle()
  s=await f.state(id)
  assert.ok(!projectSidebarRows(s.tabs,s.root,{shelfVisible:true,expanded:s.workspace.expanded}).tabOrder.includes(child.id))
  const active=()=>[...f.tabs.values()].find(tab=>tab.windowId===id&&tab.active)
  for(const expected of [child.id,third.id,second.id,first.id,last.id,ordinary.id]){
    await shortcutResult(f,'workspace_previous_visible_tab',await f.api.tabs.get(active().id))
    assert.equal(active().id,expected)
  }
  for(const expected of [last.id,first.id,second.id,third.id,child.id,ordinary.id]){
    await shortcutResult(f,'workspace_next_visible_tab',await f.api.tabs.get(active().id))
    assert.equal(active().id,expected)
  }
  // Closed rows and a different window cannot be activated via a stale order.
  await f.api.tabs.remove(child.id)
  await f.cmd(id,'previousVisibleTab');assert.equal(active().id,third.id)
  connection.disconnect()
  // The current projected order, not the disconnected sidebar's list, wins.
  s=await f.state(id)
  const order=projectSidebarRows(s.tabs,s.root,{shelfVisible:s.workspace.bookmarksVisible,expanded:s.workspace.expanded,peekFolders:new Map(s.peekFolders)}).tabOrder
  const expected=order[(order.indexOf(active().id)+order.length-1)%order.length]
  await f.cmd(id,'previousVisibleTab');assert.equal(active().id,expected)
  await f.settle()
})
test('rapid backward and forward navigation use confirmed activation rather than stale native query flags',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://middle.example/',openerTabId:a.id,status:'loading',active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://last.example/',active:true})
  await f.settle()
  const s=await f.state(id),connection=connectDisplayedOrder(f,id,s.workspace.id,[a.id,b.id,c.id])
  const query=f.api.tabs.query
  // Every query intentionally returns the initial active flag. Firefox's
  // native onActivated events still correctly identify each selected tab.
  f.api.tabs.query=async options=>(await query(options)).map(t=>({...t,active:t.id===c.id}))
  try{
    await f.cmd(id,'previousVisibleTab');assert.ok(f.tabs.get(b.id).active)
    await f.cmd(id,'previousVisibleTab');assert.ok(f.tabs.get(a.id).active)
    await f.cmd(id,'previousVisibleTab');assert.ok(f.tabs.get(c.id).active)
    await f.cmd(id,'nextVisibleTab');assert.ok(f.tabs.get(a.id).active)
    await f.cmd(id,'nextVisibleTab');assert.ok(f.tabs.get(b.id).active)
    await f.cmd(id,'nextVisibleTab');assert.ok(f.tabs.get(c.id).active)
  }finally{f.api.tabs.query=query;connection.disconnect();await f.settle()}
})
test('visible walker confirms a silent activation even while the native update reply is blocked',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://middle.example/',active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://last.example/',active:true})
  await f.settle()
  const connection=connectDisplayedOrder(f,id,(await f.state(id)).workspace.id,[a.id,b.id,c.id])
  const update=f.api.tabs.update,started=deferred(),release=deferred()
  f.api.tabs.update=async(tid,change)=>{
    if(tid===b.id&&change.active){
      // Firefox selected the tab, but neither the event nor the update reply
      // is delivered promptly. A targeted native read can still confirm it.
      for(const t of f.tabs.values())if(t.windowId===id)t.active=t.id===tid
      started.resolve();await release.promise;return clone(f.tabs.get(tid))
    }
    return update(tid,change)
  }
  try{
    await shortcutResult(f,'workspace_previous_visible_tab',await f.api.tabs.get(c.id))
    await beforeDeadline(started.promise,'silent activation')
    assert.ok(f.tabs.get(b.id).active)
    await shortcutResult(f,'workspace_previous_visible_tab',await f.api.tabs.get(b.id))
    assert.ok(f.tabs.get(a.id).active)
  }finally{release.resolve();f.api.tabs.update=update;connection.disconnect();await f.settle()}
})
test('visible walker advances beyond a row which Firefox refuses to activate',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://blocked.example/',active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://last.example/',active:true})
  await f.settle()
  const connection=connectDisplayedOrder(f,id,(await f.state(id)).workspace.id,[a.id,b.id,c.id])
  const update=f.api.tabs.update
  f.api.tabs.update=async(tid,change)=>{if(tid===b.id&&change.active)throw Error('Firefox refused tab activation');return update(tid,change)}
  try{
    await shortcutResult(f,'workspace_previous_visible_tab',await f.api.tabs.get(c.id))
    assert.ok(f.tabs.get(a.id).active)
    await shortcutResult(f,'workspace_next_visible_tab',await f.api.tabs.get(a.id))
    assert.ok(f.tabs.get(c.id).active)
  }finally{f.api.tabs.update=update;connection.disconnect();await f.settle()}
})
test('visible walker uses the published rows when a bulk native tab query is blocked',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://middle.example/',active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://last.example/',active:true})
  await f.settle()
  const connection=connectDisplayedOrder(f,id,(await f.state(id)).workspace.id,[a.id,b.id,c.id])
  const query=f.api.tabs.query,release=deferred()
  f.api.tabs.query=async options=>{if(options.windowId===id)await release.promise;return query(options)}
  try{
    await shortcutResult(f,'workspace_previous_visible_tab',await f.api.tabs.get(c.id))
    assert.ok(f.tabs.get(b.id).active)
    await shortcutResult(f,'workspace_previous_visible_tab',await f.api.tabs.get(b.id))
    assert.ok(f.tabs.get(a.id).active)
  }finally{release.resolve();f.api.tabs.query=query;connection.disconnect();await f.settle()}
})
test('visible walker does not mistake a false activation acknowledgement for a successful step',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://stalled.example/',active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://last.example/',active:true})
  await f.settle()
  const connection=connectDisplayedOrder(f,id,(await f.state(id)).workspace.id,[a.id,b.id,c.id])
  const update=f.api.tabs.update
  f.api.tabs.update=async(tid,change)=>tid===b.id&&change.active?{...clone(f.tabs.get(tid)),active:true}:update(tid,change)
  try{
    await shortcutResult(f,'workspace_previous_visible_tab',await f.api.tabs.get(c.id))
    assert.ok(f.tabs.get(a.id).active)
  }finally{f.api.tabs.update=update;connection.disconnect();await f.settle()}
})
test('visible walker skips a blocked native tab lookup without dispatching a late activation',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://pending.example/',active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://last.example/',active:true})
  await f.settle()
  const connection=connectDisplayedOrder(f,id,(await f.state(id)).workspace.id,[a.id,b.id,c.id])
  const get=f.api.tabs.get,update=f.api.tabs.update,release=deferred();let bActivations=0
  f.api.tabs.get=async tid=>{if(tid===b.id)await release.promise;return get(tid)}
  f.api.tabs.update=async(tid,change)=>{if(tid===b.id&&change.active)bActivations++;return update(tid,change)}
  try{
    await shortcutResult(f,'workspace_previous_visible_tab',await f.api.tabs.get(c.id))
    assert.ok(f.tabs.get(a.id).active)
  }finally{release.resolve();f.api.tabs.get=get;connection.disconnect();await f.settle();f.api.tabs.update=update}
  assert.equal(bActivations,0);assert.ok(f.tabs.get(a.id).active)
})
test('visible walker can recover an externally changed active row without a native activation event',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://middle.example/',active:true})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://last.example/',active:false})
  await f.settle()
  const connection=connectDisplayedOrder(f,id,(await f.state(id)).workspace.id,[a.id,b.id,c.id])
  // Native active state changed outside Arcbery without an onActivated
  // event. Recover it even without a keypress tab hint.
  for(const tab of f.tabs.values())if(tab.windowId===id)tab.active=tab.id===c.id
  try{await f.cmd(id,'previousVisibleTab');assert.ok(f.tabs.get(b.id).active)}
  finally{connection.disconnect();await f.settle()}
})
test('visible walker can leave a collapsed tree peek missing from the published order while bulk queries stall',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,parent=(await f.state(id)).tabs[0]
  const child=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:parent.id,active:true})
  const other=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://other.example/',active:false})
  await f.settle();await f.cmd(id,'foldTab',{tabId:parent.id});await f.settle()
  const connection=connectDisplayedOrder(f,id,(await f.state(id)).workspace.id,[other.id,parent.id])
  const query=f.api.tabs.query,release=deferred()
  f.api.tabs.query=async options=>{if(options.windowId===id)await release.promise;return query(options)}
  try{
    await shortcutResult(f,'workspace_previous_visible_tab',await f.api.tabs.get(child.id))
    assert.ok(f.tabs.get(parent.id).active)
  }finally{release.resolve();f.api.tabs.query=query;connection.disconnect();await f.settle()}
})
test('an explicit tab switch supersedes a blocked navigation order read without blocking the new sequence',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://middle.example/',active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://last.example/',active:true})
  await f.settle()
  const ws=(await f.state(id)).workspace,query=f.api.tabs.query,started=deferred(),release=deferred()
  f.api.tabs.query=async options=>{if(options.windowId===id){started.resolve();await release.promise}return query(options)}
  let settled=false
  const old=f.cmd(id,'previousVisibleTab').finally(()=>{settled=true})
  let connection
  try{
    await beforeDeadline(started.promise,'blocked navigation order')
    await f.cmd(id,'activate',{tabId:b.id})
    connection=connectDisplayedOrder(f,id,ws.id,[a.id,b.id,c.id])
    await shortcutResult(f,'workspace_previous_visible_tab',await f.api.tabs.get(b.id))
    assert.ok(f.tabs.get(a.id).active)
    assert.equal(settled,false,'the new navigation waited for the cancelled sequence')
  }finally{release.resolve();await old;f.api.tabs.query=query;connection?.disconnect();await f.settle()}
  assert.ok(f.tabs.get(a.id).active)
})
test('navigation diagnostics distinguish delivered shortcut, chosen nested row, and native activation',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://private.example/SECRET',openerTabId:a.id,active:true})
  await f.settle();const s=await f.state(id),connection=connectDisplayedOrder(f,id,s.workspace.id,[a.id,b.id])
  await f.cmd(id,'navigationTraceStart')
  await shortcutResult(f,'workspace_previous_visible_tab',await f.api.tabs.get(b.id))
  const report=await f.cmd(id,'navigationDiagnostics'),events=JSON.parse(report.text).events
  assert.ok(events.some(e=>e.event==='walker-key'&&e.direction===-1))
  assert.ok(events.some(e=>e.event==='walker-target'&&e.source==='sidebar'&&e.row===1&&e.count===2))
  assert.ok(events.some(e=>e.event==='walker-confirmed'))
  assert.ok(!report.text.includes('private.example')&&!report.text.includes('SECRET'))
  connection.disconnect();await f.cmd(id,'navigationTraceStop');await f.settle()
})

test('new default pinned titles follow the saved page and survive unload, close, restart and portable backup',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  await f.cmd(id,'saveTab',{tabId:a.id});await f.settle()
  let s=await f.state(id),bookmarkId=s.tabs.find(t=>t.id===a.id).bookmarkId,original=f.nodes.get(bookmarkId).title
  assert.equal(s.bookmarkPageTitles[bookmarkId],original)
  await f.api.tabs.update(a.id,{title:'Renamed conversation',status:'complete'});await f.settle()
  assert.equal((await f.state(id)).bookmarkPageTitles[bookmarkId],'Renamed conversation')
  assert.equal(f.nodes.get(bookmarkId).title,original)
  await f.api.tabs.update(a.id,{title:'Loading...',status:'loading'});await f.settle()
  assert.equal((await f.state(id)).bookmarkPageTitles[bookmarkId],'Renamed conversation')
  await f.api.tabs.update(a.id,{url:'https://different.example/',title:'Different page',status:'complete'});await f.settle()
  assert.equal((await f.state(id)).bookmarkPageTitles[bookmarkId],'Renamed conversation')
  await f.api.tabs.update(a.id,{url:a.url,title:'Latest conversation',status:'complete'});await f.settle()
  await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://other.example/',active:true});await f.settle()
  await f.api.tabs.discard(a.id);await f.settle()
  assert.equal((await f.state(id)).bookmarkPageTitles[bookmarkId],'Latest conversation')
  await f.cmd(id,'closeTab',{tabId:a.id});await f.settle()
  assert.equal((await f.state(id)).bookmarkPageTitles[bookmarkId],'Latest conversation')
  const exported=JSON.parse((await f.cmd(id,'exportBackup')).text)
  assert.equal(exported.version,1)
  const originalWs=exported.workspaces.find(w=>w.id===s.workspace.id)
  assert.equal(originalWs.bookmarkPageTitles[bookmarkId],'Latest conversation')
  assert.equal(originalWs.root.children.find(n=>n.id===bookmarkId).title,original)
  await f.cmd(id,'importBackup',{text:JSON.stringify(exported)});await f.settle()
  const registry=f.storage[STORAGE_KEY],imported=Object.values(registry.workspaces).find(w=>w.id!==s.workspace.id&&w.name.startsWith(s.workspace.name))
  const importedBookmark=(await f.api.bookmarks.getChildren(imported.folderId)).find(n=>n.url===a.url)
  assert.equal(registry.autoBookmarkTitles[importedBookmark.id].title,'Latest conversation')
  assert.equal(importedBookmark.title,original)
  const restarted=createWorkspaceController(f.api,{warn:e=>f.errors.push(e)});await restarted.start();await restarted.idle()
  assert.equal((await restarted.command(id,'state')).bookmarkPageTitles[bookmarkId],'Latest conversation')
})
test('manual bookmark overrides remain fixed, legacy titles require opt-in, and undo restores follow mode',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  await f.cmd(id,'saveTab',{tabId:a.id});await f.settle()
  let s=await f.state(id),bid=s.tabs.find(t=>t.id===a.id).bookmarkId
  await f.api.tabs.update(a.id,{title:'Live title'});await f.settle()
  await f.cmd(id,'editBookmark',{bookmarkId:bid,title:'Manual name'});await f.settle()
  await f.api.tabs.update(a.id,{title:'New live title'});await f.settle()
  s=await f.state(id);assert.equal(s.bookmarkPageTitles[bid],undefined);assert.equal(f.nodes.get(bid).title,'Manual name')
  await f.cmd(id,'undo');await f.settle();assert.equal((await f.state(id)).bookmarkPageTitles[bid],'New live title')
  await f.cmd(id,'redo');await f.settle();assert.equal((await f.state(id)).bookmarkPageTitles[bid],undefined)
  await f.cmd(id,'editBookmark',{bookmarkId:bid,followTitle:true});await f.settle()
  assert.equal((await f.state(id)).bookmarkPageTitles[bid],'New live title')
  await f.api.bookmarks.update(bid,{title:'Native manual edit'});await f.settle()
  await f.api.tabs.update(a.id,{title:'Do not overwrite'});await f.settle()
  assert.equal((await f.state(id)).bookmarkPageTitles[bid],undefined)
  assert.equal(f.nodes.get(bid).title,'Native manual edit')
  const other=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://custom.example/',active:false});await f.settle()
  await f.cmd(id,'renameTab',{tabId:other.id,title:'Custom before pin'});await f.cmd(id,'saveTab',{tabId:other.id});await f.settle()
  s=await f.state(id);const custom=s.tabs.find(t=>t.id===other.id).bookmarkId
  await f.api.tabs.update(other.id,{title:'Web changed'});await f.settle()
  assert.equal((await f.state(id)).bookmarkPageTitles[custom],undefined)
  assert.equal(f.nodes.get(custom).title,'Custom before pin')
  await f.cmd(id,'editBookmark',{bookmarkId:custom,followTitle:true});await f.settle()
  assert.equal((await f.state(id)).bookmarkPageTitles[custom],'Web changed')
  await f.cmd(id,'editBookmark',{bookmarkId:custom,title:'Fixed again'});await f.settle()
  assert.equal((await f.state(id)).bookmarkPageTitles[custom],undefined)
  const legacy=await f.api.bookmarks.create({parentId:s.root.id,url:'https://legacy.example/',title:'Legacy name'});await f.settle()
  await f.cmd(id,'openBookmark',{bookmarkId:legacy.id});await f.settle()
  const attached=(await f.state(id)).tabs.find(t=>t.bookmarkId===legacy.id)
  await f.api.tabs.update(attached.id,{title:'New legacy page title'});await f.settle()
  assert.equal((await f.state(id)).bookmarkPageTitles[legacy.id],undefined)
  await f.cmd(id,'editBookmark',{bookmarkId:legacy.id,followTitle:true});await f.settle()
  assert.equal((await f.state(id)).bookmarkPageTitles[legacy.id],'New legacy page title')
})
test('automatic page-title changes do not invalidate undo or redo of the original pin',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:a.id});await f.settle();const bid=(await f.state(id)).tabs[0].bookmarkId
  await f.api.tabs.update(a.id,{title:'A changed title'});await f.settle()
  await f.cmd(id,'undo');await f.settle();assert.equal((await f.state(id)).root.children.length,0)
  await f.cmd(id,'redo');await f.settle()
  assert.equal((await f.state(id)).tabs[0].bookmarkId,bid)
  assert.equal((await f.state(id)).bookmarkPageTitles[bid],'A changed title')
})

test('open-workspace launcher restores minimized target, retries a missed focus, and refocuses after close',async()=>{
  const f=await fixture(),id=f.first.id,target=await f.state(id),fresh=f.addWindow();await f.settle()
  f.wins.get(id).state='minimized'
  const update=f.api.windows.update,remove=f.api.windows.remove,calls=[]
  let missed=false
  f.api.windows.update=async(wid,change)=>{
    calls.push([wid,{...change}])
    if(wid===id&&change.focused&&!missed){missed=true;return clone(f.wins.get(id))}
    return update(wid,change)
  }
  f.api.windows.remove=async wid=>{
    assert.equal(f.wins.get(id).focused,true,'must focus target before closing launcher')
    await remove(wid)
    // Simulate native close stealing focus.
    f.wins.get(id).focused=false
  }
  await f.cmd(fresh.id,'restore',{workspaceId:target.workspace.id});await f.settle()
  assert.equal(f.wins.has(fresh.id),false)
  assert.equal(f.wins.get(id).focused,true)
  assert.equal(f.wins.get(id).state,'normal')
  assert.ok(calls.some(([wid,change])=>wid===id&&change.state==='normal'))
  assert.equal(calls.filter(([wid,change])=>wid===id&&change.focused).length,3)
})
test('failed native focus leaves launcher open and reports error instead of closing it',async()=>{
  const f=await fixture(),id=f.first.id,target=await f.state(id),fresh=f.addWindow();await f.settle()
  const update=f.api.windows.update
  f.api.windows.update=async(wid,change)=>wid===id&&change.focused?clone(f.wins.get(id)):update(wid,change)
  await assert.rejects(f.cmd(fresh.id,'restore',{workspaceId:target.workspace.id}),/did not focus/)
  f.errors.length=0;assert.ok(f.wins.has(fresh.id));assert.ok(f.wins.get(fresh.id).focused)
  await f.settle()
})
test('launcher focuses the existing workspace before waiting for an empty-window session check',async()=>{
  const f=await fixture(),id=f.first.id,target=await f.state(id),fresh=f.addWindow();await f.settle()
  const query=f.api.tabs.query,started=deferred(),release=deferred()
  let block=true
  f.api.tabs.query=async options=>{
    if(block&&options.windowId===fresh.id){started.resolve();await release.promise}
    return query(options)
  }
  const pending=f.cmd(fresh.id,'restore',{workspaceId:target.workspace.id})
  try{await beforeDeadline(started.promise,'empty launcher query');assert.ok(f.wins.get(id).focused);assert.ok(f.wins.has(fresh.id))}
  finally{block=false;release.resolve();await pending;f.api.tabs.query=query;await f.settle()}
  assert.ok(!f.wins.has(fresh.id))
})
test('explicit unload keeps ordinary and saved native tabs and respects protected/loading exclusions',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:a.id})
  const child=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:a.id,active:false})
  const protectedTab=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://protected.example/',autoDiscardable:false,active:false})
  const slow=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://loading.example/',status:'loading',active:false})
  await f.settle()
  const before=await f.state(id),bookmarkId=before.tabs.find(t=>t.id===a.id).bookmarkId
  const result=await f.cmd(id,'selectedTabAction',{workspaceId:before.workspace.id,tabIds:[a.id,child.id,protectedTab.id,slow.id],action:'unload'})
  await f.settle();const after=await f.state(id)
  assert.equal(result.unloaded,2);assert.equal(result.remaining,2)
  assert.equal(result.reasons.protected,1);assert.equal(result.reasons.loading,1)
  assert.ok(f.tabs.get(a.id).discarded&&f.tabs.get(child.id).discarded)
  assert.equal(after.tabs.find(t=>t.id===child.id).parentId,a.id)
  assert.equal(after.tabs.find(t=>t.id===a.id).bookmarkId,bookmarkId)
  assert.equal(after.tabs.length,before.tabs.length+1) // active target: blank fallback
  assert.equal((await f.cmd(id,'selectedTabAction',{tabIds:[child.id],action:'unload'})).alreadyUnloaded,1)
})
test('Shift selection anchors from the active saved page even when the endpoint is unopened',()=>{
  const tabs=[{id:1,bookmarkId:'a',active:true},{id:2,bookmarkId:'b',discarded:true},{id:3}]
  const root={id:'root',children:[{id:'a',url:'https://a.example/'},{id:'b',url:'https://b.example/'},{id:'folder',children:[{id:'c',url:'https://c.example/'}]}]}
  const order=['t:1','t:2','b:folder','b:c','t:3']
  for(const endpoint of ['t:2','b:c']){
    const range=sidebarSelectionRange(tabs,root,order,null,endpoint)
    assert.equal(range.anchor,'t:1');assert.equal(range.keys[0],'t:1');assert.equal(range.keys.at(-1),endpoint)
  }
  const range=sidebarSelectionRange(tabs,root,order,null,'b:c')
  assert.deepEqual(bookmarkToggleSelection(tabs,root,range.keys,order),{bookmarkIds:['a','b','c']})
  assert.deepEqual(sidebarSelectionRange(tabs,root,order,null,'b:folder'),{anchor:'b:folder',keys:['b:folder']})
  assert.deepEqual(sidebarSelectionRange(tabs,root,order,'b:c','t:1').keys,range.keys)
  assert.deepEqual(bookmarkToggleSelection(tabs,root,['t:3','b:folder'],order),{tabIds:[3]})
  assert.deepEqual(bookmarkToggleSelection(tabs,root,['b:folder'],order),{tabIds:[]})
})
test('bookmark toggle resolves selections through attach/detach, hidden rows, and duplicate URLs',()=>{
  const url='https://duplicate.example/'
  const root={id:'root',children:['a','b','c','d'].map(id=>({id,url}))}
  const before=[{id:1,bookmarkId:'a',active:true},{id:2,bookmarkId:'b',discarded:true},{id:5}]
  const after=[{id:1,bookmarkId:'a',active:true},{id:3,bookmarkId:'c',discarded:true},{id:5}]
  const previous=new Map([['t:1','a'],['t:2','b']])
  const oldOrder=['t:1','t:2','b:c','b:d','t:5'],selected=['t:1','t:2','b:c','t:5']
  const resolve=selectionRowKeyResolver(after,previous)
  assert.deepEqual(selected.map(resolve),['t:1','b:b','t:3','t:5'])
  // The old visible order does not yet contain the changed keys.
  assert.deepEqual(bookmarkToggleSelection(after,root,selected.map(resolve),oldOrder),{bookmarkIds:['a','b','c']})
  // The closed selection remains valid even if its parent folder is folded.
  assert.deepEqual(bookmarkToggleSelection(after,root,['b:b','b:d'],['t:1','t:5']),{bookmarkIds:['b','d']})
  // No unrelated active tab or duplicate URL may be substituted.
  assert.deepEqual(bookmarkToggleSelection(before,root,['b:missing'],oldOrder),{tabIds:[]})
  assert.equal(bookmarkSelectionClaimApplies(1,1,after),true)
  assert.equal(bookmarkSelectionClaimApplies(1,3,after),false)
  assert.equal(bookmarkSelectionClaimApplies(1,1,after.map(t=>({...t,active:t.id===3}))),false)
  assert.equal(bookmarkSelectionClaimApplies(null,1,after),false)
})
test('Cmd+D unpins an entirely unopened selection without creating tabs or removing URL duplicates',async()=>{
  const f=await fixture(),id=f.first.id,s=await f.state(id),active=s.tabs[0],url='https://same.example/'
  const b=f.seedLegacyBookmark({parentId:s.root.id,title:'One',url})
  const c=f.seedLegacyBookmark({parentId:s.root.id,title:'Two',url})
  const keep=f.seedLegacyBookmark({parentId:s.root.id,title:'Keep duplicate',url})
  await f.settle()
  const create=f.api.tabs.create,send=f.api.runtime.sendMessage
  let creates=0;f.api.tabs.create=async opts=>{creates++;return create(opts)}
  f.api.runtime.sendMessage=async m=>m.workspaceBookmarkShortcut?{workspaceId:s.workspace.id,bookmarkIds:[b.id,c.id],selectionKey:'closed-range'}:send(m)
  await shortcutResult(f,'workspace_save_active_tab',await f.api.tabs.get(active.id));await f.settle()
  let after=await f.state(id)
  assert.equal(creates,0);assert.equal(after.tabs.length,1);assert.equal(after.tabs[0].id,active.id)
  assert.deepEqual(after.root.children.map(n=>n.id),[keep.id])
  await f.cmd(id,'undo');await f.settle();after=await f.state(id)
  assert.deepEqual(after.root.children.map(n=>n.id),[b.id,c.id,keep.id])
})
test('Cmd+D detaches saved pages across native Firefox pin partitions without moving across them',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:a.id})
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,pinned:true,index:0,url:'https://native-pinned.example/',active:false})
  await f.settle();await f.cmd(id,'saveTab',{tabId:b.id});await f.api.tabs.discard(b.id);await f.settle()
  const s=await f.state(id),ids=s.tabs.map(t=>t.bookmarkId)
  await f.cmd(id,'unpinSelection',{workspaceId:s.workspace.id,bookmarkIds:ids});await f.settle()
  const after=await f.state(id)
  assert.equal(after.root.children.length,0);assert.deepEqual(after.tabs.map(t=>[t.id,t.pinned,t.bookmarkId]),[[b.id,true,null],[a.id,false,null]])
  assert.ok(f.tabs.get(b.id).discarded);assert.ok(f.tabs.get(a.id).active)
  await f.cmd(id,'undo');await f.settle();assert.equal((await f.state(id)).root.children.length,2)
})
test('Cmd+D unpins selected attached and unopened saved pages as one undoable operation',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:a.id})
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://second.example/',active:false})
  await f.settle();await f.cmd(id,'saveTab',{tabId:b.id})
  let s=await f.state(id);const folder=await f.api.bookmarks.create({parentId:s.root.id,title:'Closed entries'})
  const closed=f.seedLegacyBookmark({parentId:folder.id,title:'Privileged saved page',url:'about:config'})
  const other=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://ordinary.example/',active:true})
  await f.settle();await f.api.tabs.discard(b.id);await f.settle();s=await f.state(id)
  const ids=[s.tabs.find(t=>t.id===a.id).bookmarkId,s.tabs.find(t=>t.id===b.id).bookmarkId,closed.id]
  const create=f.api.tabs.create,send=f.api.runtime.sendMessage,creates=[]
  f.api.tabs.create=async options=>{creates.push(options);return create(options)}
  f.api.runtime.sendMessage=async message=>message.workspaceBookmarkShortcut?{workspaceId:s.workspace.id,bookmarkIds:ids,selectionKey:'range'}:send(message)
  await shortcutResult(f,'workspace_save_active_tab',await f.api.tabs.get(other.id));await f.settle()
  let after=await f.state(id)
  assert.equal(creates.length,0)
  assert.equal(after.tabs.length,s.tabs.length)
  assert.ok(after.tabs.every(t=>!t.bookmarkId));assert.ok(f.tabs.get(b.id).discarded)
  assert.ok(f.tabs.get(other.id).active)
  assert.equal(after.root.children.find(n=>n.id===folder.id).children.length,0)
  await f.cmd(id,'undo');await f.settle();after=await f.state(id)
  assert.equal(after.tabs.find(t=>t.id===a.id).bookmarkId,ids[0])
  assert.equal(after.tabs.find(t=>t.id===b.id).bookmarkId,ids[1])
  assert.equal(after.root.children.find(n=>n.id===folder.id).children[0].id,closed.id)
  await f.cmd(id,'redo');await f.settle();after=await f.state(id)
  assert.ok(after.tabs.every(t=>!t.bookmarkId));assert.equal(creates.length,0)
  assert.equal(after.root.children.find(n=>n.id===folder.id).children.length,0)
})
test('Cmd+D pins an explicit ordinary range without a wrapper folder, preserving native tabs and undo',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,other=(await f.state(id)).tabs[0]
  const a=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://first.example/',active:false})
  const child=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:a.id,active:false})
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://second.example/',active:false})
  await f.settle();const before=await f.state(id),tabIds=[a.id,child.id,b.id],send=f.api.runtime.sendMessage
  const target={workspaceId:before.workspace.id,tabIds,expectedTree:bookmarkSaveIntent(before.tabs,before.root,{tabIds}),selectionKey:'range'}
  f.api.runtime.sendMessage=async message=>message.workspaceBookmarkShortcut?target:send(message)
  await shortcutResult(f,'workspace_save_active_tab',await f.api.tabs.get(other.id));await f.settle()
  let after=await f.state(id)
  assert.equal(after.tabs.length,before.tabs.length)
  assert.ok(after.tabs.find(t=>t.id===other.id).active)
  assert.equal(after.tabs.find(t=>t.id===other.id).bookmarkId,null)
  assert.ok(tabIds.every(tid=>after.tabs.find(t=>t.id===tid).bookmarkId))
  assert.equal(after.tabs.find(t=>t.id===child.id).parentId,a.id)
  assert.equal(after.root.children.length,2)
  assert.equal(after.root.children.find(n=>n.url===b.url).url,b.url)
  assert.deepEqual(after.root.children.find(n=>n.children).children.map(n=>n.url),[a.url,child.url])
  await f.cmd(id,'undo');await f.settle();after=await f.state(id)
  assert.equal(after.root.children.length,0);assert.ok(after.tabs.every(t=>!t.bookmarkId))
  await f.cmd(id,'redo');await f.settle();after=await f.state(id)
  assert.ok(tabIds.every(tid=>after.tabs.find(t=>t.id===tid).bookmarkId))
})
test('range pin rejects stale workspace and changed selection before writing bookmarks',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://second.example/',active:false})
  await f.settle();const s=await f.state(id),tabIds=[a.id,b.id],expectedTree=bookmarkSaveIntent(s.tabs,s.root,{tabIds})
  await assert.rejects(f.cmd(id,'pinSelection',{workspaceId:'stale',tabIds,expectedTree}),/selected workspace changed/);f.errors.length=0
  await f.cmd(id,'saveTab',{tabId:b.id});await f.settle()
  await assert.rejects(f.cmd(id,'pinSelection',{workspaceId:s.workspace.id,tabIds,expectedTree}),/tab tree changed/);f.errors.length=0
  const after=await f.state(id);assert.equal(after.root.children.length,1);assert.equal(after.tabs.find(t=>t.id===a.id).bookmarkId,null)
  await f.settle()
})
test('range unpin refuses stale and folder IDs before changing any bookmarks',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:a.id});await f.cmd(id,'folder',{name:'Keep folder'});await f.settle()
  const s=await f.state(id),bid=s.tabs[0].bookmarkId,folder=s.root.children.find(n=>!n.url)
  for(const ids of [[bid,'missing'],[bid,folder.id]]){
    await assert.rejects(f.cmd(id,'unpinSelection',{workspaceId:s.workspace.id,bookmarkIds:ids}),/Folders stay in bookmarks/)
    f.errors.length=0;assert.equal((await f.state(id)).tabs[0].bookmarkId,bid)
  }
  await assert.rejects(f.cmd(id,'unpinSelection',{workspaceId:'stale',bookmarkIds:[bid]}),/selected workspace changed/)
  f.errors.length=0;await f.settle()
})
test('failed range unpin rolls back earlier attached entries and retains all native tabs',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:a.id})
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://second.example/',active:false});await f.settle()
  await f.cmd(id,'saveTab',{tabId:b.id});await f.settle()
  const s=await f.state(id),ids=s.root.children.map(n=>n.id),move=f.api.bookmarks.move
  let count=0
  f.api.bookmarks.move=async(bid,options)=>{if(ids.includes(bid)&&++count===2)throw Error('Injected second bookmark move failure');return move(bid,options)}
  await assert.rejects(f.cmd(id,'unpinSelection',{workspaceId:s.workspace.id,bookmarkIds:ids}),/second bookmark move failure/)
  f.errors.length=0;f.api.bookmarks.move=move;await f.settle()
  const after=await f.state(id);assert.deepEqual(after.root.children.map(n=>n.id),ids)
  assert.equal(after.tabs.find(t=>t.id===a.id).bookmarkId,s.tabs.find(t=>t.id===a.id).bookmarkId)
  assert.equal(after.tabs.find(t=>t.id===b.id).bookmarkId,s.tabs.find(t=>t.id===b.id).bookmarkId)
  assert.equal(after.transactions.length,0)
})

test('explicit single ordinary bookmark shortcut targets the selected tab and rejects stale workspace IDs',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://selected.example/',active:false})
  await f.settle();const s=await f.state(id),send=f.api.runtime.sendMessage
  f.api.runtime.sendMessage=async m=>m.workspaceBookmarkShortcut?{workspaceId:s.workspace.id,tabId:b.id}:send(m)
  await shortcutResult(f,'workspace_save_active_tab',await f.api.tabs.get(a.id));await f.settle()
  const after=await f.state(id)
  assert.equal(after.tabs.find(t=>t.id===a.id).bookmarkId,null)
  assert.ok(after.tabs.find(t=>t.id===b.id).bookmarkId)
  await assert.rejects(f.cmd(id,'saveActiveTab',{workspaceId:'stale',tabId:a.id}),/selected workspace changed/)
  f.errors.length=0;await f.settle()
  assert.equal((await f.state(id)).tabs.find(t=>t.id===a.id).bookmarkId,null)
})

test('close workspace shortcut uses the existing saved-workspace close action, independent of sidebar selection',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'rename',{name:'Project'})
  await f.cmd(id,'saveTab',{tabId:a.id})
  const child=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:a.id,active:false})
  await f.settle()
  const before=await f.state(id),active=await f.api.tabs.get(a.id)
  const other=f.addWindow({cookieStoreId:cid,url:'https://other.example/'})
  await f.settle()
  let queries=0,opened=0
  const send=f.api.runtime.sendMessage
  f.api.runtime.sendMessage=async m=>{if(m.workspaceCloseShortcut||m.workspaceBookmarkShortcut||m.workspaceTabActionShortcut){queries++;return {ignore:true}}return send(m)}
  f.api.sidebarAction.open=async()=>{opened++}
  f.api.commands.onCommand.emit('workspace_close_workspace',active);await f.settle()
  assert.equal(queries,0);assert.equal(opened,0)
  assert.equal(f.wins.has(id),false);assert.equal(f.wins.has(other.id),true)
  const saved=f.storage[STORAGE_KEY].workspaces[before.workspace.id]
  assert.equal(saved.status,'closed');assert.equal(saved.folderId,before.root.id)
  assert.equal(saved.snapshot.length,2)
  assert.equal(saved.snapshot.find(t=>t.id===child.id).parentId,a.id)
  assert.equal(saved.snapshot.find(t=>t.id===a.id).bookmarkId,before.root.children[0].id)
  const fresh=f.addWindow();await f.settle()
  await f.cmd(fresh.id,'restore',{workspaceId:before.workspace.id});await f.settle()
  const restored=await f.state(fresh.id)
  assert.equal(restored.workspace.id,before.workspace.id)
  assert.equal(restored.root.id,before.root.id)
  assert.equal(restored.tabs.find(t=>t.url===child.url).parentId,restored.tabs.find(t=>t.url===a.url).id)
})
test('close workspace shortcut ignores private windows and falls back to focused normal window without a keypress tab',async()=>{
  const f=await fixture(),id=f.first.id
  const privateWin=f.addWindow({incognito:true,url:'https://private.example/'})
  await f.settle()
  const privateTab=(await f.api.tabs.query({windowId:privateWin.id}))[0]
  f.api.commands.onCommand.emit('workspace_close_workspace',{...privateTab,incognito:true})
  f.api.commands.onCommand.emit('workspace_close_workspace')
  await f.settle()
  assert.ok(f.wins.has(id)&&f.wins.has(privateWin.id))
  await f.api.windows.update(id,{focused:true})
  f.api.commands.onCommand.emit('workspace_close_workspace');await f.settle()
  assert.equal(f.wins.has(id),false)
  assert.equal(f.wins.has(privateWin.id),true)
})

const linkMenuRoot='arcbery-open-link-workspace'
const linkMenuItems=f=>[...f.menuItems.values()].filter(m=>m.parentId===linkMenuRoot)
async function showLinkMenu(f,source,info={contexts:['link'],menuIds:[]}){
  f.api.menus.onShown.emit(info,source);await f.settle()
  return linkMenuItems(f)
}
async function selectLinkWorkspace(f,source,item,linkUrl){
  // Firefox can close the native menu before delivering the chosen item.
  f.api.menus.onHidden.emit()
  f.api.menus.onClicked.emit({menuItemId:item.id,linkUrl},source)
  await f.settle()
}
test('native link submenu opens directly in the selected existing workspace and its exact container, not a domain-route target',async()=>{
  const f=await fixture(),id=f.first.id,source=(await f.state(id)).tabs[0]
  const cid=(await f.api.contextualIdentities.create({name:'Research',color:'blue',icon:'briefcase'})).cookieStoreId
  const dest=f.addWindow();await f.settle();await f.cmd(dest.id,'initialize',{name:'Research & notes',containerId:cid});await f.settle()
  const other=f.addWindow();await f.settle();await f.cmd(other.id,'initialize',{name:'Other research',containerId:cid});await f.settle()
  await f.cmd(id,'routeDomain',{workspaceId:(await f.state(other.id)).workspace.id,url:'https://docs.example/path'})
  const beforeSource=await f.api.tabs.query({windowId:id}),beforeOther=await f.api.tabs.query({windowId:other.id})
  const pinned=await f.api.tabs.create({windowId:dest.id,cookieStoreId:cid,url:'https://pinned.example/',pinned:true,active:false,index:0});await f.settle()
  const url='https://docs.example/path?q=one%20two#section',create=f.api.tabs.create,calls=[]
  f.api.tabs.create=async conf=>{calls.push(clone(conf));return create(conf)}
  const items=await showLinkMenu(f,await f.api.tabs.get(source.id))
  assert.equal(f.menuItems.get(linkMenuRoot).visible,true)
  assert.deepEqual(f.menuItems.get(linkMenuRoot).contexts,['link'])
  assert.deepEqual(f.menuItems.get(linkMenuRoot).targetUrlPatterns,['http://*/*','https://*/*'])
  assert.equal(items.length,2)
  await selectLinkWorkspace(f,await f.api.tabs.get(source.id),items.find(m=>m.title==='Research && notes'),url)
  assert.deepEqual(calls,[{windowId:dest.id,cookieStoreId:cid,index:1,url,active:true}])
  const s=await f.state(dest.id),t=s.tabs.find(t=>t.url===url)
  assert.ok(t?.active);assert.equal(t.parentId,null);assert.equal(t.bookmarkId,null)
  assert.equal(s.tabs[0].id,pinned.id);assert.equal(f.wins.get(dest.id).focused,true)
  assert.deepEqual((await f.api.tabs.query({windowId:id})).map(t=>[t.id,t.url]),beforeSource.map(t=>[t.id,t.url]))
  assert.deepEqual((await f.api.tabs.query({windowId:other.id})).map(t=>[t.id,t.url]),beforeOther.map(t=>[t.id,t.url]))
  assert.equal(f.menuItems.get(linkMenuRoot).visible,false)
})
test('native link submenu restores a closed workspace in a new window and preserves its saved tree',async()=>{
  const f=await fixture(),id=f.first.id,source=(await f.state(id)).tabs[0]
  const dest=f.addWindow();await f.settle();await f.cmd(dest.id,'initialize',{name:'Saved project',newIdentity:'Client'});await f.settle()
  const t=(await f.state(dest.id)).tabs[0];await f.api.tabs.update(t.id,{url:'https://previous.example/'});await f.settle()
  await f.cmd(dest.id,'saveActiveTab');await f.settle();const before=await f.state(dest.id)
  await f.cmd(dest.id,'closeWorkspace');await f.settle()
  const items=await showLinkMenu(f,await f.api.tabs.get(source.id)),item=items.find(m=>m.title==='Saved project (closed)')
  assert.ok(item)
  const url='https://new.example/from-link'
  await selectLinkWorkspace(f,await f.api.tabs.get(source.id),item,url)
  const restored=[...f.wins.keys()].find(wid=>wid!==id)
  assert.ok(restored&&restored!==dest.id)
  const s=await f.state(restored)
  assert.equal(s.workspace.id,before.workspace.id);assert.equal(s.workspace.containerId,before.workspace.containerId)
  assert.equal(s.root.id,before.root.id);assert.ok(s.tabs.some(t=>t.url==='https://previous.example/'&&t.bookmarkId===before.root.children[0].id))
  assert.ok(s.tabs.some(t=>t.url===url&&t.active&&t.cookieStoreId===before.workspace.containerId))
  assert.equal(f.wins.get(restored).focused,true);assert.ok(f.tabs.has(source.id))
  assert.equal(f.wins.size,2);assert.equal(Object.keys(f.storage[STORAGE_KEY].workspaces).length,2)
})
test('native link submenu reuses the actual window returned by native session restoration',async()=>{
  const f=await fixture(),id=f.first.id,source=(await f.state(id)).tabs[0]
  const dest=f.addWindow();await f.settle();await f.cmd(dest.id,'initialize',{name:'Native session'});await f.settle()
  const t=(await f.state(dest.id)).tabs[0];await f.api.tabs.update(t.id,{url:'https://native.example/'});await f.settle()
  const before=await f.state(dest.id),workspaceId=before.workspace.id
  const nativeRemove=f.api.windows.remove,nativeRecent=f.api.sessions.getRecentlyClosed
  let recorded=null,restoredId=null
  f.api.windows.remove=async wid=>{
    if(wid===dest.id)recorded={window:{id:wid,type:'normal',incognito:false,sessionId:'link-menu-session',tabs:await f.api.tabs.query({windowId:wid})}}
    return nativeRemove(wid)
  }
  f.api.sessions.getRecentlyClosed=async()=>[...(recorded?[clone(recorded)]:[]),...await nativeRecent()]
  f.api.sessions.restore=async sid=>{
    assert.equal(sid,'link-menu-session')
    const old=recorded.window.tabs[0];recorded=null
    const win=f.addWindow({emit:false,storedId:workspaceId,cookieStoreId:old.cookieStoreId,url:old.url})
    restoredId=win.id;return {window:win}
  }
  await f.cmd(dest.id,'closeWorkspace');await f.settle()
  const item=(await showLinkMenu(f,await f.api.tabs.get(source.id))).find(m=>m.title==='Native session (closed)')
  await selectLinkWorkspace(f,await f.api.tabs.get(source.id),item,'https://new.example/native')
  assert.ok(restoredId);assert.equal(f.wins.size,2);assert.equal(f.wins.get(restoredId).focused,true)
  const s=await f.state(restoredId)
  assert.equal(s.workspace.id,workspaceId);assert.equal(s.tabs.length,2)
  assert.ok(s.tabs.some(t=>t.url==='https://new.example/native'&&t.active))
  assert.equal(Object.keys(f.storage[STORAGE_KEY].workspaces).length,2)
})
test('native link menu updates labels, omits provisional workspaces, and is hidden in private and non-link contexts',async()=>{
  const f=await fixture(),id=f.first.id,source=(await f.state(id)).tabs[0]
  const dest=f.addWindow();await f.settle();await f.cmd(dest.id,'initialize',{name:'Project'});await f.settle()
  const provisional=f.addWindow();await f.settle()
  const first=await showLinkMenu(f,await f.api.tabs.get(source.id))
  assert.equal(first.length,1);assert.equal(first[0].title,'Project')
  await f.cmd(dest.id,'rename',{name:'Project renamed'});await f.settle()
  f.api.menus.onHidden.emit();await f.settle()
  assert.equal(f.menuItems.get(linkMenuRoot).visible,false)
  const second=await showLinkMenu(f,await f.api.tabs.get(source.id))
  assert.deepEqual(second.map(m=>[m.id,m.title]),[[first[0].id,'Project renamed']])
  f.api.menus.onShown.emit({contexts:['page']},source);await f.settle()
  assert.equal(f.menuItems.get(linkMenuRoot).visible,false)
  const privateWin=f.addWindow({incognito:true});await f.settle();const privateTab=(await f.api.tabs.query({windowId:privateWin.id}))[0]
  await showLinkMenu(f,{...privateTab,incognito:true});assert.equal(f.menuItems.get(linkMenuRoot).visible,false)
  const before=f.tabs.size
  f.api.menus.onClicked.emit({menuItemId:first[0].id,linkUrl:'https://private.example/'},{...privateTab,incognito:true});await f.settle()
  assert.equal(f.tabs.size,before);assert.ok(f.wins.has(provisional.id))
})
test('native link menu refuses unsafe URLs, stale identities and deleted destinations without opening tabs',async()=>{
  const f=await fixture(),id=f.first.id,source=(await f.api.tabs.query({windowId:id}))[0]
  const dest=f.addWindow();await f.settle();await f.cmd(dest.id,'initialize',{name:'Project'});await f.settle()
  const destState=await f.state(dest.id),item=(await showLinkMenu(f,await f.api.tabs.get(source.id)))[0]
  const count=f.tabs.size
  f.api.menus.onClicked.emit({menuItemId:item.id,linkUrl:'javascript:alert(1)'},source)
  await f.controller.idle();assert.match(String(f.errors.pop()),/Only HTTP\(S\)/);assert.equal(f.tabs.size,count)
  await f.cmd(dest.id,'changeIdentity',{containerId:'firefox-default'});await f.settle()
  assert.equal((await f.state(dest.id)).workspace.containerId,'firefox-default')
  const count2=f.tabs.size
  f.api.menus.onClicked.emit({menuItemId:item.id,linkUrl:'https://wrong.example/'},source)
  await f.controller.idle();assert.match(String(f.errors.pop()),/destination workspace or container changed/);assert.equal(f.tabs.size,count2)
  const freshItem=(await showLinkMenu(f,await f.api.tabs.get(source.id)))[0]
  await f.cmd(dest.id,'closeWorkspace');await f.settle()
  // Closing an empty workspace may clean it up; if retained, delete it.
  if(f.storage[STORAGE_KEY].workspaces[destState.workspace.id])await f.cmd(id,'deleteWorkspace',{workspaceId:destState.workspace.id,confirmed:true})
  await f.settle();const count3=f.tabs.size
  f.api.menus.onClicked.emit({menuItemId:freshItem.id,linkUrl:'https://deleted.example/'},source)
  await f.controller.idle();assert.match(String(f.errors.pop()),/destination workspace or container changed/);assert.equal(f.tabs.size,count3)
})
test('native link menu restore failure removes only the new empty launcher and never opens the link in the source',async()=>{
  const f=await fixture(),id=f.first.id,source=(await f.api.tabs.query({windowId:id}))[0]
  const dest=f.addWindow();await f.settle();await f.cmd(dest.id,'initialize',{name:'Saved project'});await f.settle()
  const oldUrl='https://saved.example/',old=(await f.state(dest.id)).tabs[0]
  await f.api.tabs.update(old.id,{url:oldUrl});await f.settle();const target=(await f.state(dest.id)).workspace
  await f.cmd(dest.id,'closeWorkspace');await f.settle()
  const item=(await showLinkMenu(f,source)).find(m=>m.title==='Saved project (closed)')
  const create=f.api.tabs.create;let attemptedLink=false
  f.api.tabs.create=async conf=>{
    if(conf.url===oldUrl)throw Error('Native restore failed')
    if(conf.url==='https://new.example/')attemptedLink=true
    return create(conf)
  }
  f.api.menus.onClicked.emit({menuItemId:item.id,linkUrl:'https://new.example/'},source)
  await f.controller.idle()
  assert.match(String(f.errors.pop()),/Native restore failed/)
  assert.equal(attemptedLink,false);assert.equal(f.wins.size,1);assert.equal(f.tabs.size,1);assert.ok(f.tabs.has(source.id))
  assert.equal(f.storage[STORAGE_KEY].workspaces[target.id].status,'closed')
  assert.equal(Object.keys(f.storage[STORAGE_KEY].workspaces).length,2)
  assert.ok(f.storage[STORAGE_KEY].workspaces[target.id].snapshot.some(t=>t.url===oldUrl))
  await f.settle()
})
test('native link menu labels shared workspace names and archived destinations without guessing by container',async()=>{
  const f=await fixture(),id=f.first.id,source=(await f.api.tabs.query({windowId:id}))[0]
  const a=f.addWindow();await f.settle();await f.cmd(a.id,'initialize',{name:'Research',newIdentity:'Client A'});await f.settle()
  const b=f.addWindow();await f.settle();await f.cmd(b.id,'initialize',{name:'Research',newIdentity:'Client B'});await f.settle()
  const old=(await f.state(b.id)).tabs[0];await f.api.tabs.update(old.id,{url:'https://saved.example/'});await f.settle();const saved=(await f.state(b.id)).workspace
  await f.cmd(b.id,'closeWorkspace');await f.settle();await f.cmd(id,'archive',{workspaceId:saved.id});await f.settle()
  const items=await showLinkMenu(f,source)
  assert.deepEqual(items.map(m=>m.title),['Research — Client A','Research — Client B (archived)'])
  await selectLinkWorkspace(f,source,items[1],'https://new.example/')
  const restored=[...f.wins.keys()].find(w=>w!==id&&w!==a.id),s=await f.state(restored)
  assert.equal(s.workspace.id,saved.id)
  assert.ok(s.tabs.some(t=>t.url==='https://new.example/'&&t.cookieStoreId===saved.containerId))
  assert.ok(!(await f.state(a.id)).tabs.some(t=>t.url==='https://new.example/'))
})

test('flatten a folded nested tab branch into siblings in depth-first order, with one undo/redo',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  const add=async(name,parent)=>f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://'+name+'.example/',...(parent?{openerTabId:parent.id}:{}),active:false})
  const b=await add('b',a),c=await add('c',b),d=await add('d',c),e=await add('e',b),outside=await add('outside',a)
  await f.settle()
  // Native strip order can differ from the sidebar's depth-first traversal.
  const native=[a,b,outside,e,d,c].map(t=>t.id)
  for(const [index,tid] of native.entries())await f.api.tabs.move(tid,{windowId:id,index})
  await f.cmd(id,'foldTab',{tabId:b.id});await f.cmd(id,'foldTab',{tabId:c.id});await f.cmd(id,'activate',{tabId:d.id});await f.settle()
  const original=await f.state(id),view=s=>projectSidebarRows(s.tabs,s.root,{shelfVisible:s.workspace.bookmarksVisible,expanded:s.workspace.expanded}).tabOrder
  const tree=s=>s.tabs.map(t=>[t.id,t.parentId,t.folded,t.active,t.bookmarkId])
  await f.cmd(id,'flattenTabs',{tabId:b.id});await f.settle()
  let s=await f.state(id)
  assert.deepEqual(view(s),[a.id,b.id,e.id,c.id,d.id,outside.id])
  assert.deepEqual(s.tabs.filter(t=>[b.id,c.id,d.id,e.id].includes(t.id)).map(t=>[t.parentId,t.folded]),Array(4).fill([a.id,false]))
  assert.equal(s.tabs.find(t=>t.active).id,d.id)
  await f.cmd(id,'undo');await f.settle();s=await f.state(id);assert.deepEqual(tree(s),tree(original))
  await f.cmd(id,'redo');await f.settle();s=await f.state(id);assert.deepEqual(view(s),[a.id,b.id,e.id,c.id,d.id,outside.id])
  await assert.rejects(f.cmd(id,'flattenTabs',{tabId:d.id}),/child tabs/)
})
test('flatten live bookmark child tabs without unpinning the parent or moving other saved bookmarks',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:a.id});await f.settle()
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://child.example/',openerTabId:a.id,active:false})
  const g=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://grandchild.example/',openerTabId:c.id,active:true})
  await f.settle();const before=await f.state(id)
  await f.cmd(id,'flattenTabs',{tabId:a.id});await f.settle()
  const after=await f.state(id);assert.deepEqual(after.root,before.root)
  assert.equal(after.tabs.find(t=>t.id===a.id).bookmarkId,before.tabs.find(t=>t.id===a.id).bookmarkId)
  assert.deepEqual(after.tabs.filter(t=>[c.id,g.id].includes(t.id)).map(t=>t.parentId),[null,null])
  assert.equal(after.tabs.find(t=>t.active).id,g.id)
  await f.cmd(id,'undo');await f.settle();assert.equal((await f.state(id)).tabs.find(t=>t.id===g.id).parentId,c.id)
})
test('flatten bookmark folder in place, preserving native leaf IDs, active tab, nested folder recovery and undo/redo',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'toggle');const rootId=(await f.state(id)).root.id
  const add=(parentId,title,url)=>f.api.bookmarks.create({parentId,title,...(url?{url}:{})})
  const outer=await add(rootId,'Outer'),pre=await add(outer.id,'Pre','https://pre.example/')
  const folder=await add(outer.id,'Target'),nested=await add(folder.id,'Nested'),first=await add(nested.id,'First',a.url)
  const empty=await add(nested.id,'Empty'),last=await add(folder.id,'Last','https://last.example/')
  const post=await add(outer.id,'Post','https://post.example/')
  await f.settle();await f.cmd(id,'openBookmark',{bookmarkId:first.id});await f.cmd(id,'expand',{bookmarkId:outer.id});await f.cmd(id,'expand',{bookmarkId:folder.id});await f.settle()
  const original=await f.state(id)
  await f.cmd(id,'flattenFolder',{folderId:folder.id});await f.settle()
  let s=await f.state(id)
  assert.deepEqual(s.root.children[0].children.map(n=>n.id),[pre.id,first.id,last.id,post.id])
  assert.ok(!s.workspace.expanded.includes(folder.id));assert.ok(s.workspace.expanded.includes(outer.id))
  assert.deepEqual(s.tabs.map(t=>[t.id,t.bookmarkId,t.active]),original.tabs.map(t=>[t.id,t.bookmarkId,t.active]))
  const recovered=(await f.api.bookmarks.getSubTree(folder.id))[0]
  assert.equal(recovered.parentId,f.storage[STORAGE_KEY].deletedFoldersId)
  assert.deepEqual(recovered.children.map(n=>n.id),[nested.id]);assert.deepEqual(recovered.children[0].children.map(n=>n.id),[empty.id])
  await f.cmd(id,'undo');await f.settle();assert.deepEqual((await f.state(id)).root,original.root)
  await f.cmd(id,'redo');await f.settle();assert.deepEqual((await f.state(id)).root,s.root)
  await f.cmd(id,'undo');await f.settle();assert.deepEqual((await f.state(id)).root,original.root)
  await assert.rejects(f.cmd(id,'flattenFolder',{folderId:empty.id}),/child items/)
  await assert.rejects(f.cmd(id,'flattenFolder',{folderId:rootId}),/child items/)
})
test('failed native folder flatten rolls back every move',async()=>{
  const f=await fixture(),id=f.first.id;await f.cmd(id,'toggle')
  const root=(await f.state(id)).root.id
  const folder=await f.api.bookmarks.create({parentId:root,title:'Folder'})
  await f.api.bookmarks.create({parentId:folder.id,title:'A',url:'https://a.example/'})
  const b=await f.api.bookmarks.create({parentId:folder.id,title:'B',url:'https://b.example/'})
  await f.settle();const before=(await f.state(id)).root,move=f.api.bookmarks.move
  f.api.bookmarks.move=async(bid,info)=>{if(bid===b.id&&info.parentId===root)throw Error('Native move rejected');return move(bid,info)}
  await assert.rejects(f.cmd(id,'flattenFolder',{folderId:folder.id}),/Native move rejected/)
  assert.deepEqual((await f.state(id)).root,before)
})

test('flattening a single-child folder is recoverable after restart',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'groupTabs',{tabIds:[a.id],name:'Single'});await f.settle()
  const before=await f.state(id),folder=before.root.children[0],bookmark=folder.children[0]
  await f.cmd(id,'flattenFolder',{folderId:folder.id});await f.settle()
  assert.deepEqual((await f.state(id)).root.children.map(n=>n.id),[bookmark.id])
  const restarted=createWorkspaceController(f.api,{warn:()=>{}});await restarted.start();await restarted.idle()
  await restarted.command(id,'undo')
  assert.deepEqual((await restarted.command(id,'state')).root,before.root)
})
test('failed tab flatten reordering rolls back parent links and native order',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://b.example/',openerTabId:a.id,active:false})
  const other=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://other.example/',active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:f.identity.cookieStoreId,url:'https://c.example/',openerTabId:b.id,active:false})
  await f.settle()
  for(const [index,tid] of [a.id,other.id,b.id,c.id].entries())await f.api.tabs.move(tid,{windowId:id,index})
  await f.settle();const before=await f.state(id),move=f.api.tabs.move
  let failed=false
  f.api.tabs.move=async(tid,info)=>{if(!failed){failed=true;throw Error('Native reorder failed')}return move(tid,info)}
  await assert.rejects(f.cmd(id,'flattenTabs',{tabId:a.id}),/Native reorder failed/)
  const after=await f.state(id),tree=s=>s.tabs.map(t=>[t.id,t.parentId,t.folded])
  assert.deepEqual(tree(after),tree(before))
})

test('drag snapshots preserve the full selection and resolve changing live bookmark rows by native bookmark ID',()=>{
  const tabs=[{id:1,bookmarkId:'b1'},{id:2,bookmarkId:'b2'},{id:3},{id:4,bookmarkId:'b4'}]
  const selection=new Set(['t:1','t:2','t:3','b:unopened'])
  const snapshot=captureDragSelection(tabs,selection,'t:2','b2')
  assert.deepEqual(snapshot,{source:'b:b2',keys:['b:b1','b:b2','t:3','b:unopened']})
  // A native click can replace the on-screen range after pointerdown.
  selection.clear();selection.add('t:2')
  assert.deepEqual(resolveDragSelection(tabs,snapshot),{sourceKey:'t:2',keys:['t:1','t:2','t:3','b:unopened'],tabIds:[1,2,3],bookmarkIds:['unopened']})
  const changed=[{id:10,bookmarkId:'b1'},{id:3},{id:9,bookmarkId:'unopened'}]
  assert.deepEqual(resolveDragSelection(changed,snapshot),{sourceKey:'b:b2',keys:['t:10','b:b2','t:3','t:9'],tabIds:[10,3,9],bookmarkIds:['b2']})
  // A stale unopened DOM row can already have a live selection key.
  assert.deepEqual(captureDragSelection(tabs,['t:1','t:2'],'b:b2','b2').keys,['b:b1','b:b2'])
  // Dragging an unselected row must not move the old selection.
  assert.deepEqual(captureDragSelection(tabs,['t:1','t:2'],'t:4','b4').keys,['b:b4'])
  assert.deepEqual(captureDragSelection(tabs,['t:1','t:2'],'t:3').keys,['t:3'])
})
for(const kind of ['pinned','ordinary','mixed'])test('multi-selected '+kind+' tabs all reach a collapsed folder in one undoable drop',async()=>{
  const f=await fixture(),id=f.first.id,cookieStoreId=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const b=await f.api.tabs.create({windowId:id,cookieStoreId,url:'https://b.example/',active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId,url:'https://c.example/',active:false})
  const other=await f.api.tabs.create({windowId:id,cookieStoreId,url:'https://other.example/',active:false})
  await f.settle()
  if(kind==='pinned'||kind==='mixed')await f.cmd(id,'saveTab',{tabId:a.id})
  if(kind==='pinned')for(const t of [b,c])await f.cmd(id,'saveTab',{tabId:t.id})
  await f.cmd(id,'folder',{name:'Destination'});await f.settle()
  const before=await f.state(id),folder=before.root.children.find(n=>!n.url)
  const keys=[a,b,c].map(t=>'t:'+t.id)
  const snapshot=captureDragSelection(before.tabs,keys,'t:'+b.id)
  const {tabIds,bookmarkIds}=resolveDragSelection(before.tabs,snapshot),args={tabIds,bookmarkIds}
  assert.deepEqual(tabIds,[a.id,b.id,c.id])
  await f.cmd(id,'saveSelection',{...args,parentId:folder.id,source:'sidebar-drop',expectedTree:bookmarkSaveIntent(before.tabs,before.root,args)});await f.settle()
  const after=await f.state(id),dest=after.root.children.find(n=>n.id===folder.id)
  assert.equal(dest.children.length,3)
  assert.deepEqual(new Set(dest.children.map(n=>n.url)),new Set([a.url,b.url,c.url]))
  for(const t of before.tabs.filter(t=>tabIds.includes(t.id)&&t.bookmarkId))assert.equal(after.tabs.find(n=>n.id===t.id).bookmarkId,t.bookmarkId)
  assert.ok(!after.tabs.find(t=>t.id===other.id).bookmarkId)
  assert.deepEqual(after.workspace.expanded,before.workspace.expanded)
  assert.equal(after.tabs.find(t=>t.active).id,before.tabs.find(t=>t.active).id)
  await f.cmd(id,'undo');await f.settle()
  assert.deepEqual((await f.state(id)).root,before.root)
  await f.cmd(id,'redo');await f.settle()
  assert.deepEqual((await f.state(id)).root,after.root)
})

test('unload shortcut targets the current tab when the sidebar has no explicit selection',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  await f.cmd(id,'saveTab',{tabId:a.id})
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://next.example/',active:false})
  await f.settle();const before=await f.state(id)
  const response=await shortcutResult(f,'workspace_unload_selection',await f.api.tabs.get(a.id))
  await f.settle();const after=await f.state(id)
  assert.equal(response.workspaceId,before.workspace.id)
  assert.deepEqual(response.unloadResult,{unloaded:1,alreadyUnloaded:0,remaining:0,reasons:{}})
  assert.ok(f.tabs.get(a.id).discarded&&f.tabs.get(b.id).active)
  assert.equal(after.tabs.length,before.tabs.length);assert.deepEqual(after.root,before.root)
  assert.equal(after.tabs.find(t=>t.id===a.id).bookmarkId,before.tabs.find(t=>t.id===a.id).bookmarkId)
})
test('unload shortcut honors explicit selections, protections, and bookmark-only ignore responses',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://b.example/',active:false})
  const c=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://protected.example/',active:false,autoDiscardable:false})
  const d=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://outside.example/',active:false})
  await f.settle()
  const ws=(await f.state(id)).workspace
  let target={workspaceId:ws.id,tabIds:[a.id,b.id,c.id]}
  const send=f.api.runtime.sendMessage
  f.api.runtime.sendMessage=async m=>m.workspaceTabActionShortcut?target:send(m)
  const response=await shortcutResult(f,'workspace_unload_selection',await f.api.tabs.get(a.id))
  await f.settle()
  assert.deepEqual(response.unloadResult,{unloaded:2,alreadyUnloaded:0,remaining:1,reasons:{protected:1}})
  assert.ok(f.tabs.get(a.id).discarded&&f.tabs.get(b.id).discarded)
  assert.ok(!f.tabs.get(c.id).discarded&&f.tabs.get(d.id).active)
  assert.equal(f.tabs.size,4)
  target={ignore:true}
  f.api.commands.onCommand.emit('workspace_unload_selection',await f.api.tabs.get(d.id));await f.settle()
  assert.ok(f.tabs.get(d.id).active&&!f.tabs.get(d.id).discarded)
})
test('unloading the only active tab via shortcut creates a blank tab in the workspace container',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  const response=await shortcutResult(f,'workspace_unload_selection',await f.api.tabs.get(a.id))
  await f.settle();const s=await f.state(id)
  assert.equal(response.unloadResult.unloaded,1)
  assert.ok(f.tabs.get(a.id).discarded)
  const active=s.tabs.find(t=>t.active)
  assert.notEqual(active.id,a.id);assert.equal(active.url,'about:newtab');assert.equal(active.cookieStoreId,f.identity.cookieStoreId)
})

test('live tab branch includes all folded descendants but not siblings or separately saved pages',()=>{
  const tabs=[{id:1,folded:true},{id:2,parentId:1,folded:true},{id:3,parentId:2,discarded:true},{id:4,parentId:1},{id:5,parentId:1,bookmarkId:'saved'},{id:6,parentId:5},{id:7}]
  assert.deepEqual(liveTabBranch(tabs,1).branch.map(t=>t.id),[1,2,3,4])
  assert.deepEqual(liveTabBranch(tabs,5).branch.map(t=>t.id),[5,6])
  assert.deepEqual(liveTabBranch(tabs,3).branch.map(t=>t.id),[3])
  assert.equal(liveTabBranch(tabs,999),null)
})
test('select branch shortcut reaches only the matching sidebar and opens it if closed',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],ws=(await f.state(id)).workspace
  let opens=0;f.api.sidebarAction.open=async()=>{opens++}
  const other=f.addWindow();await f.settle();const otherState=await f.state(other.id)
  const otherPort=connectDisplayedOrder(f,other.id,otherState.workspace.id,otherState.tabs.map(t=>t.id))
  f.api.commands.onCommand.emit('workspace_select_tab_branch',await f.api.tabs.get(a.id))
  assert.equal(opens,1);assert.deepEqual(otherPort.messages,[])
  const port=connectDisplayedOrder(f,id,ws.id,[a.id])
  const expected={workspaceSelectBranchShortcut:true,workspaceId:ws.id,tabId:a.id}
  assert.deepEqual(port.messages,[expected])
  port.publish([a.id]);assert.deepEqual(port.messages,[expected])
  f.api.commands.onCommand.emit('workspace_select_tab_branch',await f.api.tabs.get(a.id))
  assert.deepEqual(port.messages,[expected,expected]);assert.equal(opens,1)
  await f.settle()
})
test('global branch shortcut ownership is limited to its still-active selected root',()=>{
  const selected=new Set(['t:1','t:2','t:3']),tabs=[{id:1,active:true},{id:2},{id:3},{id:4}]
  assert.ok(branchShortcutApplies(1,1,selected,tabs))
  assert.ok(!branchShortcutApplies(null,1,selected,tabs))
  assert.ok(!branchShortcutApplies(1,4,selected,tabs))
  assert.ok(!branchShortcutApplies(1,1,new Set(['t:2','t:3']),tabs))
  assert.ok(!branchShortcutApplies(1,1,selected,tabs.map(t=>({...t,active:t.id===4}))))
})
for(const action of ['unload','close'])test('global branch selection routes '+action+' to all folded descendants even without sidebar focus',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const make=(name,parent)=>f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://'+name+'.example/',openerTabId:parent?.id,active:false})
  const child=await make('child',a),grandchild=await make('grandchild',child),outside=await make('outside')
  await f.settle();await f.cmd(id,'foldTab',{tabId:a.id});await f.cmd(id,'foldTab',{tabId:child.id});await f.settle()
  const s=await f.state(id),port=connectDisplayedOrder(f,id,s.workspace.id,[a.id,outside.id])
  f.api.commands.onCommand.emit('workspace_select_tab_branch',await f.api.tabs.get(a.id))
  const rootId=port.messages.at(-1).tabId,tabIds=liveTabBranch(s.tabs,rootId,s.workspace.bookmarksVisible).branch.map(t=>t.id),selected=new Set(tabIds.map(tid=>'t:'+tid))
  assert.deepEqual(tabIds,[a.id,child.id,grandchild.id])
  // Model the sidebar's unfocused selection claim using its real branch
  // guard. The active native tab must be forwarded from the command event.
  f.api.runtime.sendMessage=async m=>{
    if(!m.workspaceCloseShortcut&&!m.workspaceTabActionShortcut)return
    assert.equal(m.activeTabId,a.id)
    if(branchShortcutApplies(rootId,m.activeTabId,selected,s.tabs))return {workspaceId:s.workspace.id,tabIds,bookmarkIds:[]}
  }
  const result=await shortcutResult(f,action==='unload'?'workspace_unload_selection':'workspace_close_selection',await f.api.tabs.get(a.id))
  await f.settle()
  if(action==='unload'){
    assert.equal(result.unloadResult.unloaded,3)
    assert.ok(tabIds.every(tid=>f.tabs.get(tid)?.discarded))
  }else{
    assert.equal(result.closeResult.closed,3)
    assert.ok(tabIds.every(tid=>!f.tabs.has(tid)))
  }
  assert.ok(f.tabs.has(outside.id)&&f.tabs.get(outside.id).active&&!f.tabs.get(outside.id).discarded)
})
test('unload tab tree recursively retains protected descendants and leaves unrelated tabs and bookmark branches intact',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cookieStoreId=f.identity.cookieStoreId
  const add=(name,parent,extra={})=>f.api.tabs.create({windowId:id,cookieStoreId,url:'https://'+name+'.example/',active:false,...(parent?{openerTabId:parent.id}:{}),...extra})
  const child=await add('child',a),grandchild=await add('grandchild',child),protectedTab=await add('protected',a,{autoDiscardable:false})
  const saved=await add('saved',a),outside=await add('outside')
  await f.settle();await f.cmd(id,'saveTab',{tabId:saved.id})
  await f.cmd(id,'foldTab',{tabId:a.id});await f.cmd(id,'foldTab',{tabId:child.id});await f.settle()
  const before=await f.state(id)
  const result=await f.cmd(id,'selectedTabAction',{workspaceId:before.workspace.id,tabId:a.id,action:'unload',includeDescendants:true})
  await f.settle();const after=await f.state(id)
  assert.deepEqual(result,{unloaded:3,alreadyUnloaded:0,remaining:1,reasons:{protected:1}})
  assert.ok([a,child,grandchild].every(t=>f.tabs.get(t.id).discarded))
  assert.ok([protectedTab,saved,outside].every(t=>!f.tabs.get(t.id).discarded))
  assert.equal(after.tabs.length,before.tabs.length)
  assert.deepEqual(after.root,before.root)
  assert.deepEqual(after.tabs.map(t=>[t.id,t.parentId,t.folded]),before.tabs.map(t=>[t.id,t.parentId,t.folded]))
  await assert.rejects(f.cmd(id,'selectedTabAction',{tabId:outside.id,action:'unload',includeDescendants:true}),/unpinned tab with child tabs/)
  await assert.rejects(f.cmd(id,'selectedTabAction',{tabId:saved.id,action:'unload',includeDescendants:true}),/unpinned tab with child tabs/)
})

test('workspace picker ranks exact, prefix, substring and fuzzy names while excluding the current and transient workspaces',()=>{
  const workspaces=[{id:'current',name:'Project'},{id:'exact',name:'Prójéct',updated:1},{id:'prefix',name:'Project Alpha',updated:2},
    {id:'contains',name:'Research Project',updated:3},{id:'loose',name:'Pro Ject',updated:4},{id:'other',name:'Personal',updated:5},{id:'temp',name:'Project',pendingUntitledName:true}]
  assert.deepEqual(workspacePickerChoices(workspaces,'project',{currentId:'current'}).map(w=>w.id),['exact','prefix','contains','loose'])
  assert.deepEqual(workspacePickerChoices(workspaces,'prjct',{currentId:'current'}).map(w=>w.id).sort(),['contains','exact','loose','prefix'])
  assert.deepEqual(workspacePickerChoices(workspaces,'no-match',{includeNew:true,currentId:'current'}),[])
  assert.equal(workspacePickerChoices(workspaces,'',{includeNew:true,currentId:'current'}).at(-1).id,'')
  assert.deepEqual(workspacePickerChoices(workspaces,'',{includeNew:true,newOnly:true}).map(w=>w.id),[''])
})
test('keyboard workspace picker opens the matching sidebar and consumes global K/J only while published',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],ws=(await f.state(id)).workspace
  const other=f.addWindow();await f.settle();const s=await f.state(other.id)
  const unrelated=connectDisplayedOrder(f,other.id,s.workspace.id,s.tabs.map(t=>t.id))
  let opens=0;f.api.sidebarAction.open=async()=>{opens++}
  const native=await f.api.tabs.get(a.id)
  f.api.commands.onCommand.emit('workspace_move_to_workspace',native)
  assert.equal(opens,1);assert.deepEqual(unrelated.messages,[])
  const port=connectDisplayedOrder(f,id,ws.id,[a.id])
  assert.deepEqual(port.messages,[{workspacePickerShortcut:true,workspaceId:ws.id,mode:'move',activeTabId:a.id,allowSelection:false}])
  f.api.commands.onCommand.emit('workspace_switch_workspace',native)
  assert.deepEqual(port.messages.at(-1),{workspacePickerShortcut:true,workspaceId:ws.id,mode:'switch',activeTabId:a.id,allowSelection:true})
  assert.equal(opens,1)
  port.publish([a.id],7)
  f.api.commands.onCommand.emit('workspace_previous_visible_tab',native)
  f.api.commands.onCommand.emit('workspace_next_visible_tab',native)
  assert.deepEqual(port.messages.slice(-2),[-1,1].map(direction=>({workspacePickerStep:true,workspaceId:ws.id,pickerId:7,direction})))
  port.publish([a.id]);const count=port.messages.length
  f.api.commands.onCommand.emit('workspace_next_visible_tab',native);await f.settle()
  assert.equal(port.messages.length,count)
})
test('switch workspace focuses an existing minimized window without altering the source',async()=>{
  const f=await fixture(),id=f.first.id,source=await f.state(id),w=f.addWindow();await f.settle()
  await f.cmd(w.id,'initialize',{name:'Research'});await f.settle()
  const target=(await f.state(w.id)).workspace
  await f.api.windows.update(id,{focused:true});f.wins.get(w.id).state='minimized'
  await f.cmd(id,'switchWorkspace',{sourceWorkspaceId:source.workspace.id,workspaceId:target.id,expectedDestinationContainerId:target.containerId});await f.settle()
  assert.equal(f.wins.size,2);assert.equal(f.wins.get(w.id).focused,true);assert.equal(f.wins.get(w.id).state,'normal')
  assert.deepEqual((await f.state(id)).tabs.map(t=>t.id),source.tabs.map(t=>t.id))
})
test('switch picker restores closed workspace separately and rejects stale source or identity',async()=>{
  const f=await fixture(),id=f.first.id,source=await f.state(id),w=f.addWindow();await f.settle()
  await f.cmd(w.id,'initialize',{name:'Research'});const t=(await f.state(w.id)).tabs[0]
  await f.api.tabs.update(t.id,{url:'https://research.example/'});await f.settle()
  const target=(await f.state(w.id)).workspace
  await f.cmd(w.id,'closeWorkspace');await f.settle()
  const arg={sourceWorkspaceId:source.workspace.id,workspaceId:target.id,expectedDestinationContainerId:target.containerId}
  await assert.rejects(f.cmd(id,'switchWorkspace',{...arg,sourceWorkspaceId:'stale'}),/source workspace changed/);f.errors.length=0
  await assert.rejects(f.cmd(id,'switchWorkspace',{...arg,expectedDestinationContainerId:'stale'}),/destination identity changed/);f.errors.length=0
  assert.equal(f.wins.size,1)
  await f.cmd(id,'switchWorkspace',arg);await f.settle()
  const dest=[...f.wins.keys()].find(wid=>wid!==id)
  assert.equal((await f.state(dest)).workspace.id,target.id);assert.ok(f.wins.get(dest).focused)
  assert.equal((await f.state(id)).tabs[0].id,source.tabs[0].id)
  assert.ok((await f.state(dest)).tabs.some(t=>t.url==='https://research.example/'))
})
test('picker transfer stays in source or follows destination, including trees and unopened bookmarks',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  const child=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://child.example/',openerTabId:a.id,active:false})
  const keep=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://keep.example/',active:false})
  await f.settle();const source=await f.state(id)
  const closed=f.seedLegacyBookmark({parentId:source.root.id,title:'Closed',url:'https://closed.example/'})
  const w=f.addWindow();await f.settle();await f.cmd(w.id,'initialize',{name:'Research'});await f.settle()
  const target=(await f.state(w.id)).workspace,arg={sourceWorkspaceId:source.workspace.id,workspaceId:target.id,expectedDestinationContainerId:target.containerId}
  await f.api.windows.update(id,{focused:true})
  await assert.rejects(f.cmd(id,'transfer',{...arg,expectedDestinationContainerId:'stale',tabIds:[a.id]}),/destination workspace or identity changed/);f.errors.length=0
  assert.ok(f.tabs.has(a.id)&&f.tabs.get(a.id).windowId===id)
  await f.cmd(id,'transfer',{...arg,tabIds:[a.id],bookmarkIds:[closed.id],stayInSource:true});await f.settle()
  assert.ok(f.wins.get(id).focused);let moved=await f.state(w.id)
  assert.equal(moved.tabs.find(t=>t.id===child.id).parentId,a.id);assert.ok(moved.root.children.some(b=>b.id===closed.id))
  assert.ok(!moved.tabs.some(t=>t.url===closed.url))
  await f.cmd(id,'transfer',{...arg,tabIds:[keep.id],stayInSource:false});await f.settle()
  assert.ok(f.wins.get(w.id).focused);assert.ok(f.wins.has(id));assert.ok(f.tabs.get(keep.id).windowId===w.id)
})
test('stay-in-source transfer restores a closed destination without leaving focus there',async()=>{
  const f=await fixture(),id=f.first.id,source=await f.state(id),a=source.tabs[0],w=f.addWindow();await f.settle()
  await f.cmd(w.id,'initialize',{name:'Research',newIdentity:'Research identity'});const t=(await f.state(w.id)).tabs[0]
  await f.api.tabs.update(t.id,{url:'https://research.example/'});await f.settle()
  const target=(await f.state(w.id)).workspace;await f.cmd(w.id,'closeWorkspace');await f.settle()
  await f.cmd(id,'transfer',{sourceWorkspaceId:source.workspace.id,workspaceId:target.id,expectedDestinationContainerId:target.containerId,tabIds:[a.id],stayInSource:true});await f.settle()
  const dest=[...f.wins.keys()].find(wid=>wid!==id),moved=await f.state(dest)
  assert.equal(moved.workspace.id,target.id);assert.equal(moved.tabs.find(t=>t.url===a.url).cookieStoreId,target.containerId)
  assert.ok(f.wins.get(id).focused);assert.ok((await f.state(id)).tabs.length)
})

test('picker freezes selected saved rows by bookmark ID even if their native attachment closes',async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveTab',{tabId:a.id})
  const keep=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://keep.example/',active:true});await f.settle()
  const source=await f.state(id),bid=source.tabs.find(t=>t.id===a.id).bookmarkId
  const selection=workspaceTransferSelection(source.tabs,{tabIds:[a.id],bookmarkIds:[]})
  assert.deepEqual(selection,{tabIds:[],bookmarkIds:[bid]})
  await f.api.tabs.remove(a.id);await f.settle()
  const w=f.addWindow();await f.settle();await f.cmd(w.id,'initialize',{name:'Destination'});await f.settle()
  const target=(await f.state(w.id)).workspace
  await f.cmd(id,'transfer',{...selection,sourceWorkspaceId:source.workspace.id,workspaceId:target.id,expectedDestinationContainerId:target.containerId});await f.settle()
  const moved=await f.state(w.id)
  assert.ok(moved.root.children.some(b=>b.id===bid));assert.ok(!moved.tabs.some(t=>t.url===a.url));assert.ok(f.tabs.has(keep.id))
})

function installToolbarPicker(f,{fail=false}={}){
  const popups=new Map(),opens=[],ports=[]
  f.api.browserAction={
    async setPopup({windowId,popup}){if(popup===null)popups.delete(windowId);else popups.set(windowId,popup)},
    async openPopup({windowId}){
      opens.push(windowId)
      if(fail)throw Error('Native popup unavailable')
      const messages=[],listeners=[],disconnectListeners=[]
      const port={name:'arcbery-toolbar-picker',sender:{url:popups.get(windowId)},onMessage:{addListener:fn=>listeners.push(fn)},onDisconnect:{addListener:fn=>disconnectListeners.push(fn)},postMessage:m=>messages.push(m)}
      const popup={windowId,messages,submit:(workspaceId,stay=false)=>listeners.forEach(fn=>fn({action:'submit',workspaceId,stay})),close:()=>disconnectListeners.forEach(fn=>fn())}
      ports.push(popup);f.api.runtime.onConnect.emit(port)
    }
  }
  return {popups,opens,ports}
}
test('native workspace switch picker is window-scoped, routes global K/J and resets the toolbar on dismissal',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  const other=f.addWindow();await f.settle();await f.cmd(other.id,'initialize',{name:'Research'});await f.settle()
  const target=(await f.state(other.id)).workspace
  await f.api.windows.update(id,{focused:true})
  const ui=installToolbarPicker(f);let sidebarOpens=0;f.api.sidebarAction.open=async()=>{sidebarOpens++}
  const before=f.wins.size,native=await f.api.tabs.get(a.id)
  f.api.commands.onCommand.emit('workspace_switch_workspace',native);await f.settle()
  assert.deepEqual(ui.opens,[id]);assert.equal(sidebarOpens,0);assert.equal(f.wins.size,before);assert.equal(ui.popups.size,1)
  const popup=ui.ports[0]
  assert.equal(popup.messages[0].init.mode,'switch')
  assert.ok(popup.messages[0].init.workspaces.some(w=>w.id===target.id))
  f.api.commands.onCommand.emit('workspace_previous_visible_tab',native)
  f.api.commands.onCommand.emit('workspace_next_visible_tab',native)
  assert.deepEqual(popup.messages.slice(-2),[{direction:-1},{direction:1}])
  popup.close();await f.settle();assert.equal(ui.popups.size,0);assert.equal(f.wins.size,before)
  f.api.commands.onCommand.emit('workspace_switch_workspace',native);await f.settle()
  assert.equal(ui.opens.length,2)
  ui.ports[1].submit(target.id);await f.settle()
  assert.equal(f.wins.get(other.id).focused,true);assert.equal(f.wins.size,before);assert.equal(f.tabs.get(a.id).windowId,id)
  ui.ports[1].close();await f.settle();assert.equal(ui.popups.size,0)
})
test('native move picker captures sidebar selection before opening and keeps unopened bookmarks by ID',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0],cid=f.identity.cookieStoreId
  const b=await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://move.example/',active:false})
  await f.settle();const source=await f.state(id)
  const saved=f.seedLegacyBookmark({parentId:source.root.id,title:'Closed',url:'https://closed.example/'})
  const other=f.addWindow();await f.settle();await f.cmd(other.id,'initialize',{name:'Research'});await f.settle()
  const dest=(await f.state(other.id)).workspace
  await f.api.windows.update(id,{focused:true})
  const sidebar=connectDisplayedOrder(f,id,source.workspace.id,[a.id,b.id]),ui=installToolbarPicker(f)
  const seen=[]
  f.api.runtime.sendMessage=async m=>{
    if(m.workspacePickerSelection){
      assert.equal(ui.opens.length,0);assert.equal(m.activeTabId,a.id)
      return {workspaceId:source.workspace.id,arg:{tabIds:[b.id],bookmarkIds:[saved.id]},selectionKey:'captured'}
    }
    if(m.pickerMoveResult)seen.push(m)
  }
  f.api.commands.onCommand.emit('workspace_move_to_workspace',await f.api.tabs.get(a.id));await f.settle()
  assert.equal(ui.ports[0].messages[0].init.mode,'move')
  assert.deepEqual(sidebar.messages,[])
  ui.ports[0].submit(dest.id,true);ui.ports[0].submit(dest.id,true);await f.settle()
  assert.equal(f.tabs.get(a.id).windowId,id);assert.equal(f.tabs.get(b.id).windowId,other.id)
  assert.ok((await f.state(other.id)).root.children.some(n=>n.id===saved.id))
  assert.ok(f.wins.get(id).focused);assert.equal(seen.length,1);assert.equal(seen[0].selectionKey,'captured')
  ui.ports[0].close();await f.settle();assert.equal(ui.popups.size,0)
})
test('native picker rejects invalid destination and cancellation leaves source intact',async()=>{
  const f=await fixture(),id=f.first.id,source=await f.state(id),a=source.tabs[0],ui=installToolbarPicker(f)
  f.api.commands.onCommand.emit('workspace_move_to_workspace',await f.api.tabs.get(a.id));await f.settle()
  const p=ui.ports[0];p.submit('unknown');await f.settle()
  assert.match(p.messages.at(-1).result.error,/Choose a workspace/)
  p.close();await f.settle()
  assert.equal(ui.popups.size,0);assert.equal(f.tabs.get(a.id).windowId,id);assert.equal(f.wins.size,1)
})
test('native picker open failure restores normal toolbar click and falls back to existing sidebar picker',async()=>{
  const f=await fixture(),id=f.first.id,source=await f.state(id),a=source.tabs[0],ui=installToolbarPicker(f,{fail:true})
  let sidebarOpens=0;f.api.sidebarAction.open=async()=>{sidebarOpens++}
  f.api.commands.onCommand.emit('workspace_move_to_workspace',await f.api.tabs.get(a.id));await f.settle()
  assert.equal(ui.popups.size,0);assert.equal(sidebarOpens,1)
  const sidebar=connectDisplayedOrder(f,id,source.workspace.id,[a.id])
  assert.equal(sidebar.messages[0].workspacePickerShortcut,true)
  assert.equal(sidebar.messages[0].mode,'move')
  assert.equal(f.wins.size,1)
})

for(const cross of [false,true])test('workspace move inserts an ordered batch before ordinary roots, after native pins, cross identity='+cross,async()=>{
  const f=await fixture(),id=f.first.id,cid=f.identity.cookieStoreId
  await f.api.tabs.create({windowId:id,cookieStoreId:cid,url:'https://second.example/',active:false})
  const w=f.addWindow();await f.settle()
  await f.cmd(w.id,'initialize',{name:'Target',...(cross?{newIdentity:'Destination'}:{})})
  const target=await f.state(w.id),existing=target.tabs[0]
  const pin=await f.api.tabs.create({windowId:w.id,index:0,cookieStoreId:target.workspace.containerId,pinned:true,active:false,url:'https://pinned.example/'})
  await f.settle()
  const source=(await f.state(id)).tabs
  await f.cmd(id,'transfer',{workspaceId:target.workspace.id,tabIds:source.map(t=>t.id).reverse()});await f.settle()
  const moved=await f.state(w.id),expected=[pin.url,...source.map(t=>t.url),existing.url]
  assert.deepEqual((await f.api.tabs.query({windowId:w.id})).map(t=>t.url),expected)
  assert.deepEqual(projectSidebarRows(moved.tabs,moved.root).tabRows.map(r=>r.tab.url),expected)
})

test('native move picker asks the source sidebar for saved selections even without a published navigation order',async()=>{
  const f=await fixture(),id=f.first.id,a=(await f.state(id)).tabs[0]
  await f.cmd(id,'saveActiveTab')
  const source=await f.state(id),saved=source.root.children[0]
  const closed=f.seedLegacyBookmark({parentId:source.root.id,title:'Closed',url:'https://closed.example/'})
  const ui=installToolbarPicker(f)
  f.api.runtime.sendMessage=async m=>{
    if(m.workspacePickerSelection&&m.windowId===id&&m.allowSelection)return {workspaceId:source.workspace.id,arg:{tabIds:[],bookmarkIds:[saved.id,closed.id]},selectionKey:'batch'}
  }
  f.api.commands.onCommand.emit('workspace_move_to_workspace',await f.api.tabs.get(a.id));await f.settle()
  ui.ports[0].submit('');await f.settle()
  const dest=await f.state([...f.wins.keys()].find(w=>w!==id))
  assert.deepEqual(dest.root.children.map(b=>b.id),[saved.id,closed.id])
  assert.deepEqual((await f.state(id)).root.children,[])
  assert.equal(dest.tabs.find(t=>t.id===a.id).bookmarkId,saved.id)
  assert.ok(!dest.tabs.some(t=>t.url===closed.url))
  ui.ports[0].close()
})
