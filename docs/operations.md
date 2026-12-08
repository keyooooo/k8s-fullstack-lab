# 运维配置与排错手册

本文档集中说明 `k8s-fullstack-lab` 的高可用编排参数、零停机发布细节、Helm 多环境发布方式与常见排错路径。

## 一、 高可用与弹性配置清单

| 机制 | 配置位置 | 关键参数与设计原因 |
| --- | --- | --- |
| 软反亲和打散 | [04-go-services.yaml](../deploy/k8s/04-go-services.yaml)、[05-ai-service.yaml](../deploy/k8s/05-ai-service.yaml) | 使用 `preferredDuringSchedulingIgnoredDuringExecution` 按 `kubernetes.io/hostname` 分散副本；相比硬反亲和，在 3 节点集群 HPA 扩至 6 副本时仍能均衡排布为 `2+2+2`，不会卡在 `Pending`。 |
| 三类探针 | [04-go-services.yaml](../deploy/k8s/04-go-services.yaml)、[05-ai-service.yaml](../deploy/k8s/05-ai-service.yaml) | `ai-service` 配置 `startupProbe`（最长 90s）保护 Python/LangChain 冷启动；`gateway-api` 配置 `/readyz`（3s × 2 次摘流）与 `/healthz`（存活重启）；`core-rpc` 使用原生 `grpc` 探针。 |
| 零停机更新与 `preStop` | [04-go-services.yaml](../deploy/k8s/04-go-services.yaml) | `maxUnavailable: 0`、`maxSurge: 1`、`terminationGracePeriodSeconds: 30`、`SIGTERM` 优雅停机，并配置 `lifecycle.preStop.sleep`（5s）等待各节点 `kube-proxy` 完成异步摘流后再关闭监听端口，消除下线瞬间的 502/504 竞态。 |
| HPA 自动扩容 | [07-hpa.yaml](../deploy/k8s/07-hpa.yaml) | 依赖 `metrics-server` 与容器 `requests.cpu`（`100m`）。目标平均利用率 `50%`，副本范围 `2–6`；扩容每 30s 最多加 2 个，缩容设置 `120s` 冷静窗口防抖。 |
| 资源配额 | `02` ~ `06` 清单 | MySQL 关闭 `performance-schema` 并限制 `--innodb-buffer-pool-size=128M`，适配本地 Minikube 内存；各微服务设置 `requests`（调度与 HPA 分母）与 `limits`（CPU cgroup 限流、内存防 OOM 扩散）。 |

## 二、 Helm 多环境发布与校验

Chart 位于 [deploy/helm/k8s-fullstack-lab/](../deploy/helm/k8s-fullstack-lab/Chart.yaml)，参数集中在 [values.yaml](../deploy/helm/k8s-fullstack-lab/values.yaml)（本地演练默认）和 [values-prod.yaml](../deploy/helm/k8s-fullstack-lab/values-prod.yaml)（含域名、TLS 与更高配额的生产示例）。

```bash
# 1. 静态检查与渲染校验
helm lint deploy/helm/k8s-fullstack-lab
helm template prod deploy/helm/k8s-fullstack-lab -f deploy/helm/k8s-fullstack-lab/values-prod.yaml | kubectl apply --dry-run=client -f -

# 2. 安装到独立命名空间（与 k8s-lab 共存时需指定独立 ingress.host）
helm upgrade --install my-lab deploy/helm/k8s-fullstack-lab \
  -n k8s-lab-helm --create-namespace \
  --set ingress.host=helm.k8s-lab.local

# 3. 升级镜像版本与一键整套回滚
helm upgrade my-lab deploy/helm/k8s-fullstack-lab -n k8s-lab-helm --reuse-values --set global.imageTag=v2
helm history my-lab -n k8s-lab-helm
helm rollback my-lab 1 -n k8s-lab-helm
```

## 三、 常见故障排查清单

| 故障现象 | 排查命令 | 常见根因与处理方式 |
| --- | --- | --- |
| 宿主机休眠重启后 `kubectl` 报 `connection refused` | `minikube status` | Docker 重启后容器映射端口变更且控制面停止；执行 `minikube start` 拉起控制面并刷新 kubeconfig。 |
| Pod 长时间 `0/1 Running` | `kubectl -n k8s-lab describe pod <name>`<br>`kubectl -n k8s-lab logs <name>` | 进程存活但 `readinessProbe` 失败（如主动调用 `/api/toggle-ready` 后 `/readyz` 返回 503）；删除该 Pod 重建或直连该 Pod 恢复即可。 |
| `frontend` 唤醒时进入 `CrashLoopBackOff` | `kubectl -n k8s-lab logs <name> --previous` | CoreDNS 尚未就绪时 Nginx 启动解析 `gateway-api-svc` 失败退出；待 CoreDNS 就绪后等待自动重启或删除重建。 |
| HPA 显示 `cpu: <unknown>/50%` | `kubectl top pods -n k8s-lab` | `metrics-server` 刚启动尚未完成首轮采集（通常等待 60–90 秒），或未启用 `minikube addons enable metrics-server`。 |
| 独立命名空间 `helm install` 被 Ingress Webhook 拒绝 | 查看报错中的冲突 `host` / `path` | 集群已有 Ingress 占用空 `host` 的 `/api` 路径；通过 `--set ingress.host=<独立域名>` 隔离路由。 |
