# 架构与多实例设计说明

本文档作为 `k8s-fullstack-lab` 的架构单源说明，记录各微服务职责、关键通信机制，以及多实例部署下 MySQL、Redis 和 RabbitMQ 的定位与生产演进路径。

## 一、 核心请求链路与模块入口

| 服务 | 入口文件 | 通信协议与职责 | 节点状态 |
| --- | --- | --- | --- |
| `frontend` | [frontend/src/App.jsx](../frontend/src/App.jsx) | React 观测台 + Nginx `/api/` 反向代理 | 无状态（Deployment，2 副本） |
| `gateway-api` | [gateway-api/main.go](../gateway-api/main.go) | Go Gin 统一入口，提供 `/api/task`、`/api/burn`、`/api/ai/ask`、`/api/tasks`、`/api/toggle-ready`、`/healthz`、`/readyz` | 无状态（Deployment，2–6 副本 HPA） |
| `core-rpc` | [core-rpc/main.go](../core-rpc/main.go) | Go gRPC 服务，实现 `ProcessTask`（Redis `INCR` + RabbitMQ 投递）与 `CpuBurn`（SHA-256 压测） | 无状态（Deployment，2–6 副本 HPA） |
| `task-worker` | [task-worker/main.go](../task-worker/main.go) | 纯后台消费者，无监听端口与 Service，消费 `task_queue` 写入 MySQL | 无状态（Deployment，2 副本） |
| `ai-service` | [ai-service/main.py](../ai-service/main.py) | Python FastAPI + LangChain，默认 `MOCK_LLM=true`，基于 Redis 保存多轮上下文 | 无状态（Deployment，2 副本） |
| `mysql` / `redis` | [02-storage.yaml](../deploy/k8s/02-storage.yaml) | MySQL 8.0（任务持久化）与 Redis 7（全局计数 + AI 记忆） | 有状态（StatefulSet + PVC） |
| `rabbitmq` | [03-rabbitmq.yaml](../deploy/k8s/03-rabbitmq.yaml) | 异步任务队列 `task_queue`（5672 AMQP / 15672 管理台） | 有状态队列（Deployment） |

## 二、 关键跨服务通信设计

### 1. gRPC 客户端负载均衡（Headless Service）

K8s 默认 `ClusterIP` Service 工作在传输层（L4），按 TCP 连接分发流量。gRPC 使用 HTTP/2 多路复用，单条长连接会持续承载全部 RPC 请求，直接连默认 Service 会导致多副本倾斜到单个 Pod。

本项目通过两项配置解决该问题：
- `core-rpc-svc` 声明 `clusterIP: None`（Headless Service），由 CoreDNS 直接返回所有健康 `core-rpc` Pod 的真实 IP；
- `gateway-api` 拨号目标设为 `dns:///core-rpc-svc:50051`，启用 `round_robin` 负载均衡策略，使连续请求按副本轮询。

### 2. 纯后台 Worker 的解耦与公平分发

`task-worker` 主动向 RabbitMQ 建立消费连接，不声明任何 K8s Service 或容器端口。消费端显式设置 `ch.Qos(1, 0, false)` 与写库成功后再 `Ack`（失败时 `Nack` 重入队列），保证多副本间任务均匀分摊且异常重启时不丢消息；队列积压时可直接独立扩容 `task-worker`，不影响上游服务。

### 3. 无状态 AI 服务的外置记忆

`ai-service` 通过 LangChain 的 `RunnableWithMessageHistory` 搭配 `RedisChatMessageHistory` 将会话记录写入外部 Redis（键前缀 `k8slab:ai:history:`）。容器本身不保存会话状态，任意副本被销毁重建或请求跨副本路由时，相同 `session_id` 的上下文保持连续。

## 三、 多实例部署下的存储考量与生产演进

本演练项目将 MySQL 与 Redis 以单副本 `StatefulSet + PVC` 部署在集群内，便于本地一键跑通和理解持久化卷挂载。在多实例生产环境中，需关注以下边界：

- **MySQL 连接池叠加与读写分离**：Go 后端通过标准库 `database/sql` 的 `*sql.DB` 维护连接池（GORM 底层同样复用 `*sql.DB`）。多副本部署时，连接数按 `Pod 数量 × 单实例 MaxOpenConns` 叠加，扩容前需核算数据库 `max_connections` 上限。读多写少场景采用服务端主从复制（`binlog` + `GTID`）配合客户端（如 GORM `dbresolver`）或代理层（ProxySQL）读写分离；写瓶颈时向分库分表或分布式数据库（TiDB 等）演进。
- **Redis 扩容与分片约束**：高可用与读扩展采用主从 + 哨兵（Go 侧使用 `redis.NewFailoverClient`）；内存与写入水平扩展采用 Redis Cluster（16384 逻辑哈希槽、3 主 3 从起、Go 侧使用 `redis.NewClusterClient`），多 Key 操作需配合 `{Hash Tag}` 规避 `CROSSSLOT`，且仅使用 `DB 0`。
- **云托管与 K8s 自建取舍**：常规线上架构通常将无状态微服务部署在 K8s 中，核心数据库与缓存接入云厂商托管服务（RDS / 云 Redis）以降低切主、防脑裂和按秒恢复（PITR）的运维风险；私有化或超大规模自建场景则配合分布式存储 CSI（如 Rook-Ceph、Longhorn）与 Database Operator 运维有状态组件。
