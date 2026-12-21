# Keep in step with .nvmrc (CI). Upgrade Node deliberately, in both places.
FROM node:24.22.2-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && node scripts/build-platform-web.mjs && npm prune --omit=dev

FROM node:24.22.2-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr poppler-utils python3 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app /app
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
RUN node node_modules/playwright/cli.js install --with-deps chromium --only-shell && chmod -R a+rX /opt/playwright
USER node
EXPOSE 3000
CMD ["npm", "start"]
