#!/usr/bin/env node
/**
 * Download and verify PP-OCRv4 mobile ONNX models + dictionary into
 * `modules/expo-paddle-ocr/android/src/main/assets/paddleocr/`.
 *
 * Hooked into `eas-build-pre-install` so EAS cloud builds always bundle the
 * models without bloating Git history with ~16 MB of binary weights.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const TARGET_DIR = path.resolve(
  __dirname,
  '..',
  'modules',
  'expo-paddle-ocr',
  'android',
  'src',
  'main',
  'assets',
  'paddleocr',
);

const ASSETS = [
  {
    fileName: 'det.onnx',
    minBytes: 1_000_000,
    sha256: 'd2a7720d45a54257208b1e13e36a8479894cb74155a5efe29462512d42f49da9',
    urls: [
      'https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_det_infer.onnx',
      'https://hf-mirror.com/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_det_infer.onnx',
    ],
  },
  {
    fileName: 'rec.onnx',
    minBytes: 3_000_000,
    sha256: '48fc40f24f6d2a207a2b1091d3437eb3cc3eb6b676dc3ef9c37384005483683b',
    urls: [
      'https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_rec_infer.onnx',
      'https://hf-mirror.com/SWHL/RapidOCR/resolve/main/PP-OCRv4/ch_PP-OCRv4_rec_infer.onnx',
    ],
  },
  {
    fileName: 'ppocr_keys_v1.txt',
    minBytes: 10_000,
    sha256: '28b2362ad4ab2dc38769aa72feb535e3a9ddb3fd2a7585a05920e6393b1dc7f7',
    urls: [
      'https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/release/2.7/ppocr/utils/ppocr_keys_v1.txt',
      'https://huggingface.co/SWHL/RapidOCR/resolve/main/PP-OCRv4/ppocr_keys_v1.txt',
      'https://hf-mirror.com/SWHL/RapidOCR/resolve/main/PP-OCRv4/ppocr_keys_v1.txt',
    ],
  },
];

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

async function downloadWithFallback(asset, destPath) {
  let lastErr;
  for (const url of asset.urls) {
    try {
      console.log(`[ocr-models] downloading ${asset.fileName} from ${url}`);
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength < asset.minBytes) {
        throw new Error(`unexpectedly small payload (${buf.byteLength} bytes)`);
      }
      const tmpPath = `${destPath}.tmp`;
      fs.writeFileSync(tmpPath, buf);
      const actualHash = sha256File(tmpPath);
      if (asset.sha256 && actualHash !== asset.sha256) {
        fs.unlinkSync(tmpPath);
        throw new Error(`SHA256 mismatch: expected ${asset.sha256}, got ${actualHash}`);
      }
      fs.renameSync(tmpPath, destPath);
      console.log(`[ocr-models] saved ${asset.fileName} (${(buf.byteLength / 1024 / 1024).toFixed(2)} MB, sha256=${actualHash})`);
      return;
    } catch (err) {
      lastErr = err;
      console.warn(`[ocr-models] mirror failed (${url}): ${err.message}`);
    }
  }
  throw new Error(`Failed to download ${asset.fileName}: ${lastErr ? lastErr.message : 'unknown error'}`);
}

async function main() {
  fs.mkdirSync(TARGET_DIR, { recursive: true });
  for (const asset of ASSETS) {
    const destPath = path.join(TARGET_DIR, asset.fileName);
    if (fs.existsSync(destPath)) {
      const size = fs.statSync(destPath).size;
      const hash = sha256File(destPath);
      if (size >= asset.minBytes && (!asset.sha256 || hash === asset.sha256)) {
        console.log(`[ocr-models] verified existing ${asset.fileName} (${size} bytes, sha256=${hash})`);
        continue;
      }
      console.warn(`[ocr-models] existing ${asset.fileName} invalid, re-downloading...`);
    }
    await downloadWithFallback(asset, destPath);
  }
}

main().catch((err) => {
  console.error('[ocr-models] error:', err);
  process.exit(1);
});
