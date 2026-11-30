"""Optional Chromium DOM smoke test; mocks Firefox APIs, not browser chrome.
Run: python tests/workspace/sidebar_ui_test.py (requires Playwright + Chromium).
"""
import json
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[2]
source = root / 'src/workspace'
core = (source / 'core.mjs').read_text().replace('export ', '')
sidebar = (source / 'sidebar.mjs').read_text().split('\n', 1)[1]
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
            {'id': 'b3', 'title': 'Reference', 'url': 'https://reference.example/'}]}]},
    'tabs': [tab(1, 'Ordinary', 'https://ordinary.example/', active=True),
             tab(2, 'Debugging', url, bookmark='b1'),
             tab(3, 'Docs changed', 'https://docs.example/changed', bookmark='b2'),
             tab(4, 'Child', 'https://child.example/', parent=3),
             tab(5, 'Ordinary child', 'https://other.example/', parent=1)],
    'undoAvailable': True, 'domainRoutes': [],
    'identities': [{'name':'Work','cookieStoreId':'firefox-container-1','colorCode':'#4488ee'}], 'workspaces': [{'id':'other','name':'Research','status':'closed','containerId':identity,'updated':1}],
}
mock = r'''
const state = FIXTURE;
const listeners = [], calls = [];
const emit = () => listeners.forEach(fn=>fn({workspaceChanged:true,windowId:1}));
const toggle = () => {
  state.workspace.bookmarksVisible = !state.workspace.bookmarksVisible;
  if (!state.workspace.bookmarksVisible) state.tabs=state.tabs.filter(t=>!t.bookmarkId||t.active||t.url.startsWith('about:'));
};
window.harness = {calls, state, toggle:()=>{toggle();emit()}, emit, clipboard:''};
Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{harness.clipboard=text}}});
const browser = {
  windows:{getCurrent:async()=>({id:1,type:'normal',incognito:false})},
  sidebarAction:{close:async()=>{}},
  runtime:{getURL:p=>'moz-extension://test/'+p, onMessage:{addListener:fn=>listeners.push(fn)},
    sendMessage:async m=>{
      if(m.workspaceAction==='state')return structuredClone(state);
      calls.push(structuredClone(m));
      if(m.workspaceAction==='markdown')return {text:'- [Docs](<https://docs.example/>)'};
      if(m.workspaceAction==='unloadPolicy')state.workspace.unloadMinutes=m.arg.minutes;
      if(m.workspaceAction==='toggle')toggle();
      if(m.workspaceAction==='activate')state.tabs.forEach(t=>t.active=t.id===m.arg.tabId);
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
    page.set_content('<style>'+(source/'sidebar.css').read_text()+'</style><div id="workspace-shell" hidden></div>')
    page.evaluate('''()=>{const storage=new Map();Object.defineProperty(window,'sessionStorage',{value:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)}})}''')
    page.evaluate('async()=>{\n'+core+'\n'+mock+'\n'+sidebar+'\n}')
    page.locator('.ws-identity').wait_for()
    assert page.locator('.ws-header,.ws-title,.ws-search,.ws-section-head,.ws-row-action').count() == 0
    assert page.locator('.ws-tab .ws-main').first.evaluate('(e)=>getComputedStyle(e).fontSize') == '15px'
    assert page.locator('.ws-tab').first.evaluate('(e)=>e.getBoundingClientRect().height') >= 34
    assert page.locator('.ws-tree-elbow').count() >= 5
    assert page.locator('.ws-tree-trunk').count() >= 2
    assert page.locator('.ws-tree-stem').count() >= 3
    print('PASS: minimal layout, larger rows, tree guides')
    page.locator('.ws-bookmark .ws-main').filter(has_text='Docs').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='activate')")
    assert page.evaluate('harness.calls.at(-1).arg') == {'tabId':3,'bookmarkId':'b2'}
    assert not page.evaluate("harness.calls.some(c=>c.workspaceAction==='openBookmark')")
    page.wait_for_function("document.querySelector('[data-tab-id=\"3\"]')?.classList.contains('ws-active')")
    print('PASS: live bookmark activation')
    page.evaluate('harness.toggle()')
    page.locator('#workspace-shell.ws-shelf-collapsed').wait_for()
    assert page.locator('.ws-search,.ws-bookmarks,.ws-divider,.ws-section-head').count() == 0
    assert page.locator('#workspace-shell > *').count() == 2
    assert page.locator('#workspace-tabs [data-tab-id]').first.get_attribute('data-tab-id') == '3'
    assert page.locator('#workspace-tabs [data-tab-id="2"]').count() == 1
    print('PASS: collapsed layout retains tabs and identity only')
    page.locator('.ws-identity').click(button='right')
    page.get_by_role('menuitem',name='Show bookmarks').click()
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
    page.get_by_role('combobox',name='Destination workspace').select_option('other')
    page.get_by_role('button',name='Confirm workspace transfer').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='transfer')")
    assert page.evaluate('harness.calls.at(-1).arg.workspaceId') == 'other'
    assert {1,5}.issubset(set(page.evaluate('harness.calls.at(-1).arg.tabIds')))
    print('PASS: multiselect workspace transfer')
    page.locator('[data-bookmark-id="folder"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Turn into new workspace').click()
    page.get_by_role('button',name='Confirm workspace transfer').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='transfer'&&c.arg.folderId==='folder')")
    assert page.evaluate('harness.calls.at(-1).arg.folderId') == 'folder'
    print('PASS: folder promotion')
    # Synthetic data transfer mimics a drag starting on a draggable folder title.
    page.evaluate("""()=>{const src=document.querySelector('[data-bookmark-id=\"nested\"] .ws-main'), target=document.querySelector('[data-bookmark-id=\"folder\"]');const dt=new DataTransfer();for(const [el,type] of [[src,'dragstart'],[target,'dragenter'],[target,'dragover'],[target,'drop'],[src,'dragend']])el.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:dt}));}""")
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='moveBookmark'&&c.arg.bookmarkId==='nested'&&c.arg.parentId==='folder')")
    print('PASS: folder-to-folder drag target')
    page.locator('[data-bookmark-id="b2"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Reset to original bookmark URL').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='resetBookmark'&&c.arg.tabId===3)")
    print('PASS: reset bookmark context menu')
    page.locator('[data-bookmark-id="folder"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Copy folder links as Markdown').click()
    page.wait_for_function("harness.clipboard.includes('https://docs.example/')")
    assert page.evaluate('harness.calls.at(-1).arg.bookmarkId') == 'folder'
    print('PASS: Markdown folder copy')
    page.locator('.ws-identity').click(button='right')
    page.get_by_role('menuitem',name='Undo last Arcbery action').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='undo')")
    print('PASS: undo action menu')
    page.locator('.ws-identity').click(button='right')
    page.get_by_role('menuitem',name='Unload inactive tabs…').click()
    page.get_by_role('menuitem',name='After 30 minutes').click()
    page.wait_for_function("harness.state.workspace.unloadMinutes===30")
    print('PASS: per-workspace unloading settings')
    page.locator('[data-tab-id="1"] .ws-main').click(button='right')
    page.get_by_role('menuitem',name='Route ordinary.example here').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='routeDomain'&&c.arg.url==='https://ordinary.example/')")
    print('PASS: domain routing menu')
    assert not errors,errors
    browser.close()
