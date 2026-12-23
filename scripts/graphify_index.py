"""Local, structural source index for graphifyy==0.9.132. No semantic/LLM pass."""
from contextlib import redirect_stdout, redirect_stderr
from functools import lru_cache
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from graphify.detect import CODE_EXTENSIONS
from graphify.extract import extract as extract_ast
from graphify.security import redact_secrets
from tree_sitter import Language, Parser, Query, QueryCursor
import tree_sitter_go
import tree_sitter_javascript
import tree_sitter_typescript

_IGNORE = {".git", ".next", ".venv", "__pycache__", "node_modules", "graphify-out",
           ".turbo", ".pnpm-store", ".yarn", "coverage", ".cache"}
_JS = {".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".cjs", ".mjs"}
_PACKAGE = re.compile(r"(?:@[a-zA-Z0-9_~-][\w.~-]*/)?[a-zA-Z0-9_~-][\w.~-]*", re.ASCII)
_SYMBOL = re.compile(r"[\w$][\w.$:#-]{0,179}")
_SENSITIVE = re.compile(r"(^|[./_-])(?:secrets?|credentials?|id_rsa|private[-_]?key)([./_-]|$)", re.I)


def _package(name):
    return (isinstance(name, str) and len(name) <= 214 and _PACKAGE.fullmatch(name)
            and redact_secrets(name) == name)


@lru_cache(maxsize=4)
def _grammar(mode):
    # Graphify turns bare imports into lossy ref_* ids. Retain literal source
    # module names via the same tree-sitter grammars, never by running a loader.
    if mode == "go":
        lang = Language(tree_sitter_go.language())
        return lang, Query(lang, "(import_spec path: (_) @pkg)")
    lang = Language({"ts": tree_sitter_typescript.language_typescript,
                     "tsx": tree_sitter_typescript.language_tsx,
                     "js": tree_sitter_javascript.language}[mode]())
    return lang, Query(lang, """
        (import_statement source: (string) @pkg)
        (export_statement source: (string) @pkg)
        (call_expression function: [(identifier) (import)] @fn
                         arguments: (arguments . (string) @pkg))
    """)


def _imports(path):
    mode = {".go": "go", ".tsx": "tsx"}.get(path.suffix, "ts" if path.suffix.endswith("ts") else "js")
    lang, query = _grammar(mode)
    tree = Parser(lang).parse(path.read_bytes())
    for _, match in QueryCursor(query).matches(tree.root_node):
        if "fn" in match and match["fn"][0].text not in (b"require", b"import"):
            continue
        spec = match["pkg"][0].text[1:-1].decode("utf-8", "replace")
        if mode == "go":
            if _go_package(spec):
                yield spec
            continue
        name = "/".join(spec.split("/")[:2 if spec.startswith("@") else 1])
        if _package(name):
            yield name


def _go_package(name):
    return (len(name) <= 320 and re.fullmatch(r"[\w.-]+(?:/[\w.~-]+)+", name, re.ASCII)
            and not {".", ".."}.intersection(name.split("/")) and redact_secrets(name) == name)


def _line(item):
    match = re.match(r"L?(\d+)", str(item.get("source_location", "")))
    return max(1, int(match[1])) if match else 1


def _summarize(graph, paths):
    names, symbols, edges = {}, set(), set()
    for node in graph["nodes"]:
        path = node.get("source_file")
        if path not in paths:
            continue
        label = node.get("label", "")
        if label == paths[path].name:
            name, kind = path, "file"
        elif node.get("file_type") == "concept" and _package(label):
            names[node["id"]] = (label, None)
            continue
        else:
            name = label.removesuffix("()").lstrip(".")
            if not _SYMBOL.fullmatch(name) or redact_secrets(name) != name:
                continue
            kind = ("type" if node.get("_callable_class") else "method" if label.startswith(".")
                    else "function" if node.get("_callable") or label.endswith("()") else "symbol")
        names[node["id"]] = (name, path)
        symbols.add((path, _line(node), name, kind))
    for edge in graph["edges"]:
        src, dst = names.get(edge["source"]), names.get(edge["target"])
        if not src or not dst:
            continue
        path = edge.get("source_file") or src[1]
        if path not in paths:
            continue
        edges.add((path, _line(edge), src[0], dst[0], edge["relation"],
                   edge.get("confidence", "INFERRED"), src[1] or "", dst[1] or ""))
    return ([dict(path=p, line=l, name=n, kind=k) for p, l, n, k in sorted(symbols)],
            [dict(path=p, line=l, source=s, target=t, relation=r, confidence=c,
                  source_path=sp or None, target_path=tp or None)
             for p, l, s, t, r, c, sp, tp in sorted(edges)])


def _extract_sources(root: Path) -> dict:
    """Index one sanitized checkout. Skipped includes failures and non-source files."""
    root = root.resolve(strict=True)
    if not root.is_dir():
        raise NotADirectoryError(root)
    paths, packages, imports, errors = {}, set(), set(), set()
    files = 0
    go_modules = {}
    for base, dirs, filenames in os.walk(root):
        directory = Path(base)
        dirs[:] = sorted(d for d in dirs if d not in _IGNORE and not (directory/d).is_symlink())
        # Resolve the nearest enclosing go.mod, including nested workspace members.
        module_file = directory/"go.mod"
        if "go.mod" in filenames and not module_file.is_symlink() and module_file.is_file():
            try:
                declaration = re.search(r'^\s*module\s+"?([^"\s]+)', module_file.read_text(), re.M)
                if declaration and _go_package(declaration[1]):
                    go_modules[directory] = declaration[1]
                    packages.add(declaration[1])
            except (OSError, ValueError):
                errors.add(str(module_file))
        if any(f.endswith(".go") for f in filenames):
            for ancestor in (directory, *directory.parents):
                if ancestor in go_modules:
                    subdir = directory.relative_to(ancestor)
                    if subdir.parts:
                        pkg = go_modules[ancestor] + "/" + subdir.as_posix()
                        if _go_package(pkg):
                            packages.add(pkg)
                    break
        for filename in sorted(filenames):
            path = directory/filename
            files += 1
            rel = path.relative_to(root).as_posix()
            ext = path.suffix.lower()
            # Uppercase Fortran would invoke a system preprocessor. Limit this
            # pass to in-process grammars. Never project free-form document text.
            if (path.is_symlink() or not path.is_file() or ext not in CODE_EXTENSIONS
                    or path.suffix in {".F", ".F90", ".F95", ".F03", ".F08"}
                    or filename.startswith(".env") or _SENSITIVE.search(rel)
                    or filename in {"package-lock.json", "pnpm-lock.yaml", "npm-shrinkwrap.json"}
                    or redact_secrets(rel) != rel or not rel.isprintable()):
                continue
            paths[rel] = path
            try:
                if filename == "package.json":
                    obj = json.loads(path.read_bytes())
                    if not isinstance(obj, dict):
                        raise ValueError()
                    if _package(obj.get("name")):
                        packages.add(obj["name"])
                    for key in ("dependencies", "peerDependencies", "devDependencies", "optionalDependencies"):
                        if isinstance(obj.get(key), dict):
                            imports.update(k for k in obj[key] if _package(k))
                elif ext in _JS or ext == ".go":
                    imports.update(_imports(path))
            except (OSError, ValueError, RecursionError):
                errors.add(str(path))
    # The cache can contain parser metadata outside this output's allowlist.
    # Keep it ephemeral and separate from both the checkout and previous runs.
    with TemporaryDirectory() as cache, open(os.devnull, "w") as quiet:
        with redirect_stdout(quiet), redirect_stderr(quiet):
            graph = extract_ast(sorted(paths.values()), root=root, cache_root=Path(cache),
                                parallel=False, release_parse_memo=True) if paths else {}
    errors.update(graph.get("failed_sources", []))
    parsed = len(set(graph.get("extracted_sources", [])) - errors - set(graph.get("skipped_sources", [])))
    symbols, edges = _summarize(graph, paths) if graph else ([], [])
    return dict(files=files, parsed=parsed, skipped=files-parsed, errors=len(errors),
                symbols=symbols, edges=edges, packages=sorted(packages), imports=sorted(imports))


class _InlineScripts(HTMLParser):
    """Read script text with its original first line. Never resolve external src."""
    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.active = False
        self.blocks = []

    def handle_starttag(self, tag, attrs):
        if tag == "script":
            values = dict(attrs)
            mime = (values.get("type") or "").lower().split(";")[0].strip()
            self.active = "src" not in values and mime in {
                "", "module", "text/javascript", "application/javascript",
                "application/ecmascript", "text/ecmascript",
            }

    def handle_endtag(self, tag):
        if tag == "script":
            self.active = False

    def handle_data(self, data):
        if self.active and data.strip():
            self.blocks.append((self.getpos()[0], data))

    def javascript(self):
        chunks = []
        line = 1
        for start, text in self.blocks:
            if chunks:
                chunks.append(";")
            chunks.append("\n" * (start - line))
            chunks.append(text)
            line = start + text.count("\n")
        return "".join(chunks)


def add_inline(root: Path, result: dict) -> dict:
    """Augment an existing structural index with same-document HTML references."""
    paths = {}
    existing = {symbol["path"] for symbol in result["symbols"]}
    with TemporaryDirectory() as directory:
        tmp = Path(directory)
        for base, dirs, files in os.walk(root):
            dirs[:] = sorted(d for d in dirs if d not in _IGNORE)
            for filename in sorted(files):
                path = Path(base)/filename
                if path.suffix.lower() not in {".html", ".htm"} or path.is_symlink() or not path.is_file():
                    continue
                rel = path.relative_to(root).as_posix()
                if (rel in existing or _SENSITIVE.search(rel) or redact_secrets(rel) != rel
                        or not rel.isprintable() or filename.startswith(".env")):
                    continue
                parser = _InlineScripts()
                try:
                    parser.feed(path.read_text(encoding="utf-8", errors="replace"))
                    parser.close()
                except (OSError, ValueError, AssertionError):
                    result["errors"] += 1
                    continue
                source = parser.javascript()
                if source:
                    virtual = f"page{len(paths)}.js"
                    (tmp/virtual).write_text(source, encoding="utf-8")
                    paths[virtual] = rel
        if not paths:
            return result
        inline = _extract_sources(tmp)
    result["parsed"] += inline["parsed"]
    result["skipped"] -= inline["parsed"]
    result["errors"] += inline["errors"]
    result["imports"] = sorted(set(result["imports"]).union(inline["imports"]))
    for node in inline["symbols"]:
        node["path"] = paths[node["path"]]
        if node["kind"] == "file":
            node["name"] = node["path"]
        result["symbols"].append(node)
    for edge in inline["edges"]:
        for key in ("path", "source_path", "target_path", "source", "target"):
            edge[key] = paths.get(edge[key], edge[key])
        result["edges"].append(edge)
    return result


def extract(root: Path) -> dict:
    return add_inline(root, _extract_sources(root))
