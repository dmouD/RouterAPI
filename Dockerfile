FROM node:24.13.0-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vite.config.ts ./
COPY src ./src
COPY server ./server
RUN npm run build

FROM node:24.13.0-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
COPY server ./server
COPY src/lib ./src/lib
RUN mkdir -p /var/lib/routerapi && chown -R node:node /var/lib/routerapi /app
USER node
EXPOSE 5173
CMD ["node", "--experimental-strip-types", "server/start.ts"]
