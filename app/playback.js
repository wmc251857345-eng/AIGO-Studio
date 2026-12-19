'use strict'
const fs=require('node:fs/promises')
const path=require('node:path')
const {source,leftFrame,level}=require('./duet')
class Playback{
 constructor(){this.cache=new Map();this.epoch=0}
 async get(s,files,now){
  const frames=source(s,files)
  const rate=s.clip==='upload'?12:s.clip==='aurora'?4:20
  if(this.files!==frames){this.files=frames;this.epoch=now;this.cache.clear()}
  const i=s.animation?Math.floor(Math.max(0,now-this.epoch)*rate/1000)%frames.length:0
  const file=frames[i],brightness=level(s,new Date(now))
  const key=brightness+'|'+file
  if(!this.cache.has(key)){
   let buf
   if(brightness===1&&s.clip!=='aurora'&&!file.includes('polar')){
    buf=await fs.readFile(file)
    if(buf[0]!==255||buf[1]!==216||buf.length<256||buf.length>1024*1024)throw Error('视频帧损坏')
   }else buf=await (await leftFrame(file,s,now)).encode('jpeg',88)
   if(this.cache.size>=120)this.cache.delete(this.cache.keys().next().value)
   this.cache.set(key,buf)
  }
  return this.cache.get(key)
 }
}
async function readClip(dir){
 try{
 const names=JSON.parse(await fs.readFile(path.join(dir,'left.json'),'utf8'))
 if(!Array.isArray(names)||!names.length||names.length>360||names.some(v=>!/^import-[\w-]+[\\/]\d{3}\.jpg$/.test(v)))return []
 const files=names.map(f=>path.join(dir,f))
 await Promise.all(files.map(f=>fs.access(f)))
 return files
 }catch(e){if(e.code!=='ENOENT')throw e;return []}
}
module.exports={Playback,readClip}
