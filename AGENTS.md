# AGENTS.md — k8s-fullstack-lab

本仓库为 Kubernetes 高可用（HA）与自动弹性扩容（HPA）教学演练全栈项目，强调**技术栈完整、业务极简、编排透明**。

## 核心目录与路由

| 目录 / 文件 | 职责 | 修改时注意 |
| --- | --- | --- |
| `proto/` | `task.proto` 与生成的 Go stub (`proto/pb/`) | 改动 `.proto` 后需用 `protoc` 重新生成 `proto/pb/` |
| `gateway-api/` | Go Gin 网关与 gRPC `round_robin` 客户端 | 保持优雅停机、`/healthz` & `/readyz` 与精简体积 |
| `core-rpc/` | Go gRPC 服务（Redis 计数 + RabbitMQ + CpuBurn） | 保持原生 `grpc_health_v1` 注册与无状态设计 |
| `task-worker/` | 纯后台 RabbitMQ 消费者写 MySQL | 严禁暴露端口或添加 K8s Service |
| `ai-service/` | Python FastAPI + LangChain + Redis 记忆 | 保留默认 `MOCK_LLM=true` 开关与 `/healthz` |
| `frontend/` | React + Vite + Tailwind 观测台 + Nginx | 维持单页 3 张核心演练卡片，勿堆砌复杂业务 |
| `deploy/k8s/` | `00..07` 带中文运维注释的 K8s 清单 | 改动镜像、探针、反亲和、preStop 或 HPA 后需同步 `deploy/helm/` |
| `deploy/helm/` | Helm Chart 模板与 `values.yaml` / `values-prod.yaml` | 改动后需运行 `helm lint` 与 `helm template` 校验 |
| `scripts/` | 构建导入、本地门禁、k6 压测与冒烟测试脚本 | 保持无交互可脚本化执行 |

## 全局协作红线

- 保持每个微服务核心源码精简（目标 120–220 行），严禁引入复杂鉴权/ORM/电商业务。
- 禁止提交真实密钥（如 `OPENAI_API_KEY`）到版本库。
- 修改功能后先运行本地快测门禁；涉及镜像或 K8s 清单变动时再触发镜像构建与集群冒烟验证。

## 常用入口命令

- 本地快速验证：`./scripts/verify-local.sh`
- 构建并导入镜像：`./scripts/build-load.sh v1`
- 部署至集群：`kubectl apply -f deploy/k8s/`
- 集群端到端冒烟：`./scripts/e2e-smoke.sh`
- HPA 压测：`k6 run -e BASE_URL=http://127.0.0.1:8088 scripts/stress-test.js`

## 开发约定（oil-dev）

- **快测**：`go build ./{target} && python3 -m py_compile ai-service/main.py`
- **重测**：`./scripts/e2e-smoke.sh`
- **门禁**：`./scripts/verify-local.sh`
- **高风险**：`proto/`、`deploy/k8s/`
- **禁改**：`proto/pb/`
- **重构建**：`proto/`、`gateway-api/`、`core-rpc/`、`task-worker/`、`ai-service/`、`frontend/`
- **文件上限**：`500`
