'use strict'
const {createCanvas,loadImage}=require('@napi-rs/canvas')
const fs=require('node:fs'),path=require('node:path')
const base=path.join(__dirname,'themes')
const choices=[['neon','赛博漫游'],['space','星际纪元：镜像'],['sea','潜入蔚蓝：分屏'],['forest','月光林地：古殿'],['rush','陨石带穿行']].map(([id,name])=>{
 const dir=path.join(base,name,'s1')
 return {id,name,files:fs.existsSync(dir)?fs.readdirSync(dir).filter(f=>/^\d+\.jpg$/.test(f)).sort().map(f=>path.join(dir,f)):[]}
}).filter(s=>s.files.length)
choices.push({id:'aurora',name:'极光延时',files:Array.from({length:20},(_,i)=>path.join(__dirname,'assets','polar'+String(i+1).padStart(2,'0')+'.jpg'))})
const clips=choices.map(({id,name})=>({id,name}))
const pad=n=>String(n).padStart(2,'0')
const num=n=>Number.isFinite(n)?Math.round(n):'—'
let art
function level(s,date){return s.brightness/100*(s.night&&(date.getHours()>=22||date.getHours()<7)?.46:1)}
function shade(c,k){
 if(k<1){c.fillStyle='rgba(0,0,0,'+(1-k)+')';c.fillRect(0,0,725,360)}
}
async function right(s,w,m,now){
 const canvas=createCanvas(725,360),c=canvas.getContext('2d')
 const d=new Date(now),white='#f7f7ff',soft='#c8cde8',cyan='#5ff4fb',pink='#ff87cd'
 const text=(str,x,y,size,color=white,weight=600,align='left',max=700,font='Space')=>{
  c.font=weight+' '+size+'px "'+font+'","Microsoft YaHei"';c.textAlign=align;c.textBaseline='middle';c.fillStyle=color;c.fillText(String(str),x,y,max)
 }
 function line(x,y,X,Y,color,width=1){
  c.strokeStyle=color;c.lineWidth=width;c.beginPath();c.moveTo(x,y);c.lineTo(X,Y);c.stroke()
 }
 function rect(x,y,W,H,color,r=0){c.fillStyle=color;c.beginPath();c.roundRect(x,y,W,H,r);c.fill()}
 art??=loadImage(path.join(__dirname,'assets','city.png'))
 c.drawImage(await art,-240,0,1450,360)
 const veil=c.createLinearGradient(0,0,0,360)
 for(const [p,a] of [[0,.66],[.26,.53],[.41,.85],[.76,.91],[1,.96]])veil.addColorStop(p,'rgba(7,9,30,'+a+')')
 rect(0,0,725,360,veil)
 const time=pad(d.getHours())+':'+pad(d.getMinutes())
 text(time,22,63,84,white,600,'left',208)
 const monday=new Date(d);monday.setDate(d.getDate()-(d.getDay()+6)%7)
 text((d.getMonth()+1)+' 月  '+d.getDate()+' 日    星期'+'日一二三四五六'[d.getDay()],262,34,21,white,600,'left',233,'Microsoft YaHei')
 for(let i=0;i<7;i++){
  const day=new Date(monday);day.setDate(day.getDate()+i)
  const x=274+34*i,active=day.toDateString()===d.toDateString()
  if(active)rect(x-16,61,32,34,cyan,10)
  text(pad(day.getDate()),x,78,19,active?'#081830':i>4?'#ffaddc':soft,active?700:500,'center')
 }
 const rain=/雨/.test(w.condition),snow=/雪/.test(w.condition)
 if(Number.isFinite(w.temp)){
  c.save();c.translate(555,43);c.lineCap='round';c.lineJoin='round'
  if(w.condition==='晴'){
   c.strokeStyle=cyan;c.lineWidth=3;c.beginPath();c.arc(0,0,12,0,Math.PI*2);c.stroke()
   for(let i=0;i<8;i++){line(0,-18,0,-23,cyan,3);c.rotate(Math.PI/4)}
  }else{
   c.beginPath();c.moveTo(-16,7);c.bezierCurveTo(-30,6,-29,-12,-16,-13);c.bezierCurveTo(-9,-33,15,-26,16,-10);c.bezierCurveTo(32,-9,29,7,16,7);c.closePath();c.strokeStyle=cyan;c.lineWidth=3;c.stroke()
   if(rain||snow)for(let i=-11;i<=11;i+=11)line(i,13,i-(rain?4:0),rain?20:15,cyan,3)
  }
  c.restore()
 }
 text(num(w.temp)+'°',700,42,49,white,600,'right',107)
 text([w.city,w.temp==null?'待更新':w.condition,w.temp!=null&&w.stale?'缓存':''].filter(Boolean).join('  '),701,89,22,white,600,'right',194,'Microsoft YaHei')
 line(24,118,701,118,'#ffffff44')
 line(362,139,362,334,'#ffffff2b')
 const shortCpu=(m.cpuName||'').match(/\d{4,5}[A-Z0-9]*/i)?.[0] || ''
 const shortGpu=(m.gpuName||'').replace(/NVIDIA |GeForce /gi,'')
 for(const [i,key,name,tone] of [[0,'cpu',shortCpu,cyan],[1,'gpu',shortGpu,pink]]){
  const X=i?386:24,R=i?701:337
  text(key.toUpperCase(),X,151,29,tone,700)
  text(name,R,151,22,soft,600,'right',217)
  const n=m[key],value=String(num(n))
  text(value+'%',X-2,207,61,white,600,'left',149)
  const points=(m.history||[]).slice(-40).map(v=>v[key])
  const x0=X+158
  const width=R-x0
  for(let j=0;j<=2;j++)line(x0,187+j*22,R,187+j*22,'#d2d5fc30')
  for(let j=0;j<points.length;j++){
   if(!Number.isFinite(points[j]))continue
   const x=R-(points.length-1-j)*width/39,y=231-points[j]*.44
   line(x,y,x,232,tone+'2b',3.5)
   if(Number.isFinite(points[j-1]))line(x-width/39,231-points[j-1]*.44,x,y,tone,2.2)
   if(j===points.length-1)rect(x-3,y-3,6,6,tone,3)
  }
  if(i){
   text('显卡温度  '+num(m.gpuTemp)+'°C',X,264,21,soft,500,'left',169)
   text(num(m.gpuPower)+' W',R,264,23,white,600,'right',118)
  }else{
   text('内存占用',X,264,21,soft,500)
   text(num(m.ram)+'%',R,264,24,white,600,'right')
  }
  const used=i?m.vramUsed:m.ramUsed,total=i?m.vramTotal:m.ramTotal
  text(i?'VRAM':'RAM',X,302,21,tone,700)
  text(Number.isFinite(used)&&total>0?(used/1024).toFixed(1)+' / '+(total/1024).toFixed(1)+' GB':'—',R,302,23,white,600,'right',213)
  rect(X,326,R-X,8,'#ffffff24',4)
  if(total>0&&used>0)rect(X,326,(R-X)*Math.min(1,used/total),8,tone,4)
 }
 shade(c,level(s,d))
 return canvas
}
function source(s,uploads){
 if(s.clip==='upload'&&uploads?.length)return uploads
 return (choices.find(t=>t.id===s.clip)||choices[0]).files
}
async function leftFrame(file,s,now){
 const img=await loadImage(file),left=createCanvas(725,360),c=left.getContext('2d')
 const k=Math.max(725/img.width,360/img.height)
 c.drawImage(img,(725-img.width*k)/2,(360-img.height*k)/2,img.width*k,img.height*k)
 shade(c,level(s,new Date(now)))
 return left
}
async function pair(s,w,m,now,uploads){
 const files=source(s,uploads),file=files[s.animation?Math.floor(now/100)%files.length:0]
 const canvas=createCanvas(1450,360),c=canvas.getContext('2d')
 c.drawImage(await leftFrame(file,s,now),0,0)
 c.drawImage(await right(s,w,m,now),725,0)
 return canvas
}
module.exports={pair,right,clips,source,leftFrame,level}
