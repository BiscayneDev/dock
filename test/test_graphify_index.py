"""Run with the Graphify environment: python -B -m unittest test.test_graphify_index."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from scripts.graphify_index import extract


class IndexTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()

    def put(self, path, text):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
        return target

    def test_cross_file_calls_monorepo_and_imports(self):
        self.put("package.json", '{"name":"work","workspaces":["packages/*"]}')
        self.put("packages/ui/package.json",
                 '{"name":"@work/ui","peerDependencies":{"@work/styles":"workspace:*"}}')
        self.put("packages/ui/lib.ts", "export function greeting() {return 'hello world'}")
        self.put("packages/ui/main.ts", """import { greeting } from "./lib"
import { widget } from "@work/widgets/button"
export { render } from "renderer/view"
const api = require("backend")
const plugin = import("@work/plugin")
// import 'commented-out'
export function run() { return greeting() }
""")
        with patch("socket.socket.connect", side_effect=AssertionError("network access")), \
             patch("subprocess.Popen", side_effect=AssertionError("child process")):
            result = extract(self.root)
        self.assertEqual(result, extract(self.root))
        self.assertEqual(result["parsed"], 4)
        self.assertEqual(result["packages"], ["@work/ui", "work"])
        self.assertEqual(result["imports"], ["@work/plugin", "@work/styles", "@work/widgets", "backend", "renderer"])
        self.assertIn(dict(path="packages/ui/main.ts", line=7, name="run", kind="function"), result["symbols"])
        self.assertIn(dict(source="run", target="greeting", relation="calls", confidence="EXTRACTED",
                           source_path="packages/ui/main.ts", target_path="packages/ui/lib.ts",
                           path="packages/ui/main.ts", line=7), result["edges"])
        self.assertFalse((self.root / "graphify-out").exists())

    def test_no_execution_or_source_values(self):
        marker = self.root / "executed"
        self.put("main.py", f"""from pathlib import Path
Path({str(marker)!r}).touch()
def index_me():
    return 'sentinel-value-do-not-include'
""")
        self.put("credentials.json", '{"private":"sentinel-value-do-not-include"}')
        self.put(".env", "TOKEN=sentinel-value-do-not-include")
        self.put("package.json", '{"name":"demo","scripts":{"postinstall":"sentinel-value-do-not-include"}}')
        self.put("node_modules/x/app.js", "function thirdParty(){}")
        (self.root/"link.py").symlink_to(self.root/"main.py")
        result = extract(self.root)
        self.assertFalse(marker.exists())
        serialized = json.dumps(result)
        for text in ["thirdParty", "sentinel-value", str(self.root), "credentials.json", "link.py"]:
            self.assertNotIn(text, serialized)
        self.assertIn("index_me", serialized)
        self.assertEqual(result["files"], result["parsed"] + result["skipped"])
        self.assertGreaterEqual(result["skipped"], 3)

    def test_nested_go_module(self):
        self.put("go.mod", "module example.org/main\n")
        self.put("api/go.mod", "module example.org/api\n")
        self.put("api/client/http.go", 'package client\nimport m "example.org/schema/v2"\nfunc Send() {}\n')
        result = extract(self.root)
        self.assertEqual(result["packages"], ["example.org/api", "example.org/api/client", "example.org/main"])
        self.assertEqual(result["imports"], ["example.org/schema/v2"])

    def test_skipped_and_errors(self):
        self.assertEqual(extract(self.root)["files"], 0)
        self.put("package.json", "{not json")
        self.put("README.md", "Documentation")
        result = extract(self.root)
        self.assertEqual(result["errors"], 1)
        self.assertEqual(result["skipped"], 2)
        self.assertEqual(result["parsed"], 0)

    def test_sql_grammar_is_installed(self):
        self.put("migration.sql", "CREATE TABLE customers (id integer PRIMARY KEY);")
        result = extract(self.root)
        self.assertEqual(result["errors"], 0)
        self.assertIn("customers", [node["name"] for node in result["symbols"]])

    def test_inline_scripts_preserve_original_html_paths_and_lines(self):
        from scripts.graphify_index import add_inline
        self.put("nested/index.html", """<!doctype html>
<script type="application/json">{"credential": "irrelevant"}</script>
<script src="https://example.invalid/x.js">function ignored(){}</script>
<script
 type="module">
 import { count } from "@work/util/count";
 function read() { return count() }
</script>
<script>function show() {
  return read()
}</script>""")
        self.put("external.html", '<script src="https://example.invalid/x.js"></script>')
        index = extract(self.root)
        self.assertEqual(index["parsed"], 1)
        self.assertEqual(index["skipped"], 1)
        self.assertEqual(index["imports"], ["@work/util"])
        self.assertIn(dict(path="nested/index.html", line=7, name="read", kind="function"), index["symbols"])
        self.assertIn(dict(source="show", target="read", relation="calls", confidence="EXTRACTED",
                           source_path="nested/index.html", target_path="nested/index.html",
                           path="nested/index.html", line=10), index["edges"])
        text = json.dumps(index)
        for hidden in ["ignored", "irrelevant", "page0.js", "example.invalid"]:
            self.assertNotIn(hidden, text)
        self.assertEqual(json.dumps(add_inline(self.root, index)), text)
