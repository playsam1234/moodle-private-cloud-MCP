FROM node:24-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts --omit=dev
COPY server.js study.js ./
USER node
CMD ["npm","start"]
