# everscope production image (deploy/compose.yml). Standalone output: server.js plus only the traced files.
FROM node:24-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1 NEXT_STANDALONE=1
RUN pnpm build

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
# Lets the one-off CLIs run as plain `node scripts/<name>.ts` (package.json scripts are not in this image).
ENV NODE_OPTIONS=--disable-warning=MODULE_TYPELESS_PACKAGE_JSON
# The node user must own .next (runtime cache writes).
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build /app/public ./public
# Sources for the one-off CLIs (node scripts/db-migrate.ts, scripts/users.ts, scripts/send-test-alert.ts): Node runs
# them as TypeScript via relative imports, which reach into lib/, i18n/ and app/. The server itself only uses .next.
COPY --from=build /app/scripts ./scripts
COPY --from=build /app/lib ./lib
COPY --from=build /app/i18n ./i18n
COPY --from=build /app/app ./app
USER node
EXPOSE 3000
CMD ["node", "server.js"]
