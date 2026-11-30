/* LightOn 리플레이: 영상(MP4, 고프로) + 주행 데이터(CSV 또는 지금 세션)를 같은 시각으로 재생.
 * 맞추기 세 가지
 *   1) GPS   : 고프로 영상 안의 GPMF 텔레메트리(GPS9 또는 GPSU)에서 UTC를 읽어 자동으로 (HERO9~11, 13 등 GPS 있는 모델)
 *   2) 카메라 시계: MP4 mvhd 생성 시각으로 대략 (모든 MP4, 초 단위 · 시간대 추정)
 *   3) 수동  : 영상의 한 프레임을 그래프 커서나 랩 통과에 맞춤, ±프레임/초 미세 조정
 * 관계식: 데이터 시각(ms, epoch) = offset + 영상 재생 위치(ms)
 * 서버 없음: 파일은 이 브라우저 안에서만 읽음. 동기값은 영상 이름·크기별로 localStorage에 저장.
 */
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (v, dp) => v == null || !Number.isFinite(v) ? '—' : (+v).toFixed(dp);
  const hms = ms => { if (!Number.isFinite(ms)) return '—'; const d = new Date(ms); return d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0').slice(0, 1); };
  const mmss = s => { if (!Number.isFinite(s)) return '—'; const m = Math.floor(s / 60); return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`; };

  /* ───────── MP4 / GPMF ───────── */
  async function readAt(file, off, len) { return new DataView(await file.slice(off, off + len).arrayBuffer()); }
  const fourcc = (dv, o) => String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
  function u64(dv, o) { return dv.getUint32(o) * 4294967296 + dv.getUint32(o + 4); }

  // 맨 위 상자들을 훑어 moov만 통째로 읽음(mdat은 수 GB라 건너뜀)
  async function findMoov(file) {
    let off = 0;
    while (off + 8 <= file.size) {
      const h = await readAt(file, off, 16);
      let size = h.getUint32(0); const type = fourcc(h, 4); let hdr = 8;
      if (size === 1) { size = u64(h, 8); hdr = 16; } else if (size === 0) size = file.size - off;
      if (size < 8) break;
      if (type === 'moov') return { dv: await readAt(file, off, size), base: off };
      off += size;
    }
    return null;
  }
  // 상자 안의 자식들
  function* boxes(dv, start, end) {
    let o = start;
    while (o + 8 <= end) {
      let size = dv.getUint32(o); const type = fourcc(dv, o + 4); let hdr = 8;
      if (size === 1) { size = u64(dv, o + 8); hdr = 16; } else if (size === 0) size = end - o;
      if (size < 8 || o + size > end) return;
      yield { type, start: o + hdr, end: o + size };
      o += size;
    }
  }
  const child = (dv, b, t) => { for (const c of boxes(dv, b.start, b.end)) if (c.type === t) return c; return null; };
  const path = (dv, b, ...ts) => ts.reduce((x, t) => x && child(dv, x, t), b);

  async function parseMp4(file) {
    const m = await findMoov(file); if (!m) throw new Error('MP4 구조(moov)를 찾지 못했어요');
    const dv = m.dv, moov = { start: 8, end: dv.byteLength };
    const out = { creation: null, duration: null, gpmd: null };
    const mvhd = child(dv, moov, 'mvhd');
    if (mvhd) {
      const v = dv.getUint8(mvhd.start); let ct, ts, du;
      if (v === 1) { ct = u64(dv, mvhd.start + 4); ts = dv.getUint32(mvhd.start + 20); du = u64(dv, mvhd.start + 24); }
      else { ct = dv.getUint32(mvhd.start + 4); ts = dv.getUint32(mvhd.start + 12); du = dv.getUint32(mvhd.start + 16); }
      out.creation = (ct - 2082844800) * 1000;           // 1904-01-01 기준 초 → epoch ms (고프로는 카메라 현지 시각을 그대로 쓰는 경우가 많음)
      out.duration = du / ts * 1000;
    }
    for (const trak of boxes(dv, moov.start, moov.end)) {
      if (trak.type !== 'trak') continue;
      const stbl = path(dv, trak, 'mdia', 'minf', 'stbl'), stsd = stbl && child(dv, stbl, 'stsd');
      if (!stsd || fourcc(dv, stsd.start + 12) !== 'gpmd') continue;   // stsd: ver/flags(4) count(4) entry size(4) format(4)
      const mdhd = path(dv, trak, 'mdia', 'mdhd'); const mv = dv.getUint8(mdhd.start);
      const tscale = dv.getUint32(mdhd.start + (mv === 1 ? 20 : 12));
      const stsz = child(dv, stbl, 'stsz'), stco = child(dv, stbl, 'stco') || child(dv, stbl, 'co64'), stsc = child(dv, stbl, 'stsc'), stts = child(dv, stbl, 'stts');
      // 표본 크기
      const fixed = dv.getUint32(stsz.start + 4), n = dv.getUint32(stsz.start + 8), sizes = [];
      for (let i = 0; i < n; i++) sizes.push(fixed || dv.getUint32(stsz.start + 12 + i * 4));
      // 청크 위치
      const co64 = fourcc(dv, stco.start - 4) === 'co64', nc = dv.getUint32(stco.start + 4), chunks = [];
      for (let i = 0; i < nc; i++) chunks.push(co64 ? u64(dv, stco.start + 8 + i * 8) : dv.getUint32(stco.start + 8 + i * 4));
      // 청크 → 표본 수
      const ne = dv.getUint32(stsc.start + 4), sc = [];
      for (let i = 0; i < ne; i++) sc.push([dv.getUint32(stsc.start + 8 + i * 12), dv.getUint32(stsc.start + 12 + i * 12)]);
      const offs = []; let si = 0;
      for (let c = 0; c < nc && si < n; c++) {
        let per = sc[0][1]; for (const [first, cnt] of sc) if (c + 1 >= first) per = cnt;
        let o = chunks[c]; for (let k = 0; k < per && si < n; k++) { offs.push(o); o += sizes[si++]; }
      }
      // 표본 시각
      const nt = dv.getUint32(stts.start + 4), times = []; let t = 0;
      for (let i = 0; i < nt; i++) { const cnt = dv.getUint32(stts.start + 8 + i * 8), d = dv.getUint32(stts.start + 12 + i * 8); for (let k = 0; k < cnt; k++) { times.push([t / tscale * 1000, d / tscale * 1000]); t += d; } }
      out.gpmd = { offs, sizes, times };
    }
    return out;
  }

  // GPMF KLV: 키(4) 형식(1) 크기(1) 반복(2), 자료는 4바이트 맞춤
  function klv(dv, start, end, cb, ctx) {
    let o = start;
    while (o + 8 <= end) {
      const key = fourcc(dv, o), type = String.fromCharCode(dv.getUint8(o + 4)), ss = dv.getUint8(o + 5), rep = dv.getUint16(o + 6);
      const len = ss * rep, d = o + 8;
      if (d + len > end) return;
      if (type === '\0') { const c = { scal: null, type: null }; klv(dv, d, d + len, cb, c); }
      else cb(key, type, ss, rep, d, dv, ctx);
      o = d + Math.ceil(len / 4) * 4;
    }
  }
  const RD = { b: [1, 'getInt8'], B: [1, 'getUint8'], s: [2, 'getInt16'], S: [2, 'getUint16'], l: [4, 'getInt32'], L: [4, 'getUint32'], f: [4, 'getFloat32'], d: [8, 'getFloat64'] };
  function readScal(dv, type, ss, rep, d) { const r = RD[type]; if (!r) return null; const a = []; for (let i = 0; i < ss / r[0] * rep; i++) a.push(dv[r[1]](d + i * r[0])); return a; }

  // 표본 하나(약 1초)에서 [영상 ms, UTC ms] 짝들
  function gpsPairs(dv, tStart, tDur) {
    const pairs = [];
    klv(dv, 0, dv.byteLength, (key, type, ss, rep, d, v, ctx) => {
      if (!ctx) return;
      if (key === 'SCAL') ctx.scal = readScal(v, type, ss, rep, d);
      else if (key === 'TYPE') { let s = ''; for (let i = 0; i < ss * rep; i++) s += String.fromCharCode(v.getUint8(d + i)); ctx.type = s.replace(/\0+$/, ''); }
      else if (key === 'GPSF') ctx.fix = v.getUint32(d);
      else if (key === 'GPSU') {                       // 'yymmddhhmmss.sss' (HERO5~11)
        let s = ''; for (let i = 0; i < 16; i++) s += String.fromCharCode(v.getUint8(d + i));
        const m = s.match(/^(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)\.(\d{3})/);
        if (m && ctx.fix !== 0) pairs.push([tStart, Date.UTC(2000 + +m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]), 'GPSU']);
      } else if (key === 'GPS9' && ctx.type) {         // HERO11·13: 위도 경도 고도 속도2D 속도3D 일(2000~) 초(자정~) DOP 고정
        const T = ctx.type, sc = ctx.scal || [];
        let w = 0; for (const ch of T) w += (RD[ch] || [0])[0];
        if (w !== ss) return;
        for (let i = 0; i < rep; i++) {
          let o = d + i * ss; const f = [];
          for (const ch of T) { const r = RD[ch]; f.push(v[r[1]](o)); o += r[0]; }
          const g = k => f[k] / (sc.length > 1 ? (sc[k] || 1) : (sc[0] || 1));
          const fix = g(8); if (fix < 2) continue;
          const utc = Date.UTC(2000, 0, 1) + g(5) * 864e5 + g(6) * 1000;
          pairs.push([tStart + tDur * i / rep, utc, 'GPS9']);
        }
      }
    }, null);
    return pairs;
  }
  async function gpsSync(file, gp, onProg) {
    const pairs = []; const n = gp.offs.length;
    for (let i = 0; i < n; i += 8) {                    // 8개씩 묶어 읽기
      const batch = [];
      for (let k = i; k < Math.min(n, i + 8); k++) batch.push(readAt(file, gp.offs[k], gp.sizes[k]).then(dv => { try { pairs.push(...gpsPairs(dv, gp.times[k][0], gp.times[k][1])); } catch (e) { } }));
      await Promise.all(batch); onProg && onProg((i + 8) / n);
    }
    if (pairs.length < 3) return null;
    const diffs = pairs.map(p => p[1] - p[0]).sort((a, b) => a - b), med = diffs[diffs.length >> 1];
    const spread = diffs[Math.floor(diffs.length * .9)] - diffs[Math.floor(diffs.length * .1)];
    return { offset: med, n: pairs.length, kind: pairs[0][2], spread };
  }

  /* ───────── 데이터 ───────── */
  function toMs(v) { if (v == null || v === '') return NaN; if (/^\d{12,}(\.\d+)?$/.test(v)) return +v; const t = Date.parse(v); return Number.isFinite(t) ? t : NaN; }
  function build(rows) {                               // rows: [{t:ms, k:v...}]
    rows = rows.filter(r => Number.isFinite(r.t)).sort((a, b) => a.t - b.t);
    const keys = new Set(); rows.forEach(r => Object.keys(r).forEach(k => { if (k !== 't' && k !== 'lap' && Number.isFinite(r[k])) keys.add(k); }));
    const t = Float64Array.from(rows.map(r => r.t)), cols = {};
    keys.forEach(k => { cols[k] = Float32Array.from(rows.map(r => Number.isFinite(r[k]) ? r[k] : NaN)); });
    const laps = rows.filter(r => r.lap != null && r.lap !== '' && !Number.isNaN(+r.lap)).map(r => r.t);
    return { t, cols, laps, n: rows.length };
  }
  function fromCsv(text) {
    const lines = text.split(/\r?\n/).filter(Boolean); if (lines.length < 2) throw new Error('행이 없어요');
    const head = lines[0].split(',').map(s => s.trim().replace(/^"|"$/g, ''));
    const ti = head.findIndex(h => /^(t|time|timestamp|utc|iso)$/i.test(h));
    if (ti < 0) throw new Error('시각 열(t)이 없어요');
    const rows = [];
    for (let i = 1; i < lines.length; i++) {
      const v = lines[i].split(','); const r = { t: toMs(v[ti]) };
      head.forEach((h, j) => { if (j === ti) return; const x = v[j]; if (x == null || x === '') return; if (h === 'lap') r.lap = x; else { const n = parseFloat(x); if (Number.isFinite(n)) r[h] = n; } });
      rows.push(r);
    }
    return build(rows);
  }
  function fromSession() { const L = window.LO; if (!L) return null; return build(L.rec().map(r => { const o = { ...r, t: toMs(r.t) }; return o; })); }
  function at(D, k, ms) {                              // ms 이전 마지막 값
    const t = D.t, c = D.cols[k]; if (!c || !t.length) return NaN;
    let lo = 0, hi = t.length - 1; if (ms < t[0]) return NaN;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (t[m] <= ms) lo = m; else hi = m - 1; }
    for (let i = lo; i >= 0 && i > lo - 50; i--) if (Number.isFinite(c[i])) return ms - t[i] < 3000 ? c[i] : NaN;
    return NaN;
  }

  /* ───────── 상태 · 화면 ───────── */
  const NAMES = { soc: ['SoC', '%', 0, [0, 100]], spd: ['속도', 'km/h', 0, [0, 100]], vmin: ['셀 최저', 'V', 3, [3, 4.25]], vmax: ['셀 최고', 'V', 3, [3, 4.25]], tmax: ['배터리 온도', '°C', 0, [20, 65]],
    vinv: ['인버터', 'V', 1, null], lat: ['횡가속도', 'g', 2, [-2, 2]], brk: ['브레이크', 'bar', 1, [0, 50]], cte: ['추종 오차', 'm', 2, [0, 1]], loc: ['위치추정', 'm', 2, [0, .6]],
    cones: ['콘', '개', 0, [0, 30]], cpu: ['계산기 부하', '%', 0, [0, 100]], ctemp: ['계산기 온도', '°C', 0, [30, 100]], ping: ['지연', 'ms', 0, [0, 500]], as: ['AS', '', 0, [0, 4]], glat: ['위도', '', 6, null], glon: ['경도', '', 6, null] };
  const P = { file: null, url: null, mp4: null, D: null, dName: '', off: null, src: 'none', sel: ['spd', 'soc', 'tmax'], cursor: null, win: 20000, frame: 1000 / 30, busy: '' };
  const key = () => P.file ? `lo.sync.${P.file.name}.${P.file.size}` : null;
  function saveSync() { const k = key(); if (k && P.off != null) try { localStorage.setItem(k, JSON.stringify({ off: P.off, src: P.src })); } catch (e) { } }
  function setOff(o, src) { P.off = o; P.src = src; saveSync(); paint(); }

  let root = null;
  function mount() {
    root = $('#player'); if (!root || root._m) return; root._m = 1;
    root.innerHTML = `<section class="card" style="margin-top:12px"><h3>영상 + 데이터 재생</h3>
     <p class="note" style="margin-top:0">고프로 영상과 주행 데이터를 같은 시각으로 맞춰 봐요. 파일은 이 브라우저 안에서만 열려요.</p>
     <div class="laps" style="margin-top:10px">
      <label class="pl-file"><input type="file" accept="video/*,.mp4,.mov" id="plVid" hidden><span>영상 열기</span></label>
      <label class="pl-file"><input type="file" accept=".csv,text/csv" id="plCsv" hidden><span>데이터 CSV 열기</span></label>
      <button id="plSess">지금 세션 데이터 쓰기</button>
      <span class="note" id="plInfo" style="margin:0 0 0 4px"></span>
     </div>
     <div class="pl-grid" id="plMain" hidden>
      <div class="pl-vid"><video id="plV" playsinline controls preload="metadata"></video><div class="pl-ov" id="plOv"></div></div>
      <div class="pl-side">
       <div class="pl-sync" id="plSync"></div>
       <div class="laps" style="gap:6px;margin-top:8px">
        <button data-pl="-1000">−1초</button><button data-pl="-f">−1프레임</button><button data-pl="+f">+1프레임</button><button data-pl="+1000">+1초</button>
       </div>
       <div class="laps" style="gap:6px;margin-top:8px">
        <button data-pl="cursor" class="pri">지금 프레임 = 그래프 커서</button><button data-pl="lap">지금 프레임 = 가까운 랩 통과</button>
       </div>
       <p class="note">수동으로 맞추기: 영상을 출발이나 출발선 통과 같은 순간에 멈추고, 아래 그래프에서 같은 순간을 누른 뒤 <b>지금 프레임 = 그래프 커서</b>.</p>
       <div class="pl-chips" id="plChips"></div>
      </div>
     </div>
     <div id="plCharts" hidden><canvas id="plOver" style="height:56px"></canvas><canvas id="plDet"></canvas>
      <p class="note">위: 전체 데이터(파란 띠 = 영상 구간, 세로선 = 지금). 아래: 지금 ±${P.win / 1000}초. 그래프를 누르면 커서, 위 그래프를 누르면 그 시각으로 영상을 옮겨요. 단축키 Space 재생 · , . 프레임 · ← → 1초</p></div>
    </section>`;
    const st = document.createElement('style'); st.textContent = `
     .pl-file span{display:inline-flex;align-items:center;min-height:44px;padding:10px 16px;border-radius:12px;background:var(--soft);font-weight:700;cursor:pointer}.pl-file span:hover{background:#e5e8eb}
     .pl-grid{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);gap:16px;margin-top:14px}
     .pl-vid{position:relative;background:#000;border-radius:14px;overflow:hidden}.pl-vid video{display:block;width:100%;max-height:62vh;background:#000}
     .pl-ov{position:absolute;left:12px;top:12px;display:flex;gap:8px;flex-wrap:wrap;pointer-events:none}
     .pl-ov div{background:rgba(25,31,40,.72);color:#fff;border-radius:10px;padding:6px 10px;font-weight:800;font-size:20px;font-variant-numeric:tabular-nums;line-height:1.1}.pl-ov small{display:block;font-size:11px;font-weight:600;opacity:.75}
     .pl-sync{background:var(--soft);border-radius:14px;padding:12px 14px;font-size:14px}.pl-sync b{font-size:16px}.pl-sync .warn{color:#c27400}
     .pl-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}.pl-chips button{min-height:34px;padding:6px 12px;font-size:13px;border-radius:999px}.pl-chips button.on{background:var(--ink);color:#fff}
     #plCharts canvas{display:block;width:100%;margin-top:12px;cursor:crosshair}
     @media(max-width:980px){.pl-grid{grid-template-columns:1fr}}`;
    document.head.appendChild(st);
    $('#plVid').addEventListener('change', e => e.target.files[0] && openVideo(e.target.files[0]));
    $('#plCsv').addEventListener('change', async e => { const f = e.target.files[0]; if (!f) return; try { P.D = fromCsv(await f.text()); P.dName = f.name; afterData(); } catch (x) { info('데이터를 못 읽었어요: ' + x.message); } });
    $('#plSess').addEventListener('click', () => { const D = fromSession(); if (!D || !D.n) { info('지금 세션에 받은 데이터가 없어요'); return; } P.D = D; P.dName = '지금 세션'; afterData(); });
    root.addEventListener('click', e => {
      const b = e.target.closest('[data-pl]'); if (!b) return; const a = b.dataset.pl, v = $('#plV');
      if (P.off == null) { info('먼저 영상과 데이터를 열어 주세요'); return; }
      if (a === '-f' || a === '+f') setOff(P.off + (a[0] === '-' ? -1 : 1) * P.frame, 'manual');
      else if (a === '-1000' || a === '+1000') setOff(P.off + +a, 'manual');
      else if (a === 'cursor') { if (P.cursor == null) { info('아래 그래프에서 같은 순간을 먼저 눌러 주세요'); return; } setOff(P.cursor - v.currentTime * 1000, 'manual'); }
      else if (a === 'lap') { if (!P.D.laps.length) { info('데이터에 랩 기록이 없어요'); return; } const now = P.off + v.currentTime * 1000; let best = P.D.laps[0]; P.D.laps.forEach(l => { if (Math.abs(l - now) < Math.abs(best - now)) best = l; }); setOff(best - v.currentTime * 1000, 'manual'); }
    });
    $('#plChips').addEventListener('click', e => { const b = e.target.closest('[data-k]'); if (!b) return; const k = b.dataset.k; P.sel = P.sel.includes(k) ? P.sel.filter(x => x !== k) : [...P.sel, k].slice(-4); chips(); paint(); });
    const v = $('#plV');
    ['timeupdate', 'seeked', 'loadedmetadata'].forEach(ev => v.addEventListener(ev, paint));
    v.addEventListener('play', loop);
    $('#plOver').addEventListener('click', e => { if (P.off == null || !P.D) return; const ms = xToMs(e, 'over'); const vt = (ms - P.off) / 1000; if (vt >= 0 && vt <= v.duration) v.currentTime = vt; else info('그 시각에는 영상이 없어요'); });
    $('#plDet').addEventListener('click', e => { if (!P.D) return; P.cursor = xToMs(e, 'det'); paint(); });
    document.addEventListener('keydown', e => {
      if (!root || root.hidden || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '') || !P.url) return;
      if (e.key === ' ') { e.preventDefault(); v.paused ? v.play() : v.pause(); }
      else if (e.key === ',' || e.key === '.') { v.pause(); v.currentTime += (e.key === ',' ? -1 : 1) * P.frame / 1000; }
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); v.currentTime += e.key === 'ArrowLeft' ? -1 : 1; }
    });
    addEventListener('resize', paint);
  }
  function info(t) { const el = $('#plInfo'); if (el) el.textContent = t; }
  function loop() { const v = $('#plV'); paint(); if (!v.paused && !v.ended && !root.hidden) requestAnimationFrame(loop); }

  async function openVideo(file) {
    if (P.url) URL.revokeObjectURL(P.url);
    P.file = file; P.url = URL.createObjectURL(file); P.mp4 = null; P.off = null; P.src = 'none'; P.gps = null;
    const v = $('#plV'); v.src = P.url;
    info(`영상: ${file.name} · 구조 읽는 중…`);
    try { P.mp4 = await parseMp4(file); } catch (e) { P.mp4 = null; }
    try { const s = JSON.parse(localStorage.getItem(key()) || 'null'); if (s) { P.off = s.off; P.src = s.src; } } catch (e) { }
    if (P.mp4 && P.mp4.gpmd && P.off == null) {
      info(`영상: ${file.name} · GPS 시각 찾는 중…`);
      const g = await gpsSync(file, P.mp4.gpmd, p => info(`영상: ${file.name} · GPS 시각 찾는 중 ${Math.min(100, Math.round(p * 100))}%`));
      if (g) { P.gps = g; P.off = g.offset; P.src = 'gps'; saveSync(); }
    }
    info(`영상: ${file.name}${P.dName ? ' · 데이터: ' + P.dName : ''}`);
    if (P.off == null) guessClock();
    show(); paint();
  }
  function afterData() {
    info(`${P.file ? '영상: ' + P.file.name + ' · ' : ''}데이터: ${P.dName} (${P.D.n}행${P.D.laps.length ? ', 랩 ' + P.D.laps.length : ''})`);
    if (!P.sel.some(k => P.D.cols[k])) P.sel = Object.keys(P.D.cols).filter(k => NAMES[k] && !/glat|glon/.test(k)).slice(0, 3);
    if (P.off == null) guessClock();
    chips(); show(); paint();
  }
  // 카메라 시계: 고프로는 생성 시각에 현지 시각을 그대로 넣는 경우가 많아 두 후보 중 데이터와 더 겹치는 쪽
  function guessClock() {
    if (!P.mp4 || !P.mp4.creation || !P.D || !P.D.n) return;
    const dur = P.mp4.duration || 0, a = P.mp4.creation, b = a + new Date(a).getTimezoneOffset() * 60000, d0 = P.D.t[0], d1 = P.D.t[P.D.n - 1];
    const ov = s => Math.max(0, Math.min(s + dur, d1) - Math.max(s, d0));
    // 생성 시각이 '녹화 끝'인 카메라도 있어 시작·끝 두 해석 모두 검토
    const cands = [a, b, a - dur, b - dur].map(s => [s, ov(s)]).sort((x, y) => y[1] - x[1]);
    if (cands[0][1] > 0) { P.off = cands[0][0]; P.src = 'clock'; }
  }
  function show() { const ok = !!(P.url); $('#plMain').hidden = !ok; $('#plCharts').hidden = !(ok && P.D); }
  function chips() { if (!P.D) return; $('#plChips').innerHTML = Object.keys(P.D.cols).filter(k => NAMES[k] && !/glat|glon/.test(k)).map(k => `<button data-k="${k}" class="${P.sel.includes(k) ? 'on' : ''}">${esc(NAMES[k][0])}</button>`).join(''); }

  /* ───────── 그리기 ───────── */
  const C = { line: '#4e5968', grid: '#e5e8eb', text: '#8b95a1', blue: '#3182f6', blueBg: 'rgba(49,130,246,.10)', lap: '#b0b8c1', cur: '#191f28' };
  let geo = {};
  function canvasCtx(cv, h) {
    cv.style.height = h + 'px'; const r = cv.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    const W = Math.round(r.width * dpr), H = Math.round(h * dpr); if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const x = cv.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, r.width, h); x.font = '11px Pretendard,system-ui,sans-serif'; return [x, r.width, h];
  }
  function lane(x, k, L, Tp, w, h, t0, t1) {
    const D = P.D, t = D.t, c = D.cols[k]; if (!c) return;
    const nm = NAMES[k] || [k, '', 1, null]; let [lo, hi] = nm[3] || [Infinity, -Infinity];
    let i0 = 0, i1 = t.length; while (i0 < t.length && t[i0] < t0) i0++; while (i1 > 0 && t[i1 - 1] > t1) i1--;
    if (!nm[3]) { for (let i = i0; i < i1; i++) { const v = c[i]; if (v < lo) lo = v; if (v > hi) hi = v; } if (!(hi > lo)) { lo = (lo || 0) - 1; hi = (hi || 0) + 1; } }
    const X = q => L + (q - t0) / (t1 - t0) * w, Y = v => Tp + (1 - (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * h;
    x.strokeStyle = C.grid; x.lineWidth = 1; x.strokeRect(L + .5, Tp + .5, w, h);
    x.fillStyle = C.text; x.textAlign = 'right'; x.textBaseline = 'top'; x.fillText(`${nm[0]} ${nm[1]}`, L - 8, Tp + 2);
    x.textBaseline = 'bottom'; x.fillText(`${(+hi).toFixed(nm[2] > 2 ? 2 : nm[2])} – ${(+lo).toFixed(nm[2] > 2 ? 2 : nm[2])}`, L - 8, Tp + h - 2);
    x.save(); x.beginPath(); x.rect(L, Tp, w, h); x.clip(); x.strokeStyle = C.line; x.lineWidth = 1.5; x.beginPath();
    let pen = false, cx = null, mn = 0, mx = 0, prev = null;
    const flush = () => { if (cx == null) return; if (!pen) { x.moveTo(cx, Y(mn)); pen = true; } else x.lineTo(cx, Y(mn)); if (mx !== mn) { x.lineTo(cx, Y(mx)); } };
    for (let i = Math.max(0, i0 - 1); i < Math.min(t.length, i1 + 1); i++) {
      const v = c[i]; if (!Number.isFinite(v)) continue;
      if (prev != null && t[i] - prev > 2500) { flush(); cx = null; pen = false; } prev = t[i];
      const px = Math.floor(X(t[i])); if (px !== cx) { flush(); cx = px; mn = mx = v; } else { if (v < mn) mn = v; if (v > mx) mx = v; }
    }
    flush(); x.stroke(); x.restore();
  }
  function paint() {
    if (!root || root.hidden) return;
    const v = $('#plV'), vt = (v && v.currentTime || 0) * 1000, now = P.off != null ? P.off + vt : null;
    // 맞추기 상태
    const S = $('#plSync');
    if (S) {
      const srcT = { gps: `GPS 자동 (${P.gps ? P.gps.kind + ', ' + P.gps.n + '점' : '저장값'})`, clock: '카메라 시계로 대략 맞춤 · 수 초 어긋날 수 있어요', manual: '수동으로 맞춤', none: '아직 안 맞춤' }[P.src];
      S.innerHTML = !P.D ? '데이터를 열면 시각을 맞춰요.' : P.off == null ? `<b class="warn">시각을 맞추지 못했어요</b><br>영상과 데이터의 시각이 겹치지 않아요. 아래 수동 맞추기를 쓰세요.`
        : `<b>${esc(srcT)}</b><br>영상 ${mmss(vt / 1000)} = 데이터 ${hms(now)}${P.src === 'clock' ? '<br><span class="warn">정확히 맞추려면 수동으로 한 번 맞춰 주세요.</span>' : ''}`;
    }
    // 값 오버레이
    const O = $('#plOv'); if (O && P.D && now != null) O.innerHTML = P.sel.map(k => { const nm = NAMES[k] || [k, '', 1]; return `<div><small>${esc(nm[0])}</small>${fmt(at(P.D, k, now), Math.min(nm[2], 3))}<small style="display:inline;margin-left:3px">${esc(nm[1])}</small></div>`; }).join('');
    if (!P.D || $('#plCharts').hidden) return;
    const D = P.D, d0 = D.t[0], d1 = D.t[D.n - 1], L = 96;
    // 전체 보기
    { const [x, w, h] = canvasCtx($('#plOver'), 56), pw = w - L - 8, X = q => L + (q - d0) / (d1 - d0 || 1) * pw; geo.over = { L, pw, t0: d0, t1: d1 };
      x.fillStyle = C.text; x.textAlign = 'right'; x.textBaseline = 'middle'; x.fillText('전체', L - 8, 22);
      x.fillStyle = '#f2f4f6'; x.fillRect(L, 6, pw, 32);
      if (P.off != null && v.duration) { const a = X(P.off), b = X(P.off + v.duration * 1000); x.fillStyle = C.blueBg; x.fillRect(Math.max(L, a), 6, Math.min(L + pw, b) - Math.max(L, a), 32); }
      const k = P.sel.find(q => D.cols[q]); if (k) { x.save(); x.globalAlpha = .9; lane(x, k, L, 8, pw, 28, d0, d1); x.restore(); x.clearRect(0, 0, L - 1, 56); x.fillStyle = C.text; x.textAlign = 'right'; x.fillText('전체', L - 8, 22); }
      D.laps.forEach(l => { x.strokeStyle = C.lap; x.beginPath(); x.moveTo(X(l) + .5, 6); x.lineTo(X(l) + .5, 38); x.stroke(); });
      if (now != null) { x.strokeStyle = C.blue; x.lineWidth = 2; x.beginPath(); x.moveTo(X(now), 2); x.lineTo(X(now), 42); x.stroke(); }
      x.fillStyle = C.text; x.textBaseline = 'top'; x.textAlign = 'left'; x.fillText(hms(d0), L, 42); x.textAlign = 'right'; x.fillText(hms(d1), L + pw, 42);
    }
    // 자세히 보기
    { const ks = P.sel.filter(q => D.cols[q]), lh = 64, gap = 10, H = Math.max(1, ks.length) * (lh + gap) + 20;
      const [x, w] = canvasCtx($('#plDet'), H), pw = w - L - 8, c = now ?? (P.cursor ?? d0), t0 = c - P.win, t1 = c + P.win; geo.det = { L, pw, t0, t1 };
      ks.forEach((k, i) => lane(x, k, L, i * (lh + gap) + 4, pw, lh, t0, t1));
      const X = q => L + (q - t0) / (t1 - t0) * pw;
      D.laps.forEach(l => { if (l < t0 || l > t1) return; x.strokeStyle = C.lap; x.setLineDash([3, 3]); x.beginPath(); x.moveTo(X(l) + .5, 4); x.lineTo(X(l) + .5, H - 18); x.stroke(); x.setLineDash([]); x.fillStyle = C.text; x.textAlign = 'left'; x.textBaseline = 'top'; x.fillText('랩', X(l) + 3, 4); });
      if (P.cursor != null && P.cursor > t0 && P.cursor < t1) { x.strokeStyle = C.cur; x.setLineDash([2, 3]); x.beginPath(); x.moveTo(X(P.cursor) + .5, 4); x.lineTo(X(P.cursor) + .5, H - 18); x.stroke(); x.setLineDash([]); x.fillStyle = C.cur; x.textAlign = 'left'; x.textBaseline = 'bottom'; x.fillText('커서 ' + hms(P.cursor), X(P.cursor) + 4, H - 4); }
      if (now != null) { x.strokeStyle = C.blue; x.lineWidth = 2; x.beginPath(); x.moveTo(X(now), 0); x.lineTo(X(now), H - 18); x.stroke(); }
      x.fillStyle = C.text; x.textBaseline = 'bottom'; x.textAlign = 'left'; x.fillText(`−${P.win / 1000}초`, L, H - 4); x.textAlign = 'right'; x.fillText(`+${P.win / 1000}초`, L + pw, H - 4);
      if (!ks.length) { x.textAlign = 'center'; x.fillText('오른쪽에서 볼 값을 고르세요', L + pw / 2, 30); }
    }
  }
  function xToMs(e, which) { const g = geo[which], r = e.currentTarget.getBoundingClientRect(); return g.t0 + (e.clientX - r.left - g.L) / g.pw * (g.t1 - g.t0); }

  window.LOPlayer = { show() { mount(); if (root) { show(); requestAnimationFrame(paint); } }, _test: { parseMp4, gpsPairs, fromCsv, build, P } };
  const pl = document.getElementById('player'); if (pl && !pl.hidden) window.LOPlayer.show();   // 기록 탭으로 바로 열었을 때
})();
