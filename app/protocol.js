'use strict';
// HID 协议包：纯函数，无外部依赖，可做字节级黄金测试。
// 实测格式：00 5A <len_hi> <len_lo> <payload> <cksum> 5A
// cksum = sum(body[2..]) & 0xFF，len = total - 1
const HEAD = 0x00,
  MAGIC = 0x5a;

function packet(s) {
  if (typeof s !== 'string') throw new TypeError('packet payload must be a string');
  const p = Buffer.from(s, 'latin1');
  const total = 4 + p.length + 2;
  const body = Buffer.concat([
    Buffer.from([HEAD, MAGIC, ((total - 1) >> 8) & 0xff, (total - 1) & 0xff]),
    p,
  ]);
  const ck = body.slice(2).reduce((x, c) => (x + c) & 0xff, 0);
  return Buffer.concat([body, Buffer.from([ck, MAGIC])]);
}

function handshake(n, now) {
  const t = now === undefined ? Date.now() : now;
  return {
    conn: packet(`POST conn 1\r\nSeqNumber=${n}\r\nDate=${t}\r\n\r\n`),
    power: packet(
      `POST power 1\r\nSeqNumber=${n + 1}\r\nDate=${t}\r\nContentType=json\r\nContentLength=18\r\n\r\n{"event":"resume"}`,
    ),
    realtime: packet(
      `POST realtimeDisplay 1\r\nSeqNumber=${n + 2}\r\nDate=${t}\r\nContentType=json\r\nContentLength=15\r\n\r\n{"enable":true}`,
    ),
  };
}

// 厂商 addon 的 writeBufferFile 只接受真 Buffer，传错会触发 V8 原生断言直接杀进程。
// 整个工程唯一允许调用它的地方必须经此校验，把不可捕获崩溃转成可捕获异常。
function assertFrameBuffer(buf, label) {
  if (!Buffer.isBuffer(buf)) {
    throw new TypeError(
      `${label || 'frame'}: writeBufferFile requires a real Buffer, got ${Object.prototype.toString.call(buf)}`,
    );
  }
  if (buf.length === 0) throw new Error(`${label || 'frame'}: empty frame buffer`);
  return buf;
}

module.exports = { HEAD, MAGIC, packet, handshake, assertFrameBuffer };
