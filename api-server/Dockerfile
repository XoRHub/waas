# Build from the repository root (the module replaces ../shared and
# ../operator):  docker build -f api-server/Dockerfile .
# Multi-arch, CGO-free (pure-Go SQLite driver), distroless: no shell, health
# checks are HTTP probes on /healthz.
FROM --platform=$BUILDPLATFORM golang:1.27.5@sha256:3e9fdd830830e9c6005d172aefd8a14aa1fd193c9975c6cb244b7810173f6d1a AS builder
ARG TARGETOS TARGETARCH
WORKDIR /src
COPY shared/go.mod shared/go.sum shared/
COPY operator/go.mod operator/go.sum operator/
COPY api-server/go.mod api-server/go.sum api-server/
WORKDIR /src/api-server
RUN go mod download
COPY shared/ /src/shared/
COPY operator/api/ /src/operator/api/
COPY operator/pkg/ /src/operator/pkg/
COPY api-server/ ./
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -o /out/api-server ./cmd/api-server

FROM gcr.io/distroless/static:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5
WORKDIR /
COPY --from=builder /out/api-server /api-server
USER 65532:65532
ENTRYPOINT ["/api-server"]
