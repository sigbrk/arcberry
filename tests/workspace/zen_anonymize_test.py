"""Privacy and format regression tests for the local Zen sampler."""
import json
import struct
import sys
import tempfile
import unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'tools'))
from zen_anonymize import MAGIC, decode_mozlz4, make_sample, read_json


def literal_block(raw):
    extra = b''
    if len(raw) >= 15:
        count = len(raw)-15
        extra = b'\xff'*(count//255) + bytes([count%255])
    return MAGIC+struct.pack('<I',len(raw))+bytes([min(15,len(raw))<<4])+extra+raw


class SamplerTests(unittest.TestCase):
    def fixture(self):
        secret = 'secret-personal-identifier'
        url = 'https://private-host.example.org/private-path?token=SECRET#private-fragment'
        def tab(i, group, **extra):
            return dict(zenSyncId=secret+str(i), zenWorkspace=secret+'space', groupId=group,
                userContextId=8675309, pinned=True, entries=[dict(url=url, title=secret, formdata={'private':secret}),
                dict(url=url+'/current',title=secret,postdata_b64=secret)], index=2,
                _zenPinnedInitialState={'entry':{'url':url,'title':secret},'image':secret},
                image=secret, attributes={secret:secret}, extData={secret:secret}, zenStaticLabel=secret, **extra)
        data={'spaces':[{'uuid':secret+'space','name':secret,'containerTabId':8675309,'theme':{secret:secret}}],
              'folders':[{'id':secret+'outer','name':secret,'workspaceId':secret+'space','parentId':None,'emptyTabIds':[secret+'1'],
                 'prevSiblingInfo':{'type':'start','id':None}},
                 {'id':secret+'inner','name':secret,'workspaceId':secret+'space','parentId':secret+'outer','emptyTabIds':[secret+'2'],
                 'prevSiblingInfo':{'type':'tab','id':secret+'3'}}],
              'groups':[{'id':secret+'outer','name':secret,'collapsed':True},{'id':secret+'inner','name':secret}],
              'tabs':[tab(1,secret+'outer',zenIsEmpty=True),tab(2,secret+'inner',zenIsEmpty=True),
                      tab(3,secret+'outer'),tab(4,secret+'inner'),tab(5,None,zenEssential=True)],
              'cookies':[{'name':secret,'value':secret}], 'passwords':[secret],secret:secret}
        for t in data['tabs'][:2]:t['entries']=[{'url':'about:blank'}];t['index']=1
        containers={'identities':[{'userContextId':8675309,'name':secret,'color':'blue','icon':'fingerprint','public':True,'extra':secret}]}
        return data,containers

    def test_strict_projection_and_references(self):
        data,containers=self.fixture(); result=make_sample(data,containers,max_tabs=5)
        text=json.dumps(result)
        for forbidden in ('secret-personal-identifier','private-host','private-path','SECRET','private-fragment','8675309','formdata','postdata','extData','cookies','passwords'):
            self.assertNotIn(forbidden,text)
        sample=result['session']; folders=sample['folders']; tabs=sample['tabs']
        self.assertEqual(len(tabs),5)
        self.assertEqual(folders[1]['parentId'],folders[0]['id'])
        self.assertEqual(folders[1]['emptyTabIds'],[tabs[1]['zenSyncId']])
        self.assertEqual(folders[1]['prevSiblingInfo']['id'],tabs[2]['zenSyncId'])
        self.assertEqual(tabs[3]['zenWorkspace'],sample['spaces'][0]['uuid'])
        self.assertEqual(tabs[3]['userContextId'],result['containers']['identities'][0]['userContextId'])
        self.assertEqual(tabs[3]['_zenPinnedInitialState']['entry']['url'],tabs[3]['entries'][0]['url'])
        self.assertNotEqual(tabs[3]['entries'][0]['url'],tabs[3]['entries'][1]['url'])
        self.assertEqual(tabs[0]['entries'][0]['url'],'about:blank')

    def test_sampling_and_dependencies(self):
        data,containers=self.fixture();result=make_sample(data,containers,max_tabs=1)
        self.assertTrue(result['session']['tabs']);self.assertEqual(len(result['session']['folders']),2)
        self.assertLessEqual(len(result['session']['tabs']),5)

    def test_window_layout(self):
        data,containers=self.fixture();windows={'windows':[{'tabs':data['tabs']}], 'spaces':data['spaces'],'folders':data['folders'],'groups':data['groups']}
        result=make_sample(windows,containers,5)
        self.assertEqual(result['sourceLayout'],'window-based');self.assertEqual(len(result['session']['windows'][0]['tabs']),5)
        self.assertEqual(len(result['session']['folders']),2)

    def test_decode_and_read(self):
        data,_=self.fixture();raw=json.dumps(data).encode()
        block=literal_block(raw);self.assertEqual(decode_mozlz4(block),raw)
        self.assertEqual(decode_mozlz4(MAGIC+struct.pack('<I',7)+b'\x12A\x01\x00'),b'AAAAAAA')
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'zen-sessions.jsonlz4';path.write_bytes(block);self.assertEqual(read_json(path),data)
        with self.assertRaises(ValueError):decode_mozlz4(block[:-1])
        with self.assertRaises(ValueError):make_sample({'unexpected':[]})

if __name__=='__main__': unittest.main()
