#!/usr/bin/env python3
"""Read-only, offline structural sampler for a Zen -> Arcbery migration.

No dependencies. The output is deliberately NOT a real session backup: it is a
new document built exclusively from allowlisted fields, synthetic IDs and URLs.
Review the generated JSON before sharing. Never share the original files.
"""
from __future__ import annotations

import argparse
import json
import os
import struct
from collections import defaultdict, deque
from pathlib import Path
from urllib.parse import urlsplit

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


def objects(value):
    return [v for v in value if isinstance(v, dict)] if isinstance(value, list) else []


def ident(value):
    # Treat numeric/string forms of IDs consistently. Never pass an original
    # identifier through to the output (including numeric/timestamp-based IDs).
    if isinstance(value, str) and value:
        return value
    if type(value) is int:
        return str(value)
    return None


class Redactor:
    def __init__(self):
        self.ids = defaultdict(dict)
        self.urls = {}
        self.origins = {}
        self.containers = {}

    def id(self, namespace, value):
        key = ident(value)
        if key is None:
            return None
        table = self.ids[namespace]
        if key not in table:
            table[key] = f'{namespace}-{len(table)+1:04d}'
        return table[key]

    def container(self, value):
        if type(value) is bool:
            return value
        if value is None or value in ('', 'true', 'false'):
            return value if value in (None, 'true', 'false') else None
        if type(value) is int and value == 0 or value == '0':
            return '0' if isinstance(value, str) else 0
        key = ident(value)
        if key is None:
            return None
        if key not in self.containers:
            self.containers[key] = len(self.containers) + 1
        return str(self.containers[key]) if isinstance(value, str) else self.containers[key]

    def url(self, value):
        if not isinstance(value, str):
            return None
        # Preserve only safe blank-page sentinels used by Zen's folders.
        if value in ('about:blank', 'about:newtab', 'about:home'):
            return value
        if value not in self.urls:
            try:
                parsed = urlsplit(value)
                origin = (parsed.scheme, parsed.hostname) if parsed.hostname else ('non-web', None)
            except (ValueError, UnicodeError):
                origin = ('non-web', None)
            site = self.origins.setdefault(origin, len(self.origins)+1)
            self.urls[value] = f'https://site-{site:04d}.example.invalid/page-{len(self.urls)+1:05d}'
        return self.urls[value]

    def entry(self, entry):
        if not isinstance(entry, dict):
            return {}
        url = self.url(entry.get('url'))
        result = {} if url is None else {'url': url}
        if 'title' in entry:
            result['title'] = 'Synthetic page' if url is None else 'Page ' + url.rsplit('/', 1)[-1]
        return result

    @staticmethod
    def flags(obj, keys):
        return {key: obj[key] for key in keys if type(obj.get(key)) is bool}

    def tab(self, tab):
        out = self.flags(tab, ('pinned', 'hidden', 'zenEssential', 'zenIsEmpty',
                              'zenHasStaticIcon', 'zenIsGlance', '_zenIsActiveTab',
                              'discarded', 'muted', 'autoDiscardable'))
        for key, namespace in (('zenSyncId', 'tab'), ('zenWorkspace', 'space'),
                               ('groupId', 'folder'), ('zenGlanceId', 'tab'),
                               ('zenLiveFolderItemId', 'item')):
            if key in tab:
                out[key] = self.id(namespace, tab[key])
        for key in ('userContextId', 'zenDefaultUserContextId'):
            if key in tab:
                out[key] = self.container(tab[key])
        # Preserve the selected entry and at most one adjacent entry, not a
        # person's entire history. Preserve the original pinned URL separately.
        entries = objects(tab.get('entries'))
        selected = tab.get('index')
        selected = min(len(entries)-1, max(0, selected-1)) if type(selected) is int else len(entries)-1
        if entries:
            start = max(0, selected-1)
            out['entries'] = [self.entry(e) for e in entries[start:selected+1]]
            out['index'] = len(out['entries'])
        elif 'entries' in tab:
            out['entries'] = []
            out['index'] = 0
        if isinstance(tab.get('_zenPinnedInitialState'), dict):
            initial = tab['_zenPinnedInitialState']
            out['_zenPinnedInitialState'] = {'entry': self.entry(initial.get('entry'))}
        if 'zenStaticLabel' in tab:
            out['zenStaticLabel'] = 'Custom tab label' if tab['zenStaticLabel'] else ''
        if 'image' in tab:
            out['image'] = ''  # No original favicon bytes, URLs or metadata.
        return out

    def folder(self, folder):
        fid = self.id('folder', folder.get('id'))
        out = {'id': fid, 'name': 'Folder ' + (fid or 'unknown')}
        out.update(self.flags(folder, ('pinned', 'collapsed', 'splitViewGroup',
                                       'splitView', 'saveOnWindowClose')))
        for key, namespace in (('parentId', 'folder'), ('workspaceId', 'space')):
            if key in folder:
                out[key] = self.id(namespace, folder[key])
        if isinstance(folder.get('emptyTabIds'), list):
            out['emptyTabIds'] = [self.id('tab', v) for v in folder['emptyTabIds'] if ident(v) is not None]
        prev = folder.get('prevSiblingInfo')
        if isinstance(prev, dict):
            kind = prev.get('type')
            if kind in ('start', 'group', 'tab'):
                out['prevSiblingInfo'] = {'type': kind, 'id': self.id('folder' if kind == 'group' else 'tab', prev.get('id'))}
        return out

    def space(self, space):
        sid = self.id('space', space.get('uuid', space.get('id')))
        out = {'name': 'Workspace ' + (sid or 'unknown')}
        if 'uuid' in space:
            out['uuid'] = sid
        elif 'id' in space:
            out['id'] = sid
        for key in ('containerTabId', 'userContextId'):
            if key in space:
                out[key] = self.container(space[key])
        out.update(self.flags(space, ('hasCollapsedPinnedTabs', 'active', 'default')))
        return out


def sample_section(section, redactor, max_tabs):
    tabs = objects(section.get('tabs'))
    spaces = objects(section.get('spaces'))
    folders = objects(section.get('folders'))
    groups = objects(section.get('groups'))
    # Current Zen files have a top-level tab array. Window-based variants are
    # handled by the caller. Never pass unknown record layouts through.
    by_tab = {ident(t.get('zenSyncId')): i for i, t in enumerate(tabs) if ident(t.get('zenSyncId')) is not None}
    by_folder = {ident(f.get('id')): f for f in folders if ident(f.get('id')) is not None}
    by_group = {ident(g.get('id')): g for g in groups if ident(g.get('id')) is not None}
    all_folders = {**by_group, **by_folder}

    def ancestors(fid):
        seen = set()
        while fid in all_folders and fid not in seen:
            seen.add(fid)
            yield fid
            fid = ident(all_folders[fid].get('parentId'))

    depth = {fid: sum(1 for _ in ancestors(fid)) for fid in all_folders}
    # Prioritize a range of item types across spaces and a deep folder branch.
    buckets = defaultdict(list)
    for i, t in enumerate(tabs):
        if t.get('zenIsEmpty') is True:
            continue
        group = ident(t.get('groupId'))
        kind = ('essential' if t.get('zenEssential') is True else
                'folder' if group else 'pinned' if t.get('pinned') is True else 'ordinary')
        buckets[(ident(t.get('zenWorkspace')), kind)].append(i)
    queues = []
    for (_, kind), indices in buckets.items():
        if kind == 'folder':
            # Deepest paths first, but also favor different folders.
            indices = sorted(indices, key=lambda i: -depth.get(ident(tabs[i].get('groupId')), 0))
            distinct = {}
            for i in indices:
                distinct.setdefault(ident(tabs[i].get('groupId')), i)
            first = set(distinct.values())
            indices = list(distinct.values()) + [i for i in indices if i not in first]
        queues.append(deque(indices))
    chosen = set()
    while queues and len(chosen) < max_tabs:
        for q in queues:
            if q and len(chosen) < max_tabs:
                chosen.add(q.popleft())
        queues = [q for q in queues if q]
    selected_folders = set()

    def include_folder(fid):
        selected_folders.update(ancestors(fid))

    for i in chosen:
        include_folder(ident(tabs[i].get('groupId')))
    # Include empty/deep folders even when no normal tab was sampled there.
    folder_buckets = defaultdict(list)
    for fid, f in by_folder.items():
        folder_buckets[ident(f.get('workspaceId'))].append(fid)
    for ids in folder_buckets.values():
        include_folder(max(ids, key=lambda fid: depth[fid]))
    # Follow placement anchors and placeholder dependencies within an explicit
    # cap. Report references to omitted items rather than inventing ordering.
    max_extra = max(100, max_tabs*2)
    cap = max_tabs + max_extra
    visited = set()
    todo = deque(fid for fid in all_folders if fid in selected_folders)
    while todo and len(visited) < cap:
        fid = todo.popleft()
        if fid in visited:
            continue
        visited.add(fid)
        f = all_folders[fid]
        refs = list(f.get('emptyTabIds') or []) if isinstance(f.get('emptyTabIds'), list) else []
        prev = f.get('prevSiblingInfo')
        if isinstance(prev, dict):
            if prev.get('type') == 'tab':
                refs.append(prev.get('id'))
            elif prev.get('type') == 'group':
                group = ident(prev.get('id'))
                if group in all_folders and group not in selected_folders:
                    new = list(ancestors(group))
                    selected_folders.update(new)
                    todo.extend(new)
        for ref in refs:
            idx = by_tab.get(ident(ref))
            if idx is not None and len(chosen) < cap:
                chosen.add(idx)
                new = [x for x in ancestors(ident(tabs[idx].get('groupId'))) if x not in selected_folders]
                selected_folders.update(new)
                todo.extend(new)
    # Some Zen versions mark placeholders solely by groupId / zenIsEmpty.
    for i, t in enumerate(tabs):
        if len(chosen) >= cap:
            break
        if t.get('zenIsEmpty') is True and ident(t.get('groupId')) in selected_folders:
            chosen.add(i)
    result = {}
    for key, records, predicate, redact in (
        ('spaces', spaces, lambda i, x: True, redactor.space),
        ('tabs', tabs, lambda i, x: i in chosen, redactor.tab),
        ('folders', folders, lambda i, x: ident(x.get('id')) in selected_folders, redactor.folder),
        ('groups', groups, lambda i, x: ident(x.get('id')) in selected_folders, redactor.folder),
    ):
        if key in section:
            result[key] = [redact(x) for i, x in enumerate(records) if predicate(i, x)]
    return result


def make_sample(session, containers=None, max_tabs=80):
    redactor = Redactor()
    if isinstance(session.get('tabs'), list):
        sample = sample_section(session, redactor, max_tabs)
        layout = 'top-level'
    elif isinstance(session.get('windows'), list):
        windows = [w for w in objects(session['windows']) if isinstance(w.get('tabs'), list)]
        if not windows:
            raise ValueError('Unsupported Zen session structure: no tab arrays found.')
        # Keep global arrays at their original level if present. Merge global
        # folder/space metadata into sampling context, then deduplicate outputs.
        sample = {'windows': []}
        global_records = {key: [] for key in ('spaces', 'folders', 'groups') if key in session}
        for window in windows[:8]:
            combined = {key: session[key] for key in global_records}
            combined.update(window)
            subset = sample_section(combined, redactor, max(1, max_tabs//min(len(windows),8)))
            for key, records in global_records.items():
                if key not in window and key in subset:
                    for record in subset.pop(key):
                        if record not in records:
                            records.append(record)
            sample['windows'].append(subset)
        sample.update(global_records)
        layout = 'window-based'
    else:
        raise ValueError('Unsupported Zen session structure: no known tab array.')
    # A second strict allowlist for containers.json; no credentials, icon URLs,
    # original names, timestamps, or arbitrary values. Only sampled containers.
    sanitized_containers = []
    for c in objects((containers or {}).get('identities')):
        original_id = ident(c.get('userContextId'))
        if original_id not in redactor.containers:
            continue
        cid = redactor.container(c['userContextId'])
        record = {'userContextId': cid, 'name': f'Identity {cid}'}
        record.update(redactor.flags(c, ('public',)))
        for key, allowed in (('color', {'blue','turquoise','green','yellow','orange','red','pink','purple','toolbar'}),
                             ('icon', {'fingerprint','briefcase','dollar','cart','circle','gift','vacation','food','fruit','pet','tree','chill','fence'})):
            if isinstance(c.get(key), str) and c[key] in allowed:
                record[key] = c[key]
        sanitized_containers.append(record)
    return {'format': 'arcbery-zen-structural-sample', 'version': 1,
            'sourceLayout': layout, 'session': sample,
            'containers': {'identities': sanitized_containers},
            'note': 'Synthetic sample only. Some references may point to omitted records. Not a restorable session.'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('session', type=Path, help='Path to zen-sessions.jsonlz4 (or a plain JSON session)')
    parser.add_argument('--containers', type=Path, help='Optional containers.json; defaults to the file next to the session if present')
    parser.add_argument('--output', '-o', type=Path, default=Path('zen-reference.json'), help='New sanitized JSON output; never overwrites a file')
    parser.add_argument('--max-tabs', type=int, default=80, help='Number of representative tabs before adding folder dependencies (default 80)')
    args = parser.parse_args()
    if not 1 <= args.max_tabs <= 500:
        parser.error('--max-tabs must be between 1 and 500')
    try:
        container_file = args.containers or args.session.with_name('containers.json')
        containers = read_json(container_file) if container_file.is_file() else None
        sample = make_sample(read_json(args.session), containers, args.max_tabs)
        # Refuse overwriting any existing file, including the Zen source files.
        # Restrict output permissions on POSIX (the sample is still worth reviewing).
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
        with os.fdopen(os.open(args.output, flags, 0o600), 'w', encoding='utf-8') as stream:
            json.dump(sample, stream, indent=2, ensure_ascii=True, allow_nan=False)
            stream.write('\n')
    except (OSError, ValueError, TypeError, RecursionError) as err:
        # Avoid printing exception details that could contain original paths or data.
        parser.exit(1, f'Could not generate the sample ({type(err).__name__}). Check the file format, input path, and that the output does not already exist.\n')
    print('Generated sanitized structural sample. Review the JSON and share only that output, not the Zen profile files.')


if __name__ == '__main__':
    main()
