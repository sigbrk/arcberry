"""Offline converter regression tests; no personal session data in repository."""
import importlib.util
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
ROOT=Path(__file__).resolve().parents[2]
SCRIPT=ROOT/'tools/zen_to_arcbery.py'
spec=importlib.util.spec_from_file_location('zen_to_arcbery',SCRIPT)
mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)


def tab(tid,url,*,pinned=True,group=None,space='one',cid=1,original=None,empty=False):
    t={'zenSyncId':tid,'zenWorkspace':space,'userContextId':cid,'pinned':pinned,'zenIsEmpty':empty,'entries':[{'url':url,'title':tid}],'index':1}
    if group:t['groupId']=group
    if original:t['_zenPinnedInitialState']={'entry':{'url':original,'title':'Original'}}
    return t


def fixture():
    def folder(fid,parent,prev,empty,collapsed=True):
        return {'id':fid,'name':fid,'workspaceId':'one','parentId':parent,'prevSiblingInfo':prev,'emptyTabIds':empty,'collapsed':collapsed,'pinned':True}
    return {'spaces':[{'uuid':'one','name':'Research','containerTabId':1},{'uuid':'two','name':'Other','containerTabId':1}],
            'folders':[folder('root-folder',None,{'type':'tab','id':'a'},['p','p2'],False),folder('nested','root-folder',{'type':'tab','id':'b'},['p2']),folder('empty',None,{'type':'group','id':'root-folder'},[])],
            'tabs':[tab('a','https://a.example/'),tab('p','about:blank',group='root-folder',empty=True,cid=0),tab('b','https://b.example/changed',group='root-folder',original='https://b.example/original'),tab('p2','about:blank',group='nested',empty=True,cid=0),tab('c','https://c.example/',group='nested'),tab('d','https://d.example/',pinned=False),{**tab('e','https://e.example/',space=None,cid=0),'zenEssential':True}]}


class Tests(unittest.TestCase):
    def test_hierarchy_order_initial_url_and_empty_placeholders(self):
        b,r=mod.convert(fixture());ws=b['workspaces'][0]; children=ws['root']['children']
        self.assertEqual([x['title'] for x in children],['a','root-folder','empty','Recovered pinned navigation'])
        self.assertEqual([x['title'] for x in children[1]['children']],['Original','nested'])
        self.assertEqual(children[1]['children'][0]['url'],'https://b.example/original')
        self.assertEqual(children[1]['children'][1]['children'][0]['url'],'https://c.example/')
        self.assertEqual(children[3]['children'][0]['url'],'https://b.example/changed')
        self.assertIn(children[1]['id'],ws['expanded']);self.assertNotIn(children[1]['children'][1]['id'],ws['expanded'])
        self.assertEqual(r['counts']['empty_records_skipped'],2);self.assertEqual(r['counts']['pinned_bookmarks'],4)
        self.assertEqual(r['counts']['source_folders'],3)
        self.assertEqual(ws['containerId'],b['workspaces'][1]['containerId'])
        self.assertTrue(ws['tabs'][0]['discarded']);self.assertFalse(ws['tabs'][0]['active'])
        self.assertEqual(b['workspaces'][2]['name'],'Zen Essentials')
        self.assertEqual(b['workspaces'][2]['containerId'],'firefox-default')
    def test_wrong_container_remapped_automatically_and_no_overwrite(self):
        source=fixture();source['tabs'][0]['userContextId']=9
        with tempfile.TemporaryDirectory() as d:
            inp=Path(d)/'session.json';out=Path(d)/'out.json';inp.write_text(json.dumps(source));orig=inp.read_bytes()
            cmd=[sys.executable,str(SCRIPT),str(inp)]
            dry=subprocess.run(cmd,capture_output=True,text=True,check=True)
            self.assertEqual(json.loads(dry.stdout)['warnings']['tab_identity_mismatch'],1)
            self.assertEqual(json.loads(dry.stdout)['counts']['tabs_container_remapped'],1)
            self.assertNotIn('https://a.example',dry.stdout)
            subprocess.run(cmd+['-o',str(out)],check=True,capture_output=True)
            saved=out.read_bytes();self.assertEqual(inp.read_bytes(),orig)
            self.assertEqual(out.stat().st_mode&0o777,0o600)
            self.assertEqual([i['id'] for i in json.loads(saved)['identities']],['zen-container-1'])
            self.assertNotEqual(subprocess.run(cmd+['-o',str(out),'--allow-container-remap'],capture_output=True).returncode,0);self.assertEqual(out.read_bytes(),saved)
            legacy=Path(d)/'legacy.json'
            subprocess.run(cmd+['-o',str(legacy),'--allow-container-remap'],check=True,capture_output=True)
    def test_space_identity_overrides_all_tab_identities(self):
        s=fixture();s['spaces'][1]['containerTabId']=2
        s['spaces'].append({'uuid':'default','name':'Default','containerTabId':0})
        s['tabs'][0]['userContextId']=0 # Arc-imported pinned tab
        s['tabs'][2]['userContextId']=99 # stale identity in nested folder
        del s['tabs'][4]['userContextId'];del s['tabs'][4]['zenWorkspace'] # infer space from folder
        s['tabs'][5]['userContextId']=2 # ordinary tab wrongly in another existing identity
        s['tabs'] += [tab('other-pinned','https://other.example/pinned',space='two',cid=0),
                      tab('other-open','https://other.example/open',space='two',cid=99,pinned=False),
                      tab('default-open','https://default.example/',space='default',cid=1,pinned=False),
                      tab('bad-id','https://other.example/bad',space='two',cid='obsolete',pinned=False),
                      tab('missing-space','https://orphan.example/',space='missing',cid=7,pinned=False)]
        b,r=mod.convert(s,{'identities':[{'userContextId':1,'name':'Research profile'},{'userContextId':2,'name':'Other profile'}]})
        self.assertEqual({i['id'] for i in b['identities']},{'zen-container-1','zen-container-2','zen-container-7'})
        self.assertEqual([w['containerId'] for w in b['workspaces']],['zen-container-1','zen-container-2','firefox-default','firefox-default','zen-container-7'])
        for w in b['workspaces']:
            self.assertTrue(all(t['cookieStoreId']==w['containerId'] for t in w['tabs']))
        self.assertEqual(r['counts']['tabs_container_remapped'],8)
        self.assertEqual(r['warnings']['invalid_tab_identity'],1)
        self.assertEqual([w['identity_mismatches'] for w in r['workspaces']],[4,3,1,0,0])
        self.assertEqual(b['workspaces'][0]['root']['children'][0]['url'],'https://a.example/')
        self.assertEqual(b['workspaces'][1]['root']['children'][0]['url'],'https://other.example/pinned')
        self.assertEqual(r['warnings']['orphan_tabs_recovered'],1)
        as_bookmarks,_=mod.convert(s,ordinary_as_bookmarks=True)
        self.assertTrue(all(not w['tabs'] for w in as_bookmarks['workspaces']))
        self.assertEqual(as_bookmarks['workspaces'][1]['root']['children'][-1]['title'],'Recovered ordinary tabs')
    def test_missing_authoritative_space_does_not_guess_invalid_identity(self):
        s=fixture();s['tabs'].append(tab('orphan','https://orphan.example/',space='missing',cid='invalid'))
        with self.assertRaisesRegex(ValueError,'numeric container'):mod.convert(s)
    def test_import_restore_and_open_use_space_identity(self):
        s=fixture();s['tabs'][0]['userContextId']=0;s['tabs'][5]['userContextId']=99
        backup,_=mod.convert(s)
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'backup.json';p.write_text(json.dumps(backup))
            subprocess.run(['node','--input-type=module','-e',"""
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createWorkspaceController} from './src/workspace/controller.mjs';
import {STORAGE_KEY} from './src/workspace/core.mjs';
import {mockBrowser} from './tests/workspace/mock-browser.mjs';
const m=mockBrowser(), errors=[];
const first=m.addWindow({emit:false,url:'https://existing.example/'});
let seq=0;
const c=createWorkspaceController(m.api,{uuid:()=>`ws-${++seq}`,warn:e=>errors.push(e)});
await c.start();
const settle=async()=>{for(let i=0;i<12;i++)await c.idle();assert.deepEqual(errors,[])};
await settle();
await c.command(first.id,'importBackup',{text:readFileSync(process.argv[1],'utf8')});await settle();
const target=Object.values(m.storage[STORAGE_KEY].workspaces).find(w=>w.name==='Research');
assert.ok(target);assert.notEqual(target.containerId,'firefox-default');
assert.ok(target.snapshot.every(t=>t.cookieStoreId===target.containerId));
const fresh=m.addWindow();await settle();
await c.command(fresh.id,'restore',{workspaceId:target.id});await settle();
let state=await c.command(fresh.id,'state');
assert.equal(state.workspace.containerId,target.containerId);
assert.equal(state.tabs.find(t=>t.url==='https://d.example/').cookieStoreId,target.containerId);
const pinned=state.root.children.find(n=>n.url==='https://a.example/');assert.ok(pinned);
await c.command(fresh.id,'openBookmark',{bookmarkId:pinned.id});await settle();
state=await c.command(fresh.id,'state');
assert.equal(state.tabs.find(t=>t.bookmarkId===pinned.id).cookieStoreId,target.containerId);
assert.ok(state.tabs.every(t=>t.cookieStoreId===target.containerId));
""",str(p)],cwd=ROOT,check=True)
    def test_cycles_and_missing_folder_rejected(self):
        s=fixture();s['folders'][0]['parentId']='nested'
        with self.assertRaisesRegex(ValueError,'Cycle'):mod.convert(s)
        s=fixture();s['folders'].pop(1)
        with self.assertRaisesRegex(ValueError,'missing folder'):mod.convert(s)
    def test_mozlz4_input_and_backup_schema(self):
        raw=json.dumps(fixture()).encode();n=len(raw)-15;length=b'\xff'*(n//255)+bytes([n%255])
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'zen-sessions.jsonlz4';p.write_bytes(b'mozLz40\0'+struct.pack('<I',len(raw))+b'\xf0'+length+raw)
            out=Path(d)/'out.json';subprocess.run([sys.executable,str(SCRIPT),str(p),'-o',str(out)],check=True,capture_output=True)
            subprocess.run(['node','--input-type=module','-e',"import{readFileSync}from'node:fs';import{validateBackup}from'./src/workspace/backup.mjs';validateBackup(readFileSync(process.argv[1],'utf8'));",str(out)],cwd=ROOT,check=True)
    def test_large_saved_tree_and_optional_recovery_bookmarks(self):
        s=fixture();s['tabs'].extend(tab(f't{i}',f'https://example.invalid/{i}') for i in range(20000));b,r=mod.convert(s,ordinary_as_bookmarks=True)
        self.assertEqual(r['counts']['pinned_bookmarks'],20004);self.assertEqual(r['counts']['ordinary_bookmarks'],1)
        self.assertTrue(all(not w['tabs'] for w in b['workspaces']))
        self.assertEqual(sum(w['bookmarks'] for w in r['workspaces']),20006)
    def test_sample_cannot_be_mistaken_for_real_data(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'sample.json';out=Path(d)/'out.json';p.write_text(json.dumps({'format':'arcbery-zen-structural-sample','session':fixture()}))
            result=subprocess.run([sys.executable,str(SCRIPT),str(p),'-o',str(out)],capture_output=True,text=True)
            self.assertNotEqual(result.returncode,0);self.assertFalse(out.exists());self.assertIn('Synthetic sample',result.stderr)

if __name__=='__main__':unittest.main()
