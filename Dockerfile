FROM cloudflare/cloudflared:latest AS cloudflared

FROM node:22-alpine
COPY --from=cloudflared /usr/local/bin/cloudflared /usr/local/bin/cloudflared
WORKDIR /app
COPY --chown=node:node server.mjs package.json ./
COPY --chown=node:node public ./public
USER node
CMD ["node", "server.mjs"]
