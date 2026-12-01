"""Chromium DOM test for the palette; Firefox runtime APIs are mocked."""
from pathlib import Path
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parents[2]/'src/workspace'
html=(root/'palette.html').read_text().replace('<link rel="stylesheet" href="palette.css">','<style>'+(root/'palette.css').read_text()+'</style>').replace('<script type="module" src="palette.mjs"></script>','')
script=(root/'palette.mjs').read_text()
mock='''
const calls=[];window.calls=calls;window.close=()=>{window.closedByPalette=true};
const browser={windows:{getCurrent:async()=>({id:12})},sidebarAction:{toggle:async()=>{}},runtime:{sendMessage:async m=>{calls.push(m);if(m.workspaceAction==='paletteContext')return {name:'Research',mode:MODE,tabId:1,url:'https://current.example/'};if(m.workspaceAction==='paletteSearch'){await new Promise(r=>setTimeout(r,30));return m.arg.text==='docs'?[{kind:'bookmark',id:'b',workspaceId:'a',title:'Docs',url:'https://docs.example/'}]:m.arg.text==='@docs'?[{kind:'bookmark',id:'other',workspaceId:'b',title:'Other docs',url:'https://other.example/'}]:[]};return true}}};
'''
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox','--disable-dev-shm-usage'])
    for mode in ('current','new'):
        page=b.new_page(viewport={'width':570,'height':530});errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
        page.set_content(html);page.evaluate('async()=>{'+mock.replace('MODE',repr(mode))+script+'}')
        inp=page.get_by_role('textbox',name='Search or navigate');assert inp.evaluate('(e)=>document.activeElement===e')
        if mode=='new':
            inp.press('Enter');page.wait_for_function("calls.some(m=>m.workspaceAction==='paletteNavigate'&&m.arg.newTab===true&&m.arg.text==='')")
        else:
            inp.fill('docs');inp.press('Enter');page.wait_for_function("calls.some(m=>m.workspaceAction==='paletteChoose'&&m.arg.id==='b')")
            assert not page.evaluate("calls.some(m=>m.workspaceAction==='paletteNavigate')")
            inp.fill('@docs');page.get_by_role('option').filter(has_text='Other docs').wait_for();inp.press('Enter');page.wait_for_function("calls.some(m=>m.workspaceAction==='paletteChoose'&&m.arg.workspaceId==='b')")
            inp.fill('https://new.example/');page.get_by_role('option').filter(has_text='https://new.example/').wait_for();inp.press('Enter');page.wait_for_function("calls.some(m=>m.workspaceAction==='paletteNavigate'&&m.arg.newTab===false&&m.arg.tabId===1)")
        assert not errors,errors
        page.close()
    b.close()
print('PASS: command palette current/new navigation, prefix selection, and immediate Enter waits for results')
