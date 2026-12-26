/* ================================================================
   hoanung.js - Phan mem DE UNG / HOAN UNG chi phi di cong trinh
   (nhung vao web NMSX; chay chung server.js, dung chung tai khoan va phan quyen cua auth.js).
   Du lieu luu bang collection 'hu' (JSON) + anh cham cong o DATA_DIR/hu_photos.
   Cac API nam duoi /api/hu/* ; giao dien o /hoanung/ (hoanung.html).
   Nghiep vu do tu ban "hoan-ung" (PostgreSQL) cua anh Quoc, giu nguyen luat.
   ================================================================ */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const url = require('url');

module.exports = function (ctx, auth) {
  const DIR = ctx.DATA_DIR;
  const PHOTO_DIR = path.join(DIR, 'hu_photos');
  let R = null;                       // quy tac dung chung (hu-rules.mjs), nap lan dau
  async function rules() { if (!R) R = await import(url.pathToFileURL(path.join(__dirname, 'hu-rules.mjs')).href); return R; }

  const ACTIVE_HU = ['kt', 'gd', 'tq', 'xong'];
  const COMPANY = {
    ten_cty: 'CÔNG TY TNHH TM SX U&I PHƯƠNG QUÂN', mst: '0401449353', dia_chi: 'Thôn Đông Sơn, Xã Bà Nà, TP Đà Nẵng, Việt Nam', cty_bank_bin: '', cty_account_no: '', cty_account_name: '',
    nguong: 5000000, han_muc: 8000000
  };

  /* ---------- loi co ma HTTP ---------- */
  function HttpError(status, message, extra) { const e = new Error(message); e.status = status; e.extra = extra; return e; }
  const bad = function (m, x) { return HttpError(400, m, x); };
  const forbidden = function (m) { return HttpError(403, m || 'Bạn không có quyền làm thao tác này'); };
  const notFound = function (m) { return HttpError(404, m || 'Không tìm thấy phiếu'); };
  const conflict = function (m, x) { return HttpError(409, m, x); };

  /* ---------- du lieu ---------- */
  let DB = null;
  function emptyDb() {
    return { v: 1, settings: Object.assign({}, COMPANY), cong_trinh: [], code_seq: {}, advances: [], settlements: [], logs: [], bank: {}, seq: { expense: 0, photo: 0, log: 0 } };
  }
  function db() {
    if (DB) return DB;
    const d = ctx.loadColl('hu');
    DB = (d && d.v) ? d : emptyDb();
    try { migrateCodes(DB); } catch (e) { console.error('[hoanung] doi ma phieu loi:', e && e.message); }
    if (!DB.settings.mst && !DB.settings.dia_chi) { DB.settings.mst = COMPANY.mst; DB.settings.dia_chi = COMPANY.dia_chi; }
    return DB;
  }
  // Doi ma phieu cu (26.TMT.HU-0001) sang H-001 / T-001 theo thu tu lap. Chay mot lan, sao luu hu.json truoc.
  function migrateCodes(d) {
    const OLD = /^\d\d\.[A-Z0-9]+\.(TU|HU)-\d+$/;
    const hasOld = d.advances.some(function (a) { return OLD.test(a.id); }) || d.settlements.some(function (s) { return OLD.test(s.id); });
    if (!hasOld) return;
    try {
      const src = path.join(ctx.DATA_DIR, 'hu.json');
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(ctx.DATA_DIR, 'hu.json.truoc-doi-ma-' + Date.now()));
    } catch (e) { console.error('[hoanung] khong sao luu duoc hu.json:', e && e.message); throw e; }
    const key = function (x, y) { return byStr(x.created_at || '', y.created_at || '') || byStr(x.id, y.id); };
    const map = {};
    const seq = { T: 0, H: 0 };
    // ma moi da co (neu co) giu nguyen so, ma cu xep tiep sau
    d.advances.concat(d.settlements).forEach(function (x) { const m = /^([TH])-(\d+)$/.exec(x.id); if (m) seq[m[1]] = Math.max(seq[m[1]], Number(m[2])); });
    d.advances.filter(function (a) { return OLD.test(a.id); }).sort(key).forEach(function (a) { seq.T++; map[a.id] = 'T-' + String(seq.T).padStart(3, '0'); });
    d.settlements.filter(function (a) { return OLD.test(a.id); }).sort(key).forEach(function (a) { seq.H++; map[a.id] = 'H-' + String(seq.H).padStart(3, '0'); });
    let txt = JSON.stringify(d);
    Object.keys(map).forEach(function (o) { txt = txt.split('"' + o + '"').join('"' + map[o] + '"'); });
    const out = JSON.parse(txt);
    out.code_seq = { 'T-': seq.T, 'H-': seq.H };
    out.code_map = Object.assign(out.code_map || {}, map);
    Object.keys(d).forEach(function (k) { delete d[k]; });
    Object.assign(d, out);
    ctx.saveColl('hu', d);
    console.log('[hoanung] da doi ma ' + Object.keys(map).length + ' phieu sang H-/T-');
  }
  function invalidate() { DB = null; }
  const clone = function (o) { return JSON.parse(JSON.stringify(o)); };
  // "Giao dich": lam tren ban sao, thanh cong moi ghi. Loi giua chung thi du lieu cu con nguyen.
  async function tx(fn) {
    const work = clone(db());
    const out = await fn(work);
    DB = work;
    ctx.saveColl('hu', DB);
    return out;
  }

  /* ---------- nguoi dung (lay tu tai khoan NMSX) ---------- */
  function meOf(req) {
    const m = auth.huMe(req);
    if (!m) return null;
    return { id: m.id, name: m.name, role: m.role, phone: m.id, only: m.only, owner: !!m.owner };
  }
  function nameOf(id) { const u = auth.huUsers().filter(function (x) { return x.username === id; })[0]; return u ? u.name : id; }

  /* ---------- tien ich ---------- */
  const nowIso = function () { return new Date().toISOString(); };
  const sum = function (rows, k) { k = k || 'tien'; return rows.reduce(function (s, x) { return s + Number(x[k] || 0); }, 0); };
  const byStr = function (a, b) { return a < b ? -1 : a > b ? 1 : 0; };
  const kindOf = function (id) { id = String(id); return /(^|\.)TU?-\d+$/.test(id) ? 'TU' : /(^|\.)HU?-\d+$/.test(id) ? 'HU' : null; };
  // Thiet lap (cai dat cong ty, danh muc cong trinh, tai khoan ngan hang nhan vien): ke toan hoac chu nha may
  const isAdmin = function (user) { return user.role === 'kt' || !!user.owner; };
  // Lich su nguoi dung: chu nha may + nguoi duoc chu cho xem (settings.xem_lich_su)
  const canAudit = function (user, d) { return !!user.owner || ((d || db()).settings.xem_lich_su || []).indexOf(user.id) >= 0; };
  const canView = function (user, empId) { return user.role !== 'nv' || user.id === empId; };
  const getAdv = function (d, id) { return d.advances.filter(function (a) { return a.id === id; })[0] || null; };
  const getSet = function (d, id) { return d.settlements.filter(function (s) { return s.id === id; })[0] || null; };

  // Chu cai dau cua nhan vien. Hai nguoi trung chu cai dau thi nguoi sau them so (NVH, NVH2) de ma khong trung.
  function abbrOf(d, r, user) {
    const M = d.code_abbr || (d.code_abbr = {});
    if (M[user.id]) return M[user.id];
    const base = r.initials(user.name) || 'NV', used = Object.keys(M).map(function (k) { return M[k]; });
    let a = base, n = 1;
    while (used.indexOf(a) >= 0) { n++; a = base + n; }
    M[user.id] = a;
    return a;
  }
  async function nextCode(d, kind, user, date) {
    const r = await rules();
    const prefix = r.codePrefix(kind, abbrOf(d, r, user), date);
    d.code_seq[prefix] = (d.code_seq[prefix] || 0) + 1;
    return prefix + String(d.code_seq[prefix]).padStart(3, '0');
  }
  function addLog(d, docId, user, action, note, neg, at) {
    d.seq.log++;
    d.logs.push({ id: d.seq.log, doc_id: docId, who_user_id: user ? user.id : null, who_role: user ? user.role : 'he_thong', who_name: user ? (user.name || '') : '',
      action: action, note: note || '', is_negative: !!neg, at: at || nowIso() });
  }
  function openAdvances(d, empId, excludeId) {
    const held = {};
    d.settlements.forEach(function (s) { if (ACTIVE_HU.indexOf(s.status) >= 0) (s.advance_ids || []).forEach(function (x) { held[x] = 1; }); });
    return d.advances.filter(function (a) { return a.emp_id === empId && a.status !== 'tc' && a.id !== excludeId && !held[a.id]; })
      .sort(function (a, b) { return byStr(a.created_at, b.created_at) || byStr(a.id, b.id); })
      .map(function (a) { return { id: a.id, tien: a.tien, status: a.status, ngay_di: a.ngay_di, proj_text: a.proj_text }; });
  }
  async function limitMessage(cfg, open) {
    const r = await rules();
    return 'Vượt hạn mức ' + r.vnd(cfg.han_muc) + '. Chỉ còn ứng được ' + r.vnd(Math.max(0, cfg.han_muc - open)) + ', hoặc làm hoàn ứng trước';
  }
  // Danh mục công trình = danh mục riêng của Hoàn ứng + mã đơn hàng của web Nhà máy (collection "orders").
  // Mã đơn hàng (ví dụ 2026-058) dùng luôn làm mã công trình, tên lấy dòng đầu "Thông tin khách hàng".
  let ORD_CACHE = { at: 0, list: [] };
  function ordersCt() {
    if (Date.now() - ORD_CACHE.at < 60000) return ORD_CACHE.list;
    let O = {};
    try { O = ctx.loadColl('orders') || {}; } catch (e) { O = {}; }
    const seen = {}, out = [];
    Object.keys(O).forEach(function (k) {
      const o = O[k];
      if (!o || o.legacy || !o.code) return;
      const ma = String(o.code).trim();
      if (!ma || seen[ma]) return;
      const ten = String(o.customerInfo || o.title || '').split(/[\r\n]+/).map(function (x) { return x.trim(); }).filter(Boolean)[0] || ('Đơn hàng ' + ma);
      seen[ma] = 1;
      out.push({ ma: ma, ten: ten.replace(/\s+/g, ' ').slice(0, 120), active: true, nguon: 'nmsx' });
    });
    out.sort(function (a, b) { return a.ma < b.ma ? 1 : a.ma > b.ma ? -1 : 0; });
    ORD_CACHE = { at: Date.now(), list: out };
    return out;
  }
  function allCt(d) {
    const own = d.cong_trinh.map(function (c) { return Object.assign({ active: true }, c); });
    const has = {}; own.forEach(function (c) { has[c.ma] = 1; });
    return own.concat(ordersCt().filter(function (c) { return !has[c.ma]; }));
  }
  const ctExists = function (d, ma) { return allCt(d).some(function (c) { return c.ma === ma; }); };
  // Nhiều mã công trình trong 1 phiếu: lưu "2026-058, 2026-059"
  function normMa(d, v) {
    if (!v) return null;
    const out = [];
    String(v).split(/\s*[,;]\s*/).map(function (x) { return x.trim(); }).filter(Boolean).forEach(function (m) {
      if (!ctExists(d, m)) throw bad('Mã công trình ' + m + ' không có trong danh mục');
      if (out.indexOf(m) < 0) out.push(m);
    });
    return out.length ? out.join(', ') : null;
  }

  async function autoMa(d, text) { const r = await rules(); const m = r.matchCongTrinh(text, allCt(d).filter(function (c) { return c.active !== false; })); return m ? m.ma : null; }

  /* ---------- De ung ---------- */
  async function readAdvanceInput(b) {
    const r = await rules();
    const proj = r.cleanName(b.proj_text), ngay_di = String(b.ngay_di || ''), tien = r.toInt(b.tien);
    const nhan = b.nhan === 'tm' ? 'tm' : 'ck', ly_do = String(b.ly_do || '').trim().slice(0, 2000);
    if (!proj) throw bad('Nhập tên công trình');
    if (!r.isDate(ngay_di)) throw bad('Ngày đi không hợp lệ');
    if (!tien) throw bad('Nhập số tiền đề nghị ứng');
    if (tien > 10000000000) throw bad('Số tiền quá lớn');
    return { proj: proj, ngay_di: ngay_di, tien: tien, nhan: nhan, ly_do: ly_do };
  }
  async function createAdvance(user, body) {
    if (user.role === 'tq') throw forbidden('Thủ quỹ không lập phiếu đề ứng');
    if (user.role === 'gd') throw forbidden('Giám Đốc chỉ xem và duyệt, không lập phiếu');
    const r = await rules();
    const v = await readAdvanceInput(body);
    return tx(async function (d) {
      const cfg = d.settings, open = sum(openAdvances(d, user.id));
      if (open + v.tien > cfg.han_muc) throw bad(await limitMessage(cfg, open), { code: 'han_muc', con_lai: Math.max(0, cfg.han_muc - open) });
      const id = await nextCode(d, 'TU', user, r.todayVN());
      const ma = await autoMa(d, v.proj);
      d.advances.push({ id: id, emp_id: user.id, emp_name: user.name, proj_text: v.proj, ma_ct: ma, ngay_di: v.ngay_di, tien: v.tien, tien_de_nghi: v.tien,
        ly_do: v.ly_do, nhan: v.nhan, status: 'kt', created_at: nowIso(), paid_at: null });
      addLog(d, id, user, 'Lập phiếu đề ứng');
      return id;
    });
  }
  async function resubmitAdvance(user, id, body) {
    const r = await rules();
    const v = await readAdvanceInput(body);
    return tx(async function (d) {
      const a = getAdv(d, id);
      if (!a) throw notFound();
      if (a.emp_id !== user.id) throw forbidden();
      if (a.status !== 'tc') throw bad('Chỉ sửa được phiếu bị trả lại');
      const cfg = d.settings, open = sum(openAdvances(d, user.id, id));
      if (open + v.tien > cfg.han_muc) throw bad(await limitMessage(cfg, open), { code: 'han_muc', con_lai: Math.max(0, cfg.han_muc - open) });
      const ma = r.cleanName(a.proj_text) === v.proj && a.ma_ct ? a.ma_ct : await autoMa(d, v.proj);
      Object.assign(a, { proj_text: v.proj, ma_ct: ma, ngay_di: v.ngay_di, tien: v.tien, tien_de_nghi: v.tien, ly_do: v.ly_do, nhan: v.nhan, status: 'kt' });
      addLog(d, id, user, 'Sửa và gửi lại');
      return id;
    });
  }
  async function approveAdvance(user, id, body) {
    const r = await rules();
    return tx(async function (d) {
      const a = getAdv(d, id);
      if (!a) throw notFound();
      if (['kt', 'gd'].indexOf(user.role) < 0 || a.status !== user.role) throw forbidden('Phiếu này không chờ bạn duyệt');
      if (a.emp_id === user.id && !user.owner) throw forbidden('Không tự duyệt phiếu của mình, nhờ người khác duyệt');
      const cfg = d.settings;
      let tien = a.tien;
      if (body.tien !== undefined && body.tien !== null && body.tien !== '') { tien = r.toInt(body.tien); if (!tien) throw bad('Nhập số tiền duyệt'); }
      if (tien !== a.tien) {
        if (tien > a.tien) {
          const open = sum(openAdvances(d, a.emp_id, id));
          if (open + tien > cfg.han_muc) throw bad('Số tiền duyệt làm vượt hạn mức ' + r.vnd(cfg.han_muc) + ' của ' + (a.emp_name || a.emp_id));
        }
        const old = a.tien; a.tien = tien;
        addLog(d, id, user, 'Điều chỉnh số tiền ứng ' + r.vnd(old) + ' → ' + r.vnd(tien));
      }
      const next = user.role === 'kt' ? (tien > cfg.nguong ? 'gd' : 'tq') : 'tq';
      a.status = next;
      if (user.role === 'kt') a.gd_return = null;
      addLog(d, id, user, user.role === 'kt' ? 'Duyệt chi' : 'Đồng ý', String(body.note || '').trim());
      return { id: id, status: next };
    });
  }
  const CK = ['di_dem', 've_dem', 'sang_lam'];
  // So lua chon so cong hien tai voi ban ke toan da duyet; khac nhau thi ghi lai de bao ke toan
  function markCongDiff(d, s, user) {
    if (!s.cong_kt || !s.expenses) return;
    if (CK.every(function (k) { return !!s[k] === !!s.cong_kt[k]; })) { s.gd_cong = null; return; }
    s.gd_cong = { tu: s.cong_kt.cong, den: parts(d, s).calc.cong, at: nowIso(), seen: false };
    addLog(d, s.id, user, 'Điều chỉnh số công +' + R.cong(s.gd_cong.tu) + ' → +' + R.cong(s.gd_cong.den) + ', báo kế toán');
  }
  async function rejectDoc(user, id, body) {
    await rules();
    const note = String(body.note || '').trim();
    if (!note) throw bad('Nhập lý do trả lại', { code: 'ly_do' });
    const kind = kindOf(id);
    if (!kind) throw notFound();
    return tx(async function (d) {
      const x = kind === 'TU' ? getAdv(d, id) : getSet(d, id);
      if (!x) throw notFound();
      if (['kt', 'gd'].indexOf(user.role) < 0 || x.status !== user.role) throw forbidden('Phiếu này không chờ bạn duyệt');
      if (x.emp_id === user.id && !user.owner) throw forbidden('Không tự duyệt phiếu của mình, nhờ người khác duyệt');
      if (kind === 'HU' && user.role === 'gd') markCongDiff(d, x, user);
      if (kind === 'HU') x.cong_ok = null;
      if (body.to === 'kt' && user.role === 'gd') {
        x.status = 'kt';
        x.gd_return = { note: note, at: nowIso() };
        addLog(d, id, user, 'Trả lại kế toán', note, true);
        return { id: id, status: 'kt' };
      }
      x.status = 'tc';
      x.gd_return = null;
      addLog(d, id, user, 'Trả lại', note, true);
      return { id: id, status: 'tc' };
    });
  }
  async function payDoc(user, id) {
    const r = await rules();
    const kind = kindOf(id);
    if (!kind) throw notFound();
    if (user.role !== 'tq') throw forbidden('Chỉ thủ quỹ xác nhận chi tiền');
    return tx(async function (d) {
      if (kind === 'TU') {
        const a = getAdv(d, id);
        if (!a) throw notFound();
        if (a.status !== 'tq') throw bad('Phiếu không ở bước chờ thủ quỹ');
        if (a.emp_id === user.id && !user.owner) throw forbidden('Không tự xác nhận chi tiền phiếu của mình, nhờ người khác');
        a.status = 'xong'; a.paid_at = nowIso();
        addLog(d, id, user, 'Đã chi tiền');
        return { id: id, status: 'xong' };
      }
      const s = getSet(d, id);
      if (!s) throw notFound();
      if (s.status !== 'tq') throw bad('Phiếu không ở bước chờ thủ quỹ');
      if (s.emp_id === user.id && !user.owner) throw forbidden('Không tự xác nhận chi tiền phiếu của mình, nhờ người khác');
      const full = parts(d, s);
      const lbl = full.calc.chenh < 0 ? 'Đã thu lại tiền' : 'Đã chi tiền';
      s.status = 'xong'; s.paid_at = nowIso();
      addLog(d, id, user, lbl, full.calc.chenh ? r.vnd(Math.abs(full.calc.chenh)) : 'Không chênh lệch');
      return { id: id, status: 'xong' };
    });
  }
  async function setMaCongTrinh(user, id, ma) {
    if (['kt', 'gd'].indexOf(user.role) < 0 && !user.owner) throw forbidden('Chỉ kế toán, Giám Đốc hoặc quản lý gắn mã công trình');
    const kind = kindOf(id);
    if (!kind) throw notFound();
    return tx(async function (d) {
      const x = kind === 'TU' ? getAdv(d, id) : getSet(d, id);
      if (!x) throw notFound();
      if (x.status === 'nhap') throw bad('Phiếu nháp chưa gửi, chưa gắn mã được');
      const v = normMa(d, ma);
      if ((x.ma_ct || null) === v) return { id: id };
      const old = x.ma_ct; x.ma_ct = v;
      addLog(d, id, user, v ? 'Gắn mã công trình ' + v : 'Bỏ mã công trình ' + old, '', !v);
      return { id: id };
    });
  }

  /* ---------- Hoan ung ---------- */
  function sortedExpenses(s) { return (s.expenses || []).slice().sort(function (a, b) { return (a.sort - b.sort) || (a.id - b.id); }); }
  function parts(d, s) {
    const R2 = R;
    const expenses = sortedExpenses(s);
    const advances = (s.advance_ids || []).map(function (aid) { return getAdv(d, aid); }).filter(Boolean)
      .map(function (a) { return { id: a.id, tien: a.tien, ngay_di: a.ngay_di, proj_text: a.proj_text, ma_ct: a.ma_ct, status: a.status }; })
      .sort(function (a, b) { return byStr(a.id, b.id); });
    return { expenses: expenses, advances: advances, calc: R2.calcSettlement(s, expenses, advances) };
  }
  async function readSettlementInput(b) {
    const r = await rules();
    const proj = r.cleanName(b.proj_text), ngay_di = String(b.ngay_di || ''), ngay_ve = b.ngay_ve ? String(b.ngay_ve) : null;
    if (!proj) throw bad('Nhập tên công trình', { code: 'proj' });
    if (!r.isDate(ngay_di)) throw bad('Ngày đi không hợp lệ');
    if (ngay_ve && !r.isDate(ngay_ve)) throw bad('Ngày về không hợp lệ');
    if (ngay_ve && ngay_ve < ngay_di) throw bad('Ngày về phải sau hoặc bằng ngày đi', { code: 'ngay_ve' });
    const loai = r.RATE[b.loai] ? b.loai : 'ngoai', ngoai = loai === 'ngoai';
    const out = {
      proj: proj, ngay_di: ngay_di, ngay_ve: ngay_ve, loai: loai,
      di_nua: ngoai && !!b.di_nua, ve_nua: ngoai && !!b.ve_nua, // 26/12: nhan vien ghi so tien de xuat, ke toan bat buoc duyet lai
      tien_di_nua: ngoai && b.di_nua ? Math.min(r.NUA_MAX, r.toInt(b.tien_di_nua)) : 0, tien_ve_nua: ngoai && b.ve_nua ? Math.min(r.NUA_MAX, r.toInt(b.tien_ve_nua)) : 0,
      nhan: b.nhan === 'tm' ? 'tm' : 'ck', ghi_chu: String(b.ghi_chu || '').trim().slice(0, 2000)
    };
    const items = Array.isArray(b.expenses) ? b.expenses : [];
    out.expenses = items.map(function (e, i) {
      return {
        id: Number.isInteger(e.id) ? e.id : null,
        ngay: r.isDate(e.ngay) ? e.ngay : null,
        ten: String(e.ten || '').trim().slice(0, 300),
        tien: r.toInt(e.tien),
        ghi_chu: String(e.ghi_chu || '').trim().slice(0, 300),
        cat: r.CAT[e.cat] ? e.cat : r.guessCat(e.ten),
        sort: i
      };
    }).filter(function (e) { return e.ten || e.tien; });
    if (out.expenses.length > 200) throw bad('Quá nhiều khoản chi');
    return out;
  }
  function writeExpenses(d, s, items) {
    const old = {}; (s.expenses || []).forEach(function (e) { old[e.id] = e; });
    const keep = {}, out = [];
    items.sort(function (a, b) { return String(a.ngay || '').localeCompare(String(b.ngay || '')) || (a.sort - b.sort); });
    items.forEach(function (e, i) {
      if (e.id && old[e.id] && !keep[e.id]) {
        keep[e.id] = 1;
        const o = old[e.id];
        out.push(Object.assign({}, o, { ngay: e.ngay, cat: e.cat, ten: e.ten, tien: e.tien, ghi_chu: e.ghi_chu, sort: i }));
      } else {
        d.seq.expense++;
        out.push({ id: d.seq.expense, ngay: e.ngay, cat: e.cat, ten: e.ten, tien: e.tien, ghi_chu: e.ghi_chu, bo: false, bo_ly_do: '', bo_by: null, bo_logged: false, sort: i });
      }
    });
    s.expenses = out;
  }
  async function touchUpdateLog(d, id, user) {
    const r = await rules();
    let last = null;
    for (let i = d.logs.length - 1; i >= 0; i--) { if (d.logs[i].doc_id === id) { last = d.logs[i]; break; } }
    const sameDay = last && last.action === 'Cập nhật chi phí' && last.who_user_id === user.id && r.todayVN(new Date(last.at)) === r.todayVN();
    if (sameDay) last.at = nowIso(); else addLog(d, id, user, 'Cập nhật chi phí');
  }
  async function saveSettlement(user, id, body) {
    if (user.role === 'tq') throw forbidden('Thủ quỹ không lập phiếu hoàn ứng');
    if (user.role === 'gd' && !id) throw forbidden('Giám Đốc chỉ xem và duyệt, không lập phiếu');
    const r = await rules();
    const v = await readSettlementInput(body);
    const submit = body.action === 'submit';
    if (submit && !v.ngay_ve) throw bad('Nhập ngày về trước khi kết phiếu', { code: 'ngay_ve' });
    if (submit && ((v.di_nua && !v.tien_di_nua) || (v.ve_nua && v.ngay_ve > v.ngay_di && !v.tien_ve_nua))) throw bad('Nhập số tiền đề xuất nửa buổi', { code: 'nua' });
    return tx(async function (d) {
      let s = null;
      if (id) {
        s = getSet(d, id);
        if (!s) throw notFound();
        if (s.emp_id !== user.id) throw forbidden();
        if (['nhap', 'tc'].indexOf(s.status) < 0) throw bad('Phiếu đã gửi kế toán, không sửa được nữa');
      }
      const ma = s && r.cleanName(s.proj_text) === v.proj && s.ma_ct ? s.ma_ct : await autoMa(d, v.proj);
      if (!s) {
        id = await nextCode(d, 'HU', user, r.todayVN());
        s = { id: id, emp_id: user.id, emp_name: user.name, proj_text: v.proj, ma_ct: ma, ngay_di: v.ngay_di, ngay_ve: v.ngay_ve, loai: v.loai, pc_ok: null,
          di_nua: v.di_nua, tien_di_nua: v.tien_di_nua, tien_di_nua_de: null, ve_nua: v.ve_nua, tien_ve_nua: v.tien_ve_nua, tien_ve_nua_de: null, nua_ok: null, cong_ok: null,
          di_dem: false, ve_dem: false, sang_lam: false, nhan: v.nhan, ghi_chu: v.ghi_chu, status: submit ? 'kt' : 'nhap', created_at: nowIso(), paid_at: null,
          expenses: [], photos: [], advance_ids: [] };
        d.settlements.push(s);
        writeExpenses(d, s, v.expenses);
        addLog(d, id, user, 'Lập phiếu hoàn ứng');
        if (submit) addLog(d, id, user, 'Kết phiếu, gửi kế toán');
        return { id: id, status: submit ? 'kt' : 'nhap' };
      }
      const wasTc = s.status === 'tc';
      const reset = { nua_ok: s.nua_ok, tien_di_nua_de: s.tien_di_nua_de, tien_ve_nua_de: s.tien_ve_nua_de, pc_ok: s.pc_ok };
      // Nhan vien doi nua buoi / so tien, hoac gui lai: ke toan phai duyet lai
      const tDi = v.tien_di_nua, tVe = v.tien_ve_nua;
      if (submit || v.di_nua !== s.di_nua || v.ve_nua !== s.ve_nua || tDi !== (Number(s.tien_di_nua) || 0) || tVe !== (Number(s.tien_ve_nua) || 0)) {
        reset.nua_ok = null; reset.tien_di_nua_de = null; reset.tien_ve_nua_de = null;
      }
      if (v.loai !== s.loai) reset.pc_ok = null;
      const next = submit ? 'kt' : s.status;
      Object.assign(s, { proj_text: v.proj, ma_ct: ma, ngay_di: v.ngay_di, ngay_ve: v.ngay_ve, loai: v.loai, di_nua: v.di_nua, tien_di_nua: tDi, cong_ok: null,
        ve_nua: v.ve_nua, tien_ve_nua: tVe, nhan: v.nhan, ghi_chu: v.ghi_chu, status: next, nua_ok: reset.nua_ok, tien_di_nua_de: reset.tien_di_nua_de,
        tien_ve_nua_de: reset.tien_ve_nua_de, pc_ok: reset.pc_ok });
      writeExpenses(d, s, v.expenses);
      if (submit && wasTc) {
        // Bo cac phieu tam ung ma trong luc bi tra lai da duoc gan vao phieu hoan ung khac
        s.advance_ids = (s.advance_ids || []).filter(function (aid) {
          return !d.settlements.some(function (o) { return o.id !== id && o.status !== 'tc' && (o.advance_ids || []).indexOf(aid) >= 0; });
        });
        addLog(d, id, user, 'Sửa và gửi lại');
      } else if (submit) addLog(d, id, user, 'Kết phiếu, gửi kế toán');
      else await touchUpdateLog(d, id, user);
      return { id: id, status: next };
    });
  }
  async function deleteDraft(user, id) {
    const out = await tx(async function (d) {
      const s = getSet(d, id);
      if (!s) throw notFound();
      if (s.emp_id !== user.id) throw forbidden();
      if (s.status !== 'nhap') throw bad('Chỉ xoá được phiếu đang cập nhật');
      const photos = (s.photos || []).map(function (p) { return p.url; });
      d.settlements = d.settlements.filter(function (x) { return x.id !== id; });
      addLog(d, id, user, 'Xoá phiếu nháp', '', true);
      return { id: id, photos: photos };
    });
    out.photos.forEach(removePhotoFile);
    return out;
  }
  const CONG_LBL = { di_dem: 'đi xe đêm vào công trình', ve_dem: 'về xe ban đêm', sang_lam: 'sáng hôm sau lên công ty' };
  async function reviewSettlement(user, id, b) {
    const r = await rules();
    return tx(async function (d) {
      const s = getSet(d, id);
      if (!s) throw notFound();
      if (['kt', 'gd'].indexOf(user.role) < 0 || s.status !== user.role) throw forbidden('Phiếu này không chờ bạn duyệt');
      if (s.emp_id === user.id && !user.owner) throw forbidden('Không tự duyệt phiếu của mình, nhờ người khác duyệt');
      const isKt = user.role === 'kt';
      ['ma_ct', 'advance_ids', 'tien_di_nua', 'tien_ve_nua', 'nua_ok', 'pc_ok', 'cong_ok'].forEach(function (k) { if (b[k] !== undefined && !isKt) throw forbidden('Chỉ kế toán chỉnh mục này'); });
      const calc = parts(d, s).calc;
      if (b.ma_ct !== undefined) {
        const v = normMa(d, b.ma_ct);
        if ((s.ma_ct || null) !== v) { const old = s.ma_ct; s.ma_ct = v; addLog(d, id, user, v ? 'Gắn mã công trình ' + v : 'Bỏ mã công trình ' + old, '', !v); }
      }
      if (Array.isArray(b.advance_ids)) {
        const want = []; b.advance_ids.map(String).forEach(function (x) { if (want.indexOf(x) < 0) want.push(x); });
        const cur = (s.advance_ids || []).slice();
        const add = want.filter(function (x) { return cur.indexOf(x) < 0; }), del = cur.filter(function (x) { return want.indexOf(x) < 0; });
        add.forEach(function (aid) {
          const a = getAdv(d, aid);
          if (!a || a.emp_id !== s.emp_id) throw bad('Phiếu ' + aid + ' không phải của nhân viên này');
          if (a.status !== 'xong') throw bad('Phiếu ' + aid + ' chưa chi tiền xong');
          const held = d.settlements.filter(function (o) { return o.id !== id && o.status !== 'tc' && (o.advance_ids || []).indexOf(aid) >= 0; })[0];
          if (held) throw bad('Phiếu ' + aid + ' đã thuộc phiếu hoàn ứng ' + held.id);
          s.advance_ids.push(aid);
          addLog(d, id, user, 'Gắn tạm ứng ' + aid);
        });
        del.forEach(function (aid) {
          s.advance_ids = s.advance_ids.filter(function (x) { return x !== aid; });
          addLog(d, id, user, 'Bỏ tạm ứng ' + aid, '', true);
        });
      }
      [['tien_di_nua', 'tien_di_nua_de'], ['tien_ve_nua', 'tien_ve_nua_de']].forEach(function (pair) {
        const k = pair[0], kd = pair[1];
        if (b[k] === undefined) return;
        const v = Math.min(r.NUA_MAX, r.toInt(b[k]));
        if (v !== Number(s[k])) {
          const old = Number(s[k]) || 0, lb = 'tiền nửa buổi ' + (k === 'tien_di_nua' ? 'ngày đi' : 'ngày về') + ' ';
          s[k] = v; if (old && (s[kd] === null || s[kd] === undefined)) s[kd] = old;
          s.nua_ok = null; // doi so tien thi phai xac nhan lai
          addLog(d, id, user, old ? 'Sửa ' + lb + r.vnd(old) + ' → ' + r.vnd(v) : 'Nhập ' + lb + r.vnd(v));
        }
      });
      if (b.nua_ok !== undefined) {
        const v = b.nua_ok === true ? true : b.nua_ok === false ? false : null;
        if (v === true && parts(d, s).calc.nuaMissing) throw bad('Nhập số tiền nửa buổi trước khi xác nhận');
        if (v !== s.nua_ok) { s.nua_ok = v; addLog(d, id, user, v === true ? 'Duyệt tiền nửa buổi' : v === false ? 'Không duyệt tiền nửa buổi' : 'Bỏ xác nhận tiền nửa buổi', '', v !== true); }
      }
      if (b.pc_ok !== undefined) {
        const v = b.pc_ok === true ? true : b.pc_ok === false ? false : null;
        if (v !== s.pc_ok) {
          s.pc_ok = v; const dd = r.RATE[s.loai].d;
          addLog(d, id, user, v === true ? 'Xác nhận phụ cấp ' + dd : v === false ? 'Không duyệt phụ cấp ' + dd : 'Bỏ xác nhận phụ cấp ' + dd, '', v !== true);
        }
      }
      ['di_dem', 've_dem', 'sang_lam'].forEach(function (k) {
        if (b[k] === undefined) return;
        const v = !!b[k];
        if (v === s[k]) return;
        if (v && k !== 'di_dem' && calc.longTrip) throw bad('Chuyến ' + calc.days + ' ngày, trên 7 ngày nên không tính công về đêm');
        s[k] = v;
        if (isKt) s.cong_ok = null; // doi lua chon thi phai xac nhan lai
        addLog(d, id, user, (v ? 'Chọn ' : 'Bỏ chọn ') + CONG_LBL[k], '', !v);
      });
      if (b.cong_ok !== undefined) {
        const v = b.cong_ok === true ? true : null;
        if (v !== (s.cong_ok || null)) { s.cong_ok = v; addLog(d, id, user, v ? 'Xác nhận số công +' + r.cong(parts(d, s).calc.cong) : 'Bỏ xác nhận số công', '', !v); }
      }
      if (b.expense) {
        const e = (s.expenses || []).filter(function (x) { return x.id === r.toInt(b.expense.id); })[0];
        if (!e) throw bad('Không tìm thấy khoản chi');
        if (b.expense.bo === true) {
          e.bo = true; e.bo_by = user.id; e.bo_ly_do = String(b.expense.bo_ly_do !== undefined && b.expense.bo_ly_do !== null ? b.expense.bo_ly_do : (e.bo_ly_do || '')).trim().slice(0, 500); e.bo_logged = false;
        } else if (b.expense.bo === false) {
          if (e.bo && e.bo_logged) addLog(d, id, user, 'Duyệt lại khoản "' + (e.ten || 'chi phí') + '" ' + r.vnd(e.tien));
          e.bo = false; e.bo_by = null; e.bo_ly_do = ''; e.bo_logged = false;
        } else if (b.expense.bo_ly_do !== undefined && e.bo) {
          e.bo_ly_do = String(b.expense.bo_ly_do).trim().slice(0, 500);
        }
      }
      return { id: id };
    });
  }
  async function approveSettlement(user, id, b) {
    const r = await rules();
    return tx(async function (d) {
      const s = getSet(d, id);
      if (!s) throw notFound();
      if (['kt', 'gd'].indexOf(user.role) < 0 || s.status !== user.role) throw forbidden('Phiếu này không chờ bạn duyệt');
      if (s.emp_id === user.id && !user.owner) throw forbidden('Không tự duyệt phiếu của mình, nhờ người khác duyệt');
      const pp = parts(d, s), expenses = pp.expenses, calc = pp.calc;
      const noReason = expenses.filter(function (e) { return e.bo && !String(e.bo_ly_do || '').trim(); });
      if (noReason.length) throw bad('Ghi lý do không duyệt cho khoản "' + (noReason[0].ten || 'chi phí') + '"', { code: 'bo_ly_do', expense_id: noReason[0].id });
      if (user.role === 'kt') {
        const need = [];
        if (calc.nuaPending && ['confirm', 'zero'].indexOf(b.nua) < 0) need.push('nua');
        if (calc.pcPending && ['confirm', 'zero'].indexOf(b.pc) < 0) need.push('pc');
        if (calc.congPending && b.cong !== 'confirm') need.push('cong');
        if (need.length) throw conflict('Cần xác nhận trước khi duyệt', { code: 'need_confirm', need: need, nua: calc.nuaDe, nua_thieu: calc.nuaMissing, pc: calc.pcDe, cong: calc.cong });
        if (calc.nuaPending && b.nua === 'confirm' && calc.nuaMissing) throw bad('Nhập số tiền nửa buổi trước khi xác nhận');
        if (calc.nuaPending) {
          const ok = b.nua === 'confirm'; s.nua_ok = ok;
          addLog(d, id, user, ok ? 'Duyệt tiền nửa buổi' : 'Không duyệt tiền nửa buổi', ok ? r.vnd(calc.nuaDe) : '', !ok);
        }
        if (calc.pcPending) {
          const ok = b.pc === 'confirm'; s.pc_ok = ok;
          addLog(d, id, user, ok ? 'Xác nhận phụ cấp ' + r.RATE[s.loai].d : 'Không duyệt phụ cấp ' + r.RATE[s.loai].d, '', !ok);
        }
        if (calc.longTrip && (s.ve_dem || s.sang_lam)) { s.ve_dem = false; s.sang_lam = false; }
        if (calc.congPending) { s.cong_ok = true; addLog(d, id, user, 'Xác nhận số công +' + r.cong(calc.cong)); }
        s.cong_kt = { cong: calc.cong, di_dem: !!s.di_dem, ve_dem: !!s.ve_dem, sang_lam: !!s.sang_lam };
        s.gd_cong = null;
      } else markCongDiff(d, s, user);
      (s.expenses || []).filter(function (x) { return x.bo && !x.bo_logged; }).forEach(function (e) {
        addLog(d, id, user, 'Không duyệt khoản "' + (e.ten || 'chi phí') + '" ' + r.vnd(e.tien), e.bo_ly_do, true);
        e.bo_logged = true;
      });
      const next = user.role === 'kt' ? 'gd' : 'tq';
      s.status = next;
      if (user.role === 'kt') s.gd_return = null;
      addLog(d, id, user, user.role === 'kt' ? 'Duyệt' : 'Đồng ý', String(b.note || '').trim());
      return { id: id, status: next };
    });
  }

  /* ---------- Phan hoi cua nhan vien sau khi phieu hoan tat ---------- */
  const PH_MS = 24 * 3600e3; // 1 ngay ke tu luc hoan tat, hoac tu lan tra loi gan nhat
  function phInfo(s, user) {
    const L = s.phan_hoi || [], last = L[L.length - 1], own = s.emp_id === user.id;
    if (s.status !== 'xong' || !s.paid_at) return null;
    let from = Date.parse(s.paid_at);
    L.forEach(function (m) { if (m.side !== 'nv') from = Math.max(from, Date.parse(m.at)); });
    const open = Date.now() < from + PH_MS;
    return { list: L, han: new Date(from + PH_MS).toISOString(), open: open, own: own,
      can: L.length < 60 && (own ? open : ['kt', 'gd'].indexOf(user.role) >= 0 && L.length > 0), cho_tra_loi: !!last && last.side === 'nv' };
  }
  // Viec can chu y ngoai viec duyet: 'phan_hoi' (nhan vien hoi, chua ai tra loi) | 'cong' (Giam Doc sua so cong, ke toan chua xem)
  function noticeOf(s, user) {
    if (s.emp_id === user.id && !user.owner) return null;
    const last = (s.phan_hoi || []).slice(-1)[0];
    if (['kt', 'gd'].indexOf(user.role) >= 0 && last && last.side === 'nv') return 'phan_hoi';
    if (user.role === 'kt' && s.gd_cong && !s.gd_cong.seen && ['tq', 'xong'].indexOf(s.status) >= 0) return 'cong';
    return null;
  }
  const newReply = function (s) { const last = (s.phan_hoi || []).slice(-1)[0]; return !!last && last.side !== 'nv' && !s.ph_nv_seen; };
  async function sendFeedback(user, id, body) {
    await rules();
    const text = String(body.text || '').trim().slice(0, 1000);
    if (!text) throw bad('Nhập nội dung phản hồi');
    return tx(async function (d) {
      const s = kindOf(id) === 'HU' ? getSet(d, id) : null;
      if (!s) throw notFound();
      if (!canView(user, s.emp_id)) throw forbidden();
      const f = phInfo(s, user);
      if (!f) throw bad('Phiếu chưa hoàn tất nên chưa phản hồi được');
      if (f.own && !f.open) throw bad('Đã quá 1 ngày, phiếu đã đóng, không phản hồi được nữa');
      if (!f.can) throw forbidden(f.own ? 'Phiếu đã có quá nhiều phản hồi' : 'Chỉ trả lời khi nhân viên có phản hồi');
      (s.phan_hoi || (s.phan_hoi = [])).push({ side: f.own ? 'nv' : user.role, name: user.name, text: text, at: nowIso() });
      s.ph_nv_seen = !!f.own;
      addLog(d, id, user, f.own ? 'Gửi phản hồi' : 'Trả lời phản hồi', text);
      return { ok: true };
    });
  }
  async function markSeen(user, id) {
    return tx(async function (d) {
      const s = kindOf(id) === 'HU' ? getSet(d, id) : null;
      if (!s) throw notFound();
      if (!canView(user, s.emp_id)) throw forbidden();
      if (s.emp_id === user.id) s.ph_nv_seen = true;
      else if (user.role === 'kt' && s.gd_cong && !s.gd_cong.seen) { s.gd_cong.seen = true; addLog(d, id, user, 'Đã xem số công Giám Đốc điều chỉnh'); }
      return { ok: true };
    });
  }
  // Xoa phieu chay thu (chi chu nha may). dry = chi dem. Luon sao luu hu.json va giu lai anh truoc khi xoa.
  async function resetDocs(user, body) {
    if (!user.owner) throw forbidden('Chỉ chủ nhà máy xoá được phiếu');
    const r = await rules(), from = String(body.from || '');
    if (!r.isDate(from)) throw bad('Ngày bắt đầu không hợp lệ');
    const hit = function (x) { return vnDate(x.created_at) >= from; };
    const cur = db(), A = cur.advances.filter(hit), H = cur.settlements.filter(hit);
    const info = { tam_ung: A.length, hoan_ung: H.length, giu_lai: cur.advances.length + cur.settlements.length - A.length - H.length,
      anh: H.reduce(function (n, s) { return n + (s.photos || []).length; }, 0),
      phieu: A.concat(H).map(function (x) { return { id: x.id, nguoi: nameOf(x.emp_id), ngay_lap: x.created_at, trang_thai: x.status, tien: x.tien || null, ct: x.proj_text }; }) };
    if (body.dry !== false) return info;
    if (Number(body.so_phieu) !== A.length + H.length) throw conflict('Số phiếu đã thay đổi, kiểm tra lại trước khi xoá');
    const ts = Date.now();
    fs.writeFileSync(path.join(DIR, 'hu.json.truoc-xoa-' + ts), JSON.stringify(cur));
    const gone = {}; A.concat(H).forEach(function (x) { gone[x.id] = 1; });
    await tx(async function (d) {
      d.advances = d.advances.filter(function (x) { return !gone[x.id]; });
      d.settlements = d.settlements.filter(function (x) { return !gone[x.id]; });
      d.settlements.forEach(function (s) { s.advance_ids = (s.advance_ids || []).filter(function (x) { return !gone[x]; }); });
      const left = {}; d.advances.concat(d.settlements).forEach(function (x) { left[x.id] = 1; });
      d.logs = d.logs.filter(function (l) { return !kindOf(l.doc_id) || left[l.doc_id]; });
      d.code_seq = {}; d.code_map = {};
      LG(d).phieu.forEach(function (x) { left[x.id] = 1; });
      Object.keys(left).forEach(function (id) { const m = /^(.*-)(\d+)$/.exec(id); if (m) d.code_seq[m[1]] = Math.max(d.code_seq[m[1]] || 0, Number(m[2])); });
      if (!Object.keys(left).length) d.code_abbr = {};
      addLog(d, 'CAI-DAT', user, 'Xoá phiếu chạy thử từ ngày ' + r.fmtD(from), A.length + ' tạm ứng, ' + H.length + ' hoàn ứng');
    });
    const keep = path.join(DIR, 'hu_photos_da_xoa_' + ts);
    H.forEach(function (s) { (s.photos || []).forEach(function (p) {
      try { const src = photoPath(p.url), dst = path.join(keep, p.url); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.renameSync(src, dst); } catch (e) { console.log('[hoanung] khong chuyen duoc anh ' + p.url); }
    }); });
    info.da_xoa = true; info.sao_luu = 'hu.json.truoc-xoa-' + ts;
    return info;
  }

  /* ---------- Anh cham cong ---------- */
  const safeName = function (x) { return String(x).replace(/[^A-Za-z0-9.-]/g, '_'); };
  function photoPath(key) { const p = path.join(PHOTO_DIR, key); return p.indexOf(PHOTO_DIR) === 0 ? p : null; }
  function removePhotoFile(key) { try { const p = photoPath(key); if (p) fs.unlinkSync(p); } catch (e) {} }
  async function photoTarget(user, sid) {
    const s = getSet(db(), sid);
    if (!s) throw notFound();
    if (s.emp_id !== user.id) throw forbidden();
    if (['nhap', 'tc'].indexOf(s.status) < 0) throw bad('Phiếu đã gửi kế toán, không thêm ảnh được');
    if ((s.photos || []).length >= 30) throw bad('Mỗi phiếu tối đa 30 ảnh');
    return s;
  }
  async function addPhotos(user, sid, list) {
    await photoTarget(user, sid);
    const saved = [];
    try {
      const ids = await tx(async function (d) {
        const s = getSet(d, sid), out = [];
        if ((s.photos || []).length + list.length > 30) throw bad('Mỗi phiếu tối đa 30 ảnh');
        list.forEach(function (it) {
          d.seq.photo++;
          const key = 'photos/' + safeName(sid) + '/' + d.seq.photo + '-' + Date.now().toString(36) + '.jpg';
          const p = photoPath(key);
          fs.mkdirSync(path.dirname(p), { recursive: true });
          fs.writeFileSync(p, it.buf); saved.push(key);
          s.photos.push({ id: d.seq.photo, url: key, file_name: it.name, taken_at: it.taken_at, created_at: nowIso() });
          addLog(d, sid, user, 'Thêm ảnh chấm công', it.name);
          out.push(d.seq.photo);
        });
        return out;
      });
      return ids;
    } catch (e) { saved.forEach(removePhotoFile); throw e; }
  }
  function findPhoto(d, pid) {
    for (let i = 0; i < d.settlements.length; i++) {
      const s = d.settlements[i], p = (s.photos || []).filter(function (x) { return x.id === pid; })[0];
      if (p) return { p: p, s: s };
    }
    return null;
  }
  async function photoForView(user, pid) {
    const f = findPhoto(db(), pid);
    if (!f) throw notFound('Không tìm thấy ảnh');
    if (!canView(user, f.s.emp_id)) throw forbidden();
    return f;
  }
  async function deletePhoto(user, pid) {
    const f = await photoForView(user, pid);
    if (f.s.emp_id !== user.id || ['nhap', 'tc'].indexOf(f.s.status) < 0) throw forbidden();
    const key = f.p.url;
    await tx(async function (d) { const x = findPhoto(d, pid); x.s.photos = x.s.photos.filter(function (p) { return p.id !== pid; }); });
    removePhotoFile(key);
    return key;
  }

  /* ---------- Doc du lieu ---------- */
  const bankOf = function (d, empId) { return d.bank[empId] ? { bank_bin: d.bank[empId].bank_bin, account_no: d.bank[empId].account_no } : null; };
  const stripSet = function (s) { const o = Object.assign({}, s); delete o.expenses; delete o.photos; delete o.advance_ids; delete o.phan_hoi; delete o.ph_nv_seen; return o; };
  // Nguoi khac chi nhan cac moc can cho mau in (ngay ky) va ly do tra lai
  const LOG_PUBLIC = ['Duyệt', 'Duyệt chi', 'Đồng ý', 'Đã chi tiền', 'Đã thu lại tiền', 'Sửa và gửi lại', 'Gửi lại', 'Trả lại'];
  async function getDoc(user, id) {
    const r = await rules();
    const d = db(), kind = kindOf(id);
    if (!kind) throw notFound();
    const cfg = d.settings;
    const seeAll = user.role === 'gd' || !!user.owner; // lich su xu ly day du: chi Giam Doc va chu nha may
    const logs = d.logs.filter(function (l) { return l.doc_id === id && (seeAll || LOG_PUBLIC.indexOf(l.action) >= 0); }).sort(function (a, b) { return byStr(a.at, b.at) || (a.id - b.id); })
      .map(function (l) { return { who_role: l.who_role, who_name: l.who_name, action: l.action, note: l.note, is_negative: l.is_negative, at: l.at }; });
    if (kind === 'TU') {
      const a = getAdv(d, id);
      if (!a) throw notFound();
      if (!canView(user, a.emp_id)) throw forbidden();
      const heldList = d.settlements.filter(function (s) { return s.status !== 'tc' && (s.advance_ids || []).indexOf(id) >= 0; }).sort(function (x, y) { return byStr(y.created_at, x.created_at); });
      const held = heldList[0] ? { id: heldList[0].id, status: heldList[0].status } : null;
      const open = openAdvances(d, a.emp_id), bank = bankOf(d, a.emp_id);
      const pay = ['tq', 'xong'].indexOf(a.status) >= 0 ? r.payInfo({ id: id, empName: nameOf(a.emp_id), amount: a.tien, empBank: bank, company: cfg }) : null;
      return { kind: kind, doc: Object.assign({}, a, { emp_name: nameOf(a.emp_id), emp_phone: a.emp_id }), logs: logs, settled_by: held, emp_bank: bank,
        open: { list: open, sum: sum(open) }, over: a.tien > cfg.nguong, pay: pay && Object.assign({}, pay, { paid_at: a.paid_at }) };
    }
    const s = getSet(d, id);
    if (!s) throw notFound();
    if (!canView(user, s.emp_id)) throw forbidden();
    const pp = parts(d, s);
    const photos = (s.photos || []).slice().sort(function (a, b) {
      if (a.taken_at && b.taken_at) return byStr(a.taken_at, b.taken_at) || (a.id - b.id);
      if (a.taken_at) return -1; if (b.taken_at) return 1; return a.id - b.id;
    }).map(function (p) { return { id: p.id, file_name: p.file_name, taken_at: p.taken_at }; });
    let candidates = [];
    if (user.role === 'kt' && s.status === 'kt') {
      candidates = d.advances.filter(function (a) {
        return a.emp_id === s.emp_id && a.status === 'xong' && !d.settlements.some(function (o) { return o.id !== id && o.status !== 'tc' && (o.advance_ids || []).indexOf(a.id) >= 0; });
      }).sort(function (a, b) { return byStr(a.ngay_di, b.ngay_di) || byStr(a.id, b.id); })
        .map(function (a) { return { id: a.id, tien: a.tien, ngay_di: a.ngay_di, proj_text: a.proj_text, ma_ct: a.ma_ct }; });
    }
    const open = openAdvances(d, s.emp_id), bank = bankOf(d, s.emp_id);
    const pay = ['tq', 'xong'].indexOf(s.status) >= 0 ? r.payInfo({ id: id, empName: nameOf(s.emp_id), amount: pp.calc.chenh, empBank: bank, company: cfg }) : null;
    const pubDoc = stripSet(s);
    if (user.role === 'nv') { delete pubDoc.gd_cong; delete pubDoc.cong_kt; }
    const ph = phInfo(s, user);
    if (ph && ph.own) ph.moi = newReply(s);
    return { kind: kind, phan_hoi: ph, doc: Object.assign(pubDoc, { emp_name: nameOf(s.emp_id), emp_phone: s.emp_id }), logs: logs, expenses: pp.expenses, advances: pp.advances, candidates: candidates,
      photos: photos, calc: pp.calc, emp_bank: bank, open: { list: open, sum: sum(open) }, pay: pay && Object.assign({}, pay, { paid_at: s.paid_at }) };
  }
  async function listDocs(user, scope) {
    const r = await rules();
    const d = db(), own = user.role === 'nv' || scope === 'mine';
    const want = function (x) { return (!own || x.emp_id === user.id) && (own || scope !== 'pending' || (x.status === user.role && (x.emp_id !== user.id || !!user.owner)) || !!noticeOf(x, user)); };
    const cfg = d.settings, out = [];
    d.advances.filter(want).forEach(function (a) {
      const h = d.settlements.filter(function (s) { return s.status !== 'tc' && (s.advance_ids || []).indexOf(a.id) >= 0; })[0];
      out.push({ kind: 'TU', id: a.id, emp_id: a.emp_id, emp_name: nameOf(a.emp_id), proj_text: a.proj_text, ma_ct: a.ma_ct, ngay_di: a.ngay_di, amount: a.tien, status: a.status,
        created_at: a.created_at, over: a.tien > cfg.nguong, link: h ? { id: h.id, status: h.status } : null });
    });
    d.settlements.filter(want).forEach(function (s) {
      const lk = (s.advance_ids || []).map(function (aid) { const a = getAdv(d, aid); return a ? { advance_id: aid, tien: a.tien } : null; }).filter(Boolean);
      const calc = r.calcSettlement(s, s.expenses || [], lk);
      out.push({ kind: 'HU', id: s.id, emp_id: s.emp_id, emp_name: nameOf(s.emp_id), proj_text: s.proj_text, ma_ct: s.ma_ct, ngay_di: s.ngay_di, ngay_ve: s.ngay_ve, days: calc.days,
        amount: calc.chenh, tong: calc.tong, status: s.status, created_at: s.created_at, links: lk.map(function (l) { return l.advance_id; }), cong: calc.cong, loai: s.loai,
        bao: own ? (s.emp_id === user.id && newReply(s) ? 'tra_loi' : null) : noticeOf(s, user), gd_cong: own ? null : s.gd_cong || null });
    });
    out.sort(function (x, y) { return byStr(String(y.created_at), String(x.created_at)) || byStr(y.id, x.id); });
    return out;
  }
  function pendingCount(user) {
    const d = db();
    if (user.role === 'nv') return mineReturned(user);
    const mineOk = function (x) { return x.emp_id !== user.id || !!user.owner; };
    return d.advances.filter(function (a) { return a.status === user.role && mineOk(a); }).length + d.settlements.filter(function (s) { return (s.status === user.role && mineOk(s)) || !!noticeOf(s, user); }).length;
  }
  function mineReturned(user) {
    const d = db();
    return d.advances.filter(function (a) { return a.emp_id === user.id && a.status === 'tc'; }).length + d.settlements.filter(function (s) { return s.emp_id === user.id && (s.status === 'tc' || newReply(s)); }).length;
  }
  function myDrafts(user) {
    return db().settlements.filter(function (s) { return s.emp_id === user.id && ['nhap', 'tc'].indexOf(s.status) >= 0; })
      .sort(function (a, b) { return byStr(a.created_at, b.created_at); }).map(function (s) { return { id: s.id, status: s.status, proj_text: s.proj_text, ngay_di: s.ngay_di }; });
  }

  /* ---------- Tong hop luong ---------- */
  async function payroll(user, month) {
    const r = await rules();
    if (!/^\d{4}-\d{2}$/.test(month || '')) throw bad('Tháng không hợp lệ');
    const d = db(), own = user.role === 'nv'; // 17/12: thu quy thay het (anh Quoc)
    const S = d.settlements.filter(function (s) { return ['nhap', 'tc'].indexOf(s.status) < 0 && s.ngay_ve && String(s.ngay_ve).slice(0, 7) === month && (!own || s.emp_id === user.id); })
      .sort(function (a, b) { return nameOf(a.emp_id).localeCompare(nameOf(b.emp_id)) || byStr(a.ngay_ve, b.ngay_ve); });
    const held = {};
    d.settlements.forEach(function (s) { if (ACTIVE_HU.indexOf(s.status) >= 0) (s.advance_ids || []).forEach(function (x) { held[x] = 1; }); });
    const unsettledMap = {};
    d.advances.filter(function (a) { return a.status === 'xong' && (!own || a.emp_id === user.id) && !held[a.id]; }).forEach(function (a) {
      const u = unsettledMap[a.emp_id] || (unsettledMap[a.emp_id] = { emp_id: a.emp_id, emp_name: nameOf(a.emp_id), tien: 0, n: 0 });
      u.tien += a.tien; u.n++;
    });
    const cts = allCt(d), byEmp = {}, byCt = {}, tickets = [];
    const empBlank = function (id, name) { return { emp_id: id, name: name, n: 0, days: 0, phucap: 0, cong: 0, chi: 0, done: 0, tam_ung_chua_hoan: 0 }; };
    S.forEach(function (s) {
      const lk = (s.advance_ids || []).map(function (aid) { const a = getAdv(d, aid); return a ? { tien: a.tien } : null; }).filter(Boolean);
      const c = r.calcSettlement(s, s.expenses || [], lk);
      const approvedCong = ['tq', 'xong'].indexOf(s.status) >= 0 ? c.cong : 0;
      const e = byEmp[s.emp_id] || (byEmp[s.emp_id] = empBlank(s.emp_id, nameOf(s.emp_id)));
      e.n++; e.days += c.days; e.phucap += c.phucap; e.cong += approvedCong; e.chi += c.chiKhac; if (s.status === 'xong') e.done++;
      const k = s.ma_ct || '';
      const found = cts.filter(function (x) { return x.ma === k; })[0];
      const t = byCt[k] || (byCt[k] = { ma: k, ten: k ? (found ? found.ten : s.proj_text) : 'Chưa gắn mã', n: 0, phucap: 0, chi: 0 });
      t.n++; t.phucap += c.phucap; t.chi += c.chiKhac;
      tickets.push({ id: s.id, emp_name: nameOf(s.emp_id), ma_ct: s.ma_ct, proj_text: s.proj_text, ngay_di: s.ngay_di, ngay_ve: s.ngay_ve, days: c.days, loai: s.loai,
        phucap: c.phucap, cong: approvedCong, cong_cho: ['kt', 'gd'].indexOf(s.status) >= 0 ? c.cong : 0, chi: c.chiKhac, status: s.status });
    });
    Object.keys(unsettledMap).forEach(function (k) {
      const u = unsettledMap[k], e = byEmp[u.emp_id] || (byEmp[u.emp_id] = empBlank(u.emp_id, u.emp_name));
      e.tam_ung_chua_hoan = u.tien;
    });
    const emps = Object.keys(byEmp).map(function (k) { return byEmp[k]; }).sort(function (a, b) { return (b.phucap - a.phucap) || a.name.localeCompare(b.name); });
    const cong_trinh = Object.keys(byCt).map(function (k) { const t = byCt[k]; return Object.assign({}, t, { tong: t.phucap + t.chi }); }).sort(function (a, b) { return b.tong - a.tong; });
    const total = emps.reduce(function (s, e) { return { days: s.days + e.days, phucap: s.phucap + e.phucap, cong: s.cong + e.cong }; }, { days: 0, phucap: 0, cong: 0 });
    return { month: month, total: total, emps: emps, cong_trinh: cong_trinh, tickets: tickets };
  }

  /* ---------- Tam ung luong (26/12): so rieng, khong dinh tam ung / hoan ung cong trinh ----------
     Nhan vien lap ngay 20 -> ke toan duyet va in -> ke toan tong ket, khoa so thang. Toi da 40% muc luong.
     Muc luong: chi ke toan va chu nha may xem, sua. */
  const LG = function (d) { return d.luong || (d.luong = { phieu: [], muc: {}, so: {} }); };
  const isMonth = function (m) { return /^\d{4}-(0[1-9]|1[0-2])$/.test(m || ''); };
  const lgKhoa = function (d, thang) { const s = LG(d).so[thang]; return s && s.khoa ? s : null; };
  function lgGet(d, id) { const x = LG(d).phieu.filter(function (p) { return p.id === id; })[0]; if (!x) throw notFound(); return x; }
  function lgInput(r, b, max) {
    const tien = r.toInt(b.tien);
    if (!tien) throw bad('Nhập số tiền ứng lương');
    if (tien > 1000000000) throw bad('Số tiền quá lớn');
    if (max && tien > max) throw bad('Không ứng quá 40% lương. Tối đa ' + r.vnd(max));
    return { tien: tien, nhan: b.nhan === 'tm' ? 'tm' : 'ck', ghi_chu: String(b.ghi_chu || '').trim().slice(0, 300) };
  }
  const lgMax = function (r, d, id) { return r.luongMax(LG(d).muc[id]); };
  async function luongView(user, thang) {
    const r = await rules(), d = db(), today = r.todayVN(), cur = today.slice(0, 7);
    thang = thang || cur;
    if (!isMonth(thang)) throw bad('Tháng không hợp lệ');
    const L = LG(d), adm = isAdmin(user), all = user.role !== 'nv', so = L.so[thang] || null;
    const pub = function (x) {
      const o = Object.assign({}, x, { emp_name: nameOf(x.emp_id) });
      if (adm) { o.toi_da = lgMax(r, d, x.emp_id); o.bank = bankOf(d, x.emp_id); }
      return o;
    };
    const rows = L.phieu.filter(function (x) { return x.thang === thang; }).sort(function (a, b) { return nameOf(a.emp_id).localeCompare(nameOf(b.emp_id), 'vi'); });
    const mine = L.phieu.filter(function (x) { return x.emp_id === user.id; }).sort(function (a, b) { return byStr(b.thang, a.thang); });
    const ok = rows.filter(function (x) { return x.status === 'duyet'; });
    const out = { thang: thang, cur: cur, mo: Number(today.slice(8)) === r.LUONG_NGAY && !lgKhoa(d, cur), khoa: so && so.khoa ? { at: so.at, by_name: so.by_name } : null,
      toi_da: lgMax(r, d, user.id), mine: mine.map(function (x) { return Object.assign({}, x, { emp_name: nameOf(x.emp_id), khoa: !!lgKhoa(d, x.thang) }); }), lap: user.role !== 'gd', admin: adm, all: all };
    if (all) {
      out.rows = rows.map(pub);
      out.tong = sum(ok); out.n = ok.length; out.cho = rows.filter(function (x) { return x.status === 'kt'; }).length;
      out.mo_khoa = !!(so && so.khoa && (user.owner || so.by === user.id));
    }
    if (adm) out.muc = auth.huUsers().filter(function (u) { return u.role && u.role !== 'gd'; }).map(function (u) { return { id: u.username, name: u.name, luong: L.muc[u.username] || 0 }; })
      .sort(function (a, b) { return a.name.localeCompare(b.name, 'vi'); });
    return out;
  }
  async function luongLap(user, id, b) {
    const r = await rules(), today = r.todayVN(), cur = today.slice(0, 7);
    if (user.role === 'gd') throw forbidden('Giám Đốc chỉ xem, không lập phiếu');
    return tx(async function (d) {
      const v = lgInput(r, b, lgMax(r, d, user.id));
      if (id) {
        const x = lgGet(d, id);
        if (x.emp_id !== user.id) throw forbidden();
        if (x.status !== 'tc') throw bad('Chỉ sửa được phiếu bị trả lại');
        if (lgKhoa(d, x.thang)) throw bad('Sổ ứng lương tháng này đã khoá');
        Object.assign(x, v, { tien_de_nghi: v.tien, status: 'kt', ly_do_tra: '' });
        addLog(d, 'LUONG', user, 'Sửa và gửi lại phiếu ứng lương ' + id, r.vnd(v.tien));
        return { id: id };
      }
      if (lgKhoa(d, cur)) throw bad('Sổ ứng lương tháng này đã khoá');
      if (Number(today.slice(8)) !== r.LUONG_NGAY) throw bad('Chỉ ứng lương vào ngày ' + r.LUONG_NGAY + ' hằng tháng', { code: 'ngay' });
      if (LG(d).phieu.some(function (x) { return x.emp_id === user.id && x.thang === cur; })) throw bad('Tháng này bạn đã lập phiếu ứng lương');
      const nid = await nextCode(d, 'TL', user, today);
      LG(d).phieu.push(Object.assign({ id: nid, emp_id: user.id, emp_name: user.name, thang: cur, ngay: today, tien_de_nghi: v.tien, status: 'kt', created_at: nowIso(), duyet_at: null, duyet_by: null, duyet_name: '', ly_do_tra: '' }, v));
      addLog(d, 'LUONG', user, 'Lập phiếu ứng lương ' + nid, r.vnd(v.tien));
      return { id: nid };
    });
  }
  async function luongXet(user, id, act, b) {
    const r = await rules();
    if (!isAdmin(user)) throw forbidden('Chỉ kế toán duyệt ứng lương');
    return tx(async function (d) {
      const x = lgGet(d, id);
      if (lgKhoa(d, x.thang)) throw bad('Sổ ứng lương tháng này đã khoá');
      if (x.emp_id === user.id && !user.owner) throw forbidden('Không tự duyệt phiếu của mình, nhờ người khác duyệt');
      if (act === 'tra-lai') {
        const note = String(b.note || '').trim().slice(0, 500);
        if (!note) throw bad('Nhập lý do trả lại', { code: 'ly_do' });
        if (['kt', 'duyet'].indexOf(x.status) < 0) throw bad('Phiếu đã trả lại rồi');
        Object.assign(x, { status: 'tc', ly_do_tra: note, duyet_at: null, duyet_by: null, duyet_name: '' });
        addLog(d, 'LUONG', user, 'Trả lại phiếu ứng lương ' + id, note, true);
        return { id: id, status: 'tc' };
      }
      if (x.status !== 'kt') throw bad('Phiếu này không chờ duyệt');
      const max = lgMax(r, d, x.emp_id);
      if (!max) throw bad('Chưa nhập mức lương của ' + nameOf(x.emp_id) + ' nên chưa tính được 40%', { code: 'chua_luong' });
      const tien = b.tien === undefined || b.tien === null || b.tien === '' ? x.tien : r.toInt(b.tien);
      if (!tien) throw bad('Nhập số tiền duyệt');
      if (tien > max) throw bad('Không ứng quá 40% lương. Tối đa ' + r.vnd(max), { code: 'qua_40' });
      const old = x.tien;
      Object.assign(x, { tien: tien, status: 'duyet', duyet_at: nowIso(), duyet_by: user.id, duyet_name: user.name });
      addLog(d, 'LUONG', user, 'Duyệt phiếu ứng lương ' + id, old !== tien ? r.vnd(old) + ' → ' + r.vnd(tien) : r.vnd(tien));
      return { id: id, status: 'duyet' };
    });
  }
  async function luongMuc(user, b) {
    const r = await rules();
    if (!isAdmin(user)) throw forbidden('Chỉ kế toán sửa mức lương');
    const id = String(b.id || ''), v = r.toInt(b.luong);
    if (!auth.huUsers().some(function (u) { return u.username === id; })) throw notFound('Không tìm thấy người dùng');
    if (v > 1000000000) throw bad('Mức lương quá lớn');
    return tx(async function (d) {
      const M = LG(d).muc;
      if ((M[id] || 0) !== v) { if (v) M[id] = v; else delete M[id]; addLog(d, 'LUONG', user, 'Sửa mức lương của ' + nameOf(id)); } // khong ghi so luong vao lich su
      return { ok: true };
    });
  }
  async function luongKhoa(user, b) {
    const r = await rules(), thang = String(b.thang || '');
    if (!isAdmin(user)) throw forbidden('Chỉ kế toán khoá sổ');
    if (!isMonth(thang)) throw bad('Tháng không hợp lệ');
    return tx(async function (d) {
      const L = LG(d), rows = L.phieu.filter(function (x) { return x.thang === thang; }), ok = rows.filter(function (x) { return x.status === 'duyet'; }), old = lgKhoa(d, thang);
      if (b.khoa === false) {
        if (!old) throw bad('Sổ tháng này chưa khoá');
        if (!user.owner && old.by !== user.id) throw forbidden('Chỉ người đã khoá sổ hoặc chủ nhà máy mở lại được');
        L.so[thang] = { khoa: false };
        addLog(d, 'LUONG', user, 'Mở lại sổ ứng lương tháng ' + thang, '', true);
        return { ok: true };
      }
      if (old) throw bad('Sổ tháng này đã khoá');
      const cho = rows.filter(function (x) { return x.status === 'kt'; }).length;
      if (cho) throw bad('Còn ' + cho + ' phiếu chưa duyệt. Duyệt hoặc trả lại hết rồi mới khoá sổ');
      if (!ok.length) throw bad('Tháng này chưa có phiếu ứng lương nào được duyệt');
      if (r.toInt(b.tong) !== sum(ok) || Number(b.n) !== ok.length) throw conflict('Số liệu vừa thay đổi, xem lại rồi khoá sổ');
      L.so[thang] = { khoa: true, at: nowIso(), by: user.id, by_name: user.name, n: ok.length, tong: sum(ok) };
      addLog(d, 'LUONG', user, 'Khoá sổ ứng lương tháng ' + thang, ok.length + ' phiếu, ' + r.vnd(sum(ok)));
      return { ok: true };
    });
  }
  // So viec nho tren menu: ke toan = phieu cho duyet, nguoi khac = phieu cua minh bi tra lai
  function luongCount(user) {
    const d = db();
    return LG(d).phieu.filter(function (x) { return !lgKhoa(d, x.thang) && ((x.status === 'kt' && isAdmin(user) && (x.emp_id !== user.id || !!user.owner)) || (x.status === 'tc' && x.emp_id === user.id)); }).length;
  }
  async function luongXlsx(v, cfg) {
    const r = await rules(), ok = v.rows.filter(function (x) { return x.status === 'duyet'; }), last = 4 + ok.length;
    const rows = [[{ v: cfg.ten_cty, s: 1 }], [{ v: 'Bảng tạm ứng lương tháng ' + v.thang.split('-').reverse().join('/') + (v.khoa ? ' (đã khoá sổ)' : ' (chưa khoá sổ)'), s: 6 }], [],
      ['STT', 'Mã phiếu', 'Nhân viên', 'Ngày', 'Số tiền ứng', 'Hình thức', 'Người duyệt', 'Ghi chú'].map(function (l) { return { v: l, s: 2 }; })];
    ok.forEach(function (x, i) { rows.push([i + 1, x.id, x.emp_name, r.fmtD(x.ngay), { v: x.tien, s: 3 }, x.nhan === 'tm' ? 'Tiền mặt' : 'Chuyển khoản', x.duyet_name, x.ghi_chu]); });
    if (ok.length) rows.push(['', '', { v: 'Tổng cộng', s: 1 }, '', { f: 'SUM(E5:E' + last + ')', v: v.tong, s: 4 }]);
    return xlsxOne('Tạm ứng lương', rows, [6, 16, 28, 12, 18, 16, 24, 34]);
  }

  /* ---------- Nguoi dung, cai dat ---------- */
  function listUsers(user) {
    const d = db();
    const rows = auth.huUsers().map(function (u) {
      const b = d.bank[u.username] || {};
      return { id: u.username, phone: u.username, name: u.name, role: u.role, active: true, bank_bin: b.bank_bin || null, account_no: b.account_no || null };
    }).sort(function (a, b) { return ((a.role === 'nv' ? 1 : 0) - (b.role === 'nv' ? 1 : 0)) || a.name.localeCompare(b.name); });
    if (isAdmin(user)) return rows;
    if (user.role === 'nv') return rows.filter(function (x) { return x.id === user.id; });
    return rows.map(function (x) { return { id: x.id, name: x.name, role: x.role, active: x.active }; });
  }
  async function setBank(actor, userId, body) {
    if (!(actor.id === userId || isAdmin(actor))) throw forbidden();
    const bin = String(body.bank_bin || ''), no = String(body.account_no || '').replace(/\s+/g, '');
    if (bin && !/^\d{6}$/.test(bin)) throw bad('Ngân hàng không hợp lệ');
    if (no && !/^[0-9A-Za-z]{4,20}$/.test(no)) throw bad('Số tài khoản chỉ gồm chữ số, 4 đến 20 ký tự');
    if (!auth.huUsers().some(function (u) { return u.username === userId; })) throw notFound('Không tìm thấy người dùng');
    await tx(async function (d) {
      const old = d.bank[userId] || {};
      if ((old.bank_bin || '') === bin && (old.account_no || '') === no) return;
      d.bank[userId] = { bank_bin: bin, account_no: no };
      const tail = no ? '…' + no.slice(-4) : 'trống';
      addLog(d, 'TAI-KHOAN', actor, 'Sửa tài khoản ngân hàng của ' + nameOf(userId), 'Số tài khoản ' + tail);
    });
  }
  async function updateUser(actor, userId, body) {
    if (!isAdmin(actor)) throw forbidden();
    if (!auth.huUsers().some(function (u) { return u.username === userId; })) throw notFound('Không tìm thấy người dùng');
    // Vai tro va khoa tai khoan do chu chinh o muc "Phan quyen" cua web chinh; o day chi sua tai khoan ngan hang
    if (body.bank_bin !== undefined || body.account_no !== undefined) await setBank(actor, userId, body);
  }
  async function updateSettings(actor, b) {
    const r = await rules();
    if (!isAdmin(actor)) throw forbidden('Chỉ kế toán sửa cài đặt');
    return tx(async function (d) {
      const cur = d.settings;
      const v = {
        ten_cty: b.ten_cty !== undefined ? String(b.ten_cty).trim() : cur.ten_cty,
        mst: b.mst !== undefined ? String(b.mst).trim() : cur.mst,
        dia_chi: b.dia_chi !== undefined ? String(b.dia_chi).trim() : cur.dia_chi,
        cty_bank_bin: b.cty_bank_bin !== undefined ? String(b.cty_bank_bin) : cur.cty_bank_bin,
        cty_account_no: b.cty_account_no !== undefined ? String(b.cty_account_no).replace(/\s+/g, '') : cur.cty_account_no,
        cty_account_name: b.cty_account_name !== undefined ? String(b.cty_account_name).trim() : cur.cty_account_name,
        nguong: b.nguong !== undefined ? r.toInt(b.nguong) : cur.nguong,
        han_muc: b.han_muc !== undefined ? r.toInt(b.han_muc) : cur.han_muc
      };
      if (!v.ten_cty) throw bad('Nhập tên công ty');
      if (!v.nguong || !v.han_muc) throw bad('Ngưỡng và hạn mức phải lớn hơn 0');
      d.settings = v;
      const ch = [];
      if (v.nguong !== cur.nguong) ch.push('Ngưỡng ' + r.vnd(cur.nguong) + ' → ' + r.vnd(v.nguong));
      if (v.han_muc !== cur.han_muc) ch.push('Hạn mức ' + r.vnd(cur.han_muc) + ' → ' + r.vnd(v.han_muc));
      if (v.ten_cty !== cur.ten_cty) ch.push('Tên công ty');
      if (v.mst !== cur.mst) ch.push('MST');
      if (v.dia_chi !== cur.dia_chi) ch.push('Địa chỉ');
      if (v.cty_bank_bin !== cur.cty_bank_bin || v.cty_account_no !== cur.cty_account_no || v.cty_account_name !== cur.cty_account_name) ch.push('Tài khoản công ty');
      v.xem_lich_su = cur.xem_lich_su || [];
      if (ch.length) addLog(d, 'CAI-DAT', actor, 'Sửa cài đặt', ch.join('; '));
      return Object.assign({}, v);
    });
  }
  async function upsertCongTrinh(actor, ma, body) {
    const r = await rules();
    if (!isAdmin(actor)) throw forbidden('Chỉ kế toán sửa danh mục công trình');
    const newMa = String(body.ma !== undefined && body.ma !== null ? body.ma : (ma || '')).trim().toUpperCase();
    const ten = r.cleanName(body.ten);
    if (!/^[A-Z0-9][A-Z0-9._-]{1,30}$/.test(newMa)) throw bad('Mã công trình chỉ gồm chữ, số, dấu chấm, gạch');
    if (!ten) throw bad('Nhập tên công trình');
    const active = body.active === undefined ? true : !!body.active;
    return tx(async function (d) {
      if (ma) {
        const cur = d.cong_trinh.filter(function (c) { return c.ma === ma; })[0];
        if (!cur) throw notFound('Không tìm thấy mã công trình');
        if (newMa !== ma && d.cong_trinh.some(function (c) { return c.ma === newMa; })) throw bad('Mã công trình đã có');
        if (cur.ma !== newMa || cur.ten !== ten || cur.active !== active) addLog(d, 'DANH-MUC', actor, 'Sửa công trình ' + ma, (newMa !== ma ? 'Mã → ' + newMa + '; ' : '') + ten + (active ? '' : ' (ngưng dùng)'));
        cur.ma = newMa; cur.ten = ten; cur.active = active;
        if (newMa !== ma) { d.advances.forEach(function (a) { if (a.ma_ct === ma) a.ma_ct = newMa; }); d.settlements.forEach(function (s) { if (s.ma_ct === ma) s.ma_ct = newMa; }); }
      } else {
        if (ctExists(d, newMa)) throw bad('Mã công trình đã có (trùng danh mục hoặc mã đơn hàng Nhà máy)');
        d.cong_trinh.push({ ma: newMa, ten: ten, active: active });
        addLog(d, 'DANH-MUC', actor, 'Thêm công trình ' + newMa, ten);
      }
      return d.cong_trinh.slice().sort(function (a, b) { return byStr(a.ma, b.ma); });
    });
  }
  /* ---------- Lich su nguoi dung ---------- */
  function auditCat(l) {
    const a = l.action || '';
    if (/mã công trình/.test(a)) return 'ma';
    if (['CAI-DAT', 'DANH-MUC', 'TAI-KHOAN', 'QUYEN'].indexOf(l.doc_id) >= 0) return 'caidat';
    if (/^Trả lại/.test(a)) return 'tralai';
    if (/^Đã (chi|thu)/.test(a)) return 'chi';
    if (/^(Lập phiếu|Kết phiếu|Sửa và gửi|Cập nhật chi phí|Thêm ảnh|Xoá phiếu)/.test(a)) return 'lap';
    return 'duyet';
  }
  function vnDate(iso) { return new Date(new Date(iso).getTime() + 7 * 3600e3).toISOString().slice(0, 10); }
  function auditRows(user, q) {
    const d = db();
    if (!canAudit(user, d)) throw forbidden('Chỉ chủ nhà máy và người được cho phép xem lịch sử người dùng');
    const proj = {};
    d.advances.concat(d.settlements).forEach(function (x) { proj[x.id] = { proj: x.proj_text || '', ma: x.ma_ct || '', emp: x.emp_id }; });
    const from = /^\d{4}-\d\d-\d\d$/.test(q.from || '') ? q.from : '', to = /^\d{4}-\d\d-\d\d$/.test(q.to || '') ? q.to : '';
    const k = String(q.q || '').trim().toLowerCase();
    const rows = [];
    for (let i = d.logs.length - 1; i >= 0 && rows.length < 3000; i--) {
      const l = d.logs[i], day = vnDate(l.at), cat = auditCat(l), pj = proj[l.doc_id] || {};
      if (from && day < from) continue;
      if (to && day > to) continue;
      if (q.who && l.who_user_id !== q.who) continue;
      if (q.cat && cat !== q.cat) continue;
      const row = { id: l.id, at: l.at, who: l.who_user_id, who_name: l.who_name || nameOf(l.who_user_id), who_role: l.who_role, action: l.action, note: l.note || '', neg: !!l.is_negative,
        doc_id: kindOf(l.doc_id) ? l.doc_id : null, proj: pj.proj || '', ma_ct: pj.ma || '', emp_name: pj.emp ? nameOf(pj.emp) : '', cat: cat };
      if (k && (row.action + ' ' + row.note + ' ' + (row.doc_id || '') + ' ' + row.proj + ' ' + row.ma_ct + ' ' + row.who_name + ' ' + row.emp_name).toLowerCase().indexOf(k) < 0) continue;
      rows.push(row);
    }
    rows.sort(function (a, b) { return byStr(b.at, a.at) || (b.id - a.id); });
    const seen = {}, users = [];
    d.logs.forEach(function (l) { if (l.who_user_id && !seen[l.who_user_id]) { seen[l.who_user_id] = 1; users.push({ id: l.who_user_id, name: l.who_name || nameOf(l.who_user_id) }); } });
    users.sort(function (a, b) { return a.name.localeCompare(b.name); });
    return { rows: rows, users: users, more: rows.length >= 3000 };
  }
  async function auditXlsx(data, cfg, q) {
    const RN = { nv: 'Nhân viên', kt: 'Kế toán', gd: 'Giám Đốc', tq: 'Thủ quỹ', he_thong: 'Hệ thống' };
    const tm = function (iso) { const x = new Date(new Date(iso).getTime() + 7 * 3600e3).toISOString(); return x.slice(11, 16) + ' ' + x.slice(8, 10) + '/' + x.slice(5, 7) + '/' + x.slice(0, 4); };
    const rows = [[{ v: cfg.ten_cty, s: 1 }], [{ v: 'Lịch sử người dùng — Hoàn ứng' + (q.from || q.to ? ' (' + (q.from || '…') + ' đến ' + (q.to || '…') + ')' : ''), s: 6 }], [],
      ['Thời gian', 'Người', 'Vai', 'Thao tác', 'Ghi chú', 'Phiếu', 'Nhân viên của phiếu', 'Mã CT', 'Công trình'].map(function (l) { return { v: l, s: 2 }; })];
    data.rows.forEach(function (x) { rows.push([tm(x.at), x.who_name, RN[x.who_role] || x.who_role, x.action, x.note, x.doc_id || '', x.emp_name, x.ma_ct, x.proj]); });
    const styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font></fonts>' +
      '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE9EEF5"/></patternFill></fill></fills>' +
      '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color auto="1"/></bottom><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="7"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
    return zip([
      { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>' },
      { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
      { name: 'xl/workbook.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Lịch sử" sheetId="1" r:id="rId1"/></sheets></workbook>' },
      { name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
      { name: 'xl/styles.xml', data: styles },
      { name: 'xl/worksheets/sheet1.xml', data: sheetXml(rows, [18, 22, 12, 40, 36, 18, 22, 16, 40]) }
    ]);
  }
  async function setAuditViewers(user, ids) {
    if (!user.owner) throw forbidden('Chỉ chủ nhà máy chọn người xem lịch sử');
    const all = auth.huUsers().map(function (u) { return u.username; });
    const want = (Array.isArray(ids) ? ids : []).map(String).filter(function (x, i, a) { return all.indexOf(x) >= 0 && a.indexOf(x) === i; });
    return tx(async function (d) {
      const old = d.settings.xem_lich_su || [];
      d.settings.xem_lich_su = want;
      const add = want.filter(function (x) { return old.indexOf(x) < 0; }), rem = old.filter(function (x) { return want.indexOf(x) < 0; });
      if (add.length || rem.length) addLog(d, 'QUYEN', user, 'Sửa người xem lịch sử', (add.length ? 'Thêm: ' + add.map(nameOf).join(', ') : '') + (add.length && rem.length ? '; ' : '') + (rem.length ? 'Bỏ: ' + rem.map(nameOf).join(', ') : ''));
      return { xem_lich_su: want };
    });
  }

  async function suggestNextMa() {
    const r = await rules();
    const y = r.todayVN().slice(2, 4);
    const re = new RegExp('^CT' + y + '-(\\d+)$');
    let n = 0; db().cong_trinh.forEach(function (c) { const m = re.exec(c.ma); if (m) n = Math.max(n, parseInt(m[1], 10)); });
    return 'CT' + y + '-' + String(n + 1).padStart(3, '0');
  }

  /* ---------- Xuat Excel (tu viet, khong can thu vien) ---------- */
  const CRC = (function () { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c >>> 0; } return t; })();
  function crc32(buf) { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function zip(files) {
    const locals = [], cds = []; let off = 0;
    files.forEach(function (f) {
      const name = Buffer.from(f.name, 'utf8'), data = Buffer.from(f.data, 'utf8'), comp = zlib.deflateRawSync(data), crc = crc32(data);
      const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
      lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0x21, 12); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
      locals.push(lh, name, comp);
      const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
      ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0x21, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
      cds.push(ch, name);
      off += 30 + name.length + comp.length;
    });
    const cd = Buffer.concat(cds), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
    return Buffer.concat(locals.concat([cd, end]));
  }
  const xe = function (s) { return String(s === null || s === undefined ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ''); };
  const colName = function (i) { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
  // cell: {v, s: style index, f: formula}
  function sheetXml(rows, widths) {
    let x = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>';
    widths.forEach(function (w, i) { x += '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>'; });
    x += '</cols><sheetData>';
    rows.forEach(function (row, ri) {
      x += '<row r="' + (ri + 1) + '">';
      row.forEach(function (c, ci) {
        if (c === null || c === undefined || c === '') return;
        if (typeof c !== 'object') c = { v: c };
        const ref = colName(ci) + (ri + 1), st = c.s ? ' s="' + c.s + '"' : '';
        if (c.f) x += '<c r="' + ref + '"' + st + '><f>' + xe(c.f) + '</f><v>' + (Number(c.v) || 0) + '</v></c>';
        else if (typeof c.v === 'number') x += '<c r="' + ref + '"' + st + '><v>' + c.v + '</v></c>';
        else x += '<c r="' + ref + '"' + st + ' t="inlineStr"><is><t xml:space="preserve">' + xe(c.v) + '</t></is></c>';
      });
      x += '</row>';
    });
    return x + '</sheetData></worksheet>';
  }
  const XSTYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0&quot; đ&quot;"/></numFmts>' +
      '<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font></fonts>' +
      '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE9EEF5"/></patternFill></fill></fills>' +
      '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color auto="1"/></bottom><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="7"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>' +
      '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
      '<xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>' +
      '<xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
      '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  function xlsxOne(name, rows, widths) {
    const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', O = 'http://schemas.openxmlformats.org/', S = O + 'spreadsheetml/2006/main', D = O + 'officeDocument/2006/relationships', P = O + 'package/2006/', C = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
    return zip([
      { name: '[Content_Types].xml', data: X + '<Types xmlns="' + P + 'content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="' + C + 'sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="' + C + 'worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="' + C + 'styles+xml"/></Types>' },
      { name: '_rels/.rels', data: X + '<Relationships xmlns="' + P + 'relationships"><Relationship Id="rId1" Type="' + D + '/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
      { name: 'xl/workbook.xml', data: X + '<workbook xmlns="' + S + '" xmlns:r="' + D + '"><sheets><sheet name="' + xe(name) + '" sheetId="1" r:id="rId1"/></sheets></workbook>' },
      { name: 'xl/_rels/workbook.xml.rels', data: X + '<Relationships xmlns="' + P + 'relationships"><Relationship Id="rId1" Type="' + D + '/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="' + D + '/styles" Target="styles.xml"/></Relationships>' },
      { name: 'xl/styles.xml', data: XSTYLES }, { name: 'xl/worksheets/sheet1.xml', data: sheetXml(rows, widths) }]);
  }
  async function payrollXlsx(data, cfg) {
    const r = await rules();
    const ym = data.month.split('-'), y = ym[0], m = ym[1];
    const T = function (text) { return [{ v: cfg.ten_cty, s: 1 }, { v: text + ' tháng ' + m + '/' + y + ' (theo ngày về)', s: 6 }]; };
    // style: 1 dam, 2 tieu de cot, 3 tien, 4 dam+tien, 5 so le, 6 tieu de lon
    const H = function (labels) { return labels.map(function (l) { return { v: l, s: 2 }; }); };
    const s1 = [[T('Tổng hợp công trình đưa vào bảng lương')[0]], [T('Tổng hợp công trình đưa vào bảng lương')[1]], [], H(['Nhân viên', 'Số phiếu', 'Số ngày', 'Phụ cấp', 'Công cộng thêm (GĐ đã duyệt)', 'Chi trả lại', 'Tạm ứng chưa hoàn', 'Ghi chú'])];
    data.emps.forEach(function (e) { s1.push([e.name, e.n, e.days, { v: e.phucap, s: 3 }, { v: e.cong, s: 5 }, { v: e.chi, s: 3 }, { v: e.tam_ung_chua_hoan, s: 3 }, e.n - e.done ? (e.n - e.done) + ' phiếu chưa chi xong' : '']); });
    const last = 4 + data.emps.length, tot = function (col, k) { return { f: 'SUM(' + col + '5:' + col + Math.max(5, last) + ')', v: data.emps.reduce(function (s, e) { return s + (Number(e[k]) || 0); }, 0), s: 4 }; };
    if (data.emps.length) s1.push([{ v: 'Tổng cộng', s: 1 }, { f: 'SUM(B5:B' + last + ')', v: data.emps.reduce(function (s, e) { return s + e.n; }, 0), s: 1 }, { f: 'SUM(C5:C' + last + ')', v: data.total.days, s: 1 },
      tot('D', 'phucap'), { f: 'SUM(E5:E' + last + ')', v: data.total.cong, s: 5 }, tot('F', 'chi'), tot('G', 'tam_ung_chua_hoan')]);
    const s2 = [[T('x')[0]], [{ v: 'Chi phí đi công trình theo mã công trình tháng ' + m + '/' + y + ' (theo ngày về)', s: 6 }], [], H(['Mã công trình', 'Tên công trình', 'Số phiếu', 'Phụ cấp', 'Chi trả lại', 'Tổng phân bổ'])];
    data.cong_trinh.forEach(function (t) { s2.push([t.ma || 'Chưa gắn mã', t.ten, t.n, { v: t.phucap, s: 3 }, { v: t.chi, s: 3 }, { v: t.tong, s: 3 }]); });
    const s3 = [[T('x')[0]], [{ v: 'Chi tiết phiếu hoàn ứng tháng ' + m + '/' + y + ' (theo ngày về)', s: 6 }], [], H(['Mã phiếu', 'Nhân viên', 'Mã CT', 'Công trình', 'Ngày đi', 'Ngày về', 'Số ngày', 'Loại', 'Phụ cấp', 'Công', 'Chi trả lại', 'Trạng thái'])];
    data.tickets.forEach(function (t) { s3.push([t.id, t.emp_name, t.ma_ct || '', t.proj_text, r.fmtD(t.ngay_di), r.fmtD(t.ngay_ve), t.days, (r.RATE[t.loai] || {}).t, { v: t.phucap, s: 3 }, { v: t.cong, s: 5 }, { v: t.chi, s: 3 }, (r.STATUS[t.status] || {}).label]); });
    const styles = XSTYLES;
    const names = ['Tổng hợp lương', 'Theo mã công trình', 'Chi tiết phiếu'];
    const files = [
      { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' + names.map(function (n, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join('') + '</Types>' },
      { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
      { name: 'xl/workbook.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' + names.map(function (n, i) { return '<sheet name="' + xe(n) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') + '</sheets></workbook>' },
      { name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + names.map(function (n, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') + '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
      { name: 'xl/styles.xml', data: styles },
      { name: 'xl/worksheets/sheet1.xml', data: sheetXml(s1, [26, 10, 10, 16, 16, 16, 18, 24]) },
      { name: 'xl/worksheets/sheet2.xml', data: sheetXml(s2, [14, 46, 10, 16, 16, 18]) },
      { name: 'xl/worksheets/sheet3.xml', data: sheetXml(s3, [18, 22, 11, 40, 11, 11, 8, 24, 14, 8, 14, 22]) }
    ];
    return zip(files);
  }

  /* ---------- Tai nguyen tinh cua giao dien ---------- */
  let PAGE = null;
  function pageHtml() {
    if (!PAGE || process.env.HU_NO_CACHE) { try { PAGE = fs.readFileSync(path.join(__dirname, 'hoanung.html')); } catch (e) { PAGE = null; } }
    return PAGE;
  }

  /* ---------- Dinh tuyen /api/hu/* ---------- */
  function readJson(req, limit) {
    return new Promise(function (resolve, reject) {
      const chunks = []; let n = 0;
      req.on('data', function (c) { n += c.length; if (n > limit) { reject(bad('Dữ liệu gửi lên quá lớn')); req.destroy(); return; } chunks.push(c); });
      req.on('end', function () { try { const s = Buffer.concat(chunks).toString('utf8'); resolve(s.trim() ? JSON.parse(s) : {}); } catch (e) { reject(bad('Dữ liệu gửi lên không hợp lệ')); } });
      req.on('error', reject);
    });
  }
  async function route(req, res, u, p, method, user) {
    const r = await rules();
    const send = function (st, obj) { return ctx.sendJson(res, st, obj); };
    const body = async function () { return readJson(req, 1 << 20); };
    let m;
    if (p === '/api/hu/bootstrap' && method === 'GET') {
      const d = db();
      const bank = bankOf(d, user.id);
      return send(200, { me: Object.assign({}, user, { bank: bank }), settings: Object.assign({}, d.settings), cong_trinh: d.cong_trinh.slice().sort(function (a, b) { return byStr(a.ma, b.ma); }).concat(allCt(d).slice(d.cong_trinh.length)),
        users: listUsers(user), pending: pendingCount(user), drafts: myDrafts(user), mine_tc: mineReturned(user),
        open: openAdvances(d, user.id), banks: r.BANKS, luong_viec: luongCount(user), today: r.todayVN(), audit: canAudit(user, d) });
    }
    if (p === '/api/hu/me/bank' && method === 'PUT') { await setBank(user, user.id, await body()); return send(200, { ok: true }); }
    if (p === '/api/hu/docs' && method === 'GET') return send(200, await listDocs(user, ({ pending: 'pending', mine: 'mine' })[u.searchParams.get('scope')] || 'all'));
    if ((m = p.match(/^\/api\/hu\/docs\/([^/]+)$/)) && method === 'GET') return send(200, await getDoc(user, decodeURIComponent(m[1])));
    if ((m = p.match(/^\/api\/hu\/docs\/([^/]+)\/reject$/)) && method === 'POST') return send(200, await rejectDoc(user, decodeURIComponent(m[1]), await body()));
    if ((m = p.match(/^\/api\/hu\/docs\/([^/]+)\/pay$/)) && method === 'POST') return send(200, await payDoc(user, decodeURIComponent(m[1])));
    if ((m = p.match(/^\/api\/hu\/docs\/([^/]+)\/ma$/)) && method === 'PUT') return send(200, await setMaCongTrinh(user, decodeURIComponent(m[1]), (await body()).ma_ct));
    if ((m = p.match(/^\/api\/hu\/docs\/([^/]+)\/phan-hoi$/)) && method === 'POST') return send(200, await sendFeedback(user, decodeURIComponent(m[1]), await body()));
    if ((m = p.match(/^\/api\/hu\/docs\/([^/]+)\/seen$/)) && method === 'POST') return send(200, await markSeen(user, decodeURIComponent(m[1])));
    if (p === '/api/hu/reset-phieu' && method === 'POST') return send(200, await resetDocs(user, await body()));
    if (p === '/api/hu/advances' && method === 'POST') return send(201, { id: await createAdvance(user, await body()) });
    if ((m = p.match(/^\/api\/hu\/advances\/([^/]+)$/)) && method === 'PUT') return send(200, { id: await resubmitAdvance(user, decodeURIComponent(m[1]), await body()) });
    if ((m = p.match(/^\/api\/hu\/advances\/([^/]+)\/approve$/)) && method === 'POST') return send(200, await approveAdvance(user, decodeURIComponent(m[1]), await body()));
    if (p === '/api/hu/settlements' && method === 'POST') return send(201, await saveSettlement(user, null, await body()));
    if ((m = p.match(/^\/api\/hu\/settlements\/([^/]+)$/))) {
      const id = decodeURIComponent(m[1]);
      if (method === 'PUT') return send(200, await saveSettlement(user, id, await body()));
      if (method === 'DELETE') { await deleteDraft(user, id); return send(200, { ok: true }); }
    }
    if ((m = p.match(/^\/api\/hu\/settlements\/([^/]+)\/review$/)) && method === 'PATCH') return send(200, await reviewSettlement(user, decodeURIComponent(m[1]), await body()));
    if ((m = p.match(/^\/api\/hu\/settlements\/([^/]+)\/approve$/)) && method === 'POST') return send(200, await approveSettlement(user, decodeURIComponent(m[1]), await body()));
    if ((m = p.match(/^\/api\/hu\/settlements\/([^/]+)\/photos$/)) && method === 'POST') {
      const b = await readJson(req, 14 << 20), list = [];
      (Array.isArray(b.photos) ? b.photos : []).slice(0, 10).forEach(function (it) {
        const mm = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(it.data || ''));
        const buf = mm ? Buffer.from(mm[1], 'base64') : null;
        if (!buf || buf.length < 100 || buf[0] !== 0xFF || buf[1] !== 0xD8) throw bad('Tệp "' + String(it.name || '').slice(0, 60) + '" không phải ảnh');
        if (buf.length > 4 << 20) throw bad('Ảnh quá lớn');
        const t = Number(it.taken_at);
        list.push({ buf: buf, name: String(it.name || '').slice(0, 120), taken_at: Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : null });
      });
      if (!list.length) throw bad('Chưa chọn ảnh');
      return send(201, { ids: await addPhotos(user, decodeURIComponent(m[1]), list) });
    }
    if ((m = p.match(/^\/api\/hu\/photos\/(\d+)$/))) {
      const pid = Number(m[1]);
      if (method === 'GET') {
        const f = await photoForView(user, pid), fp = photoPath(f.p.url);
        let buf; try { buf = fs.readFileSync(fp); } catch (e) { throw notFound('Ảnh đã mất'); }
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400', 'Content-Length': buf.length });
        return res.end(buf);
      }
      if (method === 'DELETE') { await deletePhoto(user, pid); return send(200, { ok: true }); }
    }
    if (p === '/api/hu/payroll' && method === 'GET') return send(200, await payroll(user, String(u.searchParams.get('month') || r.todayVN().slice(0, 7))));
    if (p === '/api/hu/payroll.xlsx' && method === 'GET') {
      const month = String(u.searchParams.get('month') || r.todayVN().slice(0, 7));
      const buf = await payrollXlsx(await payroll(user, month), db().settings);
      res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="tong-hop-luong-' + month + '.xlsx"', 'Content-Length': buf.length });
      return res.end(buf);
    }
    if (p === '/api/hu/luong' && method === 'GET') return send(200, await luongView(user, u.searchParams.get('thang')));
    if (p === '/api/hu/luong' && method === 'POST') return send(201, await luongLap(user, null, await body()));
    if (p === '/api/hu/luong/muc' && method === 'PUT') return send(200, await luongMuc(user, await body()));
    if (p === '/api/hu/luong/so' && method === 'POST') return send(200, await luongKhoa(user, await body()));
    if (p === '/api/hu/luong.xlsx' && method === 'GET') {
      if (user.role === 'nv') throw forbidden();
      const v = await luongView(user, u.searchParams.get('thang')), buf = await luongXlsx(v, db().settings);
      res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="tam-ung-luong-' + v.thang + '.xlsx"', 'Content-Length': buf.length });
      return res.end(buf);
    }
    if ((m = p.match(/^\/api\/hu\/luong\/([^/]+)$/)) && method === 'PUT') return send(200, await luongLap(user, decodeURIComponent(m[1]), await body()));
    if ((m = p.match(/^\/api\/hu\/luong\/([^/]+)\/(duyet|tra-lai)$/)) && method === 'POST') return send(200, await luongXet(user, decodeURIComponent(m[1]), m[2], await body()));
    if (p === '/api/hu/settings' && method === 'PUT') return send(200, await updateSettings(user, await body()));
    if (p === '/api/hu/cong-trinh' && method === 'POST') return send(201, await upsertCongTrinh(user, null, await body()));
    if (p === '/api/hu/cong-trinh/next' && method === 'GET') { if (!isAdmin(user)) throw forbidden(); return send(200, { ma: await suggestNextMa() }); }
    if ((m = p.match(/^\/api\/hu\/cong-trinh\/([^/]+)$/)) && method === 'PUT') return send(200, await upsertCongTrinh(user, decodeURIComponent(m[1]), await body()));
    if (p === '/api/hu/users' && method === 'GET') return send(200, listUsers(user));
    if ((p === '/api/hu/audit' || p === '/api/hu/audit.xlsx') && method === 'GET') {
      const q = { from: u.searchParams.get('from') || '', to: u.searchParams.get('to') || '', who: u.searchParams.get('who') || '', cat: u.searchParams.get('cat') || '', q: u.searchParams.get('q') || '' };
      const data = auditRows(user, q);
      if (p === '/api/hu/audit') return send(200, data);
      const buf = await auditXlsx(data, db().settings, q);
      res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="lich-su-nguoi-dung.xlsx"', 'Content-Length': buf.length });
      return res.end(buf);
    }
    if (p === '/api/hu/audit-viewers' && method === 'GET') { if (!user.owner) throw forbidden(); return send(200, { xem_lich_su: db().settings.xem_lich_su || [] }); }
    if (p === '/api/hu/audit-viewers' && method === 'PUT') return send(200, await setAuditViewers(user, (await body()).ids));
    if ((m = p.match(/^\/api\/hu\/users\/([^/]+)$/)) && method === 'PUT') { await updateUser(user, decodeURIComponent(m[1]), await body()); return send(200, { ok: true }); }
    throw HttpError(404, 'Không có API này');
  }

  // Tra true neu da xu ly yeu cau
  async function handle(req, res, u, p, method) {
    if (p === '/hoanung' || p === '/hoanung/') {
      const h = pageHtml();
      if (!h) { ctx.sendBytes(res, 404, 'text/plain; charset=utf-8', Buffer.from('Chưa có giao diện Hoàn ứng')); return true; }
      ctx.sendBytes(res, 200, 'text/html; charset=utf-8', h); return true;
    }
    if (p === '/hoanung/manifest.webmanifest') {
      ctx.sendBytes(res, 200, 'application/manifest+json; charset=utf-8', Buffer.from(JSON.stringify({ name: 'Hoàn ứng công trình · Phương Quân', short_name: 'Hoàn ứng', lang: 'vi', start_url: '/hoanung/', scope: '/hoanung/', display: 'standalone', background_color: '#F2F2F7', theme_color: '#0A6ED1', icons: [{ src: '/favicon.ico', sizes: '64x64', type: 'image/png' }] })));
      return true;
    }
    if (p.indexOf('/api/hu/') !== 0) return false;
    try {
      if (!auth.authOn()) throw HttpError(401, 'Cần đăng nhập');
      const user = meOf(req);
      if (!user) {
        const s = auth.sessionOf(req);
        throw s ? forbidden('Tài khoản của bạn chưa được cấp quyền dùng Hoàn ứng. Nhờ anh Quốc xếp vai trò.') : HttpError(401, 'Phiên đăng nhập đã hết, vui lòng đăng nhập lại');
      }
      await route(req, res, u, p, method, user);
    } catch (e) {
      const st = e.status || 500;
      if (st >= 500) console.log('hoanung loi: ' + (e && e.stack || e));
      ctx.sendJson(res, st, Object.assign({ error: st >= 500 ? 'Lỗi máy chủ, thử lại sau' : e.message }, e.extra || {}));
    }
    return true;
  }
  return { handle: handle, invalidate: invalidate };
};
