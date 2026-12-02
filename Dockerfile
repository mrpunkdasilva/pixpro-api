FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --prefer-offline
COPY . .
RUN npm run build

FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S nodegrp && adduser -S nodeuser -G nodegrp
COPY package*.json ./
RUN npm ci --prefer-offline --omit=dev --ignore-scripts
COPY --from=build /app/dist ./dist
USER nodeuser
EXPOSE 3000
CMD ["node", "dist/main.js"]
