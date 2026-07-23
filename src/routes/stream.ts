import { Router, Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pipelineManager } from '../pipeline';
import { WatermarkMode } from '../config';

const router = Router();

/** POST /api/streams — 启动新管线 */
router.post('/', async (req: Request, res: Response) => {
  try {
    const { url, userId, mode } = req.body;

    if (!url || typeof url !== 'string') {
      return res.status(400).json({ error: '缺少必填参数: url (FLV 流地址)' });
    }
    if (!userId || typeof userId !== 'string') {
      return res.status(400).json({ error: '缺少必填参数: userId (水印标识)' });
    }
    const wmMode: WatermarkMode = (mode === 'full') ? 'full' : 'short';

    const streamId = uuidv4();
    const t0 = Date.now();
    const info = await pipelineManager.start(streamId, url, userId, wmMode);
    const latency = ((Date.now() - t0) / 1000).toFixed(1);

    res.status(201).json({
      streamId: info.streamId,
      userId: info.userId,
      mode: info.mode,
      flvUrl: `/live/${streamId}`,
      startedAt: info.startedAt.toISOString(),
      startupLatency: `${latency}s`,
    });
  } catch (err: any) {
    console.error('启动流失败:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/** DELETE /api/streams/:id — 停止管线 */
router.delete('/:id', (req: Request, res: Response) => {
  const { id } = req.params;
  const ok = pipelineManager.stop(id);
  if (!ok) {
    return res.status(404).json({ error: `流 "${id}" 不存在` });
  }
  res.json({ success: true, streamId: id });
});

/** GET /api/streams — 列出所有活跃流 */
router.get('/', (_req: Request, res: Response) => {
  const streams = pipelineManager.list();
  res.json({ streams });
});

/** GET /api/streams/:id — 获取流详情（含实时统计） */
router.get('/:id', (req: Request, res: Response) => {
  const { id } = req.params;
  const info = pipelineManager.get(id);
  if (!info) return res.status(404).json({ error: `流 "${id}" 不存在` });
  const stats = pipelineManager.getStats(id);
  res.json({ ...info, stats: stats || null });
});

export default router;
