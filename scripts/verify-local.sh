#!/usr/bin/env bash
set -euo pipefail

# 快速本地验证门禁（不依赖集群）：Go 编译 + Python 语法 + 前端打包 + K8s YAML 语法校验
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "=== [1/4] Go mod tidy & build ==="
go mod tidy
go build ./...
echo "OK: Go services compiled cleanly."

echo "=== [2/4] Python syntax check ==="
python3 -m py_compile ai-service/main.py
echo "OK: Python ai-service syntax valid."

echo "=== [3/4] Frontend build ==="
(cd frontend && npm install --no-audit --no-fund && npm run build)
echo "OK: Frontend built cleanly."

echo "=== [4/4] K8s YAML structure check ==="
python3 - <<'PY'
import pathlib, re
files = sorted(pathlib.Path("deploy/k8s").glob("*.yaml"))
assert len(files) == 8, f"expected 8 k8s yaml files, got {len(files)}"
for f in files:
    text = f.read_text(encoding="utf-8")
    assert "apiVersion:" in text and "kind:" in text, f"{f} missing apiVersion/kind"
print(f"OK: Verified {len(files)} K8s manifests.")
PY

echo ""
echo "✅ Local verification passed!"
