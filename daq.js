
const $ = id => document.getElementById(id);
let mode='record', epoch=0, request=null, endpoint='', series=new Map(), events=[], cursor=null, axis='시간', xunit='s', title='', frame=0, start=null;
const note = text => { $('status').textContent=text; };
const channels=new Map((window.LO?.channels||[]).map(c=>[c.key,[c.name,c.unit||'']]));
const archive={V:['팩 전압','V'],I:['팩 전류','A'],P:['전력','kW'],E:['누적 에너지','kWh'],ay:['횡가속도','g'],ax:['종가속도','g'],s1:['서스펜션 변위 1',''],s2:['서스펜션 변위 2',''],rpm:['모터 회전수','rpm'],tm:['모터 온도','°C'],tb:['배터리 온도','°C'],glat:['GPS 위도','°'],glon:['GPS 경도','°']};
for(const [k,v] of Object.entries(archive))channels.set(k,v);
function stop(){epoch++;request?.abort();request=null}
function reset(label){pinned=false;series.clear();events=[];cursor=null;start=null;axis='시간';xunit='s';title=label;$('channel').replaceChildren();$('plot').hidden=true;$('eventPanel').hidden=true}
function choose(next){stop();mode=next;reset(next==='live'?'라이트온 실시간':'');$('pickers').hidden=true;for(const id of ['record','live','server'])$(id).hidden=id!==next;for(const b of $('tabs').querySelectorAll('button'))b.setAttribute('aria-pressed',String(b.dataset.mode===next));note({record:'팀 세션 폴더 또는 주행 파일을 선택하세요.',live:'차량 데이터 수신 대기 중',server:'팀 서버에 로그인한 뒤 세션을 불러오세요.'}[next]);if(next==='live')loadHistory();show()}
$('tabs').onclick=e=>{if(e.target.dataset.mode)choose(e.target.dataset.mode)};
function point(key,x,y,unit=''){if(!Number.isFinite(x)||(!Number.isFinite(y)&&y!==null))return;let s=series.get(key);if(!s){s={unit,xy:[]};series.set(key,s);$('channel').add(new Option(key,key))}s.xy.push([x,y]);if(mode==='live'&&s.xy.length>2400)s.xy.splice(0,400)}
function addEvent(s){events.push(s);if(events.length>80)events.shift()}
function show(){if(frame)return;frame=requestAnimationFrame(()=>{frame=0;draw();$('eventPanel').hidden=!events.length;$('notes').textContent=events.join('\n')})}
let pinned=false;
let chartRange=null;
const valuesPanel=document.createElement('div');
valuesPanel.className='cursor-values';
const release=document.createElement('button');
release.type='button';
release.textContent='커서 고정 해제';
release.hidden=true;
$('readout').after(release,valuesPanel);
function unpin(){
  pinned=false;
  cursor=null;
  show();
}
release.onclick=unpin;

function renderValues(focus){
  const fragment=document.createDocumentFragment();
  for(const [name,channel] of series){
    const item=document.createElement('span');
    const sample=channel.xy.find(([x])=>x===focus);
    const value=sample?.[1];
    item.textContent=name+'  '+(value==null?'—':Number(value.toFixed(3))+' '+channel.unit);
    fragment.append(item);
  }
  valuesPanel.replaceChildren(fragment);
  release.hidden=!pinned;
}
function draw(){if($('daqView').hidden)return;const s=series.get($('channel').value);$('plot').hidden=!s;if(!s)return;$('title').textContent=title;const cv=$('chart'),w=cv.clientWidth,h=cv.clientHeight,dpr=devicePixelRatio||1;cv.width=w*dpr;cv.height=h*dpr;const c=cv.getContext('2d');c.scale(dpr,dpr);const xy=s.xy;if(!xy.length)return;let min=Infinity,max=-Infinity,xmin=Infinity,xmax=-Infinity;for(const [x,y] of xy){xmin=Math.min(xmin,x);xmax=Math.max(xmax,x);if(y!==null){min=Math.min(min,y);max=Math.max(max,y)}}chartRange=[xmin,xmax];
if(!Number.isFinite(min)){min=0;max=0;}const l=60,r=w-15,top=18,bottom=h-35,X=x=>l+(x-xmin)/(xmax-xmin||1)*(r-l),Y=y=>max===min?(top+bottom)/2:bottom-(y-min)/(max-min)*(bottom-top);c.font='11px system-ui';for(let i=0;i<5;i++){const y=top+(bottom-top)*i/4;c.strokeStyle='#e5e8eb';c.beginPath();c.moveTo(l,y);c.lineTo(r,y);c.stroke();c.fillStyle='#6b7684';c.fillText((max-(max-min)*i/4).toFixed(2),2,y+4)}c.fillText(xmin.toFixed(1)+' '+xunit,l,h-8);c.textAlign='right';c.fillText(xmax.toFixed(1)+' '+xunit,r,h-8);c.strokeStyle='#3182f6';c.lineWidth=1.6;c.beginPath();let pen=false;
const target=cursor??xmax;
let nearest=xy[0][0];
for(const [x,y] of xy){
  if(Math.abs(x-target)<Math.abs(nearest-target))nearest=x;
  if(y===null){pen=false;continue}
  if(pen)c.lineTo(X(x),Y(y));else c.moveTo(X(x),Y(y));
  pen=true;
}
c.stroke();
const focus=pinned?cursor:nearest;
if(focus>=xmin&&focus<=xmax){
  c.strokeStyle='#475569';
  c.setLineDash([4,4]);
  c.beginPath();c.moveTo(X(focus),top);c.lineTo(X(focus),bottom);c.stroke();
}
$('readout').textContent=(pinned?'고정 · ':'')+axis+' '+Number(focus.toFixed(3))+' '+xunit+'  ·  — 해당 지점 표본 없음';
renderValues(focus);
}
function pointerAxis(event){
  const rect=$('chart').getBoundingClientRect();
  const fraction=Math.max(0,Math.min(1,(event.clientX-rect.left-60)/Math.max(1,rect.width-75)));
  return chartRange[0]+fraction*(chartRange[1]-chartRange[0]);
}
$('channel').onchange=show;
$('chart').onpointermove=e=>{
  if(pinned||!chartRange)return;
  cursor=pointerAxis(e);show();
};
$('chart').onclick=e=>{
  const xy=series.get($('channel').value)?.xy;
  if(!xy?.length||!chartRange)return;
  const target=pointerAxis(e);
  cursor=xy.reduce((best,[x])=>Math.abs(x-target)<Math.abs(best-target)?x:best,xy[0][0]);
  pinned=true;show();
};
window.addEventListener('resize',show);
function readSeries(d){if(!Array.isArray(d?.x?.values)||!Array.isArray(d.series))throw Error('LightOn DAQ 시계열 형식이 아닙니다.');axis=d.x.kind==='time'?'시간':'거리';xunit=d.x.unit||'';for(const ch of d.series){if(!Array.isArray(ch.values)||ch.values.length!==d.x.values.length)throw Error('채널과 축의 표본 개수가 다릅니다.');for(let i=0;i<ch.values.length;i++)point(ch.channel_id,d.x.values[i],ch.values[i],ch.unit)}if(!series.size)throw Error('표시 가능한 채널이 없습니다.')}

function channelPoint(key,time,value){const ch=channels.get(key);if(!ch||value==null||String(value).trim()==='')return;const n=Number(value);if(Number.isFinite(n))point(ch[0],time,n,ch[1])}
function loadHistory(){const hist=window.LO.history();const first=Object.entries(hist).filter(([k,h])=>channels.has(k)&&h?.length).map(([,h])=>h[0][0]);if(!first.length)return;start=Math.min(...first);for(const [k,h] of Object.entries(hist))for(const [t,v] of h)channelPoint(k,(t-start)/1000,v);note('피트 수신 기록 · '+series.size+'개 채널')}
window.addEventListener('lighton:frame',e=>{if(mode!=='live')return;const {time,values}=e.detail;start??=time;for(const [k,v] of Object.entries(values))channelPoint(k,(time-start)/1000,v);note('마지막 수신 '+new Date(time).toLocaleTimeString()+' · '+series.size+'개 채널');show()});
function parseCsv(text){const rows=[];let row=[],value='',quoted=false;for(let i=0;i<text.length;i++){const c=text[i];if(c==='"'){if(quoted&&text[i+1]==='"'){value+='"';i++}else quoted=!quoted}else if(!quoted&&c===','){row.push(value);value=''}else if(!quoted&&(c==='\n'||c==='\r')){if(c==='\r'&&text[i+1]==='\n')i++;row.push(value);rows.push(row);row=[];value=''}else value+=c}if(quoted)throw Error('CSV 따옴표 형식을 확인하세요.');if(row.length||value){row.push(value);rows.push(row)}return rows}
function readRows(rows){let count=0;for(const row of rows){if(row.t==null||String(row.t).trim()==='')continue;const raw=Number(row.t);const seconds=Number.isFinite(raw)?raw:Date.parse(row.t)/1000;if(!Number.isFinite(seconds))continue;start??=seconds;const t=seconds-start;for(const [k,v] of Object.entries(row))channelPoint(k,t,v);if(row.lap)addEvent(t.toFixed(1)+'초 · '+row.lap+'랩');count++}if(!series.size)throw Error('시간(t)과 차량 채널이 있는 주행 CSV를 선택하세요.');return count}
async function readFile(file,label){stop();const version=epoch;reset(label);try{if(file.size>64*1024*1024)throw Error('64 MB 이하 파일을 선택하세요.');const text=(await file.text()).replace(/^\uFEFF/,'');if(version!==epoch)return;if(file.name.toLowerCase().endsWith('.json'))readSeries(JSON.parse(text));else{const [head,...rows]=parseCsv(text);if(!head?.includes('t'))throw Error('시간(t) 열이 있는 주행 CSV를 선택하세요.');readRows(rows.map(row=>Object.fromEntries(head.map((k,i)=>[k,row[i]]))))}note(label+' · '+series.size+'개 채널')}catch(err){if(version===epoch){reset('');note(err.message)}}show()}
$('file').onchange=e=>{const file=e.target.files[0];if(file)readFile(file,file.name)};
let sessionFiles=[];
$('teamDir').onchange=async e=>{stop();const version=epoch;reset('');show();sessionFiles=[];$('teamChoice').hidden=true;$('teamSession').replaceChildren();try{const files=Array.from(e.target.files);const index=files.find(f=>f.name==='index.json');if(!index)throw Error('index.json이 있는 팀 data 폴더를 선택하세요.');const prefix=index.webkitRelativePath.slice(0,-index.name.length);const byPath=new Map(files.map(f=>[f.webkitRelativePath,f]));const sessions=JSON.parse(await index.text());if(version!==epoch)return;for(const s of sessions){const f=byPath.get(prefix+s.id+'.csv');if(!f)continue;const label=[s.date,s.start,s.kind].filter(Boolean).join(' · ')||s.id;$('teamSession').add(new Option(label,String(sessionFiles.length)));sessionFiles.push({f,label})}if(!sessionFiles.length)throw Error('세션 목록과 일치하는 CSV가 없습니다.');$('teamChoice').hidden=false;await readFile(sessionFiles[0].f,sessionFiles[0].label)}catch(err){if(version===epoch)note(err.message)}};
$('teamSession').onchange=()=>{const s=sessionFiles[Number($('teamSession').value)];if(s)readFile(s.f,s.label)};
$('pitReview').onclick=()=>{stop();reset('현재 녹화');try{const rows=window.LO.rec();if(!rows.length)throw Error('피트에서 주행을 녹화한 뒤 다시 열어주세요.');const count=readRows(rows);note(count+'행 · '+series.size+'개 채널')}catch(err){note(err.message)}show()};
$('sample').onclick=()=>{stop();reset('합성 예제');const rows=Array.from({length:181},(_,i)=>i/3);readSeries({x:{kind:'time',unit:'s',values:rows},series:[{channel_id:'팩 전류',unit:'A',values:rows.map(t=>52+42*Math.sin(t/3)+12*Math.sin(t))},{channel_id:'팩 전압',unit:'V',values:rows.map(t=>305-4*Math.sin(t/3))}]});note('합성 예제 · 60초 · 2개 채널');show()};
async function api(path,signal){const res=await fetch(endpoint+path,{credentials:'include',signal,headers:{Accept:'application/json'}});if(!res.ok)throw Error(res.status===401||res.status===403?'팀 계정으로 서버에 로그인한 뒤 다시 시도하세요.':'DAQ 서버 응답 '+res.status);if(!res.headers.get('content-type')?.includes('json'))throw Error('DAQ API의 JSON 응답을 확인하세요.');return res.json()}
let sessions=[];function pending(){if(request)request.abort();request=new AbortController();return request.signal}function apiError(e,signal){if(!signal.aborted)note(e instanceof TypeError?'서버 주소, 로그인 상태와 CORS 설정을 확인하세요.':e.message)}
async function loadChannel(){const s=sessions.find(s=>s.sid===$('session').value);if(!s)return;const signal=pending();reset(s.title||s.name||s.sid);show();try{const q=new URLSearchParams({ch:$('remoteChannel').value,x:'time',max_points:'2000'});const d=await api('/api/sessions/'+encodeURIComponent(s.sid)+'/series?'+q,signal);if(signal.aborted)return;readSeries(d);note([s.car,s.discipline,s.laps==null?'':s.laps+'랩',(s.data_status||[]).filter(b=>b.status==='warn').map(b=>b.title+' 주의').join(', ')].filter(Boolean).join(' · '));show()}catch(e){apiError(e,signal)}}
async function loadSession(){const signal=pending();reset('');show();$('remoteChannel').replaceChildren();try{const channels=await api('/api/sessions/'+encodeURIComponent($('session').value)+'/channels',signal);if(signal.aborted)return;for(const c of channels)$('remoteChannel').add(new Option(c.label+(c.unit?' ('+c.unit+')':''),c.channel_id));if(!channels.length){note('이 세션에는 조회할 채널이 없습니다.');return}await loadChannel()}catch(e){apiError(e,signal)}}
$('apiForm').onsubmit=async e=>{e.preventDefault();stop();reset('');show();$('pickers').hidden=true;const signal=pending();try{const url=new URL($('origin').value);if(url.protocol!=='https:'||url.username||url.password)throw Error('팀 서버의 HTTPS 주소를 입력하세요.');endpoint=url.origin;note('세션 목록을 읽는 중…');sessions=await api('/api/sessions',signal);if(signal.aborted)return;if(!Array.isArray(sessions))throw Error('DAQ 세션 목록 형식을 확인하세요.');$('session').replaceChildren();for(const s of sessions)$('session').add(new Option(s.title||s.name||s.sid,s.sid));if(!sessions.length){note('서버에 등록된 세션이 없습니다.');return}$('pickers').hidden=false;await loadSession()}catch(e){apiError(e,signal)}};$('session').onchange=loadSession;$('remoteChannel').onchange=loadChannel;

window.addEventListener('hashchange',()=>{if(location.hash==='#daq')show()});
