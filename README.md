# k8s-fullstack-lab

> **技术栈全覆盖 · 业务逻辑极简 · 专为学习 Kubernetes 高可用（HA）与弹性扩容（HPA）打造的全栈微服务演练场**

---

## 一、 全栈架构与心智模型

```mermaid
flowchart LR
    User["浏览器 / k6 压测"] --> Ingress["NGINX Ingress"]
    Ingress -->|"/"| FE["frontend (2 Pods)<br/>React + Vite + Tailwind + Nginx"]
    Ingress -->|"/api/*"| GW["gateway-api (2~6 Pods, HPA)<br/>Go + Gin · /healthz /readyz"]

    GW -->|"gRPC dns:/// round_robin<br/>Headless Service"| RPC["core-rpc (2~6 Pods, HPA)<br/>Go + gRPC + Protobuf"]
    GW -->|"HTTP /ask"| AI["ai-service (2 Pods)<br/>Python + FastAPI + LangChain"]
    GW -->|"SELECT 最近10条"| MySQL[("MySQL 8.0<br/>StatefulSet + PVC")]

    RPC -->|"INCR 计数"| Redis[("Redis 7<br/>StatefulSet + PVC")]
    RPC -->|"Publish task_queue"| MQ["RabbitMQ<br/>Deployment + Service"]
    MQ -->|"Fair Dispatch QoS=1"| Worker["task-worker (2 Pods)<br/>Go 纯后台消费者 (无 Service)"]
    Worker -->|"INSERT tasks"| MySQL

    AI <-->|"RedisChatMessageHistory"| Redis
```

### 核心模块速览

| 模块目录 | 技术栈 | K8s 资源形态 | 关键学习知识点 |
| --- | --- | --- | --- |
| `proto/` | Protobuf + gRPC | 编译期契约 | `ProcessTask` + `CpuBurn` 极简双接口 |
| `gateway-api/` | Go + Gin + gRPC Client | Deployment + ClusterIP + HPA | `dns:///` + `round_robin` 客户端负载均衡、`/healthz` & `/readyz`、`SIGTERM` 优雅停机 |
| `core-rpc/` | Go + gRPC + Redis + RabbitMQ | Deployment + **Headless Service** + HPA | `clusterIP: None` 解决 HTTP/2 长连接单 Pod 倾斜、原生 gRPC 探针 |
| `task-worker/` | Go + RabbitMQ + MySQL | 纯 Deployment（无 Service） | 纯后台消费者独立水平扩缩容、QoS 公平分发与手动 Ack |
| `ai-service/` | Python + FastAPI + LangChain | Deployment + ClusterIP | `startupProbe` 保护冷启动、独立内存配额、`RedisChatMessageHistory` 无状态记忆 |
| `frontend/` | React + Vite + Tailwind + Nginx | Deployment + Service + Ingress | 三合一全链路观测台（节点追踪 / HA 故障演练 / AI 记忆测试） |

---

## 二、 启动 Minikube 与一键部署

### 1. 启动多节点 Minikube 集群

```bash
# 推荐 3 节点集群（需 Docker 至少分配 6GB 内存）
minikube start --driver=docker --nodes=3 --cpus=2 --memory=2048m --addons=metrics-server,ingress

# 若本机内存受限（如 8GB 宿主机），可降级为 2 节点：
minikube start --driver=docker --nodes=2 --cpus=2 --memory=2048m --addons=metrics-server,ingress
```

确认节点与插件就绪：

```bash
kubectl get nodes -o wide
minikube addons list | grep -E "metrics-server|ingress"
```

### 2. 构建全部 5 个镜像并导入 Minikube

```bash
chmod +x scripts/*.sh
./scripts/build-load.sh v1
```

### 3. 一键部署整套全栈系统（支持原生 YAML 或 Helm Chart 两种方式）

**方式一：原生 `kubectl apply`**
```bash
kubectl apply -f deploy/k8s/
kubectl -n k8s-lab get pods -o wide -w
```

**方式二：使用 Helm Chart 一键安装 / 升级 / 回滚**（推荐多环境复用，模板位于 `deploy/helm/k8s-fullstack-lab/`）
```bash
# 安装到独立命名空间（可通过 --set 覆盖任意参数或通过 -f 传入 values-prod.yaml）
helm upgrade --install my-lab deploy/helm/k8s-fullstack-lab \
  -n k8s-lab-helm --create-namespace \
  --set ingress.host=helm.k8s-lab.local

# 一键将全部 5 个微服务升级至 v2
helm upgrade my-lab deploy/helm/k8s-fullstack-lab -n k8s-lab-helm --reuse-values --set global.imageTag=v2

# 一键整套回滚到第 1 版
helm history my-lab -n k8s-lab-helm
helm rollback my-lab 1 -n k8s-lab-helm
```

等待全部 Pod 变为 `Running` 且 `READY` 后，可以通过以下任意方式打开前端观测台：

```bash
# 方式 A：直接端口转发前端（Nginx 已内置 /api/ 反向代理到 gateway-api-svc，最省心）
kubectl -n k8s-lab port-forward svc/frontend-svc 8088:80
# 浏览器打开 http://127.0.0.1:8088

# 方式 B：通过 Ingress 访问（需另开终端运行 minikube tunnel）
minikube tunnel
# 浏览器打开 http://127.0.0.1
```

### 4. 运行自动化端到端冒烟验证

```bash
./scripts/e2e-smoke.sh
```

---

## 三、 5 个核心 K8s 实战演练步骤

### 演练 1：验证 PodAntiAffinity 跨节点打散 & gRPC Headless Round-Robin

1. 查看多副本是否分散在不同 Node 上：
   ```bash
   kubectl get pods -n k8s-lab -o wide
   ```
2. 验证 Headless Service 返回多个 Pod IP（而不是单个虚拟 ClusterIP）：
   ```bash
   kubectl get endpoints core-rpc-svc -n k8s-lab
   ```
3. 在观测台卡片 1 点击 **「连发 10 次」**，观察 `gRPC Pod (Node)` 柱状图呈现约 **50% / 50%** 均匀轮询，且下方 MySQL 表格中 `worker_pod` 显示由多个后台 Worker 共同消费。
4. 尝试单独扩容后台消费者，感受无状态 Worker 的横向吞吐提升：
   ```bash
   kubectl -n k8s-lab scale deployment/task-worker --replicas=4
   ```

### 演练 2：单 Pod 故障模拟与自动摘除流量（ReadinessProbe HA）

1. 在观测台卡片 2 点击 **「开启连续零中断探测」**（每 800ms 探活一次）。
2. 点击 **「触发单 Pod 就绪探针失效 / 恢复」**（调用 `POST /api/toggle-ready` 让命中的某个 Gateway Pod 的 `/readyz` 返回 `503`）。
3. 另开终端实时观测 Endpoint 摘除过程：
   ```bash
   kubectl -n k8s-lab get pods -l app=gateway-api -w
   ```
4. 约 6 秒（`periodSeconds: 3 × failureThreshold: 2`）后，该 Pod 变为 `0/1 Ready`，K8s Service 自动将其移出 Endpoints，前端连续探活**全程 0 报错**且流量全部切往健康 Pod！

### 演练 3：Python AI 无状态容器销毁后的多轮记忆连续性

1. 在观测台卡片 3 中，使用同一个 `session_id` 发送第 1 句：`我叫小张，正在测试 K8s 无状态 AI`。记下回复中的 `ai_pod_name`。
2. 直接暴力删除当前处理请求的 Python Pod（或删除全部 `ai-service` Pod 等待重建）：
   ```bash
   kubectl -n k8s-lab delete pod -l app=ai-service
   kubectl -n k8s-lab rollout status deployment/ai-service
   ```
3. 在观测台继续发送第 2 句：`你还记得我叫什么吗？`。
4. 观察响应中的 `ai_pod_name` 已变为全新的 Pod，但依然准确从 Redis 恢复了第 1 轮记忆！

### 演练 4：k6 并发压测触发 HPA 自动弹性扩容（2 -> 6 副本）

1. 终端 A：开启端口转发暴露网关（若未用 Ingress）：
   ```bash
   kubectl -n k8s-lab port-forward svc/frontend-svc 8088:80
   ```
2. 终端 B：实时监控 HPA 与 Pod 数量变化：
   ```bash
   kubectl -n k8s-lab get hpa -w
   ```
3. 终端 C：启动 `k6` CPU 压测脚本（持续调用 `GET /api/burn?ms=150`）：
   ```bash
   k6 run -e BASE_URL=http://127.0.0.1:8088 scripts/stress-test.js
   ```
4. 约 30~60 秒后，观察 `core-rpc-hpa` CPU 利用率飙升超过 `50%`，副本数自动从 `2` 扩容至 `4~6`；压测结束后约 2 分钟（`stabilizationWindowSeconds: 120`）平滑缩容回 `2`。

### 演练 5：零停机滚动更新（v1 -> v2）

1. 终端 A：以 `rolling` 模式启动 `k6` 持续发请求（配置了 `http_req_failed: rate==0` 严检零报错）：
   ```bash
   k6 run -e MODE=rolling -e BASE_URL=http://127.0.0.1:8088 scripts/stress-test.js
   ```
2. 终端 B：构建并导入 `v2` 镜像，触发滚动发版：
   ```bash
   ./scripts/build-load.sh v2
   kubectl -n k8s-lab set image deployment/gateway-api gateway-api=k8s-lab/gateway-api:v2
   kubectl -n k8s-lab set image deployment/core-rpc core-rpc=k8s-lab/core-rpc:v2
   kubectl -n k8s-lab rollout status deployment/gateway-api deployment/core-rpc
   ```
3. 验证 `k6` 输出：`http_req_failed` 保持 **0.00%**，证明 `maxUnavailable: 0` + `readinessProbe` + `lifecycle.preStop`（5s 等待 `kube-proxy` 摘流）+ `SIGTERM` 优雅停机完整生效。如需回滚：
   ```bash
   kubectl -n k8s-lab rollout undo deployment/gateway-api
   ```

---

## 四、 切换真实 OpenAI 模型（可选）

默认 `MOCK_LLM="true"` 无需任何 API Key。若想接入真实大模型：

```bash
kubectl -n k8s-lab patch configmap app-config --type merge -p '{"data":{"MOCK_LLM":"false"}}'
kubectl -n k8s-lab patch secret app-secret --type merge -p '{"stringData":{"OPENAI_API_KEY":"sk-你的Key"}}'
kubectl -n k8s-lab rollout restart deployment/ai-service
```

---

## 五、 延伸文档与治理规范

- 架构与多实例存储设计：[docs/architecture.md](docs/architecture.md)
- 运维配置、Helm 多环境发布与排错手册：[docs/operations.md](docs/operations.md)
- 贡献规范与本地验证门禁：[CONTRIBUTING.md](CONTRIBUTING.md)

---

## 六、 清理实验环境

```bash
kubectl delete namespace k8s-lab
# 如需彻底停止或销毁 Minikube
minikube stop
```
