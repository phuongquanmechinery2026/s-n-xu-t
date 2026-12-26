// Quy tắc nghiệp vụ dùng chung cho máy chủ và trình duyệt.
// Mọi số tiền là số nguyên (đồng). Ngày là chuỗi 'YYYY-MM-DD' theo giờ Việt Nam.

export const TZ = 'Asia/Ho_Chi_Minh';

export const ROLES = { nv: 'Nhân viên', kt: 'Kế toán', gd: 'Ban Giám Đốc', tq: 'Thủ quỹ' };
export const ROLE_SHORT = { nv: 'NV', kt: 'KT', gd: 'GĐ', tq: 'TQ' };

export const STATUS = {
  nhap: { label: 'Đang cập nhật', bg: '#EEF1F5', fg: '#4B5565', dbg: 'rgba(255,255,255,0.08)', dfg: '#C5CCD8' },
  kt: { label: 'Chờ kế toán duyệt', bg: '#FFF0DB', fg: '#9A4D00', dbg: 'rgba(255,159,10,0.18)', dfg: '#FFC266' },
  gd: { label: 'Chờ Giám Đốc kiểm tra', bg: '#F1EAFC', fg: '#6A2FB8', dbg: 'rgba(175,82,222,0.2)', dfg: '#D9A6F5' },
  tq: { label: 'Chờ thủ quỹ', bg: '#DDF3F6', fg: '#0B6372', dbg: 'rgba(48,176,199,0.2)', dfg: '#7FDCEB' },
  xong: { label: 'Hoàn tất', bg: '#E2F5E9', fg: '#16723F', dbg: 'rgba(52,199,89,0.18)', dfg: '#6EE79A' },
  tc: { label: 'Bị trả lại', bg: '#FDE7E9', fg: '#B00020', dbg: 'rgba(255,69,58,0.2)', dfg: '#FF8A80' },
};

export const BANKS = {
  '970436': 'Vietcombank', '970415': 'VietinBank', '970418': 'BIDV', '970405': 'Agribank', '970407': 'Techcombank',
  '970422': 'MB Bank', '970416': 'ACB', '970432': 'VPBank', '970403': 'Sacombank', '970423': 'TPBank',
};

export const RATE = {
  ngoai: { v: 180000, t: 'Ngoài TP: hỗ trợ tiền ăn', d: '180.000đ/ngày', pcn: 'Hỗ trợ tiền ăn' },
  tp60: { v: 60000, t: 'Trong TP: ăn trưa + xăng', d: '60.000đ/ngày', pcn: 'Phụ cấp ăn trưa + xăng xe' },
  tp30: { v: 30000, t: 'Trong TP: chỉ xăng xe', d: '30.000đ/ngày', pcn: 'Phụ cấp xăng xe' },
};

export const CAT = { nn: 'Nhà nghỉ', xe: 'Tiền xe đi, về', vt: 'Vật tư phát sinh', kh: 'Khác' };
export const NUA_MAX = 180000;
export const BUA_REF = 60000;
// Tạm ứng lương: chỉ lập ngày 20 hằng tháng, tối đa 40% mức lương
export const LUONG_NGAY = 20;
export const luongMax = (luong) => Math.floor(toInt(luong) * 40 / 100);
export const DEFAULTS = { nguong: 5000000, han_muc: 8000000 };

// ---------- Chuỗi ----------
export const noDau = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/đ/g, 'd').replace(/Đ/g, 'D').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
export const normName = (s) => noDau(s);
export const initials = (name) => noDau(name).split(' ').filter(Boolean).map((w) => w[0]).join('');
export const cleanName = (s) => String(s ?? '').trim().replace(/\s+/g, ' ');
export const normPhone = (p) => String(p ?? '').replace(/[^\d]/g, '').replace(/^84(?=\d{9}$)/, '0');
export const validPhone = (p) => /^0\d{9}$/.test(p);

export const guessCat = (t) => {
  t = String(t || '').toLowerCase();
  if (/nhà nghỉ|khách sạn|phòng/.test(t)) return 'nn';
  if (/xe|vé|xăng|taxi|grab/.test(t)) return 'xe';
  if (/vật tư|hàng|linh kiện|dụng cụ/.test(t)) return 'vt';
  return 'kh';
};
export const isFood = (t) => /(^|[\s,.;:()-])(ăn|cơm|nước uống|ăn uống|ăn sáng|ăn trưa|ăn tối|bữa)([\s,.;:()-]|$)/i.test(String(t || ''));

// ---------- Tiền và ngày ----------
export const toInt = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
  const n = parseInt(String(v ?? '').replace(/[^\d]/g, ''), 10);
  return Number.isFinite(n) ? n : 0;
};
const groupDigits = (n) => String(Math.round(Math.abs(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
export const num = (n) => (n < 0 ? '-' : '') + groupDigits(n);
export const vnd = (n) => num(n) + 'đ';
export const pad = (n) => String(n).padStart(2, '0');

export function todayVN(now = new Date()) {
  if (typeof process !== 'undefined' && process.env && process.env.APP_TODAY) return process.env.APP_TODAY;
  if (typeof globalThis !== 'undefined' && globalThis.__APP_TODAY__) return globalThis.__APP_TODAY__;
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const g = (t) => p.find((x) => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
export const isDate = (s) => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
export const fmtD = (s) => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '');
export const parseD = (s) => { // dd/mm/yyyy -> yyyy-mm-dd
  const m = String(s || '').trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (!m) return '';
  const v = `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  return isDate(v) ? v : '';
};
export const addDays = (s, k) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + k); return d.toISOString().slice(0, 10); };
export const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
export function fmtTime(iso) { // 'hh:mm dd/mm/yyyy' theo giờ Việt Nam
  if (!iso) return '';
  const d = new Date(iso);
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d);
  const g = (t) => p.find((x) => x.type === t).value;
  return `${g('hour')}:${g('minute')} ${g('day')}/${g('month')}/${g('year')}`;
}
export const dateOfIso = (iso) => (iso ? fmtTime(iso).slice(6) : '');
export const cong = (n) => String(n).replace('.', ',');

// ---------- Đọc số bằng chữ ----------
export function docSo(n) {
  n = Math.round(Math.abs(n || 0));
  if (!n) return 'Không đồng';
  const U = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'];
  const r3 = (v, full) => {
    const h = Math.floor(v / 100), t = Math.floor(v / 10) % 10, u = v % 10, s = [];
    if (full || h) s.push(U[h] + ' trăm');
    if (t === 0 && u) { if (full || h) s.push('linh'); s.push(U[u]); }
    else if (t === 1) s.push('mười' + (u === 5 ? ' lăm' : u ? ' ' + U[u] : ''));
    else if (t > 1) s.push(U[t] + ' mươi' + (u === 1 ? ' mốt' : u === 4 ? ' tư' : u === 5 ? ' lăm' : u ? ' ' + U[u] : ''));
    return s.join(' ');
  };
  // Tách theo nhóm tỷ để đọc được số lớn: "... tỷ ... triệu ... nghìn ..."
  const readBelowBillion = (v, leading) => {
    const gs = [v % 1000, Math.floor(v / 1000) % 1000, Math.floor(v / 1e6) % 1000];
    const names = ['', ' nghìn', ' triệu'];
    const out = [];
    let top = 2; while (top > 0 && !gs[top]) top--;
    for (let i = 2; i >= 0; i--) {
      if (!gs[i]) continue;
      out.push(r3(gs[i], !(leading && i === top)) + names[i]);
    }
    return out.join(' ');
  };
  const parts = [];
  const billions = Math.floor(n / 1e9), rest = n % 1e9;
  if (billions) parts.push(docSo(billions).replace(/ đồng chẵn$/, '').replace(/^./, (c) => c.toLowerCase()) + ' tỷ');
  if (rest) parts.push(readBelowBillion(rest, !billions));
  const s = parts.join(' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1) + ' đồng chẵn';
}

// ---------- Mã phiếu ----------
// 26.PVQ.T-001: năm . chữ cái đầu tên nhân viên . T (tạm ứng) hoặc H (hoàn ứng) - lần thứ mấy của nhân viên đó
export const codePrefix = (kind, abbr, date) => `${String(date).slice(2, 4)}.${abbr}.${{ TU: 'T-', TL: 'L-' }[kind] || 'H-'}`;
export const shortCode = (id) => { // 26.TMT.HU-0001 -> "26 TMT HU0001"
  const n = String(id).match(/^([TH])-(\d+)$/);
  if (n) return `${n[1]}${n[2]}`;
  const m = String(id).match(/^(\d\d)\.([A-Z0-9]+)\.(TU|HU|T|H|L)-(\d+)$/);
  return m ? `${m[1]} ${m[2]} ${m[3]}${m[4]}` : noDau(id);
};

// ---------- Mã công trình ----------
export const matchCongTrinh = (text, list) => {
  const k = noDau(text);
  if (!k) return null;
  const L = (list || []).filter((c) => c.active !== false);
  // Khớp đúng tên, hoặc gõ mã công trình (mã đơn hàng Nhà máy, ví dụ 2026-058) ở đầu
  return L.find((c) => noDau(c.ten) === k)
    || L.find((c) => { const m = noDau(c.ma); return m && (k === m || k.startsWith(m + ' ')); }) || null;
};

// ---------- Tính tiền phiếu hoàn ứng ----------
// h: { ngay_di, ngay_ve, status, loai, pc_ok, di_nua, tien_di_nua, ve_nua, tien_ve_nua, nua_ok, di_dem, ve_dem, sang_lam }
// expenses: [{ tien, bo }], advances: [{ tien }]
export function calcSettlement(h, expenses = [], advances = [], today = todayVN()) {
  const isDraft = !h.status || h.status === 'nhap';
  const ve = h.ngay_ve || (isDraft ? today : '');
  const days = h.ngay_di && ve && ve >= h.ngay_di ? dayDiff(h.ngay_di, ve) + 1 : 0;
  const loai = RATE[h.loai] ? h.loai : 'ngoai';
  const rate = RATE[loai].v;
  const ngoai = loai === 'ngoai';
  const nDi = ngoai && h.di_nua && days >= 1 ? 1 : 0;
  const nVe = ngoai && h.ve_nua && days > 1 ? 1 : 0;
  const fullDays = ngoai ? Math.max(0, days - nDi - nVe) : days;
  const tienDi = Math.min(NUA_MAX, toInt(h.tien_di_nua));
  const tienVe = Math.min(NUA_MAX, toInt(h.tien_ve_nua));
  const nuaDe = (nDi ? tienDi : 0) + (nVe ? tienVe : 0);
  const nuaTien = h.nua_ok === false ? 0 : nuaDe;
  const hasNua = !!(nDi || nVe);
  let phucap;
  if (ngoai) phucap = fullDays * rate + nuaTien;
  else phucap = h.pc_ok === false ? 0 : days * rate;
  const pcDe = ngoai ? fullDays * rate + nuaDe : days * rate;
  const nuaPending = hasNua && h.nua_ok !== true && h.nua_ok !== false;
  const pcPending = !ngoai && h.pc_ok !== true && h.pc_ok !== false;
  const nuaMissing = !!((nDi && !tienDi) || (nVe && !tienVe)); // kế toán chưa nhập số tiền nửa buổi
  const congPending = h.cong_ok !== true;
  const congDi = h.di_dem ? 0.5 : 0;
  const veOk = !!(h.ve_dem && h.sang_lam && days >= 1 && days <= 7);
  const congVe = veOk ? 0.5 : 0;
  const chiDe = expenses.reduce((s, e) => s + toInt(e.tien), 0);
  const chiKhac = expenses.reduce((s, e) => s + (e.bo ? 0 : toInt(e.tien)), 0);
  const tamUng = advances.reduce((s, a) => s + toInt(a.tien), 0);
  const tong = phucap + chiKhac;
  return {
    days, rate, loai, fullDays, nDi, nVe, tienDi, tienVe, nuaDe, nuaTien, hasNua, nuaPending, nuaMissing, pcPending, congPending, phucap, pcDe,
    congDi, congVe, cong: congDi + congVe, veOk, longTrip: days > 7, chiDe, chiKhac, chiBo: chiDe - chiKhac,
    nItems: expenses.filter((e) => toInt(e.tien) > 0).length, tamUng, tong, chenh: tong - tamUng,
  };
}

// Thanh hạn mức: 'ok' | 'warn' (> ngưỡng) | 'bad' (vượt hạn mức)
export function limitState(open, amount, cfg) {
  const total = open + amount;
  if (total > cfg.han_muc) return 'bad';
  if (amount > cfg.nguong) return 'warn';
  return 'ok';
}

// ---------- VietQR (EMVCo / Napas 247) ----------
export function crc16(str) {
  let c = 0xffff;
  const bytes = new TextEncoder().encode(str);
  for (const b of bytes) {
    c ^= b << 8;
    for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return c.toString(16).toUpperCase().padStart(4, '0');
}
const tlv = (id, v) => id + String(v.length).padStart(2, '0') + v;
export function vietqr(bin, stk, amount, info) {
  const acc = tlv('00', String(bin)) + tlv('01', String(stk));
  const p = tlv('00', '01') + tlv('01', '12')
    + tlv('38', tlv('00', 'A000000727') + tlv('01', acc) + tlv('02', 'QRIBFTTA'))
    + tlv('53', '704') + (amount ? tlv('54', String(Math.round(amount))) : '') + tlv('58', 'VN')
    + (info ? tlv('62', tlv('08', noDau(info).slice(0, 50).trim())) : '') + '6304';
  return p + crc16(p);
}
export function checkVietqr(payload) {
  const body = payload.slice(0, -4);
  return body.endsWith('6304') && crc16(body) === payload.slice(-4);
}

// Thông tin chuyển tiền cho phiếu. amount > 0: công ty chi; < 0: nhân viên nộp lại.
export function payInfo({ id, empName, amount, empBank, company }) {
  if (!amount) return null;
  const back = amount < 0;
  const to = back
    ? { bin: company.cty_bank_bin, stk: company.cty_account_no, ten: noDau(company.cty_account_name) }
    : { bin: empBank?.bank_bin, stk: empBank?.account_no, ten: noDau(empName) };
  const info = noDau(shortCode(id) + ' ' + (back ? 'NOP LAI ' : '') + empName).slice(0, 50).trim();
  const ok = !!(to.bin && to.stk);
  return { back, amount: Math.abs(amount), to, info, ok, bank: BANKS[to.bin] || to.bin || '', payload: ok ? vietqr(to.bin, to.stk, Math.abs(amount), info) : '' };
}

// ---------- Ngày ký trên bản in ----------
const SIGN_ACTIONS = { kt: ['Duyệt', 'Duyệt chi'], gd: ['Đồng ý'], tq: ['Đã chi tiền', 'Đã thu lại tiền'] };
const RESUBMIT = ['Sửa và gửi lại', 'Gửi lại'];
export function signDate(logs, role) {
  const all = logs || [];
  let from = 0;
  all.forEach((l, i) => { if (RESUBMIT.includes(l.action)) from = i; });
  const L = all.slice(from).filter((l) => l.who_role === role && SIGN_ACTIONS[role]?.includes(l.action) && !l.is_negative);
  const last = L[L.length - 1];
  return last ? dateOfIso(last.at) : '';
}
