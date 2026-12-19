FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS base

FROM base AS build
WORKDIR /src
COPY package.json ./
RUN npm install --global --no-audit --no-fund "$(node -p 'require("./package.json").packageManager')"
COPY . .
RUN node apps/bridge/scripts/build.ts && mv apps/bridge/dist /app
WORKDIR /app
RUN pnpm install --prod --frozen-lockfile --ignore-scripts

FROM base
WORKDIR /app
COPY --from=build /app/ ./
ENV NODE_ENV=production T3_EVEN_HOME=/data
RUN mkdir -m 700 /data && chown node:node /data
USER node
EXPOSE 7374
ENTRYPOINT ["node", "apps/bridge/src/main.ts", "--container"]
