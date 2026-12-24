import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
const preview = new URL('../../preview/', import.meta.url)
const manifest = JSON.parse(readFileSync(new URL('manifest.json',preview),'utf8'))
test('toolbar action toggles the sidebar; palette and its permissions are removed',async()=>{
  assert.equal(manifest.browser_action.default_popup,undefined)
  assert.ok(!manifest.permissions.includes('search'))
  assert.ok(!Object.keys(manifest.commands).some(k=>k.includes('palette')))
  assert.equal(manifest.omnibox.keyword,'ws')
  assert.ok(manifest.commands.workspace_mru)
  assert.ok(manifest.commands._execute_sidebar_action)
  assert.ok(!readdirSync(new URL('workspace/',preview)).some(n=>n.startsWith('palette.')))
  assert.ok(existsSync(new URL('sidebar.html',preview)))
  let clicked,toggles=0
  runInNewContext(readFileSync(new URL('toolbar.js',preview),'utf8'),{console,browser:{browserAction:{onClicked:{addListener(fn){clicked=fn}}},sidebarAction:{async toggle(){toggles++}}}})
  assert.equal(typeof clicked,'function')
  await clicked();await clicked();assert.equal(toggles,2)
})

test('packaged Arcbery workspace modules match the tested sources',()=>{
  const src=new URL('../../src/workspace/',import.meta.url)
  for(const name of readdirSync(new URL('workspace/',preview)))assert.deepEqual(readFileSync(new URL('workspace/'+name,preview)),readFileSync(new URL(name,src)),name)
})

test('visible-order navigation defaults to physical Ctrl+K/J on macOS and is unassigned elsewhere',()=>{
  const fork=JSON.parse(readFileSync(new URL('../../src/manifest.json',import.meta.url),'utf8'))
  for(const [name,key] of [['workspace_previous_visible_tab','MacCtrl+K'],['workspace_next_visible_tab','MacCtrl+J']]){
    assert.ok(manifest.commands[name]?.description)
    assert.deepEqual(manifest.commands[name].suggested_key,{mac:key})
    assert.deepEqual(fork.commands[name],manifest.commands[name])
  }
})

test('item reorder shortcuts use physical Ctrl+Shift+K/J only on macOS',()=>{
  const fork=JSON.parse(readFileSync(new URL('../../src/manifest.json',import.meta.url),'utf8'))
  for(const [name,key,direction] of [['workspace_move_item_up','MacCtrl+Shift+K','up'],['workspace_move_item_down','MacCtrl+Shift+J','down']]){
    assert.equal(manifest.commands[name].description,'Move tab, bookmark or folder '+direction)
    assert.deepEqual(manifest.commands[name].suggested_key,{mac:key})
    assert.deepEqual(fork.commands[name],manifest.commands[name])
  }
})

test('selection-aware close command is assignable without overriding native Close Tab',()=>{
  const name='workspace_close_selection',fork=JSON.parse(readFileSync(new URL('../../src/manifest.json',import.meta.url),'utf8'))
  assert.ok(manifest.commands[name]?.description);assert.equal(manifest.commands[name].suggested_key,undefined);assert.deepEqual(fork.commands[name],manifest.commands[name])
})

test('range tab actions are assignable without overriding native keys',()=>{
  const fork=JSON.parse(readFileSync(new URL('../../src/manifest.json',import.meta.url),'utf8'))
  for(const name of ['workspace_reload_selection','workspace_hard_reload_selection','workspace_mute_selection','workspace_protect_selection']){
    assert.ok(manifest.commands[name]?.description);assert.equal(manifest.commands[name].suggested_key,undefined);assert.deepEqual(fork.commands[name],manifest.commands[name])
  }
})

test('select tab branch defaults to physical Control+Shift+A on macOS and is unassigned elsewhere',()=>{
  const name='workspace_select_tab_branch',fork=JSON.parse(readFileSync(new URL('../../src/manifest.json',import.meta.url),'utf8'))
  assert.equal(manifest.commands[name].description,'Select tab branch')
  assert.deepEqual(manifest.commands[name].suggested_key,{mac:'MacCtrl+Shift+A'})
  assert.deepEqual(fork.commands[name],manifest.commands[name])
})

test('unload selection defaults to physical Control+U on macOS and is unassigned elsewhere',()=>{
  const name='workspace_unload_selection',fork=JSON.parse(readFileSync(new URL('../../src/manifest.json',import.meta.url),'utf8'))
  assert.equal(manifest.commands[name].description,'Unload selected tabs or current tab')
  assert.deepEqual(manifest.commands[name].suggested_key,{mac:'MacCtrl+U'})
  assert.deepEqual(fork.commands[name],manifest.commands[name])
})

test('native add-on preferences page is packaged with its script and styles',()=>{
  const options=manifest.options_ui
  assert.equal(options.page,'workspace/settings.html');assert.equal(options.open_in_tab,false)
  for(const name of ['settings.html','settings.mjs','settings.css'])assert.ok(existsSync(new URL('workspace/'+name,preview)),name)
  const html=readFileSync(new URL(options.page,preview),'utf8')
  assert.ok(html.includes('src="settings.mjs"')&&html.includes('href="settings.css"'))
})

test('close workspace command is assignable without replacing native Close Window',()=>{
  const name='workspace_close_workspace',fork=JSON.parse(readFileSync(new URL('../../src/manifest.json',import.meta.url),'utf8'))
  assert.equal(manifest.commands[name].description,'Close workspace')
  assert.equal(manifest.commands[name].suggested_key,undefined)
  assert.deepEqual(fork.commands[name],manifest.commands[name])
})

test('native workspace link menu requires only the menus API, not webpage access',()=>{
  const fork=JSON.parse(readFileSync(new URL('../../src/manifest.json',import.meta.url),'utf8'))
  assert.ok(manifest.permissions.includes('menus'))
  assert.ok(fork.permissions.includes('menus'))
  assert.ok(!manifest.permissions.includes('<all_urls>'))
  assert.ok(!manifest.content_scripts?.length)
})

test('workspace picker commands default to physical macOS control shortcuts only',()=>{
  const fork=JSON.parse(readFileSync(new URL('../../src/manifest.json',import.meta.url),'utf8'))
  for(const [name,key] of [['workspace_move_to_workspace','MacCtrl+Shift+M'],['workspace_switch_workspace','MacCtrl+Shift+S']]){
    assert.ok(manifest.commands[name]?.description)
    assert.deepEqual(manifest.commands[name].suggested_key,{mac:key})
    assert.deepEqual(fork.commands[name],manifest.commands[name])
  }
})
