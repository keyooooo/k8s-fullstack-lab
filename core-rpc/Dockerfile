FROM golang:1.26-alpine AS builder
ENV GOTOOLCHAIN=auto
WORKDIR /app

COPY go.mod go.sum ./
RUN go mod download

COPY proto ./proto
COPY core-rpc ./core-rpc
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /out/core-rpc ./core-rpc

FROM alpine:3.21
RUN apk --no-cache add ca-certificates tzdata
WORKDIR /app
COPY --from=builder /out/core-rpc /app/core-rpc
EXPOSE 50051
ENTRYPOINT ["/app/core-rpc"]
