set -eu
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp desktop/*.js desktop/index.html desktop/*.css desktop/*.woff desktop/sail.svg public/desktop/*.png "$tmp/"
node desktop/bundle.mjs "$tmp/core.js"
python3 -B - "$tmp" <<'PY'
import sys,json,pathlib
sys.path.insert(0,'desktop/test')
import offline
pathlib.Path(sys.argv[1],'seed.json').write_text(json.dumps(offline.SEED))
print('Seed OK')
PY
node desktop/test/renderer.mjs "$tmp"
python3 -B - "$tmp" <<'PY'
import sys,json,pathlib,copy
sys.path.insert(0,'desktop/test')
import offline
state=json.loads(pathlib.Path(sys.argv[1],'actual.json').read_text())
offline.check(state)
for k,v in [('goal','wrong'),('running',True),('receipts',[]),('messages',[]),('lastAttempt','Succeeded')]:
 bad=copy.deepcopy(state)
 bad['ventures'][1][k]=v
 try:offline.check(bad)
 except RuntimeError:continue
 raise AssertionError(k)
print('Two launches and five negative controls passed')
PY
