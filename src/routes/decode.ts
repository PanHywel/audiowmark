import { Router, Request, Response } from 'express';
import { spawn } from 'child_process';
import fs from 'fs';
import multer from 'multer';
import { AUDIOWMARK_BIN, KEY_FILE, UPLOAD_DIR, FFMPEG_BIN, SAMPLE_RATE, decodeUserId, WatermarkMode } from '../config';

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const upload = multer({ dest: UPLOAD_DIR });
const router = Router();

/** POST /api/decode — 上传音频文件，解码水印 */
router.post('/', upload.single('audio'), async (req: Request, res: Response) => {
  const file = req.file;
  if (!file) {
    return res.status(400).json({ error: '未收到音频文件，请使用 field name "audio"' });
  }

  const mode: WatermarkMode = req.body.mode === 'full' ? 'full' : 'short';
  console.log(`[decode] 收到文件: ${file.originalname} (${file.size} bytes) mode=${mode}`);

  let wavPath: string | null = null;
  try {
    wavPath = await convertToWav(file.path);
    const result = await decodeAudio(wavPath, mode);
    res.json(result);
  } catch (err: any) {
    console.error('[decode] 解码失败:', err.message);
    res.status(500).json({ error: `解码失败: ${err.message}` });
  } finally {
    try { fs.unlinkSync(file.path); } catch { /* ignore */ }
    if (wavPath) try { fs.unlinkSync(wavPath); } catch { /* ignore */ }
  }
});

function convertToWav(inputPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const wavPath = inputPath + '.wav';
    const proc = spawn(FFMPEG_BIN, [
      '-y', '-i', inputPath, '-vn', '-ac', '1',
      '-ar', String(SAMPLE_RATE), '-f', 'wav', wavPath,
    ]);
    let stderr = '';
    proc.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
    proc.on('error', (err) => reject(err));
    proc.on('exit', (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg 转码失败: ${stderr.slice(-200)}`));
      resolve(wavPath);
    });
  });
}

interface DecodeResult {
  userId: string | null;
  raw: string;
  syncScore?: number;
  errorRate?: number;
}

function decodeAudio(wavPath: string, mode: WatermarkMode): Promise<DecodeResult> {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(KEY_FILE)) {
      return reject(new Error(`密钥文件不存在: ${KEY_FILE}`));
    }

    const args = ['get'];
    if (mode === 'short') args.push('--short', '16');
    args.push(wavPath, '--key', KEY_FILE);

    const proc = spawn(AUDIOWMARK_BIN, args);
    let stdout = '', stderr = '';
    proc.stdout.on('data', (d: Buffer) => { stdout += d.toString(); });
    proc.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
    proc.on('error', (err) => reject(err));

    proc.on('exit', (code) => {
      const raw = stdout.trim();
      console.log(`[decode] audiowmark get 完成 (code=${code})`);
      if (stderr) console.log(`[decode] stderr:`, stderr.trim());

      // 解析 pattern 行: "pattern <time> <hex> <sync> <error> [block-type]"
      // 首行可能有 "key <name>" 前缀
      const lines = raw.split('\n');
      const patternLine = lines.find(line =>
        /pattern\s+\S+\s+[0-9a-fA-F]+/.test(line)
      );

      if (patternLine) {
        const parts = patternLine.trim().split(/\s+/);
        const pIdx = parts.indexOf('pattern');
        const hex = pIdx >= 0 ? parts[pIdx + 2] : parts[2];
        const syncScore = parseFloat(parts[pIdx >= 0 ? pIdx + 3 : 3]);
        const errorRate = parseFloat(parts[pIdx >= 0 ? pIdx + 4 : 4]);
        const userId = decodeUserId(hex, mode);
        console.log(`[decode] userId="${userId}" hex=${hex} sync=${syncScore} error=${errorRate}`);
        resolve({ userId, raw, syncScore, errorRate });
      } else {
        console.log('[decode] 未检测到水印');
        resolve({ userId: null, raw });
      }
    });
  });
}

export default router;
