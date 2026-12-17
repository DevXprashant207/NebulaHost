FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
ARG VITE_UPLOAD_URL=/api
ARG VITE_HOST_DOMAIN=nebula.prashantdev.site
ARG VITE_HOST_PROTOCOL=https
ENV VITE_UPLOAD_URL=$VITE_UPLOAD_URL VITE_HOST_DOMAIN=$VITE_HOST_DOMAIN VITE_HOST_PROTOCOL=$VITE_HOST_PROTOCOL
RUN npm run build

FROM nginx:1.27-alpine
COPY --from=build /app/dist /usr/share/nginx/html
