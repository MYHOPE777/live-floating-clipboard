FROM node:24-alpine

WORKDIR /app

# 先拷贝依赖清单以利用构建缓存
COPY server/package*.json ./server/
RUN cd server && npm ci --omit=dev

# 拷贝后端与双端静态网页
COPY server/src ./server/src
COPY mobile-web ./mobile-web
COPY admin-web ./admin-web

# 创建数据持久化目录（挂载 Volume 时指向 /app/server/data）
RUN mkdir -p /app/server/data

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
ENV TRUST_PROXY=1

EXPOSE 3000

CMD ["node", "server/src/index.js"]
