"""Native preferences DOM smoke test (mocked Firefox messages, Chromium).
Run: python3 tests/workspace/settings_ui_test.py
"""
import json
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[2]
source = root / 'preview/workspace'
core = (source / 'core.mjs').read_text().replace('export ', '')
script = (source / 'settings.mjs').read_text().split('\n', 1)[1]
html = (source / 'settings.html').read_text().replace('<link rel="stylesheet" href="settings.css">', '<style>'+(source/'settings.css').read_text()+'</style>').replace('<script type="module" src="settings.mjs"></script>', '')
mock = r'''
const mockState={appearance:{...appearanceDefaults},closeTabPolicy:'native',loadedBudget:150,
  automaticUnloadingPaused:false,navigationSafeMode:false,autoBackup:{enabled:true},
  workspaces:[{id:'w1',name:'Research',containerId:'firefox-default',status:'open'},{id:'w2',name:'Work',containerId:'firefox-container-1',status:'closed'}],
  identities:[{cookieStoreId:'firefox-container-1',name:'Work identity'}],domainRoutes:[],transactions:[]};
const calls=[],listeners=[];
window.settingsHarness={state:mockState,calls,emit:()=>listeners.forEach(f=>f({workspaceSettingsChanged:true}))};
const browser={runtime:{getManifest:()=>({version:'0.58.0'}),onMessage:{addListener:f=>listeners.push(f)},sendMessage:async m=>{
  if(m.profileCommand!==1||m.windowId!==undefined)throw Error('Expected windowless profile message');
  calls.push(structuredClone(m));
  const a=m.arg;
  switch(m.action){
    case 'state':return structuredClone(mockState);
    case 'appearance':mockState.appearance=normalizeAppearance(a);break;
    case 'closeTabPolicy':mockState.closeTabPolicy=a.policy;break;
    case 'loadedBudget':mockState.loadedBudget=a.cap;break;
    case 'pauseAutomaticUnloading':mockState.automaticUnloadingPaused=a.paused;break;
    case 'navigationSafeMode':mockState.navigationSafeMode=a.enabled;break;
    case 'autoBackupPolicy':mockState.autoBackup.enabled=a.enabled;break;
    case 'routeDomain':{const w=mockState.workspaces.find(w=>w.id===a.workspaceId),domain=new URL(a.url).hostname;mockState.domainRoutes=mockState.domainRoutes.filter(r=>r.domain!==domain||r.containerId!==w.containerId);if(!a.remove)mockState.domainRoutes.push({domain,workspaceId:w.id,containerId:w.containerId});break;}
    case 'exportBackup':return {text:JSON.stringify({format:'arcbery-workspaces',version:1})};
    case 'verifyBackup':return {count:2,checksummed:true};
    case 'importBackup':return {count:2};
    case 'autoBackupNow':return true;
    default:throw Error('Unexpected action '+m.action);
  }
  settingsHarness.emit();return true;
}}};
'''
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'),headless=True,args=['--no-sandbox'])
    page=browser.new_page(viewport={'width':760,'height':950},accept_downloads=True)
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.set_content(html)
    page.evaluate('async()=>{\n'+core+'\n'+mock+'\n'+script+'\n}')
    page.get_by_role('heading',name='Arcbery settings').wait_for()
    page.get_by_label('Font size',exact=True).select_option('19')
    page.get_by_label('Row height',exact=True).select_option('44')
    page.get_by_label('Row spacing',exact=True).select_option('6')
    page.get_by_label('Show workspace header').uncheck()
    page.get_by_label('Indentation',exact=True).select_option('24')
    page.get_by_label('Default folder color').select_option('#f6a823')
    page.get_by_label('Show tree lines').uncheck()
    page.wait_for_function("settingsHarness.state.appearance.treeLines===false")
    assert page.evaluate('settingsHarness.state.appearance')==dict(fontSize=19,rowHeight=44,rowSpacing=6,indent=24,folderColor='#f6a823',treeLines=False,showHeader=False)
    page.get_by_role('button',name='Reset appearance defaults').click()
    page.wait_for_function("settingsHarness.state.appearance.fontSize===15")
    page.get_by_label('After closing a tab').select_option('siblings')
    page.get_by_label('Loaded-tab budget').fill('80')
    page.get_by_label('Loaded-tab budget').press('Tab')
    page.get_by_label('Pause automatic unloading').check()
    page.get_by_label('Pause automatic tab actions').check()
    page.get_by_label('Enable automatic backups').uncheck()
    page.wait_for_function("settingsHarness.state.autoBackup.enabled===false")
    assert page.evaluate('settingsHarness.state.closeTabPolicy')=='siblings'
    assert page.evaluate('settingsHarness.state.loadedBudget')==80
    assert page.evaluate('settingsHarness.state.automaticUnloadingPaused&&settingsHarness.state.navigationSafeMode')
    page.get_by_label('Domain',exact=True).fill('docs.example')
    page.get_by_label('Destination workspace').select_option('w2')
    page.get_by_role('button',name='Add rule').click()
    page.get_by_text('docs.example',exact=True).wait_for()
    assert page.evaluate('settingsHarness.state.domainRoutes[0].containerId')=='firefox-container-1'
    page.get_by_role('button',name='Remove rule for docs.example in Work identity').click()
    page.get_by_text('No domain rules configured.').wait_for()
    with page.expect_download() as download:
        page.get_by_role('button',name='Export backup').click()
    assert download.value.suggested_filename.startswith('arcbery-backup-')
    page.get_by_label('Import backup').set_input_files({'name':'test.json','mimeType':'application/json','buffer':b'{"format":"arcbery-workspaces","version":1}'})
    page.get_by_text('Checksum verified',exact=False).wait_for()
    assert not page.evaluate("settingsHarness.calls.some(m=>m.action==='importBackup')")
    page.get_by_role('button',name='Import as new workspaces').click()
    page.get_by_text('Imported 2 workspaces.',exact=True).wait_for()
    page.evaluate("settingsHarness.state.closeTabPolicy='native';settingsHarness.emit()")
    page.wait_for_function("document.getElementById('closeTabPolicy').value==='native'")
    assert not errors,errors
    browser.close()
print('PASS: native preferences UI, profile settings, routing, backup download, validated import, and external refresh')
