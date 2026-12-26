FROM golang:1.27-alpine AS build

WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/planner .

FROM alpine:3.22

RUN addgroup -g 1000 planner \
    && adduser -u 1000 -D -H -h /var/lib/planner -G planner planner \
    && apk add --no-cache ca-certificates

COPY --from=build /out/planner /usr/local/bin/planner

USER planner
EXPOSE 5232
ENTRYPOINT ["/usr/local/bin/planner"]
