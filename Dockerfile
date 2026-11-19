# The "emulated build": the pager in a container, drawing to PNGs instead of
# a real e-paper panel. Same Debian (Trixie) as Raspberry Pi OS underneath.
#
#   docker build -t deskpager .
#   docker run --rm deskpager                 # runs the test suite
#   docker compose up --build                 # pager + sample messages, see docker-compose.yml
#
# To build for the Pi's architecture on an x86 or Apple Silicon machine:
#
#   docker buildx build --platform linux/arm64 -t deskpager:arm64 --load .
#
# On x86 that goes through QEMU emulation under the hood. It's slower, but
# fine, and it's a decent check that nothing breaks on the Pi's CPU.

FROM node:22-trixie-slim

WORKDIR /app

# No compiler in here, so skip spi-device (the optional SPI binding).
# The PNG display doesn't need it anyway.
COPY package*.json ./
RUN npm install --omit=optional --no-audit --no-fund

COPY . .
RUN npm install -g --omit=optional --no-audit --no-fund . \
  && mkdir -p /data \
  && chown node:node /data

# Queue and screens go here; mount a volume on it to keep them around.
ENV DESKPAGER_STATE_DIR=/data \
    DESKPAGER_DISPLAY=png
VOLUME /data

USER node
EXPOSE 8080

# Only means something when the container runs `deskpager start`.
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.DESKPAGER_PORT || 8080) + '/status', { headers: { Authorization: 'Bearer ' + (process.env.DESKPAGER_TOKEN || '') } }).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

CMD ["npm", "test"]
