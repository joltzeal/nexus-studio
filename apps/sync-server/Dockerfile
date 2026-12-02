# syntax=docker/dockerfile:1
# Self-hosted Raccoon Sync Server container image.
# Build from the repository root:
#   docker build -f apps/sync-server/Dockerfile -t raccoon-sync-server .
#
# Run (mirrors shardbrowser-team-server deployment ergonomics):
#   docker run -d --name raccoon-sync --restart unless-stopped \
#     -p 8787:8787 \
#     -v raccoon-sync:/data \
#     -e RACCOON_SYNC_BIND=0.0.0.0:8787 \
#     -e RACCOON_SYNC_DATA_DIR=/data \
#     ghcr.io/raccoon/raccoon-sync-server:latest

FROM rust:1.93-bookworm AS build
WORKDIR /src
COPY packages/sync-model packages/sync-model
COPY packages/sync-wire packages/sync-wire
COPY apps/sync-server/Cargo.toml apps/sync-server/Cargo.toml
COPY apps/sync-server/src apps/sync-server/src
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/src/apps/sync-server/target,sharing=locked \
    cargo build --release --manifest-path apps/sync-server/Cargo.toml \
 && install -D apps/sync-server/target/release/raccoon-sync-server /out/raccoon-sync-server \
 && install -d /out/data

FROM gcr.io/distroless/cc-debian12:nonroot
LABEL org.opencontainers.image.title="Raccoon Sync Server" \
      org.opencontainers.image.description="Self-hosted multi-workspace and plugin synchronization server for Raccoon" \
      org.opencontainers.image.licenses="MIT"
COPY --from=build /out/raccoon-sync-server /usr/local/bin/raccoon-sync-server
COPY --from=build --chown=65532:65532 /out/data /data
ENV RACCOON_SYNC_BIND=0.0.0.0:8787 \
    RACCOON_SYNC_DATA_DIR=/data
VOLUME /data
EXPOSE 8787
USER 65532:65532
ENTRYPOINT ["/usr/local/bin/raccoon-sync-server"]
