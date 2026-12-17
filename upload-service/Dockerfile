FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:20-alpine
RUN apk add --no-cache git && addgroup -S app && adduser -S app -G app
WORKDIR /app
COPY --from=build /app/package*.json ./
RUN npm ci --omit=dev && mkdir /app/output && chown app:app /app/output
COPY --from=build /app/dist ./dist
USER app
EXPOSE 3000
CMD ["node", "dist/index.js"]
