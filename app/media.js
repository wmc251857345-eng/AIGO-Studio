'use strict';
const fs = require('node:fs/promises'),
  path = require('node:path');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const { loadImage, createCanvas } = require('@napi-rs/canvas');
async function normalizeImage(src) {
  const input = Buffer.from(src.split(',')[1], 'base64');
  if (!['ffd8ff', '89504e', '524946'].includes(input.subarray(0, 3).toString('hex')))
    throw Error('图片格式不支持');
  const img = await loadImage(input);
  const c = createCanvas(1450, 360),
    k = Math.max(1450 / img.width, 360 / img.height);
  c.getContext('2d').drawImage(
    img,
    (1450 - img.width * k) / 2,
    (360 - img.height * k) / 2,
    img.width * k,
    img.height * k,
  );
  return 'data:image/jpeg;base64,' + (await c.encode('jpeg', 94)).toString('base64');
}
async function transcode(buf, dir, bin, single=false) {
  const temp = await fs.mkdtemp(path.join(dir, 'import-'));
  const source = path.join(temp, 'source');
  try {
    await fs.writeFile(source, buf);
    await exec(
      bin,
      [
        '-nostdin',
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-format_whitelist',
        'mov,matroska,webm,avi,mpeg,mpegts,flv',
        '-i',
        source,
        '-an',
        '-sn',
        '-t',
        '30',
        '-vf',
        single?'fps=12,split=2[bg][fg];[bg]scale=362:180:force_original_aspect_ratio=increase,crop=362:180,boxblur=12:2,eq=brightness=-0.20,scale=726:360[b];[fg]scale=726:360:force_original_aspect_ratio=decrease:force_divisible_by=2[f];[b][f]overlay=(W-w)/2:(H-h)/2,format=yuvj444p,crop=725:360:0:0:exact=1':'fps=2,scale=1450:360:force_original_aspect_ratio=increase,crop=1450:360',
        '-frames:v',
        single?'360':'60',
        '-q:v',
        '3',
        path.join(temp, '%03d.jpg'),
      ],
      { windowsHide: true, timeout: 60000 },
    );
    await fs.unlink(source);
    const files = (await fs.readdir(temp)).filter((n) => /^\d{3}\.jpg$/.test(n)).sort();
    if (!files.length) throw Error('没有可用帧');
    return files.map((n) => path.join(temp, n));
  } catch (e) {
    await fs.rm(temp, { recursive: true, force: true });
    throw Error('视频导入失败，请检查 FFmpeg 或改用 MP4、WebM。' + e.message.slice(0, 110));
  }
}
module.exports = { normalizeImage, transcode };
