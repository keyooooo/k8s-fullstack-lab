#!/usr/bin/env bash
set -euo pipefail

# 本地与 CI 共用验证门禁：Go vet/build + Python 语法 + 前端打包 + K8s/Helm 校验 + 仓库静态治理守卫
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "=== [1/5] Go vet & build ==="
go vet ./...
go build ./...
echo "OK: Go services compiled cleanly."

echo "=== [2/5] Python syntax check ==="
python3 -m py_compile ai-service/main.py
echo "OK: Python ai-service syntax valid."

echo "=== [3/5] Frontend build ==="
if [[ -d frontend/node_modules ]]; then
  (cd frontend && npm run build)
else
  (cd frontend && npm ci --no-audit --no-fund && npm run build)
fi
echo "OK: Frontend built cleanly."

echo "=== [4/5] K8s YAML & Helm Chart check ==="
python3 - <<'PY'
import pathlib
files = sorted(pathlib.Path("deploy/k8s").glob("*.yaml"))
assert len(files) == 8, f"expected 8 k8s yaml files, got {len(files)}"
for f in files:
    text = f.read_text(encoding="utf-8")
    assert "apiVersion:" in text and "kind:" in text, f"{f} missing apiVersion/kind"
print(f"OK: Verified {len(files)} K8s manifests.")
PY
if command -v helm >/dev/null 2>&1; then
  helm lint deploy/helm/k8s-fullstack-lab
  helm lint deploy/helm/k8s-fullstack-lab -f deploy/helm/k8s-fullstack-lab/values-prod.yaml
  helm template ci-default deploy/helm/k8s-fullstack-lab >/dev/null
  helm template ci-prod deploy/helm/k8s-fullstack-lab -f deploy/helm/k8s-fullstack-lab/values-prod.yaml >/dev/null
  echo "OK: Helm Chart lint & template passed."
else
  echo "WARN: helm not installed, skipping Helm lint."
fi

echo "=== [5/5] Repo governance static checks (file limit, links, secrets) ==="
python3 - <<'PY'
import pathlib, re

root = pathlib.Path(".")
max_lines = 500
skip_parts = {".git", "node_modules", "dist", ".venv", "__pycache__"}
code_exts = {".go", ".py", ".js", ".jsx", ".ts", ".tsx"}

oversized = []
for p in root.rglob("*"):
    if not p.is_file() or any(part in skip_parts for part in p.parts):
        continue
    rel = p.as_posix()
    if rel.startswith("proto/pb/"):
        continue
    if p.suffix in code_exts:
        n = len(p.read_text(encoding="utf-8").splitlines())
        if n > max_lines:
            oversized.append((rel, n))
assert not oversized, f"Files exceeding {max_lines} lines: {oversized}"

# Check relative Markdown links across top-level docs and docs/
md_files = list(root.glob("*.md")) + list((root / "docs").glob("*.md"))
link_re = re.compile(r"\[[^\]]+\]\(([^)]+)\)")
dead_links = []
for md in md_files:
    text = md.read_text(encoding="utf-8")
    for raw_target in link_re.findall(text):
        target = raw_target.split("#", 1)[0].strip()
        if not target or target.startswith(("http://", "https://", "mailto:", "file://")):
            continue
        resolved = (md.parent / target).resolve()
        if not resolved.exists():
            dead_links.append((md.as_posix(), raw_target))
assert not dead_links, f"Dead relative markdown links: {dead_links}"

# Guard against accidentally committing real OpenAI API keys
secret_re = re.compile(r"sk-[A-Za-z0-9]{20,}")
leaked = []
for p in root.rglob("*"):
    if not p.is_file() or any(part in skip_parts for part in p.parts):
        continue
    try:
        txt = p.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        continue
    if secret_re.search(txt):
        leaked.append(p.as_posix())
assert not leaked, f"Possible real API key found in: {leaked}"

print("OK: Static governance checks passed (0 oversized files, 0 dead links, 0 secret leaks).")
PY

echo ""
echo "✅ All verification checks passed!"
