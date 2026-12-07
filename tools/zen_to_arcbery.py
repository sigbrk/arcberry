#!/usr/bin/env python3
"""Offline Zen session -> Arcbery v1 backup converter. Python 3.9+; no dependencies.

Dry-run by default. No browser, network or original profile writes. Output JSON
contains real private URLs and names: keep it local, never upload it.
"""
from __future__ import annotations
import argparse
import json
import os
import re
import struct
from collections import Counter, defaultdict
from pathlib import Path
from datetime import datetime, timezone

MAGIC = b'mozLz40\0'
LIMIT = 256 * 1024 * 1024


def decode_mozlz4(raw: bytes) -> bytes:
    """Decode Mozilla's size-prefixed raw LZ4 block, with strict bounds."""
    if len(raw) < 12 or raw[:8] != MAGIC:
        raise ValueError('Not a Mozilla mozLz4 session file.')
    size = struct.unpack_from('<I', raw, 8)[0]
    if size > LIMIT:
        raise ValueError('Session exceeds the 256 MiB safety limit.')
    src = memoryview(raw)[12:]
    out = bytearray()
    i = 0

    def length(base):
        nonlocal i
        if base == 15:
            while True:
                if i >= len(src):
                    raise ValueError('Truncated LZ4 length.')
                n = src[i]
                i += 1
                base += n
                if n != 255:
                    break
        return base

    while i < len(src):
        token = src[i]
        i += 1
        literals = length(token >> 4)
        if i + literals > len(src) or len(out) + literals > size:
            raise ValueError('Invalid LZ4 literal run.')
        out.extend(src[i:i+literals])
        i += literals
        if i == len(src):
            break
        if i + 2 > len(src):
            raise ValueError('Truncated LZ4 offset.')
        offset = src[i] | (src[i+1] << 8)
        i += 2
        count = length(token & 15) + 4
        if offset == 0 or offset > len(out) or len(out) + count > size:
            raise ValueError('Invalid LZ4 match.')
        # LZ4 match runs may overlap their own output.
        pattern = bytes(out[-offset:])
        copies, remainder = divmod(count, offset)
        out.extend(pattern * copies + pattern[:remainder])
    if len(out) != size:
        raise ValueError('Decompressed length does not match header.')
    return bytes(out)


def read_json(path: Path):
    if path.stat().st_size > LIMIT:
        raise ValueError('Input exceeds the 256 MiB safety limit.')
    raw = path.read_bytes()
    if raw.startswith(MAGIC):
        raw = decode_mozlz4(raw)
    value = json.loads(raw)
    if not isinstance(value, dict):
        raise ValueError('Expected a JSON object.')
    return value



def records(value):
    if value is None:
        return []
    if not isinstance(value, list) or any(not isinstance(x, dict) for x in value):
        raise ValueError('Invalid session record array.')
    return value


def key(value):
    return str(value) if value is not None and value != '' else None


def container(value):
    if value is None:
        return 0
    if isinstance(value, bool) or not str(value).isdigit():
        raise ValueError('Unrecognized numeric container identity.')
    return int(value)


def entry(tab):
    entries = records(tab.get('entries'))
    if not entries:
        return {}
    index = tab.get('index', len(entries))
    if not isinstance(index, int) or not 1 <= index <= len(entries):
        raise ValueError('Invalid active history entry index.')
    return entries[index - 1]


def valid_url(url):
    return (isinstance(url, str) and len(url) <= 16384 and
            re.match(r'^[a-z][a-z0-9+.-]*:', url, re.I) and
            not re.search(r'[\x00-\x1f\x7f]', url))


BLANK = {'about:blank', 'about:newtab', 'about:home', ''}


def title(value, fallback, limit=16384):
    value = value if isinstance(value, str) and value.strip() else fallback
    if len(value) > limit:
        raise ValueError('Title exceeds Arcbery backup limits; no conversion written.')
    return value


def convert(source, identities=None, *, ordinary_as_bookmarks=False):
    sample = source.get('format') == 'arcbery-zen-structural-sample'
    if sample:
        identities = identities or source.get('containers')
        source = source['session']
    if not isinstance(source.get('tabs'), list) or not isinstance(source.get('spaces'), list):
        raise ValueError('Expected Zen top-level spaces/tabs/folders session (as in the structural sample).')
    raw_tabs = records(source['tabs'])
    raw_folders = records(source.get('folders'))
    groups = {key(g.get('id')): g for g in records(source.get('groups'))}
    spaces = {}
    space_containers = {}
    folder_data = {}
    stats = Counter()
    issues = Counter()
    workspace_issues = Counter()
    contexts = {}
    identity_data = {container(i.get('userContextId')): i for i in records((identities or {}).get('identities')) if i.get('userContextId') is not None}
    next_id = 0

    def fresh(prefix):
        nonlocal next_id
        next_id += 1
        return f'zen-{prefix}-{next_id}'

    def ctx(cid):
        if cid == 0:
            return 'firefox-default'
        if cid not in contexts:
            i = identity_data.get(cid, {})
            contexts[cid] = {'id': f'zen-container-{cid}', 'name': title(i.get('name'), f'Zen identity {cid}', 256),
                             'color': i.get('color') or 'blue', 'icon': i.get('icon') or 'fingerprint'}
            if not i:
                issues['container_metadata_missing'] += 1
        return contexts[cid]['id']

    def add_space(sid, name, cid):
        if sid in spaces:
            raise ValueError('Duplicate workspace ID.')
        wsid = fresh('workspace')
        space_containers[sid] = cid
        spaces[sid] = {'id': wsid, 'name': name, 'containerId': ctx(cid), 'status': 'closed',
                       'bookmarksVisible': True, 'expanded': [], 'unloadMinutes': 0,
                       'tabs': [], 'root': {'id': fresh('root'), 'title': name, 'children': []}}
        return spaces[sid]

    for s in records(source['spaces']):
        sid = key(s.get('uuid', s.get('id')))
        if sid is None:
            raise ValueError('Workspace without an ID.')
        ws = add_space(sid, title(s.get('name'), 'Recovered workspace', 256), container(s.get('containerTabId', s.get('userContextId'))))
        ws['bookmarksVisible'] = not bool(s.get('hasCollapsedPinnedTabs'))
    if not spaces:
        raise ValueError('No workspaces in session.')
    for f in raw_folders:
        fid = key(f.get('id'))
        if fid is None or fid in folder_data:
            raise ValueError('Missing or duplicate folder ID.')
        if f.get('splitViewGroup') or f.get('splitView') or groups.get(fid,{}).get('splitView'):
            issues['split_groups_converted_to_folders'] += 1
        if f.get('isLiveFolder') or f.get('liveFolderId'):
            issues['live_folder_metadata_not_supported'] += 1
        folder_data[fid] = {**groups.get(fid, {}), **f}
    # A missing folder record would make nesting ambiguous. Refuse rather than
    # silently treating an incomplete source as a successful complete import.
    for t in raw_tabs:
        fid = key(t.get('groupId'))
        if fid and fid not in folder_data:
            raise ValueError('Tab refers to a missing folder record; inspect session format.')
    for fid, f in folder_data.items():
        if key(f.get('parentId')) and key(f['parentId']) not in folder_data:
            raise ValueError('Folder refers to a missing parent.')
    # Resolve folder workspace from explicit metadata, parent, or a unique tab
    # membership. Reject ambiguous/cyclic relationships rather than dropping.
    folder_spaces = {}
    memberships = defaultdict(set)
    for t in raw_tabs:
        if key(t.get('groupId')) and key(t.get('zenWorkspace')):
            memberships[key(t['groupId'])].add(key(t['zenWorkspace']))
    max_depth = 0
    for fid in folder_data:
        chain = []; seen = set(); cursor = fid
        while cursor:
            if cursor in seen:
                raise ValueError('Cycle in folder hierarchy.')
            if len(chain) >= 99:
                raise ValueError('Folder depth exceeds Arcbery backup limit.')
            seen.add(cursor); chain.append(cursor); cursor = key(folder_data[cursor].get('parentId'))
        max_depth = max(max_depth,len(chain))
        hints = {key(folder_data[x].get('workspaceId')) for x in chain if key(folder_data[x].get('workspaceId'))}
        for x in chain:
            hints.update(memberships[x])
        if len(hints) != 1 or next(iter(hints)) not in spaces:
            raise ValueError('Folder has ambiguous or missing workspace membership.')
        folder_spaces[fid] = next(iter(hints))
    folder_nodes = {fid: {'id': fresh('folder'), 'title': title(f.get('name'), 'Recovered folder'), 'children': []} for fid, f in folder_data.items()}
    children = defaultdict(list)
    # A parent key is (workspace source ID, folder source ID or None).
    # Each row retains its Zen ID for sibling-order reconstruction.
    tab_positions = {}
    folder_ranks = defaultdict(list)
    placeholders = {key(x) for f in raw_folders for x in f.get('emptyTabIds', [])}
    navigation = defaultdict(list)
    temporary = defaultdict(list)
    essential_spaces = {}
    recoveries = {}
    tab_index = 0
    for i, t in enumerate(raw_tabs):
        tid = key(t.get('zenSyncId')) or f'__index_{i}'
        if tid in tab_positions:
            raise ValueError('Duplicate tab ID; refusing an ambiguous conversion.')
        fid = key(t.get('groupId'))
        tab_positions[tid] = (i, fid)
        cursor = fid
        while cursor:
            folder_ranks[cursor].append(i)
            cursor = key(folder_data[cursor].get('parentId'))
        current = entry(t)
        initial = (t.get('_zenPinnedInitialState') or {}).get('entry') or {}
        if not isinstance(initial, dict):
            raise ValueError('Invalid pinned initial entry.')
        cur_url, orig_url = current.get('url') or '', initial.get('url') or ''
        if cur_url in BLANK and orig_url in BLANK:
            stats['empty_records_skipped'] += 1
            continue
        if t.get('zenIsEmpty') or tid in placeholders:
            # Blank placeholders are discarded above. Retain an unexpected
            # meaningful URL, because it might be user research.
            issues['nonblank_placeholder_preserved'] += 1
        pinned = bool(t.get('pinned') or t.get('zenEssential'))
        chosen = initial if pinned and orig_url not in BLANK else current if cur_url not in BLANK else initial
        url = chosen.get('url')
        if not valid_url(url) or (cur_url not in BLANK and not valid_url(cur_url)):
            raise ValueError('Invalid or oversized saved URL; no output written.')
        label=t.get('zenStaticLabel')
        name = title(label if isinstance(label,str) and label.strip() else chosen.get('title'), url)
        # Space membership, including folder-inferred membership, is the
        # authoritative identity. Arc imports into Zen can retain stale or
        # default per-tab identities. Never create containers from such IDs.
        sid = key(t.get('zenWorkspace'))
        if fid:
            if sid and sid != folder_spaces[fid]:
                raise ValueError('Tab and its folder have different workspace IDs.')
            sid = folder_spaces[fid]
        try:
            cid = container(t.get('userContextId'))
        except ValueError:
            if sid not in spaces:
                raise  # No authoritative space identity to fall back to.
            cid = None
            issues['invalid_tab_identity'] += 1
        if t.get('zenEssential') and not sid:
            if cid not in essential_spaces:
                e = object()  # private internal key, cannot collide with a Zen ID
                essential_spaces[cid] = e
                add_space(e, 'Zen Essentials' if cid == 0 else f'Zen Essentials — {ctx(cid)}', cid)
            sid = essential_spaces[cid]
        if sid not in spaces:
            # Preserve orphan tabs in a recovery workspace rather than assign
            # them to a guessed project. Keep the source identity.
            rkey = (sid, cid)
            if rkey not in recoveries:
                e = object(); recoveries[rkey] = e; add_space(e, 'Recovered Zen tabs', cid)
            sid = recoveries[rkey];issues['orphan_tabs_recovered'] += 1
        ws = spaces[sid]
        if cid != space_containers[sid]:
            issues['tab_identity_mismatch'] += 1
            stats['tabs_container_remapped'] += 1
            workspace_issues[sid] += 1
        # Pinned and grouped bookmarks inherit the workspace identity when
        # opened. Ordinary snapshots explicitly use that same identity.
        if pinned:
            node = {'id': fresh('bookmark'), 'title': name, 'url': url}
            children[(sid, fid)].append((('tab',tid), node, i, i))
            stats['pinned_bookmarks'] += 1
            if cur_url not in BLANK and cur_url != url:
                navigation[sid].append({'id': fresh('navigation'), 'title': title(current.get('title'), cur_url), 'url': cur_url})
                stats['changed_pinned_urls_recovered'] += 1
        else:
            # A Glance is not a native Arcbery feature; preserve its URL as
            # an ordinary item instead of throwing it away.
            if t.get('zenIsGlance'):
                issues['glance_converted_to_ordinary'] += 1
            if ordinary_as_bookmarks or fid:
                node = {'id': fresh('recovered-tab'), 'title': name, 'url': url}
                if fid:
                    children[(sid, fid)].append((('tab',tid), node, i, i))
                else:
                    temporary[sid].append(node)
                stats['ordinary_bookmarks'] += 1
            else:
                tab_index += 1
                ws['tabs'].append({'id': tab_index, 'index': len(ws['tabs']), 'title': name, 'url': url,
                                   'active': False, 'pinned': False, 'discarded': True, 'protected': False,
                                   'parentId': None, 'folded': False, 'cookieStoreId': ws['containerId']})
                stats['ordinary_tabs'] += 1
    # Add every folder, including ones whose only tabs are placeholders.
    for j,(fid,f) in enumerate(folder_data.items()):
        sid=folder_spaces[fid]; parent=key(f.get('parentId'))
        if not f.get('collapsed', False):
            spaces[sid]['expanded'].append(folder_nodes[fid]['id'])
        ranks=folder_ranks[fid]
        # An emptyTabIds anchor may refer to a placeholder that is also in an
        # ancestor's list. Use only position, never as a second bookmark.
        ranks += [tab_positions[x][0] for raw in f.get('emptyTabIds',[]) if (x:=key(raw)) in tab_positions]
        rank=min(ranks) if ranks else float('inf')
        children[(sid,parent)].append((('group',fid),folder_nodes[fid],rank,j))
    # Reconstruct immediate sibling chains from prevSiblingInfo. Fall back to
    # flattened tab order only where a predecessor was omitted or unavailable.
    for (sid,parent), rows in children.items():
        row_by_key={r[0]:r for r in rows}; after=defaultdict(list); dependent=set()
        for r in rows:
            kind,fid=r[0]
            if kind!='group':continue
            prev=folder_data[fid].get('prevSiblingInfo') or {}
            pk=(prev.get('type'),key(prev.get('id')))
            if prev.get('type')=='start':pk=None
            elif not prev:continue
            elif pk not in row_by_key:
                if pk[0]=='tab' and pk[1] in tab_positions:
                    pos, group=tab_positions[pk[1]]
                    if group==parent and pk[1] in placeholders:
                        # Empty direct-child placeholder has no output row.
                        # The folder follows it in raw order.
                        continue
                issues['missing_sibling_anchor']+=1;continue
            if pk==r[0]:raise ValueError('Folder refers to itself as previous sibling.')
            after[pk].append(r);dependent.add(r[0])
        ordered=[];visited=set()
        # Iterative walks avoid recursion on thousands of consecutive sibling folders.
        def emit_iter(row):
            stack=[row]
            while stack:
                r=stack.pop()
                if r[0] in visited:raise ValueError('Cycle in sibling ordering.')
                visited.add(r[0]);ordered.append(r[1])
                stack.extend(reversed(sorted(after[r[0]],key=lambda q:q[3])))
        for r in sorted(after[None],key=lambda r:r[3]):emit_iter(r)
        for r in sorted(rows,key=lambda r:(r[2],r[3])):
            if r[0] not in dependent:emit_iter(r)
        if len(visited)!=len(rows):raise ValueError('Unresolvable folder sibling cycle.')
        node=folder_nodes[parent] if parent else spaces[sid]['root']
        node['children']=ordered
    for sid,ws in spaces.items():
        for name,items in [('Recovered pinned navigation',navigation[sid]),('Recovered ordinary tabs',temporary[sid])]:
            if items:ws['root']['children'].append({'id':fresh('recovery-folder'),'title':name,'children':items})
        # Leave all snapshot tabs inactive/unloaded: import itself creates no tabs.
        if len(ws['tabs'])>10000:raise ValueError('Too many ordinary tabs in one workspace; use --ordinary-as-bookmarks.')
    stats['source_tabs']=len(raw_tabs);stats['source_folders']=len(raw_folders);stats['max_source_folder_depth']=max_depth
    stats['output_workspaces']=len(spaces)
    assert stats['source_tabs']==stats['empty_records_skipped']+stats['pinned_bookmarks']+stats['ordinary_tabs']+stats['ordinary_bookmarks']
    backup={'format':'arcbery-workspaces','version':1,'createdAt':datetime.now(timezone.utc).isoformat(),
            'identities':list(contexts.values()),'workspaces':list(spaces.values()),'routes':[]}
    if len(spaces)>1000 or len(contexts)>1000 or next_id>100000:
        raise ValueError('Session exceeds Arcbery backup limits.')
    summary=[]
    for number,(sid,ws) in enumerate(spaces.items(),1):
        count=Counter(); stack=list(ws['root']['children'])
        while stack:
            n=stack.pop()
            if 'children' in n:count['folders']+=1;stack.extend(n['children'])
            else:count['bookmarks']+=1
        summary.append({'workspace':number,'folders':count['folders'],'bookmarks':count['bookmarks'],
                        'ordinary_tabs':len(ws['tabs']),'identity_mismatches':workspace_issues[sid]})
    return backup, {'sample':sample,'counts':dict(stats),'warnings':dict(issues),'workspaces':summary}


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('session',type=Path)
    p.add_argument('--containers',type=Path,help='Defaults to containers.json next to the session.')
    p.add_argument('-o','--output',type=Path,help='Write local Arcbery backup. Omit for dry-run counts.')
    p.add_argument('--allow-container-remap',action='store_true',help='Compatibility option; workspace container remapping is now automatic.')
    p.add_argument('--ordinary-as-bookmarks',action='store_true',help='Save temporary tabs as bookmarks rather than unloaded tab snapshots.')
    p.add_argument('--allow-sample',action='store_true',help='Permit converting anonymized sample to test-only data.')
    args=p.parse_args()
    try:
        container_file=args.containers or args.session.with_name('containers.json')
        identities=read_json(container_file) if container_file.exists() else None
        data,report=convert(read_json(args.session),identities,ordinary_as_bookmarks=args.ordinary_as_bookmarks)
        print(json.dumps(report,indent=2))
        if not args.output:return
        if report['sample'] and not args.allow_sample:raise ValueError('Synthetic sample cannot be used as a real migration; use --allow-sample only for testing.')
        if report['warnings'].get('live_folder_metadata_not_supported'):
            raise ValueError('Live-folder providers are not supported; conversion not written.')
        payload=json.dumps(data,ensure_ascii=False,indent=2).encode('utf-8')
        if len(payload)>32*1024*1024:raise ValueError('Output exceeds the 32 MiB Arcbery import limit.')
        # Exclusive creation, owner-only permissions. Never overwrite source or existing backup.
        fd=os.open(args.output,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(fd,'wb') as out:out.write(payload)
        print('Local backup written. Contains private titles and URLs; do not upload it.')
    except (OSError,ValueError,KeyError,TypeError) as exc:
        p.exit(1,f'Conversion stopped: {exc}\n')

if __name__=='__main__':main()
