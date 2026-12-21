/* ================================================================
   report.js — BÁO CÁO TUẦN (sáng thứ Hai): tính dữ liệu + soạn 2 tin chữ + vẽ ảnh DASHBOARD TIẾN ĐỘ (PNG)
   Không dùng thư viện ngoài: tự vẽ ảnh bằng bộ chữ Source Sans Pro (SIL OFL) trong fontatlas.js, mã hóa PNG bằng zlib có sẵn của Node.
   ================================================================ */
'use strict';
const zlib = require('zlib');
const ATLAS = require('./fontatlas.js');

/* ---------- ngày ---------- */
function addDays(iso, n) { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function dm(iso) { return iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) : ''; }
function diffDays(a, b) { return Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000); }
function dow(iso) { return new Date(iso + 'T00:00:00Z').getUTCDay(); }   // 0=CN

/* ---------- dữ liệu ---------- */
function isoOf(v) { return v ? String(v).slice(0, 10) : ''; }
// tên khách gọn: bỏ "CÔNG TY TNHH / CP / HỘ KINH DOANH...", viết hoa chữ đầu mỗi từ
function shortCust(s) {
  s = String(s || '').split(/[\r\n]/)[0].replace(/[\s-]+$/, '').split(/\s-\s|-\s/)[0].trim();
  s = s.replace(/^(CÔNG TY|CTY)\s+(TNHH|CP|CỔ PHẦN)?\s*(MTV)?\s*/i, '').replace(/^(HỘ KINH DOANH|HKD|DNTN|TNHH|CP)\s+/i, '').trim();
  s = s.toLowerCase().replace(/(^|\s)(\S+)/g, function (m, a, w) { return a + (/^[a-z]{1,2}$/.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)); });
  return s.slice(0, 40);
}
function buildData(orders, tasks, baseIso) {
  const end = addDays(baseIso, 13), G = {};   // gom Cơ khí + Điện cùng số đơn thành 1 công trình
  let held = 0; const heldCodes = {};
  Object.keys(orders || {}).forEach(function (id) {
    const o = orders[id]; if (!o || o.legacy || o.dept === 'dien') return;   // báo cáo chỉ theo Cơ khí (Điện hay cập nhật trễ)
    const its = (o.items || []).filter(function (i) { return i && String(i.name || '').trim(); });
    if (!its.length) return;
    if (its.length && its.every(function (i) { return i.status === 'ĐÃ GIAO'; })) return;
    const code = o.code || o.id;
    if ((o.hold && o.hold.since) || its.every(function (i) { return i.status === 'TẠM HOÃN' || i.status === 'ĐÃ GIAO'; })) { if (!heldCodes[code]) { heldCodes[code] = 1; held++; } return; }
    let sn = ''; (o.progressSnapshots || []).forEach(function (s) { const d = isoOf(s && s.deliveryDate); if (d && (!sn || d < sn)) sn = d; });
    const rec = { o: o, its: its, code: code, dien: o.dept === 'dien', eff: isoOf(o.sched && o.sched.ship) || sn, sn: sn };
    (G[code] = G[code] || []).push(rec);
  });
  const P = [], pending = []; let over = 0;
  Object.keys(G).forEach(function (code) {
    const recs = G[code], main = recs.filter(function (r) { return !r.dien; })[0] || recs[0];
    // Cơ khí đổi lịch thì Điện đổi theo -> lấy lịch của Cơ khí làm chuẩn
    const eff = main.eff || (recs.filter(function (r) { return r.eff; })[0] || {}).eff || '';
    const o = main.o, its = main.its;
    let nIt = 0, nDone = 0, nWork = 0, tkOpen = 0, tkLate = 0; const who = {};
    recs.forEach(function (r) {
      nIt += r.its.length; nDone += r.its.filter(function (i) { return /XONG|GIAO/.test(i.status || ''); }).length; nWork += r.its.filter(function (i) { return i.status === 'ĐANG SẢN XUẤT'; }).length;
      Object.keys(tasks || {}).map(function (k) { return tasks[k]; }).filter(function (t) { return t && t.orderId === r.o.id && t.status !== 'Xong'; }).forEach(function (t) { tkOpen++; if (t.date && isoOf(t.date) < baseIso) tkLate++; if (t.who) who[t.who] = 1; });
    });
    const late = !!eff && eff < baseIso, allDone = nIt > 0 && nDone === nIt;
    if (late && !allDone) over++;                       // quá hạn mà chưa xong (không tạm dừng — đơn tạm dừng đã loại ở trên)
    if (late && allDone) return;
    // tên thiết bị: đơn nhiều hạng mục -> lấy phần thiết bị trong "Khách - Thiết bị"; đơn 1 hạng mục -> tên hạng mục
    const cl = String(o.customerInfo || '').split(/[\r\n]+/).map(function (x) { return x.trim(); }).filter(Boolean);
    let equip = cl.length > 1 ? cl.slice(1).join(' ') : (cl[0] || '').split(/\s-\s|-\s/).slice(1).join(' - ');
    equip = equip.replace(/[…\.]+\s*$/, '').replace(/\s+/g, ' ').trim();
    const first = its.length ? String(its[0].name).replace(/\s+/g, ' ').trim().replace(/[:：]\s*$/, '') : '';
    const name = ((its.length > 1 && equip.length >= 4) ? equip : (first || equip || cl[0] || '')).split(' / ')[0].replace(/\s+/g, ' ').trim();
    const sc = (recs.filter(function (r) { return r.o.sched && r.o.sched.rev; })[0] || main).o.sched || {};
    const project = { id: o.id, code: code, due: eff, name: name.slice(0, 70), cust: shortCust(o.customerInfo || (recs[0].o.customerInfo)),
      late: late, lateDays: late ? diffDays(baseIso, eff) : 0, nIt: nIt, nDone: nDone, nWork: nWork, rev: sc.rev || 0, orig: isoOf(sc.orig) || main.sn,
      tkOpen: tkOpen, tkLate: tkLate, who: Object.keys(who).sort() };
    pending.push(project);
    if (eff && eff <= end) P.push(project);
  });
  P.sort(function (a, b) { return a.due < b.due ? -1 : a.due > b.due ? 1 : (a.code < b.code ? -1 : 1); });
  return { base: baseIso, end: end, P: P, pending: pending, over: over, overCk: over, overDien: 0, held: held };
}

/* ---------- tin chữ: 1 tin tóm tắt lịch thử máy & xuất hàng (báo cáo vật tư làm sau) ---------- */
const WD = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
function messages(D) {
  const base = D.base, head = 'BÁO CÁO TIẾN ĐỘ TUẦN ' + dm(base) + ' (' + dm(base) + ' – ' + dm(D.end) + ')';
  const up = D.P.filter(function (p) { return !p.late; }), lt = D.P.filter(function (p) { return p.late; });
  const L = [head];
  if (!up.length) L.push('Không có công trình nào đến lịch thử máy & xuất hàng trong 2 tuần tới.');
  else {
    L.push('Lịch thử máy & xuất hàng 2 tuần tới (' + up.length + ' công trình):');
    let cur = '';
    up.forEach(function (p) {
      if (p.due !== cur) {
        cur = p.due; const nd = diffDays(p.due, base);
        L.push('', WD[dow(p.due)] + ' ' + dm(p.due) + (nd <= 0 ? ' — HÔM NAY' : (nd === 1 ? ' (ngày mai)' : '')));
      }
      L.push('• [' + p.code + '] ' + (p.cust ? p.cust + ' – ' : '') + p.name + ': thử máy & xuất hàng');
      if (p.rev && p.orig && p.orig !== p.due) L.push('   ⚠ ' + (p.due > p.orig ? 'DỜI LỊCH' : 'ĐỔI LỊCH') + ': từ ' + dm(p.orig) + ' sang ' + dm(p.due) + ' (lần ' + p.rev + ')');
      else if (p.rev) L.push('   ✓ Đã xác nhận lịch (lần ' + p.rev + ')');
    });
  }
  // 1 tin duy nhất: lịch 2 tuần tới + đơn quá hạn chưa xong (ngắn gọn, ≤1700 ký tự)
  if (lt.length) {
    L.push('', '⚠ QUÁ HẠN CHƯA XONG — chưa giao, không tạm dừng (' + lt.length + ' công trình):');
    const rows = lt.slice().sort(function (a, b) { return b.lateDays - a.lateDays; }).map(function (p) {
      return '• [' + p.code + '] ' + (p.cust ? p.cust + ' – ' : '') + p.name + ': hạn ' + dm(p.due) + ' (' + WD[dow(p.due)] + '), trễ ' + p.lateDays + ' ngày · xong ' + p.nDone + '/' + p.nIt + ' hạng mục';
    });
    let more = 0; while (rows.length > 1 && (L.join('\n') + '\n' + rows.join('\n')).length > 1700) { rows.pop(); more++; }
    rows.forEach(function (r) { L.push(r); });
    if (more) L.push('… và ' + more + ' công trình nữa (xem trên web, trang Kế hoạch).');
  }
  L.push('', '━━━━━━━━━━', 'TỔNG KẾT', '• Thử máy & xuất hàng 2 tuần tới: ' + up.length + ' công trình', '• Quá hạn chưa xong: ' + lt.length + ' công trình');
  return { tin1: L.join('\n'), tin2: '' };
}

/* ---------- bộ vẽ ---------- */
let GLYPH = null;
function glyphs() { if (!GLYPH) GLYPH = zlib.inflateSync(Buffer.from(ATLAS.z, 'base64')); return GLYPH; }
function Canvas(w, h, bg) {
  this.w = w; this.h = h; this.d = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) { this.d[i * 3] = bg[0]; this.d[i * 3 + 1] = bg[1]; this.d[i * 3 + 2] = bg[2]; }
}
Canvas.prototype.px = function (x, y, c, a) {
  if (x < 0 || y < 0 || x >= this.w || y >= this.h || a <= 0) return;
  const i = (y * this.w + x) * 3, d = this.d;
  if (a >= 1) { d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; return; }
  d[i] = d[i] + (c[0] - d[i]) * a; d[i + 1] = d[i + 1] + (c[1] - d[i + 1]) * a; d[i + 2] = d[i + 2] + (c[2] - d[i + 2]) * a;
};
Canvas.prototype.rect = function (x, y, w, h, c, a) { x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h); for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) this.px(i, j, c, a == null ? 1 : a); };
// hình chữ nhật bo góc, có thể viền (stroke>0 chỉ vẽ viền)
Canvas.prototype.rrect = function (x, y, w, h, r, c, stroke, a) {
  r = Math.min(r, w / 2, h / 2); const cx = x + w / 2, cy = y + h / 2, hw = w / 2 - r, hh = h / 2 - r;
  for (let j = Math.floor(y) - 1; j <= Math.ceil(y + h); j++) for (let i = Math.floor(x) - 1; i <= Math.ceil(x + w); i++) {
    const px = i + 0.5 - cx, py = j + 0.5 - cy, qx = Math.abs(px) - hw, qy = Math.abs(py) - hh;
    const dist = Math.sqrt(Math.max(qx, 0) * Math.max(qx, 0) + Math.max(qy, 0) * Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
    let cov = stroke ? Math.min(Math.max(0.5 - dist, 0), 1) * Math.min(Math.max(dist + stroke + 0.5, 0), 1) : Math.min(Math.max(0.5 - dist, 0), 1);
    if (cov > 0) this.px(i, j, c, cov * (a == null ? 1 : a));
  }
};
// hình quạt tròn (độ, 0 = hướng 3 giờ, chiều kim đồng hồ); a1>a0
Canvas.prototype.pie = function (cx, cy, R, a0, a1, c) {
  for (let j = Math.floor(cy - R) - 1; j <= Math.ceil(cy + R); j++) for (let i = Math.floor(cx - R) - 1; i <= Math.ceil(cx + R); i++) {
    const dx = i + 0.5 - cx, dy = j + 0.5 - cy, r = Math.sqrt(dx * dx + dy * dy); if (r > R + 1) continue;
    let ang = Math.atan2(dy, dx) * 180 / Math.PI; while (ang < a0) ang += 360; while (ang >= a0 + 360) ang -= 360;
    if (ang <= a1) this.px(i, j, c, Math.min(Math.max(R - r + 0.5, 0), 1));
  }
};
Canvas.prototype.disc = function (cx, cy, R, c) { this.pie(cx, cy, R, 0, 360, c); };
function fontOf(bold) { return ATLAS.fonts[bold ? 'b' : 'r']; }
Canvas.prototype.measure = function (str, size, bold) {
  const F = fontOf(bold), s = size / ATLAS.em; let w = 0;
  for (const ch of String(str)) { const g = F.g[ch] || F.g['?']; if (g) w += g[0] * s; }
  return w;
};
// vẽ chữ: y = mép trên dòng; anchor 'l' | 'c' | 'r'
Canvas.prototype.text = function (str, x, y, size, col, bold, anchor) {
  const F = fontOf(bold), s = size / ATLAS.em, G = glyphs(); str = String(str);
  if (anchor === 'c') x -= this.measure(str, size, bold) / 2; else if (anchor === 'r') x -= this.measure(str, size, bold);
  let pen = x;
  for (const ch of str) {
    const g = F.g[ch] || F.g['?']; if (!g) continue;
    const adv = g[0], ox = g[1], oy = g[2], w = g[3], h = g[4], off = g[5];
    if (off >= 0 && w > 0) {
      const gx = pen + ox * s, gy = y + oy * s, dw = Math.ceil(w * s) + 1, dh = Math.ceil(h * s) + 1;
      for (let dj = 0; dj < dh; dj++) for (let di = 0; di < dw; di++) {
        let acc = 0;
        for (let sj = 0; sj < 2; sj++) for (let si = 0; si < 2; si++) {
          const sx = (di + 0.25 + si * 0.5 + (Math.floor(gx) - gx)) / s - 0.5, sy = (dj + 0.25 + sj * 0.5 + (Math.floor(gy) - gy)) / s - 0.5;
          const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
          const at = function (xx, yy) { return (xx < 0 || yy < 0 || xx >= w || yy >= h) ? 0 : G[off + yy * w + xx]; };
          acc += (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
        }
        const a = acc / 4 / 255; if (a > 0.02) this.px(Math.floor(gx) + di, Math.floor(gy) + dj, col, Math.min(a, 1));
      }
    }
    pen += adv * s;
  }
  return pen - x;
};
Canvas.prototype.fit = function (str, size, bold, maxw) { str = String(str); if (this.measure(str, size, bold) <= maxw) return str; while (str.length > 1 && this.measure(str + '…', size, bold) > maxw) str = str.slice(0, -1); return str + '…'; };
let CRC = null;
function crc32(buf) { if (!CRC) { CRC = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); CRC[n] = c; } } let c = -1; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
Canvas.prototype.png = function () {
  const w = this.w, h = this.h, raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; this.d.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3); }
  const chunk = function (type, data) { const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0); const td = Buffer.concat([Buffer.from(type, 'ascii'), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td), 0); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
};

/* ---------- ảnh DASHBOARD TIẾN ĐỘ ---------- */
const NAVY = [13, 40, 74], BLUE = [31, 95, 168], ORG = [214, 120, 20], RED = [205, 48, 48], GRN = [30, 140, 80], AMB = [176, 130, 0], GREY = [190, 200, 215], INK = [20, 40, 70], MUTE = [110, 125, 145], LINE = [215, 224, 236];
function urgency(n) { return n <= 0 ? [RED, 'HÔM NAY'] : (n <= 3 ? [ORG, 'còn ' + n + ' ngày'] : (n <= 7 ? [AMB, 'còn ' + n + ' ngày'] : [GRN, 'còn ' + n + ' ngày'])); }
function mix(c, k) { return [c[0] + (255 - c[0]) * k, c[1] + (255 - c[1]) * k, c[2] + (255 - c[2]) * k]; }
function dashboardPng(D) {
  const P = D.P, W = 1080, rows = Math.max(P.length, 1), H = 190 + 25 + 128 + 32 + 300 + 30 + 56 + 64 + rows * 96 + 40 + 120;
  const g = new Canvas(W, H, [244, 247, 251]);
  g.rect(0, 0, W, 190, NAVY);
  g.text('DASHBOARD TIẾN ĐỘ — TUẦN ' + dm(D.base), 48, 22, 54, [255, 255, 255], true);
  g.text('Lịch thử máy & xuất hàng 2 tuần tới + đơn quá hạn chưa xong', 48, 96, 34, [190, 215, 245], false);
  const wd = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'][dow(D.base)];
  g.text(wd + ' ' + D.base.slice(8, 10) + '/' + D.base.slice(5, 7) + '/' + D.base.slice(0, 4) + '  ·  ' + dm(D.base) + ' – ' + dm(D.end), 48, 140, 28, [255, 214, 120], true);
  const nIt = P.reduce(function (s, p) { return s + p.nIt; }, 0), nDone = P.reduce(function (s, p) { return s + p.nDone; }, 0), nWork = P.reduce(function (s, p) { return s + p.nWork; }, 0);
  const tile = function (x, y, big, small, col) { g.rrect(x, y, 240, 128, 18, [255, 255, 255]); g.rrect(x, y, 240, 128, 18, LINE, 2); g.text(String(big), x + 20, y + 8, 56, col, true); g.text(small, x + 20, y + 82, 23, MUTE, false); };
  let y = 215;
  tile(48, y, P.filter(function (p) { return !p.late; }).length, 'công trình 2 tuần tới', BLUE); tile(306, y, P.filter(function (p) { return p.due === D.base; }).length, 'giao hôm nay', RED);
  tile(564, y, nDone + '/' + nIt, 'hạng mục đã xong', GRN); tile(822, y, D.over, 'quá hạn chưa giao', [160, 40, 40]);
  y += 160;
  g.rrect(48, y, W - 96, 300, 18, [255, 255, 255]); g.rrect(48, y, W - 96, 300, 18, LINE, 2);
  g.text('Tình trạng hạng mục', 72, y + 14, 31, INK, true);
  const segs = [['Đang sản xuất', nWork, BLUE], ['Chưa sản xuất', Math.max(nIt - nDone - nWork, 0), GREY], ['Đã xong', nDone, GRN]], cx = 230, cy = y + 170, R = 100;
  if (nIt > 0) { let a0 = -90; segs.forEach(function (s) { if (s[1] > 0) { const a1 = a0 + 360 * s[1] / nIt; g.pie(cx, cy, R, a0, a1, s[2]); a0 = a1; } }); } else g.disc(cx, cy, R, GREY);
  g.disc(cx, cy, 62, [255, 255, 255]);
  g.text((nIt ? Math.round(100 * nDone / nIt) : 0) + '%', cx, cy - 24, 42, INK, true, 'c'); g.text('đã xong', cx, cy + 22, 20, MUTE, false, 'c');
  let ly = y + 90; segs.forEach(function (s) { g.rrect(420, ly + 6, 26, 26, 6, s[2]); g.text(s[0], 462, ly - 2, 29, INK, false); g.text(s[1] + '  (' + (nIt ? Math.round(100 * s[1] / nIt) : 0) + '%)', 820, ly - 2, 29, INK, true); ly += 60; });
  y += 330;
  g.text('Biểu đồ Gantt — tiến độ giao hàng', 48, y, 33, INK, true); y += 54;
  const gx0 = 330, gw = W - 48 - gx0, cw = gw / 14, gh = 70 + rows * 96 + 20;
  g.rrect(48, y, W - 96, gh, 18, [255, 255, 255]); g.rrect(48, y, W - 96, gh, 18, LINE, 2);
  for (let i = 0; i < 14; i++) {
    const day = addDays(D.base, i), x = gx0 + i * cw, w = dow(day);
    if (w === 0 || w === 6) g.rect(x, y + 40, cw, 20 + rows * 96, [240, 244, 249]);
    g.text(dm(day), x + cw / 2, y + 12, 15, MUTE, false, 'c');
  }
  let yy = y + 66;
  if (!P.length) g.text('Không có công trình nào đến hạn trong 2 tuần tới.', 70, yy + 20, 28, MUTE, false);
  P.forEach(function (p) {
    const nd = diffDays(p.due, D.base), col = urgency(nd)[0], span = Math.max(1, Math.min(14, nd + 1));
    g.text(p.code, 68, yy + 2, 23, BLUE, true);
    g.text(g.fit((p.cust ? p.cust + ' – ' : '') + p.name, 21, false, 240), 68, yy + 34, 21, [70, 85, 105], false);
    g.rrect(gx0, yy + 14, span * cw, 48, 10, mix(col, 0.55));
    const fw = p.nIt ? span * cw * (p.nDone / p.nIt) : 0; if (fw > 6) g.rrect(gx0, yy + 14, fw, 48, 10, col);
    const lab = (p.late ? 'QUÁ HẠN ' + p.lateDays + ' ngày (hạn ' + dm(p.due) + ')' : 'giao ' + dm(p.due)) + (p.rev ? ' · lần ' + p.rev + (p.orig ? ' (gốc ' + dm(p.orig) + ')' : '') : '') + ' · ' + p.nDone + '/' + p.nIt + ' xong';
    const lw = g.measure(lab, 20, true), lx = gx0 + span * cw + 12;
    if (lx + lw > W - 56) g.text(lab, gx0 + 12, yy + 22, 20, fw > lw * 0.7 ? [255, 255, 255] : [30, 40, 60], true); else g.text(lab, lx, yy + 22, 20, [30, 40, 60], true);
    yy += 96;
  });
  g.rect(gx0 + 0.5 * cw - 1, y + 36, 3, 30 + rows * 96, RED); g.text('hôm nay', gx0 + 0.5 * cw, yy + 8, 16, RED, true, 'c');
  y = yy + 50;
  g.text('Đang tạm dừng: ' + D.held + ' đơn   ·   Quá hạn chưa giao: ' + D.over + ' đơn', 48, y, 24, MUTE, true);
  g.text('Cơ khí + Điện tính chung 1 công trình · bot tự đăng 7:30 sáng thứ Hai.', 48, y + 38, 22, [130, 145, 165], false);
  const out = new Canvas(W, Math.min(H, y + 90), [244, 247, 251]); g.d.copy(out.d, 0, 0, out.w * out.h * 3);
  return out.png();
}

/* ---------- báo cáo tuần riêng cho Điện (Bot sản xuất điện, nhóm Thiết bị Điện) ---------- */
// Đơn Điện chưa giao, không tạm dừng; nội dung = các bước công việc (tdSteps) trễ hạn / đến hạn trong tuần / đang làm. Không có vật tư.
// 08e: Bao cao Dien theo dung 7 hang muc tab TD: ten hang muc hien tai, han = lich doi (moved) neu co, tien do = so hang muc xong,
// bao hang muc chua co nguoi + vat tu da co; don/viec chua lap hang muc gom 1 danh sach ngan o cuoi.
const RT_NAME = { vo: 'Thiết kế vỏ tủ và dự toán vật tư', bv: 'Thiết kế bản vẽ', tc: 'Lắp đặt - Thi công tủ điện', lt: 'Kiểm tra tủ', lap: 'Lập trình', hmi: 'Thiết kế giao diện HMI', hc: 'Hoàn công, in bản vẽ, HDVH', rd: 'Ra dây, gá tủ, chạy vận hành, đóng gói' };
const RT_WHO_NEED = { vo: 1, bv: 1, lt: 1, lap: 1, hmi: 1 };
function noDauR(s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\u0111/gi, 'd').toLowerCase(); }
function matCount(o) {
  let n = 0, have = 0;
  (o.materials || []).forEach(function (m) {
    if (!m || m.section === true || !String(m.name || '').trim()) return;
    const hasQty = m.qty !== undefined && m.qty !== null && m.qty !== '';
    if (!hasQty && !String(m.unit || '').trim() && !String(m.spec || '').trim() && !String(m.supplier || '').trim()) return;
    if (/(^|[^a-z])x{3,}([^a-z]|$)/i.test(String(m.note || ''))) return;
    n++; if (/da co|da mua|nhap kho|du kho|co tai kho/.test(noDauR(m.status))) have++;
  });
  return { n: n, have: have };
}
function buildDien(orders, baseIso) {
  const wEnd = addDays(baseIso, 6), out = [], loose = []; let held = 0;
  const shipOf = function (o) { let d = isoOf(o.sched && o.sched.ship); if (d) return d; (o.progressSnapshots || []).forEach(function (s) { const x = isoOf(s && s.deliveryDate); if (x && (!d || x < d)) d = x; }); return d; };
  const ck = {}; Object.keys(orders || {}).forEach(function (id) { const o = orders[id]; if (o && !o.legacy && o.dept !== 'dien') { const d = shipOf(o); if (d) ck[o.code || o.id] = d; } });
  Object.keys(orders || {}).forEach(function (id) {
    const o = orders[id]; if (!o || o.legacy || o.dept !== 'dien') return;
    const its = (o.items || []).filter(function (i) { return i && String(i.name || '').trim(); });
    if (!its.length || its.every(function (i) { return i.status === 'ĐÃ GIAO'; })) return;
    if ((o.hold && o.hold.since) || its.every(function (i) { return i.status === 'TẠM HOÃN' || i.status === 'ĐÃ GIAO'; })) { held++; return; }
    const own = shipOf(o), due = ck[o.code || o.id] || own;
    const shift = own && due ? diffDays(due, own) : 0;   // so ngay Co khi doi lich so voi ngay Dien dang giu
    const name = String(its[0].name || '').replace(/\s+/g, ' ').trim().replace(/[:：]\s*$/, '').slice(0, 60) + (its.length > 1 ? ' (+' + (its.length - 1) + ' hạng mục)' : '');
    const prodDone = its.every(function (i) { return i.status === 'SẢN XUẤT XONG' || i.status === 'ĐÃ GIAO'; });   // 21/12: tu da san xuat xong thi muc 1-4 coi nhu xong
    const steps = (o.tdSteps || []).map(function (t) { return (prodDone && t && !t.na && !t.done && { vo: 1, bv: 1, tc: 1, lt: 1 }[t.k]) ? Object.assign({}, t, { done: true }) : t; }).filter(function (t) { return t && (RT_NAME[t.k] || String(t.t || '').trim()); });
    if (!steps.length) { loose.push({ code: o.code || o.id, name: name, due: due, doing: its.some(function (i) { return i.status === 'ĐANG SẢN XUẤT'; }) }); return; }
    const late = [], week = [], doing = [], noWho = [], open = [];
    const tcOn = steps.some(function (y) { return y.k === 'tc' && (y.done || y.res === 'Đang làm' || y.res === 'Đang thi công'); });
    steps.forEach(function (t, i) {
      if (t.done || t.na) return;
      let d = isoOf(t.moved || t.due); if (d && !t.moved && shift && { tc: 1, lt: 1, lap: 1, hmi: 1, hc: 1, rd: 1 }[t.k]) d = addDays(d, shift);
      const r = { n: i + 1, t: (RT_NAME[t.k] || String(t.t)).replace(/\s+/g, ' ').trim().slice(0, 60), due: d, moved: !!t.moved, who: String(t.who || '').trim(), res: String(t.res || '') };
      const hide = tcOn && (t.k === 'vo' || t.k === 'bv'); if (hide) r.who = '';
      r.need = !!RT_WHO_NEED[t.k] && !r.who && !hide; open.push(r);
      if (r.need) noWho.push(i + 1);
      if (d && d < baseIso) { r.lateDays = diffDays(baseIso, d); late.push(r); } else if (d && d <= wEnd) week.push(r); else if (r.res === 'Đang làm' || r.res === 'Đang thi công') doing.push(r);
    });
    const nDone = steps.filter(function (t) { return t.done && !t.na; }).length;
    out.push({ code: o.code || o.id, cust: shortCust(o.customerInfo), name: name, due: due, late: !!due && due < baseIso, lateDays: due && due < baseIso ? diffDays(baseIso, due) : 0,
      left: due && due >= baseIso ? diffDays(due, baseIso) : null, nSteps: steps.filter(function (t) { return !t.na; }).length, nDone: nDone, sLate: late, sWeek: week, sDoing: doing, noWho: noWho, sOpen: open, mat: matCount(o) });
  });
  out.sort(function (a, b) { return (b.sLate.length ? 1 : 0) - (a.sLate.length ? 1 : 0) || ((a.due || '9') < (b.due || '9') ? -1 : (a.due || '9') > (b.due || '9') ? 1 : (a.code < b.code ? -1 : 1)); });
  loose.sort(function (a, b) { return a.code < b.code ? -1 : 1; });
  return { base: baseIso, end: wEnd, P: out, loose: loose, held: held };
}
function dienMessage(D) {
  const L = ['BÁO CÁO CÔNG VIỆC ĐIỆN TUẦN ' + dm(D.base) + ' – ' + dm(D.end)];
  if (!D.P.length && !D.loose.length) { L.push('Không có đơn Điện nào đang làm.'); return L.join('\n'); }
  const nLate = D.P.reduce(function (s, p) { return s + p.sLate.length; }, 0), nWeek = D.P.reduce(function (s, p) { return s + p.sWeek.length; }, 0), nNo = D.P.reduce(function (s, p) { return s + p.noWho.length; }, 0);
  L.push(D.P.length + ' đơn Điện đang làm · ' + nLate + ' hạng mục trễ · ' + nWeek + ' hạng mục đến hạn trong tuần' + (nNo ? ' · ' + nNo + ' hạng mục chưa có người' : '') + (D.held ? ' · ' + D.held + ' đơn tạm dừng' : '') + '.');
  const fmt = function (r, tag) { return '   - ' + r.n + '. ' + r.t + (r.who ? ' (' + r.who + ')' : (r.need ? ' (chưa có người)' : '')) + ': ' + tag; };
  D.P.forEach(function (p) {
    L.push('', '• [' + p.code + '] ' + (p.cust ? p.cust + ' – ' : '') + p.name);
    L.push('   Giao ' + (p.due ? dm(p.due) + (p.late ? ' (TRỄ ' + p.lateDays + ' ngày)' : ' (còn ' + p.left + ' ngày)') : 'chưa có ngày') + ' · xong ' + p.nDone + '/' + p.nSteps + ' hạng mục' + (p.mat.n ? ' · vật tư đã có ' + p.mat.have + '/' + p.mat.n : ''));
    p.sLate.forEach(function (r) { L.push(fmt(r, '⚠ trễ ' + r.lateDays + ' ngày (hạn ' + (r.moved ? 'đã dời ' : '') + dm(r.due) + ')')); });
    p.sWeek.forEach(function (r) { L.push(fmt(r, 'hạn ' + WD[dow(r.due)] + ' ' + dm(r.due))); });
    p.sDoing.forEach(function (r) { L.push(fmt(r, 'đang làm' + (r.due ? ', hạn ' + dm(r.due) : ''))); });
    if (p.noWho.length) L.push('   Chưa sắp người: mục ' + p.noWho.join(', '));
    if (!p.sLate.length && !p.sWeek.length && !p.sDoing.length) L.push('   Tuần này không có hạng mục nào đến hạn.');
  });
  if (D.loose.length) {
    L.push('', 'VIỆC ĐƠN LẺ / CHƯA LẬP HẠNG MỤC (' + D.loose.length + '):');
    D.loose.forEach(function (x) { L.push('   - ' + String(x.code).replace(/^2026-/, '') + ' ' + x.name.slice(0, 55) + (x.due ? ' · giao ' + dm(x.due) : '')); });
  }
  L.push('', '━━━━━━━━━━', 'TỔNG KẾT', '• Đơn đang làm theo hạng mục: ' + D.P.length + ' đơn, ' + D.P.reduce(function (s, p) { return s + p.sOpen.length; }, 0) + ' hạng mục chưa xong',
    '• Trễ: ' + nLate + ' · đến hạn trong tuần: ' + nWeek + ' · chưa có người: ' + nNo, '• Việc đơn lẻ / chưa lập hạng mục: ' + D.loose.length, '• Tạm dừng (không tính): ' + D.held);
  return L.join('\n');
}
/* ---------- ảnh LỊCH THIẾT KẾ 2 TUẦN (gửi nhóm thiết kế) ---------- */
// list = [{code, due, rows:[{name, who, dl}]}] chỉ gồm hạng mục chưa có bản vẽ
function designPng(list, base) {
  const W = 1400, X0 = 560, gw = W - 40 - X0, cw = gw / 14, RH = 46, HH = 92;
  const nRow = list.reduce(function (s, o) { return s + o.rows.length; }, 0);
  const top = 200, gh = 56 + list.length * HH + nRow * RH + 16, H = top + gh + 90;
  const g = new Canvas(W, H, [244, 247, 251]);
  g.rect(0, 0, W, 150, NAVY);
  g.text('LỊCH THIẾT KẾ 2 TUẦN', 40, 18, 52, [255, 255, 255], true);
  g.text(dm(base) + ' – ' + dm(addDays(base, 13)) + '  ·  ' + list.length + ' đơn, ' + nRow + ' hạng mục chưa có bản vẽ', 40, 96, 28, [255, 214, 120], true);
  g.text('Thanh màu = thời gian còn lại để vẽ  ·  ô đỏ đậm = ngày giao hàng', 40, 162, 24, MUTE, false);
  g.rrect(20, top, W - 40, gh, 16, [255, 255, 255]); g.rrect(20, top, W - 40, gh, 16, LINE, 2);
  for (let i = 0; i < 14; i++) {
    const day = addDays(base, i), x = X0 + i * cw;
    if (dow(day) === 0) g.rect(x, top + 2, cw, gh - 4, [238, 242, 248]);
    g.rect(x, top + 2, 1, gh - 4, LINE);
    g.text(dm(day), x + cw / 2, top + 14, 19, i === 0 ? RED : MUTE, i === 0, 'c');
  }
  let y = top + 56;
  list.forEach(function (o) {
    g.rect(22, y, W - 44, HH - 8, [228, 236, 248]);
    g.text(o.code, 40, y + 8, 27, BLUE, true);
    const n = o.due ? diffDays(o.due, base) : null;
    g.text(o.due ? 'giao ' + dm(o.due) + (n < 0 ? ' · trễ ' + (-n) + ' ngày' : ' · còn ' + n + ' ngày') : 'chưa có ngày giao', 230, y + 11, 22, n != null && n <= 7 ? RED : INK, false);
    if (n != null && n >= 0 && n < 14) g.rect(X0 + n * cw + 3, y + 8, cw - 6, 34, RED);
    g.text(g.fit(o.title || '', 24, true, W - 90), 40, y + 46, 24, INK, true);
    y += HH;
    o.rows.forEach(function (it) {
      g.text(g.fit(it.name, 22, false, 400), 40, y + 9, 22, INK, false);
      g.text(g.fit(it.who || '?', 20, true, 90), X0 - 16, y + 10, 20, it.who ? MUTE : RED, true, 'r');
      if (!it.dl) g.text('chưa có hạn vẽ', X0 + 10, y + 9, 21, ORG, false);
      else {
        const d = diffDays(it.dl, base), col = urgency(Math.max(d, 0))[0];
        const label = d < 0 ? 'trễ ' + (-d) + ' ngày (hạn ' + dm(it.dl) + ')' : 'hạn ' + dm(it.dl) + (d >= 14 ? ' →' : '');
        const bw = cw * Math.max(1, Math.min(14, d + 1)) - 6;
        g.rrect(X0 + 3, y + 7, bw, RH - 16, 8, d < 0 ? RED : col);
        if (g.measure(label, 19, true) + 16 <= bw) g.text(label, X0 + 13, y + 10, 19, [255, 255, 255], true);
        else g.text(label, X0 + bw + 14, y + 10, 19, INK, true);
      }
      y += RH;
    });
  });
  g.text('Nhà Máy Sản Xuất Phương Quân', 40, H - 56, 22, MUTE, false);
  return g.png();
}

/* ---------- ảnh CƠ KHÍ CẦN SẢN XUẤT & LỊCH XUẤT HÀNG (liệt kê từng máy, gửi nhóm công ty) ---------- */
// list = [{code, title, due, rows:[{name, st}]}] chỉ gồm máy chưa xong
function prodPng(list, base) {
  const W = 1400, X0 = 830, gw = W - 40 - X0, RH = 42, HH = 92;
  let span = 14; list.forEach(function (o) { if (o.due) span = Math.max(span, diffDays(o.due, base) + 1); });
  span = Math.min(70, Math.ceil(span / 7) * 7);
  const cw = gw / span, top = 330, nRow = list.reduce(function (s, o) { return s + o.rows.length; }, 0);
  const gh = 56 + list.length * HH + nRow * RH + 14, H = top + gh + 200;
  const g = new Canvas(W, H, [244, 247, 251]);
  const kind = function (st) { return st === 'ĐANG SẢN XUẤT' ? ['đang SX', BLUE] : st === 'GIA CÔNG NGOÀI' ? ['GC ngoài', ORG] : ['chưa làm', MUTE]; };
  const count = function (rows, k) { return rows.filter(function (x) { return kind(x.st)[0] === k; }).length; };
  const all = list.reduce(function (s, o) { return s.concat(o.rows); }, []);
  g.rect(0, 0, W, 140, NAVY);
  g.text('CƠ KHÍ CẦN SẢN XUẤT & LỊCH XUẤT HÀNG', 40, 16, 46, [255, 255, 255], true);
  g.text('Tính đến ' + dm(base) + '/' + base.slice(0, 4) + '  ·  ' + list.length + ' đơn, ' + nRow + ' máy/thiết bị', 40, 88, 28, [255, 214, 120], true);
  [[nRow, 'máy/thiết bị cần sản xuất', NAVY], [count(all, 'đang SX'), 'đang sản xuất', BLUE], [count(all, 'chưa làm'), 'chưa làm', MUTE]].forEach(function (t, i) {
    const x = 40 + i * 447;
    g.rrect(x, 160, 427, 120, 16, [255, 255, 255]); g.rrect(x, 160, 427, 120, 16, LINE, 2);
    g.text(String(t[0]), x + 22, 164, 60, t[2], true); g.text(t[1], x + 22, 240, 24, MUTE, false);
  });
  g.text('Thanh = thời gian còn lại đến ngày xuất hàng của đơn  ·  không tính hàng gia công ngoài', 40, 294, 23, MUTE, false);
  g.rrect(20, top, W - 40, gh, 16, [255, 255, 255]); g.rrect(20, top, W - 40, gh, 16, LINE, 2);
  g.text('Máy / thiết bị', 40, top + 16, 23, MUTE, true);
  g.text('Tình trạng', X0 - 20, top + 16, 23, MUTE, true, 'r');
  for (let i = 0; i < span; i += 7) { const x = X0 + i * cw; g.rect(x, top + 2, 1, gh - 4, LINE); g.text(dm(addDays(base, i)), x + 6, top + 18, 19, MUTE, false); }
  let y = top + 56;
  list.forEach(function (o) {
    const d = o.due ? diffDays(o.due, base) : null, col = d == null ? ORG : d < 0 ? RED : urgency(d)[0];
    g.rect(22, y, W - 44, HH - 8, [228, 236, 248]);
    g.text(o.code, 40, y + 8, 28, BLUE, true);
    g.text(d == null ? 'chưa có ngày xuất' : 'xuất ' + dm(o.due) + (d < 0 ? ' · trễ ' + (-d) + ' ngày' : ' · còn ' + d + ' ngày'), 240, y + 12, 23, d != null && d < 0 ? RED : INK, true);
    g.text(o.rows.length + ' máy', W - 40, y + 8, 30, NAVY, true, 'r');
    g.text(g.fit(o.title || '', 22, false, W - 90), 40, y + 48, 22, INK, false);
    y += HH;
    o.rows.forEach(function (it, i) {
      g.text((i + 1) + '.', 76, y + 7, 20, MUTE, false, 'r');
      g.text(g.fit(it.name, 22, false, X0 - 230), 90, y + 6, 22, INK, false);
      const k = kind(it.st);
      g.text(k[0], X0 - 20, y + 8, 20, k[1], true, 'r');
      if (d != null) {
        const bw = d < 0 ? Math.max(cw, 8) : cw * Math.min(span, d + 1) - 6;
        g.rrect(X0 + 3, y + 8, bw, 26, 7, col);
      }
      y += RH;
    });
  });
  const by = top + gh + 24;
  g.rrect(20, by, W - 40, 100, 16, NAVY);
  g.text('TỔNG KẾT: ' + nRow + ' máy/thiết bị cần sản xuất · ' + list.length + ' đơn', 44, by + 12, 34, [255, 255, 255], true);
  g.text(count(all, 'đang SX') + ' đang sản xuất · ' + count(all, 'chưa làm') + ' chưa làm  (không tính gia công ngoài)', 44, by + 58, 26, [255, 214, 120], true);
  g.text('Nhà Máy Sản Xuất Phương Quân', 40, H - 52, 22, MUTE, false);
  return g.png();
}

/* ---------- ảnh VIỆC PHAY TIỆN (tờ GC chưa xong theo đơn / hạng mục, gửi nhóm Phay tiện) ---------- */
function ptPng(list, base) {
  const W = 1400, RH = 40, GH = 46, HH = 84;
  const RES = { '': ['chưa làm', MUTE], lam: ['đang làm', BLUE], phoi: ['chờ phôi / vật tư', ORG], tk: ['đợi chỉnh thiết kế', RED] };
  const all = []; list.forEach(function (o) { o.groups.forEach(function (gr) { gr.jobs.forEach(function (j) { all.push(j); }); }); });
  const cnt = function (k) { return all.filter(function (j) { return (j.res || '') === k; }).length; };
  const nGroup = list.reduce(function (s, o) { return s + o.groups.length; }, 0);
  const top = 330, gh = 20 + list.length * HH + nGroup * GH + all.length * RH, H = top + gh + 200;
  const g = new Canvas(W, H, [244, 247, 251]);
  g.rect(0, 0, W, 140, NAVY);
  g.text('VIỆC PHAY TIỆN — TỜ GIA CÔNG CHƯA XONG', 40, 16, 46, [255, 255, 255], true);
  g.text('Tính đến ' + dm(base) + '/' + base.slice(0, 4) + '  ·  ' + list.length + ' đơn, ' + all.length + ' tờ GC', 40, 88, 28, [255, 214, 120], true);
  [[all.length, 'tờ GC chưa xong', NAVY], [cnt('lam'), 'đang làm', BLUE], [cnt('') + cnt('phoi') + cnt('tk'), 'chưa làm / đang chờ', MUTE]].forEach(function (t, i) {
    const x = 40 + i * 447;
    g.rrect(x, 160, 427, 120, 16, [255, 255, 255]); g.rrect(x, 160, 427, 120, 16, LINE, 2);
    g.text(String(t[0]), x + 22, 164, 60, t[2], true); g.text(t[1], x + 22, 240, 24, MUTE, false);
  });
  g.text('Mỗi dòng là một tờ GC trong bản vẽ  ·  hạn gia công lấy ở Tiến độ cơ khí', 40, 294, 23, MUTE, false);
  g.rrect(20, top, W - 40, gh, 16, [255, 255, 255]); g.rrect(20, top, W - 40, gh, 16, LINE, 2);
  let y = top + 16;
  list.forEach(function (o) {
    const d = o.due ? diffDays(o.due, base) : null;
    g.rect(22, y, W - 44, HH - 8, [228, 236, 248]);
    g.text(o.code, 40, y + 8, 28, BLUE, true);
    g.text(d == null ? 'chưa có ngày xuất' : 'xuất ' + dm(o.due) + (d < 0 ? ' · trễ ' + (-d) + ' ngày' : ' · còn ' + d + ' ngày'), 240, y + 12, 23, d != null && d < 0 ? RED : INK, true);
    g.text(o.groups.reduce(function (s, x) { return s + x.jobs.length; }, 0) + ' tờ', W - 40, y + 8, 30, NAVY, true, 'r');
    g.text(g.fit(o.title || '', 22, false, W - 90), 40, y + 48, 22, INK, false);
    y += HH;
    o.groups.forEach(function (gr) {
      const dg = gr.dl ? diffDays(gr.dl, base) : null;
      g.rect(30, y + 4, W - 60, GH - 6, [240, 243, 249]);
      g.text(g.fit(gr.name, 24, true, 900), 48, y + 10, 24, NAVY, true);
      g.text(gr.dl ? 'hạn gia công ' + dm(gr.dl) + (dg < 0 ? ' · TRỄ ' + (-dg) + ' ngày' : ' · còn ' + dg + ' ngày') : 'chưa có hạn gia công', W - 40, y + 12, 21, dg != null && dg < 0 ? RED : MUTE, true, 'r');
      y += GH;
      gr.jobs.forEach(function (j) {
        const k = RES[j.res || ''] || RES[''];
        g.text(g.fit(j.sheet, 21, true, 190), 64, y + 8, 21, BLUE, true);
        g.text(g.fit(j.ten, 22, false, 640), 270, y + 7, 22, INK, false);
        g.text(g.fit((j.team ? j.team + ' · ' : '') + (j.person || 'chưa có thợ'), 21, false, 330), 930, y + 8, 21, j.person ? INK : ORG, false);
        g.text(k[0], W - 40, y + 8, 21, k[1], true, 'r');
        y += RH;
      });
    });
  });
  const by = top + gh + 24, late = list.reduce(function (s, o) { return s + o.groups.filter(function (x) { return x.dl && x.dl < base; }).reduce(function (a, x) { return a + x.jobs.length; }, 0); }, 0);
  g.rrect(20, by, W - 40, 100, 16, NAVY);
  g.text('TỔNG KẾT: ' + all.length + ' tờ GC chưa xong · ' + list.length + ' đơn', 44, by + 12, 34, [255, 255, 255], true);
  g.text(cnt('lam') + ' đang làm · ' + (all.length - cnt('lam')) + ' chưa làm / đang chờ · ' + late + ' tờ quá hạn gia công', 44, by + 58, 26, [255, 214, 120], true);
  g.text('Nhà Máy Sản Xuất Phương Quân', 40, H - 52, 22, MUTE, false);
  return g.png();
}

/* ---------- ảnh CÔNG VIỆC ĐIỆN (liệt kê từng hạng mục theo đơn, gửi nhóm Thiết bị điện) ---------- */
function dienPng(D) {
  const base = D.base, W = 1400, X0 = 800, gw = W - 40 - X0, RH = 44, HH = 92;
  let span = 28;
  D.P.forEach(function (p) { p.sOpen.forEach(function (r) { if (r.due) span = Math.max(span, diffDays(r.due, base) + 1); }); });
  span = Math.min(70, Math.ceil(span / 7) * 7);
  const cw = gw / span, top = 330;
  const nOpen = D.P.reduce(function (s, p) { return s + p.sOpen.length; }, 0), nLate = D.P.reduce(function (s, p) { return s + p.sLate.length; }, 0), nNo = D.P.reduce(function (s, p) { return s + p.noWho.length; }, 0);
  const gh = 56 + D.P.length * HH + nOpen * RH + (D.loose.length ? 56 + D.loose.length * RH : 0) + 14, H = top + gh + 200;
  const g = new Canvas(W, H, [244, 247, 251]);
  g.rect(0, 0, W, 140, NAVY);
  g.text('CÔNG VIỆC ĐIỆN', 40, 16, 46, [255, 255, 255], true);
  g.text('Tuần ' + dm(base) + ' – ' + dm(D.end) + '  ·  ' + D.P.length + ' đơn theo hạng mục, ' + D.loose.length + ' việc đơn lẻ', 40, 88, 28, [255, 214, 120], true);
  [[nOpen, 'hạng mục chưa xong', NAVY], [nLate, 'hạng mục trễ', RED], [nNo, 'chưa có người', ORG], [D.loose.length, 'việc đơn lẻ', MUTE]].forEach(function (t, i) {
    const x = 40 + i * 335;
    g.rrect(x, 160, 315, 120, 16, [255, 255, 255]); g.rrect(x, 160, 315, 120, 16, LINE, 2);
    g.text(String(t[0]), x + 22, 164, 60, t[2], true); g.text(t[1], x + 22, 240, 24, MUTE, false);
  });
  g.text('Thanh = thời gian còn lại đến hạn của hạng mục  ·  đỏ = đã trễ', 40, 294, 23, MUTE, false);
  g.rrect(20, top, W - 40, gh, 16, [255, 255, 255]); g.rrect(20, top, W - 40, gh, 16, LINE, 2);
  g.text('Hạng mục', 40, top + 16, 23, MUTE, true);
  g.text('Người làm', X0 - 20, top + 16, 23, MUTE, true, 'r');
  for (let i = 0; i < span; i += 7) { const x = X0 + i * cw; g.rect(x, top + 2, 1, gh - 4, LINE); g.text(dm(addDays(base, i)), x + 6, top + 18, 19, MUTE, false); }
  let y = top + 56;
  const bar = function (due) {
    if (!due) { g.text('chưa có hạn', X0 + 10, y + 9, 21, ORG, false); return; }
    const d = diffDays(due, base), col = d < 0 ? RED : urgency(d)[0];
    const label = d < 0 ? 'trễ ' + (-d) + ' ngày (hạn ' + dm(due) + ')' : 'hạn ' + dm(due) + (d >= span ? ' →' : '');
    const bw = d < 0 ? Math.max(cw, 10) : cw * Math.min(span, d + 1) - 6;
    g.rrect(X0 + 3, y + 8, bw, 28, 7, col);
    if (g.measure(label, 19, true) + 18 <= bw) g.text(label, X0 + 13, y + 11, 19, [255, 255, 255], true);
    else g.text(label, X0 + bw + 14, y + 11, 19, d < 0 ? RED : INK, true);
  };
  D.P.forEach(function (p) {
    g.rect(22, y, W - 44, HH - 8, [228, 236, 248]);
    g.text(p.code, 40, y + 8, 28, BLUE, true);
    g.text(p.due ? 'giao ' + dm(p.due) + (p.late ? ' · trễ ' + p.lateDays + ' ngày' : ' · còn ' + p.left + ' ngày') : 'chưa có ngày giao', 240, y + 12, 23, p.late ? RED : INK, true);
    g.text('xong ' + p.nDone + '/' + p.nSteps + (p.mat.n ? '  ·  vật tư ' + p.mat.have + '/' + p.mat.n : ''), W - 40, y + 12, 23, NAVY, true, 'r');
    g.text(g.fit((p.cust ? p.cust + ' — ' : '') + p.name, 22, false, W - 90), 40, y + 48, 22, INK, false);
    y += HH;
    p.sOpen.forEach(function (r) {
      g.text(r.n + '.', 76, y + 8, 20, MUTE, false, 'r');
      g.text(g.fit(r.t, 22, false, X0 - 260), 90, y + 7, 22, INK, false);
      g.text(g.fit(r.who || (r.need ? 'chưa có' : '—'), 20, true, 150), X0 - 20, y + 9, 20, r.need ? ORG : MUTE, true, 'r');
      bar(r.due);
      y += RH;
    });
  });
  if (D.loose.length) {
    g.rect(22, y, W - 44, 48, [228, 236, 248]);
    g.text('VIỆC ĐƠN LẺ / CHƯA LẬP HẠNG MỤC (' + D.loose.length + ')', 40, y + 9, 25, BLUE, true);
    y += 56;
    D.loose.forEach(function (x) {
      g.text(String(x.code).replace(/^2026-/, ''), 40, y + 7, 21, BLUE, true);
      g.text(g.fit(x.name, 21, false, X0 - 290), 140, y + 7, 21, INK, false);
      g.text(x.doing ? 'đang làm' : 'chưa làm', X0 - 20, y + 9, 20, x.doing ? BLUE : MUTE, true, 'r');
      if (x.due) bar(x.due); else g.text('—', X0 + 10, y + 9, 21, MUTE, false);
      y += RH;
    });
  }
  const by = top + gh + 24;
  g.rrect(20, by, W - 40, 100, 16, NAVY);
  g.text('TỔNG KẾT: ' + nOpen + ' hạng mục chưa xong · ' + D.P.length + ' đơn  +  ' + D.loose.length + ' việc đơn lẻ', 44, by + 12, 32, [255, 255, 255], true);
  g.text(nLate + ' trễ hạn · ' + nNo + ' chưa có người · ' + D.held + ' đơn tạm dừng (không tính)', 44, by + 58, 26, [255, 214, 120], true);
  g.text('Nhà Máy Sản Xuất Phương Quân', 40, H - 52, 22, MUTE, false);
  return g.png();
}

module.exports = { ptPng: ptPng, dienPng: dienPng, prodPng: prodPng, designPng: designPng, buildData: buildData, messages: messages, dashboardPng: dashboardPng, addDays: addDays, buildDien: buildDien, dienMessage: dienMessage };
