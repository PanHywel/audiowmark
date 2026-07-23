import path from 'path';

/** 服务端口 */
export const PORT = parseInt(process.env.PORT || '3000', 10);

/** 水印密钥文件路径 */
export const KEY_FILE = process.env.KEY_FILE || path.resolve('keys/watermark.key');

/** 解码上传临时目录 */
export const UPLOAD_DIR = process.env.UPLOAD_DIR || path.resolve('uploads');

/** audiowmark 可执行文件路径 */
function resolveAudiowmarkBin(): string {
  if (process.env.AUDIOWMARK_BIN) return process.env.AUDIOWMARK_BIN;
  // Docker 容器内 audiowmark 在 PATH 中，优先用原生二进制
  const { execSync } = require('child_process');
  try {
    execSync('which audiowmark', { stdio: 'ignore' });
    return 'audiowmark';
  } catch {
    // 本地 macOS 用 Docker 包装脚本
    return path.resolve('vendor/bin/audiowmark');
  }
}
export const AUDIOWMARK_BIN = resolveAudiowmarkBin();

/** ffmpeg 可执行文件路径 */
export const FFMPEG_BIN = process.env.FFMPEG_BIN || 'ffmpeg';

/** 音频采样率 */
export const SAMPLE_RATE = 44100;

/** 水印模式 */
export type WatermarkMode = 'short' | 'full';

/** 各模式参数 */
export const MODE_CONFIG: Record<WatermarkMode, { label: string; shortBits?: number; latencyHint: string }> = {
  short: { label: '快速模式 (16-bit)', shortBits: 16, latencyHint: '~3-4s' },
  full:  { label: '完整模式 (128-bit)', latencyHint: '~8-10s' },
};

/**
 * 根据模式将 userId 编码为 hex 消息。
 */
export function encodeUserId(userId: string, mode: WatermarkMode): string {
  if (mode === 'short') {
    const buf = Buffer.alloc(2, 0);
    buf.write(userId.slice(0, 2), 0, 'utf-8');
    return buf.toString('hex');
  }
  // full 128-bit：补零到 16 字节
  const buf = Buffer.alloc(16, 0);
  buf.write(userId.slice(0, 16), 0, 'utf-8');
  return buf.toString('hex');
}

/**
 * 根据模式将 hex 解码回 userId。
 */
export function decodeUserId(hex: string, mode: WatermarkMode): string {
  const len = mode === 'short' ? 4 : 32;
  const buf = Buffer.from(hex.slice(0, len), 'hex');
  let end = buf.length;
  while (end > 0 && buf[end - 1] === 0) end--;
  return buf.toString('utf-8', 0, end);
}
