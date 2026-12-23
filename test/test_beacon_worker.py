import hmac
import io
import json
import os
import tarfile
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from api.beacon_graphify import app
from scripts.beacon.archive import unpack
from scripts.beacon.store import save


class WorkerTest(unittest.TestCase):
    def test_archive_ignores_credentials_links_and_unsafe_paths(self):
        archive = io.BytesIO()
        with tarfile.open(fileobj=archive, mode="w:gz") as tree:
            for path in ("root/src/main.py", "root/.env.production", "root/credentials.json",
                         "root/../wrong", "/absolute", "root/node_modules/example.js", "root/link"):
                item=tarfile.TarInfo(path)
                if path.endswith("link"):
                    item.type=tarfile.SYMTYPE
                    item.linkname="outside"
                tree.addfile(item)
        archive.seek(0)
        with tempfile.TemporaryDirectory() as root:
            self.assertEqual(unpack(archive,Path(root)),6)
            self.assertEqual([p.name for p in Path(root).rglob("*") if p.is_file()],["main.py"])

    @patch.dict(os.environ,CRON_SECRET="fixture")
    @patch("api.beacon_graphify.index")
    def test_signature_and_expiry(self,index):
        def send(offset, signed=True):
            raw = json.dumps({"issued":int(time.time())+offset}).encode()
            signature=hmac.digest(b"fixture",b"beacon-v1:"+raw,"sha256").hex() if signed else ""
            statuses=[]
            app({"wsgi.input":io.BytesIO(raw),"REQUEST_METHOD":"POST","CONTENT_LENGTH":str(len(raw)),
                 "HTTP_X_BEACON_SIGNATURE":signature}, lambda status,_:statuses.append(status))
            return statuses[0]
        self.assertTrue(send(0,False).startswith("401"))
        self.assertTrue(send(-600).startswith("403"))
        index.assert_not_called()
        self.assertTrue(send(0).startswith("200"))
        index.assert_called_once()

    @patch("scripts.beacon.store.database")
    def test_stage_before_commit(self,database):
        def graph():
            return dict(symbols=[dict(path="index.js",name="start",line=8,kind="function")],edges=[])
        database.side_effect=TimeoutError()
        with self.assertRaises(TimeoutError):
            save("w",42,"rev","lease",graph())
        self.assertEqual(database.call_count,1)
        self.assertEqual(database.call_args.args[0],"beacon_files")
        database.side_effect=[None,False]
        with self.assertRaisesRegex(RuntimeError,"lease"):
            save("w",42,"rev","lease",graph())
        self.assertEqual(database.call_args.args[0],"rpc/beacon_commit")
        self.assertEqual(database.call_args.args[1]["p_meta"]["rows"],1)
