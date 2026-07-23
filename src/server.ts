import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { PORT, KEY_FILE } from './config';
import { pipelineManager } from './pipeline';
import streamRoutes from './routes/stream';
import decodeRoutes from './routes/decode';

const app = express();

// ── 中间件 ─────────────────────────────────────────────
app.use(cors());
app.use(express.json());

// ── HTTP-FLV 直播端点 ──────────────────────────────────
// GET /live/:streamId — 浏览器通过 flv.js 消费 FLV 流
app.get('/live/:streamId', (req, res) => {
  const { streamId } = req.params;
  const bc = pipelineManager.getBroadcaster(streamId);
  if (!bc) {
    return res.status(404).json({ error: `流 "${streamId}" 不存在或已停止` });
  }

  res.setHeader('Content-Type', 'video/x-flv');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const remove = bc.add(res);
  req.on('close', remove);
});

// ── 静态文件服务 ───────────────────────────────────────
app.use(express.static(path.resolve('public')));

// ── API 路由 ───────────────────────────────────────────
app.use('/api/streams', streamRoutes);
app.use('/api/decode', decodeRoutes);

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    activeStreams: pipelineManager.list().length,
    keyFileExists: fs.existsSync(KEY_FILE),
  });
});

// ── 启动 ───────────────────────────────────────────────
const server = app.listen(PORT, () => {
  console.log(`\n🎙️  直播音频取证水印 Demo (HTTP-FLV)`);
  console.log(`   地址: http://localhost:${PORT}`);
  console.log(`   密钥: ${KEY_FILE} (${fs.existsSync(KEY_FILE) ? '已存在' : '⚠ 未生成'})`);
  console.log(`   FLV stream: /live/:streamId\n`);
});

// ── 优雅退出 ───────────────────────────────────────────
function shutdown(signal: string) {
  console.log(`\n收到 ${signal}，正在停止所有管线...`);
  pipelineManager.stopAll();
  server.close(() => {
    console.log('服务器已关闭。');
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
