"""Run the actual sidebar AND background controller in Chromium with simulated Firefox APIs.
This catches UI/controller contract errors that the dispatch-only UI tests cannot.
"""
import os
import json
import re
import hashlib
import uuid
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[2]
setup = '''
await (async()=>{
const mock=mockBrowser(),api=mock.api,errors=[];
const win=mock.addWindow({emit:false,url:'https://a.example/'});
api.windows.getCurrent=async()=>win;
api.runtime.sendMessage=async m=>{let result;for(const fn of api.runtime.onMessage.handlers){const v=fn(m);if(v!==undefined)result=await v}return result};
window.browser=api;
const controller=createWorkspaceController(api,{warn:e=>errors.push(String(e))});
await controller.start();await controller.idle();
const state=()=>controller.command(win.id,'state');
const a=(await state()).tabs[0];await controller.command(win.id,'renameTab',{tabId:a.id,title:'A'});
const add=async(title,parent)=>{const tab=await api.tabs.create({windowId:win.id,cookieStoreId:'firefox-default',url:`https://${title.toLowerCase()}.example/`,title,openerTabId:parent,active:false});await controller.idle();return tab};
const b=await add('B',a.id),c=await add('C',b.id),d=await add('D',c.id);
const nativeCreateTab=api.tabs.create;
window.harness={state,add,errors,clipboard:'',
  addRaw:async(info,parent)=>{const tab=await nativeCreateTab({windowId:win.id,cookieStoreId:'firefox-default',openerTabId:parent,active:false,...info});await controller.idle();return tab},
  staleQuery:ids=>{const query=api.tabs.query;api.tabs.query=async opts=>(await query(opts)).map(t=>ids.includes(t.id)?{...t,url:'about:blank'}:t)},ids:{a:a.id,b:b.id,c:c.id,d:d.id},
  command:async(action,arg)=>controller.command(win.id,action,arg),
  shortcut:async tid=>{await api.tabs.update(tid,{active:true});await controller.idle();api.commands.onCommand.emit('workspace_save_active_tab',await api.tabs.get(tid));await controller.idle()},
  tree:async()=>{const s=await state();return (await api.bookmarks.getSubTree(s.root.id))[0]},
  nativeSave:async(parentId,url)=>{const node=await api.bookmarks.create({parentId,title:'Native browser page',url});await controller.idle();await controller.idle();return await api.bookmarks.get(node.id)},
  addRestrictedBookmark:async(parentId,title)=>{const b=mock.seedLegacyBookmark({parentId,title,url:'about:debugging#/runtime/this-firefox'});await controller.idle();return b},
  blockRestrictedOpens:()=>{const create=api.tabs.create;harness.restrictedAttempts=0;api.tabs.create=async opts=>{if(opts.url?.startsWith('about:debugging')){harness.restrictedAttempts++;throw Error('Illegal URL')}return create(opts)}},
  actualShortcut:async()=>{const t=(await api.tabs.query({windowId:win.id})).find(t=>t.active);api.commands.onCommand.emit('workspace_save_active_tab',t);await controller.idle()}};
Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{harness.clipboard=text}}});
})()
'''

def shape(node):
    return (node['title'], node['url']) if 'url' in node else (node['title'], [shape(n) for n in node.get('children', [])])

with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'),headless=True,args=['--no-sandbox','--disable-dev-shm-usage'])
    page=browser.new_page(viewport={'width':420,'height':780})
    page.set_default_timeout(8000)
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    # This harness performs no HTTP requests (including localhost). Use a
    # local digest bridge only if Chromium disables WebCrypto on about:blank.
    page.set_content('<style>'+(root/'src/workspace/sidebar.css').read_text()+'</style><div id="workspace-shell" hidden></div>')
    page.expose_function('testDigest',lambda data:list(hashlib.sha256(bytes(data)).digest()))
    page.expose_function('testUUID',lambda:str(uuid.uuid4()))
    page.evaluate("""()=>{const storage=new Map();Object.defineProperty(window,'sessionStorage',{value:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)}});if(!crypto.subtle)Object.defineProperty(crypto,'subtle',{value:{digest:async(algorithm,buf)=>new Uint8Array(await testDigest(Array.from(new Uint8Array(buf)))).buffer}});if(!crypto.randomUUID)Object.defineProperty(crypto,'randomUUID',{value:()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join('').replace(/^(........)(....)(....)(....)(............)$/,'$1-$2-$3-$4-$5')})}""")
    def module(path):
        return re.sub(r"^import [\s\S]*? from ['\"][^'\"]+['\"]\s*;?\n",'',(root/path).read_text(),flags=re.M).replace('export ','')
    files=['src/workspace/core.mjs','src/workspace/backup.mjs','src/workspace/auto-backup.mjs','tests/workspace/mock-browser.mjs','src/workspace/controller.mjs']
    page.evaluate('async()=>{\n'+'\n'.join(module(f) for f in files)+'\n'+setup+'\n'+module('src/workspace/sidebar.mjs')+'\n}')
    page.locator('.ws-identity').wait_for()
    ids=page.evaluate('harness.ids')
    def row(tid):return page.locator(f'[data-tab-id="{tid}"]')
    def bm(tid):return page.locator(f'[data-tab-id="{tid}"][data-bookmark-id]')
    row(ids['a']).locator('.ws-main').click(button='right')
    page.get_by_role('menuitem',name='Save to bookmarks',exact=True).click()
    bm(ids['d']).wait_for()
    assert page.locator('.ws-group-form').count()==0
    expected=('A',[('A','https://a.example/'),('B',[('B','https://b.example/'),('C',[('C','https://c.example/'),('D','https://d.example/')])])])
    tree=page.evaluate('harness.tree()')
    assert len(tree['children'])==1 and shape(tree['children'][0])==expected,shape(tree)
    assert page.locator('.ws-folder-icon').count()==3
    for tid in ids.values():assert bm(tid).count()==1
    assert page.locator('#workspace-bookmarks .ws-tab:not([data-bookmark-id])').count()==0
    print('PASS: right-click save through real sidebar and controller creates exact four-level native hierarchy')
    # Clicking a saved leaf does not expose Save to bookmarks.
    bm(ids['d']).locator('.ws-main').click(button='right')
    assert page.get_by_role('menuitem',name='Save to bookmarks',exact=False).count()==0
    page.keyboard.press('Escape')
    e=page.evaluate("harness.add('E',harness.ids.c)")
    row(e['id']).wait_for()
    bm(ids['a']).locator('.ws-main').click(button='right')
    page.get_by_role('menuitem',name='Save child tabs',exact=True).click()
    bm(e['id']).wait_for()
    after=page.evaluate('harness.tree()')
    assert after['children'][0]['id']==tree['children'][0]['id']
    assert after['children'][0]['children'][1]['id']==tree['children'][0]['children'][1]['id']
    assert after['children'][0]['children'][1]['children'][1]['id']==tree['children'][0]['children'][1]['children'][1]['id']
    assert len(after['children'][0]['children'][1]['children'][1]['children'])==3
    assert page.locator('.ws-folder-icon').count()==3
    print('PASS: extending a saved branch persists new descendants without extra wrappers')
    page.evaluate('tid=>harness.shortcut(tid)',ids['d'])
    page.wait_for_function('tid=>!!document.querySelector(`#workspace-tabs [data-tab-id="${tid}"]`) && !document.querySelector(`[data-tab-id="${tid}"][data-bookmark-id]`)',arg=ids['d'])
    s=page.evaluate('harness.state()')
    assert next(t for t in s['tabs'] if t['id']==ids['d'])['bookmarkId'] is None
    assert len(page.evaluate('harness.tree()')['children'][0]['children'][1]['children'][1]['children'])==2
    page.evaluate("harness.command('undo')")
    bm(ids['d']).wait_for()
    assert shape(page.evaluate('harness.tree()'))==shape(after)
    print('PASS: nested live bookmark keyboard unpin and undo through actual controller and rendered sidebar')
    # Repair the existing C folder via its own menu, with Firefox's bulk
    # tab snapshot lagging behind the address of the newly navigated children.
    f=page.evaluate("harness.add('F',harness.ids.c)")
    g=page.evaluate("parent=>harness.add('G',parent)",f['id'])
    page.evaluate('ids=>harness.staleQuery(ids)',[f['id'],g['id']])
    row(g['id']).wait_for()
    folder=after['children'][0]['children'][1]['children'][1]
    page.locator(f'[data-bookmark-id="{folder["id"]}"]').locator('.ws-main').click(button='right')
    page.get_by_role('menuitem',name='Save child tabs',exact=True).click()
    bm(g['id']).wait_for()
    repaired=page.evaluate('harness.tree()')
    saved=repaired['children'][0]['children'][1]['children'][1]
    assert saved['id']==folder['id']
    assert ('F',[('F','https://f.example/'),('G','https://g.example/')]) in [shape(n) for n in saved['children']],shape(saved)
    print('PASS: nested folder repair saves stale-query descendants as native folders')
    # A page-looking title on a blank tab must not silently disappear or
    # be turned into a guessed bookmark. The diagnostic contains no titles.
    h=page.evaluate("harness.addRaw({url:'about:blank',title:'private.example/path?token=SECRET'},harness.ids.c)")
    row(h['id']).wait_for()
    page.locator(f'[data-bookmark-id="{folder["id"]}"]').locator('.ws-main').click(button='right')
    page.get_by_role('menuitem',name='Save child tabs',exact=True).click()
    page.locator('.ws-error').filter(has_text='no usable address').wait_for()
    assert shape(page.evaluate('harness.tree()'))==shape(repaired)
    assert bm(h['id']).count()==0
    page.get_by_role('button',name='Copy privacy-safe save diagnostics').click()
    page.wait_for_function('harness.clipboard.length>0')
    raw=page.evaluate('harness.clipboard')
    report=json.loads(raw)
    assert report['stage']=='address-unavailable',report
    assert report['counts']['unresolved']==1
    assert 'private.example' not in raw and 'SECRET' not in raw
    print('PASS: unresolved descendant leaves bookmark tree unchanged and copies redacted diagnostics')
    # Direct child saves must extend the saved ancestor without saving
    # unrelated siblings, even when one sibling has an unresolved address.
    j=page.evaluate("harness.add('J',harness.ids.c)")
    row(j['id']).wait_for()
    assert row(j['id']).locator('.ws-temporary-status').count()==1
    row(j['id']).locator('.ws-main').click(button='right')
    page.get_by_role('menuitem',name='Save to bookmarks',exact=True).click()
    bm(j['id']).wait_for()
    updated=page.evaluate('harness.tree()')['children'][0]['children'][1]['children'][1]
    assert updated['id']==folder['id'] and ('J','https://j.example/') in [shape(n) for n in updated['children']]
    assert bm(h['id']).count()==0 and row(h['id']).locator('.ws-temporary-status').count()==1
    assert bm(j['id']).locator('.ws-temporary-status').count()==0
    blank=page.evaluate("harness.addRaw({url:'about:newtab',title:'New Tab'},harness.ids.c)")
    row(blank['id']).wait_for()
    row(blank['id']).locator('.ws-main').click(button='right')
    assert page.get_by_role('menuitem',name='Save to bookmarks',exact=False).count()==0
    page.keyboard.press('Escape')
    assert bm(blank['id']).count()==0
    print('PASS: direct temporary-child pin retains native branch and leaves unrelated/blank children unsaved')
    assert not errors,errors
    warnings=page.evaluate('harness.errors'); assert len(warnings)==1 and 'no usable address' in warnings[0],warnings
    # Reproduce the screenshot: a saved privileged page is selected, but its
    # live tab no longer exists. Firefox reports Illegal URL on opening it.
    page.evaluate('harness.blockRestrictedOpens()')
    restricted=page.evaluate('parent=>harness.addRestrictedBookmark(parent,"Old debugging bookmark")',folder['id'])
    closed_row=page.locator(f'[data-bookmark-id="{restricted["id"]}"]')
    closed_row.locator('.ws-main').click()
    page.locator('.ws-error').filter(has_text='cannot reopen this saved browser page').wait_for()
    assert page.evaluate('document.hasFocus()')
    assert closed_row.locator('.ws-main').count()==1
    assert closed_row.get_attribute('data-tab-id') is None
    before=page.evaluate('harness.state()')
    page.evaluate('harness.actualShortcut()')
    closed_row.wait_for(state='detached')
    after=page.evaluate('harness.state()')
    assert [(t['id'],t['url'],t['bookmarkId'],t['active']) for t in after['tabs']]==[(t['id'],t['url'],t['bookmarkId'],t['active']) for t in before['tabs']]
    assert page.evaluate('harness.restrictedAttempts')==1
    page.evaluate("harness.command('undo')")
    closed_row.wait_for()
    print('PASS: focused saved restricted bookmark shortcut removes exact bookmark and undo restores it without reopening or changing active tab')
    # The context-menu action must also work independently of keyboard focus.
    closed_row.locator('.ws-main').click(button='right')
    page.get_by_role('menuitem',name='Remove bookmark',exact=True).click()
    closed_row.wait_for(state='detached')
    assert page.evaluate('harness.restrictedAttempts')==1
    page.evaluate("harness.command('undo')")
    closed_row.wait_for()
    print('PASS: closed restricted bookmark context-menu removal and undo')
    # A quick click immediately followed by the shortcut must cancel the
    # pending bookmark open, not navigate or pin an unrelated active tab.
    page.evaluate(f'''()=>{{const el=document.querySelector('[data-bookmark-id="{restricted["id"]}"] .ws-main');el.focus();el.dispatchEvent(new MouseEvent('click',{{bubbles:true,detail:1}}))}}''')
    page.evaluate('harness.actualShortcut()')
    closed_row.wait_for(state='detached')
    page.wait_for_timeout(350)
    assert page.evaluate('harness.restrictedAttempts')==1
    print('PASS: immediate selection plus shortcut cancels deferred bookmark opening')
    # A new restricted ordinary tab is not a bookmark candidate. The actual
    # keyboard command must reject it without modifying the saved tree.
    for url in ['about:debugging#/runtime/this-firefox','about:config','about:addons']:
        new_restricted=page.evaluate("url=>harness.addRaw({url,title:'Firefox settings'})",url)
        row(new_restricted['id']).wait_for()
        row(new_restricted['id']).locator('.ws-main').click(button='right')
        assert page.get_by_role('menuitem',name='Save to bookmarks',exact=False).count()==0
        page.keyboard.press('Escape')
        before_tree=page.evaluate('harness.tree()')
        page.evaluate('tid=>harness.shortcut(tid)',new_restricted['id'])
        page.locator('.ws-error').filter(has_text='Only HTTP(S) pages can be saved').wait_for()
        assert page.evaluate('harness.tree()')==before_tree
        assert bm(new_restricted['id']).count()==0
    print('PASS: privileged unsaved tab has no save menu and actual keyboard command cannot create a bookmark')
    # A direct native Firefox write is not an Arcbery command, but must not
    # appear as a new workspace bookmark. The original ID and URL are retained.
    nested_id=page.evaluate('harness.tree().then(t=>t.children.find(n=>n.children)?.id??t.id)')
    before_tree=page.evaluate('harness.tree()')
    for url in ['about:debugging#/runtime/this-firefox','about:config','about:addons']:
        result=page.evaluate('([id,url])=>harness.nativeSave(id,url)',[nested_id,url])[0]
        assert result['parentId']=='unfiled_____' and result['url']==url
        page.locator('.ws-error').filter(has_text='Firefox bookmark kept in Other Bookmarks').wait_for()
        assert page.evaluate('harness.tree()')==before_tree
        assert page.locator(f'[data-bookmark-id="{result["id"]}"]').count()==0
    print('PASS: direct native bookmark creation cannot bypass workspace restrictions; exact native IDs retained outside workspace')
    assert not errors,errors
    browser.close()
