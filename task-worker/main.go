package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"log"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	_ "github.com/go-sql-driver/mysql"
	amqp "github.com/rabbitmq/amqp091-go"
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

func getEnv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func waitMySQL(ctx context.Context, dsn string) *sql.DB {
	for {
		db, err := sql.Open("mysql", dsn)
		if err == nil && db.PingContext(ctx) == nil {
			db.SetMaxOpenConns(5)
			db.SetConnMaxLifetime(3 * time.Minute)
			_, err = db.ExecContext(ctx, `
				CREATE TABLE IF NOT EXISTS tasks (
					id BIGINT AUTO_INCREMENT PRIMARY KEY,
					task_id VARCHAR(64) NOT NULL UNIQUE,
					title VARCHAR(255) NOT NULL,
					payload TEXT,
					status VARCHAR(32) NOT NULL DEFAULT 'completed',
					rpc_pod VARCHAR(128) NOT NULL,
					rpc_node VARCHAR(128) NOT NULL,
					worker_pod VARCHAR(128) NOT NULL,
					worker_node VARCHAR(128) NOT NULL,
					created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
					processed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
				) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`)
			if err == nil {
				log.Printf("mysql connected and schema ready")
				return db
			}
			_ = db.Close()
		}
		log.Printf("waiting for mysql to be ready: %v", err)
		select {
		case <-ctx.Done():
			os.Exit(0)
		case <-time.After(3 * time.Second):
		}
	}
}

func consumeLoop(ctx context.Context, mqURL string, db *sql.DB, podName, nodeName string, delay time.Duration) error {
	conn, err := amqp.Dial(mqURL)
	if err != nil {
		return err
	}
	defer conn.Close()

	ch, err := conn.Channel()
	if err != nil {
		return err
	}
	defer ch.Close()

	if _, err := ch.QueueDeclare(taskQueueName, true, false, false, false, nil); err != nil {
		return err
	}
	// Fair Dispatch：每次仅预取 1 条消息，保证多 Worker 副本均衡消费
	if err := ch.Qos(1, 0, false); err != nil {
		return err
	}

	msgs, err := ch.Consume(taskQueueName, podName, false, false, false, false, nil)
	if err != nil {
		return err
	}
	log.Printf("task-worker consuming queue=%s (pod=%s node=%s delay=%s)", taskQueueName, podName, nodeName, delay)

	for {
		select {
		case <-ctx.Done():
			_ = ch.Cancel(podName, false)
			return nil
		case d, ok := <-msgs:
			if !ok {
				return amqp.ErrClosed
			}
			var msg taskMessage
			if err := json.Unmarshal(d.Body, &msg); err != nil {
				log.Printf("invalid message dropped: %v", err)
				_ = d.Ack(false)
				continue
			}

			// 模拟异步业务处理耗时（默认 200ms）
			time.Sleep(delay)

			createdAt, err := time.Parse(time.RFC3339, msg.CreatedAt)
			if err != nil {
				createdAt = time.Now().UTC()
			}
			_, err = db.Exec(`
				INSERT INTO tasks (task_id, title, payload, status, rpc_pod, rpc_node, worker_pod, worker_node, created_at, processed_at)
				VALUES (?, ?, ?, 'completed', ?, ?, ?, ?, ?, NOW())
				ON DUPLICATE KEY UPDATE status='completed', worker_pod=VALUES(worker_pod), worker_node=VALUES(worker_node), processed_at=NOW()`,
				msg.TaskID, msg.Title, msg.Payload, msg.RPCPod, msg.RPCNode, podName, nodeName, createdAt.UTC(),
			)
			if err != nil {
				log.Printf("mysql insert failed for %s: %v", msg.TaskID, err)
				_ = d.Nack(false, true)
				continue
			}
			_ = d.Ack(false)
			log.Printf("[Processed] task=%s rpc_pod=%s -> worker_pod=%s (node=%s)", msg.TaskID, msg.RPCPod, podName, nodeName)
		}
	}
}

func main() {
	mqURL := getEnv("RABBITMQ_URL", "amqp://labuser:labpass@rabbitmq-svc:5672/")
	mysqlDSN := getEnv("MYSQL_DSN", "root:labpass@tcp(mysql-svc:3306)/k8slab?parseTime=true")
	podName := getEnv("POD_NAME", "task-worker-local")
	nodeName := getEnv("NODE_NAME", "local-node")
	delayMs, _ := strconv.Atoi(getEnv("PROCESS_DELAY_MS", "200"))
	if delayMs < 0 {
		delayMs = 200
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	db := waitMySQL(ctx, mysqlDSN)
	defer db.Close()

	for ctx.Err() == nil {
		if err := consumeLoop(ctx, mqURL, db, podName, nodeName, time.Duration(delayMs)*time.Millisecond); err != nil {
			log.Printf("rabbitmq disconnected (%v), retrying in 3s...", err)
			select {
			case <-ctx.Done():
			case <-time.After(3 * time.Second):
			}
		}
	}
	log.Printf("task-worker exited cleanly (pod=%s)", podName)
}
