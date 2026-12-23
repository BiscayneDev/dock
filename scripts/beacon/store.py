"""Stage a snapshot in small batches, then swap the pointer under its lease."""
from collections import defaultdict
import json
import os
from time import sleep
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError


def database(path, data=None, method=None):
    key = os.environ['SUPABASE_SERVICE_ROLE_KEY']
    base = os.environ['NEXT_PUBLIC_SUPABASE_URL'].rstrip('/') + '/rest/v1/'
    headers = {'apikey': key, 'Authorization':'Bearer '+key, 'Content-Type':'application/json',
               'Prefer':'resolution=merge-duplicates,return=minimal' if path.startswith('beacon_files') else 'return=representation'}
    req = Request(base+path, None if data is None else json.dumps(data,separators=(',',':')).encode(), headers, method=method)
    for attempt in range(3):
        try:
            with urlopen(req,timeout=35) as res:
                return json.loads(res.read() or 'null')
        except (URLError,TimeoutError) as err:
            if attempt==2 or isinstance(err,HTTPError) and err.code<500 and err.code!=429:
                raise
            sleep(2**attempt)


def save(workspace, repo_id, sha, version, graph):
    # Pack repeated keys once per file. Store no literals, comments, or file contents.
    symbols = defaultdict(list)
    edges = defaultdict(list)
    for s in graph.pop('symbols'):
        symbols[s['path']].append([s['line'],s['name'],s['kind']])
    for e in graph.pop('edges'):
        edges[e['path']].append([e['line'],e['source'],e['target'],e['relation'],e['confidence'],
                                 e.get('source_path'),e.get('target_path')])
    paths = symbols.keys() | edges.keys()
    meta = dict(graph,sha=sha,rows=len(paths),symbol_count=sum(map(len,symbols.values())),
                edge_count=sum(map(len,edges.values())))
    batch, size = [],0
    for path in sorted(paths):
        names = [path] + [s[1] for s in symbols[path]]
        row = dict(workspace_id=workspace,repo_id=repo_id,version=version,path=path,
                   terms=(' '+' '.join(names)+' ').lower(),symbols=symbols[path],edges=edges[path])
        length = len(json.dumps(row))
        if batch and size+length>2_000_000:
            database('beacon_files',batch)
            batch,size=[],0
        batch.append(row)
        size += length
    if batch:
        database('beacon_files',batch)
    if not database('rpc/beacon_commit',dict(p_workspace=workspace,p_repo=repo_id,p_version=version,p_meta=meta)):
        raise RuntimeError('Outdated index lease')
