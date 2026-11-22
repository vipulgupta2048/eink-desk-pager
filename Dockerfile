# The "emulated build": the pager in a container, drawing to PNGs instead of
# a real e-paper panel. Same Debian (Trixie) as Raspberry Pi OS underneath.
#
#   docker build -t deskpager .                      # the pager, nothing else
#   docker run --rm -p 8080:8080 deskpager           # then open http://localhost:8080
#   docker build --target test -t deskpager:test .   # the pager plus its dev dependencies
#   docker run --rm deskpager:test                   # runs the test suite
#   docker compose up --build                        # pager + sample messages, see docker-compose.yml
#
# To build for the Pi's architecture on an x86 or Apple Silicon machine:
#
#   docker buildx build --platform linux/arm64 -t deskpager:arm64 --load .
#
# On x86 that goes through QEMU emulation under the hood. It's slower, but
# fine, and it's a decent check that nothing breaks on the Pi's CPU.

FROM node:24-trixie-slim AS base
WORKDIR /app
COPY package.json package-lock.json ./

# The test suite needs the dev dependencies: the official MCP SDK and pngjs,
# which the interop tests check our own code against. There's no compiler in
# here, so skip spi-device (the optional SPI binding); the PNG display
# doesn't need it.
FROM base AS test
RUN npm ci --omit=optional --no-audit --no-fund
COPY . .
USER node
CMD ["npm", "test"]

# The pager itself, the default target. It has no runtime dependencies, so
# nothing comes from npm but the pager.
FROM base AS runtime
COPY . .
RUN npm install -g --omit=dev --omit=optional --no-audit --no-fund . \
  && mkdir -p /data \
  && chown node:node /data

# Queue and screens go here; mount a volume on it to keep them around.
ENV DESKPAGER_STATE_DIR=/data \
    DESKPAGER_DISPLAY=png
VOLUME /data

USER node
EXPOSE 8080

HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.DESKPAGER_PORT || 8080) + '/status', { headers: { Authorization: 'Bearer ' + (process.env.DESKPAGER_TOKEN || '') } }).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

CMD ["deskpager", "start"]
