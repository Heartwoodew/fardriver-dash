const APP_VER='v21';
// Fardriver Dash. Keep-alive is only the hello frame. Every other write goes through FD.takeWrite.
const $=id=>document.getElementById(id);
const FAULTS=[
 'Motor hall sensor fault (check hall plug/wiring)','Throttle fault (check throttle wiring / stuck throttle)','Over-current protection restart','Phase current surge protection','Voltage protection (battery too high/low)','Alarm/anti-theft protection','Motor over-temperature','Controller over-temperature',
 'Phase current overflow protection','Phase zero-point error (needs re-learn?)','Phase short protection','Line current zero-point error','MOSFET high-side fault','MOSFET low-side fault','MOE current protection',null];
const PACK={48:{vmin:39,vmax:58.8},72:{vmin:60,vmax:84}};
function detectPack(v){if(!Number.isFinite(v))return null;if(v>=36&&v<=58.8)return'48';if(v>=62&&v<=88)return'72';return null}
let detected=null,asked=false;
const S={v:null,a:null,pa:null,thr:null,raw:0,gear:null,fwd:0,rev:0,brake:0,ct:null,mt:null,soc:null,faults:[],pk:0};
const CAP={};
let capGen=0;
const session={active:false,allow:null,expectHex:null};
let writeChar=null,writeMethod=null,writeChain=Promise.resolve();
let connected=false,bleBusy=false,helloIv=null,transportNote='';
let busy=false,ramVerified=false,applied=null,lastBackup=null,armedKey=null,armedRestore=null,armedSave=false;
let originalBackup=null,originalCaptured=false,wroteThisConn=false,demoUsed=false;
let recording=false,recSession=null,recIv=null,recStore=null,openLog=null,chartScrub=null;
let autoRecord=FDLog.autoRecordEnabled(localStorage.fd_autorecord),recPaused=false;
let theme=localStorage.fd_theme==='light'?'light':'dark',driveOn=false,alertsOn=localStorage.fd_alerts==='1';
let sessPeaks=FDRide.emptySessionPeaks(),faultLog=[],lastFaultBits=0,alertState=FDRide.emptyAlertState(),demoFault=false;
let chartEvents=[],chartHits=[],audioCtx=null;
const chartOn={a:true,pa:true,v:true,rpm:false,kmh:true,ct:true,mt:true,kw:true};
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
 const c=cfg();
 const prof=FD.profileOf(model,power);
 const sig=model+'|'+power+'|'+c.bms+'|'+c.ph+'|'+tiers.map(t=>t.id+t.lineA+t.phaseA).join(',');
 if(host.dataset.sig===sig)return;
 host.dataset.sig=sig;
 host.innerHTML=tiers.map(t=>{
  const kw=FDRide.presetPeakKw(prof.ratedV/10,t.lineA,c.bms,prof.lineMax);
  return '<button type="button" class="pcard'+(t.id===power?' on':'')+'" data-power="'+t.id+'" value="'+t.id+'"><b>'+t.name+'</b><span class="hint">'+t.blurb+'</span><span class="spec">'+t.lineA+' A line<br>'+t.phaseA+' A phase<br>≈ '+(kw==null?'—':kw.toFixed(1))+' kW peak<br>accel '+t.accel+' / decel '+t.decel+'<br>regen '+t.stopBack+'/'+t.maxBack+' A</span></button>';
 }).join('');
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
 const peakKw=FDRide.presetPeakKw(prof.ratedV/10,lineW==null?prof.lineA:lineW/4,cfg().bms,prof.lineMax);
 if($('powkw'))$('powkw').textContent=peakKw==null?'—':'≈ '+peakKw.toFixed(1)+' kW';
 const series=$('series')&&$('series').value;
 if($('powlvc'))$('powlvc').textContent=series&&FD.SERIES[series]?FD.SERIES[series].volts.toFixed(1)+' V':'Choose pack';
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
  const bits=d[2]|d[3]<<8;S.brake=bits>>15&1;S.faults=FDRide.decodeFaults(bits);noteFaults(bits&FD.FAULT_MASK,S.faults);}
 else if(addr===0xE8){S.v=(d[0]|d[1]<<8)/10;autoPack(S.v);S.a=i16(d[4],d[5])/4;S.thr=FDLog.throttleDepth(d[10],d[11])}
 else if(addr===0xEE){S.pa=FDLog.phaseCurrent(d[4],d[5],d[6])}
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
function tileClass(id,level){
 const el=$(id);if(!el)return;
 const next='c'+(level==='warn'?' warn':level==='bad'?' bad':'');
 if(el.className!==next)el.className=next;
}
function liveLimits(){
 const c=cfg();
 const model=FD.MODELS[c.model]||FD.MODELS.ND96850;
 return{bms:c.bms,phaseCap:FDRide.phaseCap(c.ph,model&&model.ph),lvc:FDRide.lvcVolts(c.series,c.pack)};
}
function paintDrive(kmh,kw,warn){
 if(!driveOn)return;
 setText('drivespeed',kmh.toFixed(0));
 setText('drivekw',kw==null?'-- kW':FDRide.formatKw(kw,2));
 setText('drivevolt',S.v==null?'-- V':S.v.toFixed(1)+' V');
 setText('drivesoc',S.soc!=null?S.soc+'%':'');
 setText('driveamp',S.a==null?'-- A':S.a.toFixed(1)+' A');
 setText('drivephase',S.pa==null?'-- A':S.pa.toFixed(1)+' A');
 setText('drivect',S.ct==null?'-- °C':S.ct.toFixed(0)+' °C');
 setText('drivemt',S.mt==null?'-- °C':S.mt.toFixed(0)+' °C');
 const c=cfg();const prof=FD.profileOf(c.model,c.power);
 setText('drivebadge',prof.name+' · '+prof.powerName);
 setText('driveprof',prof.powerName);
 if($('driverec'))$('driverec').hidden=!recording;
 tileClass('dtileVolt',warn.volt);tileClass('dtileAmp',warn.batt);tileClass('dtilePhase',warn.phase);
 tileClass('dtileCt',warn.ct);tileClass('dtileMt',warn.mt);
}
function paintSession(live){
 const host=$('sesspeaks');if(!host)return;
 const p=sessPeaks;const n=(x,d,u)=>x==null||!Number.isFinite(x)?'—':x.toFixed(d)+(u?' '+u:'');
 const rows=[
  ['Min voltage',n(p.minV,1,'V'),'Live '+n(live.v,1,'V')],
  ['Peak kW',n(p.peakKw,2,'kW'),'Live '+(live.kw==null?'—':FDRide.formatKw(live.kw,2))],
  ['Peak battery',n(p.peakBattA,1,'A'),'Live '+n(live.a,1,'A')],
  ['Peak phase',n(p.peakPhaseA,1,'A'),'Live '+n(live.pa,1,'A')],
  ['Peak controller',n(p.maxCt,0,'°C'),'Live '+n(live.ct,0,'°C')],
  ['Peak motor',n(p.maxMt,0,'°C'),'Live '+n(live.mt,0,'°C')]
 ];
 const html=rows.map(x=>'<div class="c"><div class="l">'+x[0]+'</div><div class="v">'+x[1]+'</div><div class="note">'+x[2]+'</div></div>').join('');
 if(host.dataset.sig!==html){host.innerHTML=html;host.dataset.sig=html}
}
function paintDiag(){
 const pct=FDRide.throttlePct(S.thr);
 const volts=FDRide.throttleVolts(S.thr);
 setText('thrlabel',S.thr==null?'Throttle —':('Throttle '+(volts==null?'':volts.toFixed(2)+' V · ')+Math.round(pct)+'% · raw '+S.thr));
 if($('thrbar'))$('thrbar').style.width=(pct==null?0:pct)+'%';
 setText('diagbrake',S.brake?'On':'Off');
 setText('diaggear',FDRide.gearLabel(S.gear,S.rev,S.fwd));
 const ready=FDRide.readyState(!!(demo||connected)&&S.pk>0,S.faults);
 setText('diagready',ready.label);
 setText('diagstat',ready.detail);
}
function paintFaultLog(){
 const host=$('faultlog');if(!host)return;
 if(!faultLog.length){host.className='note';host.textContent=S.faults.length?S.faults.join('; '):'No faults this session. Controller is healthy.';return}
 host.className='';
 host.innerHTML=faultLog.map(e=>'<div class="faultitem"><div class="when">'+FDLog.formatWhen(e.t)+' · '+new Date(e.t).toLocaleTimeString()+'</div>'+escapeHtml(e.text)+'</div>').join('');
}
function maybeAlert(warn){
 if(!alertsOn)return;
 const now=Date.now();
 [['fault',warn.fault],['volt',warn.volt],['ct',warn.ct],['mt',warn.mt],['batt',warn.batt],['phase',warn.phase]].forEach(pair=>{
  const due=FDRide.alertDue(alertState,pair[0],pair[1],now);
  alertState=due.state;
  if(due.fire)fireAlert(pair[0],pair[1]);
 });
}
function fireAlert(kind,level){
 try{if(navigator.vibrate)navigator.vibrate(level==='bad'?[90,40,90]:[60])}catch(e){}
 try{
  const Ctx=window.AudioContext||window.webkitAudioContext;if(!Ctx)return;
  if(!audioCtx)audioCtx=new Ctx();
  if(audioCtx.state==='suspended')audioCtx.resume();
  const o=audioCtx.createOscillator(),g=audioCtx.createGain();
  o.type='square';o.frequency.value=level==='bad'?980:740;g.gain.value=0.05;
  o.connect(g);g.connect(audioCtx.destination);o.start();o.stop(audioCtx.currentTime+0.14);
 }catch(e){}
}
function noteFaults(bits,names){
 const mask=bits&FD.FAULT_MASK;
 if(mask && mask!==lastFaultBits){
  const entry=FDRide.faultLogEntry(mask,names,Date.now());
  if(entry)faultLog=FDRide.pushFaultLog(faultLog,entry);
 }
 lastFaultBits=mask;
}
function render(){
 const c=cfg();
 setText('packlbl',c.packSel==='auto'?(detected?'Pack: '+detected+'V (auto)':'Pack: detecting…'):'Pack: '+c.packSel+'V (manual)');
 const rpm=FD.motorRpm(S.raw,c.pp,c.rf);const kmh=FD.speedKmh(S.raw,c);
 const kw=FDRide.powerKw(S.v,S.a);
 setText('speed',kmh.toFixed(0));setText('rpm',rpm.toFixed(0));setText('gear',S.gear??'-');setText('dir',S.rev?'· REV':'');
 paintNum('volt',S.v,1,'V');paintNum('amp',S.a,1,'A');paintNum('kw',kw,2,'kW');paintNum('phase',S.pa,1,'A');
 setText('kwhero',kw==null?'-- kW':FDRide.formatKw(kw,2));
 paintNum('ctemp',S.ct,0,'°C');paintNum('mtemp',S.mt,0,'°C');
 setText('soc',S.soc!=null?'SOC '+S.soc+'%':'');
 setText('kwnote',kw!=null&&kw<0?'Regen':'');
 setText('regen',(S.a<0?'Regen ':'')+(S.brake?'Brake':'')||'Idle');
 const live={v:S.v,a:S.a,pa:S.pa,kw:kw,ct:S.ct,mt:S.mt,faults:S.faults};
 if((demo||connected)&& (S.v!=null||S.a!=null))sessPeaks=FDRide.updateSessionPeaks(sessPeaks,live);
 const warn=FDRide.liveWarnings(live,liveLimits());
 tileClass('tileVolt',warn.volt);tileClass('tileAmp',warn.batt);tileClass('tilePhase',warn.phase);
 tileClass('tileCt',warn.ct);tileClass('tileMt',warn.mt);tileClass('tileKw',kw!=null&&kw<0?'ok':warn.batt);
 paintSession(live);paintDiag();paintFaultLog();paintDrive(kmh,kw,warn);maybeAlert(warn);
 const pv=PACK[c.pack]||PACK[72];const warnTxt=[...S.faults];
 if(S.v!=null&&pv&&(S.v<pv.vmin||S.v>pv.vmax))warnTxt.push('Voltage '+S.v.toFixed(1)+'V outside '+c.pack+'V pack range '+pv.vmin+'–'+pv.vmax+'V');
 if(S.a!=null&&S.a>c.bms)warnTxt.push('Battery current above your BMS limit ('+c.bms+'A)');
 if(warn.volt!=='ok'&&S.v!=null)warnTxt.push('Voltage '+S.v.toFixed(1)+' V is near the '+liveLimits().lvc.toFixed(1)+' V cutoff');
 if(warn.ct!=='ok'&&S.ct!=null)warnTxt.push('Controller temp '+S.ct+' °C');
 if(warn.mt!=='ok'&&S.mt!=null)warnTxt.push('Motor temp '+S.mt+' °C');
 setClass('errbox','err'+(warnTxt.length?' on':''));
 setText('errtitle',warnTxt.length?warnTxt.length+' warning(s)':(S.pk?'No faults · healthy':'No faults'));
 setHtml('errlist',warnTxt.map(w=>'• '+w).join('<br>'));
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
function demoTick(){t+=0.1;const c=cfg();const pack=c.packSel==='auto'?(detected||'72'):c.pack;const pv=PACK[pack]||PACK[72];const thr=(Math.sin(t/3)+1)/2;const regen=thr<0.15;const amps=Math.round((regen?-18:thr*c.bms*0.9)*4);
 const v=Math.round(((pv.vmax+pv.vmin)/2+0.5-thr*2)*10);const raw=Math.round(thr*20000);
 const autoFault=(Math.floor(t)%30>26);const fault=(demoFault||autoFault)?0x40:0;
 const brake=regen||fault?0x8000:0;const bits=(fault|brake)&0xFFFF;
 const reverse=Math.floor(t)%40>36;const dir=reverse?0x02:0x01;const gear=reverse?0:2;
 const thrRaw=Math.round(thr*1000);const phaseA=Math.max(0,Math.abs(amps/4))*1.55;const phaseRaw=Math.round((phaseA/1.953125)*(phaseA/1.953125));
 feed(frame(0xE2,[dir|(gear<<2),0,bits&255,bits>>8,0,0,raw,raw>>8]));
 feed(frame(0xE8,[v,v>>8,0,0,amps,amps>>8,0,0,0,0,thrRaw,thrRaw>>8]));
 feed(frame(0xEE,[0,0,0,0,(phaseRaw>>16)&255,(phaseRaw>>8)&255,phaseRaw&255,0,0,0,0,0]));
 feed(frame(0xD6,[0,0,0,0,0,0,0,0,0,0,38+Math.round(thr*28),0]));
 feed(frame(0xF4,[55+Math.round(thr*30),0,0,72]));
}
function demoWord(addr,fallback){
 const known={0x0B:0x1A40,0x14:0x1204,0x15:5000,0x16:8000,0x17:720,0x19:400,0x1A:0x0011,0x1F:600,0x26:400,0x27:800,0x28:2000,0x29:700,0x2A:3600,0x2B:24,0x2D:800,0x2F:18,0x30:8,0x31:12,0x32:0x4040,0x33:0x4040,0xBE:0x1101,0xDB:38,0xF4:55,0xF5:72<<8};
 return known[addr]!=null?known[addr]:fallback;
}
function demoParams(){
 FD.PARAM_BLOCKS.forEach(block=>{
  const data=[];
  for(let i=0;i<6;i++){const w=demoWord(block+i,0x1000+block+i);data.push(w&255,w>>8)}
  feed(frame(block,data));
 });
}
$('btDemo').onclick=()=>{if(demo){clearInterval(demo);demo=null;demoFault=false;if($('btDemoFault')){$('btDemoFault').hidden=true;$('btDemoFault').textContent='Simulate fault'}$('status').textContent=connected?($('status').dataset.name||'Connected'):'Disconnected';$('status').className=connected?'badge ok':'badge';$('btDemo').textContent='Demo mode';if(!connected)maybeAutoStop('Demo stopped. Run saved.');return}
 demoUsed=true;demoParams();demoParams();demoTick();demo=setInterval(demoTick,100);if($('btDemoFault'))$('btDemoFault').hidden=false;if(!connected){$('status').textContent='DEMO';$('status').className='badge demo'}$('btDemo').textContent='Stop demo';maybeAutoStart()};
if($('btDemoFault'))$('btDemoFault').onclick=()=>{demoFault=!demoFault;$('btDemoFault').textContent=demoFault?'Clear demo fault':'Simulate fault'};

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
 if(!demo)maybeAutoStop('Connection lost. Run saved.');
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
  if(demo){clearInterval(demo);demo=null;$('btDemo').textContent='Demo mode';if(recording)await stopRecording('Demo stopped. Run saved.',{auto:true,stay:true})}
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
  maybeAutoStart();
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

function liveReady(){return !!(demo||connected)}
function liveSample(){
 const c=cfg();
 const rpm=FD.motorRpm(S.raw,c.pp,c.rf);
 return{
  v:S.v,a:S.a,pa:S.pa,rpm:rpm,kmh:FD.speedKmh(S.raw,c),thr:S.thr,ct:S.ct,mt:S.mt,soc:S.soc,
  kw:S.v!=null&&S.a!=null?S.v*S.a/1000:null,gear:S.gear,rev:S.rev,brake:S.brake,faults:S.faults
 };
}
function recMeta(){
 const c=cfg();
 const prof=FD.profileOf(c.model,c.power);
 return{model:c.model,power:c.power,powerName:prof.powerName,version:APP_VER,source:connected&&!demo?'live':'demo'};
}
function paintRec(){
 const bar=$('recbar'),btn=$('btRec');
 if(!bar||!btn)return;
 if(!recording||!recSession){
  bar.classList.remove('on');
  btn.classList.remove('on');
  btn.textContent='Start recording';
  return;
 }
 const elapsed=FDLog.formatDuration((Date.now()-recSession.started)/1000);
 const text='REC '+elapsed+' · '+recSession.sampleCount+' samples';
 bar.classList.add('on');
 $('recstat').textContent=text;
 btn.classList.add('on');
 btn.textContent='Stop recording';
}
function sampleNow(){
 if(!recording||!recSession)return;
 if(S.v==null&&S.a==null)return;
 FDLog.pushSample(recSession,liveSample(),Date.now());
 paintRec();
}
async function openLogStore(){
 if(recStore)return recStore;
 recStore=await createBrowserStore();
 return recStore;
}
function idbReq(req){return new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error||new Error('IndexedDB request failed'))})}
function openIdb(){
 return new Promise((resolve,reject)=>{
  if(!rootIndexedDb()){reject(new Error('IndexedDB unavailable'));return}
  const req=indexedDB.open('fardash-logs',1);
  req.onupgradeneeded=()=>{
   const db=req.result;
   if(!db.objectStoreNames.contains('runs'))db.createObjectStore('runs',{keyPath:'id'});
  };
  req.onsuccess=()=>resolve(req.result);
  req.onerror=()=>reject(req.error||new Error('IndexedDB open failed'));
 });
}
function rootIndexedDb(){try{return typeof indexedDB!=='undefined'&&!!indexedDB}catch(e){return false}}
function localStore(){
 const KEY='fd_logs_v20';
 function read(){
  try{const raw=localStorage[KEY];const arr=raw?JSON.parse(raw):[];return Array.isArray(arr)?arr.map(FDLog.deserializeLog).filter(Boolean):[]}catch(e){return[]}
 }
 function write(list){localStorage[KEY]=JSON.stringify(list.map(FDLog.serializeLog))}
 return{
  kind:'localStorage',
  async list(){return read().sort((a,b)=>(b.started||0)-(a.started||0))},
  async get(id){return read().find(x=>x.id===id)||null},
  async put(log){const saved=FDLog.serializeLog(log);const list=read().filter(x=>x.id!==saved.id);list.push(saved);write(list);return saved},
  async remove(id){write(read().filter(x=>x.id!==id))},
  async clear(){write([])}
 };
}
async function createBrowserStore(){
 try{
  const db=await openIdb();
  return{
   kind:'indexedDB',
   async list(){
    const tx=db.transaction('runs','readonly');
    const rows=await idbReq(tx.objectStore('runs').getAll());
    return (rows||[]).map(FDLog.deserializeLog).filter(Boolean).sort((a,b)=>(b.started||0)-(a.started||0));
   },
   async get(id){
    const tx=db.transaction('runs','readonly');
    return FDLog.deserializeLog(await idbReq(tx.objectStore('runs').get(id)));
   },
   async put(log){
    const saved=FDLog.serializeLog(log);
    const tx=db.transaction('runs','readwrite');
    await idbReq(tx.objectStore('runs').put(saved));
    return saved;
   },
   async remove(id){
    const tx=db.transaction('runs','readwrite');
    await idbReq(tx.objectStore('runs').delete(id));
   },
   async clear(){
    const tx=db.transaction('runs','readwrite');
    await idbReq(tx.objectStore('runs').clear());
   }
  };
 }catch(e){
  return localStore();
 }
}
async function trimOldLogs(store){
 await pruneExpiredLogs(store);
 const list=await store.list();
 if(list.length<=FDLog.MAX_LOGS)return list;
 const extra=list.slice(FDLog.MAX_LOGS);
 for(const item of extra)await store.remove(item.id);
 return store.list();
}
async function pruneExpiredLogs(store){
 const list=await store.list();
 const plan=FDLog.pruneExpired(list,Date.now());
 for(const item of plan.drop)await store.remove(item.id);
 return plan.drop.length;
}
function peakText(v,digits,unit){
 if(v==null||!Number.isFinite(v))return '—';
 return v.toFixed(digits)+(unit?' '+unit:'');
}
function peakCards(peaks){
 const p=peaks||FDLog.emptyPeaks();
 return[
  ['Peak battery',peakText(p.peakBattA,1,'A')],
  ['Peak phase',peakText(p.peakPhaseA,1,'A')],
  ['Min voltage',peakText(p.minV,1,'V')],
  ['Voltage sag',peakText(p.sagV,1,'V')],
  ['Max controller',peakText(p.maxCt,0,'°C')],
  ['Max motor',peakText(p.maxMt,0,'°C')],
  ['Max RPM',peakText(p.maxRpm,0,'rpm')],
  ['Max speed',peakText(p.maxKmh,1,'km/h')],
  ['Peak kW',peakText(p.peakKw,2,'kW')]
 ].map(x=>'<div class="c"><div class="l">'+x[0]+'</div><div class="v">'+x[1]+'</div></div>').join('');
}
function logPeakKw(log){
 const samples=log&&log.samples||[];
 let peak=null;
 for(let i=0;i<samples.length;i++){
  const kw=FDRide.sampleKw(samples[i]);
  if(kw==null)continue;
  const v=Math.abs(kw);
  if(peak==null||v>peak)peak=v;
 }
 return peak;
}
async function renderLogList(){
 const store=await openLogStore();
 await pruneExpiredLogs(store);
 const list=await store.list();
 const host=$('loglist');
 if($('logempty'))$('logempty').hidden=list.length>0;
 if($('btLogClear'))$('btLogClear').disabled=!list.length;
 host.innerHTML=list.map(log=>{
  const sum=FDLog.logSummary(log);
  const p=sum.peaks||{};
  return '<button type="button" class="logitem" data-id="'+sum.id+'"><b>'+escapeHtml(sum.name)+'</b><div class="meta">'+sum.when+' · '+sum.duration+' · '+sum.sampleCount+' samples · '+(log.source==='live'?'Live':'Demo')+'</div><div class="peaks"><span>'+escapeHtml(sum.badge)+'</span><span>Peak '+peakText(p.peakBattA,0,'A')+' batt</span><span>Peak '+peakText(p.peakPhaseA,0,'A')+' phase</span><span>Min '+peakText(p.minV,1,'V')+'</span><span>Max '+peakText(p.maxCt,0,'°C')+' / '+peakText(p.maxMt,0,'°C')+'</span></div></button>';
 }).join('');
 host.querySelectorAll('.logitem').forEach(b=>b.onclick=()=>showLog(b.dataset.id));
}
function escapeHtml(s){return String(s||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function showLogList(){
 openLog=null;chartScrub=null;
 if($('loglistwrap'))$('loglistwrap').hidden=false;
 if($('logdetail'))$('logdetail').hidden=true;
 renderLogList();
}
async function showLog(id){
 const store=await openLogStore();
 const log=await store.get(id);
 if(!log){showLogList();return}
 openLog=log;chartScrub=log.samples.length?log.samples.length-1:null;
 $('loglistwrap').hidden=true;
 $('logdetail').hidden=false;
 $('logtitle').textContent=log.name;
 $('logmeta').textContent=FDLog.formatWhen(log.started)+' · '+FDLog.formatDuration(log.durationS)+' · '+log.sampleCount+' samples · '+(log.model||'')+' · '+(log.powerName||log.power||'')+' · '+(log.source==='live'?'Live':'Demo')+' · '+log.version+(log.capped?' · downsampled':'');
 const peaks=Object.assign({},log.peaks||FDLog.emptyPeaks(),{peakKw:logPeakKw(log)});
 $('logpeaks').innerHTML=peakCards(peaks);
 chartEvents=FDRide.detectEvents(log.samples);
 paintChanButtons();
 paintEventPills();
 drawChart();
 paintScrub();
}
function paintChanButtons(){
 const labels={a:'Battery A',pa:'Phase A',v:'Voltage',rpm:'RPM',kmh:'Speed',ct:'Ctrl °C',mt:'Motor °C',kw:'kW'};
 $('logchans').innerHTML=Object.keys(labels).map(k=>'<button type="button" data-ch="'+k+'" class="'+(chartOn[k]?'on':'')+'">'+labels[k]+'</button>').join('');
 $('logchans').querySelectorAll('button').forEach(b=>b.onclick=()=>{chartOn[b.dataset.ch]=!chartOn[b.dataset.ch];paintChanButtons();drawChart()});
}
function paintEventPills(){
 const host=$('logevents');if(!host)return;
 host.innerHTML=chartEvents.map((ev,i)=>'<button type="button" data-ev="'+i+'">'+escapeHtml(ev.label)+'</button>').join('');
 host.querySelectorAll('button').forEach(b=>b.onclick=()=>jumpEvent(chartEvents[+b.dataset.ev]));
}
function jumpEvent(ev){
 if(!ev||!openLog)return;
 chartScrub=ev.index;
 drawChart();paintScrub();
 if($('logevents'))$('logevents').querySelectorAll('button').forEach((b,i)=>b.classList.toggle('on',chartEvents[i]===ev|| (chartEvents[i]&&chartEvents[i].index===ev.index&&chartEvents[i].type===ev.type)));
}
function paintCallout(ev){
 const box=$('logcallout');if(!box)return;
 if(!ev){box.hidden=true;box.textContent='';return}
 box.hidden=false;
 box.textContent=FDRide.eventCallout(ev,e=>FDLog.formatDuration(e.e)+' · '+(e.t?new Date(e.t).toLocaleTimeString():''));
}
function drawChart(){
 const canvas=$('logchart');
 if(!canvas||!openLog)return;
 const rect=canvas.getBoundingClientRect();
 const dpr=Math.max(1,window.devicePixelRatio||1);
 const w=Math.max(280,Math.floor(rect.width||canvas.clientWidth||320));
 const h=Math.max(180,Math.floor(rect.height||220));
 canvas.width=Math.floor(w*dpr);canvas.height=Math.floor(h*dpr);
 const ctx=canvas.getContext('2d');
 ctx.setTransform(dpr,0,0,dpr,0,0);
 ctx.clearRect(0,0,w,h);
 const samples=openLog.samples||[];
 if(!samples.length){ctx.fillStyle=theme==='light'?'#334155':'#8a97a8';ctx.fillText('No samples in this run.',12,24);return}
 const pad={l:8,r:8,t:10,b:18};
 const colors={a:'#3fd07a',pa:'#5ab0ff',v:'#e0b15a',rpm:'#d4b45a',kmh:'#c084fc',ct:'#ff7a7a',mt:'#fb7185',kw:'#38bdf8'};
 const ink=theme==='light'?'#0b1220':'#e8eef5';
 const mute=theme==='light'?'#334155':'#8a97a8';
 const keys=Object.keys(chartOn).filter(k=>chartOn[k]);
 keys.forEach(key=>{
  let min=Infinity,max=-Infinity;
  samples.forEach(s=>{const v=s[key];if(v==null||!Number.isFinite(v))return;if(v<min)min=v;if(v>max)max=v});
  if(!Number.isFinite(min)||!Number.isFinite(max))return;
  if(min===max){min-=1;max+=1}
  ctx.beginPath();
  ctx.strokeStyle=colors[key]||'#e8eef5';
  ctx.lineWidth=1.6;
  let started=false;
  const step=Math.max(1,Math.floor(samples.length/Math.max(80,w)));
  for(let i=0;i<samples.length;i+=step){
   const v=samples[i][key];
   if(v==null||!Number.isFinite(v)){started=false;continue}
   const x=pad.l+(samples.length===1?0:i/(samples.length-1))*(w-pad.l-pad.r);
   const y=pad.t+(1-(v-min)/(max-min))*(h-pad.t-pad.b);
   if(!started){ctx.moveTo(x,y);started=true}else ctx.lineTo(x,y);
  }
  ctx.stroke();
 });
 chartHits=[];
 const markColor={fault:'#ff5a5a',minV:'#e0b15a',peakA:'#3fd07a',peakPa:'#5ab0ff',peakKw:'#38bdf8'};
 chartEvents.forEach(ev=>{
  const x=pad.l+(samples.length===1?0:ev.index/(samples.length-1))*(w-pad.l-pad.r);
  const y=pad.t+10;
  ctx.beginPath();ctx.fillStyle=markColor[ev.type]||ink;ctx.arc(x,y,5,0,Math.PI*2);ctx.fill();
  ctx.strokeStyle=ink;ctx.lineWidth=1;ctx.stroke();
  chartHits.push({x:x,y:y,r:14,ev:ev});
 });
 if(chartScrub!=null&&samples[chartScrub]){
  const x=pad.l+(samples.length===1?0:chartScrub/(samples.length-1))*(w-pad.l-pad.r);
  ctx.strokeStyle=ink;ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(x,pad.t);ctx.lineTo(x,h-pad.b);ctx.stroke();
 }
 ctx.fillStyle=mute;ctx.font='12px system-ui,sans-serif';
 ctx.fillText('0s',pad.l,h-4);
 const last=samples[samples.length-1];
 ctx.fillText(FDLog.formatDuration(last&&last.e||openLog.durationS),w-42,h-4);
}
function paintScrub(){
 if(!openLog||chartScrub==null||!openLog.samples[chartScrub]){$('logscrub').textContent='Drag the chart to inspect a sample.';paintCallout(null);return}
 const s=openLog.samples[chartScrub];
 const n=(x,d,u)=>x==null||!Number.isFinite(x)?'—':x.toFixed(d)+u;
 const kw=FDRide.sampleKw(s);
 $('logscrub').textContent=FDLog.formatDuration(s.e)+' · '+n(s.v,1,' V')+' · '+n(s.a,1,' A batt')+' · '+n(s.pa,1,' A phase')+' · '+(kw==null?'—':FDRide.formatKw(kw,2))+' · '+n(s.kmh,1,' km/h')+' · '+n(s.rpm,0,' rpm')+' · '+n(s.ct,0,' °C ctrl')+' · '+n(s.mt,0,' °C motor')+(s.soc!=null?' · SOC '+s.soc+'%':'')+(s.thr!=null?' · thr '+s.thr:'')+(s.faults?' · '+s.faults:'');
 const hit=chartEvents.find(ev=>ev.index===chartScrub)||FDRide.nearestEvent(chartEvents,chartScrub,1);
 paintCallout(hit||{label:'Sample',index:chartScrub,t:s.t,e:s.e,v:s.v,a:s.a,pa:s.pa,kw:kw,ct:s.ct,mt:s.mt,faults:s.faults||''});
}
function scrubFromEvent(ev){
 if(!openLog||!openLog.samples.length)return;
 const canvas=$('logchart');
 const rect=canvas.getBoundingClientRect();
 const px=('touches'in ev&&ev.touches[0]?ev.touches[0].clientX:ev.clientX)-rect.left;
 const py=('touches'in ev&&ev.touches[0]?ev.touches[0].clientY:ev.clientY)-rect.top;
 const hit=chartHits.find(h=>Math.hypot(px-h.x,py-h.y)<=h.r);
 if(hit){jumpEvent(hit.ev);return}
 const ratio=Math.max(0,Math.min(1,px/Math.max(1,rect.width)));
 chartScrub=Math.round(ratio*(openLog.samples.length-1));
 drawChart();paintScrub();
}
function autoState(){return{autoRecord:autoRecord,recording:recording,paused:recPaused,live:liveReady()}}
function maybeAutoStart(){
 const plan=FDLog.applyAutoEvent(autoState(),'session-start');
 recPaused=plan.state.paused;
 if(plan.actions.start)startRecording({auto:true});
}
function maybeAutoStop(note){
 const plan=FDLog.applyAutoEvent(autoState(),'session-end');
 recPaused=plan.state.paused;
 if(plan.actions.stop)stopRecording(note,{auto:true});
}
async function startRecording(opts){
 if(recording)return;
 if(!liveReady()){$('recmsg').textContent='Start Demo mode or connect BLE before recording.';return}
 recPaused=false;
 recSession=FDLog.startSession(recMeta(),Date.now());
 recording=true;
 sampleNow();
 if(recIv)clearInterval(recIv);
 recIv=setInterval(sampleNow,FDLog.SAMPLE_MS);
 paintRec();
 $('recmsg').textContent=(opts&&opts.auto?'Auto-recording this run at 8 Hz.':'Recording at 8 Hz.')+' The red bar stays visible on every tab. Stop pauses this run.';
}
async function stopRecording(note,opts){
 if(!recording||!recSession)return;
 recording=false;
 if(recIv){clearInterval(recIv);recIv=null}
 const finished=FDLog.finishSession(recSession,Date.now());
 recSession=null;
 paintRec();
 if(!FDLog.shouldSaveLog(finished)){$('recmsg').textContent='No samples were captured, so nothing was saved.';return}
 try{
  const store=await openLogStore();
  await store.put(finished);
  await trimOldLogs(store);
  $('recmsg').textContent=(note||'Run saved.')+' '+finished.sampleCount+' samples.';
  if(!(opts&&opts.stay)){
   document.querySelector('nav button[data-t=log]').click();
   await showLog(finished.id);
  }else if($('t-log')&&$('t-log').classList.contains('on')){
   showLogList();
  }
 }catch(e){
  $('recmsg').textContent='Could not save the run in this browser.';
 }
}
async function deliverFile(file){
 if(navigator.canShare&&navigator.canShare({files:[file]})){
  try{await navigator.share({files:[file],title:file.name});return'shared'}catch(e){if(e&&e.name==='AbortError'){anchorDownload(file);return'saved'}}
 }
 anchorDownload(file);
 return'downloaded';
}

$('btRec').onclick=()=>{
 if(recording){
  const plan=FDLog.applyAutoEvent(autoState(),'user-stop');
  recPaused=plan.state.paused;
  stopRecording('Recording paused. Run saved.');
  return;
 }
 const plan=FDLog.applyAutoEvent(autoState(),'user-start');
 recPaused=plan.state.paused;
 if(plan.actions.start)startRecording();
 else startRecording();
};
if($('autorec')){
 $('autorec').checked=autoRecord;
 $('autorec').onchange=()=>{
  autoRecord=!!$('autorec').checked;
  localStorage.fd_autorecord=autoRecord?'1':'0';
  const plan=FDLog.applyAutoEvent(autoState(),autoRecord?'auto-on':'auto-off');
  autoRecord=plan.state.autoRecord;
  if(plan.actions.start)startRecording({auto:true});
  $('recmsg').textContent=autoRecord
   ?'Auto-record is on. Demo mode or a Bluetooth connection starts a log, and the run is saved when the session ends.'
   :'Auto-record is off. Use Start recording when you want a log.';
 };
}
$('btLogBack').onclick=()=>showLogList();
$('btLogClear').onclick=async()=>{
 if(!confirm('Delete every saved log in this browser?'))return;
 const store=await openLogStore();
 await store.clear();
 $('logmsg').textContent='All logs cleared.';
 showLogList();
};
$('btLogRename').onclick=async()=>{
 if(!openLog)return;
 const name=prompt('Rename this run',openLog.name);
 if(name==null)return;
 const trimmed=String(name).trim();
 if(!trimmed)return;
 openLog.name=trimmed.slice(0,80);
 const store=await openLogStore();
 await store.put(openLog);
 $('logtitle').textContent=openLog.name;
};
$('btLogDelete').onclick=async()=>{
 if(!openLog)return;
 if(!confirm('Delete this log?'))return;
 const store=await openLogStore();
 await store.remove(openLog.id);
 showLogList();
};
$('btLogCsv').onclick=async()=>{
 if(!openLog)return;
 const file=new File([FDLog.toCsv(openLog)],FDLog.csvFilename(openLog),{type:'text/csv'});
 const how=await deliverFile(file);
 $('logscrub').textContent='CSV '+how+': '+file.name;
};
$('btLogJson').onclick=async()=>{
 if(!openLog)return;
 const file=new File([JSON.stringify(FDLog.serializeLog(openLog),null,1)],FDLog.jsonFilename(openLog),{type:'application/json'});
 const how=await deliverFile(file);
 $('logscrub').textContent='JSON '+how+': '+file.name;
};
(function bindChart(){
 const canvas=$('logchart');
 if(!canvas)return;
 let dragging=false;
 const start=ev=>{dragging=true;scrubFromEvent(ev);ev.preventDefault()};
 const move=ev=>{if(!dragging)return;scrubFromEvent(ev);ev.preventDefault()};
 const end=()=>{dragging=false};
 canvas.addEventListener('pointerdown',start);
 canvas.addEventListener('pointermove',move);
 window.addEventListener('pointerup',end);
 canvas.addEventListener('touchstart',start,{passive:false});
 canvas.addEventListener('touchmove',move,{passive:false});
 window.addEventListener('touchend',end);
 window.addEventListener('resize',()=>{if(openLog)drawChart()});
})();
setInterval(paintRec,250);

document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>{
 document.querySelectorAll('.tab').forEach(x=>x.classList.remove('on'));
 document.querySelectorAll('nav button').forEach(x=>x.classList.remove('on'));
 $('t-'+b.dataset.t).classList.add('on');
 b.classList.add('on');
 if(b.dataset.t==='map')renderMap();
 if(b.dataset.t==='log'){if(openLog)showLog(openLog.id);else showLogList()}
});
if('serviceWorker'in navigator)navigator.serviceWorker.register('sw.js?v=21').catch(()=>{});
$('ver').textContent=APP_VER;
function applyTheme(next){
 theme=next==='light'?'light':'dark';
 document.documentElement.dataset.theme=theme==='light'?'light':'';
 localStorage.fd_theme=theme;
 const meta=document.querySelector('meta[name=theme-color]');
 if(meta)meta.content=theme==='light'?'#f4f7fb':'#0b0f14';
 if($('btTheme')){$('btTheme').textContent=theme==='light'?'Dark':'Daylight';$('btTheme').setAttribute('aria-pressed',theme==='light'?'true':'false')}
 if(openLog)drawChart();
}
function setDrive(on){
 driveOn=!!on;
 document.body.classList.toggle('drive',driveOn);
 if($('drive'))$('drive').hidden=!driveOn;
 if($('btDrive'))$('btDrive').textContent=driveOn?'Exit Drive':'Drive Mode';
 queueRender();
}
applyTheme(theme);
if($('btTheme'))$('btTheme').onclick=()=>applyTheme(theme==='light'?'dark':'light');
if($('btDrive'))$('btDrive').onclick=()=>setDrive(true);
if($('btDriveExit'))$('btDriveExit').onclick=()=>setDrive(false);
if($('alerts')){
 $('alerts').checked=alertsOn;
 $('alerts').onchange=()=>{alertsOn=!!$('alerts').checked;localStorage.fd_alerts=alertsOn?'1':'0';if(alertsOn)fireAlert('arm','warn')};
}
if($('btPeakReset'))$('btPeakReset').onclick=()=>{sessPeaks=FDRide.emptySessionPeaks();paintSession({v:S.v,a:S.a,pa:S.pa,kw:FDRide.powerKw(S.v,S.a),ct:S.ct,mt:S.mt})};
if($('btFaultClear'))$('btFaultClear').onclick=()=>{faultLog=[];lastFaultBits=0;paintFaultLog()};
document.querySelectorAll('.step').forEach(box=>{
 const input=$(box.dataset.step);if(!input)return;
 const delta=parseFloat(box.dataset.delta)||1;
 const bump=dir=>{
  const cur=parseFloat(input.value);const next=(Number.isFinite(cur)?cur:0)+dir*delta;
  const digits=String(delta).includes('.')?String(delta).split('.')[1].length:0;
  input.value=digits?next.toFixed(digits):String(Math.round(next));
  input.dispatchEvent(new Event('change'));
 };
 box.querySelectorAll('button').forEach(b=>b.onclick=()=>bump(+b.dataset.dir));
 input.addEventListener('click',()=>{input.readOnly=false;input.focus()});
 input.addEventListener('blur',()=>{input.readOnly=true});
});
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
if(location.hash.includes('fault')&&$('btDemoFault')&&!$('btDemoFault').hidden)$('btDemoFault').click();
if(location.hash.includes('light'))applyTheme('light');
if(location.hash.includes('drive'))setDrive(true);
if(location.hash.includes('prof')||location.hash.includes('map'))document.querySelector('nav button[data-t=map]').click();
if(location.hash.includes('set'))document.querySelector('nav button[data-t=set]').click();
if(location.hash.includes('log'))document.querySelector('nav button[data-t=log]').click();
openLogStore().then(store=>pruneExpiredLogs(store).then(()=>renderLogList())).catch(()=>{});
