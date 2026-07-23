FROM ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive

# 安装系统依赖 + Node.js 20 + ffmpeg
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl ca-certificates gnupg ffmpeg \
    && mkdir -p /etc/apt/keyrings \
    && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg \
    && echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_20.x nodistro main" > /etc/apt/sources.list.d/nodesource.list \
    && apt-get update && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

# 编译安装 audiowmark
RUN apt-get update && apt-get install -y --no-install-recommends \
    git build-essential autoconf automake libtool pkg-config autoconf-archive \
    libfftw3-dev libsndfile1-dev libmpg123-dev libgcrypt20-dev libzita-resampler-dev \
    && cd /tmp \
    && git clone --depth 1 https://github.com/swesterfeld/audiowmark.git \
    && cd audiowmark \
    # 修补新版 libsndfile 移除 MPEG 常量的兼容问题
    && sed -i '139,141d' src/sfinputstream.cc \
    && autoreconf -i \
    && ./configure \
    && make -j$(nproc) \
    && make install \
    && ldconfig \
    && cd / && rm -rf /tmp/audiowmark \
    && apt-get purge -y git build-essential autoconf automake libtool pkg-config autoconf-archive \
    && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install

COPY . .
RUN npm run build

RUN mkdir -p /app/live /app/uploads /app/keys

EXPOSE 3000

CMD sh -c '\
  if [ ! -f /app/keys/watermark.key ]; then \
    echo "generating watermark key..."; \
    audiowmark gen-key /app/keys/watermark.key; \
  fi && \
  echo "starting server..." && \
  node dist/server.js'
