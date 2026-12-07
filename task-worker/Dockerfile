FROM golang:1.26-alpine AS builder
ENV GOTOOLCHAIN=auto
WORKDIR /app

COPY go.mod go.sum ./
RUN go mod download

COPY task-worker ./task-worker
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /out/task-worker ./task-worker

FROM alpine:3.21
RUN apk --no-cache add ca-certificates tzdata
WORKDIR /app
COPY --from=builder /out/task-worker /app/task-worker
ENTRYPOINT ["/app/task-worker"]
