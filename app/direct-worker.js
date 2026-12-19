'use strict';

const {spawn}=require('node:child_process'), readline=require('node:readline'), path=require('node:path');
const {randomInt}=require('node:crypto');
const {handshake}=require('./protocol');
const {parseAck}=require('./direct-ack');
const {controlReport,encodeJPEG}=require('./direct-codec');
class DirectWorker {
  constructor({directExe,reportMode='capture-44',spawnProcess=spawn}={}){
    this.exe=directExe||path.join(__dirname,'DirectHid.exe');
    this.reportMode=reportMode;this.spawnProcess=spawnProcess;
    this.pending=null;this.dead=false;this.child=null;this.inflight=false;this.acks=[];this.exited=false;this.done=Promise.resolve();
  }
  wait(expected,bytes,ms) {
    if(this.dead||this.pending) return Promise.reject(Error('direct HID worker unavailable or busy'));
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>this.fail(Error('direct HID worker timeout: '+expected)),ms);
      this.pending={expected,resolve,reject,timer};
      if(bytes) this.child.stdin.write(bytes,e=>{if(e)this.fail(e);});
    });
  }
  onLine(line){
    const p=this.pending;
    if(!p||line.startsWith('ERROR ')||p.expected.test(line)===false){
      this.fail(Error(line.startsWith('ERROR ')?line:'unexpected HID helper response'));return;
    }
    this.pending=null;clearTimeout(p.timer);p.resolve(line);
  }
  fail(e){
    const p=this.pending;
    if(p){clearTimeout(p.timer);this.pending=null;p.reject(e);}
    this.kill();
  }
  kill(){
    if(this.dead)return;
    this.dead=true;
    if(this.pending){const p=this.pending;this.pending=null;clearTimeout(p.timer);p.reject(Error('direct HID canceled'));}
    this.child?.stdin.destroy();
    try{this.child?.kill();}catch{}
  }
  async close(){
    if(this.dead||!this.child)return;
    try{await this.wait(/^BYE$/,Buffer.from([3]),750);}
    finally{this.kill();}
  }
  async request(op,payload={}){
    if(this.dead||this.inflight)throw Error('direct HID worker unavailable or busy');
    this.inflight=true;
    try{
      if(op==='init')return await this.init(payload);
      if(op==='enumerate')return {present:!!this.child&&!this.exited};
      if(op==='submit'){const reports=encodeJPEG(payload.buffer,this.reportMode);await this.write(reports);return {written:true,reports:reports.length};}
      throw Error('unknown direct HID operation');
    }catch(e){this.kill();throw e;}
    finally{this.inflight=false;}
  }
  async init(p){
    const serial=p.screen?.serial;
    if(this.child||p.vendorId!==7531||p.productId!==352||
      !/^\\\\\?\\hid#vid_1d6b&pid_0160#/i.test(p.devicePath||'')||
      typeof serial!=='string'||!/^[\x21-\x7e]{1,128}$/.test(serial))
      throw Error('invalid configured display identity for Direct HID');
    const child=this.child=this.spawnProcess(this.exe,['--pipe',p.devicePath,serial],{
      stdio:['pipe','pipe','ignore'],windowsHide:true,cwd:__dirname,
      env:{...process.env,ELECTRON_RUN_AS_NODE:undefined,ELECTRON_NO_ATTACH_CONSOLE:undefined}
    });
    this.done=new Promise(r=>{child.once('error',r);child.once('close',r);});
    child.on('error',e=>this.fail(e));
    child.on('exit',(code)=>{this.exited=true;this.fail(Error('direct HID helper exited: '+code));});
    child.stdin.on('error',e=>this.fail(e));
    readline.createInterface({input:child.stdout,terminal:false}).on('line',l=>this.onLine(l));
    await this.wait(/^CAPS FF00 0001 IN=1025 OUT=1025 FEATURE=0 ID=0$/,null,1600);
    const seq=randomInt(2000,9000), packets=handshake(seq);
    for(const [i,key] of ['conn','power','realtime'].entries()){
      await this.write([controlReport(packets[key])]);
      const ack=await this.readAck(seq+i+1,key);
      this.acks.push({command:key,...ack});
    }
    return {online:true,serial:p.screen.serial,transport:'windows-hid',acks:this.acks};
  }
  async write(reports){
    const n=reports.length;
    await this.wait(new RegExp('^WRITTEN '+n+'$'),Buffer.concat([Buffer.from([1,n>>>8,n&255]),...reports]),2400);
  }
  async readAck(expected,key){
    const deadline=Date.now()+580;
    for(let i=0;i<5;i++){
      const ms=deadline-Date.now();if(ms<1)break;
      const result=await this.wait(/^(TIMEOUT|READ [A-Za-z0-9+/=]+)$/,Buffer.from([2,ms>>>8,ms&255]),ms+750);
      if(result==='TIMEOUT')break;
      const ack=parseAck(Buffer.from(result.slice(5),'base64'),expected,key);
      if(ack){
        if(ack.code<200||ack.code>=300)throw Error(key+' negative ACK '+ack.code);
        return {number:ack.number,code:ack.code};
      }
    }
    throw Error(key+' ACK unconfirmed');
  }
}
module.exports={DirectWorker};
