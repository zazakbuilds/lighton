
/* Monolith protocol decoder, adapted from web/src/service/protocol.js.
This project is licensed under a dual license model:

1. For non-commercial use:

   -----------------------------------------------------------------------------
   "THE BEER-WARE LICENSE" (Revision 42):
   luftaquila wrote this project. As long as you retain this notice,
   you can do whatever you want with this stuff. If we meet someday,
   and you think this stuff is worth it, you can buy me a beer in return.
   -----------------------------------------------------------------------------

2. For commercial use:
   You must obtain a separate commercial license from the author.
   Please contact mail@luftaquila.io for commercial licensing options.
*/
const PROTOCOL_VERSION = 1;
const LOG_MAGIC = 0xae;
const LOG_SIZE = 24;

const LOG_TYPE = ['INVALID', 'BOOT', 'CAN', 'GPS', 'ANALOG', 'DIGITAL', 'GYROSCOPE', 'SYSTEM', 'USER_EVENT'];

const LOG_POS = {
    MAGIC: 0,
    TYPE: 1,
    CHECKSUM: 2,
    TIMESTAMP: 4,
    BOOT: {
        PROTOCOL_VERSION: 8,
        _RESERVED: 9,
        MAC: 10,
        BOOT_TIME: 16
    },
    CAN: {
        ID: 8,
        EXTENDED: 12,
        REMOTE: 13,
        LEN: 14,
        _RESERVED: 15,
        DATA: 16
    },
    GPS: {
        LATITUDE: 8,
        LONGITUDE: 12,
        LAT_DIR: 16,
        LON_DIR: 17,
        _RESERVED: 18,
        SPEED: 20,
        COURSE: 22
    },
    ANALOG: {
        AIN1: 8,
        AIN2: 10,
        AIN3: 12,
        AIN4: 14,
        AIN5: 16,
        AIN6: 18,
        VOLTAGE: 20,
        TEMPERATURE: 22
    },
    DIGITAL: {
        DIN1: 8,
        DIN2: 12,
        DIN3: 16,
        DIN4: 20
    },
    GYRO: {
        ACCEL_X: 8,
        ACCEL_Y: 10,
        ACCEL_Z: 12,
        TEMPERATURE: 14,
        GYRO_X: 16,
        GYRO_Y: 18,
        GYRO_Z: 20,
        _RESERVED: 22
    },
    SYS: {
        MSG: 8
    },
    USER: {
        MSG: 8
    }
};

const NVS_POS = {
    WIFI: {
        MAC: 0,
        MACADDR: 6,
        SSID: 24,
        PASSWD: 56
    },
    DEVICE: {
        SERVER: 88,
        NAME: 152,
        KEY: 184,
        TZ: 216,
        INTV: 256
    },
    EN: {
        CAN: 260,
        GPS: 261,
        ANALOG: 262,
        DIGITAL: 263
    },
    CAN: {
        BPS: 264,
        FILTER: 268,
        MASK: 272
    },
    GPS: {
        DEV: 276
    }
};

const LOGBUF_POS = {
    TIMESTAMP: 0,
    STATE: 4,
    GPS: 8,
    GYRO: 32,
    ANALOG: 56,
    DIGITAL: 80
};

const STATE = ['CORE', 'NVS', 'RTC', 'SD', 'WIFI', 'MQTT', 'CAN', 'GPS', 'ANALOG', 'DIGITAL', 'GYRO'];
const STATE_COMPONENT_MAX = 12;

function parse(buf) {
    const logs = {
        ok: 0,
        error: [],
        data: [],
        header: null,
        latest: null
    };

    let i = 0;
    let header = false;

    while (i < buf.length) {
        let ret;
        try {
            ret = parse_log(buf.slice(i, i + LOG_SIZE));
        } catch (e) {
            logs.error.push(`#${i}: ${e.message}`);

            do {
                i++;
            } while (i < buf.length && buf[i] !== LOG_MAGIC);

            continue;
        }

        if (!header && i === 0 && ret.type !== 'BOOT') {
            logs.error.push(`#${i}: No valid header found`);
            i += LOG_SIZE;
            continue;
        }

        if (ret.type === 'BOOT') {
            if (header) {
                logs.error.push(`#${i}: Multiple headers found`);
                i += LOG_SIZE;
                continue;
            } else if (ret.boot.protocol_version !== PROTOCOL_VERSION) {
                logs.error.push(`#${i}: Unsupported protocol version ${ret.boot.protocol_version}`);
                i += LOG_SIZE;
                continue;
            } else {
                header = true;
                logs.header = ret;
            }
        } else {
            logs.data.push(ret);
            logs.latest = ret;
            logs.ok++;
        }

        i += LOG_SIZE;
    }

    return logs;
}

function parse_cfg(buf) {
    return {
        wifi: {
            mac: to_string(buf, NVS_POS.WIFI.MACADDR, NVS_POS.WIFI.SSID),
            ssid: to_string(buf, NVS_POS.WIFI.SSID, NVS_POS.WIFI.PASSWD),
            passwd: to_string(buf, NVS_POS.WIFI.PASSWD, NVS_POS.DEVICE.SERVER)
        },
        device: {
            server: to_string(buf, NVS_POS.DEVICE.SERVER, NVS_POS.DEVICE.NAME),
            name: to_string(buf, NVS_POS.DEVICE.NAME, NVS_POS.DEVICE.KEY),
            key: to_string(buf, NVS_POS.DEVICE.KEY, NVS_POS.DEVICE.TZ),
            tz: to_string(buf, NVS_POS.DEVICE.TZ, NVS_POS.EN.CAN),
            intv: to_uint(32, buf, NVS_POS.DEVICE.INTV)
        },
        en: {
            can: to_uint(8, buf, NVS_POS.EN.CAN),
            gps: to_uint(8, buf, NVS_POS.EN.GPS),
            analog: to_uint(8, buf, NVS_POS.EN.ANALOG),
            digital: to_uint(8, buf, NVS_POS.EN.DIGITAL)
        },
        can: {
            bps: to_uint(8, buf, NVS_POS.CAN.BPS),
            filter: to_uint(32, buf, NVS_POS.CAN.FILTER),
            mask: to_uint(32, buf, NVS_POS.CAN.MASK)
        },
        gps: {
            dev: to_uint(8, buf, NVS_POS.GPS.DEV)
        }
    };
}

function parse_log(buf) {
    const log = {
        magic: to_uint(8, buf, LOG_POS.MAGIC),
        type: LOG_TYPE[buf[LOG_POS.TYPE]],
        checksum: to_uint(16, buf, LOG_POS.CHECKSUM),
        timestamp: to_uint(32, buf, LOG_POS.TIMESTAMP)
    };

    if (log.magic !== LOG_MAGIC) {
        throw new Error('log magic failure');
    }

    if (!validate_checksum(buf)) {
        throw new Error('log checksum failure');
    }

    switch (log.type) {
        case 'BOOT':
            log.boot = {
                protocol_version: to_uint(8, buf, LOG_POS.BOOT.PROTOCOL_VERSION),
                mac: Array.from(buf.slice(LOG_POS.BOOT.MAC, LOG_POS.BOOT.MAC + 6))
                    .map((b) => b.toString(16).padStart(2, '0'))
                    .join(':')
                    .toUpperCase(),
                boot_time: to_uint(64, buf, LOG_POS.BOOT.BOOT_TIME)
            };
            break;

        case 'CAN':
            log.can = {
                id: to_uint(32, buf, LOG_POS.CAN.ID),
                extended: to_uint(8, buf, LOG_POS.CAN.EXTENDED),
                remote: to_uint(8, buf, LOG_POS.CAN.REMOTE),
                len: to_uint(8, buf, LOG_POS.CAN.LEN)
            };
            log.can.data = buf.slice(LOG_POS.CAN.DATA, LOG_POS.CAN.DATA + log.can.len);
            break;

        case 'GPS':
            const lat = to_uint(32, buf, LOG_POS.GPS.LATITUDE) / 10000000;
            const lon = to_uint(32, buf, LOG_POS.GPS.LONGITUDE) / 10000000;
            log.gps = {
                latitude: Math.floor(lat) + ((lat % 1) * 100) / 60,
                longitude: Math.floor(lon) + ((lon % 1) * 100) / 60,
                lat_dir: to_string(buf, LOG_POS.GPS.LAT_DIR, LOG_POS.GPS.LAT_DIR + 1),
                lon_dir: to_string(buf, LOG_POS.GPS.LON_DIR, LOG_POS.GPS.LON_DIR + 1),
                speed: to_uint(16, buf, LOG_POS.GPS.SPEED) / 100,
                course: to_uint(16, buf, LOG_POS.GPS.COURSE) / 100
            };
            break;

        case 'ANALOG':
            log.analog = {
                ain1: to_int(16, buf, LOG_POS.ANALOG.AIN1),
                ain2: to_int(16, buf, LOG_POS.ANALOG.AIN2),
                ain3: to_int(16, buf, LOG_POS.ANALOG.AIN3),
                ain4: to_int(16, buf, LOG_POS.ANALOG.AIN4),
                ain5: to_int(16, buf, LOG_POS.ANALOG.AIN5),
                ain6: to_int(16, buf, LOG_POS.ANALOG.AIN6),
                voltage: to_int(16, buf, LOG_POS.ANALOG.VOLTAGE),
                temperature: to_int(16, buf, LOG_POS.ANALOG.TEMPERATURE)
            };
            break;

        case 'DIGITAL':
            log.digital = {
                din1: to_uint(32, buf, LOG_POS.DIGITAL.DIN1),
                din2: to_uint(32, buf, LOG_POS.DIGITAL.DIN2),
                din3: to_uint(32, buf, LOG_POS.DIGITAL.DIN3),
                din4: to_uint(32, buf, LOG_POS.DIGITAL.DIN4)
            };
            break;

        case 'GYROSCOPE':
            log.gyro = {
                accel_x: to_int(16, buf, LOG_POS.GYRO.ACCEL_X),
                accel_y: to_int(16, buf, LOG_POS.GYRO.ACCEL_Y),
                accel_z: to_int(16, buf, LOG_POS.GYRO.ACCEL_Z),
                temperature: to_int(16, buf, LOG_POS.GYRO.TEMPERATURE),
                gyro_x: to_int(16, buf, LOG_POS.GYRO.GYRO_X),
                gyro_y: to_int(16, buf, LOG_POS.GYRO.GYRO_Y),
                gyro_z: to_int(16, buf, LOG_POS.GYRO.GYRO_Z)
            };
            break;

        case 'SYSTEM':
            log.sys = { msg: to_string(buf, LOG_POS.SYS.MSG, LOG_POS.SYS.MSG + 16) };
            break;

        case 'USER_EVENT':
            log.user = { msg: to_string(buf, LOG_POS.USER.MSG, LOG_POS.USER.MSG + 16) };
            break;

        case 'INVALID':
        default:
            throw new Error('log type failure');
    }

    return log;
}

function parse_state_bit(value, component) {
    component = STATE.indexOf(component);

    if (value & (1 << (component + STATE_COMPONENT_MAX))) {
        return 'FATAL';
    } else if (value & (1 << component)) {
        return 'ERROR';
    } else {
        return 'OK';
    }
}

function parse_logbuf(buf) {
    const state = to_uint(32, buf, LOGBUF_POS.STATE);

    const logbuf = {
        timestamp: to_uint(32, buf, LOGBUF_POS.TIMESTAMP),
        state: {
            core: parse_state_bit(state, 'CORE'),
            nvs: parse_state_bit(state, 'NVS'),
            rtc: parse_state_bit(state, 'RTC'),
            sd: parse_state_bit(state, 'SD'),
            wifi: parse_state_bit(state, 'WIFI'),
            mqtt: parse_state_bit(state, 'MQTT'),
            can: parse_state_bit(state, 'CAN'),
            gps: parse_state_bit(state, 'GPS'),
            analog: parse_state_bit(state, 'ANALOG'),
            digital: parse_state_bit(state, 'DIGITAL'),
            gyro: parse_state_bit(state, 'GYRO')
        }
    };

    try {
        logbuf.gps = parse_log(buf.slice(LOGBUF_POS.GPS, LOGBUF_POS.GPS + LOG_SIZE));
    } catch (e) {
        if (buf[LOGBUF_POS.GPS] !== 0) {
            console.error(`GPS: ${e}`);
            console.error(buf.slice(LOGBUF_POS.GPS, LOGBUF_POS.GPS + LOG_SIZE));
        }
    }

    try {
        logbuf.gyro = parse_log(buf.slice(LOGBUF_POS.GYRO, LOGBUF_POS.GYRO + LOG_SIZE));
    } catch (e) {
        if (buf[LOGBUF_POS.GYRO] !== 0) {
            console.error(`GYRO: ${e}`);
            console.error(buf.slice(LOGBUF_POS.GYRO, LOGBUF_POS.GYRO + LOG_SIZE));
        }
    }

    try {
        logbuf.analog = parse_log(buf.slice(LOGBUF_POS.ANALOG, LOGBUF_POS.ANALOG + LOG_SIZE));
    } catch (e) {
        if (buf[LOGBUF_POS.ANALOG] !== 0) {
            console.error(`ANALOG: ${e}`);
            console.error(buf.slice(LOGBUF_POS.ANALOG, LOGBUF_POS.ANALOG + LOG_SIZE));
        }
    }

    try {
        logbuf.digital = parse_log(buf.slice(LOGBUF_POS.DIGITAL, LOGBUF_POS.DIGITAL + LOG_SIZE));
    } catch (e) {
        if (buf[LOGBUF_POS.DIGITAL] !== 0) {
            console.error(`DIGITAL: ${e}`);
            console.error(buf.slice(LOGBUF_POS.DIGITAL, LOGBUF_POS.DIGITAL + LOG_SIZE));
        }
    }

    return logbuf;
}

function validate_checksum(buf) {
    const original = to_uint(16, buf, LOG_POS.CHECKSUM);
    buf[LOG_POS.CHECKSUM] = 0;
    buf[LOG_POS.CHECKSUM + 1] = 0;

    let checksum = 0;

    for (let i = 0; i < LOG_SIZE; i += 4) {
        checksum ^= to_uint(32, buf, i);
    }

    checksum = ((checksum & 0xffff) + (checksum >>> 16)) & 0xffff;

    if (checksum === original) {
        return true;
    } else {
        console.warn(`Checksum mismatch: expected ${original}, got ${checksum}`);
        return false;
    }
}

const convert = {
    adc_to_v: (v) => (v / (1 << 15)) * 4.096, // +-4.096V FSR
    accel_to_g: (v) => (v / (1 << 15)) * 8, // +-8g FSR
    gyro_to_dps: (v) => (v / (1 << 15)) * 500,
    can_byte: (v, start, end, endian) => to_uint((end - start + 1) * 8, v, start, endian === 'big'),
    can_bit: (v, start, end) => Number((new DataView(v.buffer, v.byteOffset, 8).getBigUint64(0, true) >> BigInt(start)) & ((1n << BigInt(end - start + 1)) - 1n))
};

function can_filter_match(data, filter, mask) {
    for (let i = 0; i < mask.length; i++) {
        if ((data[i] & mask[i]) !== (filter[i] & mask[i])) return false;
    }
    return true;
}

function parse_hex_bytes(hex) {
    const padded = hex.length % 2 ? '0' + hex : hex;
    return Uint8Array.from({ length: padded.length / 2 }, (_, i) => parseInt(padded.slice(i * 2, i * 2 + 2), 16));
}

function to_string(buffer, start, end) {
    const str = String.fromCharCode(...buffer.slice(start, end));
    const nl = str.indexOf('\u0000');
    return nl === -1 ? str : str.slice(0, nl);
}

function to_uint(bit, buffer, start, be = false) {
    if (bit <= 0 || bit & (bit - 1 !== 0)) {
        throw new Error('Invalid bit count: bit must be a power of two');
    }

    let ret = 0;

    for (let i = 0; i < bit / 8; i++) {
        const idx = be ? start + bit / 8 - 1 - i : start + i;
        ret += buffer[idx] * Math.pow(2, i * 8);
    }

    return ret >>> 0;
}

function to_int(bit, buffer, start) {
    return signed(to_uint(bit, buffer, start), bit);
}

function signed(value, bit) {
    return value > Math.pow(2, bit - 1) - 1 ? value - Math.pow(2, bit) : value;
}

function to_float(buffer, start) {
    return new DataView(buffer.buffer, buffer.byteOffset + start, 4).getFloat32(0, true); // little endian
}


const $=id=>document.getElementById(id);
let mode='record', epoch=0, client=null, request=null, endpoint='', series=new Map(), events=[], canCounts=new Map(), cursor=null, axis='시간', xunit='s', title='', frame=0, liveSamples=0, latestTime=null;
const note=s=>{$('status').textContent=s};
function stop(){epoch++; if(request)request.abort(); request=null; if(client){const old=client;client=null;old.end(true)} }
function reset(label){series.clear();events=[];canCounts.clear();cursor=null;latestTime=null;axis='시간';xunit='s';title=label;liveSamples=0;$('channel').replaceChildren();$('plot').hidden=true;$('eventPanel').hidden=true;}
function choose(m){stop();mode=m;reset('');$('pickers').hidden=true;for(const id of ['record','live','server'])$(id).hidden=id!==m;for(const b of $('tabs').querySelectorAll('button'))b.setAttribute('aria-pressed',String(b.dataset.mode===m));note({record:'주행 파일을 선택하거나 합성 예제를 열어보세요.',live:'팀 브로커의 장치 이름과 수신 권한이 필요합니다.',server:'팀 서버에서 먼저 로그인하세요. 다른 도메인의 서버는 이 사이트의 인증된 요청을 허용해야 합니다.'}[m])}
$('tabs').onclick=e=>{if(e.target.dataset.mode)choose(e.target.dataset.mode)};
function point(key,x,y,unit=''){if(!Number.isFinite(x)||(!Number.isFinite(y)&&y!==null))return;let s=series.get(key);if(!s){s={unit,xy:[]};series.set(key,s);$('channel').add(new Option(key,key))}s.xy.push([x,y]);if(mode==='live'&&s.xy.length>2400)s.xy.splice(0,400)}
function addEvent(s){events.push(s);if(events.length>80)events.shift()}
function ingest(r){if(!Number.isFinite(r.timestamp))return;const t=r.timestamp/1000;const name=r.type;const obj=r[{GPS:'gps',GYROSCOPE:'gyro',ANALOG:'analog',DIGITAL:'digital',CAN:'can',SYSTEM:'sys',USER_EVENT:'user'}[name]]||r;
 if(name==='CAN'){const id=Number(obj.id);if(Number.isInteger(id))canCounts.set(id,(canCounts.get(id)||0)+1);return}
 if(name==='USER_EVENT'||name==='SYSTEM'){addEvent(t.toFixed(2)+' s · '+String(obj.msg??''));return}
 if(!['GPS','GYROSCOPE','ANALOG','DIGITAL'].includes(name))return;
 for(const [key,value] of Object.entries(obj)){if(!Number.isFinite(value)||['timestamp','type'].includes(key))continue;let v=value,unit='';if(key.startsWith('accel_')){v=convert.accel_to_g(v);unit='g'}else if(key.startsWith('gyro_')){v=convert.gyro_to_dps(v);unit='°/s'}else if(key==='speed')unit='km/h';else if(key==='latitude'||key==='longitude'||key==='course'){unit='°';if((key==='latitude'&&obj.lat_dir==='S')||(key==='longitude'&&obj.lon_dir==='W'))v=-v}else if(key.startsWith('ain')){v=convert.adc_to_v(v);unit='V'}else unit='raw';point(name+' · '+key,t,v,unit)} }
function show(){if(frame)return;frame=requestAnimationFrame(()=>{frame=0;draw();const lines=events.concat(Array.from(canCounts,([id,n])=>'CAN 0x'+id.toString(16).toUpperCase()+' · '+n+' frames'));$('eventPanel').hidden=!lines.length;$('notes').textContent=lines.join('\n')})}
function draw(){if($('daqView').hidden)return;const s=series.get($('channel').value);$('plot').hidden=!s;if(!s)return;$('title').textContent=title;const cv=$('chart'),w=cv.clientWidth,h=cv.clientHeight,dpr=devicePixelRatio||1;cv.width=w*dpr;cv.height=h*dpr;const c=cv.getContext('2d');c.scale(dpr,dpr);const xy=s.xy;if(!xy.length)return;let min=Infinity,max=-Infinity,xmin=Infinity,xmax=-Infinity;for(const [x,y] of xy){xmin=Math.min(xmin,x);xmax=Math.max(xmax,x);if(y!==null){min=Math.min(min,y);max=Math.max(max,y)}}if(!Number.isFinite(min)){ $('readout').textContent='유효 표본 없음';return }const l=60,r=w-15,top=18,bottom=h-35,X=x=>l+(x-xmin)/(xmax-xmin||1)*(r-l),Y=y=>max===min?(top+bottom)/2:bottom-(y-min)/(max-min)*(bottom-top);c.font='11px system-ui';for(let i=0;i<5;i++){const y=top+(bottom-top)*i/4;c.strokeStyle='#e5e8eb';c.beginPath();c.moveTo(l,y);c.lineTo(r,y);c.stroke();c.fillStyle='#6b7684';c.fillText((max-(max-min)*i/4).toFixed(2),2,y+4)}c.fillText(xmin.toFixed(1)+' '+xunit,l,h-8);c.textAlign='right';c.fillText(xmax.toFixed(1)+' '+xunit,r,h-8);c.strokeStyle='#3182f6';c.lineWidth=1.6;c.beginPath();let pen=false,nearest=null;const focus=cursor===null?xmax:xmin+cursor*(xmax-xmin);for(const [x,y] of xy){if(y===null){pen=false;continue}if(pen)c.lineTo(X(x),Y(y));else c.moveTo(X(x),Y(y));pen=true;if(!nearest||Math.abs(x-focus)<Math.abs(nearest[0]-focus))nearest=[x,y]}c.stroke();if(nearest){const [x,y]=nearest;c.fillStyle='#191f28';c.beginPath();c.arc(X(x),Y(y),3,0,Math.PI*2);c.fill();$('readout').textContent=axis+' '+x.toFixed(2)+' '+xunit+'　 /　'+y.toFixed(3)+' '+s.unit}}
$('channel').onchange=show;$('chart').onpointermove=e=>{const rect=e.currentTarget.getBoundingClientRect();cursor=Math.max(0,Math.min(1,(e.clientX-rect.left-60)/(rect.width-75)));show()};window.addEventListener('resize',show);
function readSeries(d){if(!Array.isArray(d?.x?.values)||!Array.isArray(d.series))throw Error('LightOn DAQ 시계열 형식이 아닙니다.');axis=d.x.kind==='time'?'시간':'거리';xunit=d.x.unit||'';for(const ch of d.series){if(!Array.isArray(ch.values)||ch.values.length!==d.x.values.length)throw Error('채널과 축의 표본 개수가 다릅니다.');for(let i=0;i<ch.values.length;i++)point(ch.channel_id,d.x.values[i],ch.values[i],ch.unit)}if(!series.size)throw Error('표시 가능한 채널이 없습니다.')}
$('file').onchange=async e=>{const file=e.target.files[0];if(!file)return;stop();const v=epoch;reset(file.name);show();note('기록을 읽는 중…');try{if(file.size>64*1024*1024)throw Error('64 MB 이하로 나눈 파일을 선택하세요.');const ext=file.name.split('.').pop().toLowerCase();let warnings=0;if(ext==='log'){const buf=new Uint8Array(await file.arrayBuffer());if(v!==epoch)return;const data=parse(buf);if(!data.header)throw Error('유효한 Monolith V2 부트 헤더가 없습니다.');warnings=data.error.length;for(const row of data.data)ingest(row)}else{const text=await file.text();if(v!==epoch)return;if(ext==='json')readSeries(JSON.parse(text));else if(ext==='jsonl'){for(const row of text.split(/\r?\n/)){if(row.trim())ingest(JSON.parse(row))}}else throw Error('지원하지 않는 파일 형식입니다.')}if(!series.size&&!events.length&&!canCounts.size)throw Error('표시할 기록이 없습니다.');note(file.name+' · '+series.size+'개 채널'+(warnings?' · 디코더 경고 '+warnings+'건':''));show()}catch(e){if(v===epoch){reset('');show();note(e.message)}}};
$('sample').onclick=()=>{stop();reset('합성 예제');const rows=Array.from({length:181},(_,i)=>i/3);readSeries({x:{kind:'time',unit:'s',values:rows},series:[{channel_id:'팩 전류',unit:'A',values:rows.map(t=>52+42*Math.sin(t/3)+12*Math.sin(t))},{channel_id:'팩 전압',unit:'V',values:rows.map(t=>305-4*Math.sin(t/3))}]});note('합성 예제 · 60초 · 2개 채널');show()};
async function api(path,signal){const res=await fetch(endpoint+path,{credentials:'include',signal,headers:{Accept:'application/json'}});if(!res.ok)throw Error(res.status===401||res.status===403?'팀 계정으로 서버에 로그인한 뒤 다시 시도하세요.':'DAQ 서버 응답 '+res.status);if(!res.headers.get('content-type')?.includes('json'))throw Error('DAQ API의 JSON 응답을 확인하세요.');return res.json()}
let sessions=[];function pending(){if(request)request.abort();request=new AbortController();return request.signal}function apiError(e,signal){if(!signal.aborted)note(e instanceof TypeError?'서버 주소, 로그인 상태와 CORS 설정을 확인하세요.':e.message)}
async function loadChannel(){const s=sessions.find(s=>s.sid===$('session').value);if(!s)return;const signal=pending();reset(s.title||s.name||s.sid);show();try{const q=new URLSearchParams({ch:$('remoteChannel').value,x:'time',max_points:'2000'});const d=await api('/api/sessions/'+encodeURIComponent(s.sid)+'/series?'+q,signal);if(signal.aborted)return;readSeries(d);note([s.car,s.discipline,s.laps==null?'':s.laps+'랩',(s.data_status||[]).filter(b=>b.status==='warn').map(b=>b.title+' 주의').join(', ')].filter(Boolean).join(' · '));show()}catch(e){apiError(e,signal)}}
async function loadSession(){const signal=pending();reset('');show();$('remoteChannel').replaceChildren();try{const channels=await api('/api/sessions/'+encodeURIComponent($('session').value)+'/channels',signal);if(signal.aborted)return;for(const c of channels)$('remoteChannel').add(new Option(c.label+(c.unit?' ('+c.unit+')':''),c.channel_id));if(!channels.length){note('이 세션에는 조회할 채널이 없습니다.');return}await loadChannel()}catch(e){apiError(e,signal)}}
$('apiForm').onsubmit=async e=>{e.preventDefault();stop();reset('');show();$('pickers').hidden=true;const signal=pending();try{const url=new URL($('origin').value);if(url.protocol!=='https:'||url.username||url.password)throw Error('팀 서버의 HTTPS 주소를 입력하세요.');endpoint=url.origin;note('세션 목록을 읽는 중…');sessions=await api('/api/sessions',signal);if(signal.aborted)return;if(!Array.isArray(sessions))throw Error('DAQ 세션 목록 형식을 확인하세요.');$('session').replaceChildren();for(const s of sessions)$('session').add(new Option(s.title||s.name||s.sid,s.sid));if(!sessions.length){note('서버에 등록된 세션이 없습니다.');return}$('pickers').hidden=false;await loadSession()}catch(e){apiError(e,signal)}};$('session').onchange=loadSession;$('remoteChannel').onchange=loadChannel;
let libraryLoad=null;function mqttLibrary(){if(window.mqtt)return Promise.resolve();if(!libraryLoad)libraryLoad=new Promise((resolve,reject)=>{const el=document.createElement('script');el.src='https://cdnjs.cloudflare.com/ajax/libs/mqtt/5.10.4/mqtt.min.js';el.integrity='sha512-U6juml/sd5ivQOO5Nmd3IB8DUgRYRJ3whk/+oxaOJHyA9WtXXl3p42YoevQ7/PnuZR1Oir607H3A/+AjQ/gWug==';el.crossOrigin='anonymous';el.onload=resolve;el.onerror=()=>{libraryLoad=null;el.remove();reject(Error('MQTT 라이브러리 로드 실패'))};document.head.append(el)});return libraryLoad}
$('broker').onsubmit=async e=>{e.preventDefault();stop();const v=epoch;reset('실시간 수신');show();try{const url=new URL($('wss').value),device=$('device').value.trim();if(url.protocol!=='wss:'||url.username||url.password||!device||/[+#/]/.test(device))throw Error('WSS 주소와 단일 장치 이름을 확인하세요.');note('브로커 연결 중…');await mqttLibrary();if(v!==epoch)return;const base=device+'/d';client=window.mqtt.connect(url.href,{username:device,password:$('key').value,reconnectPeriod:0,connectTimeout:10000});$('key').value='';client.on('connect',()=>{if(v!==epoch)return;client.subscribe([base,base+'/can'],{qos:0},(err,granted)=>{if(v!==epoch)return;note(err||!granted?.length||granted.some(x=>x.qos===128)?'구독 권한을 확인하세요.':'브로커 연결됨 · 첫 차량 프레임 대기 중')})});client.on('message',(topic,msg)=>{if(v!==epoch)return;try{if(topic===base&&msg.length>=104){const packet=parse_logbuf(new Uint8Array(msg));if(latestTime!==null&&packet.timestamp<latestTime)reset('실시간 수신');latestTime=packet.timestamp;for(const k of ['analog','digital','gps','gyro'])if(packet[k])ingest(packet[k])}else if(topic===base+'/can'){for(let i=0;i+24<=msg.length;i+=24)ingest(parse_log(new Uint8Array(msg.slice(i,i+24))))}else return;liveSamples++;if(liveSamples===1||liveSamples%10===0)note('수신 '+liveSamples+'프레임 · 마지막 수신 '+new Date().toLocaleTimeString());show()}catch{note('수신 프레임 형식 또는 체크섬을 확인하세요.')}});client.on('error',()=>{if(v===epoch)note('브로커 주소와 장치 자격 증명을 확인하세요.')});client.on('close',()=>{if(v===epoch)note('연결 종료 · 수신한 기록은 화면에서 확인할 수 있습니다.')})}catch(e){if(v===epoch)note(e.message)}};$('disconnect').onclick=()=>{stop();note('연결을 종료했습니다.')};

window.addEventListener('hashchange',()=>{if(location.hash==='#daq')show()});
