package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	taskpb "k8s-fullstack-lab/proto/pb"

	amqp "github.com/rabbitmq/amqp091-go"
	"github.com/redis/go-redis/v9"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/health"
	"google.golang.org/grpc/health/grpc_health_v1"
	"google.golang.org/grpc/status"
)

const taskQueueName = "task_queue"

type taskMessage struct {
	TaskID    string `json:"task_id"`
	Title     string `json:"title"`
	Payload   string `json:"payload"`
	RPCPod    string `json:"rpc_pod"`
	RPCNode   string `json:"rpc_node"`
	CreatedAt string `json:"created_at"`
}

// mqPublisher 封装 RabbitMQ 连接与自动重连，避免单次网络抖动导致 Pod 崩溃
type mqPublisher struct {
	url  string
	mu   sync.Mutex
	conn *amqp.Connection
	ch   *amqp.Channel
}

func (p *mqPublisher) ensureChannel() (*amqp.Channel, error) {
	if p.conn != nil && !p.conn.IsClosed() && p.ch != nil && !p.ch.IsClosed() {
		return p.ch, nil
	}
	conn, err := amqp.Dial(p.url)
	if err != nil {
		return nil, err
	}
	ch, err := conn.Channel()
	if err != nil {
		_ = conn.Close()
		return nil, err
	}
	if _, err := ch.QueueDeclare(taskQueueName, true, false, false, false, nil); err != nil {
		_ = ch.Close()
		_ = conn.Close()
		return nil, err
	}
	p.conn, p.ch = conn, ch
	return ch, nil
}

func (p *mqPublisher) Publish(ctx context.Context, body []byte) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	ch, err := p.ensureChannel()
	if err != nil {
		return err
	}
	return ch.PublishWithContext(ctx, "", taskQueueName, false, false, amqp.Publishing{
		DeliveryMode: amqp.Persistent,
		ContentType:  "application/json",
		Body:         body,
	})
}

func (p *mqPublisher) Close() {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.ch != nil {
		_ = p.ch.Close()
	}
	if p.conn != nil {
		_ = p.conn.Close()
	}
}

type taskServer struct {
	taskpb.UnimplementedTaskServiceServer
	rdb     *redis.Client
	mq      *mqPublisher
	podName string
	node    string
}

func (s *taskServer) ProcessTask(ctx context.Context, req *taskpb.TaskRequest) (*taskpb.TaskResponse, error) {
	title := req.GetTitle()
	if title == "" {
		title = "untitled-task"
	}
	taskID := newTaskID()

	total, err := s.rdb.Incr(ctx, "task:total_count").Result()
	if err != nil {
		return nil, status.Errorf(codes.Internal, "redis incr failed: %v", err)
	}

	msgBytes, _ := json.Marshal(taskMessage{
		TaskID:    taskID,
		Title:     title,
		Payload:   req.GetPayload(),
		RPCPod:    s.podName,
		RPCNode:   s.node,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	})
	if err := s.mq.Publish(ctx, msgBytes); err != nil {
		return nil, status.Errorf(codes.Unavailable, "rabbitmq publish failed: %v", err)
	}

	log.Printf("[ProcessTask] task=%s count=%d pod=%s node=%s", taskID, total, s.podName, s.node)
	return &taskpb.TaskResponse{
		TaskId:     taskID,
		TotalCount: total,
		RpcPod:     s.podName,
		RpcNode:    s.node,
		Status:     "queued",
	}, nil
}

func (s *taskServer) CpuBurn(_ context.Context, req *taskpb.BurnRequest) (*taskpb.BurnResponse, error) {
	ms := req.GetDurationMs()
	if ms <= 0 {
		ms = 150
	} else if ms > 5000 {
		ms = 5000
	}

	deadline := time.Now().Add(time.Duration(ms) * time.Millisecond)
	data := []byte(fmt.Sprintf("%s-%d", s.podName, time.Now().UnixNano()))
	var iters int64
	var sum [32]byte
	for time.Now().Before(deadline) {
		sum = sha256.Sum256(data)
		data = sum[:]
		iters++
	}

	return &taskpb.BurnResponse{
		DurationMs: ms,
		Iterations: iters,
		Digest:     hex.EncodeToString(sum[:8]),
		RpcPod:     s.podName,
		RpcNode:    s.node,
	}, nil
}

func newTaskID() string {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	return fmt.Sprintf("task-%d-%s", time.Now().UnixMilli(), hex.EncodeToString(b))
}

func getEnv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func main() {
	port := getEnv("GRPC_PORT", "50051")
	podName := getEnv("POD_NAME", "core-rpc-local")
	nodeName := getEnv("NODE_NAME", "local-node")

	rdb := redis.NewClient(&redis.Options{
		Addr:     getEnv("REDIS_ADDR", "redis-svc:6379"),
		Password: getEnv("REDIS_PASSWORD", ""),
		DB:       0,
	})
	defer rdb.Close()

	mq := &mqPublisher{url: getEnv("RABBITMQ_URL", "amqp://labuser:labpass@rabbitmq-svc:5672/")}
	defer mq.Close()

	lis, err := net.Listen("tcp", ":"+port)
	if err != nil {
		log.Fatalf("listen :%s failed: %v", port, err)
	}

	srv := grpc.NewServer()
	taskpb.RegisterTaskServiceServer(srv, &taskServer{
		rdb:     rdb,
		mq:      mq,
		podName: podName,
		node:    nodeName,
	})
	// 注册标准 gRPC 健康检查服务，供 K8s grpc 探针直接探测
	healthSrv := health.NewServer()
	healthSrv.SetServingStatus("", grpc_health_v1.HealthCheckResponse_SERVING)
	grpc_health_v1.RegisterHealthServer(srv, healthSrv)

	go func() {
		log.Printf("core-rpc listening on :%s (pod=%s node=%s)", port, podName, nodeName)
		if err := srv.Serve(lis); err != nil {
			log.Fatalf("grpc serve failed: %v", err)
		}
	}()

	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)
	<-quit

	log.Printf("core-rpc received shutdown signal, draining in-flight RPCs...")
	healthSrv.SetServingStatus("", grpc_health_v1.HealthCheckResponse_NOT_SERVING)
	srv.GracefulStop()
	log.Printf("core-rpc stopped cleanly")
}
