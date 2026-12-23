"""Private Vercel worker. Receives a short-lived, commit-pinned archive URL, never a GitHub credential."""
import hmac
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
from urllib.request import urlopen
from uuid import UUID
import re
import time


def index(job):
    from scripts.beacon.archive import unpack
    from scripts.beacon.store import database, save
    from scripts.graphify_index import extract
    workspace = str(UUID(job['workspace']))
    version = str(UUID(job['version']))
    repo_id = int(job['repo_id'])
    sha = job['sha']
    url = urlsplit(job['archive'])
    if url.scheme!='https' or url.netloc!='codeload.github.com' or not re.fullmatch('[0-9a-f]{40}',sha) or not url.path.endswith('/'+sha):
        raise ValueError('Invalid archive')
    rows = database(f'beacon_targets?workspace_id=eq.{workspace}&repo_id=eq.{repo_id}&lease=eq.{version}&head=eq.{sha}&select=repo')
    if not rows or not url.path.lower().startswith('/'+rows[0]['repo'].lower()+'/'):
        raise ValueError('Invalid lease')
    with TemporaryDirectory() as tmp:
        root = Path(tmp)
        with urlopen(job['archive'],timeout=45) as stream:
            skipped = unpack(stream,root)
        graph = extract(root)
        graph['files'] += skipped
        graph['skipped'] += skipped
        if graph['errors'] and not graph['parsed']:
            raise RuntimeError('Extraction failed')
        save(workspace,repo_id,sha,version,graph)


def app(environ, start_response):
    def reply(status):
        start_response(status,[('Cache-Control','no-store'),('Content-Type','text/plain')])
        return [b'ok' if status=='200 OK' else b'unavailable']
    key = os.environ.get('CRON_SECRET')
    if not key or environ['REQUEST_METHOD']!='POST':
        return reply('401 Unauthorized')
    try:
        length = int(environ.get('CONTENT_LENGTH') or 0)
        if not 0<length<=8192:
            return reply('400 Bad Request')
        data = environ['wsgi.input'].read(length)
        expected = hmac.digest(key.encode(),b'beacon-v1:'+data,'sha256').hex()
        if not hmac.compare_digest(environ.get('HTTP_X_BEACON_SIGNATURE',''),expected):
            return reply('401 Unauthorized')
        job = json.loads(data)
        if abs(time.time()-job['issued'])>90:
            return reply('403 Forbidden')
        index(job)
        return reply('200 OK')
    except Exception as exc:
        # No archive URLs, credentials or source in logs.
        print('beacon failed:',type(exc).__name__,getattr(exc,'code',None))
        return reply('500 Internal Server Error')
