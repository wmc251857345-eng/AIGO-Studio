'use strict';
const {createCanvas,loadImage}=require('@napi-rs/canvas');
const {createHash}=require('node:crypto');
const BOUND=43275, MAX_Q=91, MIN_Q=28, CACHE_LIMIT=160;
function padding(j){
 if(!Buffer.isBuffer(j)||j.length<8||j[0]!==255||j[1]!==216||j[j.length-2]!==255||j[j.length-1]!==217)throw Error('invalid 725×360 JPEG');
 const n=BOUND-j.length;
 if(n===0)return j;
 if(n<4||n>65537)throw Error('JPEG is outside fixed profile');
 const b=Buffer.alloc(n); b[0]=255;b[1]=254;b.writeUInt16BE(n-2,2);
 let at=2;
 if(j[2]===255&&j[3]>=0xe0&&j[3]<=0xef){
  const after=4+j.readUInt16BE(4);if(after<j.length-2)at=after;
 }
 return Buffer.concat([j.subarray(0,at),b,j.subarray(at)]);
}
class FixedFrame {
 constructor(){this.cache=new Map();this.bestQ=null;this.last=null;}
 async prepare(j){
  if(!Buffer.isBuffer(j))throw TypeError('expected JPEG Buffer');
  if(j.length===BOUND||j.length<=BOUND-4){
   if(j.length!==BOUND||!this.last||this.last.wireJPEGBytes!==BOUND){
    this.last={srcBytes:j.length,jpegBytes:j.length,wireJPEGBytes:BOUND,quality:null,cache:false};
   }
   return padding(j);
  }
  const key=createHash('sha256').update(j).digest('base64');
  if(this.cache.has(key)){
   const result=this.cache.get(key);this.cache.delete(key);this.cache.set(key,result);
   this.last={...result.stats,cache:true};return result.frame;
  }
  const source=await loadImage(j);
  if(source.width!==725||source.height!==360)throw Error('display image is not 725×360');
  const g=createCanvas(725,360);
  g.getContext('2d').drawImage(source,0,0);
  let hi=MAX_Q,lo=MIN_Q,best=null,bestQuality=null,tried=new Set();
  let q=Math.max(lo,Math.min(hi,this.bestQ??Math.round(88-72*(j.length-BOUND)/j.length)));
  for(let i=0;i<5;i++){
   if(q<lo||q>hi||tried.has(q))break;
   const b=await g.encode('jpeg',q);
   tried.add(q);
   if(b.length>BOUND-4){hi=q-1;}
   else {
    lo=q+1;best=b;bestQuality=q;
    if(b.length>=0.94*BOUND||q===MAX_Q)break;
   }
   if(hi<lo)break;
   if(!best&&i===3) q=lo;
   else if(i===0&&b.length>BOUND-4)q=Math.max(lo,hi-Math.max(0,Math.floor(43*(b.length-BOUND)/b.length)));
   else if(i===0&&best)q=Math.min(hi,lo+Math.max(0,Math.floor(40*(BOUND-b.length)/BOUND)));
   else q=Math.floor((lo+hi)/2);
  }
  if(!best)throw Error('could not fit JPEG in known 44×1024B protocol');
  const frame=padding(best);
  const stats={srcBytes:j.length,jpegBytes:best.length,wireJPEGBytes:frame.length,quality:bestQuality,attempts:tried.size,cache:false};
  this.bestQ=bestQuality;this.last=stats;
  this.cache.set(key,{frame,stats});
  if(this.cache.size>CACHE_LIMIT)this.cache.delete(this.cache.keys().next().value);
  return frame;
 }
}
module.exports={FixedFrame,padding,BOUND};
