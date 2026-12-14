FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html vite.config.js tsconfig.json ./
COPY desktop ./desktop
COPY public ./public
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 TRIGGER_DATA=/data PORT=8787
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
COPY package.json ./
COPY desktop/phoenix-asset-ids.json desktop/phoenix-markets.json desktop/rwa-markets.json desktop/phoenixSizing.js desktop/fundsWire.js ./desktop/
COPY server/*.js ./server/
EXPOSE 8787
CMD ["node","--disable-warning=ExperimentalWarning","server/index.js"]
