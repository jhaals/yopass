# Rust server, published as jhaals/yopass:latest, the version tags and next.
# The compiler comes from rust-toolchain.toml, shared with CI and the CLI; the image only provides rustup.
FROM rust:1-bookworm AS app
RUN apt-get update && apt-get install -y --no-install-recommends cmake clang && rm -rf /var/lib/apt/lists/*
COPY rust-toolchain.toml /build/
WORKDIR /build/server
RUN rustup toolchain install
COPY server/Cargo.toml server/Cargo.lock ./
COPY server/src ./src
ARG VERSION
RUN YOPASS_VERSION="${VERSION:-dev}" cargo build --release --locked --bin yopass-server

FROM node:22 AS website
COPY website /website
WORKDIR /website
RUN yarn install --frozen-lockfile --network-timeout 600000 && yarn build
# The server sends these to clients that accept gzip, about a third of the size.
# Only the hashed build output: a stale .gz would shadow a file that a derived
# image replaces, such as index.html or the logo.
RUN find dist/assets -type f \( -name '*.js' -o -name '*.css' \) -exec gzip -9k {} +

# cc rather than static: glibc, plus the CA certificates OIDC and webhooks need.
FROM gcr.io/distroless/cc-debian12
COPY --from=app /build/server/target/release/yopass-server /yopass-server
COPY --from=website /website/dist /public
USER 1000
ENTRYPOINT ["/yopass-server"]
