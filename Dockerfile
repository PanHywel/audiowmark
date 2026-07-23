FROM ubuntu:22.04

# 避免交互式提示
ENV DEBIAN_FRONTEND=noninteractive

# 安装基础工具 + Node.js 20 + ffmpeg
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    gnupg \
    ffmpeg \
    build-essential \
    && mkdir -p /etc/apt/keyrings \
    && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg \
    && echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_20.x nodistro main" > /etc/apt/sources.list.d/nodesource.list \
    && apt-get update && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

# ── 编译安装 audiowmark ──────────────────────────────
# 从 GitHub 源码构建（GPLv3）
RUN apt-get update && apt-get install -y --no-install-recommends \
    git \
    autoconf \
    automake \
    libtool \
    pkg-config \
    libfftw3-dev \
    libsndfile1-dev \
    libmpg123-dev \
    libgcrypt20-dev \
    && cd /tmp \
    && git clone --depth 1 https://github.com/swesterfeld/audiowmark.git \
    && cd audiowmark \
    && autoreconf -i \
    && ./configure \
    && make -j$(nproc) \
    && make install \
    && ldconfig \
    && cd / && rm -rf /tmp/audiowmark \
    && apt-get purge -y git autoconf automake libtool pkg-config build-essential \
    && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# 安装 Node.js 依赖
COPY package.json package-lock.json* ./
RUN npm install

# 复制源码并编译
COPY . .
RUN npm run build

# 创建运行时目录
RUN mkdir -p /app/live /app/uploads /app/keys

EXPOSE 3000

# 启动时自动生成密钥（如果不存在）
CMD sh -c '\
  if [ ! -f /app/keys/watermark.key ]; then \
    echo "🔑 生成水印密钥..."; \
    audiowmark gen-key /app/keys/watermark.key; \
  fi && \
  echo "🚀 启动服务..." && \
  node dist/server.js'
