'use strict';
const REPORT=1025, WIRE=1024, HEADER=24, CHUNK=1000, PROVEN_COUNT=44;
const ZERO=Buffer.alloc(12);
function controlReport(packet){
  if(!Buffer.isBuffer(packet)||packet[0]!==0||packet[1]!==0x5a||packet.length>REPORT||
    !/^POST (conn|power|realtimeDisplay) 1\r\n/.test(packet.subarray(4,35).toString('ascii')))
    throw Error('unsupported display handshake report');
  const report=Buffer.alloc(REPORT); packet.copy(report); return report;
}
function encodeJPEG(jpeg,mode='capture-44'){
  if(!Buffer.isBuffer(jpeg)||jpeg.length<4||jpeg[0]!==255||jpeg[1]!==216||
    jpeg[jpeg.length-2]!==255||jpeg[jpeg.length-1]!==217) throw Error('expected one complete JPEG');
  const n=Math.ceil(jpeg.length/CHUNK);
  if(n>128 || n<1 || (mode==='capture-44'&&(n!==PROVEN_COUNT||jpeg.length!==43275)) ||
    !['capture-44','offline-variable'].includes(mode)) throw Error('frame size outside established report profile');
  const reports=[];
  for(let seq=0;seq<n;seq++){
    const chunk=jpeg.subarray(seq*CHUNK,(seq+1)*CHUNK);
    const r=Buffer.alloc(REPORT);
    // Byte 0 is WINDOWS report ID only; these fields start at USB wire byte 0.
    r[1]=0x5c; r.writeUInt16BE(chunk.length+21,2); r[4]=0x79;
    r.writeUInt16BE(n,5); r.writeUInt16BE(seq,7); r.writeUInt32LE(1,9);
    chunk.copy(r,HEADER+1); reports.push(r);
  }
  return reports;
}
function recoverJPEG(reports){
  if(!Array.isArray(reports)||!reports.length||reports.length>128) throw Error('invalid report count');
  const chunks=reports.map((w,i)=>{
    if(!Buffer.isBuffer(w)||w.length!==WIRE||w[0]!==0x5c||w[3]!==0x79||
      w.readUInt16BE(4)!==reports.length||w.readUInt16BE(6)!==i||
      w.readUInt32LE(8)!==1||!w.subarray(12,24).equals(ZERO)) throw Error('TLV shape');
    const n=w.readUInt16BE(1)-21;
    if(n<1||n>CHUNK||(i+1<reports.length&&n!==CHUNK)||w.subarray(HEADER+n).some(x=>x!==0))throw Error('TLV payload size/padding');
    return w.subarray(HEADER,HEADER+n);
  });
  const b=Buffer.concat(chunks);
  if(b[0]!==255||b[1]!==216||b[b.length-2]!==255||b[b.length-1]!==217)throw Error('invalid JPEG markers');
  return b;
}
// USBPcap linktype 249, including full OUT requests and IN completions. Objects
// only populate after this caller has selected an exact local hub and device address.
function packets(b,targets){
  if(b.length<24||![0xa1b2c3d4,0xa1b23c4d].includes(b.readUInt32LE(0))||b.readUInt32LE(20)!==249)throw Error('unsupported pcap');
  const out=[];
  for(let p=24;p<b.length;){
    if(p+16>b.length)break; // abrupt recorder termination may leave a partial final record
    const n=b.readUInt32LE(p+8), q=p+16;
    if(n<27)throw Error('bad pcap record');
    if(q+n>b.length)break;
    const h=b.readUInt16LE(q),dl=b.readUInt32LE(q+23);
    if(h<27||h>n||dl>n-h)throw Error('bad USBPcap header');
    const bus=b.readUInt16LE(q+17),dev=b.readUInt16LE(q+19);
    if(targets.some(t=>t.bus===bus&&t.dev===dev)&&b[q+22]===1&&dl===WIRE){
      const ep=b[q+21],info=b[q+16];
      if((ep===1&&!(info&1))||(ep===0x81&&(info&1)))out.push({bus,dev,ep,payload:b.subarray(q+h,q+h+dl)});
    }
    p=q+n;
  }
  return out;
}
function groups(p){
  const by=new Map(),out=[];
  for(const r of p){
    if(r.ep!==1||r.payload[0]!==0x5c)continue;
    const key=r.bus+':'+r.dev, seq=r.payload.readUInt16BE(6), n=r.payload.readUInt16BE(4);
    if(seq===0)by.set(key,[]);
    const g=by.get(key);
    if(!g||seq!==g.length||n<1||n>128){by.delete(key);continue;}
    g.push(r.payload);
    if(g.length===n){out.push({bus:r.bus,dev:r.dev,wires:g,jpeg:recoverJPEG(g)});by.delete(key);}
  }
  return out;
}
module.exports={controlReport,encodeJPEG,recoverJPEG,groups,packets,REPORT,PROVEN_COUNT};
