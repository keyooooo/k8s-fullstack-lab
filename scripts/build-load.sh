#!/usr/bin/env bash
set -euo pipefail

# 用法：./scripts/build-load.sh [tag]
# 示例：./scripts/build-load.sh v1
#       ./scripts/build-load.sh v2   # 配合 kubectl set image 演练零停机滚动更新

TAG="${1:-v1}"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

SERVICES=(
  "gateway-api:gateway-api/Dockerfile"
  "core-rpc:core-rpc/Dockerfile"
  "task-worker:task-worker/Dockerfile"
  "ai-service:ai-service/Dockerfile"
  "frontend:frontend/Dockerfile"
)

echo "============================================================"
echo " Building & Loading 5 images for k8s-fullstack-lab (${TAG})"
echo "============================================================"

for item in "${SERVICES[@]}"; do
  NAME="${item%%:*}"
  DOCKERFILE="${item#*:}"
  IMAGE="k8s-lab/${NAME}:${TAG}"

  echo ""
  echo ">>> [1/2] docker build -t ${IMAGE} -f ${DOCKERFILE} ."
  docker build -t "${IMAGE}" -f "${DOCKERFILE}" .

  echo ">>> [2/2] minikube image load ${IMAGE}"
  minikube image load "${IMAGE}"
done

echo ""
echo "✅ 全部 5 个镜像已构建并导入 Minikube（tag: ${TAG}）"
if [[ "${TAG}" != "v1" ]]; then
  echo "提示：可执行以下命令触发零停机滚动更新："
  echo "  kubectl -n k8s-lab set image deployment/gateway-api gateway-api=k8s-lab/gateway-api:${TAG}"
  echo "  kubectl -n k8s-lab set image deployment/core-rpc core-rpc=k8s-lab/core-rpc:${TAG}"
  echo "  kubectl -n k8s-lab rollout status deployment/gateway-api deployment/core-rpc"
fi
