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
  setUrlSilently:(tid,url)=>{mock.tabs.get(tid).url=url;mock.tabs.get(tid).status="complete"},
  diagnostics:async()=>JSON.parse((await controller.command(win.id,"saveDiagnostics")).text),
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
    files=['src/workspace/core.mjs','src/workspace/picker-view.mjs','src/workspace/backup.mjs','src/workspace/auto-backup.mjs','tests/workspace/mock-browser.mjs','src/workspace/controller.mjs']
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
    # The first click now opens immediately; a following shortcut must
    # still target the selected bookmark, not the unrelated active tab.
    page.evaluate(f'''()=>{{const el=document.querySelector('[data-bookmark-id="{restricted["id"]}"] .ws-main');el.focus();el.dispatchEvent(new MouseEvent('click',{{bubbles:true,detail:1}}))}}''')
    page.evaluate('harness.actualShortcut()')
    closed_row.wait_for(state='detached')
    page.wait_for_timeout(350)
    assert page.evaluate('harness.restrictedAttempts')==2
    print('PASS: immediate bookmark open plus shortcut removes selected bookmark')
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
    # Exact reported flow: drag an ordinary restricted tab from the real
    # sidebar into the root shelf, then onto a nested folder. Check both the
    # rendered location and the native bookmark tree, not just an API error.
    def drop(tid, target):
        page.evaluate("""([id,selector])=>{
          const src=document.querySelector(`[data-tab-id="${id}"] .ws-main`), target=document.querySelector(selector);
          if(!src||!target)throw Error('Missing drag target');const dt=new DataTransfer();
          for(const [el,type] of [[src,'dragstart'],[target,'dragenter'],[target,'dragover'],[target,'drop'],[src,'dragend']])
            el.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:dt,clientY:target.getBoundingClientRect().top+target.getBoundingClientRect().height/2}));
        }""",[tid,target])
    nested_id=page.evaluate('harness.tree().then(t=>t.children.find(n=>n.children)?.id??t.id)')
    for url in ['about:debugging#/runtime/this-firefox','about:config','about:addons']:
        restricted_tab=page.evaluate("url=>harness.addRaw({url,title:'Browser settings'})",url)
        tid=restricted_tab['id'];row(tid).wait_for()
        for target in ['#workspace-bookmarks',f'[data-bookmark-id="{nested_id}"]']:
            before_tree=page.evaluate('harness.tree()')
            drop(tid,target)
            page.locator('.ws-error').filter(has_text='Only HTTP(S) pages can be saved').wait_for()
            assert page.evaluate('harness.tree()')==before_tree
            assert bm(tid).count()==0
            assert page.locator(f'#workspace-tabs [data-tab-id="{tid}"]').count()==1
            assert page.evaluate('harness.diagnostics()')['source']=='sidebar-drop'
    print('PASS: actual sidebar drag to root and nested folder rejects all three privileged URLs without creating bookmarks')
    # This target is a temporary child rendered in the bookmarks section.
    # Its drop handler used to move the tab there without actually saving it.
    child=page.evaluate("harness.add('Drop target',harness.ids.a)")
    page.locator(f'#workspace-bookmarks [data-tab-id="{child["id"]}"]').wait_for()
    before_tree=page.evaluate('harness.tree()')
    drop(tid,f'[data-tab-id="{child["id"]}"]')
    page.locator('.ws-error').filter(has_text='Cannot move this Firefox or non-web page into bookmarks').wait_for()
    assert page.evaluate('harness.tree()')==before_tree
    assert page.locator(f'#workspace-tabs [data-tab-id="{tid}"]').count()==1
    print('PASS: drag onto unsaved child inside the shelf cannot visually pin a privileged page')
    # Open the real save menu while the tab still has a web URL. Before the
    # user clicks Save, the tab changes to a privileged page (no UI refresh).
    candidate=page.evaluate("harness.addRaw({url:'https://stale.example/',title:'Stale tab'})")
    row(candidate['id']).wait_for();row(candidate['id']).locator('.ws-main').click(button='right')
    save=page.get_by_role('menuitem',name='Save to bookmarks',exact=True);save.wait_for()
    page.evaluate('tid=>harness.setUrlSilently(tid,"about:config")',candidate['id'])
    before_tree=page.evaluate('harness.tree()');save.click()
    page.locator('.ws-error').filter(has_text='Only HTTP(S) pages can be saved').wait_for()
    assert page.evaluate('harness.tree()')==before_tree
    assert bm(candidate['id']).count()==0
    assert page.evaluate('harness.diagnostics()')['source']=='sidebar-menu'
    print('PASS: actual right-click menu cannot save a page that became privileged after menu opened')
    # External native bookmark operations remain untouched.
    result=page.evaluate('id=>harness.nativeSave(id,"about:config")',nested_id)[0]
    assert result['parentId']==nested_id
    print('PASS: no unsolicited relocation of externally created bookmarks')
    # Use actual Chromium mouse-driven HTML5 drag events (not synthesized
    # drop handlers), then inspect native bookmark order and attachment state.
    page.set_viewport_size({'width':420,'height':1800})
    page.locator('#workspace-content').evaluate('(e)=>e.scrollTop=0')
    rid=page.evaluate('harness.tree().then(t=>t.id)')
    anchor_b=page.evaluate('id=>harness.nativeSave(id,"https://root-anchor.example/")',rid)[0]
    ordinary=page.evaluate("harness.add('Ordinary target')")
    candidate=page.evaluate("harness.add('Root drag')")
    row(candidate['id']).wait_for()
    def mouse_drop(source,target,fraction,inside=False):
        source=page.locator(source);target=page.locator(target)
        source.scroll_into_view_if_needed();target.scroll_into_view_if_needed()
        a=source.bounding_box();b=target.bounding_box()
        assert a and b,(source,target)
        sx=a['x']+min(55,a['width']/2);sy=a['y']+a['height']/2
        tx=b['x']+min(90,b['width']/2);ty=b['y']+b['height']*fraction
        page.mouse.move(sx,sy);page.mouse.down();page.mouse.move(sx+12,sy,steps=3)
        try:
            page.mouse.move(tx,ty,steps=12);page.mouse.move(tx+1,ty);page.mouse.move(tx,ty)
            if inside:assert target.evaluate('(e)=>e.classList.contains("ws-drop-inside")')
            else:
                line=page.locator('.ws-insertion-line');line.wait_for()
                assert line.evaluate('(e)=>getComputedStyle(e).height')=='3px'
                assert page.locator('.ws-drop').count()==0
        finally:page.mouse.up()
        page.locator('.ws-insertion-line').wait_for(state='detached')
    def leaf(bid):return f'[data-bookmark-id="{bid}"]'
    def ordinary_row(tid):return f'#workspace-tabs [data-tab-id="{tid}"]'
    mouse_drop(f'[data-tab-id="{candidate["id"]}"] .ws-main',leaf(anchor_b['id']),.1)
    bm(candidate['id']).wait_for();s=page.evaluate('harness.state()');bid=next(t['bookmarkId'] for t in s['tabs'] if t['id']==candidate['id'])
    root_children=page.evaluate('harness.tree().then(t=>t.children.map(n=>n.id))');assert root_children.index(bid)==root_children.index(anchor_b['id'])-1
    print('PASS: real pointer drag ordinary tab to top-level bookmark insertion line')
    mouse_drop(f'{leaf(bid)} .ws-main',ordinary_row(ordinary['id']),.1)
    page.locator(ordinary_row(candidate['id'])).wait_for();s=page.evaluate('harness.state()')
    assert next(t for t in s['tabs'] if t['id']==candidate['id'])['bookmarkId'] is None
    assert bid not in page.evaluate('harness.tree().then(t=>t.children.map(n=>n.id))')
    assert next(t['index'] for t in s['tabs'] if t['id']==candidate['id'])==next(t['index'] for t in s['tabs'] if t['id']==ordinary['id'])-1
    page.evaluate("harness.command('undo')");bm(candidate['id']).wait_for()
    print('PASS: real pointer drag live bookmark back to ordinary list; original tab preserved; undo restores exact ID')
    mouse_drop(f'{leaf(anchor_b["id"])} .ws-main',ordinary_row(ordinary['id']),.1)
    page.wait_for_function("()=>!document.querySelector('[data-bookmark-id=\"'+"+json.dumps(anchor_b['id'])+"+'\"]')")
    s=page.evaluate('harness.state()');opened=next(t for t in s['tabs'] if t['url']==anchor_b['url'])
    assert opened['discarded'] and opened['bookmarkId'] is None
    page.evaluate("harness.command('undo')");bm(opened['id']).wait_for()
    print('PASS: real pointer drag unopened bookmark to ordinary tray without duplicate loading; undo restores saved ID')
    fresh=page.evaluate("harness.add('Divider root')");row(fresh['id']).wait_for()
    mouse_drop(f'[data-tab-id="{fresh["id"]}"] .ws-main','.ws-divider',.2)
    bm(fresh['id']).wait_for();s=page.evaluate('harness.state()');saved=next(t['bookmarkId'] for t in s['tabs'] if t['id']==fresh['id'])
    assert page.evaluate('harness.tree().then(t=>t.children.at(-1).id)')==saved
    print('PASS: real pointer drop on divider appends to bookmark root')
    await_folder=page.evaluate("harness.command('folder',{name:'Drag destination'}).then(()=>harness.tree()).then(t=>t.children.find(n=>n.title==='Drag destination'))")
    to_folder=page.evaluate("harness.add('Nested drag')");row(to_folder['id']).wait_for()
    mouse_drop(f'[data-tab-id="{to_folder["id"]}"] .ws-main',leaf(await_folder['id']),.5,inside=True)
    bm(to_folder['id']).wait_for();s=page.evaluate('harness.state()');nested_bid=next(t['bookmarkId'] for t in s['tabs'] if t['id']==to_folder['id'])
    assert page.evaluate('harness.tree().then(t=>t.children.find(n=>n.title==="Drag destination").children[0].id)')==nested_bid
    mouse_drop(f'{leaf(nested_bid)} .ws-main',ordinary_row(ordinary['id']),.5,inside=True)
    page.locator(ordinary_row(to_folder['id'])).wait_for();s=page.evaluate('harness.state()');assert next(t for t in s['tabs'] if t['id']==to_folder['id'])['parentId']==ordinary['id']
    print('PASS: real pointer drop into nested folder and back into an ordinary tab tree')
    assert not errors,errors
    browser.close()
