# 直播音频取证水印 Demo — 架构设计

## 状态

⚠️ **设计进行中，未完成。** 等你回来继续确认后续部分（API 设计、前端、Docker、攻击测试）。

## 已确认的设计决策

### 技术选型

| 层 | 选型 | 理由 |
|---|------|------|
| 水印引擎 | audiowmark (GPLv3) | HLS 原生支持、盲解码、成熟鲁棒 |
| 后端 | Node.js + TypeScript + Express | 轻量，单进程管理 ffmpeg 管线 |
| 前端 | 纯 HTML + hls.js CDN | 零构建、零框架依赖 |
| 容器 | Docker (包含 node + ffmpeg + audiowmark) | 一键部署 |
| 流媒体 | HLS (m3u8 + .ts segments) | 浏览器原生兼容 |

### 核心架构

```
┌─────────────┐     ┌──────────────────────────────────────────────────┐
│  FLV Stream │────▶│  Docker Container                                 │
│  (外部提供)  │     │                                                  │
└─────────────┘     │  ffmpeg (拉流→解封装→PCM)                         │
                    │      │                                           │
                    │      ▼                                           │
                    │  audiowmark add (stdin→embed userId→stdout)      │
                    │      │                                           │
                    │      ▼                                           │
                    │  ffmpeg (PCM→AAC→HLS segments)                   │
                    │      │                                           │
                    │      ▼                                           │
                    │  /live/index.m3u8 + *.ts                         │
                    │      │                                           │
                    │      ├──▶ 浏览器 (hls.js → MediaRecorder 录制)    │
                    │      │         │                                  │
                    │      │         ▼                                  │
                    │      │    上传 → POST /decode → audiowmark decode │
                    │      │                                           │
                    │      └──▶ ffmpeg 抓流 → VLC/ffplay               │
                    │                                                 │
                    └──────────────────────────────────────────────────┘
```

### 核心管线

```bash
ffmpeg -i <FLV_URL> -vn -ac 1 -ar 44100 -f wav - |
audiowmark add - - <userId> <key> --format wav-pipe |
ffmpeg -f wav -i - -c:a aac -b:a 128k -f hls -hls_time 2 /live/index.m3u8
```

### 时序特性

- audiowmark 需要约 6.5 秒音频积累才能编码 128-bit 消息
- 端到端延迟约 7-10 秒（积累 + 转码开销）
- 取证水印场景下该延迟完全可接受

### 输入源

- FLV 直播流（RTMP/HTTP-FLV），由你提供
- ffmpeg 原生支持 FLV 解封装

### 抓取验证

- 浏览器端：MediaRecorder API 录制 → 上传
- 终端端：ffmpeg 直接拉 HLS 流保存

## 待确认

- [ ] API 接口设计（POST /start-stream, POST /decode 等）
- [ ] 前端页面布局
- [ ] Dockerfile 细节
- [ ] 攻击测试矩阵
- [ ] 测试脚本 test.sh
- [ ] 项目目录结构
