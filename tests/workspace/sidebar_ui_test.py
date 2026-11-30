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
    'identities': [], 'workspaces': [],
}
mock = r'''
const state = FIXTURE;
const listeners = [], calls = [];
const emit = () => listeners.forEach(fn=>fn({workspaceChanged:true,windowId:1}));
const toggle = () => {
  state.workspace.bookmarksVisible = !state.workspace.bookmarksVisible;
  if (!state.workspace.bookmarksVisible) state.tabs=state.tabs.filter(t=>!t.bookmarkId||t.active||t.url.startsWith('about:'));
};
window.harness = {calls, state, toggle:()=>{toggle();emit()}, emit};
const browser = {
  windows:{getCurrent:async()=>({id:1,type:'normal',incognito:false})},
  sidebarAction:{close:async()=>{}},
  runtime:{getURL:p=>'moz-extension://test/'+p, onMessage:{addListener:fn=>listeners.push(fn)},
    sendMessage:async m=>{
      if(m.workspaceAction==='state')return structuredClone(state);
      calls.push(structuredClone(m));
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
    page.locator('.ws-title').wait_for()
    assert page.locator('.ws-title').inner_text() == 'Project'
    assert page.locator('.ws-tree-elbow').count() >= 5
    assert page.locator('.ws-tree-trunk').count() >= 2
    assert page.locator('.ws-tree-stem').count() >= 3
    assert page.locator('.ws-tree-guide').first.evaluate('(e)=>getComputedStyle(e).borderInlineStartWidth') == '1px'
    print('PASS: nested bookmark and tab branch guides')
    page.locator('.ws-bookmark .ws-main').filter(has_text='Docs').click()
    page.wait_for_function("harness.calls.some(c=>c.workspaceAction==='activate')")
    assert page.evaluate('harness.calls.at(-1).arg') == {'tabId':3,'bookmarkId':'b2'}
    assert not page.evaluate("harness.calls.some(c=>c.workspaceAction==='openBookmark')")
    page.wait_for_function("document.querySelector('[data-tab-id=\\\"3\\\"]')?.classList.contains('ws-active')")
    print('PASS: live bookmark click activates the existing tab ID')
    search = page.get_by_role('textbox',name='Search bookmarks')
    search.fill('Doc'); search.focus()
    page.evaluate('harness.emit()')
    page.evaluate('harness.toggle()')  # Simulate keyboard command with search focused.
    page.locator('#workspace-shell.ws-shelf-collapsed').wait_for()
    assert page.locator('.ws-search,.ws-bookmarks,.ws-bookmark-head,.ws-divider,.ws-section-head').count() == 0
    assert page.locator('#workspace-shell > *').count() == 2
    assert page.locator('#workspace-tabs [data-tab-id]').first.get_attribute('data-tab-id') == '3'
    assert page.locator('#workspace-tabs [data-tab-id="2"]').count() == 1
    assert page.locator('#workspace-tabs [data-tab-id="4"] .ws-tree-elbow').count() == 1
    print('PASS: collapsed layout removes all shelf chrome, even with focused search')
    page.get_by_role('button',name='Show bookmarks',exact=True).click()
    page.get_by_role('textbox',name='Search bookmarks').wait_for()
    assert page.get_by_role('textbox',name='Search bookmarks').input_value() == 'Doc'
    assert page.locator('#workspace-shell.ws-shelf-collapsed').count() == 0
    print('PASS: header toggle restores bookmark shelf')
    assert not errors,errors
    browser.close()
