"""Optional Chromium regression test for the new-window setup picker."""
import json
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

source = Path(__file__).resolve().parents[2] / 'src/workspace'
html = (source / 'setup.html').read_text().replace('<link rel="stylesheet" href="setup.css">', '<style>' + (source / 'setup.css').read_text() + '</style>').replace('<script type="module" src="setup.mjs"></script>', '')
core = (source / 'core.mjs').read_text().replace('export ', '')
setup = (source / 'setup.mjs').read_text().split('\n', 1)[1]
fixture = dict(workspace=dict(id='fresh', name='Untitled workspace 7', fresh=True, containerId='firefox-default'), identities=[], workspaces=[
    dict(id=f'open-{i}', name=f'Local {i}', status='open', containerId='firefox-default', updated=100+i) for i in range(6)
])
fixture['workspaces'] += [dict(id=f'import-{i}', name=f'Imported {i}', status='archived' if i==11 else 'closed', containerId='firefox-default', updated=i) for i in range(1,12)]
mock = '''
const mockState = FIXTURE, calls = [], listeners = [];
window.harness = {state:mockState, calls, emit:()=>listeners.forEach(fn=>fn({workspaceChanged:true,windowId:1}))};
const browser = {
  tabs:{getCurrent:async()=>({windowId:1})},
  runtime:{onMessage:{addListener:fn=>listeners.push(fn)}, sendMessage:async m=>{
    calls.push(m);return m.workspaceAction==='state'?structuredClone(mockState):true;
  }}
};
'''.replace('FIXTURE',json.dumps(fixture))
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'),headless=True,args=['--no-sandbox','--disable-dev-shm-usage'])
    page = browser.new_page(viewport=dict(width=720,height=640))
    errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
    page.set_content(html)
    page.evaluate('async()=>{'+core+'\n'+mock+'\n'+setup+'\n}')
    assert page.locator('#restore-count').inner_text() == '11 saved · 6 open'
    assert page.locator('.ws-group-label').all_text_contents() == ['Saved workspaces (11)', 'Open workspaces (6)']
    assert page.locator('.ws-choice-row').count() == 17
    assert page.locator('.ws-choice').first.get_attribute('aria-label') == 'Restore Imported 11'
    assert page.locator('#restore-list').evaluate('e=>e.scrollHeight===e.clientHeight && getComputedStyle(e).overflowY==="visible"')
    page.get_by_role('button',name='Focus Local 0',exact=True).scroll_into_view_if_needed()
    assert page.evaluate('window.scrollY') > 0
    page.locator('#search').fill('Imported 1')
    assert page.locator('#restore-count').inner_text() == '11 saved · 6 open · 3 matching'
    assert page.locator('.ws-choice-row').count() == 3
    page.locator('#search').fill('Local 0')
    assert page.locator('.ws-choice-row').count() == 1
    assert page.locator('.ws-group-label').text_content() == 'Open workspaces (1)'
    page.locator('#search').fill('')
    # A setup page already open during an import must update on notifications,
    # and recover on focus even if the notification was missed.
    page.evaluate('''()=>{harness.state.workspaces.push({id:'new-import',name:'New import',status:'closed',containerId:'firefox-default',updated:200});harness.emit()}''')
    page.wait_for_function("document.querySelector('#restore-count').textContent==='12 saved · 6 open'")
    page.evaluate('''()=>{harness.state.workspaces.push({id:'missed-import',name:'Missed import',status:'closed',containerId:'firefox-default',updated:201});window.dispatchEvent(new Event('focus'))}''')
    page.wait_for_function("document.querySelector('#restore-count').textContent==='13 saved · 6 open'")
    page.get_by_role('button',name='Restore Imported 11',exact=True).click()
    assert page.evaluate("harness.calls.some(m=>m.workspaceAction==='restore'&&m.arg.workspaceId==='import-11')")
    assert not errors,errors
    print('PASS: saved-first ordering, all 17 entries, page scrolling, search, refresh and archived import restore command')
    browser.close()
