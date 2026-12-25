"""Container-warning navigation smoke tests with mocked Firefox APIs.
Run: python3 tests/workspace/identity_warning_ui_test.py (Playwright + Chromium).
"""
import json
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

source = Path(__file__).resolve().parents[2] / 'preview/workspace'
core = (source / 'core.mjs').read_text().replace('export ', '')
sidebar = (source / 'picker-view.mjs').read_text().split('\n', 1)[1].replace('export ', '') + '\n' + (source / 'sidebar.mjs').read_text().split('\n', 2)[2]
correct = 'firefox-container-1'
wrong = 'firefox-container-2'


def tab(id, title, *, container=correct, parent=None, bookmark=None, active=False, url=None):
    return dict(id=id, title=title, url=url or f'https://example.com/{id}',
                cookieStoreId=container, parentId=parent, bookmarkId=bookmark,
                active=active, folded=False)


fixture = {
    'workspace': {'id':'warning-test','name':'Project','containerId':correct,
                  'fresh':False,'bookmarksVisible':True,'expanded':[]},
    'root': {'id':'root','children':[{'id':'folder','title':'Folder','children':[
        {'id':'saved','title':'Saved parent','url':'https://example.com/2'}]}]},
    'tabs': [tab(1,'Initial tab',active=True),tab(2,'Saved parent',bookmark='saved'),
             tab(3,'Wrong child',parent=2,container=wrong),
             tab(4,'Browser settings',container='firefox-default',url='about:config')]
            + [tab(i,f'Other {i}') for i in range(10,240)]
            + [tab(500,'Offscreen mismatch',container='firefox-default')],
    'identities':[{'name':'Work','cookieStoreId':correct},{'name':'Other','cookieStoreId':wrong}],
    'workspaces':[], 'domainRoutes':[], 'identityMismatchCount':2,
}
mock = r'''
const state=FIXTURE;
const calls=[],listeners=[];
const emit=()=>listeners.forEach(fn=>fn({workspaceChanged:true,windowId:1}));
window.harness={state,calls,emit};
const browser={windows:{getCurrent:async()=>({id:1,type:'normal',incognito:false})},
  runtime:{getURL:p=>'moz-extension://test/'+p,onMessage:{addListener:fn=>listeners.push(fn)},
    sendMessage:async m=>{
      if(m.workspaceAction==='state')return structuredClone(state);
      calls.push(structuredClone(m));
      if(m.workspaceAction==='activate')state.tabs.forEach(t=>t.active=t.id===m.arg.tabId);
      emit();return true;
    }}};
'''.replace('FIXTURE',json.dumps(fixture))

with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'),
                              headless=True,args=['--no-sandbox','--disable-dev-shm-usage'])
    page=browser.new_page(viewport={'width':360,'height':520})
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.set_default_timeout(5000)
    page.set_content('<style>'+(source/'sidebar.css').read_text()+'</style><div id="workspace-shell" hidden></div>')
    page.evaluate('''()=>{const storage=new Map();Object.defineProperty(window,'sessionStorage',{value:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)}})}''')
    page.evaluate('async()=>{\n'+core+'\n'+mock+'\n'+sidebar+'\n}')
    warning=page.get_by_role('button',name='Go to next mismatched tab (right-click for list or repair)')
    warning.wait_for()
    assert warning.inner_text()=='⚠ 2'
    assert page.locator('[data-tab-id="3"]').count()==0

    def visible_active(id):
        page.wait_for_function('''id=>{const e=document.querySelector(`[data-tab-id="${id}"].ws-active`),v=document.querySelector('#workspace-content').getBoundingClientRect();return !!e&&e.getBoundingClientRect().top>=v.top-1&&e.getBoundingClientRect().bottom<=v.bottom+1}''',arg=id)

    warning.click();visible_active(3)
    assert page.locator('[data-bookmark-id="folder"] .ws-folder-toggle').get_attribute('aria-expanded')=='false'
    assert page.locator('[data-tab-id="3"] .ws-identity-mismatch').get_attribute('title').startswith('Actual identity: Other.')
    warning.click();visible_active(500)
    assert page.locator('#workspace-tabs.ws-virtual').count()==1
    warning.click();visible_active(3)
    assert page.evaluate('harness.calls.every(c=>c.workspaceAction==="activate")')
    print('PASS: warning cycles through a hidden bookmark child and an offscreen virtualized tab; folded folders stay folded')

    warning.click(button='right')
    assert page.get_by_role('menuitem',name='Wrong child · Other').count()==1
    assert page.get_by_role('menuitem',name='Browser settings · Default identity').count()==0
    page.get_by_role('menuitem',name='Offscreen mismatch · Default identity').click()
    visible_active(500)
    warning.click(button='right')
    page.get_by_role('menuitem',name='Repair container mismatches…').click()
    page.get_by_role('button',name='Confirm identity change').wait_for()
    assert page.evaluate('harness.calls.every(c=>c.workspaceAction==="activate")')
    page.get_by_role('button',name='Cancel identity change').click()
    print('PASS: right-click lists only actual mismatches with identities and keeps repair behind confirmation')

    # A single mismatch that is already active must still be scrolled into view.
    page.evaluate('()=>{harness.state.tabs.find(t=>t.id===3).cookieStoreId="firefox-container-1";harness.state.identityMismatchCount=1;harness.emit()}')
    page.wait_for_function('document.querySelector("button.ws-identity-mismatch")?.textContent==="⚠ 1"')
    page.locator('#workspace-content').evaluate('e=>e.scrollTop=0')
    page.wait_for_function('''()=>{const r=document.querySelector('[data-tab-id="500"]');return !r||r.getBoundingClientRect().top>=document.querySelector('#workspace-content').getBoundingClientRect().bottom}''')
    warning.click();visible_active(500)
    page.evaluate('()=>{harness.state.tabs.find(t=>t.id===500).cookieStoreId="firefox-container-1";harness.state.identityMismatchCount=0;harness.emit()}')
    warning.wait_for(state='detached')
    assert not errors,errors
    print('PASS: an already-active single mismatch is revealed again; management-page exception does not create a warning')
    browser.close()
