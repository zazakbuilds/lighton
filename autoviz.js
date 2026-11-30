/* LightOn 자율 시각화: 가속 · 스키드패드 미션의 위에서 본 화면(Foxglove 대신 피트에서 볼 최소 화면)
 * 좌표: 미터, x = 진행 방향, y = 왼쪽. 콘 색: b 파랑(왼쪽 경계) · y 노랑(오른쪽 경계) · o 주황(시작·끝)
 * 실차: 차 컴퓨터가 JSON 한 줄로 {"pose":[x,y,yaw],"cones":[[x,y,"b"],...],"path":[[x,y],...]} 를 보내면 그대로 그림
 * 데모: 미션 기하를 만들고 가상 차량이 계획 경로를 약간의 오차로 따라감
 */
(function () {
  'use strict';
  const TAU = Math.PI * 2;

  // 미션 기하 (Formula Student Driverless 규정의 대표 치수, 대회 규정으로 확인 필요)
  function geom(mission) {
    const cones = [], path = [];
    if (mission === 'acceleration') {
      for (let x = 0; x <= 75; x += 5) { cones.push([x, 1.5, 'b'], [x, -1.5, 'y']); }
      cones.push([0, 2.2, 'o'], [0, -2.2, 'o'], [75, 2.2, 'o'], [75, -2.2, 'o']);
      for (let x = 80; x <= 150; x += 10) { cones.push([x, 1.5, 'b'], [x, -1.5, 'y']); }   // 감속 구간
      for (let x = -0.3; x <= 150; x += 0.5) path.push([x, 0]);
      return { mission, cones, path, segs: [{ name: '가속 75 m', from: 0, to: 75.3 }], view: [-5, -12, 155, 12] };
    }
    // 스키드패드: 두 원 중심 거리 18.25 m, 안쪽 지름 15.25 m, 바깥 지름 21.25 m
    const c = 9.125, rin = 7.625, rout = 10.625, rmid = 9.125;
    for (const sy of [-1, 1]) {
      for (let k = 0; k < 16; k++) { const a = k / 16 * TAU; cones.push([rin * Math.cos(a), sy * c + rin * Math.sin(a), sy < 0 ? 'y' : 'b']); }
      for (let k = 0; k < 13; k++) { const a = k / 13 * TAU + 0.12; const x = rout * Math.cos(a), y = sy * c + rout * Math.sin(a); if (Math.abs(x) < 2.2 && Math.abs(y) < 3) continue; cones.push([x, y, sy < 0 ? 'b' : 'y']); }
    }
    cones.push([0, 1.5, 'o'], [0, -1.5, 'o'], [-15, 1.5, 'o'], [-15, -1.5, 'o'], [25, 1.5, 'o'], [25, -1.5, 'o']);
    // 경로: 진입 → 오른쪽 원(시계) 2바퀴 → 왼쪽 원(반시계) 2바퀴 → 탈출
    for (let x = -15; x < 0; x += 0.25) path.push([x, 0]);
    const segs = [];let s0 = 15;
    // 오른쪽 원: 중심 (0,-c), 원점에서 시작해 시계 방향
    for (let L = 0; L < 2; L++) { const st = s0; for (let k = 0; k < 240; k++) { const a = k / 240 * TAU; path.push([rmid * Math.sin(a), -c + rmid * Math.cos(a)]); } s0 += TAU * rmid; segs.push({ name: `오른쪽 ${L + 1}바퀴`, from: st, to: s0 }); }
    // 왼쪽 원: 중심 (0,+c), 반시계
    for (let L = 0; L < 2; L++) { const st = s0; for (let k = 0; k < 240; k++) { const a = k / 240 * TAU; path.push([rmid * Math.sin(a), c - rmid * Math.cos(a)]); } s0 += TAU * rmid; segs.push({ name: `왼쪽 ${L + 1}바퀴`, from: st, to: s0 }); }
    for (let x = 0; x <= 25; x += 0.25) path.push([x, 0]);
    return { mission: 'skidpad', cones, path, segs, view: [-18, -21, 28, 21] };
  }

  // 경로를 호 길이로 다시 매김
  function arcs(path) { const s = [0]; for (let i = 1; i < path.length; i++) s.push(s[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1])); return s; }
  function at(path, s, S) {
    let lo = 0, hi = S.length - 1; if (s <= 0) return [...path[0], Math.atan2(path[1][1] - path[0][1], path[1][0] - path[0][0])];
    if (s >= S[hi]) { const n = path.length; return [...path[n - 1], Math.atan2(path[n - 1][1] - path[n - 2][1], path[n - 1][0] - path[n - 2][0])]; }
    while (lo < hi - 1) { const m = (lo + hi) >> 1; if (S[m] <= s) lo = m; else hi = m; }
    const u = (s - S[lo]) / (S[hi] - S[lo] || 1), a = path[lo], b = path[hi];
    return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, Math.atan2(b[1] - a[1], b[0] - a[0])];
  }

  // 가상 주행: 상태(준비 → 주행 → 종료 → 잠시 뒤 다시)
  class Sim {
    constructor(mission) { this.g = geom(mission); this.S = arcs(this.g.path); this.reset(); }
    reset() { this.t = 0; this.s = 0; this.v = 0; this.as = 1; this.trail = []; this.cte = 0; this.done = 0; this.segT = []; this.finishT = null; }
    step(dt) {
      this.t += dt; const g = this.g, end = this.S[this.S.length - 1];
      if (this.as === 1) { if (this.t > 3) { this.as = 2; this.t0 = this.t; } }
      else if (this.as === 2) {
        const acc = g.mission === 'acceleration';
        const vmax = acc ? (this.s < 75 ? 30 : 0) : (this.s < 15 || this.s > end - 25 ? 9 : 8.2);   // m/s
        const a = this.v < vmax ? (acc ? 9 : 3) : -12; this.v = Math.max(0, Math.min(vmax + 0.2, this.v + a * dt));
        if (acc && this.s > 75) this.v = Math.max(0, this.v - 14 * dt);
        this.s += this.v * dt;
        if (acc && this.finishT == null && this.s >= 75.3) this.finishT = this.t - this.t0;
        g.segs.forEach((sg, i) => { if (this.segT[i] == null && this.s >= sg.to) this.segT[i] = this.t - this.t0; });
        if (this.s >= end - 0.5 || (acc && this.s > 75 && this.v < 0.2)) { this.as = 4; this.done = this.t; }
      } else if (this.as === 4 && this.t - this.done > 4) this.reset();
      const p = at(g.path, this.s, this.S);
      this.cte = 0.06 * Math.sin(this.t * 1.7) + 0.04 * Math.sin(this.t * 4.3) + (this.v > 7 ? 0.05 : 0);
      const pose = [p[0] - Math.sin(p[2]) * this.cte, p[1] + Math.cos(p[2]) * this.cte, p[2]];
      if (this.as === 2 && (!this.trail.length || Math.hypot(pose[0] - this.trail[this.trail.length - 1][0], pose[1] - this.trail[this.trail.length - 1][1]) > 0.3)) this.trail.push([pose[0], pose[1]]);
      this.pose = pose;
      return this.state();
    }
    state() {
      const seen = seenCones(this.g.cones, this.pose);
      return { mission: this.g.mission, as: this.as, pose: this.pose, trail: this.trail, path: this.g.path, cones: this.g.cones, seen, v: this.v, cte: Math.abs(this.cte), segs: this.g.segs, segT: this.segT, finishT: this.finishT, run: this.as === 2 ? this.t - this.t0 : null, view: this.g.view };
    }
  }
  // 차 앞 20 m, 좌우 60° 안의 콘을 "인식"으로
  function seenCones(cones, pose) {
    if (!pose) return [];
    const [x, y, h] = pose, out = [];
    cones.forEach((c, i) => { const dx = c[0] - x, dy = c[1] - y, d = Math.hypot(dx, dy); let a = Math.atan2(dy, dx) - h; a = Math.atan2(Math.sin(a), Math.cos(a)); if (d < 20 && Math.abs(a) < 1.05) out.push(i); });
    return out;
  }

  const COLC = { b: '#3182f6', y: '#f5b300', o: '#ff7a00' };
  function draw(cv, st) {
    const r = cv.getBoundingClientRect(); if (!r.width) return;
    const dpr = devicePixelRatio || 1, W = Math.round(r.width * dpr), H = Math.round(r.height * dpr); if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const x = cv.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, r.width, r.height);
    x.fillStyle = '#f9fafb'; x.fillRect(0, 0, r.width, r.height);
    if (!st || !st.cones) { x.fillStyle = '#8b95a1'; x.font = '13px Pretendard,system-ui'; x.textAlign = 'center'; x.fillText('미션 데이터가 들어오면 그려져요', r.width / 2, r.height / 2); return; }
    let [x0, y0, x1, y1] = st.view || [-20, -20, 20, 20];
    const sc = Math.min(r.width / (x1 - x0), r.height / (y1 - y0)) * 0.94, ox = r.width / 2 - (x0 + x1) / 2 * sc, oy = r.height / 2 + (y0 + y1) / 2 * sc;
    const X = v => ox + v * sc, Y = v => oy - v * sc;
    // 격자 5 m
    x.strokeStyle = '#eceef1'; x.lineWidth = 1; x.beginPath();
    for (let g = Math.ceil(x0 / 5) * 5; g <= x1; g += 5) { x.moveTo(X(g) + .5, 0); x.lineTo(X(g) + .5, r.height); }
    for (let g = Math.ceil(y0 / 5) * 5; g <= y1; g += 5) { x.moveTo(0, Y(g) + .5); x.lineTo(r.width, Y(g) + .5); }
    x.stroke();
    // 계획 경로
    if (st.path) { x.strokeStyle = '#b0b8c1'; x.setLineDash([5, 5]); x.lineWidth = 1.5; x.beginPath(); st.path.forEach((p, i) => i ? x.lineTo(X(p[0]), Y(p[1])) : x.moveTo(X(p[0]), Y(p[1]))); x.stroke(); x.setLineDash([]); }
    // 실제 궤적
    if (st.trail && st.trail.length > 1) { x.strokeStyle = '#191f28'; x.lineWidth = 2; x.beginPath(); st.trail.forEach((p, i) => i ? x.lineTo(X(p[0]), Y(p[1])) : x.moveTo(X(p[0]), Y(p[1]))); x.stroke(); }
    // 인식 범위
    if (st.pose) { const [px, py, h] = st.pose; x.fillStyle = 'rgba(49,130,246,.07)'; x.beginPath(); x.moveTo(X(px), Y(py)); x.arc(X(px), Y(py), 20 * sc, -h - 1.05, -h + 1.05); x.closePath(); x.fill(); }
    // 콘
    const seen = new Set(st.seen || []), cr = Math.max(2.5, 0.25 * sc);
    st.cones.forEach((c, i) => { x.fillStyle = COLC[c[2]] || '#8b95a1'; x.globalAlpha = seen.has(i) ? 1 : 0.35; x.beginPath(); x.arc(X(c[0]), Y(c[1]), cr, 0, TAU); x.fill(); if (seen.has(i)) { x.globalAlpha = 1; x.strokeStyle = '#191f28'; x.lineWidth = 1; x.stroke(); } });
    x.globalAlpha = 1;
    // 차
    if (st.pose) { const [px, py, h] = st.pose, L = Math.max(10, 1.6 * sc), Wd = Math.max(6, 0.7 * sc); x.save(); x.translate(X(px), Y(py)); x.rotate(-h); x.fillStyle = st.as === 3 ? '#f04452' : '#3182f6'; x.beginPath(); x.moveTo(L / 2, 0); x.lineTo(-L / 2, Wd / 2); x.lineTo(-L / 2, -Wd / 2); x.closePath(); x.fill(); x.restore(); }
    // 축척
    x.fillStyle = '#8b95a1'; x.font = '11px Pretendard,system-ui'; x.textAlign = 'left'; x.fillText('격자 5 m', 8, r.height - 8);
  }
  function fmtS(s) { return s == null ? '—' : s.toFixed(2) + 's'; }
  function progressHTML(st, esc) {
    if (!st || !st.segs) return '';
    const name = st.mission === 'acceleration' ? '가속' : '스키드패드';
    const rows = st.segs.map((sg, i) => `<tr><td>${esc(sg.name)}</td><td class="n">${st.segT && st.segT[i] != null ? fmtS(st.segT[i] - (i ? st.segT[i - 1] : 0)) : '—'}</td></tr>`).join('');
    return `<div class="note" style="margin:0 0 6px">미션 <b style="color:var(--ink)">${name}</b> · ${st.as === 2 ? '주행 ' + fmtS(st.run) : st.as === 4 ? '종료' : st.as === 1 ? '준비' : ''} · 속도 ${(st.v * 3.6).toFixed(0)} km/h · 인식 콘 ${(st.seen || []).length}개</div>
      <table><thead><tr><th>구간</th><th class="n">시간</th></tr></thead><tbody>${rows}</tbody></table>`;
  }
  window.AV = { geom, Sim, draw, progressHTML, seenCones };
})();
