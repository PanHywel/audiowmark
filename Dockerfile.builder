# 仅用于编译 audiowmark 二进制文件，不是运行时镜像
FROM ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    autoconf \
    automake \
    libtool \
    pkg-config \
    autoconf-archive \
    libfftw3-dev \
    libsndfile1-dev \
    libmpg123-dev \
    libgcrypt20-dev \
    libzita-resampler-dev \
    git \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /build
RUN git clone --depth 1 https://github.com/swesterfeld/audiowmark.git .

# 修补新版 libsndfile (>=1.1.0) 移除 MPEG 常量的兼容问题
# 删除 139-141 行的 MPEG case，它们已被 mpg123 路径处理
RUN sed -i '139,141d' src/sfinputstream.cc

RUN autoreconf -i
RUN ./configure
RUN make -j$(nproc)

# 将编译产物集中输出
RUN mkdir -p /output/bin /output/lib /output/share
RUN cp src/audiowmark /output/bin/
# 复制运行时需要的 .so 文件
RUN ldd src/audiowmark | grep '=> /' | awk '{print $3}' | while read lib; do cp "$lib" /output/lib/; done

VOLUME /output
CMD ["cp", "-a", "/output/.", "/host/"]
