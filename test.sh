#!/usr/bin/env bash
#
# test.sh — 直播音频取证水印 Demo 端到端验证脚本
#
# 用法:
#   ./test.sh <FLV_STREAM_URL> [USER_ID]
#
# 测试流程:
#   1. 启动一条水印管线
#   2. 等待 10 秒让水印积累
#   3. 用 ffmpeg 抓取 10 秒 HLS 流
#   4. 用 audiowmark get 解码水印
#   5. 验证解码出的 userId 与输入一致
#   6. 清理
#
# 前置条件:
#   - 服务已启动 (http://localhost:3000)
#   - audiowmark / ffmpeg 可用
#   - keys/watermark.key 已生成

set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:3000}"
FLV_URL="${1:-}"
USER_ID="${2:-test-user-001}"
KEY_FILE="${KEY_FILE:-keys/watermark.key}"
TEMP_DIR=$(mktemp -d)

cleanup() {
  echo "🧹 清理..."
  rm -rf "$TEMP_DIR"
  if [ -n "${STREAM_ID:-}" ]; then
    curl -s -X DELETE "$BASE_URL/api/streams/$STREAM_ID" > /dev/null || true
  fi
}
trap cleanup EXIT

# ── 检查前置条件 ─────────────────────────────────────
echo "═══════════════════════════════════════════"
echo "  直播音频取证水印 — 端到端测试"
echo "═══════════════════════════════════════════"

if [ -z "$FLV_URL" ]; then
  echo "用法: $0 <FLV_STREAM_URL> [USER_ID]"
  echo ""
  echo "示例:"
  echo "  $0 rtmp://example.com/live/stream1"
  echo "  $0 https://example.com/live/stream.flv user-42"
  exit 1
fi

echo ""
echo "📋 测试参数"
echo "  FLV 源:   $FLV_URL"
echo "  User ID:  $USER_ID"
echo "  服务地址: $BASE_URL"
echo ""

# 健康检查
echo "🔍 检查服务状态..."
if ! curl -sf "$BASE_URL/api/health" > /dev/null 2>&1; then
  echo "❌ 服务未运行: $BASE_URL"
  exit 1
fi
echo "✅ 服务正常运行"

# ── 步骤 1: 启动管线 ──────────────────────────────────
echo ""
echo "📡 步骤 1: 启动水印管线..."
RESP=$(curl -sf -X POST "$BASE_URL/api/streams" \
  -H "Content-Type: application/json" \
  -d "{\"url\":\"$FLV_URL\",\"userId\":\"$USER_ID\"}")

STREAM_ID=$(echo "$RESP" | grep -o '"streamId":"[^"]*"' | cut -d'"' -f4)
HLS_URL=$(echo "$RESP" | grep -o '"hlsUrl":"[^"]*"' | cut -d'"' -f4)

echo "  streamId: $STREAM_ID"
echo "  hlsUrl:   $HLS_URL"

# ── 步骤 2: 等待水印积累 ──────────────────────────────
echo ""
echo "⏳ 步骤 2: 等待 12 秒让水印积累（需要约 6.5 秒）..."
sleep 12
echo "✅ 等待完成"

# ── 步骤 3: 抓取 HLS 流 ───────────────────────────────
echo ""
echo "🎤 步骤 3: 抓取 HLS 流（10 秒）..."
AUDIO_FILE="$TEMP_DIR/captured.wav"

ffmpeg -y \
  -i "$BASE_URL$HLS_URL" \
  -t 10 \
  -vn \
  -ac 1 \
  -ar 44100 \
  "$AUDIO_FILE" \
  2>/dev/null || {
    echo "❌ ffmpeg 抓取失败。HLS 流可能尚未就绪。"
    exit 1
  }

if [ ! -f "$AUDIO_FILE" ] || [ ! -s "$AUDIO_FILE" ]; then
  echo "❌ 抓取的音频文件为空"
  exit 1
fi
echo "✅ 已抓取音频: $(du -h "$AUDIO_FILE" | cut -f1)"

# ── 步骤 4: 解码水印 ──────────────────────────────────
echo ""
echo "🔍 步骤 4: 解码水印..."

DECODED=$(audiowmark get "$AUDIO_FILE" --key "$KEY_FILE" 2>/dev/null || true)
DECODED=$(echo "$DECODED" | tr -d '\n\r' | xargs)

echo "  原始输出: \"$DECODED\""
echo "  期望值:   \"$USER_ID\""

# ── 步骤 5: 验证结果 ──────────────────────────────────
echo ""
echo "═══════════════════════════════════════════"

if echo "$DECODED" | grep -qF "$USER_ID"; then
  echo "  ✅ 测试通过！水印解码成功"
  echo "  User ID \"$USER_ID\" 与原始一致"
else
  echo "  ❌ 测试失败！"
  echo "  期望: \"$USER_ID\""
  echo "  实际: \"$DECODED\""
  exit 1
fi

echo "═══════════════════════════════════════════"
