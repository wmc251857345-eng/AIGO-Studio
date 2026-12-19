'use strict';

// Compare only a full, correlated HID reply, never a substring in JPEG/TLV traffic.
// Known HID input can omit the dummy 0 report-id; accept exactly those two variants.
function parseAck(input, expected, type) {
  const b=Buffer.isBuffer(input)?input:
    input instanceof Uint8Array?Buffer.from(input.buffer,input.byteOffset,input.byteLength):
    null;
  if(!b || b.length<16 || b.length>1025)return null;
  const start=b[0]===0?1:0;
  if(b[start]!==0x5a)return null;
  const length=b.readUInt16BE(start+1), payload=b.subarray(start+3);
  if(length<15 || length+start>1025) return null;
  const end=payload.subarray(0,Math.min(payload.length,320)).indexOf('\r\n\r\n');
  if(end<0 || end+7>length+2)return null;
  const header=payload.subarray(0,end);
  if(header.some(c=>c!==0x0d&&c!==0x0a&&(c<0x20||c>0x7e)))return null;
  const [first,...lines]=header.toString('ascii').split('\r\n');
  const code=/^1 ([1-5][0-9]{2})$/.exec(first)?.[1];
  const matches=lines.filter(l=>l.startsWith('AckNumber='));
  if(!code || matches.length!==1 || matches[0]!==('AckNumber='+expected))return null;
  // Observed conn replies can have a declared length shorter than their JSON by
  // two bytes. Compare the plain header for conn, require exact framing for the
  // short no-body power and realtime ACKs.
  if(type!=='conn'&&Number(code)>=200&&Number(code)<300){
    if(lines.length!==1 || b.length<start+length || b[start+length-1]!==0x5a)return null;
    const sum=b.subarray(start+1,start+length-2).reduce((acc,c)=>(acc+c)&255,0);
    if(sum!==b[start+length-2])return null;
  }
  return {code:Number(code),number:expected,declared: length, bytes:b.length};
}


function input(observer, callback) {
  // N-API ThreadsafeFunction uses an error-first callback in the usual
  // case; some versions call with just Buffer. Only byte payloads count.
  return (...args) => {
    if(args[0] instanceof Error || (args.length > 1 && args[0] != null &&
      !(args[0] instanceof Uint8Array))){
      observer.error=String(args[0]?.message || args[0]).slice(0,180);
      for(const finish of observer.pending.values())finish({state:'read-error'});
      return;
    }
    const bytes=args.find(v=>v instanceof Uint8Array);
    if(bytes)callback(bytes);
  };
}

function observe(handle) {
  const reader={pending:new Map(),available:false,error:null};
  if(typeof handle.readAsync!=='function'){
    reader.error='SDK readAsync unavailable';
    return reader;
  }
  try {
    const callback=input(reader,bytes=>{
      for(const [key,accept] of reader.pending){
        const [type,expected]=key.split(':');
        const value=parseAck(bytes,Number(expected),type);
        if(value)accept({state:value.code>=200&&value.code<300?'ack':'nack',number:value.number,code:value.code});
      }
    });
    const result=handle.readAsync(callback);
    if(result && typeof result.then==='function')
      void result.then(bytes=>{if(bytes instanceof Uint8Array)callback(bytes)},err=>callback(err));
    reader.available=true;
  }catch(e){reader.error=e.message.slice(0,180);}
  return reader;
}

async function startupHandshake(handle, handshake, mode, sequence, deadline=480){
  if(mode!=='observe'&&mode!=='gate') {
    for(const [k,b] of Object.entries(handshake(sequence,Date.now())))await write(handle,k,b);
    return {mode:'off',attempts:[]};
  }
  const reader=observe(handle);
  const summary={mode,reader:reader.available?'registered':'unavailable',attempts:[]};
  const commands=['conn','power','realtime'];
  // At most one set of bounded retries. A missing initial ACK alone is
  // inconclusive until this SDK/device's reader has proven it can read.
  for(let attempt=0;attempt<2;attempt++){
    const start=sequence+attempt*17, packets=handshake(start,Date.now());
    const phases={};summary.attempts.push(phases);
    let validChannel=false,fail=false;
    for(const [i,type] of commands.entries()){
      const expected=start+i+1, key=type+':'+expected;
      if(reader.available && (mode==='observe' || i===0 || validChannel)){
        let finish, timer, resolved;
        const wait=new Promise(resolve=>{
          finish=data=>{
            if(resolved)return;
            resolved=true;
            clearTimeout(timer);
            if(mode!=='observe')reader.pending.delete(key);
            phases[type]=data;
            resolve(data);
          };
        });
        phases[type]={state:'not-observed'};
        reader.pending.set(key,finish);
        try{
          await write(handle,type,packets[type]);
          if(mode==='gate'){
            if(!resolved)timer=setTimeout(()=>finish({state:reader.error?'read-error':'unconfirmed'}),deadline);
            const reply=await wait;
            if(reply.state==='ack')validChannel=true;
            else if(reply.state==='nack'||(validChannel&&reply.state!=='ack'))fail=true;
          }
        }catch(e){
          reader.pending.delete(key);
          clearTimeout(timer);
          throw e;
        }
      }else{
        await write(handle,type,packets[type]);
        phases[type]={state:'not-verified'};
      }
    }
    if(mode==='observe' && reader.pending.size && !reader.error) {
      // A passive observation window is opt-in and never delays the known writes.
      const until=Date.now()+deadline;
      while(Date.now()<until && Object.values(phases).some(p=>p.state==='not-observed') && !reader.error)
        await new Promise(resolve=>setTimeout(resolve, Math.min(25, Math.max(1,until-Date.now()))));
    }
    if(mode==='observe')reader.pending.clear();
    if(!fail)break;
    if(attempt===1)summary.fallback=true;
  }
  if(reader.error)summary.readProblem=reader.error;
  return summary;
}
async function write(handle,label,packet){
  const raw=await Promise.resolve(handle.write(packet));
  if(raw===false||(typeof raw==='number'&&raw<0))throw Error('握手提交失败 '+label);
  return raw;
}
module.exports={parseAck,startupHandshake};

