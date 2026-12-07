FROM golang:1.26-alpine AS builder
ENV GOTOOLCHAIN=auto
WORKDIR /app

COPY go.mod go.sum ./
RUN go mod download

COPY proto ./proto
COPY gateway-api ./gateway-api
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /out/gateway-api ./gateway-api

FROM alpine:3.21
RUN apk --no-cache add ca-certificates tzdata
WORKDIR /app
COPY --from=builder /out/gateway-api /app/gateway-api
EXPOSE 8080
ENTRYPOINT ["/app/gateway-api"]
