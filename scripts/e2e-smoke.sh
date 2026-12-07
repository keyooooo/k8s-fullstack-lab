#!/usr/bin/env bash
set -euo pipefail

# 端到端冒烟与 K8s 高可用机制自测脚本
# 用法：./scripts/e2e-smoke.sh [BASE_URL]
# 若不传 BASE_URL，脚本将自动临时 port-forward gateway-api-svc:8080 -> 18080

BASE_URL="${1:-}"
PF_PID=""

cleanup() {
  if [[ -n "${PF_PID}" ]]; then
    kill "${PF_PID}" 2>/dev/null || true
  fi
}
trap cleanup EXIT

if [[ -z "${BASE_URL}" ]]; then
  kubectl -n k8s-lab port-forward svc/gateway-api-svc 18080:8080 >/tmp/k8s-lab-pf.log 2>&1 &
  PF_PID=$!
  BASE_URL="http://127.0.0.1:18080"
  for _ in $(seq 1 20); do
    if curl -sf "${BASE_URL}/healthz" >/dev/null 2>&1; then
      break
    fi
    sleep 0.5
  done
fi

echo "=== Using BASE_URL=${BASE_URL} ==="

echo ""
echo "=== [Test 1] 连续调用 10 次 POST /api/task，验证 gRPC round_robin 跨 Pod 轮询 ==="
python3 - "${BASE_URL}" <<'PY'
import json, sys, urllib.request
from collections import Counter

base = sys.argv[1]
rpc_pods = Counter()
gw_pods = Counter()
task_ids = []

for i in range(1, 11):
    req = urllib.request.Request(
        f"{base}/api/task",
        data=json.dumps({"title": f"smoke-task-{i}", "payload": f"iter-{i}"}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        assert resp.status == 200, f"unexpected status {resp.status}"
        data = json.loads(resp.read().decode())
        rpc_pods[f"{data['rpc_pod']} ({data['rpc_node']})"] += 1
        gw_pods[f"{data['gateway_pod']} ({data['gateway_node']})"] += 1
        task_ids.append(data["task_id"])
        print(f"  [{i:02d}] task={data['task_id']} count={data['total_count']} gw={data['gateway_pod']} -> rpc={data['rpc_pod']} ({data['rpc_node']})")

print("  -> gRPC Pod 命中分布:", dict(rpc_pods))
assert len(rpc_pods) >= 2, f"Expected gRPC traffic to hit >=2 core-rpc pods, got {dict(rpc_pods)}"
print("  ✅ gRPC round_robin 多副本轮询验证通过！")
PY

echo ""
echo "=== [Test 2] 等待 RabbitMQ Worker 消费并查询 GET /api/tasks 验证 MySQL 落库 ==="
sleep 3
python3 - "${BASE_URL}" <<'PY'
import json, sys, urllib.request
from collections import Counter

base = sys.argv[1]
with urllib.request.urlopen(f"{base}/api/tasks", timeout=10) as resp:
    assert resp.status == 200
    data = json.loads(resp.read().decode())

tasks = data.get("tasks", [])
assert len(tasks) >= 5, f"Expected persisted tasks in MySQL, got {len(tasks)}"
workers = Counter(f"{t['worker_pod']} ({t['worker_node']})" for t in tasks)
print(f"  最近落库任务数: {len(tasks)}，Worker 消费分布: {dict(workers)}")
for t in tasks[:3]:
    print(f"  sample: {t['task_id']} | title={t['title']} | rpc={t['rpc_pod']} -> worker={t['worker_pod']} | status={t['status']}")
print("  ✅ RabbitMQ 异步消费 -> MySQL 落库闭环验证通过！")
PY

echo ""
echo "=== [Test 3] 验证 GET /api/burn?ms=150（HPA 压测接口） ==="
curl -sf "${BASE_URL}/api/burn?ms=150" | python3 -m json.tool

echo ""
echo "=== [Test 4] 连续调用 2 次 POST /api/ai/ask，验证 Python LangChain + Redis 多轮记忆 ==="
python3 - "${BASE_URL}" <<'PY'
import json, sys, time, urllib.request

base = sys.argv[1]
sid = f"smoke-ai-{int(time.time())}"
prompts = ["你好，我是正在学习 K8s 高可用的开发者小张。", "请复述一下我刚才说我是谁？"]

for idx, p in enumerate(prompts, 1):
    req = urllib.request.Request(
        f"{base}/api/ai/ask",
        data=json.dumps({"session_id": sid, "prompt": p}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        assert resp.status == 200
        data = json.loads(resp.read().decode())
        print(f"  [Turn {idx}] ai_pod={data['ai_pod_name']} ({data['ai_node_name']}) history_count={data['history_count']}")
        print(f"           reply={data['reply']}")
        if idx == 2:
            assert data["history_count"] >= 4, f"Expected >=4 messages in Redis history, got {data['history_count']}"
            assert "小张" in data["reply"], "Expected Redis history context in Turn 2 reply"
print("  ✅ Python LangChain + Redis 多轮记忆验证通过！")
PY

echo ""
echo "=== [Test 5] Pod 跨节点分布与 HPA 状态快照 ==="
kubectl get pods -n k8s-lab -o wide
echo ""
kubectl get hpa -n k8s-lab
echo ""
echo "✅ 全链路端到端冒烟测试全部通过！"
