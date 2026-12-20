FROM node:24-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY index.js storage.js accounts.js submission.js direct.js learning.js save.js ./
USER node
ENV NODE_ENV=production
CMD ["node","index.js"]
