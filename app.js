const APP_VER='v19';
// Fardriver Dash. Keep-alive is only the hello frame. Every other write goes through FD.takeWrite.
const $=id=>document.getElementById(id);
const FAULTS=[
 'Motor hall sensor fault (check hall plug/wiring)','Throttle fault (check throttle wiring / stuck throttle)','Over-current protection restart','Phase current surge protection','Voltage protection (battery too high/low)','Alarm/anti-theft protection','Motor over-temperature','Controller over-temperature',
 'Phase current overflow protection','Phase zero-point error (needs re-learn?)','Phase short protection','Line current zero-point error','MOSFET high-side fault','MOSFET low-side fault','MOE current protection',null];
const PACK={48:{vmin:39,vmax:58.8},72:{vmin:60,vmax:84}};
function detectPack(v){if(!Number.isFinite(v))return null;if(v>=36&&v<=58.8)return'48';if(v>=62&&v<=88)return'72';return null}
let detected=null,asked=false;
const S={v:null,a:null,raw:0,gear:null,fwd:0,rev:0,brake:0,ct:null,mt:null,soc:null,faults:[],pk:0};
const CAP={};
let capGen=0;
const session={active:false,allow:null,expectHex:null};
let writeChar=null,writeMethod=null,writeChain=Promise.resolve();
let connected=false,bleBusy=false,helloIv=null,transportNote='';
let busy=false,ramVerified=false,applied=null,lastBackup=null,armedKey=null,armedRestore=null,armedSave=false;
let originalBackup=null,originalCaptured=false,wroteThisConn=false,demoUsed=false;
const rawLog=[];
const UUID={
 FFF0:'0000fff0-0000-1000-8000-00805f9b34fb',
 FFF1:'0000fff1-0000-1000-8000-00805f9b34fb',
 FFF2:'0000fff2-0000-1000-8000-00805f9b34fb',
 FFE0:'0000ffe0-0000-1000-8000-00805f9b34fb',
 FFEC:'0000ffec-0000-1000-8000-00805f9b34fb',
 FD00:'0000fd00-0000-1000-8000-00805f9b34fb'
};

function cfg(){
 const D={bms:200,bmschg:30,phmax:400,pp:5,gr:6.5,diff:3.909,wheel:2.55,rf:4,igr:2.37};
 const g=k=>{
  const x=parseFloat($(k).value);
  if(k==='bmschg'&&Number.isFinite(x)&&x>=0&&x<1e5)return x;
  if(Number.isFinite(x)&&x>0&&x<1e5)return x;
  return k in D?D[k]:0;
 };
 const sel=$('pack').value;
 const power=FD.powerKeyOf(($('powerSelect')&&$('powerSelect').value)||localStorage.fd_power||'trail');
 return{chg:g('bmschg'),model:$('model').value,power:power,packSel:sel,pack:sel==='auto'?(detected||'48'):sel,bms:g('bms'),ph:g('phmax'),pp:g('pp'),wheel:g('wheel'),gr:g('gr'),diff:g('diff'),rf:g('rf'),igr:g('igr'),series:$('series').value};
}
function mapCfg(c){return{model:c.model,power:c.power,series:c.series,polePairs:c.pp,bms:c.bms,bmschg:c.chg,phmax:c.ph}}
['model','pack','bms','bmschg','phmax','pp','gr','diff','wheel','rf','igr','series','svc','chr','powerSelect'].forEach(k=>{
 const store=k==='powerSelect'?'power':k;
 const s=localStorage['fd_'+store];if(s!=null&&$(k))$(k).value=s;
 $(k).onchange=()=>{localStorage['fd_'+store]=$(k).value;disarm();syncProfileSelect();renderMap()};
});
function setModel(m){
 if(!m||!$('model'))return;
 $('model').value=m;
 localStorage.fd_model=m;
 if($('profileSelect'))$('profileSelect').value=m;
 disarm();
 syncProfileSelect();
 renderMap();
}
function setPower(p){
 const key=FD.powerKeyOf(p);
 if($('powerSelect'))$('powerSelect').value=key;
 localStorage.fd_power=key;
 disarm();
 syncProfileSelect();
 renderMap();
}
function paintPowerCards(model,power){
 const host=$('power');if(!host)return;
 const tiers=FD.powerList(model);
 const sig=model+'|'+power+'|'+tiers.map(t=>t.id+t.lineA+t.phaseA).join(',');
 if(host.dataset.sig===sig)return;
 host.dataset.sig=sig;
 host.innerHTML=tiers.map(t=>'<button type="button" class="pcard'+(t.id===power?' on':'')+'" data-power="'+t.id+'" value="'+t.id+'"><b>'+t.name+'</b><span class="hint">'+t.blurb+'</span><span class="spec">'+t.lineA+' A line<br>'+t.phaseA+' A phase<br>accel '+t.accel+' / decel '+t.decel+'<br>regen '+t.stopBack+'/'+t.maxBack+' A</span></button>').join('');
 host.querySelectorAll('button').forEach(b=>b.onclick=()=>setPower(b.dataset.power));
}
function syncProfileSelect(){
 const m=$('model').value;
 const p=FD.powerKeyOf(($('powerSelect')&&$('powerSelect').value)||'trail');
 if($('profileSelect')&&$('profileSelect').value!==m)$('profileSelect').value=m;
 if($('powerSelect')&&$('powerSelect').value!==p)$('powerSelect').value=p;
 if($('profile'))$('profile').querySelectorAll('button').forEach(b=>b.classList.toggle('on',b.dataset.model===m));
 paintPowerCards(m,p);
 if($('untested'))$('untested').hidden=m!=='ND72450';
 const prof=FD.profileOf(m,p);
 const label=prof.name+' · '+prof.powerName;
 if($('activeprof'))$('activeprof').textContent=label;
 if($('powtitle'))$('powtitle').textContent=label;
 if($('powblurb'))$('powblurb').textContent=prof.blurb;
 const preview=FD.buildBaseMap(mapCfg(cfg()),()=>0,{requireReady:false});
 const word=addr=>{const e=preview.entries.find(x=>x.addr===addr);return e&&e.word!=null?e.word:null};
 const lineW=word(0x19),phaseW=word(0x2D),stopW=word(0x30),maxW=word(0x31);
 const show=(target,applied,unit)=>applied==null?target+' '+unit:(Math.abs(applied-target)<1e-6?target+' '+unit:target+' → '+applied+' '+unit);
 if($('powline'))$('powline').textContent=show(prof.lineA,lineW==null?null:lineW/4,'A');
 if($('powphase'))$('powphase').textContent=show(prof.phaseA,phaseW==null?null:phaseW/4,'A');
 if($('powramp'))$('powramp').textContent=prof.accel+' / '+prof.decel;
 if($('powregen'))$('powregen').textContent=(stopW==null?prof.stopBack:stopW)+' / '+(maxW==null?prof.maxBack:maxW)+' A';
}
const onModel=$('model').onchange;
$('model').onchange=()=>{onModel();syncProfileSelect()};
if($('profile'))$('profile').querySelectorAll('button').forEach(b=>b.onclick=()=>setModel(b.dataset.model));
if($('profileSelect'))$('profileSelect').onchange=()=>setModel($('profileSelect').value);
if($('powerSelect')){
 const onPower=$('powerSelect').onchange;
 $('powerSelect').onchange=()=>{onPower();syncProfileSelect()};
}

function clearCap(){Object.keys(CAP).forEach(k=>{delete CAP[k]});demoUsed=false}
function trimLog(){if(rawLog.length>80)rawLog.splice(0,rawLog.length-80);const el=$('rawlog');if(el)el.textContent=rawLog.join('\n')}
function log(line){const el=$('writelog');const lines=(el.textContent?el.textContent+'\n':'')+line;el.textContent=lines.split('\n').slice(-80).join('\n');el.scrollTop=el.scrollHeight}
function mapErr(msg){const b=$('maperr');if(!msg){b.style.display='none';b.textContent='';return}b.style.display='block';b.textContent=msg}
function disarm(){armedKey=null;armedRestore=null;armedSave=false;if($('applyhint'))$('applyhint').textContent=''}
function sleep(ms){return new Promise(r=>setTimeout(r,ms))}
function ticksOk(){return['ok_pp','ok_pack','ok_safe','ok_app'].every(id=>$(id).checked)}
function faultNames(bits){const names=[];for(let i=0;i<15;i++)if(bits&(1<<i))names.push(FAULTS[i]||('bit '+i));return names}
function faultText(bits){return'Faults in 0xE3: '+(faultNames(bits).join('; ')||'set')+'.'}
function faultNow(){const c=CAP[0xE2];if(!c||!c.words||Date.now()-c.t>3000)return{fresh:false,bits:0};return{fresh:true,bits:c.words[1]&FD.FAULT_MASK}}
function readStable(addr){const b=FD.blockOf(addr);const c=CAP[b];if(!FD.captureOk(c))return null;return c.words[addr-b]}
function latestWord(addr){const b=FD.blockOf(addr);const c=b==null?null:CAP[b];if(!c||!c.words)return null;return c.words[addr-b]}
function targetsMatch(){if(!applied)return false;return FD.BASE_ADDRS.every(a=>latestWord(a)===applied[a])}
function applyLabels(){
 $('btApply').textContent=armedKey?'Write base map to RAM':'Apply base map';
 $('btRestore').textContent=armedRestore?'Write restore to RAM':(originalBackup?'Restore original':'Restore backup');
 $('btSave').textContent=armedSave?'Confirm save to flash':'Save to flash';
}
function updateButtons(){
 $('btApply').disabled=busy;
 $('btRestore').disabled=busy||!(originalBackup||lastBackup);
 $('btSave').disabled=busy||!(ramVerified&&targetsMatch());
 applyLabels();
}

function crcOK(p){if(p.length!==16||p[0]!==0xAA)return false;return FD.crc16(p,14)===(p[14]|p[15]<<8)}
const i16=(lo,hi)=>{const x=lo|hi<<8;return x&0x8000?x-0x10000:x};
function makeFeeder(onP){let buf=[];return bytes=>{for(const b of bytes)buf.push(b);if(buf.length>4096)buf=buf.slice(-64);while(buf.length>=16){const k=buf.indexOf(0xAA);if(k<0){buf=[];return}if(k>0)buf.splice(0,k);if(buf.length<16)return;const p=buf.slice(0,16);if(crcOK(p)){buf.splice(0,16);onP(p)}else buf.shift()}}}
function remember(addr,id,frame,data){
 const words=FD.wordsFromPayload(data);
 const prev=CAP[addr];
 CAP[addr]=FD.nextCapture(prev,words,{id:id,hex:FD.toHex(frame),gen:(prev&&prev.gen||0)+1});
 capGen++;
 captureOriginal();
}
function parse(p){
 const id=p[1]&0x7F;if(id>=FD.ADDR.length)return;
 const addr=FD.ADDR[id];const d=p.slice(2);S.pk++;
 remember(addr,id,p,d.slice(0,12));
 if(addr===0xE2){S.fwd=d[0]&1;S.rev=d[0]>>1&1;S.gear=((d[0]>>2)&3)+1;S.raw=i16(d[6],d[7]);
  const bits=d[2]|d[3]<<8;S.brake=bits>>15&1;S.faults=FAULTS.filter((f,i)=>f&&(bits>>i&1));}
 else if(addr===0xE8){S.v=(d[0]|d[1]<<8)/10;autoPack(S.v);S.a=i16(d[4],d[5])/4}
 else if(addr===0xD6)S.ct=i16(d[10],d[11]);
 else if(addr===0xF4){S.mt=i16(d[0],d[1]);S.soc=d[3]}
 queueRender();
}
const feed=makeFeeder(p=>parse(p));
function autoPack(v){if($('pack').value!=='auto'||detected)return;const r=detectPack(v);if(r){detected=r;return}
 if(!asked&&v>5){asked=true;setTimeout(()=>{const a=prompt('Pack voltage '+v.toFixed(1)+'V is ambiguous. Enter 48 or 72 (Cancel = keep asking via Setup):');if(a==='48'||a==='72')detected=a},0)}}
function setText(id,value){const el=$(id);if(el&&el.textContent!==value)el.textContent=value}
function setHtml(id,value){const el=$(id);if(el&&el.innerHTML!==value)el.innerHTML=value}
function setClass(id,value){const el=$(id);if(el&&el.className!==value)el.className=value}
const dashCache={};
function paintNum(id,x,n,u){
 const key=x==null?'--':x.toFixed(n);
 if(dashCache[id]===key)return;
 dashCache[id]=key;
 setHtml(id,key+'<small> '+u+'</small>');
}
function render(){
 const c=cfg();
 setText('packlbl',c.packSel==='auto'?(detected?'Pack: '+detected+'V (auto)':'Pack: detecting…'):'Pack: '+c.packSel+'V (manual)');
 const rpm=FD.motorRpm(S.raw,c.pp,c.rf);const kmh=FD.speedKmh(S.raw,c);
 setText('speed',kmh.toFixed(0));setText('rpm',rpm.toFixed(0));setText('gear',S.gear??'-');setText('dir',S.rev?'· REV':'');
 paintNum('volt',S.v,1,'V');paintNum('amp',S.a,1,'A');paintNum('kw',S.v!=null&&S.a!=null?S.v*S.a/1000:null,2,'kW');
 paintNum('ctemp',S.ct,0,'°C');paintNum('mtemp',S.mt,0,'°C');
 setText('soc',S.soc!=null?'SOC '+S.soc+'%':'');
 setText('regen',(S.a<0?'Regen ':'')+(S.brake?'Brake':'')||'Idle');
 const pv=PACK[c.pack]||PACK[72];const warn=[...S.faults];
 if(S.v!=null&&pv&&(S.v<pv.vmin||S.v>pv.vmax))warn.push('Voltage '+S.v.toFixed(1)+'V outside '+c.pack+'V pack range '+pv.vmin+'–'+pv.vmax+'V');
 if(S.a!=null&&S.a>c.bms)warn.push('Battery current above your BMS limit ('+c.bms+'A)');
 setClass('errbox','err'+(warn.length?' on':''));
 setText('errtitle',warn.length?warn.length+' warning(s)':'No faults');
 setHtml('errlist',warn.map(w=>'• '+w).join('<br>'));
 setText('pkt','Valid packets: '+S.pk);
}
let dashRaf=0,dashQueued=false;
function queueRender(){
 if(dashQueued)return;
 dashQueued=true;
 dashRaf=requestAnimationFrame(()=>{dashQueued=false;render()});
}
setInterval(queueRender,100);

let demo=null,t=0;
function frame(addr,d){const id=FD.ADDR.indexOf(addr);const p=new Array(16).fill(0);p[0]=0xAA;p[1]=id;d.forEach((x,i)=>p[2+i]=x&255);const c=FD.crc16(p,14);p[14]=c&255;p[15]=c>>8;return p}
function demoTick(){t+=0.1;const c=cfg();const pv=PACK[c.pack]||PACK[72];const thr=(Math.sin(t/3)+1)/2;const amps=Math.round((thr*c.bms*0.9-(thr<0.15?15:0))*4);
 const v=Math.round(((pv.vmax+pv.vmin)/2+0.5-thr*2)*10);const raw=Math.round(thr*20000);
 const fault=(Math.floor(t)%30>26)?0x40:0;
 feed(frame(0xE2,[0x01|(2<<2),0,fault,0,0,0,raw,raw>>8]));
 feed(frame(0xE8,[v,v>>8,0,0,amps,amps>>8]));
 feed(frame(0xD6,[0,0,0,0,0,0,0,0,0,0,38+Math.round(thr*10),0]));
 feed(frame(0xF4,[55+Math.round(thr*20),0,0,72]));
}
function demoWord(addr,fallback){
 const known={0x0B:0x1A40,0x14:0x1204,0x15:5000,0x16:8000,0x17:720,0x19:400,0x1A:0x0011,0x1F:600,0x26:400,0x27:800,0x28:2000,0x29:700,0x2A:3600,0x2B:24,0x2D:800,0x2F:18,0x30:8,0x31:12,0x32:0x4040,0x33:0x4040,0xBE:0x1101};
 return known[addr]!=null?known[addr]:fallback;
}
function demoParams(){
 FD.PARAM_BLOCKS.forEach(block=>{
  const data=[];
  for(let i=0;i<6;i++){const w=demoWord(block+i,0x1000+block+i);data.push(w&255,w>>8)}
  feed(frame(block,data));
 });
}
$('btDemo').onclick=()=>{if(demo){clearInterval(demo);demo=null;$('status').textContent=connected?($('status').dataset.name||'Connected'):'Disconnected';$('status').className=connected?'badge ok':'badge';$('btDemo').textContent='Demo mode';return}
 demoUsed=true;demoParams();demoParams();demo=setInterval(demoTick,100);if(!connected){$('status').textContent='DEMO';$('status').className='badge demo'}$('btDemo').textContent='Stop demo'};

const CB={0:'unknown CoreBluetooth error',1:'invalid parameters',2:'operation cancelled / no device selected (or invalid handle)',3:'device not connected',5:'operation cancelled',6:'connection timed out',7:'device disconnected',8:'UUID not allowed',10:'connection failed',11:'connection limit reached (dongle busy?)',13:'operation not supported',14:'pairing removed',15:'encryption timed out'};
function bleErr(e){const raw={type:typeof e,name:e&&e.name,message:e&&e.message,code:e&&e.code,str:String(e)};try{raw.json=JSON.stringify(e)}catch(_){}
 rawLog.push('ERROR '+JSON.stringify(raw));trimLog();
 let m=typeof e==='string'?e:(e&&e.message)||String(e);const n=e&&e.name;let hint='';
 const num=typeof e==='number'?e:/^\s*-?\d+\s*$/.test(m)?+m:(e&&typeof e.code==='number'&&!n?e.code:null);
 if(num!==null){m='code '+num+' — '+(CB[num]||'unknown');
  hint=num===2||num===5?'Usually means the device picker closed with no device chosen. Power the bike on, close the official app (one connection), wait 10 s, then tap Connect.'
   :num===6||num===7||num===10?'Connection dropped — move closer, power-cycle the bike, retry.':num===11?'Dongle busy — disconnect other apps/phones.':'Check Bluetooth is on and the browser may use it.';}
 else if(n==='NotFoundError'||/cancel|chooser/i.test(m))hint='No device chosen. Power the bike on and close the official Fardriver app, then try again.';
 else if(/off|unavailable|disabled|adapter/i.test(m))hint='Turn Bluetooth on and allow this browser to use it.';
 else if(/unauthori|permission|denied/i.test(m))hint='Allow Bluetooth for this browser.';
 else if(n==='SecurityError')hint='Open this page over HTTPS.';
 else if(n==='NetworkError')hint='Connection dropped — move closer, power-cycle the bike, retry.';
 else hint='Unrecognised error — screenshot Setup → Raw BLE log.';
 const b=$('bleerr');b.style.display='block';b.innerHTML='<b>Bluetooth error:</b> '+m.replace(/</g,'&lt;')+(hint?'<br>'+hint:'');}

function bytesOf(v){
 if(v instanceof Uint8Array)return v;
 if(ArrayBuffer.isView(v))return new Uint8Array(v.buffer,v.byteOffset,v.byteLength);
 if(v instanceof ArrayBuffer)return new Uint8Array(v);
 return Uint8Array.from(v);
}
const locked=new WeakSet();
function lockChar(ch){
 if(locked.has(ch))return true;
 let ok=0;
 ['writeValue','writeValueWithResponse','writeValueWithoutResponse'].forEach(m=>{
  try{
   const orig=typeof ch[m]==='function'?ch[m].bind(ch):null;
   const wrapped=function(v){
    const bytes=bytesOf(v);
    const decision=FD.takeWrite(bytes,session);
    const hex=FD.toHex(bytes);
    if(!decision.ok){rawLog.push('BLOCKED '+hex);trimLog();return Promise.reject(new Error('Blocked by write gate: '+hex))}
    rawLog.push('TX '+hex);trimLog();
    if(!orig)return Promise.reject(new Error('Write is not supported on this characteristic'));
    return orig(bytes);
   };
   wrapped.__fdGate=true;
   Object.defineProperty(ch,m,{configurable:true,value:wrapped});
   ok++;
  }catch(e){rawLog.push('gate '+m+' failed '+(e&&e.message))}
 });
 if(ok)locked.add(ch);
 return ok>0;
}
function chooseWrite(ch){
 const p=ch.properties||{};
 if(p.writeWithoutResponse&&typeof ch.writeValueWithoutResponse==='function')return'writeValueWithoutResponse';
 if(p.write&&typeof ch.writeValueWithResponse==='function')return'writeValueWithResponse';
 if(p.write&&typeof ch.writeValue==='function')return'writeValue';
 if(typeof ch.writeValueWithoutResponse==='function')return'writeValueWithoutResponse';
 if(typeof ch.writeValueWithResponse==='function')return'writeValueWithResponse';
 if(typeof ch.writeValue==='function')return'writeValue';
 return null;
}
function submit(bytes){
 const job=writeChain.then(()=>{
  if(!writeChar||!writeMethod)throw new Error('No write characteristic');
  return writeChar[writeMethod](bytes);
 });
 writeChain=job.then(()=>{},()=>{});
 return job;
}
function startHello(){
 if(helloIv)clearInterval(helloIv);
 const ping=()=>{if(!connected||!writeChar)return;submit(FD.HELLO).catch(e=>{rawLog.push('hello failed '+((e&&e.message)||e));trimLog()})};
 ping();
 helloIv=setInterval(ping,1000);
}
function stopLink(reason){
 connected=false;writeChar=null;writeMethod=null;transportNote='';
 if(helloIv)clearInterval(helloIv);helloIv=null;
 session.active=false;session.allow=null;session.expectHex=null;
 ramVerified=false;applied=null;armedKey=null;armedSave=false;bleBusy=false;
 originalCaptured=false;wroteThisConn=false;
 if(window.__bleIv)clearInterval(window.__bleIv);
 $('btConnect').textContent='Connect BLE';
 $('btSave').disabled=true;
 if(!demo){$('status').textContent=reason||'Disconnected';$('status').className='badge'}
 updateButtons();
}
async function findWriter(gatt){
 const pairs=[[UUID.FFF0,UUID.FFF1,'FFF0/FFF1'],[UUID.FFE0,UUID.FFEC,'FFE0/FFEC']];
 for(const [svc,uuid,note] of pairs){
  try{
   const service=await gatt.getPrimaryService(svc);
   const ch=await service.getCharacteristic(uuid);
   const method=chooseWrite(ch);
   if(!method){rawLog.push(note+' has no write method');continue}
   if(!lockChar(ch)||!ch[method]||!ch[method].__fdGate){rawLog.push(note+' write gate failed');continue}
   rawLog.push(note+' via '+method+' '+JSON.stringify(ch.properties||{}));
   return{ch:ch,method:method,note:note};
  }catch(e){rawLog.push(note+' unavailable')}
 }
 return null;
}

$('btConnect').onclick=async()=>{
 if(bleBusy||connected)return;bleBusy=true;
 originalCaptured=false;wroteThisConn=false;
 if(!navigator.bluetooth){bleErr('Web Bluetooth is not available. iPhone: open this page in Bluefy. Android: use Chrome.');bleBusy=false;return}
 $('bleerr').style.display='none';
 try{
  const svc=$('svc').value.trim().toLowerCase();
  const chr=$('chr').value.trim().toLowerCase();
  const okU=u=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(u);
  const opt=[...new Set([UUID.FFF0,UUID.FFE0,UUID.FD00,svc].filter(okU))];
  const opts=$('bleflt').checked?{filters:[{namePrefix:'Controller'},{services:[UUID.FD00]}],optionalServices:opt}:{acceptAllDevices:true,optionalServices:opt};
  window.__rdo=opts;let dev;
  try{dev=await navigator.bluetooth.requestDevice(opts)}catch(e){let av=null;try{av=navigator.bluetooth.getAvailability?await navigator.bluetooth.getAvailability():null}catch(_){}
   if(av===false)throw new Error('Bluetooth is off or unavailable.');throw e}
  if(demo){clearInterval(demo);demo=null;$('btDemo').textContent='Demo mode'}
  clearCap();
  $('status').textContent='Connecting…';const g=await dev.gatt.connect();
  const writer=await findWriter(g);
  if(writer){writeChar=writer.ch;writeMethod=writer.method;transportNote=writer.note+' '+writer.method}
  else transportNote='no write characteristic — keep-alive and base map disabled';
  const svcs=[...new Set([UUID.FFF0,UUID.FFE0,UUID.FD00,svc].filter(okU))];
  const subs=[];window.__subs=subs;let sel=null;
  for(const su of svcs){let s;try{s=await g.getPrimaryService(su)}catch(e){continue}
   let list=[];try{list=await s.getCharacteristics()}catch(e){}
   for(const c of list){if(!(c.properties&&(c.properties.notify||c.properties.indicate)))continue;lockChar(c);
    const rec={svc:su,uuid:c.uuid,valid:0,bytes:0};rec.feed=makeFeeder(p=>{rec.valid++;
     if(!sel&&(rec.valid>=3||(chr&&c.uuid===chr&&rec.valid>=1))){sel=rec}
     if(sel===rec)parse(p)});
    c.addEventListener('characteristicvaluechanged',e=>{const b=new Uint8Array(e.target.value.buffer);rec.bytes+=b.length;
     rawLog.push(c.uuid.slice(4,8).toUpperCase()+': '+FD.toHex(b));trimLog();rec.feed(b)});
    try{await c.startNotifications();subs.push(rec)}catch(e){rawLog.push(c.uuid.slice(4,8)+': subscribe failed '+e.message)}}}
  if(!subs.length)throw new Error('No notify characteristic found. Looked for FFF0, FFE0 and FD00.');
  connected=true;bleBusy=true;
  captureOriginal();
  $('status').dataset.name=dev.name||'Connected';
  $('status').textContent=dev.name||'Connected';$('status').className='badge ok';
  $('btConnect').textContent='Connected';
  const showBle=()=>{$('bleinfo').innerHTML=(dev.name||'?')+' · '+(transportNote||'no transport')+'<br>'+subs.map(r=>r.uuid.slice(4,8).toUpperCase()+' ('+r.svc.slice(4,8).toUpperCase()+'): '+r.valid+' valid / '+r.bytes+' B'+(sel===r?' ← selected':'')).join('<br>')+'<br>Keep-alive: '+FD.HELLO_HEX};
  window.__bleIv=setInterval(showBle,500);showBle();
  if(writeChar)startHello();else rawLog.push('Writes disabled: '+transportNote);
  detected=null;asked=false;
  dev.addEventListener('gattserverdisconnected',()=>stopLink('Disconnected'));
 }catch(e){bleBusy=false;connected=false;$('status').textContent='Error';$('status').className='badge';bleErr(e)}
};

async function waitReadback(step,timeout){
 const checks=FD.readbackChecks(step);const start={};
 checks.forEach(c=>{const b=FD.blockOf(c.addr);start[b]=CAP[b]?CAP[b].gen:0});
 const t0=Date.now();
 for(;;){
  if(!connected)return{ok:false,reason:'disconnect'};
  const f=faultNow();if(f.fresh&&f.bits)return{ok:false,reason:'fault',bits:f.bits};
  const all=checks.every(c=>{const b=FD.blockOf(c.addr);const cap=CAP[b];return cap&&cap.gen>start[b]&&cap.words[c.addr-b]===(c.word&0xFFFF)});
  if(all)return{ok:true};
  if(Date.now()-t0>=timeout)return{ok:false,reason:'timeout'};
  await sleep(50);
 }
}
async function writeSteps(entries,allow){
 wroteThisConn=true;
 session.allow=allow;session.active=true;session.expectHex=null;
 try{
  for(let i=0;i<entries.length;i++){
   const step=entries[i];
   if(!connected||!writeChar)throw new Error('Disconnected. Power-cycle the controller to revert RAM.');
   const f=faultNow();
   if(!f.fresh)throw new Error(i?'No recent fault word (0xE3). Stopped. Power-cycle the controller to revert RAM.':'No recent fault word (0xE3). Nothing was written. Wait for live data, then try again.');
   if(f.bits)throw new Error(faultText(f.bits)+(i?' Stopped. Power-cycle the controller to revert RAM.':' Nothing was written.'));
   log('Writing '+(i+1)+'/'+entries.length+' '+step.label+' → '+(step.word!=null?step.word:'stamp'));
   const t0=Date.now();
   session.expectHex=FD.toHex(step.frame);
   await submit(step.frame);
   const rb=await waitReadback(step,3000);
   if(!rb.ok){
    if(rb.reason==='fault')throw new Error(faultText(rb.bits)+' Stopped. Power-cycle the controller to revert RAM.');
    if(rb.reason==='disconnect')throw new Error('Disconnected during read-back. Power-cycle the controller to revert RAM.');
    throw new Error('Read-back timeout for '+step.label+'. Stopped writing. Power-cycle the controller to revert RAM.');
   }
   log('Verified '+step.label);
   const left=100-(Date.now()-t0);
   if(left>0&&i<entries.length-1)await sleep(left);
  }
 }finally{session.active=false;session.allow=null;session.expectHex=null}
}
async function waitSave(beforeCount,timeout){
 const t0=Date.now();const startGen=CAP[0x00]?CAP[0x00].gen:0;
 for(;;){
  if(!connected)return{ok:false,reason:'disconnect'};
  const f=faultNow();if(f.fresh&&f.bits)return{ok:false,reason:'fault',bits:f.bits};
  const a0=latestWord(0xA0);
  if(a0!=null&&a0!==0x0488)return{ok:false,reason:'a0'};
  const cap=CAP[0x00];
  if(beforeCount!=null&&cap&&cap.gen>startGen&&cap.words[5]===((beforeCount+1)&0xFFFF))return{ok:true,confirmed:true};
  if(beforeCount==null&&cap&&cap.gen>startGen&&a0===0x0488)return{ok:true,confirmed:false};
  if(Date.now()-t0>=timeout)return{ok:false,reason:'timeout',confirmed:false};
  await sleep(50);
 }
}

function gates(){
 if(!ticksOk())return'Tick all four confirmations. Nothing was written.';
 if(!connected||!writeChar)return'Connect to the controller over BLE first. Demo mode cannot write.';
 const f=faultNow();
 if(!f.fresh)return'No recent fault word from 0xE3. Wait until live data is flowing.';
 if(f.bits)return faultText(f.bits)+' Clear the fault before writing.';
 const need=FD.neededReady(CAP),full=FD.backupReady(CAP);
 if(!need.ok||!full.ok){
  return'Wait until every param block has been captured and the base-map blocks have been seen twice with the same value.'
   +(full.missing.length?' Missing '+full.missing.map(FD.hexAddr).join(', ')+'.':'')
   +(need.unstable.length?' Unstable '+need.unstable.map(FD.hexAddr).join(', ')+'.':'');
 }
 return'';
}
function liveBackup(){
 const c=cfg();
 return FD.backupObject(CAP,{device:$('status').textContent,model:c.model,setup:{series:c.series,polePairs:c.pp,bms:c.bms,bmschg:c.chg,phmax:c.ph,igr:c.igr,gr:c.gr,diff:c.diff,wheel:c.wheel,rf:c.rf}});
}
function stampName(){return new Date().toISOString().slice(0,19).replace(/:/g,'-')}
function anchorDownload(file){const u=URL.createObjectURL(file);const a=document.createElement('a');a.href=u;a.download=file.name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),4000)}
async function deliverJson(obj,filename,opts){
 const text=JSON.stringify(obj,null,1);
 if(!opts||opts.persist!==false){
  try{localStorage.fd_full_backup=text}catch(e){}
  try{localStorage.fd_tune=text}catch(e){}
  lastBackup=obj;
 }
 const file=new File([text],filename,{type:'application/json'});
 if(navigator.canShare&&navigator.canShare({files:[file]})){
  try{await navigator.share({files:[file],title:filename});return'shared'}catch(e){if(e&&e.name==='AbortError'){anchorDownload(file);return'saved in this browser (share cancelled)'}}
 }
 anchorDownload(file);
 return'downloaded';
}
function showOriginalUi(msg){
 if($('origmsg')&&msg)$('origmsg').textContent=msg;
 if($('btOrig'))$('btOrig').hidden=!originalBackup;
}
function captureOriginal(){
 if(!FD.shouldCaptureOriginal({connected:connected,demo:!!demo||demoUsed,ready:FD.backupReady(CAP).ok,done:originalCaptured,wrote:wroteThisConn}))return;
 originalCaptured=true;
 let obj;
 try{obj=liveBackup()}catch(e){originalCaptured=false;rawLog.push('original backup failed '+((e&&e.message)||e));trimLog();return}
 obj.role='original';
 obj.status='Original controller settings captured on connect, before any write.';
 const filename=FD.originalFilename(new Date());
 obj.downloadName=filename;
 originalBackup=obj;
 try{localStorage.fd_original=JSON.stringify(obj)}catch(e){}
 let blocked=false;
 try{anchorDownload(new File([JSON.stringify(obj,null,1)],filename,{type:'application/json'}))}catch(e){blocked=true}
 const msg=blocked
  ?'Original controller settings saved in this browser ('+obj.coverage+'). Automatic download was blocked. Tap Download original backup.'
  :'Original controller settings saved in this browser ('+obj.coverage+'). Download started as '+filename+'. If the file did not appear, tap Download original backup.';
 showOriginalUi(msg);log(msg);updateButtons();
}

$('btApply').onclick=async()=>{
 if(busy)return;
 mapErr('');
 const why=gates();if(why){mapErr(why);return}
 const plan=FD.buildBaseMap(mapCfg(cfg()),readStable,{requireReady:true});
 if(!plan.ok){mapErr(plan.errors.join(' '));return}
 const key=plan.entries.map(e=>e.addr.toString(16)+':'+e.word).join(',');
 busy=true;updateButtons();
 let started=false;
 try{
  if(armedKey===key){
   started=true;armedKey=null;$('applyhint').textContent='';
   await writeSteps(plan.entries,'ram');
   applied={};plan.entries.forEach(e=>{applied[e.addr]=e.word});
   ramVerified=true;
   log('All '+plan.entries.length+' values verified in RAM. Press Save to flash to keep them, or power-cycle to revert.');
   mapErr('');
   return;
  }
  const how=await deliverJson(liveBackup(),'fardriver-backup-'+stampName()+'.json');
  armedKey=key;armedRestore=null;armedSave=false;
  const hint='Backup '+how+' ('+FD.PARAM_BLOCKS.length+' param blocks). Review the table, then press Apply base map again to write RAM. Flash is not changed.';
  $('applyhint').textContent=hint;log(hint);renderMap();
 }catch(e){
  if(started){ramVerified=false;applied=null}
  armedKey=null;
  const msg=(e&&e.message)||String(e);log(msg);mapErr(msg);
 }finally{busy=false;updateButtons()}
};

$('btRestore').onclick=async()=>{
 if(busy)return;
 mapErr('');
 const src=originalBackup||lastBackup;
 if(!src){mapErr('No original backup is stored in this browser yet.');return}
 const why=gates();if(why){mapErr(why);return}
 const before=FD.wordsFromBackup(src);
 const plan=FD.buildRestore(before);
 if(!plan.ok){mapErr(plan.errors.join(' '));return}
 const key=plan.entries.map(e=>e.addr.toString(16)+':'+e.word).join(',');
 busy=true;updateButtons();
 let started=false;
 try{
  if(armedRestore===key){
   started=true;armedRestore=null;$('applyhint').textContent='';
   const snap=liveBackup();
   const how=await deliverJson(snap,'fardriver-before-restore-'+stampName()+'.json',{persist:false});
   log('Current RAM saved ('+how+') before restore.');
   await writeSteps(plan.entries,'restore');
   applied={};plan.entries.forEach(e=>{applied[e.addr]=e.word});
   ramVerified=true;
   log('Restore verified in RAM for the base-map addresses. Save to flash stores them, or power-cycle to revert.');
   mapErr('');
   return;
  }
  armedRestore=key;armedKey=null;armedSave=false;
  const hint=src===originalBackup
   ?'Restore is armed for '+plan.entries.length+' base-map addresses from the original controller snapshot. Press Restore original again to write them to RAM.'
   :'Restore is armed for '+plan.entries.length+' base-map addresses from the saved backup. Press Restore backup again to write them to RAM.';
  $('applyhint').textContent=hint;log(hint);
 }catch(e){
  if(started){ramVerified=false;applied=null}
  armedRestore=null;
  const msg=(e&&e.message)||String(e);log(msg);mapErr(msg);
 }finally{busy=false;updateButtons()}
};

$('btSave').onclick=async()=>{
 if(busy)return;
 mapErr('');
 if(!ramVerified||!targetsMatch()){ramVerified=false;updateButtons();mapErr('RAM no longer matches the verified map. Apply again. Nothing was saved.');return}
 if(!ticksOk()){mapErr('Tick all four confirmations before saving to flash.');return}
 if(!connected||!writeChar){mapErr('Connect to the controller first.');return}
 const f=faultNow();
 if(!f.fresh||f.bits){mapErr(!f.fresh?'No recent fault word. Save was not sent.':faultText(f.bits)+' Save was not sent.');return}
 busy=true;updateButtons();
 try{
  if(!armedSave){
   armedSave=true;armedKey=null;armedRestore=null;
   const hint='Save to flash writes the date stamp to 0x22, then 88 04 to 0xA0. Press Save to flash again to send those two frames. No other value is written to 0xA0.';
   $('applyhint').textContent=hint;log(hint);return;
  }
  armedSave=false;$('applyhint').textContent='';
  wroteThisConn=true;
  if(!targetsMatch())throw new Error('RAM changed. Flash command was not sent.');
  session.allow='save';session.active=true;session.expectHex=null;
  const stamp=FD.saveStampFrame(new Date());
  log('Writing '+stamp.label);
  session.expectHex=FD.toHex(stamp.frame);
  const t0=Date.now();
  await submit(stamp.frame);
  const rb=await waitReadback(stamp,3000);
  if(!rb.ok){
   if(rb.reason==='fault')throw new Error(faultText(rb.bits)+' Stopped before the flash command. Power-cycle the controller to revert RAM.');
   throw new Error('Save stamp was not read back. Stopped before the flash command. Power-cycle the controller to revert RAM.');
  }
  const left=100-(Date.now()-t0);if(left>0)await sleep(left);
  const f2=faultNow();
  if(!f2.fresh||f2.bits)throw new Error((!f2.fresh?'No recent fault word. ':faultText(f2.bits))+' Flash command was not sent. Power-cycle the controller to revert RAM.');
  const before=latestWord(0x05);
  const cmd=FD.saveCommandFrame();
  log('Writing save command 88 04 to 0xA0');
  session.expectHex=FD.toHex(cmd);
  await submit(cmd);
  const saved=await waitSave(before,3000);
  if(saved.reason==='fault')throw new Error(faultText(saved.bits)+' The save command was already sent. Check the controller before you power-cycle.');
  if(saved.reason==='a0')throw new Error('0xA0 did not read 88 04. Do not send any other value. Power-cycle and check the controller.');
  if(saved.confirmed){log('Save count incremented. Flash save confirmed.');mapErr('')}
  else{
   const msg=before==null
    ?'Save command sent. The save counter was not in the capture, so flash save is not confirmed. Check the controller before riding.'
    :'Save command sent, but the save count did not increment within 3 s. Check the controller before you power-cycle.';
   log(msg);mapErr(msg);
  }
 }catch(e){
  const msg=(e&&e.message)||String(e);log(msg);mapErr(msg);
 }finally{session.active=false;session.allow=null;session.expectHex=null;busy=false;updateButtons()}
};

function profileBlurb(model,power){
 const p=FD.profileOf(model,power);
 const tail=' Apply writes RAM one address at a time and waits for the controller to echo it. Save to flash is a separate button. A power cycle reverts unsaved RAM.';
 if(model==='ND72450')return 'ND72450 '+p.powerName+' map: '+p.lineA+' A line, '+p.phaseA+' A phase, '+(p.ratedV/10).toFixed(1)+' V rated, accel '+p.accel+', decel '+p.decel+', brake-only regen '+p.stopBack+'/'+p.maxBack+' A, hill hold off. Hardware ceiling '+p.lineMax+' A line / '+p.phaseMax+' A phase. Write method is not yet tested on the ND72450.'+tail;
 if(model==='ND96850')return 'ND96850 '+p.powerName+' map: QS165 60H, 5 pole pairs, '+p.lineA+' A line, '+p.phaseA+' A phase, '+(p.ratedV/10).toFixed(1)+' V rated, '+p.maxRpm+' rpm max, line throttle, accel '+p.accel+', decel '+p.decel+', brake-only regen '+p.stopBack+'/'+p.maxBack+' A, hill hold off. Setup defaults are 6.5:1 reduction, 3.909 diff, and 32 in / 2.55 m tyres.'+tail;
 return 'Model '+model+' · '+p.powerName+'. Hardware clamps follow the selected model.'+tail;
}
let lastMapRows='';
function renderMap(){
 const c=cfg();
 syncProfileSelect();
 const plan=FD.buildBaseMap(mapCfg(c),readStable,{requireReady:false});
 const prof=FD.profileOf(c.model,c.power);
 const need=FD.neededReady(CAP),full=FD.backupReady(CAP);
 if($('mapintro'))setText('mapintro',profileBlurb(c.model,c.power));
 setText('mapsum','Profile '+c.model+' · '+prof.powerName+' · line '+prof.lineA+' A · phase '+prof.phaseA+' A · pole pairs '+c.pp+' · BMS '+c.bms+' A · charge '+c.chg+' A · motor phase max '+c.ph+' A. Edit limits in Setup.');
 setText('mapnotes',plan.notes.concat(plan.errors).join(' '));
 let rows='';
 plan.entries.forEach(e=>{
  const diff=e.current!=null&&e.word!=null&&e.current!==e.word;
  rows+='<div class="diffrow'+(diff?' chg':'')+'"><div class="addr">'+FD.hexAddr(e.addr)+' · '+e.name+'</div><div>Now '+e.currentText+'</div><div class="new">New '+e.nextText+'</div></div>';
 });
 if(rows!==lastMapRows){$('difftbl').innerHTML=rows;lastMapRows=rows}
 const wait=full.missing.length?' · waiting for '+full.missing.length+' more':' · full backup ready';
 setText('mapstat','Param blocks '+(FD.PARAM_BLOCKS.length-full.missing.length)+'/'+FD.PARAM_BLOCKS.length+wait
  +'. Needed stable '+(FD.NEEDED_BLOCKS.length-need.missing.length-need.unstable.length)+'/'+FD.NEEDED_BLOCKS.length
  +(need.unstable.length?' · unstable '+need.unstable.map(FD.hexAddr).join(', '):''));
}
function renderBk(){
 const n=FD.PARAM_BLOCKS.filter(a=>CAP[a]).length;
 $('bkprog').textContent='Captured '+n+'/'+FD.PARAM_BLOCKS.length+' param blocks'+(n===FD.PARAM_BLOCKS.length?' · complete':' — keep connected until the count stops climbing');
}
setInterval(()=>{captureOriginal();renderBk();renderMap();updateButtons()},500);
renderMap();

function rememberBackup(obj){lastBackup=obj;try{localStorage.fd_full_backup=JSON.stringify(obj)}catch(e){}try{localStorage.fd_tune=JSON.stringify(obj)}catch(e){}updateButtons()}
$('btBkSave').onclick=()=>{const b=liveBackup();rememberBackup(b);$('bkmsg').textContent='Saved in this browser: '+b.coverage+(b.coverage.startsWith(FD.PARAM_BLOCKS.length+'/')?'':' (INCOMPLETE — Apply will wait)')};
$('btBkExport').onclick=async()=>{
 const b=lastBackup||liveBackup();
 const hex=Object.entries(b.blocks||{}).map(([a,x])=>a+': '+(x.rawPacketHex||'')).join('\n');
 const name='fardriver-tune-'+(b.created||stampName()).slice(0,19).replace(/:/g,'-');
 const files=[new File([JSON.stringify(b,null,1)],name+'.json',{type:'application/json'}),new File([hex],name+'.hex.txt',{type:'text/plain'})];
 if(navigator.canShare&&navigator.canShare({files}))try{await navigator.share({files,title:name});return}catch(e){}
 files.forEach(anchorDownload);
};
if($('btOrig'))$('btOrig').onclick=async()=>{
 if(!originalBackup)return;
 const name=originalBackup.downloadName||FD.originalFilename(new Date(originalBackup.created));
 try{
  const how=await deliverJson(originalBackup,name,{persist:false});
  showOriginalUi('Original backup '+how+'. The snapshot stays saved in this browser.');
 }catch(e){
  try{anchorDownload(new File([JSON.stringify(originalBackup,null,1)],name,{type:'application/json'}))}catch(_){}
  showOriginalUi('Original snapshot is saved in this browser. Tap Download original backup to try the file again.');
 }
};

document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>{
 document.querySelectorAll('.tab').forEach(x=>x.classList.remove('on'));
 document.querySelectorAll('nav button').forEach(x=>x.classList.remove('on'));
 $('t-'+b.dataset.t).classList.add('on');
 b.classList.add('on');
 if(b.dataset.t==='map')renderMap();
});
if('serviceWorker'in navigator)navigator.serviceWorker.register('sw.js?v=19').catch(()=>{});
$('ver').textContent=APP_VER;
$('bleflt').checked=localStorage.fd_bleflt==='1';
$('bleflt').onchange=()=>localStorage.fd_bleflt=$('bleflt').checked?'1':'0';
$('btTest').onclick=()=>{const out=$('testout');const logl=s=>{out.textContent+=s+'\n'};out.textContent='';
 if(!navigator.bluetooth){logl('navigator.bluetooth = undefined (not a Web BLE browser)');return}
 logl('UA: '+navigator.userAgent);logl('isSecureContext: '+window.isSecureContext);
 const p=navigator.bluetooth.requestDevice({acceptAllDevices:true});
 p.then(d=>{logl('requestDevice OK → name="'+d.name+'" id='+d.id+' gatt='+!!d.gatt);try{d.gatt&&d.gatt.connected&&d.gatt.disconnect()}catch(_){}}).catch(e=>{const raw={type:typeof e,name:e&&e.name,message:e&&e.message,code:e&&e.code,str:String(e)};try{raw.json=JSON.stringify(e)}catch(_){}logl('requestDevice ERROR: '+JSON.stringify(raw))})
 .finally(async()=>{try{logl('getAvailability: '+(navigator.bluetooth.getAvailability?await navigator.bluetooth.getAvailability():'n/a'))}catch(e){logl('getAvailability ERROR: '+e)}});};
$('btReset').onclick=async()=>{try{for(const r of await navigator.serviceWorker.getRegistrations())await r.unregister();for(const k of await caches.keys())await caches.delete(k)}catch(e){}location.replace(location.pathname+'?v='+Date.now())};
try{if(localStorage.fd_original)originalBackup=JSON.parse(localStorage.fd_original)}catch(e){originalBackup=null}
try{if(localStorage.fd_full_backup)lastBackup=JSON.parse(localStorage.fd_full_backup);else if(localStorage.fd_tune)lastBackup=JSON.parse(localStorage.fd_tune)}catch(e){lastBackup=null}
if(originalBackup)showOriginalUi('Original controller snapshot is saved in this browser. Tap Download original backup if you need the file again.');
updateButtons();
syncProfileSelect();
if(location.hash.includes('demo'))$('btDemo').click();
if(location.hash.includes('prof')||location.hash.includes('map'))document.querySelector('nav button[data-t=map]').click();
