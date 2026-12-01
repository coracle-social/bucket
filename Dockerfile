FROM node:26-alpine AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN npm install -g "$(node -p 'require("./package.json").packageManager')"
RUN pnpm install --frozen-lockfile --prod

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=4736
COPY --from=deps /app/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
USER node
EXPOSE 4736
CMD ["node", "src/index.js"]
