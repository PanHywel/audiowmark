import { spawn, ChildProcess } from 'child_process';
import { Writable } from 'stream';
import fs from 'fs';
import { FFMPEG_BIN, AUDIOWMARK_BIN, KEY_FILE, SAMPLE_RATE, MODE_CONFIG, encodeUserId, WatermarkMode } from './config';

export interface StreamInfo {
  streamId: string;
  flvUrl: string;
  userId: string;
  mode: WatermarkMode;
  startedAt: Date;
}

/** ffmpeg 实时统计 */
export interface StreamStats {
  /** 已输出大小 */
  sizeKB: number;
  /** 输出媒体时长 (秒) */
  time: number;
  /** 音频编码码率 */
  bitrate: string;
  /** 编码速度倍率 */
  speed: string;
  /** 上次更新时间 */
  updatedAt: number;
}

/**
 * FLV 数据广播器 — 将 ffmpeg 产出的 FLV 数据扇出到多个 HTTP 客户端。
 */
class FlvBroadcaster {
  private clients = new Set<Writable>();
  private _hasData = false;
  // 缓存开头数据块（保持原始字节边界），供新连接客户端重放 FLV header
  private headerChunks: Buffer[] = [];
  private headerReady = false;

  /** 添加一个客户端（HTTP response writable），返回移除函数 */
  add(client: Writable): () => void {
    this.clients.add(client);
    // 如果 FLV 头已缓存，先发送给新客户端（按原始 chunk 顺序，不破坏边界）
    if (this.headerReady) {
      for (const chunk of this.headerChunks) {
        this.safeWrite(client, chunk);
      }
    }
    const remove = () => {
      this.clients.delete(client);
      if (!client.destroyed) try { client.end(); } catch { /* ignore */ }
    };
    client.on('close', remove);
    client.on('error', () => {
      // EPIPE 等错误静默处理，客户端断开时自然会 close
      this.clients.delete(client);
      if (!client.destroyed) try { client.destroy(); } catch { /* ignore */ }
    });
    return remove;
  }

  /** 广播数据到所有客户端 */
  write(chunk: Buffer): void {
    this._hasData = true;
    // 缓存前几个 chunk（约 4KB），覆盖 FLV header + script tag + config tags
    if (!this.headerReady) {
      this.headerChunks.push(chunk);
      const total = this.headerChunks.reduce((s, c) => s + c.length, 0);
      if (total >= 4096) this.headerReady = true;
    }
    for (const c of this.clients) {
      this.safeWrite(c, chunk);
    }
  }

  /** 安全写入，忽略 EPIPE（客户端已断开） */
  private safeWrite(c: Writable, chunk: Buffer): void {
    if (c.destroyed || c.writableEnded) {
      this.clients.delete(c);
      return;
    }
    try {
      c.write(chunk);
    } catch {
      this.clients.delete(c);
    }
  }

  /** 断开所有客户端 */
  end(): void {
    for (const c of this.clients) {
      try { c.end(); } catch { /* ignore */ }
    }
    this.clients.clear();
    this.headerChunks = [];
    this.headerReady = false;
  }

  get hasData(): boolean { return this._hasData; }
  get count(): number { return this.clients.size; }
}

/**
 * 管线管理器 — 管理多路 ffmpeg→audiowmark→ffmpeg 进程管道。
 *
 * 每路流输出为 HTTP-FLV：
 *   ffmpeg (拉FLV→PCM) | audiowmark add (嵌入水印) | ffmpeg (PCM→AAC→FLV stdout)
 *                                               FLV 数据通过 FlvBroadcaster 扇出给浏览器
 */
/** 解析 ffmpeg stderr 进度行 */
function parseFfmpegProgress(line: string): Partial<StreamStats> | null {
  const m = line.match(/size=\s*(\d+)kB\s+time=(\d+):(\d+):(\d+\.\d+)\s+bitrate=\s*([\d.]+kbits\/s)\s+speed=\s*([\d.]+)x/);
  if (!m) return null;
  const time = parseInt(m[2]) * 3600 + parseInt(m[3]) * 60 + parseFloat(m[4]);
  return {
    sizeKB: parseInt(m[1]),
    time,
    bitrate: m[5],
    speed: m[6] + 'x',
    updatedAt: Date.now(),
  };
}

class PipelineManager {
  private streams = new Map<string, ChildProcess[]>();
  private streamMeta = new Map<string, StreamInfo>();
  /** streamId → FLV 广播器 */
  private broadcasters = new Map<string, FlvBroadcaster>();
  /** streamId → 实时统计 */
  private stats = new Map<string, StreamStats>();

  /**
   * 启动一条新的水印管线，FLV 输出到 HTTP 长连接。
   */
  async start(streamId: string, flvUrl: string, userId: string, mode: WatermarkMode): Promise<StreamInfo> {
    if (this.streams.has(streamId)) {
      throw new Error(`Stream "${streamId}" 已在运行中`);
    }

    if (!fs.existsSync(KEY_FILE)) {
      throw new Error(`水印密钥文件不存在: ${KEY_FILE}。请先运行 audiowmark gen-key ${KEY_FILE}`);
    }

    // 1. ffmpeg: 拉 FLV 流 → 解封装 → 单声道 44.1kHz WAV → stdout
    const ffmpegIn = spawn(FFMPEG_BIN, [
      '-i', flvUrl,
      '-vn',
      '-ac', '1',
      '-ar', String(SAMPLE_RATE),
      '-f', 'wav',
      'pipe:1',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    // 2. audiowmark: stdin→水印嵌入→stdout
    const hexMsg = encodeUserId(userId, mode);
    const cfg = MODE_CONFIG[mode];
    const awmArgs = [
      'add',
      ...(cfg.shortBits ? ['--short', String(cfg.shortBits)] : []),
      '--format', 'wav-pipe',
      '-', '-',
      hexMsg,
      '--key', KEY_FILE,
    ];
    const audiowmark = spawn(AUDIOWMARK_BIN, awmArgs, { stdio: ['pipe', 'pipe', 'pipe'] });

    // 3. ffmpeg: 水印音频(stdin) + 原视频(FLV源) → 混流 FLV stdout
    const ffmpegOut = spawn(FFMPEG_BIN, [
      '-f', 'wav',
      '-i', 'pipe:0',            // 水印音频 (stdin)
      '-i', flvUrl,              // 原始 FLV（取视频轨）
      '-map', '0:a',             // 音频来自水印
      '-map', '1:v',             // 视频来自原流（passthrough）
      '-c:v', 'copy',            // 视频不编码，直接复制
      '-c:a', 'aac',
      '-b:a', '128k',
      '-f', 'flv',
      'pipe:1',
    ], { stdio: ['pipe', 'pipe', 'pipe'] });

    // 连接管道
    ffmpegIn.stdout.pipe(audiowmark.stdin);
    audiowmark.stdout.pipe(ffmpegOut.stdin);

    // stderr 日志
    const log = (label: string) => (data: Buffer) => {
      const msg = data.toString().trim();
      if (msg) console.log(`[${streamId}:${label}] ${msg}`);
    };
    ffmpegIn.stderr.on('data', log('ffmpeg-in'));
    audiowmark.stderr.on('data', log('audiowmark'));
    ffmpegOut.stderr.on('data', (data: Buffer) => {
      const msg = data.toString().trim();
      if (msg) console.log(`[${streamId}:ffmpeg-out] ${msg}`);
      // 解析进度行，更新实时统计
      const s = parseFfmpegProgress(msg);
      if (s) {
        this.stats.set(streamId, s as StreamStats);
      }
    });

    // 进程退出自动清理
    let exited = false;
    const cleanup = (label: string) => (code: number | null) => {
      if (exited) return;
      exited = true;
      console.log(`[${streamId}] ${label} 退出 (code=${code})`);
      this.stop(streamId);
    };
    ffmpegIn.on('exit', cleanup('ffmpeg-in'));
    audiowmark.on('exit', cleanup('audiowmark'));
    ffmpegOut.on('exit', cleanup('ffmpeg-out'));

    const onError = (label: string) => (err: Error) => {
      console.error(`[${streamId}] ${label} 错误:`, err.message);
      this.stop(streamId);
    };
    ffmpegIn.on('error', onError('ffmpeg-in'));
    audiowmark.on('error', onError('audiowmark'));
    ffmpegOut.on('error', onError('ffmpeg-out'));

    // FLV 广播器：捕获 ffmpegOut.stdout，扇出到浏览器客户端
    const broadcaster = new FlvBroadcaster();
    ffmpegOut.stdout.on('data', (chunk: Buffer) => broadcaster.write(chunk));
    this.broadcasters.set(streamId, broadcaster);

    this.streams.set(streamId, [ffmpegIn, audiowmark, ffmpegOut]);

    const info: StreamInfo = { streamId, flvUrl, userId, mode, startedAt: new Date() };
    this.streamMeta.set(streamId, info);
    console.log(`[${streamId}] 管线已启动 — userId="${userId}" mode=${mode}`);

    // 等 FLV 数据开始流出
    await this.waitForFirstData(streamId, broadcaster);

    return info;
  }

  /** 等待 broadcaster 收到第一块数据，超时 30s */
  private waitForFirstData(streamId: string, bc: FlvBroadcaster): Promise<void> {
    const start = Date.now();
    return new Promise((resolve, reject) => {
      const check = () => {
        if (!this.streams.has(streamId)) {
          return reject(new Error('管线在就绪前已退出，请检查 FLV 源是否可达'));
        }
        if (bc.hasData) {
          console.log(`[${streamId}] FLV 数据就绪 (${((Date.now() - start) / 1000).toFixed(1)}s)`);
          return resolve();
        }
        if (Date.now() - start > 30000) {
          this.stop(streamId);
          return reject(new Error('等待 FLV 数据超时 (30s)'));
        }
        setTimeout(check, 500);
      };
      setTimeout(check, 2000);
    });
  }

  /** 获取流的 FLV 广播器（用于 HTTP-FLV 端点连接客户端） */
  getBroadcaster(streamId: string): FlvBroadcaster | undefined {
    return this.broadcasters.get(streamId);
  }

  /** 获取流的实时统计 */
  getStats(streamId: string): StreamStats | undefined {
    return this.stats.get(streamId);
  }

  /** 停止管线 */
  stop(streamId: string): boolean {
    const procs = this.streams.get(streamId);
    if (!procs) return false;

    console.log(`[${streamId}] 正在停止管线...`);
    for (const proc of procs) {
      try { proc.kill('SIGTERM'); } catch { /* 已退出 */ }
    }
    this.streams.delete(streamId);
    this.streamMeta.delete(streamId);

    const bc = this.broadcasters.get(streamId);
    if (bc) { bc.end(); this.broadcasters.delete(streamId); }
    this.stats.delete(streamId);

    return true;
  }

  list(): StreamInfo[] {
    return Array.from(this.streamMeta.values());
  }

  get(streamId: string): StreamInfo | undefined {
    return this.streamMeta.get(streamId);
  }

  stopAll(): void {
    for (const streamId of this.streams.keys()) {
      this.stop(streamId);
    }
  }
}

export const pipelineManager = new PipelineManager();
