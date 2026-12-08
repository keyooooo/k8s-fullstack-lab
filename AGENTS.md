# AGENTS.md — k8s-fullstack-lab

本仓库为 Kubernetes 高可用（HA）与自动弹性扩容（HPA）全栈微服务演练项目，强调技术栈完整、业务极简、编排透明。

## 核心目录与按任务规范路由

| 目录 / 文档 | 职责 | 改动前先读 / 注意事项 |
| --- | --- | --- |
| `docs/architecture.md` | 架构拓扑、gRPC Headless 与多实例存储设计单源文档 | 调整服务职责、通信协议或存储方案前先读 [architecture.md](docs/architecture.md) |
| `docs/operations.md` | 探针、反亲和、`preStop`、HPA、Helm 与排错单源文档 | 调整 K8s/Helm 编排、探针或发版参数前先读 [operations.md](docs/operations.md) |
| `proto/` | `task.proto` 与生成的 Go stub（`proto/pb/`） | 改动 `.proto` 后用 `protoc` 重新生成，禁止手改 `proto/pb/` |
| `gateway-api/` | Go Gin 网关与 gRPC `round_robin` 客户端 | 保持优雅停机与 `/healthz`、`/readyz` |
| `core-rpc/` | Go gRPC 服务（Redis 计数 + RabbitMQ + `CpuBurn`） | 保持原生 `grpc_health_v1` 注册与无状态设计 |
| `task-worker/` | 纯后台 RabbitMQ 消费者写 MySQL | 不暴露端口，不声明 K8s Service |
| `ai-service/` | Python FastAPI + LangChain + Redis 记忆 | 保留默认 `MOCK_LLM=true` 与 `/healthz` |
| `frontend/` | React + Vite + Tailwind 观测台 + Nginx | 维持单页 3 张演练卡片 |
| `deploy/k8s/` | `00..07` 原生 K8s 清单 | 改动后同步 `deploy/helm/k8s-fullstack-lab/` |
| `deploy/helm/` | Helm Chart 模板与 `values*.yaml` | 改动后通过 `./scripts/verify-local.sh` 中的 `helm lint` 校验 |
| `scripts/` | 本地门禁、镜像构建导入、k6 压测与集群冒烟脚本 | 保持无交互可脚本化执行 |

## 全局协作红线

- 单个微服务核心业务保持精简，不引入复杂鉴权、ORM 或重型业务模块。
- 发布合入走分支与 PR 流程，合并前通过 `./scripts/verify-local.sh` 与 GitHub Actions CI。
- 编码途中只跑秒级快测；未改动重构建触发目录时复用现有镜像，不反复冷编。
- 静态检查（文件行数上限、文档死链、密钥扫描、Helm lint）已接入 `scripts/verify-local.sh`，以脚本拦截为准。

## 常用入口命令

- 本地与 CI 门禁：`./scripts/verify-local.sh`
- 构建并导入镜像：`./scripts/build-load.sh v1`
- 原生部署 / 冒烟：`kubectl apply -f deploy/k8s/`、`./scripts/e2e-smoke.sh`
- HPA 压测：`k6 run -e BASE_URL=http://127.0.0.1:8088 scripts/stress-test.js`

## 开发约定（oil-dev）

- **快测**：`go build ./{target} && python3 -m py_compile ai-service/main.py`
- **重测**：`./scripts/e2e-smoke.sh`
- **门禁**：`./scripts/verify-local.sh`
- **高风险**：`proto/`、`deploy/k8s/`、`deploy/helm/`
- **禁改**：`proto/pb/`
- **重构建**：`proto/`、`gateway-api/`、`core-rpc/`、`task-worker/`、`ai-service/`、`frontend/`
- **文件上限**：`500`
