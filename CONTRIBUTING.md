# 贡献与本地开发指南

感谢关注 `k8s-fullstack-lab`。本仓库强调**技术栈完整、业务极简、编排透明**，改动代码或清单时请遵守以下约定。

## 开发与验证分层

1. **编码期秒级快测**（修改单个服务时）：
   ```bash
   go build ./gateway-api && python3 -m py_compile ai-service/main.py
   ```
2. **提交前本地完整门禁**（Go `vet` + `build`、Python 语法、前端构建、K8s YAML / Helm lint、文件行数上限与文档死链检查）：
   ```bash
   ./scripts/verify-local.sh
   ```
3. **重构建与集群冒烟**（仅在修改 `proto/`、微服务源码或 `deploy/` 后执行，避免无效冷编译）：
   ```bash
   ./scripts/build-load.sh v1
   kubectl apply -f deploy/k8s/
   ./scripts/e2e-smoke.sh
   ```

## 目录同步约定

- 修改 `proto/task.proto` 后，需重新执行 `protoc` 生成 `proto/pb/`，禁止手改生成文件。
- 修改 `deploy/k8s/` 中的镜像、探针、反亲和、`preStop` 或 HPA 参数时，需同步更新 `deploy/helm/k8s-fullstack-lab/` 并通过 `helm lint`。
- 单个非生成源码文件保持在 500 行以内，禁止向版本库提交真实 API Key 或线上密钥。
