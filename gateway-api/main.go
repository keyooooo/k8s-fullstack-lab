package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"sync/atomic"
	"syscall"
	"time"

	taskpb "k8s-fullstack-lab/proto/pb"

	"github.com/gin-gonic/gin"
	_ "github.com/go-sql-driver/mysql"
	"google.golang.org/grpc"
	_ "google.golang.org/grpc/balancer/roundrobin"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/resolver"
)

type taskRecord struct {
	ID          int64  `json:"id"`
	TaskID      string `json:"task_id"`
	Title       string `json:"title"`
	Payload     string `json:"payload"`
	Status      string `json:"status"`
	RPCPod      string `json:"rpc_pod"`
	RPCNode     string `json:"rpc_node"`
	WorkerPod   string `json:"worker_pod"`
	WorkerNode  string `json:"worker_node"`
	CreatedAt   string `json:"created_at"`
	ProcessedAt string `json:"processed_at"`
}

func getEnv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func main() {
	port := getEnv("HTTP_PORT", "8080")
	rpcTarget := getEnv("CORE_RPC_TARGET", "dns:///core-rpc-svc:50051")
	aiURL := getEnv("AI_SERVICE_URL", "http://ai-service-svc:8000")
	mysqlDSN := getEnv("MYSQL_DSN", "root:labpass@tcp(mysql-svc:3306)/k8slab?parseTime=true")
	podName := getEnv("POD_NAME", "gateway-api-local")
	nodeName := getEnv("NODE_NAME", "local-node")

	// 关键配置：启用 dns:/// 解析器 + round_robin 客户端负载均衡
	// 配合 K8s Headless Service (clusterIP: None)，打破 HTTP/2 长连接只打单个 Pod 的问题
	resolver.SetDefaultScheme("dns")
	grpcConn, err := grpc.NewClient(
		rpcTarget,
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithDefaultServiceConfig(`{"loadBalancingConfig":[{"round_robin":{}}]}`),
	)
	if err != nil {
		log.Fatalf("grpc client init failed: %v", err)
	}
	defer grpcConn.Close()
	taskClient := taskpb.NewTaskServiceClient(grpcConn)

	db, err := sql.Open("mysql", mysqlDSN)
	if err != nil {
		log.Fatalf("mysql open failed: %v", err)
	}
	db.SetMaxOpenConns(10)
	db.SetConnMaxLifetime(3 * time.Minute)
	defer db.Close()

	httpClient := &http.Client{Timeout: 30 * time.Second}

	var isReady atomic.Bool
	isReady.Store(true)

	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	r.Use(gin.Logger(), gin.Recovery(), corsMiddleware())

	// 存活探针：只要进程活着即返回 200
	r.GET("/healthz", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"status": "alive", "pod": podName, "node": nodeName, "ready": isReady.Load()})
	})

	// 就绪探针：用于控制 K8s Service 是否向本 Pod 转发流量
	r.GET("/readyz", func(c *gin.Context) {
		if !isReady.Load() {
			c.JSON(http.StatusServiceUnavailable, gin.H{"status": "not_ready", "pod": podName, "node": nodeName, "ready": false})
			return
		}
		c.JSON(http.StatusOK, gin.H{"status": "ready", "pod": podName, "node": nodeName, "ready": true})
	})

	// 手动切换当前命中 Pod 的就绪状态，演练 K8s 自动摘除故障节点
	r.POST("/api/toggle-ready", func(c *gin.Context) {
		var body struct {
			Ready *bool `json:"ready"`
		}
		_ = c.ShouldBindJSON(&body)
		var next bool
		if body.Ready != nil {
			next = *body.Ready
			isReady.Store(next)
		} else {
			next = !isReady.Load()
			isReady.Store(next)
		}
		log.Printf("[HA Toggle] pod=%s node=%s ready=%v", podName, nodeName, next)
		c.JSON(http.StatusOK, gin.H{"pod": podName, "node": nodeName, "ready": next})
	})

	r.POST("/api/task", func(c *gin.Context) {
		var req struct {
			Title   string `json:"title"`
			Payload string `json:"payload"`
		}
		if err := c.ShouldBindJSON(&req); err != nil && err != io.EOF {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		if req.Title == "" {
			req.Title = "k8s-pipeline-task"
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 5*time.Second)
		defer cancel()
		resp, err := taskClient.ProcessTask(ctx, &taskpb.TaskRequest{Title: req.Title, Payload: req.Payload})
		if err != nil {
			c.JSON(http.StatusBadGateway, gin.H{"error": err.Error(), "gateway_pod": podName, "gateway_node": nodeName})
			return
		}
		c.JSON(http.StatusOK, gin.H{
			"task_id":      resp.GetTaskId(),
			"total_count":  resp.GetTotalCount(),
			"status":       resp.GetStatus(),
			"gateway_pod":  podName,
			"gateway_node": nodeName,
			"rpc_pod":      resp.GetRpcPod(),
			"rpc_node":     resp.GetRpcNode(),
		})
	})

	r.GET("/api/burn", func(c *gin.Context) {
		ms, _ := strconv.Atoi(c.DefaultQuery("ms", "150"))
		ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
		defer cancel()
		resp, err := taskClient.CpuBurn(ctx, &taskpb.BurnRequest{DurationMs: int32(ms)})
		if err != nil {
			c.JSON(http.StatusBadGateway, gin.H{"error": err.Error(), "gateway_pod": podName, "gateway_node": nodeName})
			return
		}
		c.JSON(http.StatusOK, gin.H{
			"duration_ms":  resp.GetDurationMs(),
			"iterations":   resp.GetIterations(),
			"digest":       resp.GetDigest(),
			"gateway_pod":  podName,
			"gateway_node": nodeName,
			"rpc_pod":      resp.GetRpcPod(),
			"rpc_node":     resp.GetRpcNode(),
		})
	})

	r.POST("/api/ai/ask", func(c *gin.Context) {
		rawBody, err := io.ReadAll(c.Request.Body)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "failed to read request body"})
			return
		}
		req, err := http.NewRequestWithContext(c.Request.Context(), http.MethodPost, aiURL+"/ask", bytes.NewReader(rawBody))
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		req.Header.Set("Content-Type", "application/json")
		resp, err := httpClient.Do(req)
		if err != nil {
			c.JSON(http.StatusBadGateway, gin.H{"error": err.Error(), "gateway_pod": podName, "gateway_node": nodeName})
			return
		}
		defer resp.Body.Close()

		var payload map[string]any
		if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
			c.JSON(http.StatusBadGateway, gin.H{"error": "invalid ai-service response"})
			return
		}
		payload["gateway_pod"] = podName
		payload["gateway_node"] = nodeName
		c.JSON(resp.StatusCode, payload)
	})

	r.GET("/api/tasks", func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 5*time.Second)
		defer cancel()
		rows, err := db.QueryContext(ctx, `
			SELECT id, task_id, title, payload, status, rpc_pod, rpc_node, worker_pod, worker_node,
			       DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%sZ'),
			       DATE_FORMAT(processed_at, '%Y-%m-%dT%H:%i:%sZ')
			FROM tasks ORDER BY id DESC LIMIT 10`)
		if err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"error": err.Error(), "gateway_pod": podName, "gateway_node": nodeName})
			return
		}
		defer rows.Close()

		list := make([]taskRecord, 0, 10)
		for rows.Next() {
			var rec taskRecord
			if err := rows.Scan(&rec.ID, &rec.TaskID, &rec.Title, &rec.Payload, &rec.Status,
				&rec.RPCPod, &rec.RPCNode, &rec.WorkerPod, &rec.WorkerNode, &rec.CreatedAt, &rec.ProcessedAt); err == nil {
				list = append(list, rec)
			}
		}
		c.JSON(http.StatusOK, gin.H{"gateway_pod": podName, "gateway_node": nodeName, "tasks": list})
	})

	srv := &http.Server{Addr: ":" + port, Handler: r}
	go func() {
		log.Printf("gateway-api listening on :%s (pod=%s node=%s target=%s)", port, podName, nodeName, rpcTarget)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("http server failed: %v", err)
		}
	}()

	// 优雅停机：收到 SIGTERM 后先置就绪探针为 false，再排空在途 HTTP 请求
	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)
	<-quit

	log.Printf("gateway-api shutting down gracefully (pod=%s)...", podName)
	isReady.Store(false)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := srv.Shutdown(ctx); err != nil {
		log.Printf("graceful shutdown error: %v", err)
	}
	log.Printf("gateway-api exited cleanly")
}

func corsMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Access-Control-Allow-Origin", "*")
		c.Header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
		c.Header("Access-Control-Allow-Headers", "Content-Type")
		if c.Request.Method == http.MethodOptions {
			c.AbortWithStatus(http.StatusNoContent)
			return
		}
		c.Next()
	}
}
