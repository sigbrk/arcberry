"""Optional Chromium DOM smoke test; mocks Firefox APIs, not browser chrome.
Run: python tests/workspace/sidebar_ui_test.py (requires Playwright + Chromium).
"""
import json
import os
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[2]
source = root / 'src/workspace'
core = (source / 'core.mjs').read_text().replace('export ', '')
sidebar = (source / 'picker-view.mjs').read_text().split('\n', 1)[1].replace('export ', '') + '\n' + (source / 'sidebar.mjs').read_text().split('\n', 2)[2]
identity = 'firefox-default'
url = 'about:debugging#/runtime/this-firefox'

def tab(id, title, url, *, bookmark=None, parent=None, active=False):
    return dict(id=id, title=title, url=url, bookmarkId=bookmark, parentId=parent,
                active=active, cookieStoreId=identity, folded=False)

fixture = {
    'workspace': {'id': 'test', 'name': 'Project', 'containerId': identity,
                  'fresh': False, 'bookmarksVisible': True, 'expanded': ['folder', 'nested']},
    'root': {'id': 'root', 'children': [
        {'id': 'folder', 'title': 'Resources', 'children': [
            {'id': 'nested', 'title': 'Nested', 'children': [
                {'id': 'b1', 'title': 'Debugging', 'url': url},
                {'id': 'b2', 'title': 'Docs', 'url': 'https://docs.example/'}]},
            {'id': 'b3', 'title': 'Reference', 'url': 'https://reference.example/'}]},
        {'id': 'root-b', 'title': 'Root bookmark', 'url': 'https://root.example/'},
        {'id': 'root-live', 'title': 'Root live bookmark', 'url': 'https://live.example/'}]},
    'tabs': [tab(1, 'Ordinary', 'https://ordinary.example/', active=True),
             tab(2, 'Debugging', url, bookmark='b1'),
             tab(3, 'Docs changed', 'https://docs.example/changed', bookmark='b2'),
             tab(4, 'Child', 'https://child.example/', parent=3),
             tab(5, 'Ordinary child', 'https://other.example/', parent=1),
             tab(6, 'Root tab', 'https://tab.example/'),
             tab(7, 'Root live bookmark', 'https://live.example/', bookmark='root-live')],
    'undoAvailable': True, 'redoAvailable': True, 'domainRoutes': [],
    'identities': [{'name':'Work','cookieStoreId':'firefox-container-1','colorCode':'#4488ee'}], 'workspaces': [{'id':'other','name':'Research','status':'closed','containerId':identity,'updated':1}],
}
mock = r'''
const state = FIXTURE;
const listeners = [], calls = [];
const emit = () => listeners.forEach(fn=>fn({workspaceChanged:true,windowId:1}));
const toggle = () => {
  state.workspace.bookmarksVisible = !state.workspace.bookmarksVisible;
  if (!state.workspace.bookmarksVisible) state.tabs.forEach(t=>{if(t.bookmarkId&&!t.active&&!t.url.startsWith('about:'))t.discarded=true});
};
const activeSignal=tabId=>listeners.forEach(fn=>fn({workspaceActiveTab:true,windowId:1,workspaceId:state.workspace.id,tabId}));
window.harness = {calls, state, toggle:()=>{toggle();emit()}, emit, activeSignal, activationGate:null, clipboard:'', closeShortcut:async(windowId=1,activeTabId=state.tabs.find(t=>t.active)?.id)=>{for(const fn of listeners){const result=await fn({workspaceCloseShortcut:true,windowId,activeTabId});if(result!==undefined)return result}return null}, bookmarkShortcut:async()=>{for(const fn of listeners){const result=await fn({workspaceBookmarkShortcut:true,windowId:1,activeTabId:state.tabs.find(t=>t.active)?.id});if(result!==undefined)return result}return null}, reorderShortcut:async(windowId=1,activeTabId=state.tabs.find(t=>t.active)?.id)=>{for(const fn of listeners){const result=await fn({workspaceReorderShortcut:true,windowId,activeTabId});if(result!==undefined)return result}return null}, tabActionShortcut:async(activeTabId=state.tabs.find(t=>t.active)?.id)=>{for(const fn of listeners){const result=await fn({workspaceTabActionShortcut:true,windowId:1,activeTabId});if(result!==undefined)return result}return null}, closeResult:m=>listeners.forEach(fn=>fn({workspaceCommandResult:true,windowId:1,error:'',...m}))};
Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{harness.clipboard=text}}});
const browser = {
  windows:{getCurrent:async()=>({id:1,type:'normal',incognito:false,focused:true,tabs:state.tabs,...harness.windowChanges})},
  sidebarAction:{close:async()=>{}},
  runtime:{getURL:p=>'moz-extension://test/'+p, connect:({name})=>({onDisconnect:{addListener(){}},onMessage:{addListener(fn){harness.branchShortcut=tabId=>fn({workspaceSelectBranchShortcut:true,workspaceId:state.workspace.id,tabId});harness.pickerShortcut=(mode,activeTabId=state.tabs.find(t=>t.active)?.id,allowSelection=true)=>fn({workspacePickerShortcut:true,workspaceId:state.workspace.id,mode,activeTabId,allowSelection});harness.pickerStep=direction=>fn({workspacePickerStep:true,workspaceId:state.workspace.id,pickerId:harness.navigationOrder?.pickerId,direction})}},postMessage:message=>{harness.navigationOrder=message;harness.navigationPortName=name}}), openOptionsPage:async()=>{calls.push({openOptionsPage:true})}, onMessage:{addListener:fn=>listeners.push(fn)},
    onMessageExternal:{addListener:fn=>{harness.external=(patch={},sender={id:'reader@example.org',url:'moz-extension://reader/background.html'})=>
      fn({action:'getTabSelection',version:1,windowId:1,...patch},sender)}},
    sendMessage:async m=>{
      if(m.workspaceAction==='state'){harness.stateReads=(harness.stateReads??0)+1;return structuredClone(state);}
      calls.push(structuredClone(m));
      if(harness.folderWrite&&['folder','groupTabs','saveSelection'].includes(m.workspaceAction))await harness.folderWrite(m);
      if(m.workspaceAction==='exportBackup')return {text:JSON.stringify({format:'arcbery-workspaces',version:1})};
      if(m.workspaceAction==='importBackup')return {count:2};
      if(m.workspaceAction==='verifyBackup')return {count:2,checksummed:true};
      if(m.workspaceAction==='appearance')state.appearance=m.arg;
      if(m.workspaceAction==='rename')state.workspace.name=m.arg.name;
      if(m.workspaceAction==='folderColor'){state.folderColors??={};state.folderColors[m.arg.folderId]=m.arg.color}
      if(m.workspaceAction==='bulkImport')return {added:2,skipped:1};
      if(m.workspaceAction==='unloadFolder')return {unloaded:1,remaining:2};
      if(m.workspaceAction==='selectedTabAction'&&m.arg.action==='unload')return {unloaded:m.arg.includeDescendants?tabDescendants(state.tabs,[m.arg.tabId]).size:m.arg.tabIds.length,alreadyUnloaded:0,remaining:0,reasons:{}};
      if(m.workspaceAction==='closeSelection')return {closed:m.arg.tabIds.length,unloaded:1,remaining:0,reasons:{}};
      if(m.workspaceAction==='markdown')return {text:'- [Docs](<https://docs.example/>)'};
      if(m.workspaceAction==='protectTab')state.tabs.find(t=>t.id===m.arg.tabId).protected=m.arg.protected;
      if(m.workspaceAction==='unloadPolicy')state.workspace.unloadMinutes=m.arg.minutes;
      if(m.workspaceAction==='dismissRestoreNotice')delete state.workspace.restoreNotice;
      if(m.workspaceAction==='toggle')toggle();
      if(m.workspaceAction==='activate'){
        state.tabs.forEach(t=>{t.active=t.id===m.arg.tabId;if(t.active)t.discarded=false});
        activeSignal(m.arg.tabId);emit();
        if(harness.activationGate?.tabId===m.arg.tabId)await new Promise(resolve=>{harness.activationGate.release=resolve});
      }
      if(m.workspaceAction==='expand'){const id=m.arg.bookmarkId, list=state.workspace.expanded;state.workspace.expanded=list.includes(id)?list.filter(x=>x!==id):[...list,id]}
      if(m.workspaceAction==='foldTab'){const t=state.tabs.find(t=>t.id===m.arg.tabId);t.folded=!t.folded}
      emit();return true;
    }}
};
'''.replace('FIXTURE', json.dumps(fixture))

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH', '/usr/bin/chromium'),
                               headless=True, args=['--no-sandbox', '--disable-dev-shm-usage'])
    page = browser.new_page(viewport={'width': 360, 'height': 780})
    page.set_default_timeout(5000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    # Verify startup and live surfaces using the actual standalone HTML.
    startup=browser.new_page()
    startup.set_viewport_size({'width':360,'height':780})
    preview_html=(root/'preview/sidebar.html').read_text()
    startup.set_content(preview_html.replace('<link rel="stylesheet" href="workspace/sidebar.css">','<style>'+(source/'sidebar.css').read_text()+'</style>').replace('<script type="module" src="workspace/sidebar.mjs"></script>',''))
    for scheme in ('dark','light'):
        startup.emulate_media(color_scheme=scheme)
        assert startup.evaluate("getComputedStyle(document.documentElement).backgroundColor")=='rgba(0, 0, 0, 0)'
        assert startup.evaluate("getComputedStyle(document.body).backgroundColor")=='rgba(0, 0, 0, 0)'
        assert startup.evaluate("getComputedStyle(document.body,'::before').borderRadius")=='8px'
        assert startup.evaluate("getComputedStyle(document.body,'::before').backgroundColor")==('rgb(32, 34, 38)' if scheme=='dark' else 'rgb(243, 244, 246)')
    startup.close()
    page.set_content('<style>'+(source/'sidebar.css').read_text()+'</style><div id="workspace-shell" hidden></div>')
    page.evaluate('''()=>{const storage=new Map();Object.defineProperty(window,'sessionStorage',{value:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)}})}''')
    page.evaluate('async()=>{\n'+core+'\n'+mock+'\n'+sidebar+'\n}')
    page.locator('.ws-identity').wait_for()
    assert page.locator('#workspace-shell').evaluate("e=>getComputedStyle(e).borderRadius")=='8px'
    assert page.locator('#workspace-shell').evaluate("e=>getComputedStyle(e).overflow")=='hidden'
    assert page.evaluate("getComputedStyle(document.documentElement).backgroundColor")=='rgba(0, 0, 0, 0)'
    assert page.evaluate("getComputedStyle(document.body).backgroundColor")=='rgba(0, 0, 0, 0)'
    print('PASS: rounded startup and live sidebar, transparent native panel corners')
    assert page.locator('.ws-header,.ws-title,.ws-search,.ws-section-head,.ws-row-action').count() == 0
    assert page.locator('.ws-workspace-header .ws-workspace-name').inner_text()=='Project'
    assert page.locator('.ws-workspace-header .ws-identity').count()==1
    def assert_contextual_accent(panel):
        panel.wait_for()
        assert panel.evaluate("e=>e.parentElement.classList.contains('ws-context-overlay')&&getComputedStyle(e.parentElement).position==='absolute'&&!document.querySelector('#workspace-content').contains(e)")
        original_scheme=page.evaluate("matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'")
        try:
            for scheme, palette in [
                ('dark', ['rgb(61, 30, 123)', 'rgb(164, 123, 235)', 'rgb(236, 222, 255)']),
                ('light', ['rgb(237, 229, 255)', 'rgb(120, 80, 196)', 'rgb(50, 21, 104)'])]:
                page.emulate_media(color_scheme=scheme)
                actual=panel.evaluate('e=>{const s=getComputedStyle(e);return [s.backgroundColor,s.borderTopColor,s.color,s.borderTopWidth,s.borderTopStyle]}')
                assert actual == palette+['1px','solid'], (scheme, actual)
                for field in panel.evaluate("""e=>[...e.querySelectorAll('input,select,textarea')].map(field=>{
                    const s=getComputedStyle(field);
                    return {border:[s.borderTopColor,s.borderTopWidth,s.borderTopStyle],
                        focused:field===document.activeElement,outline:s.outlineStyle,fill:s.backgroundColor};
                })"""):
                    assert field['border']==[palette[1],'1px','solid'], (scheme,field)
                    if field['focused']:
                        assert field['outline']=='none', (scheme,field)
                        assert field['fill'] not in (palette[0],'rgba(0, 0, 0, 0)'), (scheme,field)
        finally:
            page.emulate_media(color_scheme=original_scheme)
    assert (root/'preview/workspace/sidebar.css').read_bytes() == (source/'sidebar.css').read_bytes()
    assert (root/'preview/workspace/sidebar.mjs').read_bytes() == (source/'sidebar.mjs').read_bytes()
    # Query the actual multi-selection, including a live bookmark but excluding an unopened one.
    page.locator('.ws-content').focus()
    page.keyboard.press('Escape')
    for selector in ('[data-tab-id="1"]','[data-tab-id="3"]','[data-bookmark-id="root-b"]'):
        page.locator(selector+' .ws-main').click(modifiers=['Meta'])
    assert page.evaluate("harness.external()")=={'version':1,'tabIds':[1,3]}
    for patch in [{'windowId':2},{'version':2},{'action':'closeSelection'}]:
        assert page.evaluate("patch=>harness.external(patch)",patch) is None
    for sender in [{},{'id':'reader','url':'https://example.org'},{'id':'reader','url':'moz-extension://reader/page','tab':{'id':1}}]:
        assert page.evaluate("sender=>harness.external({},sender)",sender) is None
    for changes in [{'focused':False},{'incognito':True},{'type':'popup'}]:
        assert page.evaluate("changes=>{harness.windowChanges=changes;return harness.external()}",changes) is None
    assert page.evaluate("()=>{harness.windowChanges={tabs:[{id:3}]};return harness.external()}")=={'version':1,'tabIds':[3]}
    page.evaluate("delete harness.windowChanges")
    page.keyboard.press('Escape')
    assert page.evaluate("harness.external()")=={'version':1,'tabIds':[]}
    print('PASS: external selection is read-only and window scoped')
    if '--selection-api' in sys.argv:
        assert not errors, errors
        browser.close()
        sys.exit(0)
    # Keep one native activation reply pending while switching away. A
    # loading-driven passive refresh between down/up must not lose the click.
    page.evaluate("harness.activationGate={tabId:6};harness.state.tabs.find(t=>t.id===6).loading=true;harness.emit()")
    page.locator('[data-tab-id="6"] .ws-main').click()
    page.wait_for_function("typeof harness.activationGate.release==='function'")
    page.locator('[data-tab-id="6"].ws-active').wait_for()
    other=page.locator('[data-tab-id="1"] .ws-main')
    other.scroll_into_view_if_needed()
    box=other.bounding_box()
    page.mouse.move(box['x']+box['width']/2,box['y']+box['height']/2)
    page.mouse.down()
    page.evaluate("harness.state.tabs.find(t=>t.id===6).title='Still loading';harness.emit()")
    page.wait_for_timeout(180)
    page.mouse.up()
    page.wait_for_function("harness.state.tabs.find(t=>t.id===1).active")
    page.locator('[data-tab-id="1"].ws-active').wait_for()
    page.evaluate("harness.activationGate.release();harness.activationGate=null;harness.state.tabs.find(t=>t.id===6).title='Root tab';harness.state.tabs.find(t=>t.id===6).loading=false;harness.emit()")
    page.wait_for_timeout(180)
    assert page.locator('[data-tab-id="1"].ws-active').count()==1
    assert page.locator('[data-tab-id="6"].ws-active').count()==0
    print('PASS: click away during pending activation and loading refresh; late reply cannot restore old highlight')
    # Published navigation order includes nested live rows, omits folder
    # headers and unopened bookmarks, and exactly matches the rendered order.
    page.wait_for_function("""() => {
      const order = [...document.querySelectorAll('#workspace-content [data-tab-id]')].map(e=>Number(e.dataset.tabId));
      return harness.navigationPortName==='arcbery-visible-navigation' &&
        JSON.stringify(harness.navigationOrder?.tabIds)===JSON.stringify(order);
    }""")
    assert page.evaluate("harness.navigationOrder.tabIds").index(4) < page.evaluate("harness.navigationOrder.tabIds").index(6)
    assert page.evaluate('harness.navigationOrder.activeTabId')==1
    print('PASS: keyboard walker receives the actual logical sidebar order')

    # Loaded state applies consistently to cached/native icons, ordinary tabs,
    # attached bookmarks and no-icon fallbacks, independently of selection.
    status_icon='data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="18" height="18"%3E%3Crect width="18" height="18" fill="%234589ef"/%3E%3C/svg%3E'
    page.evaluate("""icon=>{
      const s=harness.state;
      s.favicons={'https://root.example':icon};
      for(const t of s.tabs)if([1,3,6,7].includes(t.id))t.favIconUrl=icon;
      s.tabs.find(t=>t.id===3).discarded=true;
      s.tabs.find(t=>t.id===6).discarded=true;
      s.tabs.find(t=>t.id===5).discarded=true;
      harness.emit();
    }""",status_icon)
    def assert_icon_state(selector, unloaded, image=True):
        row=page.locator(selector)
        icon=row.locator('.ws-page-icon')
        icon.wait_for()
        page.wait_for_function("""([selector,unloaded])=>{
          const e=document.querySelector(selector+' .ws-page-icon');
          return !!e&&e.classList.contains('ws-page-unloaded')===unloaded;
        }""",arg=[selector,unloaded])
        if image: row.locator('.ws-favicon:not([hidden])').wait_for()
        assert icon.evaluate('e=>getComputedStyle(e).opacity')==('0.45' if unloaded else '1')
        assert icon.evaluate('e=>getComputedStyle(e).filter')==('grayscale(1)' if unloaded else 'none')
        assert row.locator('.ws-bookmark-status').count()==0
    original_scheme=page.evaluate("matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'")
    for scheme in ('dark','light'):
        page.emulate_media(color_scheme=scheme)
        assert_icon_state('[data-tab-id="1"]',False)
        assert_icon_state('[data-tab-id="7"]',False)
        assert_icon_state('[data-tab-id="3"]',True)
        assert_icon_state('[data-tab-id="6"]',True)
        assert_icon_state('[data-tab-id="5"]',True,False)
        assert_icon_state('[data-bookmark-id="root-b"]',True)
        assert_icon_state('[data-bookmark-id="b3"]',True,False)
    # A discarded tab brightens when Firefox loads it again, without a dot.
    page.evaluate("harness.state.tabs.find(t=>t.id===3).discarded=false;harness.emit()")
    assert_icon_state('[data-tab-id="3"]',False)
    # Closing an attached bookmark must not brighten its cached favicon.
    page.evaluate("""icon=>{harness.state.favicons['https://live.example']=icon;
      harness.state.tabs=harness.state.tabs.filter(t=>t.id!==7);harness.emit()}""",status_icon)
    assert_icon_state('[data-bookmark-id="root-live"]',True)
    page.evaluate("""fixture=>{Object.assign(harness.state,fixture);delete harness.state.favicons;harness.emit()}""",fixture)
    page.wait_for_function("!!document.querySelector('[data-tab-id=\"7\"]')&&!document.querySelector('.ws-page-unloaded .ws-favicon:not([hidden])')")
    page.emulate_media(color_scheme=original_scheme)
    print('PASS: consistent unloaded favicon and fallback styling, no redundant live dots')
    # Default-following and fixed bookmark titles share the same label path.
    page.evaluate("""()=>{harness.state.bookmarkPageTitles={'b2':'Renamed conversation'};
      harness.state.tabs.find(t=>t.id===3).title='Renamed conversation';
      harness.state.tabs.find(t=>t.id===7).title='Underlying title changed';
      harness.emit()}""")
    page.wait_for_function("""document.querySelector('[data-tab-id="3"] .ws-main')?.textContent==='Renamed conversation'""")
    assert page.locator('[data-tab-id="7"] .ws-main').inner_text()=='Root live bookmark'
    page.evaluate("""()=>{harness.state.bookmarkPageTitles={'b2':'Second conversation title'};harness.emit()}""")
    page.wait_for_function("""document.querySelector('[data-tab-id="3"] .ws-main')?.textContent==='Second conversation title'""")
    # Shift-click closes just the clicked subtree, even if there is a range.
    page.locator('.ws-content').focus()
    page.keyboard.press('Escape')
    for tid in (1,3):
        page.locator(f'[data-tab-id="{tid}"] .ws-main').click(modifiers=['Meta'])
    assert page.locator('[data-tab-id="1"].ws-selected').count()==1
    assert page.locator('[data-tab-id="3"].ws-selected').count()==1
    page.evaluate("harness.state.tabs.find(t=>t.id===4).protected=true;harness.emit()")
    page.locator('[data-tab-id="4"] .ws-protection.ws-protected').wait_for()
    for tid in (1,3):
        row=page.locator(f'[data-tab-id="{tid}"]')
        row.scroll_into_view_if_needed();row.hover()
        if tid==3: page.once('dialog',lambda dialog: dialog.accept())
        row.locator('.ws-tab-close').click(modifiers=['Shift'])
        page.wait_for_function("tid=>harness.calls.some(c=>c.workspaceAction==='closeTab'&&c.arg.tabId===tid&&c.arg.includeDescendants===true&&(tid!==3||c.arg.confirmed===true))",arg=tid)
    assert not page.evaluate("harness.calls.some(c=>c.workspaceAction==='closeSelection')")
    page.locator('.ws-content').focus();page.keyboard.press('Escape')
    page.evaluate("""fixture=>{Object.assign(harness.state,fixture);delete harness.state.bookmarkPageTitles;harness.calls.length=0;harness.emit()}""",fixture)
    page.wait_for_function("""document.querySelector('[data-tab-id="3"] .ws-main')?.textContent==='Docs'""")
    print('PASS: live title updates, fixed bookmark labels, and Shift-click branch closure')
    # Range selection from attached to unopened bookmarks must send exact
    # saved IDs (not the active native tab or the intervening folder).
    page.locator('.ws-content').focus();page.keyboard.press('Escape')
    page.locator('[data-tab-id="3"] .ws-main').click(modifiers=['Meta'])
    page.locator('[data-tab-id="7"] .ws-main').click(modifiers=['Shift'])
    selection=page.evaluate('harness.bookmarkShortcut()')
    assert selection['workspaceId']=='test'
    assert set(selection['bookmarkIds'])=={'b2','b3','root-b','root-live'}
    page.locator('[data-tab-id="7"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Unload 3 tabs',exact=True).click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='selectedTabAction'&&c.arg.action==='unload'&&c.arg.tabIds.length===3)")
    page.locator('.ws-content').focus();page.keyboard.press('Escape')
    page.locator('[data-tab-id="1"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Unload tab',exact=True).click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='selectedTabAction'&&c.arg.action==='unload'&&c.arg.tabIds.length===1&&c.arg.tabIds[0]===1)")
    page.locator('.ws-content').focus();page.keyboard.press('Escape')
    page.evaluate('harness.calls.length=0')
    print('PASS: range Cmd+D routes saved page IDs and unload menu targets selected live tabs')
    # The same remapped command pins an ordinary-only range rather than
    # ignoring it or acting on just the native active tab.
    page.locator('[data-tab-id="1"] .ws-main').click(modifiers=['Meta'])
    page.locator('[data-tab-id="6"] .ws-main').click(modifiers=['Shift'])
    selection=page.evaluate('harness.bookmarkShortcut()')
    assert selection['workspaceId']=='test'
    assert set(selection['tabIds'])=={1,5,6}
    assert {row['id'] for row in selection['expectedTree']}=={1,5,6}
    assert 'bookmarkIds' not in selection
    # Preserve unpin priority for a mixed selection.
    page.locator('[data-tab-id="7"] .ws-main').click(modifiers=['Meta'])
    mixed=page.evaluate('harness.bookmarkShortcut()')
    assert mixed['bookmarkIds']==['root-live'] and 'tabIds' not in mixed
    page.locator('[data-tab-id="7"] .ws-main').click(modifiers=['Meta'])
    page.evaluate("selection=>harness.closeResult({pinResult:{saved:3,skippedBlank:0},workspaceId:selection.workspaceId,selectionKey:selection.selectionKey})",selection)
    assert page.locator('.ws-selected').count()==0
    page.locator('.ws-content').focus();page.keyboard.press('Escape')
    print('PASS: ordinary range Cmd+D routes exact live IDs and clears matching selection on success')
    def check_native_editor_selection(editor):
        # Real pointer events, not programmatic selectionRange changes.
        value = editor.input_value()
        assert len(value) >= 4
        assert editor.evaluate('e=>[e.selectionStart,e.selectionEnd]') == [0,len(value)]
        assert editor.evaluate('e=>getComputedStyle(e).userSelect') == 'text'
        box = editor.bounding_box()
        midpoint = editor.evaluate('''e=>{
            const style=getComputedStyle(e),ctx=document.createElement('canvas').getContext('2d');
            ctx.font=style.font;
            return Math.min(e.clientWidth-5,parseFloat(style.paddingLeft)+parseFloat(style.borderLeftWidth)+ctx.measureText(e.value.slice(0,Math.floor(e.value.length/2))).width);
        }''')
        editor.click(position={'x':midpoint,'y':box['height']/2})
        start,end=editor.evaluate('e=>[e.selectionStart,e.selectionEnd]')
        assert 0 < start == end < len(value), (value,start,end)
        # Drag-select text without triggering tab/folder dragging.
        box=editor.bounding_box()
        page.mouse.move(box['x']+midpoint,box['y']+box['height']/2)
        page.mouse.down()
        page.mouse.move(box['x']+3,box['y']+box['height']/2,steps=6)
        page.mouse.up()
        start,end=editor.evaluate('e=>[e.selectionStart,e.selectionEnd]')
        assert start < end < len(value), (value,start,end)
        assert editor.input_value()==value

    # Rename the header in place, not in a separate scrollable panel.
    header=page.locator('.ws-workspace-header')
    height=header.bounding_box()['height']
    page.locator('button.ws-workspace-name').click()
    editor=header.locator('input.ws-workspace-name')
    assert editor.evaluate('e=>e===document.activeElement')
    assert page.locator('.ws-rename-form').count()==0
    assert abs(header.bounding_box()['height']-height)<1
    check_native_editor_selection(editor)
    editor.fill('Renamed Project');editor.press('Enter')
    page.wait_for_function("document.querySelector('button.ws-workspace-name')?.textContent==='Renamed Project'")
    page.locator('button.ws-workspace-name').click()
    editor.fill('Cancelled');editor.press('Escape')
    page.wait_for_function("document.querySelector('button.ws-workspace-name')?.textContent==='Renamed Project'")
    assert not page.evaluate("harness.calls.some(c=>c.workspaceAction==='rename'&&c.arg.name==='Cancelled')")
    page.locator('button.ws-workspace-name').click()
    editor.fill('Project');page.locator('#workspace-content').focus()
    page.wait_for_function("document.querySelector('button.ws-workspace-name')?.textContent==='Project'")
    print('PASS: inline header rename, Enter/blur commit, Escape cancellation, stable header height')
    # New and nested folder prompts float below the fixed header. Preserve
    # a draft across passive refresh without changing the list layout.
    page.get_by_role('button',name='Workspace options').click()
    page.get_by_role('menuitem',name='Create folder…').click()
    folder_form=page.locator('.ws-folder-form')
    assert_contextual_accent(folder_form)
    assert folder_form.evaluate("e=>e===e.parentElement.firstElementChild&&document.querySelector('.ws-workspace-header').nextElementSibling===e.parentElement.parentElement")
    folder_name=folder_form.get_by_placeholder('Folder name')
    assert folder_name.evaluate('e=>e===document.activeElement')
    folder_name.fill('Root folder test')
    page.locator('#workspace-content').focus()
    page.evaluate("harness.state.tabs.find(t=>t.id===6).title='Refreshed root tab';harness.emit()")
    page.wait_for_function("document.querySelector('[data-tab-id=\"6\"] .ws-main')?.textContent==='Refreshed root tab'")
    assert folder_name.input_value()=='Root folder test'
    folder_form.locator('button[type=submit]').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='folder'&&c.arg.name==='Root folder test'&&c.arg.parentId==='root')")
    folder_form.wait_for(state='detached')
    page.evaluate("harness.state.tabs.find(t=>t.id===6).title='Root tab';harness.emit()")
    page.locator('[data-bookmark-id="nested"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Create folder…').click()
    assert_contextual_accent(folder_form)
    folder_name.fill('Cancelled nested folder');folder_name.press('Escape')
    folder_form.wait_for(state='detached')
    assert not page.evaluate("harness.calls.some(c=>c.workspaceAction==='folder'&&c.arg.name==='Cancelled nested folder')")
    page.locator('[data-bookmark-id="nested"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Create folder…').click()
    folder_name.fill('Nested folder test');folder_name.press('Enter')
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='folder'&&c.arg.name==='Nested folder test'&&c.arg.parentId==='nested')")
    folder_form.wait_for(state='detached')
    page.locator('#workspace-content').focus();page.keyboard.press('Escape')
    print('PASS: contextual root/nested folder creation, focus, refresh persistence and Escape')
    page.get_by_role('button',name='Workspace options').click()
    page.get_by_role('menuitem',name='Redo last Arcbery action').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='redo')")
    page.locator('#workspace-content').focus();page.keyboard.press('Control+Shift+Z')
    page.wait_for_function("harness.calls.filter(c=>c.workspaceAction==='redo').length===2")
    page.wait_for_timeout(120)
    assert page.locator('.ws-tab .ws-main').first.evaluate('(e)=>getComputedStyle(e).fontSize') == '15px'
    assert page.locator('.ws-tab').first.evaluate('(e)=>e.getBoundingClientRect().height') >= 34
    assert page.locator('.ws-tree-elbow').count() >= 5
    assert page.locator('.ws-tree-trunk').count() >= 2
    assert page.locator('.ws-tree-stem').count() >= 3
    assert page.locator('.ws-folder-icon').count() == 2
    assert page.locator('.ws-folder-icon').first.evaluate('(e)=>e.getBoundingClientRect().width') == 20
    assert page.locator('.ws-folder-toggle[aria-expanded="true"]').count() == 2
    assert page.locator('.ws-divider').evaluate('(e)=>e.getBoundingClientRect().height') >= 3
    print('PASS: minimal layout, larger rows, tree guides, prominent folder icons and divider')
    # Range selection on initial open, icons, blank row areas, disclosures.
    def selected_keys():
        return set(page.locator('[data-selection-key][aria-selected="true"]').evaluate_all('(rows)=>rows.map(r=>r.dataset.selectionKey)'))
    page.locator('#workspace-content').focus();page.keyboard.press('Escape')
    before=page.evaluate('harness.calls.length')
    page.locator('[data-tab-id="6"] .ws-page-icon').click(modifiers=['Shift'])
    assert selected_keys()=={'t:1','t:5','t:6'}, selected_keys()
    page.locator('[data-tab-id="5"] .ws-main').click(modifiers=['Shift'])
    assert selected_keys()=={'t:1','t:5'}, selected_keys()
    page.locator('[data-tab-id="6"]').click(position={'x':2,'y':10},modifiers=['Meta'])
    assert selected_keys()=={'t:1','t:5','t:6'}, selected_keys()
    page.locator('[data-tab-id="1"] .ws-tab-toggle').click(modifiers=['Meta'])
    assert selected_keys()=={'t:5','t:6'}, selected_keys()
    page.locator('[data-tab-id="1"] .ws-tab-toggle').click(modifiers=['Meta','Shift'])
    assert selected_keys()=={'t:1','t:5','t:6'}, selected_keys()
    assert page.evaluate('harness.calls.length')==before
    page.locator('[data-bookmark-id="folder"] .ws-folder-toggle').dblclick(modifiers=['Shift'])
    assert page.locator('[data-bookmark-id="folder"]').get_attribute('aria-selected')=='true'
    assert page.locator('[data-bookmark-id="folder"] .ws-folder-toggle').get_attribute('aria-expanded')=='true'
    assert page.locator('.ws-inline-edit').count()==0
    assert page.evaluate('harness.calls.length')==before
    print('PASS: active-tab anchor, shrinking range, Cmd addition, row and disclosure selection without navigation')
    page.locator('[data-tab-id="6"] .ws-page-icon').click()
    page.locator('[data-tab-id="6"].ws-active').wait_for()
    page.wait_for_timeout(150)
    page.evaluate("()=>{harness.state.tabs.forEach(t=>t.active=t.id===1);harness.emit()}")
    page.locator('[data-tab-id="1"].ws-active').wait_for()
    assert selected_keys()=={'t:1'}, selected_keys()
    page.locator('[data-tab-id="6"] .ws-main').click(modifiers=['Shift'])
    assert selected_keys()=={'t:1','t:5','t:6'}, selected_keys()
    page.evaluate("()=>{harness.state.tabs.forEach(t=>t.active=t.id===5);harness.emit()}")
    page.locator('[data-tab-id="5"].ws-active').wait_for()
    assert selected_keys()=={'t:1','t:5','t:6'}, selected_keys()
    page.evaluate("()=>{harness.state.tabs.forEach(t=>t.active=t.id===1);harness.emit()}")
    page.locator('[data-tab-id="1"].ws-active').wait_for()
    page.locator('#workspace-content').focus();page.keyboard.press('Escape')
    print('PASS: plain icon click, external activation anchor tracking, persistent explicit range')
    # Modifier clicks must claim keyboard focus even when a native button
    # click does not focus the button (e.g. on macOS).
    page.evaluate("""()=>{
        document.querySelector('#workspace-content').blur();
        const prevent=e=>{if(e.shiftKey||e.metaKey||e.ctrlKey)e.preventDefault()};
        document.addEventListener('mousedown',prevent,true);
        harness.endNoClickFocus=()=>document.removeEventListener('mousedown',prevent,true);
    }""")
    page.locator('[data-tab-id="6"] .ws-main').click(modifiers=['Shift'])
    assert selected_keys()=={'t:1','t:5','t:6'}, selected_keys()
    assert page.evaluate('document.activeElement.id')=='workspace-content'
    target=page.evaluate('harness.closeShortcut()')
    assert set(target['tabIds'])=={1,5,6} and not target['bookmarkIds'],target
    page.evaluate("()=>{harness.state.tabs.find(t=>t.id===6).title='Focus redraw test';harness.emit()}")
    page.locator('[data-tab-id="6"] .ws-main').filter(has_text='Focus redraw test').wait_for()
    assert page.evaluate('document.activeElement.id')=='workspace-content'
    assert page.evaluate('harness.closeShortcut()')==target
    page.evaluate("()=>{harness.state.tabs.find(t=>t.id===6).title='Root tab';harness.emit();harness.endNoClickFocus()}")
    page.locator('[data-tab-id="6"] .ws-main').filter(has_text='Root tab').wait_for()
    page.keyboard.press('Escape')
    assert not selected_keys()
    print('PASS: range close shortcut retains selection focus across redraws without native click focus')
    # Compare actual layout coordinates, not just declared padding. Root rows
    # with and without children, live or closed, must share one title axis.
    def title_x(selector):
        return page.locator(selector+' .ws-main').bounding_box()['x']
    roots = ['[data-bookmark-id="folder"]','[data-bookmark-id="root-b"]',
             '[data-bookmark-id="root-live"]','[data-tab-id="1"]','[data-tab-id="6"]']
    xs = [title_x(s) for s in roots]
    assert max(xs)-min(xs) < 1, xs
    assert abs(title_x('[data-bookmark-id="nested"]')-title_x('[data-tab-id="5"]')) < 1
    assert abs(title_x('[data-bookmark-id="b1"]')-title_x('[data-bookmark-id="b2"]')) < 1
    assert abs(title_x('[data-tab-id="5"]')-xs[0]-17) < 1
    page.locator('[data-tab-id="1"] .ws-tab-toggle').click()
    page.locator('[data-tab-id="5"]').wait_for(state='detached')
    assert title_x('[data-tab-id="1"]') == xs[0]
    page.locator('[data-tab-id="1"] .ws-tab-toggle').click()
    page.locator('[data-tab-id="5"]').wait_for()
    print('PASS: identical title alignment for all node types; children only add tree-depth indentation')
    # Measure the actual painted icon and title positions for every row kind,
    # not just the slot. Switching selection or drop state must not move them.
    def check_icon_geometry():
        page.evaluate("""()=>{
          const shell=document.querySelector('#workspace-shell');
          const rows=[...shell.querySelectorAll('.ws-tree-row')];
          const savedStyle=shell.style.cssText;
          const geometry=row=>{
            const r=row.getBoundingClientRect(),
              i=row.querySelector('.ws-folder-icon,.ws-favicon:not([hidden]),.ws-favicon-fallback:not([hidden]),.ws-icon:not([hidden])').getBoundingClientRect(),
              t=row.querySelector('.ws-main').getBoundingClientRect();
            return {x:i.left+i.width/2-r.left,y:i.top+i.height/2-r.top,
              title:t.left-r.left,right:i.right-r.left,height:r.height};
          };
          const near=(a,b,label)=>{if(Math.abs(a-b)>0.1)throw Error(`${label}: ${a} != ${b}`)};
          try {
            for(const height of [28,36,44,52]){
              shell.style.setProperty('--ws-row-height',height+'px');
              for(const step of [17,24]){
                shell.style.setProperty('--ws-tree-step',step+'px');
                const titles=new Map();
                for(const row of rows){
                  const depth=Number(row.style.getPropertyValue('--ws-depth'));
                  const original=row.className;
                  const folder=row.classList.contains('ws-folder-row');
                  const states=folder?['','ws-selected','ws-active-branch','ws-selected ws-active-branch','ws-drop-inside']:['','ws-selected','ws-active','ws-active ws-selected','ws-active ws-drop-inside'];
                  try {
                    row.classList.remove('ws-selected','ws-active','ws-active-branch','ws-drop-inside');
                    const baseClass=row.className;
                    const base=geometry(row);
                    const guides=[...row.querySelectorAll('.ws-tree-guide')];
                    const guideGeometry=guide=>{
                      const rect=guide.getBoundingClientRect(),r=row.getBoundingClientRect();
                      return [rect.left-r.left,rect.top-r.top,rect.width,rect.height];
                    };
                    const baseGuides=guides.map(guideGeometry);
                    for(const state of states){
                      row.className=baseClass+(state?' '+state:'');
                      const g=geometry(row);
                      near(g.x,height/2+depth*step,'Icon center / pill cap');
                      near(g.y,height/2,'Icon vertical center');
                      if(depth){
                        const paint=getComputedStyle(row,'::before');
                        near(parseFloat(paint.insetInlineStart),depth*step,'Highlight indentation');
                        if(getComputedStyle(row).isolation!=='isolate')throw Error('Nested row must contain its guide layers');
                        for(const guide of guides){
                          if(!(Number(getComputedStyle(guide).zIndex)<Number(paint.zIndex)))throw Error('Guide paints over the rounded highlight');
                        }
                      }else if(row.classList.contains('ws-nested'))throw Error('Root row incorrectly indented');
                      for(const [i,guide] of guides.entries())guideGeometry(guide).forEach((v,j)=>near(v,baseGuides[i][j],'Guide geometry changed'));
                      near(g.x,base.x,'Icon moved on state change');
                      near(g.title,base.title,'Title moved on state change');
                      if(g.title-g.right<5)throw Error('Insufficient icon/title clearance');
                      const titleAxis=g.title-depth*step;
                      if(titles.has(depth))near(titleAxis,titles.get(depth),'Title column');
                      else titles.set(depth,titleAxis);
                      const stem=row.querySelector('.ws-tree-stem');
                      if(stem){const axis=stem.getBoundingClientRect().left-row.getBoundingClientRect().left;near(axis,g.x,'Tree guide axis')}
                    }
                  }finally{row.className=original}
                }
              }
            }
          }finally{shell.style.cssText=savedStyle}
        }""")
    icon_data='data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20width=%2216%22%20height=%2216%22%3E%3Crect%20width=%2216%22%20height=%2216%22%20fill=%22red%22/%3E%3C/svg%3E'
    page.evaluate("""url=>{for(const id of [1,3,7])harness.state.tabs.find(t=>t.id===id).favIconUrl=url;harness.emit()}""",icon_data)
    for id in [1,3,7]:
        page.locator(f'[data-tab-id="{id}"] .ws-favicon:not([hidden])').wait_for()
    check_icon_geometry()
    print('PASS: shared icon/title alignment, exact root cap center, nesting, tree guides and selection invariance across row heights')
    # All highlight states must have the same geometry/palette at root and
    # nested depths; selection must never reintroduce a one-sided blue shadow.
    page.mouse.move(0, 0)
    for scheme, palette in [
        ('dark', {'active': ['rgb(61, 30, 123)', 'rgb(164, 123, 235)'],
                  'selected': ['rgb(48, 56, 70)', 'rgb(89, 105, 128)'],
                  'folder': ['rgb(64, 77, 100)', 'rgb(145, 169, 222)'],
                  'branch': ['rgb(49, 57, 71)', 'rgb(94, 115, 159)'],
                  'drop': 'rgb(52, 76, 120)'}),
        ('light', {'active': ['rgb(237, 229, 255)', 'rgb(120, 80, 196)'],
                   'selected': ['rgb(225, 230, 239)', 'rgb(155, 168, 190)'],
                   'folder': ['rgb(232, 237, 248)', 'rgb(122, 145, 200)'],
                   'branch': ['rgb(238, 242, 250)', 'rgb(188, 201, 229)'],
                   'drop': 'rgb(205, 221, 248)'})]:
        page.emulate_media(color_scheme=scheme)
        page.evaluate("""palette=>{
          const shell=document.querySelector('#workspace-shell'),
            count=shell.querySelector('.ws-selection-count'),
            originalHidden=count.hidden,
            originalStyle=shell.style.cssText;
          try {
            count.hidden=false;
            for(const height of [28,36,52]){
              shell.style.setProperty('--ws-row-height',height+'px');
              for(const [selector,folder,nested] of [
                ['[data-tab-id="6"]',false,false], ['[data-tab-id="3"]',false,true],
                ['[data-bookmark-id="root-b"]',false,false],
                ['[data-bookmark-id="b3"]',false,true],
                ['[data-bookmark-id="folder"]',true,false], ['[data-bookmark-id="nested"]',true,true]]){
                const row=shell.querySelector(selector);
                if(!row||row.classList.contains('ws-nested')!==nested)throw Error('Missing expected row '+selector);
                const original=row.className;
                try {
                  row.classList.remove('ws-selected','ws-active','ws-active-branch','ws-drop-inside');
                  const base=row.className;
                  const states=folder?[['ws-selected','folder'],['ws-active-branch','branch'],
                    ['ws-selected ws-active-branch','folder']]:[
                    ['ws-selected','selected'],['ws-active','active'],['ws-active ws-selected','active']];
                  // Closed bookmarks do not become active; they share the selected-tab treatment.
                  for(const [classes,kind] of states){
                    if(kind==='active'&&!row.hasAttribute('data-tab-id'))continue;
                    row.className=base+' '+classes;
                    const s=getComputedStyle(row,nested?'::before':null);
                    const actual=[s.backgroundColor,s.outlineColor,s.outlineWidth,s.boxShadow];
                    const expected=[...palette[kind],'1px','none'];
                    if(actual.join('|')!==expected.join('|'))throw Error(selector+' '+classes+': '+actual+' != '+expected);
                    const radius=folder?height/3:999;
                    if(Math.abs(parseFloat(s.borderRadius)-radius)>.02)throw Error(selector+' radius '+s.borderRadius);
                    row.classList.add('ws-drop-inside');
                    const drop=getComputedStyle(row,nested?'::before':null);
                    if(drop.backgroundColor!==palette.drop||drop.outlineWidth!=='0px'||
                        !drop.boxShadow.includes('0px 0px 0px 2px')||drop.borderRadius!=='7px')
                      throw Error(selector+' drop highlight: '+drop.backgroundColor+' '+drop.outlineWidth+' '+drop.boxShadow+' '+drop.borderRadius);
                  }
                }finally{row.className=original}
              }
            }
          }finally{count.hidden=originalHidden;shell.style.cssText=originalStyle}
        }""", palette)
    print('PASS: root/nested highlights, both themes, density, multiselection and drop precedence')
    # A parent with nested folders and live descendants must really collapse.
    # Activating an ordinary child of an attached tab must not force it open.
    page.evaluate("()=>{harness.state.tabs.forEach(t=>t.active=t.id===4);harness.emit()}")
    page.locator('[data-tab-id="4"].ws-active').wait_for()
    parent = page.locator('[data-bookmark-id="folder"]')
    parent.locator('.ws-folder-toggle').click()
    page.locator('[data-bookmark-id="nested"]').wait_for(state='detached')
    assert parent.locator('.ws-folder-toggle').get_attribute('aria-expanded') == 'false'
    assert 'ws-active-branch' in parent.get_attribute('class')
    assert page.locator('[data-tab-id="3"]').count() == 0
    assert page.locator('[data-tab-id="4"].ws-active').count() == 1
    assert page.locator('[data-tab-id="4"]').evaluate('(e)=>e.style.getPropertyValue("--ws-depth")') == '1'
    assert page.evaluate("harness.state.tabs.some(t=>t.id===3)&&harness.state.tabs.some(t=>t.id===4&&t.active)")
    page.evaluate('harness.emit()')
    page.wait_for_timeout(150)
    assert parent.locator('.ws-folder-toggle').get_attribute('aria-expanded') == 'false'
    assert not page.evaluate("harness.calls.some(c=>c.workspaceAction==='closeTab')")
    page.evaluate("()=>{harness.state.tabs.forEach(t=>t.active=t.id===1);harness.emit()}")
    page.locator('[data-tab-id="1"].ws-active').wait_for()
    assert page.locator('[data-tab-id="4"]').count() == 1
    parent.locator('.ws-main').click()
    page.locator('[data-tab-id="4"]').wait_for(state='detached')
    assert parent.locator('.ws-folder-toggle').get_attribute('aria-expanded') == 'false'
    parent.locator('.ws-main').click()
    page.locator('[data-bookmark-id="nested"] .ws-folder-toggle[aria-expanded="true"]').wait_for()
    page.evaluate("()=>{harness.state.tabs.forEach(t=>t.active=t.id===4);harness.emit()}")
    page.locator('[data-tab-id="4"].ws-active').wait_for()
    nested = page.locator('[data-bookmark-id="nested"]')
    nested.locator('.ws-main').click()
    page.locator('[data-bookmark-id="b2"]').wait_for(state='detached')
    assert 'ws-active-branch' in nested.get_attribute('class')
    assert page.locator('[data-tab-id="4"].ws-active').count() == 1
    nested.locator('.ws-folder-toggle').click()
    page.locator('[data-bookmark-id="b2"]').wait_for()
    page.evaluate("()=>{harness.state.tabs.forEach(t=>t.active=t.id===1);harness.emit()}")
    page.locator('[data-tab-id="1"].ws-active').wait_for()
    print('PASS: active descendant peeks through collapsed ancestors, switch-away click collapses peek, next click expands')
    page.evaluate("()=>{harness.state.tabs.forEach(t=>t.active=t.id===3);harness.emit()}")
    page.locator('[data-tab-id="3"].ws-active').wait_for()
    parent.locator('.ws-folder-toggle').click()
    page.locator('[data-bookmark-id="nested"]').wait_for(state='detached')
    assert page.locator('[data-tab-id="3"].ws-active').count()==1
    assert page.locator('[data-tab-id="4"]').count()==0
    parent.locator('.ws-folder-toggle').click()
    page.locator('[data-bookmark-id="nested"]').wait_for()
    page.evaluate("()=>{harness.state.tabs.forEach(t=>t.active=t.id===1);harness.emit()}")
    page.locator('[data-tab-id="1"].ws-active').wait_for()
    print('PASS: direct live bookmark remains visible without its siblings or children')
    # Manage workspaces has an explicit nondestructive exit, plus Escape.
    for use_escape in (False, True):
        page.locator('.ws-identity').click(button='right')
        page.get_by_role('menuitem',name='Manage workspaces…').click()
        done = page.get_by_role('button',name='Done managing workspaces')
        done.wait_for()
        assert_contextual_accent(page.locator('.ws-launcher'))
        if use_escape:
            done.focus(); page.keyboard.press('Escape')
        else:
            done.click()
        page.locator('.ws-launcher').wait_for(state='detached')
        assert page.locator('[data-tab-id="1"].ws-active').is_visible()
    assert not page.evaluate("harness.calls.some(c=>['closeWorkspace','deleteWorkspace','restore'].includes(c.workspaceAction))")
    print('PASS: Done and Escape exit workspace management without changing workspace or tabs')
    page.mouse.move(0, 0)
    ordinary = page.locator('[data-tab-id="1"]')
    close = ordinary.locator('.ws-tab-close')
    assert close.evaluate('(e)=>getComputedStyle(e).opacity') == '1'
    assert close.evaluate('(e)=>getComputedStyle(e).pointerEvents') == 'auto'
    inactive_close = page.locator('[data-tab-id="6"] .ws-tab-close')
    assert inactive_close.evaluate('(e)=>getComputedStyle(e).opacity') == '0'
    assert inactive_close.evaluate('(e)=>getComputedStyle(e).pointerEvents') == 'none'
    # Hidden controls no longer reserve trailing width. The label's left edge
    # is unchanged, and visible actions still get their own space.
    inactive = page.locator('[data-tab-id="6"]')
    quiet = inactive.locator('.ws-main').bounding_box()
    bounds = inactive.bounding_box()
    assert bounds['x']+bounds['width']-quiet['x']-quiet['width'] <= 3
    inactive.hover()
    shown = inactive.locator('.ws-main').bounding_box()
    assert abs(shown['x']-quiet['x']) < 1 and quiet['width']-shown['width'] >= 46
    page.mouse.move(0, 0)
    inactive_close.focus()
    page.wait_for_function("getComputedStyle(document.activeElement).opacity==='1'")
    page.locator('#workspace-content').focus()
    original_width = ordinary.locator('.ws-main').bounding_box()['width']
    title_x_before = ordinary.locator('.ws-main').bounding_box()['x']
    ordinary.hover()
    assert close.evaluate('(e)=>getComputedStyle(e).opacity') == '1'
    assert original_width-ordinary.locator('.ws-main').bounding_box()['width'] >= 22
    assert ordinary.locator('.ws-main').bounding_box()['x'] == title_x_before
    close.click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='closeTab'&&c.arg.tabId===1)")
    page.mouse.move(0, 0)
    live = page.locator('[data-bookmark-id="b2"]')
    live.hover()
    assert live.locator('.ws-tab-close').evaluate('(e)=>getComputedStyle(e).opacity') == '1'
    live.locator('.ws-tab-close').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='closeTab'&&c.arg.tabId===3)")
    assert page.locator('[data-bookmark-id="b3"] .ws-tab-close').count() == 1
    print('PASS: visible active close button, hover-only inactive close buttons, reclaimed title width, stable title alignment')
    page.locator('.ws-bookmark .ws-main').filter(has_text='Docs').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='activate')")
    assert page.evaluate('harness.calls.at(-1).arg') == {'tabId':3,'bookmarkId':'b2'}
    assert not page.evaluate("harness.calls.some(c=>c.workspaceAction==='openBookmark')")
    page.wait_for_function("document.querySelector('[data-tab-id=\"3\"]')?.classList.contains('ws-active')")
    print('PASS: live bookmark activation')
    # The exact same native-style pill applies to a clicked (also selected)
    # live bookmark, ordinary tab, and the active bookmark in the collapsed tray.
    active_row = page.locator('[data-tab-id="3"].ws-active')
    def pill_style(row):
        # A queued sidebar refresh can replace a node between locator resolution
        # and the style read. Wait for the connected replacement in that case.
        for _ in range(5):
            result=row.evaluate('e=>{if(!e.isConnected)return null;const s=getComputedStyle(e,e.classList.contains("ws-nested")?"::before":null);return [s.backgroundColor,s.outlineColor,s.outlineWidth,s.borderRadius,s.boxShadow,getComputedStyle(e).color]}')
            if result and result[0]:return result
            page.wait_for_timeout(60)
        raise AssertionError('Could not measure active pill')
    page.mouse.move(0, 0)
    page.emulate_media(color_scheme='dark')
    dark = pill_style(active_row)
    assert dark[:5] == ['rgb(61, 30, 123)', 'rgb(164, 123, 235)', '1px', '999px', 'none'], dark
    page.emulate_media(color_scheme='light')
    light = pill_style(active_row)
    assert light[:5] == ['rgb(237, 229, 255)', 'rgb(120, 80, 196)', '1px', '999px', 'none'], light
    active_row.locator('.ws-main').hover()
    assert active_row.locator('.ws-main').evaluate('e=>getComputedStyle(e).backgroundColor') == 'rgba(0, 0, 0, 0)'
    assert pill_style(active_row) == light
    assert active_row.locator('.ws-tab-close').evaluate('e=>getComputedStyle(e).opacity') == '1'
    page.locator('[data-tab-id="6"] .ws-main').click(modifiers=['Control'])
    assert pill_style(active_row) == light
    selected_row = page.locator('[data-tab-id="6"].ws-selected:not(.ws-active)')
    assert selected_row.count() == 1
    assert pill_style(selected_row)[:5] == ['rgb(225, 230, 239)', 'rgb(155, 168, 190)', '1px', '999px', 'none']
    assert selected_row.locator('.ws-main').evaluate('e=>getComputedStyle(e).backgroundColor') == 'rgba(0, 0, 0, 0)'
    page.locator('[data-tab-id="6"] .ws-main').click(modifiers=['Control'])
    assert pill_style(active_row) == light
    active_row.evaluate('e=>e.classList.add("ws-drop-inside")')
    assert pill_style(active_row)[0] == 'rgb(205, 221, 248)'
    active_row.evaluate('e=>e.classList.remove("ws-drop-inside")')
    assert pill_style(active_row) == light
    page.mouse.move(0, 0)
    print('PASS: light/dark active pills, hover, multiselection and drop-target precedence')
    page.evaluate('harness.toggle()')
    page.locator('#workspace-shell.ws-shelf-collapsed').wait_for()
    assert page.locator('.ws-search,.ws-bookmarks,.ws-divider,.ws-section-head').count() == 0
    assert page.locator('#workspace-shell > *').count() == 2
    assert page.locator('#workspace-tabs [data-tab-id]').first.get_attribute('data-tab-id') == '3'
    assert page.locator('#workspace-tabs [data-tab-id="2"]').count() == 1
    assert pill_style(page.locator('#workspace-tabs [data-tab-id="3"]')) == light
    print('PASS: collapsed layout retains tabs and identity only')
    page.locator('.ws-identity').click(button='right')
    context=page.get_by_role('menu')
    show_bookmarks=page.get_by_role('menuitem',name='Show bookmarks')
    assert context.locator('[role=separator]').count() >= 2
    assert context.locator('[role=separator]:first-child,[role=separator]:last-child,[role=separator]+[role=separator]').count()==0
    assert context.locator('[role=menuitem][title]').count()==0
    assert show_bookmarks.bounding_box()['height']==24
    show_bookmarks.hover()
    original_scheme=page.evaluate("matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'")
    for scheme, highlight in [('light','rgb(20, 100, 210)'),('dark','rgb(35, 107, 218)')]:
        page.emulate_media(color_scheme=scheme)
        material=context.evaluate('''e=>{const s=getComputedStyle(e);return [s.borderRadius,s.paddingTop,s.boxSizing,s.backgroundColor,s.backdropFilter]}''')
        assert material[:3]==['11px','4px','border-box'], material
        if page.evaluate("CSS.supports('backdrop-filter','blur(1px)') && !matchMedia('(prefers-reduced-transparency: reduce)').matches"):
            assert material[3].startswith('rgba(') and 'blur(10px)' in material[4], material
        assert show_bookmarks.evaluate('''e=>{const s=getComputedStyle(e);return [s.borderRadius,s.backgroundColor,s.color]}''')==['6px',highlight,'rgb(255, 255, 255)']
        assert context.evaluate('''e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight}''')
    page.emulate_media(forced_colors='active')
    assert context.evaluate("e=>getComputedStyle(e).backdropFilter")=='none'
    page.emulate_media(color_scheme=original_scheme,forced_colors='none')
    show_bookmarks.click()
    page.locator('#workspace-bookmarks').wait_for()
    print('PASS: reopen shelf through identity context menu')
    page.locator('.ws-identity').click()
    page.get_by_role('menuitem',name='Work',exact=True).click()
    page.get_by_role('button',name='Confirm identity change').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='changeIdentity')")
    assert page.evaluate('harness.calls.at(-1).arg') == {'containerId':'firefox-container-1'}
    print('PASS: change identity through footer')
    page.locator('[data-tab-id="1"] .ws-main').click(modifiers=['Meta'])
    page.locator('[data-tab-id="5"] .ws-main').click(modifiers=['Meta'])
    page.locator('[data-tab-id="1"]').click(button='right')
    page.get_by_role('menuitem',name='Move to workspace…').click()
    transfer_panel=page.locator('.ws-workspace-picker')
    assert_contextual_accent(transfer_panel)
    page.get_by_role('combobox',name='Search workspaces').focus()
    assert_contextual_accent(transfer_panel)
    page.get_by_role('combobox',name='Search workspaces').fill('Research')
    page.locator('.ws-picker-result[data-workspace-id="other"]').click()
    page.get_by_role('button',name='Confirm workspace transfer').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='transfer')")
    assert page.evaluate('harness.calls.at(-1).arg.workspaceId') == 'other'
    assert {1,5}.issubset(set(page.evaluate('harness.calls.at(-1).arg.tabIds')))
    print('PASS: multiselect workspace transfer')
    page.locator('[data-bookmark-id="folder"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Create workspace from folder…').click()
    page.get_by_role('button',name='Confirm workspace creation').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='transfer'&&c.arg.folderId==='folder')")
    assert page.evaluate('harness.calls.at(-1).arg.folderId') == 'folder'
    print('PASS: folder promotion')
    page.locator('[data-bookmark-id="b3"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Move to workspace…').click()
    page.get_by_role('button',name='Confirm workspace transfer').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='transfer'&&c.arg.bookmarkId==='b3')")
    print('PASS: unopened bookmark transfer')
    # Synthetic data transfer mimics a drag starting on a draggable folder title.
    page.evaluate("""()=>{const src=document.querySelector('[data-bookmark-id=\"nested\"] .ws-main'), target=document.querySelector('[data-bookmark-id=\"folder\"]');const dt=new DataTransfer();for(const [el,type] of [[src,'dragstart'],[target,'dragenter'],[target,'dragover'],[target,'drop'],[src,'dragend']])el.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:dt,clientY:target.getBoundingClientRect().top+target.getBoundingClientRect().height/2}));}""")
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='moveBookmark'&&c.arg.bookmarkId==='nested'&&c.arg.parentId==='folder'&&c.arg.source==='sidebar-drop')")
    print('PASS: folder-to-folder drag target')
    page.locator('[data-bookmark-id="b2"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Reset to original bookmark URL').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='resetBookmark'&&c.arg.tabId===3)")
    print('PASS: reset bookmark context menu')
    page.locator('[data-bookmark-id="folder"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Copy as Markdown').click()
    page.wait_for_function("harness.clipboard.includes('https://docs.example/')")
    assert page.evaluate('harness.calls.at(-1).arg.bookmarkId') == 'folder'
    print('PASS: Markdown folder copy')
    page.locator('.ws-identity').click(button='right')
    page.get_by_role('menuitem',name='Undo last Arcbery action').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='undo')")
    print('PASS: undo action menu')
    page.locator('.ws-identity').click(button='right')
    labels=page.get_by_role('menuitem').all_text_contents()
    assert labels[:3]==['Hide bookmarks','Close workspace','Create folder…'] and labels[-1]=='Delete workspace permanently…'
    assert labels.index('Arcbery settings…') > labels.index('Manage workspaces…')
    assert not set(labels).intersection({'Appearance…','After closing a tab…','Backup / import…','Loaded-tab budget…','Pause automatic unloading','Domain routing…'})
    assert page.evaluate('document.activeElement.textContent')==labels[0]
    assert 'Unload workspace now' in labels
    page.get_by_role('menuitem',name='Automatic unloading…').click()
    page.get_by_role('menuitem',name='After 30 minutes').click()
    page.wait_for_function("harness.state.workspace.unloadMinutes===30")
    print('PASS: per-workspace unloading settings')
    page.locator('[data-tab-id="1"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Route ordinary.example here').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='routeDomain'&&c.arg.url==='https://ordinary.example/')")
    print('PASS: domain routing menu')
    page.locator('[data-bookmark-id="b2"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Remove bookmark (keep tab)').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='removeLiveBookmark'&&c.arg.tabId===3)")
    print('PASS: remove-bookmark context action')
    # Mixed selections: first Shift-click is selection-only, even on a folder.
    nested = page.locator('[data-bookmark-id="nested"]')
    nested.locator('.ws-main').focus(); page.keyboard.press('Escape')
    before = page.evaluate('harness.calls.length')
    expanded = nested.locator('.ws-folder-toggle').get_attribute('aria-expanded')
    nested.locator('.ws-main').click(modifiers=['Shift'])
    assert nested.get_attribute('aria-selected') == 'true'
    assert nested.locator('.ws-folder-toggle').get_attribute('aria-expanded') == expanded
    assert page.evaluate('harness.calls.length') == before
    page.locator('[data-bookmark-id="root-b"] .ws-main').click(modifiers=['Meta'])
    page.locator('[data-tab-id="1"] .ws-main').click(modifiers=['Meta'])
    assert page.locator('[aria-selected="true"]').count() == 3
    nested.locator('.ws-main').click(button='right')
    page.get_by_role('menuitem',name='Create folder…').click()
    assert_contextual_accent(page.locator('.ws-group-form'))
    assert page.locator('.ws-group-form input').evaluate('e=>e===document.activeElement')
    page.get_by_placeholder('Folder name').fill('Mixed folder')
    page.get_by_placeholder('Folder name').press('Enter')
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='groupTabs'&&c.arg.name==='Mixed folder')")
    args = page.evaluate("harness.calls.filter(c=>c.workspaceAction==='groupTabs').at(-1).arg")
    assert set(args['bookmarkIds']) == {'nested','root-b'} and args['tabIds'] == [1], args
    print('PASS: first Shift-click selects folder without opening, mixed selection groups folders/bookmarks/tabs')
    # Group the same mixed selection from either section's context menu.
    nested.locator('.ws-main').focus();page.keyboard.press('Escape')
    nested.locator('.ws-main').click(modifiers=['Meta'])
    page.locator('[data-tab-id="7"] .ws-main').click(modifiers=['Meta'])
    page.locator('[data-tab-id="1"] .ws-main').click(modifiers=['Meta'])
    assert page.locator('.ws-selection-count').inner_text()=='3 selected'
    page.locator('[data-tab-id="1"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Create folder…').click()
    page.get_by_placeholder('Folder name').fill('From ordinary tab')
    page.get_by_placeholder('Folder name').press('Enter')
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='groupTabs'&&c.arg.name==='From ordinary tab')")
    args=page.evaluate("harness.calls.filter(c=>c.workspaceAction==='groupTabs').at(-1).arg")
    assert args['bookmarkIds']==['nested'] and set(args['tabIds'])=={7,1},args
    print('PASS: group all selected ordinary tabs, live bookmarks and folders from ordinary-tab context menu')
    # Range selection across different row types must not navigate.
    nested.locator('.ws-main').focus(); page.keyboard.press('Escape')
    nested.locator('.ws-main').click(modifiers=['Shift'])
    page.locator('[data-bookmark-id="root-b"] .ws-main').click(modifiers=['Shift'])
    assert nested.get_attribute('aria-selected') == 'true'
    assert page.locator('[data-bookmark-id="b2"]').get_attribute('aria-selected') == 'true'
    assert page.locator('[data-bookmark-id="root-b"]').get_attribute('aria-selected') == 'true'
    page.locator('[data-bookmark-id="root-b"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Move to workspace…').click()
    page.get_by_role('button',name='Confirm workspace transfer').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='transfer'&&c.arg.bookmarkIds?.includes('nested'))")
    print('PASS: mixed range selection transfers selected folder and visible rows')
    # Hover delete is reversible and only consumes width when visible.
    page.mouse.move(0,0)
    parent = page.locator('[data-bookmark-id="folder"]')
    folder_delete = parent.locator('.ws-folder-delete')
    assert folder_delete.evaluate('(e)=>getComputedStyle(e).opacity') == '0'
    width = parent.locator('.ws-main').bounding_box()['width']
    # Wait for the completed transfer redraw before inspecting the hover state.
    page.wait_for_timeout(150)
    parent.hover()
    page.wait_for_function("getComputedStyle(document.querySelector('[data-bookmark-id=folder] .ws-folder-delete')).opacity==='1'")
    assert width-parent.locator('.ws-main').bounding_box()['width'] >= 24
    folder_delete.click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='deleteFolder'&&c.arg.folderId==='folder')")
    page.get_by_role('button',name='Undo folder deletion').wait_for()
    page.get_by_role('button',name='Undo folder deletion').click()
    page.wait_for_function("harness.calls.at(-1).workspaceAction==='undo'")
    print('PASS: hover-only folder delete and accessible Undo button')
    for modifier in ['Meta','Control']:
        before = page.evaluate("harness.calls.filter(c=>c.workspaceAction==='undo').length")
        parent.locator('.ws-main').focus()
        page.keyboard.press(modifier+'+z')
        page.wait_for_function("harness.calls.filter(c=>c.workspaceAction==='undo').length>"+str(before))
    page.locator('.ws-identity').click(button='right')
    page.get_by_role('menuitem',name='Rename workspace…').click()
    rename = page.get_by_placeholder('Workspace name'); rename.fill('Editing')
    before = page.evaluate("harness.calls.filter(c=>c.workspaceAction==='undo').length")
    rename.press('Control+z'); rename.press('Meta+z')
    page.wait_for_timeout(120)
    assert page.evaluate("harness.calls.filter(c=>c.workspaceAction==='undo').length") == before
    rename.press('Escape')
    print('PASS: Cmd/Ctrl+Z undo in sidebar, text-input undo unaffected')
    # Populate a shelf and ordinary tree each larger than the viewport. Both
    # must flow within the same scrolling surface, without section scrollbars.
    page.evaluate('''()=>{for(let i=0;i<45;i++)harness.state.root.children.push({id:'long-b'+i,title:'Bookmark '+i,url:'https://b.example/'+i});for(let i=0;i<30;i++)harness.state.tabs.push({id:100+i,title:'Tab '+i,url:'https://t.example/'+i,active:false,cookieStoreId:'firefox-default',parentId:null,folded:false});harness.emit()}''')
    page.wait_for_function("document.querySelectorAll('#workspace-tabs .ws-tab').length>=32")
    assert page.locator('.ws-scroll').count() == 1
    assert page.locator('#workspace-content').evaluate('(e)=>e.scrollHeight>e.clientHeight')
    assert page.locator('#workspace-bookmarks').evaluate('(e)=>getComputedStyle(e).overflowY') == 'visible'
    assert page.locator('#workspace-tabs').evaluate('(e)=>getComputedStyle(e).overflowY') == 'visible'
    footer_y = page.locator('.ws-footer').bounding_box()['y']
    page.locator('#workspace-content').evaluate('(e)=>e.scrollTop=e.scrollHeight')
    assert page.locator('[data-tab-id="129"]').is_visible()
    assert page.locator('[data-tab-id="129"]').evaluate('(e)=>e.getBoundingClientRect().bottom<=document.querySelector("#workspace-content").getBoundingClientRect().bottom+1')
    assert page.locator('.ws-footer').bounding_box()['y'] == footer_y
    assert page.locator('#workspace-bookmarks').bounding_box()['y'] < 0
    print('PASS: bookmark and tab rows share one scroll pane, footer stays fixed')
    # Normal scrolling remains available; only modified wheel/pinch and zoom
    # keystrokes dispatched inside the extension document are cancelled.
    assert page.evaluate('''()=>{const el=document.querySelector('#workspace-content');const wheel=opts=>!el.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:10,...opts}));const key=opts=>!el.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,...opts}));return wheel({ctrlKey:true})&&wheel({metaKey:true})&&!wheel({})&&key({metaKey:true,key:'+'})&&key({ctrlKey:true,key:'-'})&&!key({metaKey:true,key:'d'})}''')
    print('PASS: sidebar zoom events cancelled without disabling normal scroll or bookmark shortcut')
    page.locator('.ws-identity').click(button='right');page.get_by_role('menuitem',name='Move workspace into folder…').click()
    merge_panel=page.locator('.ws-confirm-delete').filter(has=page.get_by_label('Merge destination workspace'))
    assert_contextual_accent(merge_panel)
    page.get_by_label('Merge destination workspace').focus()
    assert_contextual_accent(merge_panel)
    page.get_by_label('Merge destination workspace').select_option('other')
    assert page.get_by_label('Merge destination workspace').locator('option').all_text_contents()==['Research']
    assert 'All bookmarks and ordinary tabs become saved items' not in page.locator('.ws-confirm-delete').first.inner_text()
    assert page.locator('.ws-confirm-delete .ws-warning').first.is_hidden()
    page.get_by_role('button',name='Confirm workspace merge').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='mergeWorkspace'&&c.arg.sourceId==='test'&&c.arg.workspaceId==='other'&&c.arg.confirmed)")
    page.locator('.ws-identity').click(button='right');page.get_by_role('menuitem',name='Manage workspaces…').click()
    page.get_by_role('button',name='Move workspace into folder: Research').click()
    page.get_by_label('Merge destination workspace').select_option('test')
    page.get_by_role('button',name='Confirm workspace merge').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='mergeWorkspace'&&c.arg.sourceId==='other'&&c.arg.workspaceId==='test')")
    print('PASS: workspace merge from current identity and saved workspace manager')
    page.evaluate("harness.state.workspace.restoreNotice='A restricted page was saved without reopening.';harness.state.workspaces[0].containerId='firefox-container-1';harness.emit()")
    notice=page.locator('.ws-restore-notice');notice.wait_for()
    assert 'A restricted page was saved' in notice.get_attribute('title')
    assert 'A restricted page was saved' not in page.locator('.ws-content').inner_text()
    notice.click();notice.wait_for(state='detached')
    page.locator('.ws-identity').click(button='right');page.get_by_role('menuitem',name='Move workspace into folder…').click()
    page.get_by_label('Merge destination workspace').select_option('other')
    page.get_by_text('Different identity: tabs reopen unloaded or reload.',exact=True).wait_for()
    page.get_by_role('button',name='Cancel workspace merge').click()
    page.evaluate("harness.state.workspaces[0].containerId='firefox-default';harness.emit()")
    print('PASS: compact footer restore warning and conditional cross-identity notice')
    # Global settings open Firefox's native options page, not a sidebar panel.
    page.locator('.ws-identity').click(button='right')
    page.get_by_role('menuitem',name='Arcbery settings…').click()
    page.wait_for_function("harness.calls.some(c=>c.openOptionsPage)")
    assert page.locator('.ws-appearance').count()==0
    print('PASS: profile settings open the native add-on preferences page')
    page.locator('[data-bookmark-id="b3"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Rename…',exact=True).click()
    editor=page.get_by_label('Rename bookmark');editor.fill('Changed title');editor.press('Enter')
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='editBookmark'&&c.arg.title==='Changed title')")
    page.locator('[data-bookmark-id="b3"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Edit saved URL…').click()
    editor=page.get_by_label('Edit bookmark URL');editor.fill('https://changed.example/');editor.press('Enter')
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='editBookmark'&&c.arg.url==='https://changed.example/')")
    print('PASS: inline bookmark title and saved-URL editing')
    # Simulate a profile preferences save and the background's registry notification.
    page.evaluate("harness.state.appearance={fontSize:19,rowHeight:44,rowSpacing:6,showHeader:false,indent:24,folderColor:'#f6a823',treeLines:false};harness.emit()")
    page.wait_for_function("document.querySelector('#workspace-shell').style.getPropertyValue('--ws-row-height')==='44px'")
    assert page.locator('.ws-tree-row').first.evaluate('(e)=>e.getBoundingClientRect().height')==44
    assert page.locator('.ws-workspace-header').count()==0
    assert page.locator('#workspace-shell > .ws-footer .ws-identity').count()==1
    assert page.locator('#workspace-bookmarks .ws-tree-row').first.evaluate('(e)=>e.nextElementSibling.getBoundingClientRect().top-e.getBoundingClientRect().bottom')==6
    assert page.locator('.ws-tree-row .ws-main').first.evaluate('(e)=>getComputedStyle(e).fontSize')=='19px'
    assert page.locator('#workspace-shell').evaluate("e=>e.classList.contains('ws-no-tree-lines')")
    page.locator('.ws-identity').click(button='right')
    assert page.get_by_role('menuitem').all_text_contents()[:3]==['Hide bookmarks','Close workspace','Create folder…']
    page.get_by_role('menuitem',name='Create folder…').click()
    assert_contextual_accent(page.locator('.ws-folder-form'))
    page.get_by_role('button',name='Cancel folder creation').click()
    page.locator('.ws-folder-form').wait_for(state='detached')
    page.locator('.ws-identity').click(button='right')
    page.get_by_role('menuitem',name='Rename workspace…').click()
    assert_contextual_accent(page.locator('.ws-rename-form'))
    page.get_by_placeholder('Workspace name').press('Escape')
    page.locator('.ws-rename-form').wait_for(state='detached')
    page.evaluate("harness.state.appearance={};harness.emit()")
    page.wait_for_function("document.querySelector('#workspace-shell').style.getPropertyValue('--ws-font-size')==='15px'")
    print('PASS: profile appearance notifications apply exact row geometry and defaults')
    page.locator('[data-bookmark-id="folder"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Folder color…').click();page.get_by_role('menuitem',name='Purple',exact=True).click()
    page.wait_for_function("harness.state.folderColors?.folder==='#a36af5'")
    page.locator('[data-bookmark-id="folder"] .ws-main').click(button='right');page.get_by_role('menuitem',name='Import links…').click()
    assert_contextual_accent(page.locator('.ws-bulk'))
    page.get_by_label('Links to import').fill('https://a.example/\n[Link](https://b.example/)')
    page.get_by_role('button',name='Confirm link import').click();page.get_by_text('Added 2 bookmarks',exact=False).wait_for()
    assert page.evaluate("harness.calls.some(c=>c.workspaceAction==='bulkImport'&&c.arg.parentId==='folder')")
    page.locator('[data-bookmark-id="folder"] .ws-main').click(button='right');page.get_by_role('menuitem',name='Unload folder tabs').click();page.get_by_text('Unloaded 1 tabs',exact=False).wait_for()
    print('PASS: folder color, bulk import and recursive folder unloading controls')
    # A selected parent is saved immediately as a tree, not as an outer wrapper.
    for tid in (1,6):
        page.locator(f'[data-tab-id="{tid}"] .ws-main').click(button='right')
        page.get_by_role('menuitem',name='Save to bookmarks',exact=True).click()
        page.wait_for_function("tid=>harness.calls.some(c=>c.workspaceAction==='saveSelection'&&c.arg.tabIds.length===1&&c.arg.tabIds[0]===tid&&!c.arg.name)",arg=tid)
        assert page.locator('.ws-group-form').count()==0
    # No redundant pin action, but a single saved page can seed a new folder.
    for bid in ('b1','b2','root-b','root-live','folder'):
        page.locator(f'[data-bookmark-id="{bid}"] .ws-main').click(button='right')
        assert page.get_by_role('menuitem',name='Save to bookmarks',exact=False).count()==0
        assert page.get_by_role('menuitem',name='Create folder…',exact=True).count()==1
        page.keyboard.press('Escape')
    for bid, name, tabs, bookmarks in (('root-live','Single live',[7],[]),('root-b','Single unopened',[],['root-b'])):
        page.locator(f'[data-bookmark-id="{bid}"] .ws-main').click(button='right')
        page.get_by_role('menuitem',name='Create folder…',exact=True).click()
        assert_contextual_accent(page.locator('.ws-group-form'))
        page.get_by_placeholder('Folder name').fill(name)
        page.locator('.ws-group-form button[type=submit]').click()
        page.wait_for_function("name=>harness.calls.some(c=>c.workspaceAction==='groupTabs'&&c.arg.name===name)",arg=name)
        args=page.evaluate("name=>harness.calls.find(c=>c.workspaceAction==='groupTabs'&&c.arg.name===name).arg",name)
        assert args['tabIds']==tabs and args['bookmarkIds']==bookmarks and args['source']=='sidebar-menu'
        page.locator('.ws-group-form').wait_for(state='detached')
    # Parent plus explicitly selected child is still a single tree.
    page.locator('[data-tab-id="1"] .ws-main').focus();page.keyboard.press('Escape')
    page.locator('[data-tab-id="1"] .ws-main').click(modifiers=['Meta'])
    page.locator('[data-tab-id="5"] .ws-main').click(modifiers=['Meta'])
    page.locator('[data-tab-id="1"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Save to bookmarks (2 items)',exact=True).click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='saveSelection'&&c.arg.tabIds.includes(1)&&c.arg.tabIds.includes(5)&&!c.arg.name)")
    assert page.locator('.ws-group-form').count()==0
    # Independent roots require a name. A Create folder button click must not lose the
    # dialog as the input blurs and the asynchronous sidebar refresh runs.
    page.locator('[data-tab-id="1"] .ws-main').focus();page.keyboard.press('Escape')
    page.locator('[data-tab-id="1"] .ws-main').click(modifiers=['Meta'])
    page.locator('[data-tab-id="6"] .ws-main').click(modifiers=['Meta'])
    page.locator('[data-tab-id="6"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Create folder…',exact=True).click()
    assert_contextual_accent(page.locator('.ws-group-form'))
    page.get_by_placeholder('Folder name').fill('Two roots')
    page.locator('.ws-group-form button[type=submit]').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='groupTabs'&&c.arg.name==='Two roots')")
    print('PASS: direct smart bookmarking remains separate from explicit named folder creation')
    page.evaluate("()=>{for(let i=0;i<20000;i++)harness.state.root.children.push({id:'big'+i,title:'Large '+i,url:'https://big.example/'+i});harness.emit()}")
    page.wait_for_function("document.querySelector('#workspace-bookmarks')?.classList.contains('ws-virtual')")
    total=page.locator('#workspace-bookmarks').get_attribute('data-row-count')
    assert int(total)>20000
    pane=page.locator('#workspace-content');page.keyboard.press('Escape');pane.evaluate('(el)=>el.scrollTop=(Number(el.querySelector("#workspace-bookmarks").dataset.rowCount)-20000 )*(parseFloat(getComputedStyle(el.closest("#workspace-shell")).getPropertyValue("--ws-row-height"))+parseFloat(getComputedStyle(el.closest("#workspace-shell")).getPropertyValue("--ws-row-spacing")))')
    page.evaluate('harness.toggle()');page.locator('#workspace-shell.ws-shelf-collapsed').wait_for()
    page.evaluate('harness.toggle()');page.locator('.ws-divider').wait_for()
    page.wait_for_function("()=>{const r=document.querySelector('.ws-divider').getBoundingClientRect(),v=document.querySelector('#workspace-content').getBoundingClientRect();return Math.abs(r.top+r.height/2-v.top-v.height/2)<2}")
    pane.evaluate('(el)=>el.scrollTop=(Number(el.querySelector("#workspace-bookmarks").dataset.rowCount)-20000)*(parseFloat(getComputedStyle(el.closest("#workspace-shell")).getPropertyValue("--ws-row-height"))+parseFloat(getComputedStyle(el.closest("#workspace-shell")).getPropertyValue("--ws-row-spacing")))')
    first=page.locator('[data-bookmark-id="big0"] .ws-main');first.wait_for();first.click(modifiers=['Meta'])
    pane.evaluate('(el)=>el.scrollTop=(Number(el.querySelector("#workspace-bookmarks").dataset.rowCount)-19000 )*(parseFloat(getComputedStyle(el.closest("#workspace-shell")).getPropertyValue("--ws-row-height"))+parseFloat(getComputedStyle(el.closest("#workspace-shell")).getPropertyValue("--ws-row-spacing")))')
    page.wait_for_function("!!document.querySelector('[data-bookmark-id=big1000]')")
    page.locator('[data-bookmark-id="big1000"] .ws-main').click(modifiers=['Shift'])
    page.locator('[data-bookmark-id="big1000"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Copy as Markdown').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='markdown'&&c.arg.bookmarkIds?.length===1001)")
    assert page.locator('#workspace-bookmarks .ws-bookmark').count()<90
    page.get_by_text('Markdown links copied.',exact=True).wait_for()
    page.get_by_text('Markdown links copied.',exact=True).wait_for(state='detached')
    pane.evaluate('(el)=>el.scrollTop=el.querySelector("#workspace-bookmarks").offsetTop+el.querySelector("#workspace-bookmarks").offsetHeight-el.clientHeight+36')
    page.locator('[data-bookmark-id="big19999"]').wait_for()
    assert page.locator('#workspace-bookmarks .ws-bookmark').count()<90
    pane.evaluate('(el)=>el.scrollTop=0')
    page.locator('[data-bookmark-id="root-live"]').wait_for()
    print('PASS: 20,000+ bookmark rows virtualized, far scrolling and offscreen range selection')
    # Firefox-provided favicons replace placeholders for ordinary and attached
    # tabs, update on navigation, and fall back when missing or broken.
    page.evaluate("""url=>{for(const id of [1,3,7])harness.state.tabs.find(t=>t.id===id).favIconUrl=url;harness.emit()}""",icon_data)
    for id in [1,3,7]:
        row=page.locator(f'[data-tab-id="{id}"]')
        row.locator('.ws-favicon:not([hidden])').wait_for()
        assert row.locator('.ws-favicon').get_attribute('src')==icon_data
        assert row.locator('.ws-bookmark-status').count()==0
    assert page.locator('[data-tab-id="6"] .ws-favicon-fallback').count()==1
    assert page.locator('[data-bookmark-id="root-b"] .ws-icon').text_content()=='☆'
    page.evaluate("""()=>{harness.state.tabs.find(t=>t.id===1).favIconUrl='data:image/png;base64,invalid';harness.emit()}""")
    page.wait_for_function("!document.querySelector('[data-tab-id=\"1\"] .ws-favicon')&&!!document.querySelector('[data-tab-id=\"1\"] .ws-favicon-fallback:not([hidden])')")
    page.evaluate("""()=>{harness.state.tabs.find(t=>t.id===1).favIconUrl='javascript:alert(1)';harness.emit()}""")
    page.wait_for_timeout(150)
    assert page.locator('[data-tab-id="1"] .ws-favicon').count()==0
    print('PASS: native favicons in live and ordinary tabs, fallback on load failure, no unsafe image schemes')
    # Both ordinary and attached live tabs use clickable protection controls.
    for tid in (7,1):
        pane.evaluate('(el)=>el.scrollTop=0' if tid==7 else '(el)=>el.scrollTop=el.scrollHeight')
        row=page.locator(f'[data-tab-id="{tid}"]')
        row.scroll_into_view_if_needed();row.hover()
        lock=row.locator('.ws-protection')
        assert lock.get_attribute('aria-pressed')=='false'
        assert 0<float(lock.evaluate('(e)=>getComputedStyle(e).opacity'))<1
        lock.click();page.wait_for_function(f"document.querySelector('[data-tab-id=\"{tid}\"] .ws-protection')?.getAttribute('aria-pressed')==='true'")
        assert row.locator('.ws-protection').evaluate('(e)=>getComputedStyle(e).opacity')=='1'
        row.locator('.ws-protection').click();page.wait_for_function(f"document.querySelector('[data-tab-id=\"{tid}\"] .ws-protection')?.getAttribute('aria-pressed')==='false'")
    assert page.evaluate("harness.calls.filter(c=>c.workspaceAction==='protectTab').map(c=>c.arg.protected)")==[True,False,True,False]
    print('PASS: hover-only unprotected lock and click-to-protect/unprotect ordinary and live bookmark rows')
    # Live page switching must send the activation immediately on first click.
    pane.evaluate('(el)=>el.scrollTop=0')
    assert page.evaluate("""()=>{const before=harness.calls.length;document.querySelector('[data-tab-id="1"] .ws-main').dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1}));return harness.calls.slice(before).some(c=>c.workspaceAction==='activate'&&c.arg.tabId===1)}""")
    page.wait_for_timeout(150)
    # Activation can now scroll immediately to the ordinary tab at the bottom.
    pane.evaluate('(el)=>el.scrollTop=0')
    page.locator('[data-tab-id="4"] .ws-temporary-status').wait_for()
    assert page.locator('[data-tab-id="4"] .ws-temporary-status').count()==1
    assert page.locator('[data-tab-id="3"] .ws-bookmark-status').count()==0
    print('PASS: immediate live-tab activation; unsaved-child marker retained without live-bookmark dots')
    # Switch to a top-of-tree bookmark before exercising inline edits. The
    # previous test activated an ordinary tab after 20,000 bookmarks.
    page.evaluate("()=>{harness.state.tabs.forEach(t=>t.active=t.id===3);harness.emit()}")
    page.wait_for_timeout(250)
    pane.evaluate('(el)=>el.scrollTop=0')
    page.locator('[data-bookmark-id="folder"]').wait_for()
    # All title clicks act immediately; the second native click renames.
    pane.evaluate('(el)=>el.scrollTop=0')
    for selector, label, action, key, value in [
        ('[data-bookmark-id="folder"]','Rename bookmark','editBookmark','bookmarkId','folder'),
        ('[data-bookmark-id="root-b"]','Rename bookmark','editBookmark','bookmarkId','root-b'),
        ('[data-bookmark-id="root-live"]','Rename bookmark','editBookmark','bookmarkId','root-live'),
        ('[data-tab-id="1"]','Rename tab','renameTab','tabId',1),
    ]:
        page.wait_for_timeout(150)
        pane.evaluate("(el)=>el.scrollTop=el.scrollHeight" if key=="tabId" else "(el)=>el.scrollTop=0")
        page.wait_for_timeout(120)
        row=page.locator(selector);row.wait_for()
        before=page.evaluate("harness.calls.filter(c=>['openBookmark','expand','activate'].includes(c.workspaceAction)).length")
        row.locator('.ws-main').dblclick()
        editor=page.get_by_label(label,exact=True);editor.wait_for()
        assert not row.evaluate('e=>e.draggable')
        check_native_editor_selection(editor)
        editor.fill('Inline renamed '+str(value));editor.press('Enter')
        row.locator('.ws-main').wait_for()
        assert row.evaluate('e=>e.draggable')
        page.wait_for_function("([action,key,value])=>harness.calls.some(c=>c.workspaceAction===action&&c.arg[key]===value&&c.arg.title==='Inline renamed '+value)",arg=[action,key,value])
        assert page.evaluate("harness.calls.filter(c=>['openBookmark','expand','activate'].includes(c.workspaceAction)).length")==before+1
    print('PASS: double-click inline rename, native caret placement and mouse text selection, restored dragging for folders, unopened and attached bookmarks, and ordinary tabs')
    pane.evaluate('(el)=>el.scrollTop=el.scrollHeight')
    before_import=pane.evaluate('(e)=>e.scrollTop')
    page.locator('.ws-identity').click(button='right');page.get_by_role('menuitem',name='Import links…').click()
    page.locator('.ws-bulk').wait_for()
    assert abs(pane.evaluate('(e)=>e.scrollTop')-before_import)<=1
    assert page.locator('.ws-bulk').evaluate('(e)=>e.contains(document.activeElement)')
    page.get_by_role('button',name='Cancel link import').click()
    page.locator('.ws-bulk').wait_for(state='detached')
    assert abs(pane.evaluate('(e)=>e.scrollTop')-before_import)<=1
    pane.evaluate('(el)=>el.scrollTop=0')
    # Double-click now includes the first click, which folded this folder.
    # A retained active-tab peek may require one click to dismiss it before
    # the next click expands the parent, as specified by the existing UX.
    for _ in range(3):
        if page.locator('[data-bookmark-id="nested"]').count():break
        page.locator('[data-bookmark-id="folder"] .ws-folder-toggle').click()
        page.wait_for_timeout(150)
        pane.evaluate('(el)=>el.scrollTop=0')
    page.locator('[data-bookmark-id="nested"]').wait_for()
    assert page.locator('[data-bookmark-id="nested"]').evaluate("e=>getComputedStyle(e.querySelector('.ws-folder-toggle')).color===getComputedStyle(e.querySelector('.ws-main')).color")
    print('PASS: floating import panel preserves list scroll and focus; default folder matches text color')
    # Fresh fixture for context-menu tests; avoid selection and virtual-list
    # state from the earlier large-tree and appearance scenarios.
    page.close()
    page = browser.new_page(viewport={'width':360,'height':780})
    page.set_default_timeout(5000)
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_content('<style>'+(source/'sidebar.css').read_text()+'</style><div id="workspace-shell" hidden></div>')
    page.evaluate('''()=>{const storage=new Map();Object.defineProperty(window,'sessionStorage',{value:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)}})}''')
    page.evaluate('async()=>{\n'+core+'\n'+mock+'\n'+sidebar+'\n}')
    page.locator('.ws-identity').wait_for()
    expected=['Copy URL','Mute tab','Move to workspace…','Protect tab from unloading','New child tab']
    for selector, target in [
        ('[data-tab-id="1"]','https://ordinary.example/'),
        ('[data-tab-id="3"]','https://docs.example/changed'),
        ('[data-tab-id="4"]','https://child.example/'),
        ('[data-tab-id="2"]',url),
        ('[data-bookmark-id="b3"]','https://reference.example/'),
    ]:
        page.locator(selector+' .ws-main').click(button='right')
        labels=page.get_by_role('menuitem').all_text_contents()
        if 'bookmark-id' in selector:
            assert labels[:3]==['Copy URL','Move to workspace…','Create folder…'],labels
            assert 'Copy as Markdown' in labels and 'Mute tab' not in labels
        else:
            prefix=expected[:3]+['Create folder…']+expected[3:] if page.locator(selector).get_attribute('data-bookmark-id') else expected
            assert labels[:len(prefix)]==prefix,labels
            assert labels.count('Move to workspace…')==1 and 'Copy as Markdown' in labels
        assert ('Flatten tree' in labels)==(selector in ['[data-tab-id="1"]','[data-tab-id="3"]']),labels
        before=page.evaluate('harness.calls.length')
        page.get_by_role('menuitem',name='Copy URL',exact=True).click()
        page.wait_for_function('target=>harness.clipboard===target',arg=target)
        assert page.evaluate('harness.calls.length')==before # no background mutation or Markdown request
    print('PASS: ordered context menus and exact plain-text URLs for ordinary tabs, live bookmarks, temporary children and unopened bookmarks')
    page.evaluate("()=>{const t=harness.state.tabs.find(t=>t.id===1);t.muted=true;t.protected=true;harness.emit()}")
    page.locator('[data-tab-id="1"] .ws-protection[aria-pressed="true"]').wait_for()
    page.locator('[data-tab-id="1"] .ws-main').click(button='right')
    assert page.get_by_role('menuitem').all_text_contents()[:5]==['Copy URL','Unmute tab','Move to workspace…','Remove tab protection','New child tab']
    page.keyboard.press('Escape')
    page.locator('[data-bookmark-id="folder"] .ws-main').click(button='right')
    assert page.get_by_role('menuitem',name='Copy URL',exact=True).count()==0
    assert page.get_by_role('menuitem',name='Copy as Markdown').count()==1
    page.get_by_role('menuitem',name='Flatten tree',exact=True).click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='flattenFolder'&&c.arg.folderId==='folder')")
    # A folded branch still offers Flatten; a leaf and empty folder do not.
    page.evaluate("()=>{harness.state.tabs.find(t=>t.id===1).folded=true;harness.state.root.children.push({id:'empty-flat',title:'Empty',children:[]});harness.emit()}")
    page.locator('[data-tab-id="1"] .ws-tree-control[aria-expanded="false"]').wait_for()
    page.locator('[data-tab-id="1"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Flatten tree',exact=True).click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='flattenTabs'&&c.arg.tabId===1)")
    page.locator('[data-bookmark-id="empty-flat"] .ws-main').click(button='right')
    assert page.get_by_role('menuitem',name='Flatten tree',exact=True).count()==0
    page.keyboard.press('Escape')
    page.evaluate("()=>{harness.state.tabs.find(t=>t.id===1).folded=false;harness.state.root.children.pop();harness.emit()}")
    page.locator('[data-tab-id="5"]').wait_for()
    page.locator('[data-tab-id="1"] .ws-main').click()
    page.locator('[data-tab-id="5"] .ws-main').click(modifiers=['Control'])
    page.locator('[data-tab-id="1"] .ws-main').click(button='right')
    labels=page.get_by_role('menuitem').all_text_contents()
    assert 'Copy URL' not in labels and 'Copy as Markdown' in labels and 'Move to workspace…' in labels and 'Flatten tree' not in labels
    print('PASS: dynamic mute/protection labels; flatten appears only on non-leaf single rows and dispatches the correct target')
    # Selection-aware close shortcut. Mixed selections use the same payload
    # as the context menu, and do not claim a webpage-focused shortcut.
    page.keyboard.press('Escape')
    page.evaluate("()=>{harness.state.tabs.find(t=>t.id===1).protected=false;harness.emit()}")
    page.wait_for_function('!document.querySelector(`[data-tab-id="1"] .ws-protected`)')
    page.locator('#workspace-content').focus();page.keyboard.press('Escape')
    page.locator('[data-tab-id="1"] .ws-main').click()
    assert page.evaluate('harness.closeShortcut()') is None # native fallback for an ordinary single click
    page.locator('[data-tab-id="6"] .ws-main').click(modifiers=['Meta'])
    page.locator('[data-bookmark-id="folder"] .ws-folder-toggle').click(modifiers=['Meta'])
    page.locator('[data-bookmark-id="b3"] .ws-main').click(modifiers=['Meta'])
    target=page.evaluate('harness.closeShortcut()')
    assert set(target['tabIds'])=={1,6} and set(target['bookmarkIds'])=={'folder','b3'},target
    assert target['workspaceId']=='test'
    assert page.evaluate('harness.closeShortcut(999)') is None
    page.evaluate("()=>{const original=document.hasFocus;document.hasFocus=()=>false;harness.restoreFocus=()=>{document.hasFocus=original}}")
    assert page.evaluate('harness.closeShortcut()') is None
    page.evaluate('harness.restoreFocus()')
    page.locator('[data-bookmark-id="folder"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Close selected tabs / unload folders').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='closeSelection')")
    sent=page.evaluate("harness.calls.filter(c=>c.workspaceAction==='closeSelection').at(-1).arg")
    assert set(sent['tabIds'])=={1,6} and set(sent['bookmarkIds'])=={'folder','b3'},sent
    assert not selected_keys(),selected_keys()
    page.locator('button.ws-workspace-name').click()
    assert page.evaluate('harness.closeShortcut()')=={'ignore':True}
    page.locator('input.ws-workspace-name').press('Escape')
    page.locator('[data-tab-id="1"] .ws-main').click()
    page.locator('[data-tab-id="6"] .ws-main').click(modifiers=['Meta'])
    page.evaluate("()=>{harness.state.tabs.find(t=>t.id===1).protected=true;harness.emit()}")
    page.locator('[data-tab-id="1"] .ws-protection[aria-pressed="true"]').wait_for()
    page.evaluate('()=>window.confirm=()=>false')
    assert page.evaluate('harness.closeShortcut()')=={'ignore':True}
    page.evaluate('()=>window.confirm=()=>true')
    assert page.evaluate('harness.closeShortcut()')['confirmed'] is True
    print('PASS: selection-aware close shortcut, mixed context menu payload, single-tab fallback, focus/edit guard and protected confirmation')
    # Disclosure changes must not chase a previously visible active tab when
    # new rows are inserted above it. Exercise regular and virtual sections,
    # including a change in rendering mode and a nested folder far down a list.
    def disclosure_page(data):
        p = browser.new_page(viewport={'width':360,'height':520})
        p.set_default_timeout(5000)
        p.on('pageerror', lambda e: errors.append(str(e)))
        p.set_content('<style>'+(source/'sidebar.css').read_text()+'</style><div id="workspace-shell" hidden></div>')
        p.evaluate('''()=>{const storage=new Map();Object.defineProperty(window,'sessionStorage',{value:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)}})}''')
        p.evaluate('async()=>{\n'+core+'\n'+mock.replace('const state = '+json.dumps(fixture)+';', 'const state = '+json.dumps(data)+';')+'\n'+sidebar+'\n}')
        p.locator('.ws-identity').wait_for()
        return p

    def saved(id, title=None):
        return {'id':id,'title':title or id,'url':'https://example.com/'+id}

    # Shared keyboard picker: capture a mixed selection, filter by name,
    # cancel without changes, and use either confirmation mode.
    data=json.loads(json.dumps(fixture))
    data['workspaces']=[
        {'id':'research','name':'Research','status':'open','containerId':identity,'updated':20},
        {'id':'reading','name':'Reading List','status':'closed','containerId':'firefox-container-1','updated':10},
        {'id':'archived','name':'Archive','status':'archived','containerId':identity,'updated':5},
        {'id':'temp','name':'Temporary','status':'open','containerId':identity,'pendingUntitledName':True,'updated':100}]
    p=disclosure_page(data)
    pane=p.locator('#workspace-content')
    pane.focus();p.keyboard.press('Escape')
    p.locator('[data-tab-id="1"] .ws-main').click(modifiers=['Meta'])
    p.locator('[data-bookmark-id="root-b"] .ws-main').click(modifiers=['Meta'])
    before=pane.evaluate('e=>e.scrollTop')
    p.evaluate("harness.pickerShortcut('move')")
    search=p.get_by_role('combobox',name='Search workspaces')
    assert search.evaluate('e=>e===document.activeElement')
    assert p.locator('.ws-workspace-picker').evaluate("e=>e.parentElement.classList.contains('ws-context-overlay')&&!document.querySelector('#workspace-content').contains(e)")
    assert pane.evaluate('e=>e.scrollTop')==before
    assert p.locator('.ws-picker-result[data-workspace-id="temp"]').count()==0
    search.fill('read')
    assert p.locator('.ws-picker-result[aria-selected="true"]').get_attribute('data-workspace-id')=='reading'
    assert p.locator('.ws-workspace-picker .ws-warning').is_visible()
    search.fill('nothing matches')
    assert p.get_by_role('button',name='Confirm workspace transfer').is_disabled()
    search.press('Enter')
    assert not p.evaluate("harness.calls.some(m=>m.workspaceAction==='transfer')")
    search.fill('Re')
    assert p.locator('.ws-picker-result[aria-selected="true"]').get_attribute('data-workspace-id')=='research'
    p.evaluate('harness.pickerStep(1)')
    assert p.locator('.ws-picker-result[aria-selected="true"]').get_attribute('data-workspace-id')=='reading'
    search.press('Control+k')
    assert p.locator('.ws-picker-result[aria-selected="true"]').get_attribute('data-workspace-id')=='research'
    search.press('ArrowDown')
    assert p.locator('.ws-picker-result[aria-selected="true"]').get_attribute('data-workspace-id')=='reading'
    p.evaluate("()=>{harness.state.tabs.find(t=>t.id===6).title='Refreshed while picking';harness.emit()}")
    p.get_by_text('Refreshed while picking',exact=True).wait_for()
    assert search.input_value()=='Re' and search.evaluate('e=>e===document.activeElement')
    assert p.locator('.ws-picker-result[aria-selected="true"]').get_attribute('data-workspace-id')=='reading'
    search.press('Escape')
    p.locator('.ws-workspace-picker').wait_for(state='detached')
    assert p.locator('.ws-selected').count()==2
    assert not p.evaluate("harness.calls.some(m=>m.workspaceAction==='transfer')")
    p.evaluate("harness.pickerShortcut('move')")
    search.fill('reading');search.press('Shift+Enter')
    p.wait_for_function("harness.calls.some(m=>m.workspaceAction==='transfer')")
    payload=p.evaluate("harness.calls.filter(m=>m.workspaceAction==='transfer').at(-1).arg")
    assert payload['workspaceId']=='reading' and payload['stayInSource'] is True
    assert payload['sourceWorkspaceId']=='test' and payload['expectedDestinationContainerId']=='firefox-container-1'
    assert payload['tabIds']==[1] and payload['bookmarkIds']==['root-b']
    p.locator('.ws-workspace-picker').wait_for(state='detached')
    assert p.locator('.ws-selected').count()==0
    p.locator('[data-tab-id="6"] .ws-main').click(modifiers=['Meta'])
    p.evaluate("harness.pickerShortcut('move',1,false)")
    search.fill('research');search.press('Enter')
    p.wait_for_function("harness.calls.filter(m=>m.workspaceAction==='transfer').length===2")
    payload=p.evaluate("harness.calls.filter(m=>m.workspaceAction==='transfer').at(-1).arg")
    assert payload['tabIds']==[1] and payload['workspaceId']=='research' and payload['stayInSource'] is False
    p.locator('.ws-workspace-picker').wait_for(state='detached')
    p.evaluate("harness.pickerShortcut('switch')")
    search.fill('arch');search.press('Enter')
    p.wait_for_function("harness.calls.some(m=>m.workspaceAction==='switchWorkspace')")
    payload=p.evaluate("harness.calls.find(m=>m.workspaceAction==='switchWorkspace').arg")
    assert payload=={'sourceWorkspaceId':'test','workspaceId':'archived','expectedDestinationContainerId':identity}
    p.locator('.ws-workspace-picker').wait_for(state='detached')
    assert p.evaluate('harness.navigationOrder.pickerId') is None
    p.close()
    print('PASS: shared keyboard picker search, selection, refresh, cancel, follow/stay and standalone switch')

    # Browser-native pages and files should never clutter the mismatch UI.
    # The same tab becomes eligible for warnings as soon as it navigates to a site.
    data=json.loads(json.dumps(fixture))
    data['workspace']['bookmarksVisible']=False
    data['root']['children']=[]
    data['tabs']=[tab(1,'Current','https://example.org/',active=True),
                  tab(2,'Native','about:config'),
                  tab(3,'Local','file:///tmp/test.pdf'),
                  tab(4,'Web','https://other.example/'),
                  tab(5,'Reader','about:reader?url=https://other.example/'),
                  tab(6,'Extension','moz-extension://extension/page.html')]
    for t in data['tabs'][1:]:
        t['cookieStoreId']='firefox-container-1'
    p=disclosure_page(data)
    counter=p.locator('button.ws-identity-mismatch')
    assert counter.inner_text()=='⚠ 2'
    for tid in (2,3,6):
        assert p.locator(f'[data-tab-id="{tid}"] .ws-identity-mismatch').count()==0
    for tid in (4,5):
        assert 'Work' in p.locator(f'[data-tab-id="{tid}"] .ws-identity-mismatch').get_attribute('title')
    counter.click(button='right')
    labels=p.get_by_role('menuitem').all_text_contents()
    assert labels==['Web · Work','Reader · Work','Repair container mismatches…'],labels
    p.keyboard.press('Escape')
    p.evaluate("()=>{harness.state.tabs.find(t=>t.id===3).pendingUrl='https://pending.example/';harness.emit()}")
    p.wait_for_function("document.querySelector('button.ws-identity-mismatch')?.textContent==='⚠ 3'")
    assert p.locator('[data-tab-id="3"] .ws-identity-mismatch').count()==1
    p.evaluate("()=>{delete harness.state.tabs.find(t=>t.id===3).pendingUrl;harness.emit()}")
    p.wait_for_function("document.querySelector('button.ws-identity-mismatch')?.textContent==='⚠ 2'")
    assert p.locator('[data-tab-id="3"] .ws-identity-mismatch').count()==0
    p.close()
    print('PASS: native pages and local files excluded from mismatch indicators and repair menu')

    # Shift-clicking an unopened endpoint works even with no prior anchor
    # or native sidebar focus. Include a discarded attachment in the range.
    data=json.loads(json.dumps(fixture))
    data['workspace']['expanded']=[]
    data['root']['children']=[saved('live'),saved('discarded'),saved('closed'),saved('other')]
    data['tabs']=[tab(1,'Live','https://example.com/live',bookmark='live',active=True),
                  tab(2,'Discarded','https://example.com/discarded',bookmark='discarded'),
                  tab(4,'Ordinary','https://example.com/ordinary')]
    data['tabs'][1]['discarded']=True
    p=disclosure_page(data)
    p.evaluate("()=>{const original=document.hasFocus;document.hasFocus=()=>false;harness.restoreFocus=()=>{document.hasFocus=original}}")
    p.locator('[data-bookmark-id="closed"] .ws-main').click(modifiers=['Shift'])
    target=p.evaluate('harness.bookmarkShortcut()')
    assert set(target['bookmarkIds'])=={'live','discarded','closed'},target
    assert p.locator('.ws-selection-count').inner_text()=='3 selected'
    assert p.evaluate('document.activeElement.id')=='workspace-content'
    # Both directions of a load-state transition preserve selection and focus.
    p.evaluate("""()=>{harness.state.tabs=harness.state.tabs.filter(t=>t.id!==2);
      harness.state.tabs.push({id:3,title:'Closed now attached',url:'https://example.com/closed',bookmarkId:'closed',parentId:null,active:false,discarded:true,cookieStoreId:'firefox-default',folded:false});harness.emit()}""")
    p.locator('[data-tab-id="3"].ws-selected').wait_for()
    assert p.locator('[data-bookmark-id="discarded"].ws-selected').count()==1
    assert p.evaluate('document.activeElement.id')=='workspace-content'
    assert set(p.evaluate('harness.bookmarkShortcut()')['bookmarkIds'])=={'live','discarded','closed'}
    # A native focus exit invalidates the temporary keyboard claim.
    p.evaluate("window.dispatchEvent(new Event('blur'))")
    assert p.evaluate('harness.bookmarkShortcut()') is None
    p.evaluate('harness.restoreFocus()')
    p.locator('#workspace-content').focus();p.keyboard.press('Escape')
    # Select only unopened rows: neither opening them nor switching native
    # active tabs is needed to obtain their exact IDs.
    p.locator('[data-bookmark-id="discarded"] .ws-main').click(modifiers=['Meta'])
    p.locator('[data-bookmark-id="other"] .ws-main').click(modifiers=['Meta'])
    assert set(p.evaluate('harness.bookmarkShortcut()')['bookmarkIds'])=={'discarded','other'}
    assert p.evaluate("harness.state.tabs.find(t=>t.active).id")==1
    assert not p.evaluate("harness.calls.some(m=>m.workspaceAction==='activate'||m.workspaceAction==='openBookmark')")
    # A state refresh can change keys while pointerdown holds the old DOM.
    # The shortcut must still target the selected saved IDs, not drop a
    # selection because the new key is not in the old visibleOrder.
    p.evaluate("""()=>{harness.readsBefore=harness.stateReads;
      document.querySelector('#workspace-content').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,isPrimary:true,pointerId:99}));
      harness.state.tabs.push({id:5,title:'Other now attached',url:'https://example.com/other',bookmarkId:'other',parentId:null,active:false,cookieStoreId:'firefox-default',folded:false});
      harness.emit()}""")
    p.wait_for_function("harness.stateReads>harness.readsBefore")
    assert p.locator('[data-tab-id="5"]').count()==0
    assert set(p.evaluate('harness.bookmarkShortcut()')['bookmarkIds'])=={'discarded','other'}
    # The old bookmark row must still identify the selected live attachment.
    p.locator('[data-bookmark-id="other"]').dispatch_event('contextmenu',{'clientX':30,'clientY':60})
    p.evaluate("document.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,isPrimary:true,pointerId:99}))")
    p.get_by_role('menuitem',name='Move to workspace…').click()
    p.locator('[data-tab-id="5"].ws-selected').wait_for()
    assert p.locator('.ws-selection-count').inner_text()=='2 selected'
    p.get_by_role('combobox',name='Search workspaces').press('Enter')
    p.wait_for_function("harness.calls.some(m=>m.workspaceAction==='transfer')")
    moved=p.evaluate("harness.calls.find(m=>m.workspaceAction==='transfer').arg")
    assert set(moved['bookmarkIds'])=={'discarded','other'} and moved['tabIds']==[]
    p.close()
    print('PASS: Cmd+D ranges with loaded, discarded and unopened pages, focus loss, and held-pointer attachment changes')

    # Select a folded live branch without expanding it, then route all of
    # its hidden descendants through the existing selection-aware actions.
    data=json.loads(json.dumps(fixture))
    data['workspace']['expanded']=[]
    data['root']['children']=[saved('pinned')]
    data['tabs']=[tab(1,'Parent','https://example.com/parent',active=True),
                  tab(2,'Child','https://example.com/child',parent=1),
                  tab(3,'Grandchild','https://example.com/grandchild',parent=2),
                  tab(4,'Unrelated','https://example.com/unrelated'),
                  tab(5,'Pinned','https://example.com/pinned',bookmark='pinned'),
                  tab(6,'Pinned child','https://example.com/pinned-child',parent=5)]
    data['tabs'][0]['folded']=True
    data['tabs'][1]['folded']=True
    p=disclosure_page(data)
    p.locator('#workspace-content').focus()
    p.evaluate('harness.branchShortcut(1)')
    assert p.locator('.ws-selection-count').inner_text()=='3 selected'
    assert p.locator('[data-tab-id="1"].ws-selected').count()==1
    assert p.locator('[data-tab-id="2"],[data-tab-id="3"]').count()==0
    assert set(p.evaluate('harness.closeShortcut()')['tabIds'])=={1,2,3}
    assert set(p.evaluate('harness.bookmarkShortcut()')['tabIds'])=={1,2,3}
    assert not p.evaluate("harness.calls.some(m=>m.workspaceAction==='foldTab')")
    # A selected inactive row wins over the active page when sidebar-focused.
    p.locator('[data-tab-id="4"] .ws-main').click(modifiers=['Meta'])
    p.evaluate('harness.branchShortcut(1)')
    assert p.locator('[data-tab-id="4"].ws-selected').count()==1
    assert p.evaluate('harness.closeShortcut()')['tabIds']==[4]
    p.keyboard.press('Escape')
    p.locator('[data-tab-id="1"] .ws-main').click(button='right')
    labels=p.get_by_role('menuitem').all_text_contents()
    assert labels[labels.index('Unload tab')+1]=='Unload tab tree',labels
    p.get_by_role('menuitem',name='Unload tab tree',exact=True).click()
    p.wait_for_function("harness.calls.some(m=>m.workspaceAction==='selectedTabAction'&&m.arg.action==='unload'&&m.arg.includeDescendants&&m.arg.tabId===1)")
    for tid in (4,5):
        p.locator(f'[data-tab-id="{tid}"] .ws-main').click(button='right')
        assert p.get_by_role('menuitem',name='Unload tab tree',exact=True).count()==0
        p.keyboard.press('Escape')
    p.close()
    print('PASS: branch shortcut selects folded descendants and unload-tree is ordered and restricted to unpinned parents')

    # Firefox may leave native focus on the webpage even after the branch
    # shortcut focuses the sidebar's DOM. The next batch commands still
    # claim the exact selected active branch, but not a stale tab switch.
    p=disclosure_page(data)
    p.evaluate("()=>{const original=document.hasFocus;document.hasFocus=()=>false;harness.restoreFocus=()=>{document.hasFocus=original}}")
    p.evaluate('harness.branchShortcut(1)')
    assert p.locator('.ws-selection-count').inner_text()=='3 selected'
    assert set(p.evaluate('harness.tabActionShortcut()')['tabIds'])=={1,2,3}
    assert set(p.evaluate('harness.closeShortcut()')['tabIds'])=={1,2,3}
    assert p.evaluate('harness.closeShortcut(1,4)') is None
    p.evaluate("()=>{harness.state.tabs.forEach(t=>t.active=t.id===4);harness.activeSignal(4);harness.emit()}")
    assert p.evaluate('harness.tabActionShortcut()') is None
    p.evaluate("()=>{harness.state.tabs.forEach(t=>t.active=t.id===1);harness.activeSignal(1);harness.emit()}")
    assert p.evaluate('harness.closeShortcut()') is None
    p.evaluate('harness.restoreFocus()')
    p.locator('#workspace-content').focus()
    p.evaluate('harness.branchShortcut(1)')
    p.evaluate("()=>{harness.state.tabs.find(t=>t.id===4).title='Updated unrelated';harness.emit()}")
    p.get_by_text('Updated unrelated',exact=True).wait_for()
    assert p.locator('#workspace-content').evaluate('e=>document.activeElement===e')
    p.close()
    print('PASS: global branch selections survive missing native sidebar focus and focus-preserving redraws, but not stale page shortcuts')


    # Sidebar-focused single rows claim the global reorder command, including
    # stable saved IDs. Page focus, ordinary active rows and ranges must not
    # accidentally move a stale sidebar item.
    p=disclosure_page(fixture)
    p.locator('[data-bookmark-id="folder"] .ws-main').click()
    assert p.evaluate('harness.reorderShortcut()')=={'workspaceId':'test','bookmarkId':'folder'}
    p.locator('[data-bookmark-id="folder"] .ws-main').click()
    p.locator('#workspace-content').focus();p.keyboard.press('Escape')
    p.locator('[data-bookmark-id="b3"] .ws-main').click(modifiers=['Meta'])
    assert p.evaluate('harness.reorderShortcut()')=={'workspaceId':'test','bookmarkId':'b3'}
    p.keyboard.press('Escape')
    p.locator('[data-tab-id="3"] .ws-main').click(modifiers=['Meta'])
    assert p.evaluate('harness.reorderShortcut()')=={'workspaceId':'test','bookmarkId':'b2'}
    p.keyboard.press('Escape')
    p.locator('[data-tab-id="6"] .ws-main').click(modifiers=['Meta'])
    assert p.evaluate('harness.reorderShortcut()')=={'workspaceId':'test','tabId':6}
    p.locator('[data-tab-id="1"] .ws-main').click(modifiers=['Meta'])
    assert p.evaluate('harness.reorderShortcut()')=={'ignore':True}
    p.keyboard.press('Escape')
    p.locator('[data-tab-id="1"] .ws-main').click()
    assert p.evaluate('harness.reorderShortcut()') is None
    p.keyboard.press('Escape')
    p.locator('[data-bookmark-id="folder"] .ws-main').click(modifiers=['Meta'])
    assert p.evaluate('harness.reorderShortcut(999)') is None
    p.evaluate("()=>{const original=document.hasFocus;document.hasFocus=()=>false;harness.restoreFocus=()=>{document.hasFocus=original}}")
    assert p.evaluate('harness.reorderShortcut()') is None
    p.evaluate('harness.restoreFocus()')
    p.locator('button.ws-workspace-name').click()
    assert p.evaluate('harness.reorderShortcut()')=={'ignore':True}
    p.close()
    print('PASS: reorder shortcut targets single selected tabs, bookmarks and folders with focus and editing guards')


    # Both drag paths must identify themselves as sidebar drops. When the
    # background publishes the moved tab under a collapsed folder, show only
    # the active-tab peek, without changing the folder's disclosure.
    for pinned in (False,True):
        data=json.loads(json.dumps(fixture))
        data['workspace']['expanded']=[]
        data['root']['children']=[{'id':'target','title':'Destination','children':[saved('hidden'),saved('existing')]}]
        if pinned:data['root']['children'].append(saved('dragged'))
        data['tabs']=[tab(1,'Dragged','https://example.com/dragged',bookmark='dragged' if pinned else None,active=True),
                      tab(2,'Existing','https://example.com/existing',bookmark='existing')]
        p=disclosure_page(data)
        folder=p.locator('[data-bookmark-id="target"]')
        folder.locator('.ws-folder-toggle[aria-expanded="false"]').wait_for()
        p.evaluate("""()=>{
            const src=document.querySelector('[data-tab-id="1"] .ws-main'),target=document.querySelector('[data-bookmark-id="target"]'),dt=new DataTransfer();
            const y=target.getBoundingClientRect().top+target.getBoundingClientRect().height/2;
            for(const [el,type] of [[src,'dragstart'],[target,'dragenter'],[target,'dragover'],[target,'drop'],[src,'dragend']])
                el.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:dt,clientY:y}));
        }""")
        action='moveBookmark' if pinned else 'saveSelection'
        p.wait_for_function("action=>harness.calls.some(c=>c.workspaceAction===action&&c.arg.parentId==='target'&&c.arg.source==='sidebar-drop')",arg=action)
        sent=p.evaluate("action=>harness.calls.find(c=>c.workspaceAction===action).arg",action)
        if pinned:assert sent['bookmarkId']=='dragged'
        else:assert sent['tabIds']==[1] and sent['bookmarkIds']==[]
        # Mock the confirmed native bookmark write, not a disclosure change.
        p.evaluate("""pinned=>{
            const state=harness.state,folder=state.root.children[0],t=state.tabs[0];
            const moved=pinned?state.root.children.pop():{id:'dragged',title:'Dragged',url:t.url};
            folder.children.push(moved);t.bookmarkId=moved.id;
            state.peekFolders=[['target',t.id]];harness.emit();
        }""",pinned)
        p.locator('[data-bookmark-id="target"].ws-peek-folder').wait_for()
        folder.locator('.ws-folder-toggle[aria-expanded="false"]').wait_for()
        p.locator('#workspace-bookmarks [data-tab-id="1"].ws-active').wait_for()
        assert p.locator('#workspace-bookmarks .ws-bookmark').count()==2
        assert p.locator('[data-bookmark-id="hidden"],[data-bookmark-id="existing"]').count()==0
        assert not p.evaluate("harness.calls.some(c=>c.workspaceAction==='expand')")
        p.close()
    print('PASS: ordinary and saved tab drops preserve collapsed folder disclosure and reveal only the active-tab peek')

    # Native and synthetic drags must retain the entire range, even when
    # started on a middle row or a click changes the live selection after
    # pointerdown. Both all-saved and all-ordinary ranges use the same payload.
    for pinned in (False,True):
        for native in (False,True):
            data=json.loads(json.dumps(fixture))
            data['workspace']['expanded']=[]
            data['root']['children']=[{'id':'target','title':'Destination','children':[]}]
            if pinned:data['root']['children'] += [saved('drag'+str(i)) for i in range(1,4)]
            data['tabs']=[tab(i,'Drag '+str(i),'https://example.com/drag'+str(i),bookmark='drag'+str(i) if pinned else None,active=i==1) for i in range(1,4)]
            data['tabs'].append(tab(4,'Unselected','https://example.com/unselected'))
            p=disclosure_page(data)
            p.locator('[data-tab-id="1"] .ws-main').click()
            p.locator('[data-tab-id="3"] .ws-main').click(modifiers=['Shift'])
            assert p.locator('.ws-selected[data-tab-id]').count()==3
            src=p.locator('[data-tab-id="2"] .ws-main')
            folder=p.locator('[data-bookmark-id="target"]')
            if native:
                src.drag_to(folder.locator('.ws-main'))
            else:
                p.evaluate("""()=>{
                    const src=document.querySelector('[data-tab-id="2"] .ws-main'),target=document.querySelector('[data-bookmark-id="target"]'),dt=new DataTransfer();
                    const y=target.getBoundingClientRect().top+target.getBoundingClientRect().height/2;
                    src.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerId:42,isPrimary:true}));
                    src.dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1,button:0}));
                    src.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:dt}));
                    // A stale native payload must not supersede our full selection.
                    dt.setData('application/x-workspace-item',JSON.stringify({kind:'tab',id:2,windowId:1,workspaceId:'test'}));
                    for(const [el,type] of [[target,'dragenter'],[target,'dragover'],[target,'drop'],[src,'dragend']])
                        el.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:dt,clientY:y}));
                }""")
            p.wait_for_function("harness.calls.some(c=>c.workspaceAction==='saveSelection'&&c.arg.parentId==='target'&&c.arg.source==='sidebar-drop')")
            sent=p.evaluate("harness.calls.find(c=>c.workspaceAction==='saveSelection'&&c.arg.parentId==='target').arg")
            assert set(sent['tabIds'])=={1,2,3} and sent['bookmarkIds']==[],sent
            assert not p.evaluate("harness.calls.some(c=>c.workspaceAction==='moveBookmark')")
            assert len(sent['expectedTree'])==3
            folder.locator('.ws-folder-toggle[aria-expanded="false"]').wait_for()
            p.close()
    print('PASS: multi-row native and captured drags retain all saved and ordinary tabs in the range')

    def offset(row):
        return row.evaluate("e=>e.getBoundingClientRect().top-e.closest('.ws-content').getBoundingClientRect().top")

    # Four nested pinned tabs are one smart-save root, but explicit folder
    # creation must still open the naming overlay and send all four IDs.
    data=json.loads(json.dumps(fixture))
    data['workspace']['expanded']=['nested-saved']
    data['root']['children']=[{'id':'nested-saved','title':'Saved tabs','children':[saved('saved'+str(i)) for i in range(1,5)]}]
    data['tabs']=[tab(i,'Pinned '+str(i),'https://example.com/saved'+str(i),bookmark='saved'+str(i),parent=i-1 if i>1 else None,active=i==1) for i in range(1,5)]
    p=disclosure_page(data)
    for i in range(1,5):p.locator(f'[data-tab-id="{i}"] .ws-main').click(modifiers=['Meta'])
    p.locator('[data-tab-id="4"] .ws-main').click(button='right')
    labels=p.get_by_role('menuitem').all_text_contents()
    assert labels[:2]==['Move to workspace…','Create folder…'],labels
    assert 'Save to bookmarks' not in labels
    p.get_by_role('menuitem',name='Create folder…',exact=True).click()
    assert p.locator('.ws-group-form button[type=submit]').inner_text()=='Create folder'
    p.get_by_placeholder('Folder name').fill('Nested pinned collection')
    p.get_by_placeholder('Folder name').press('Enter')
    p.wait_for_function("harness.calls.some(c=>c.workspaceAction==='groupTabs'&&c.arg.name==='Nested pinned collection')")
    args=p.evaluate("harness.calls.find(c=>c.workspaceAction==='groupTabs'&&c.arg.name==='Nested pinned collection').arg")
    assert set(args['tabIds'])=={1,2,3,4} and not args['bookmarkIds'] and len(args['expectedTree'])==4,args
    p.close()
    print('PASS: a fully saved nested selection can explicitly create a named folder')

    # Contextual panels must not participate in row layout. Exercise both
    # ordinary and virtual lists, an actual folder insertion above the first
    # visible row, and a long independently scrollable workspace manager.
    for count in (70,350):
        data=json.loads(json.dumps(fixture))
        data['workspace']['expanded']=[]
        data['root']['children']=[saved('item'+str(i)) for i in range(count)]
        data['tabs']=[tab(1,'Active','https://example.com/item0',bookmark='item0',active=True),
                      tab(2,'Pinned target','https://example.com/item25',bookmark='item25')]
        data['workspaces']=[dict(id='ws'+str(i),name='Workspace '+str(i),status='closed',containerId=identity,updated=i) for i in range(80)]
        p=disclosure_page(data)
        pane=p.locator('#workspace-content')
        pane.evaluate('''e=>{const host=e.querySelector('#workspace-bookmarks'),s=getComputedStyle(e.closest('#workspace-shell'));e.scrollTop+=host.getBoundingClientRect().top-e.getBoundingClientRect().top+25*(parseFloat(s.getPropertyValue('--ws-row-height'))+parseFloat(s.getPropertyValue('--ws-row-spacing')))+1}''')
        target=p.locator('[data-tab-id="2"]')
        target.wait_for()
        before=pane.evaluate('e=>e.scrollTop')
        initial_offset=offset(target)
        initial_geometry=pane.evaluate('e=>[e.scrollHeight,e.clientHeight]')
        assert abs(initial_offset)<3,initial_offset

        def check_overlay_scroll():
            floating=p.locator('.ws-context-overlay')
            floating.wait_for()
            assert floating.evaluate("e=>getComputedStyle(e).position==='absolute'&&!document.querySelector('#workspace-content').contains(e)")
            assert abs(pane.evaluate('e=>e.scrollTop')-before)<=1
            assert pane.evaluate('e=>[e.scrollHeight,e.clientHeight]')==initial_geometry
            assert abs(offset(target)-initial_offset)<=1

        # A root folder prompt opens at the visible top, not the list top.
        p.get_by_role('button',name='Workspace options').click()
        p.get_by_role('menuitem',name='Create folder…').click()
        check_overlay_scroll()
        p.get_by_placeholder('Folder name').press('Escape')
        p.locator('.ws-context-overlay').wait_for(state='detached')
        assert abs(pane.evaluate('e=>e.scrollTop')-before)<=1

        # Transfer and import panels have the same floating behavior.
        target.locator('.ws-main').click(button='right')
        p.get_by_role('menuitem',name='Move to workspace…').click()
        check_overlay_scroll()
        p.get_by_role('button',name='Cancel transfer').click()
        p.locator('.ws-context-overlay').wait_for(state='detached')
        p.get_by_role('button',name='Workspace options').click()
        p.get_by_role('menuitem',name='Import links…').click()
        check_overlay_scroll()
        p.get_by_role('button',name='Cancel link import').click()
        p.locator('.ws-context-overlay').wait_for(state='detached')

        p.get_by_role('button',name='Workspace options').click()
        p.get_by_role('menuitem',name='Manage workspaces…').click()
        check_overlay_scroll()
        overlay=p.locator('.ws-context-overlay')
        assert overlay.evaluate('e=>e.scrollHeight>e.clientHeight')
        overlay.evaluate('e=>e.scrollTop=240')
        assert overlay.evaluate('e=>e.scrollTop')>=239
        assert abs(pane.evaluate('e=>e.scrollTop')-before)<=1
        p.get_by_role('button',name='Done managing workspaces').click()
        overlay.wait_for(state='detached')
        assert abs(pane.evaluate('e=>e.scrollTop')-before)<=1

        # A successful group creates a new parent before the original row.
        # Preserve the row's viewport offset through the background refresh.
        p.evaluate("""()=>{
            harness.folderWrite=async m=>{
                if(m.workspaceAction!=='groupTabs')return;
                const state=harness.state,children=state.root.children,i=children.findIndex(n=>n.id==='item25');
                children.splice(i,1,{id:'new-group',title:m.arg.name,children:[children[i]]});
                state.workspace.expanded.push('new-group');harness.emit();
            };
        }""")
        target.locator('.ws-main').click(button='right')
        labels=p.get_by_role('menuitem').all_text_contents()
        assert labels[:4]==['Copy URL','Mute tab','Move to workspace…','Create folder…']
        p.get_by_role('menuitem',name='Create folder…').click()
        check_overlay_scroll()
        p.get_by_placeholder('Folder name').fill('New group')
        p.locator('.ws-group-form button[type=submit]').click()
        p.locator('.ws-context-overlay').wait_for(state='detached')
        p.locator('[data-bookmark-id="new-group"]').wait_for()
        p.wait_for_function("document.querySelector('#workspace-content').scrollTop>0")
        assert abs(offset(target)-initial_offset)<=1,(count,offset(target),initial_offset)
        assert pane.evaluate('e=>e.scrollTop')>before
        p.close()
    print('PASS: floating contextual panels preserve ordinary and virtual list geometry, independent overlay scrolling, and folder insertion anchoring')

    for prefix, child_count in [(5,18),(5,230),(230,30)]:
        data=json.loads(json.dumps(fixture))
        data['workspace']['expanded']=['outer']
        data['root']['children']=[saved('pre'+str(i)) for i in range(prefix)]+[
            {'id':'outer','title':'Outer','children':[{'id':'target','title':'Target','children':[saved('child'+str(i)) for i in range(child_count)]},saved('following')]},
            saved('active-bookmark')]+[saved('post'+str(i)) for i in range(20)]
        data['tabs']=[tab(1,'Active','https://example.com/active-bookmark',bookmark='active-bookmark',active=True),tab(2,'Other','https://example.com/other')]
        p=disclosure_page(data)
        pane=p.locator('#workspace-content')
        # Place the target around a third of the way down the viewport.
        pane.evaluate('''(e,n)=>{const host=e.querySelector('#workspace-bookmarks'),style=getComputedStyle(e.closest('#workspace-shell'));const pitch=parseFloat(style.getPropertyValue('--ws-row-height'))+parseFloat(style.getPropertyValue('--ws-row-spacing'));e.scrollTop+=host.getBoundingClientRect().top-e.getBoundingClientRect().top+(n+1)*pitch-120}''',prefix)
        folder=p.locator('[data-bookmark-id="target"]')
        folder.wait_for()
        before=offset(folder)
        assert 90<before<150,before
        active=p.locator('[data-tab-id="1"]')
        assert 0<offset(active)<pane.evaluate('e=>e.clientHeight')
        folder.locator('.ws-main').click()
        folder.locator('.ws-folder-toggle[aria-expanded="true"]').wait_for()
        assert abs(offset(folder)-before)<=1,(prefix,child_count,before,offset(folder))
        assert p.evaluate('''()=>{const e=document.querySelector('[data-tab-id="1"]'),v=document.querySelector('#workspace-content').getBoundingClientRect();return !e||e.getBoundingClientRect().top>=v.bottom}''')
        assert abs(offset(p.locator('[data-bookmark-id="child0"]'))-before-pane.evaluate("e=>parseFloat(getComputedStyle(e.closest('#workspace-shell')).getPropertyValue('--ws-row-height'))+parseFloat(getComputedStyle(e.closest('#workspace-shell')).getPropertyValue('--ws-row-spacing'))"))<=1
        folder.locator('.ws-folder-toggle').click()
        folder.locator('.ws-folder-toggle[aria-expanded="false"]').wait_for()
        assert abs(offset(folder)-before)<=1,(prefix,child_count,before,offset(folder))
        # A real activation must still reveal its destination after disclosure.
        folder.locator('.ws-folder-toggle').click()
        folder.locator('.ws-folder-toggle[aria-expanded="true"]').wait_for()
        p.evaluate("()=>{harness.state.tabs.forEach(t=>t.active=t.id===2);harness.emit()}")
        p.wait_for_function('''()=>{const e=document.querySelector('[data-tab-id="2"].ws-active'),v=document.querySelector('#workspace-content').getBoundingClientRect();return !!e&&e.getBoundingClientRect().top>=v.top-1&&e.getBoundingClientRect().bottom<=v.bottom+1}''')
        p.close()
    print('PASS: nested folder disclosure anchors the clicked row in regular, virtualized and transitioning sections; activation still reveals the destination')

    data=json.loads(json.dumps(fixture))
    data['workspace']['bookmarksVisible']=False
    data['root']['children']=[]
    data['tabs']=[tab(100+i,'Before '+str(i),'https://example.com/before'+str(i)) for i in range(5)]
    parent=tab(10,'Parent','https://example.com/parent');parent['folded']=True
    data['tabs']+=[parent]+[tab(200+i,'Child '+str(i),'https://example.com/child'+str(i),parent=10) for i in range(25)]+[tab(1,'Active','https://example.com/active',active=True)]+[tab(300+i,'After '+str(i),'https://example.com/after'+str(i)) for i in range(20)]
    p=disclosure_page(data);pane=p.locator('#workspace-content')
    parent=p.locator('[data-tab-id="10"]')
    pane.evaluate('e=>e.scrollTop=70');before=offset(parent)
    assert 0<before<200,before
    parent.locator('.ws-tab-toggle').click()
    parent.locator('.ws-tab-toggle[aria-expanded="true"]').wait_for()
    assert abs(offset(parent)-before)<=1,(before,offset(parent))
    parent.locator('.ws-tab-toggle').click()
    parent.locator('.ws-tab-toggle[aria-expanded="false"]').wait_for()
    assert abs(offset(parent)-before)<=1,(before,offset(parent))
    p.close()
    print('PASS: tab-tree disclosure keeps the parent at the same viewport position')
    # Badges count the whole live branch, including nested unloaded tabs,
    # but only when collapsed. Cover both ordinary and attached bookmark rows.
    data=json.loads(json.dumps(fixture))
    data['tabs'] += [tab(8,'Grandchild','https://grand.example/',parent=5),tab(9,'Saved grandchild','https://saved-grand.example/',parent=4)]
    for t in data['tabs']:
        if t['id'] in (1,3,5): t['folded']=True
        if t['id']==8: t['discarded']=True
    p=disclosure_page(data)
    # The active and inactive collapsed-badge pills use the same accent
    # as the current tab in both color schemes, with a stronger inset outline.
    for scheme in ('light','dark'):
        p.emulate_media(color_scheme=scheme)
        accent=p.locator('[data-tab-id="1"]').evaluate("""e=>{
            const s=getComputedStyle(e,e.classList.contains("ws-nested")?"::before":null);return [s.backgroundColor,getComputedStyle(e).color,s.outlineColor]
        }""")
        for tid in (1,3):
            badge=p.locator(f'[data-tab-id="{tid}"] .ws-child-count')
            assert badge.evaluate("""e=>{
                const s=getComputedStyle(e);
                return [s.backgroundColor,s.color,s.outlineColor,s.outlineStyle,s.outlineWidth,s.outlineOffset,s.fontWeight]
            }""")==accent+['solid','2px','-2px','700']
    for tid in (1,3):
        row=p.locator(f'[data-tab-id="{tid}"]')
        badge=row.locator('.ws-child-count')
        assert badge.inner_text()=='2'
        assert row.locator('.ws-tab-toggle').get_attribute('aria-description')=='2 child tabs'
        row.locator('.ws-tab-toggle').click()
        row.locator('.ws-tab-toggle[aria-expanded="true"]').wait_for()
        assert badge.count()==0
        row.locator('.ws-tab-toggle').click()
        badge.wait_for()
        assert badge.inner_text()=='2'
    p.evaluate("()=>{harness.state.tabs=harness.state.tabs.filter(t=>t.id!==8);harness.emit()}")
    p.wait_for_function("""document.querySelector('[data-tab-id="1"] .ws-child-count')?.textContent==='1'""")
    assert p.locator('[data-tab-id="6"] .ws-child-count,.ws-folder-row .ws-child-count').count()==0
    p.close()
    print('PASS: collapsed live tab badges count nested descendants and update when children close')
    assert not errors,errors
    browser.close()
