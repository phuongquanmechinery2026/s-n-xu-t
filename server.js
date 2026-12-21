#!/usr/bin/env node
/* ================================================================
   server.js — MAY CHU WEB cho "Nha May San Xuat Phuong Quan"
   ----------------------------------------------------------------
   Chay tren Render (Linux, khong PowerShell). Cung dung 1 API y het
   server.ps1 (ban chay tren may Windows) nen claude-shim.js va
   app.html giu nguyen, khong sua 1 dong nao.
   (File nay chi dung ky tu ASCII trong code de an toan moi moi truong.)
   ================================================================ */
'use strict';
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

// Sheet Dien cong khai (khong can dang nhap) - Render tu tai truc tiep tu
// Google, khoi phai dua file .xlsx 48MB vao git. Sheet Co khi la rieng tu,
// KHONG the tai kieu nay (van phai tha file thu cong nhu truoc).
const ELECTRIC_SHEET_ID = '1wANQ2lRELrHSlTb5QcwQVOXEeqTZgCogv0iW6ptpCok';
function fetchToFile(url, destPath, redirectsLeft) {
  redirectsLeft = redirectsLeft == null ? 5 : redirectsLeft;
  return new Promise(function (resolve, reject) {
    https.get(url, function (res) {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
        res.resume();
        return resolve(fetchToFile(res.headers.location, destPath, redirectsLeft - 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode + ' tu Google'));
      }
      const tmp = destPath + '.downloading';
      const out = fs.createWriteStream(tmp);
      let bytes = 0;
      res.on('data', function (c) { bytes += c.length; });
      res.pipe(out);
      out.on('finish', function () {
        out.close(function () {
          try { fs.renameSync(tmp, destPath); } catch (e) { return reject(e); }
          resolve(bytes);
        });
      });
      out.on('error', reject);
      res.on('error', reject);
    }).on('error', reject);
  });
}

const PORT = process.env.PORT || 8756;
const ROOT = __dirname;
// Mac dinh luu ngay canh code (mat khi Render deploy lai / doi host —
// dung nut "Tai sao luu" thuong xuyen). Neu co gan Persistent Disk tra
// phi, dat bien moi truong DATA_DIR=/data de du lieu khong bao gio mat.
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(BACKUP_DIR, { recursive: true });

function tryRead(p, enc) { try { return fs.readFileSync(p, enc); } catch (e) { return null; } }

const APP_HTML_RAW = fs.readFileSync(path.join(ROOT, 'app.html'), 'utf8');
const APP_HTML = Buffer.from(
  APP_HTML_RAW.indexOf('</body></html>') >= 0
    ? APP_HTML_RAW.replace('</body></html>', '<script src="/backup-widget.js" defer></script>\n</body></html>')
    : APP_HTML_RAW + '<script src="/backup-widget.js" defer></script>',
  'utf8'
);
const SHIM_JS = fs.readFileSync(path.join(ROOT, 'claude-shim.js'));
const BACKUP_JS = tryRead(path.join(ROOT, 'backup-widget.js'));
const ICON_PNG = tryRead(path.join(ROOT, 'icon.png'));
const TOUCH_PNG = tryRead(path.join(ROOT, 'apple-touch-icon.png'));
const ICON_ICO = tryRead(path.join(ROOT, 'icon.ico'));

let revs = {};
function getRev(name) { if (!(name in revs)) revs[name] = 1; return revs[name]; }
function bumpRev(name) { revs[name] = getRev(name) + 1; }

function collPath(name) { return path.join(DATA_DIR, name + '.json'); }
function loadColl(name) {
  const f = collPath(name);
  const txt = tryRead(f, 'utf8');
  if (txt && txt.trim()) { try { return JSON.parse(txt); } catch (e) {} }
  return {};
}
function saveColl(name, obj) {
  const f = collPath(name);
  const txt = JSON.stringify(obj);
  fs.writeFileSync(f + '.tmp', txt, 'utf8');
  if (fs.existsSync(f)) { try { fs.copyFileSync(f, f + '.bak'); } catch (e) {} }
  fs.renameSync(f + '.tmp', f);
  try {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 13);
    fs.writeFileSync(path.join(BACKUP_DIR, name + '-' + stamp + '.json'), txt, 'utf8');
    const keep = /^(electric|cokhi|vtimg)/.test(name) ? 4 : 30;
    const files = fs.readdirSync(BACKUP_DIR)
      .filter(function (f2) { return f2.indexOf(name + '-') === 0 && f2.endsWith('.json'); })
      .map(function (f2) { return { f: f2, t: fs.statSync(path.join(BACKUP_DIR, f2)).mtimeMs }; })
      .sort(function (a, b) { return b.t - a.t; });
    files.slice(keep).forEach(function (x) { try { fs.unlinkSync(path.join(BACKUP_DIR, x.f)); } catch (e) {} });
  } catch (e) {}
  bumpRev(name);
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function sendBytes(res, status, type, bytes) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(bytes);
}
function sendText(res, status, s) { sendBytes(res, status, 'text/plain; charset=utf-8', s); }

function readBody(req) {
  return new Promise(function (resolve, reject) {
    const chunks = [];
    req.on('data', function (c) { chunks.push(c); });
    req.on('end', function () { resolve(Buffer.concat(chunks).toString('utf8')); });
    req.on('error', reject);
  });
}

// Zalo Bot: nhan yeu cau xuat hang tu nhom vat tu (xem zalo.js)
// Dang ky / dang nhap / lich su chinh sua (xem auth.js). Chua co tai khoan chu thi moi thu mo nhu cu.
const auth = require('./auth.js')({ loadColl: loadColl, saveColl: saveColl, readBody: readBody, sendJson: sendJson, sendBytes: sendBytes, DATA_DIR: DATA_DIR });
const hoanung = require('./hoanung.js')({ loadColl: loadColl, saveColl: saveColl, sendJson: sendJson, sendBytes: sendBytes, DATA_DIR: DATA_DIR }, auth);
const zalo = require('./zalo.js')({ loadColl: loadColl, saveColl: saveColl, readBody: readBody, sendJson: sendJson, sendBytes: sendBytes, DATA_DIR: DATA_DIR, sessionOf: auth.sessionOf, authOn: auth.authOn });
// File PDF gốc của đơn (hợp đồng / đơn hàng / bản vẽ): lưu trên đĩa dữ liệu, mở xem lại bất cứ lúc nào.
// data/order_files/<mã đơn>/index.json + <id>.pdf. Trùng nội dung (cùng sha1) thì không lưu lại.
async function handleOfile(req, res, u, rawOid, fid, method, viaExt) {
  const oid = String(rawOid || '');
  const safe = oid.replace(/[^A-Za-z0-9_\-.]/g, '_').slice(0, 80);
  if (!safe) return sendJson(res, 400, { error: 'thiếu mã đơn' });
  const dir = path.join(DATA_DIR, 'order_files', safe), idxF = path.join(dir, 'index.json');
  const loadIdx = function () { try { return JSON.parse(fs.readFileSync(idxF, 'utf8')); } catch (e) { return []; } };
  if (!fid && method === 'GET') return sendJson(res, 200, { files: loadIdx() });
  if (!fid && method === 'PUT') {
    const O = loadColl('orders'), ord = O[oid];
    if (!ord) return sendJson(res, 404, { error: 'Chưa có đơn ' + oid + ' trên máy chủ' });
    const adj = String(u.searchParams.get('kind') || '') === 'dieuchinh' && auth.canAdjust(req);
    if (!viaExt && !adj && auth.authOn()) { const dn = auth.canWrite(req, 'orders', oid, ord, ord, 'PUT'); if (dn) return sendJson(res, 403, { error: dn, perm: true }); }
    const chunks = []; let size = 0, tooBig = false;
    await new Promise(function (resolve, reject) {
      req.on('data', function (c) { size += c.length; if (size > 80 * 1024 * 1024) { tooBig = true; return; } chunks.push(c); });
      req.on('end', resolve); req.on('error', reject);
    });
    if (tooBig) return sendJson(res, 413, { error: 'File quá 80 MB' });
    const buf = Buffer.concat(chunks);
    const isX = String(u.searchParams.get('kind') || '') === 'vattu' && buf.slice(0, 2).toString('latin1') === 'PK';
    if (buf.length < 100 || (!isX && buf.slice(0, 4).toString('latin1') !== '%PDF')) return sendJson(res, 400, { error: 'Không phải file PDF' });
    const name = String(u.searchParams.get('name') || 'file.pdf').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 160);
    const kind = String(u.searchParams.get('kind') || 'khac').replace(/[^a-z_]/g, '').slice(0, 20) || 'khac';
    const hash = require('crypto').createHash('sha1').update(buf).digest('hex').slice(0, 16);
    const idx = loadIdx(), dup = idx.filter(function (f) { return f.hash === hash; })[0];
    if (dup) return sendJson(res, 200, { ok: true, dup: true, file: dup, files: idx });
    fs.mkdirSync(dir, { recursive: true });
    const id = Date.now().toString(36) + '-' + hash + (isX ? '.xlsx' : '.pdf');
    fs.writeFileSync(path.join(dir, id), buf);
    const who = (req.nmsxUser && (req.nmsxUser.name || req.nmsxUser.username)) || '';
    const rec = { id: id, name: name, kind: kind, size: buf.length, at: Date.now(), by: who, hash: hash };
    const itemQ = String(u.searchParams.get('item') || '').slice(0, 200); if (itemQ) rec.item = itemQ;
    idx.push(rec); fs.writeFileSync(idxF, JSON.stringify(idx));
    return sendJson(res, 200, { ok: true, file: rec, files: idx });
  }
  if (fid && method === 'GET') {
    const rec = loadIdx().filter(function (f) { return f.id === fid; })[0];
    if (!rec) return sendJson(res, 404, { error: 'Không có file' });
    const b = fs.readFileSync(path.join(dir, rec.id));
    const isXl = /\.xlsx$/i.test(rec.id);
    res.writeHead(200, { 'Content-Type': isXl ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf', 'Content-Length': b.length, 'Content-Disposition': (isXl ? 'attachment' : 'inline') + "; filename*=UTF-8''" + encodeURIComponent(rec.name), 'Cache-Control': 'private, max-age=3600' });
    return res.end(b);
  }
  if (fid && method === 'POST') {
    // 15a: doi loai file / gan hang muc (?kind=...&item=...)
    const O = loadColl('orders'), ord = O[oid];
    if (!ord) return sendJson(res, 404, { error: 'Chưa có đơn ' + oid + ' trên máy chủ' });
    const kq = u.searchParams.has('kind') ? String(u.searchParams.get('kind') || '').replace(/[^a-z_]/g, '').slice(0, 20) : '';
    const adj = kq === 'dieuchinh' && auth.canAdjust(req);
    if (!viaExt && !adj && auth.authOn()) { const dn = auth.canWrite(req, 'orders', oid, ord, ord, 'PUT'); if (dn) return sendJson(res, 403, { error: dn, perm: true }); }
    const idx = loadIdx(), rec = idx.filter(function (f) { return f.id === fid; })[0];
    if (!rec) return sendJson(res, 404, { error: 'Không có file' });
    if (kq) rec.kind = kq;
    if (u.searchParams.has('item')) { const iq = String(u.searchParams.get('item') || '').slice(0, 200); if (iq) rec.item = iq; else delete rec.item; }
    fs.writeFileSync(idxF, JSON.stringify(idx));
    return sendJson(res, 200, { ok: true, file: rec, files: idx });
  }
  if (fid && method === 'DELETE') {
    if (!viaExt && auth.authOn() && !(req.nmsxUser && req.nmsxUser.role === 'owner')) return sendJson(res, 403, { error: 'Chỉ chủ nhà máy được xoá file' });
    const idx = loadIdx(), rec = idx.filter(function (f) { return f.id === fid; })[0];
    if (!rec) return sendJson(res, 404, { error: 'Không có file' });
    try { fs.unlinkSync(path.join(dir, rec.id)); } catch (e) {}
    const left = idx.filter(function (f) { return f.id !== fid; }); fs.writeFileSync(idxF, JSON.stringify(left));
    return sendJson(res, 200, { ok: true, files: left });
  }
  return sendJson(res, 405, { error: 'method' });
}

// Ho so cong trinh: DU TOAN lai lo va BAN VE HOAN CONG theo tung don (BUILD 2026-12-01a).
// data/order_docs/index.json = { <id don>: { files:[...], dtSkip, hcSkip } } ; file nam trong data/order_docs/<id don>/
// Ai xem / nap duoc do auth.canHoso quyet dinh; nguoi khac chi biet "da co / chua co".
// Danh dau "Da co" (dtHave/hcHave) hoac "Bo" (dtSkip/hcSkip) khong can file: chi auth.canMark (ke toan, quan ly).
const HOSO_TYPES = { pdf: 'application/pdf', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xls: 'application/vnd.ms-excel',
  xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword',
  dwg: 'application/octet-stream', dxf: 'application/octet-stream', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', zip: 'application/zip', rar: 'application/octet-stream', '7z': 'application/octet-stream' };
async function handleHoso(req, res, u, oid, fid, method, viaExt) {
  const root = path.join(DATA_DIR, 'order_docs'), idxF = path.join(root, 'index.json');
  // File chua co -> rong. File co ma doc loi -> bao loi (khong duoc coi la rong roi ghi de mat het).
  const loadIdx = function () { let t; try { t = fs.readFileSync(idxF, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } return JSON.parse(t); };
  const saveIdx = function (x) {
    fs.mkdirSync(root, { recursive: true }); const txt = JSON.stringify(x);
    fs.writeFileSync(idxF + '.tmp', txt); fs.renameSync(idxF + '.tmp', idxF);
    try { fs.writeFileSync(path.join(BACKUP_DIR, 'hoso-' + new Date().toISOString().slice(0, 10) + '.json'), txt); } catch (e) {}
  };
  const okKind = function (k) { return k === 'dutoan' || k === 'hoancong' || k === 'td_lt' || k === 'td_hmi' || k === 'td_bv'; };
  // 07g: file cua hang muc Dien (muc 4 lap trinh, muc 5 HMI): moi tai khoan da xep vai deu nop / xem duoc
  const can = function (kind, ord) { if (viaExt) return true; if (kind === 'td_lt' || kind === 'td_hmi' || kind === 'td_bv') return auth.canAdjust(req); return auth.canHoso(req, kind, ord); };
  const nk = function (files, k) { return files.filter(function (f) { return f.kind === k; }).length; };
  const view = function (id, ord) {
    const e = loadIdx()[id] || {}, files = e.files || [];
    return { files: files.filter(function (f) { return can(f.kind, ord); }), tl: nk(files, 'td_lt'), th: nk(files, 'td_hmi'), tb: nk(files, 'td_bv'), dt: files.filter(function (f) { return f.kind === 'dutoan'; }).length, hc: files.filter(function (f) { return f.kind === 'hoancong'; }).length,
      dtSkip: !!e.dtSkip, hcSkip: !!e.hcSkip, dtHave: !!e.dtHave, hcHave: !!e.hcHave, dtMarkBy: e.dtMarkBy || '', hcMarkBy: e.hcMarkBy || '',
      canDt: can('dutoan', ord), canHc: can('hoancong', ord), canMark: viaExt || auth.canMark(req) };
  };
  if (!oid) {
    if (method !== 'GET') return sendJson(res, 405, { error: 'method' });
    const x = loadIdx(), items = {};
    Object.keys(x).forEach(function (id) {
      const files = x[id].files || [];
      items[id] = { tl: nk(files, 'td_lt'), th: nk(files, 'td_hmi'), tb: nk(files, 'td_bv'), dt: files.filter(function (f) { return f.kind === 'dutoan'; }).length, hc: files.filter(function (f) { return f.kind === 'hoancong'; }).length, dtSkip: !!x[id].dtSkip, hcSkip: !!x[id].hcSkip, dtHave: !!x[id].dtHave, hcHave: !!x[id].hcHave };
    });
    return sendJson(res, 200, { ok: true, items: items });
  }
  const ord = loadColl('orders')[oid];
  if (!ord) return sendJson(res, 404, { error: 'Chưa có đơn ' + oid + ' trên máy chủ' });
  const safe = String(oid).replace(/[^A-Za-z0-9_\-.]/g, '_').replace(/^\.+/, '_').slice(0, 80);
  const dir = path.join(root, safe);
  const who = (req.nmsxUser && (req.nmsxUser.name || req.nmsxUser.username)) || '';
  const addRec = function (rec) {
    const x = loadIdx(), e = x[oid] || (x[oid] = { files: [] });
    e.files = e.files || [];
    const dup = e.files.filter(function (f) { return f.kind === rec.kind && (rec.hash ? f.hash === rec.hash : f.url === rec.url); })[0];
    if (!dup) { e.files.push(rec); saveIdx(x); }
    return !!dup;
  };
  const denied = function () { return sendJson(res, 403, { error: 'Bạn không có quyền mục này của đơn. Nhờ anh Quốc cấp quyền.', perm: true }); };
  if (!fid && method === 'GET') return sendJson(res, 200, Object.assign({ ok: true }, view(oid, ord)));
  if (!fid && method === 'PUT') {
    const kind = String(u.searchParams.get('kind') || '');
    if (!okKind(kind)) return sendJson(res, 400, { error: 'thiếu loại hồ sơ' });
    if (!can(kind, ord)) return denied();
    const name = String(u.searchParams.get('name') || 'file').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(-160);
    const ext = (name.split('.').pop() || '').toLowerCase();
    if (!HOSO_TYPES.hasOwnProperty(ext)) return sendJson(res, 400, { error: 'Loại file không hỗ trợ (dùng PDF, Excel, Word, DWG/DXF, ảnh, ZIP/RAR).' });
    const chunks = []; let size = 0, tooBig = false;
    await new Promise(function (resolve, reject) {
      req.on('data', function (c) { size += c.length; if (size > 80 * 1024 * 1024) { tooBig = true; return; } chunks.push(c); });
      req.on('end', resolve); req.on('error', reject);
    });
    if (tooBig) return sendJson(res, 413, { error: 'File quá 80 MB' });
    const buf = Buffer.concat(chunks);
    if (!buf.length) return sendJson(res, 400, { error: 'File rỗng' });
    const hash = require('crypto').createHash('sha1').update(buf).digest('hex').slice(0, 16);
    const id = Date.now().toString(36) + '-' + hash + '.' + ext;
    fs.mkdirSync(dir, { recursive: true });
    const had = (((loadIdx()[oid] || {}).files) || []).some(function (f) { return f.kind === kind && f.hash === hash; });
    if (!had) fs.writeFileSync(path.join(dir, id), buf);
    const dup = addRec({ id: id, kind: kind, name: name, size: buf.length, at: Date.now(), by: who, hash: hash });
    return sendJson(res, 200, Object.assign({ ok: true, dup: dup }, view(oid, ord)));
  }
  if (!fid && method === 'POST') {
    let b = {}; try { b = JSON.parse((await readBody(req)) || '{}'); } catch (e) {}
    if (!okKind(b.kind)) return sendJson(res, 400, { error: 'thiếu loại hồ sơ' });
    if (typeof b.mark === 'string') {
      if (!viaExt && !(auth.canMark(req) && can(b.kind, ord))) return sendJson(res, 403, { error: 'Chỉ kế toán (dự toán) và quản lý được bấm "Đã có" / "Bỏ".', perm: true });
      if (['have', 'skip', ''].indexOf(b.mark) < 0) return sendJson(res, 400, { error: 'mark không hợp lệ' });
      const x = loadIdx(), e = x[oid] || (x[oid] = { files: [] }), p = b.kind === 'dutoan' ? 'dt' : 'hc';
      e[p + 'Have'] = b.mark === 'have'; e[p + 'Skip'] = b.mark === 'skip';
      e[p + 'MarkBy'] = b.mark ? who : ''; e[p + 'MarkAt'] = b.mark ? Date.now() : 0; saveIdx(x);
      return sendJson(res, 200, Object.assign({ ok: true }, view(oid, ord)));
    }
    if (!can(b.kind, ord)) return denied();
    const url = String(b.url || '').trim();
    if (!/^https?:\/\/[^\s]+$/i.test(url) || url.length > 1000) return sendJson(res, 400, { error: 'Link phải bắt đầu bằng http:// hoặc https://' });
    const dup = addRec({ id: Date.now().toString(36) + '-link' + Math.floor(Math.random() * 1e6), kind: b.kind, name: String(b.name || url).slice(0, 160), url: url, size: 0, at: Date.now(), by: who });
    return sendJson(res, 200, Object.assign({ ok: true, dup: dup }, view(oid, ord)));
  }
  if (fid) {
    const rec = (((loadIdx()[oid] || {}).files) || []).filter(function (f) { return f.id === fid; })[0];
    if (!rec) return sendJson(res, 404, { error: 'Không có file' });
    if (method === 'GET') {
      if (!can(rec.kind, ord)) return denied();
      if (rec.url) return sendJson(res, 200, { url: rec.url });
      const ext = rec.id.split('.').pop(), b = fs.readFileSync(path.join(dir, rec.id));
      const inline = ext === 'pdf' || ext === 'png' || ext === 'jpg' || ext === 'jpeg';
      res.writeHead(200, { 'Content-Type': HOSO_TYPES[ext] || 'application/octet-stream', 'Content-Length': b.length, 'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': (inline ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(rec.name), 'Cache-Control': 'private, no-store' });
      return res.end(b);
    }
    if (method === 'DELETE') {
      if (!viaExt && auth.authOn() && !(req.nmsxUser && req.nmsxUser.role === 'owner')) return sendJson(res, 403, { error: 'Chỉ chủ nhà máy được xoá file' });
      const x = loadIdx(); x[oid].files = x[oid].files.filter(function (f) { return f.id !== fid; }); saveIdx(x);
      if (!rec.url && !x[oid].files.some(function (f) { return f.id === rec.id; })) { try { fs.unlinkSync(path.join(dir, rec.id)); } catch (e) {} }
      return sendJson(res, 200, Object.assign({ ok: true }, view(oid, ord)));
    }
  }
  return sendJson(res, 405, { error: 'method' });
}

// Dieu chinh don (BUILD 2026-12-01g): moi nguoi da duoc xep vai deu lam duoc, nhung chi duoc
// THEM hang muc, HUY hang muc (chuyen sang cancelledItems, khong xoa), khoi phuc, doi ngay giao. Luon ghi lich su.
async function handleAdjust(req, res, rawOid) {
  const oid = String(rawOid || '');
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'method' });
  if (!auth.canAdjust(req)) return sendJson(res, 403, { error: 'Tài khoản chờ xếp vai chưa được điều chỉnh đơn.', perm: true });
  let b = {}; try { b = JSON.parse((await readBody(req)) || '{}'); } catch (e) { return sendJson(res, 400, { error: 'dữ liệu lỗi' }); }
  const O = loadColl('orders'), o = O[oid];
  if (!o) return sendJson(res, 404, { error: 'Chưa có đơn ' + oid + ' trên máy chủ' });
  const before = JSON.parse(JSON.stringify(o));
  const key = function (s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); };
  const txt = function (s, n) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n); };
  const list = function (a) { return (Array.isArray(a) ? a : []).slice(0, 50).map(function (x) { return txt(x, 200); }).filter(Boolean); };
  const who = (req.nmsxUser && (req.nmsxUser.name || req.nmsxUser.username)) || '';
  const log = o.adjustLog || [], n = log.length + 1, at = Date.now();
  const today = new Date(at + 7 * 3600000).toISOString().slice(0, 10);
  o.items = o.items || []; o.cancelledItems = o.cancelledItems || [];
  const added = [], cancelled = [], restored = [];
  list(b.cancel).forEach(function (name) {
    const i = o.items.findIndex(function (it) { return it && txt(it.name, 200) === name; });
    if (i < 0) return;
    const it = o.items.splice(i, 1)[0];
    o.cancelledItems.push(Object.assign({}, it, { cancelledAt: at, cancelledBy: who, cancelledIn: n }));
    cancelled.push(name);
  });
  list(b.restore).forEach(function (name) {
    const i = o.cancelledItems.findIndex(function (it) { return it && txt(it.name, 200) === name; });
    if (i < 0) return;
    const it = Object.assign({}, o.cancelledItems.splice(i, 1)[0]);
    delete it.cancelledAt; delete it.cancelledBy; delete it.cancelledIn;
    o.items.push(it); restored.push(name);
  });
  list(b.add).forEach(function (name) {
    if (o.items.some(function (it) { return it && key(it.name) === key(name); })) return;
    o.items.push({ name: name, cluster: null, requirement: null, status: null, note: null, qc: null, team: null, assignee: null, bv: false, vt: false, adj: n });
    added.push(name);
  });
  let date = null;
  if (b.date) {
    const v = String(b.date);
    if (!/^20\d\d-\d\d-\d\d$/.test(v) || isNaN(Date.parse(v))) return sendJson(res, 400, { error: 'Ngày giao không hợp lệ' });
    const sn = (o.progressSnapshots || []).filter(function (s) { return s && s.deliveryDate; })[0];
    const s0 = o.sched || {}, cur = String(s0.ship || (sn && sn.deliveryDate) || '').slice(0, 10);
    if (v !== cur) {
      const rev = (s0.rev || 0) + 1, note = 'Điều chỉnh đơn lần ' + n;
      o.sched = { ship: v, at: today, by: who, orig: s0.orig || cur, rev: rev, log: (s0.log || []).concat([{ n: rev, at: today, by: who, prev: cur || null, ship: v, note: note }]).slice(-30) };
      date = { from: cur || null, to: v };
    }
  }
  const file = txt(b.file, 160);
  if (!added.length && !cancelled.length && !restored.length && !date && !file) return sendJson(res, 400, { error: 'Chưa có thay đổi nào để lưu' });
  log.push({ n: n, at: at, by: who, reason: txt(b.reason, 300), added: added, cancelled: cancelled, restored: restored, date: date, file: file });
  o.adjustLog = log;
  try { const f = path.join(DATA_DIR, 'order_files', oid.replace(/[^A-Za-z0-9_\-.]/g, '_').slice(0, 80), 'index.json'); const k = JSON.parse(fs.readFileSync(f, 'utf8')).length; if (k) o.pdfN = k; } catch (e) {}
  saveColl('orders', O);
  try { auth.record(req, 'orders', oid, before, o, 'PUT'); } catch (e) {}
  return sendJson(res, 200, { ok: true, order: o, added: added.length, cancelled: cancelled.length, restored: restored.length });
}

// Lam sach chu trong vat tu truoc khi luu: chu tieng Viet chuan NFC, bo xuong dong trong o (copy tu Sheet hay co "\n" lam dinh chu: "80\ndày" -> "80dày")
function cleanOrderDoc(o) {
  if (!o || typeof o !== 'object' || !Array.isArray(o.materials)) return o;
  o.materials.forEach(function (m) {
    if (!m || typeof m !== 'object') return;
    ['name', 'spec', 'note', 'supplier', 'unit'].forEach(function (f) {
      if (typeof m[f] === 'string') { let v = m[f].normalize('NFC'); if (v.indexOf('\n') >= 0 || v.indexOf('\r') >= 0) v = v.replace(/\s*[\r\n]+\s*/g, ' ').replace(/ {2,}/g, ' ').trim(); m[f] = v; }
    });
  });
  return o;
}

const server = http.createServer(function (req, res) {
  Promise.resolve().then(async function () {
    const u = new URL(req.url, 'http://x');
    const p = decodeURIComponent(u.pathname);
    const method = req.method;

    if (p === '/' || p === '/index.html' || p === '/app.html') {
      return sendBytes(res, 200, 'text/html; charset=utf-8', APP_HTML);
    }
    if (p === '/_local/claude-shim.js' || p === '/claude-shim.js') {
      return sendBytes(res, 200, 'application/javascript; charset=utf-8', SHIM_JS);
    }
    if (p === '/backup-widget.js') {
      if (BACKUP_JS) return sendBytes(res, 200, 'application/javascript; charset=utf-8', BACKUP_JS);
      return sendText(res, 404, 'no backup-widget.js');
    }
    if (p === '/apple-touch-icon.png' || p === '/apple-touch-icon-precomposed.png') {
      if (TOUCH_PNG || ICON_PNG) return sendBytes(res, 200, 'image/png', TOUCH_PNG || ICON_PNG);
    }
    if (p === '/favicon.ico' || p === '/_local/icon.png') {
      if (ICON_PNG) return sendBytes(res, 200, 'image/png', ICON_PNG);
      return sendText(res, 404, 'no icon');
    }
    if (p === '/_local/icon.ico') {
      if (ICON_ICO) return sendBytes(res, 200, 'image/x-icon', ICON_ICO);
      return sendText(res, 404, 'no icon');
    }
    // Sheet Dien/Co khi (.xlsx) khong kem theo ban web (du lieu rieng) —
    // vao tab "Sheets tham khao" tha file .xlsx thu cong la duoc.
    if (p === '/_local/electric.xlsx' || p === '/_local/cokhi.xlsx') {
      const fn = path.basename(p);
      const f = path.join(ROOT, fn);
      const bytes = tryRead(f);
      if (bytes) return sendBytes(res, 200, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes);
      return sendText(res, 404, 'no sheet file');
    }

    if (p === '/login' || p === '/login/') return sendBytes(res, 200, 'text/html; charset=utf-8', auth.loginHtml());
    if (p.indexOf('/api/auth/') === 0) { if (await auth.handle(req, res, u, p, method)) return; }
    // Cong rieng cho Javis (tro li doc don moi tu Zalo roi them len web, danh dau VT da nhan).
    // KHONG XOA khoi nay khi sua server.js (da bi chep de mat 2 lan).
    // Khoa EXT_API_KEY tren Render (>= 16 ky tu); chua dat khoa thi cong nay tat.
    // Google Apps Script (chay trong tai khoan Google cua anh Quoc) day Sheet Co khi (rieng tu) len moi sang. Khong dung khoa:
    // server hoi Google token do la cua ai; chi nhan email trong danh sach (mac dinh email cua anh Quoc, them bang bien EXT_UPLOAD_EMAILS).
    if (p === '/api/ext/file/cokhi.xlsx' && method === 'PUT' && /^Bearer /.test(String(req.headers.authorization || ''))) {
      const who = await new Promise(function (resolve) {
        const rq = require('https').request({ hostname: 'www.googleapis.com', path: '/drive/v3/about?fields=user(emailAddress)', method: 'GET', headers: { Authorization: req.headers.authorization } }, function (r2) {
          const cs = []; r2.on('data', function (c) { cs.push(c); }); r2.on('end', function () { try { resolve((JSON.parse(Buffer.concat(cs).toString('utf8')).user || {}).emailAddress || ''); } catch (e) { resolve(''); } });
        });
        rq.on('error', function () { resolve(''); }); rq.setTimeout(15000, function () { rq.destroy(); resolve(''); }); rq.end();
      });
      const okMails = String(process.env.EXT_UPLOAD_EMAILS || 'phuongquan1504@gmail.com').toLowerCase().split(/[\s,;]+/).filter(Boolean);
      if (!who || okMails.indexOf(who.toLowerCase()) < 0) return sendJson(res, 403, { error: 'tai khoan Google khong duoc phep', who: who ? who.replace(/^(.).*(@.*)$/, '$1***$2') : '' });
      const fdir0 = path.join(DATA_DIR, 'ext_files'); fs.mkdirSync(fdir0, { recursive: true });
      const chunks0 = []; let size0 = 0, tooBig0 = false;
      await new Promise(function (resolve, reject) {
        req.on('data', function (c) { size0 += c.length; if (size0 > 30 * 1024 * 1024) { tooBig0 = true; return; } chunks0.push(c); });
        req.on('end', resolve); req.on('error', reject);
      });
      if (tooBig0) return sendJson(res, 413, { error: 'qua 30MB' });
      const buf0 = Buffer.concat(chunks0);
      if (buf0.length < 1000 || buf0[0] !== 0x50 || buf0[1] !== 0x4B) return sendJson(res, 400, { error: 'khong phai file xlsx' });
      fs.writeFileSync(path.join(fdir0, 'cokhi.xlsx'), buf0); fs.writeFileSync(path.join(fdir0, 'cokhi.xlsx.meta'), JSON.stringify({ at: Date.now(), size: buf0.length, by: who }));
      return sendJson(res, 200, { ok: true, size: buf0.length, by: who });
    }
    if (p.indexOf('/api/ext/') === 0) {
      const key = String(process.env.EXT_API_KEY || '').trim();
      const got = String(req.headers['x-ext-key'] || '');
      if (key.length < 16 || got.length !== key.length || !require('crypto').timingSafeEqual(Buffer.from(got), Buffer.from(key))) return sendJson(res, 403, { error: 'forbidden' });
      req.nmsxUser = { username: 'javis', name: String(req.headers['x-ext-who'] || '').slice(0, 60) || 'Javis (trợ lí)' };
      let mx;
      if ((mx = p.match(/^\/api\/ext\/order\/([^/]+)$/)) && method === 'GET') {
        const O = loadColl('orders'); const id = decodeURIComponent(mx[1]);
        return sendJson(res, 200, { exists: Object.prototype.hasOwnProperty.call(O, id), data: O[id] || null });
      }
      if (p === '/api/ext/order' && method === 'POST') {
        const b = JSON.parse((await readBody(req)) || '{}'); const o = b.order;
        if (!o || typeof o !== 'object' || !/^(D-)?\d{4}-\d{2,4}[A-Za-z0-9-]*$/.test(String(o.id || '')) || !o.code) return sendJson(res, 400, { error: 'thieu id/code hop le' });
        const O = loadColl('orders');
        const old = Object.prototype.hasOwnProperty.call(O, o.id) ? O[o.id] : null;
        // replace chi cho don do chinh Javis tao (extBy hoac ghi chu 'Javis them'), khong dong toi don cua nguoi
        const mine = !!old && (old.extBy === 'javis' || /Javis thêm/.test(String(old.note || '')));
        if (old && !(b.replace && mine)) return sendJson(res, 409, { exists: true, id: o.id, replaceable: mine });
        o.extBy = 'javis'; cleanOrderDoc(o); O[o.id] = o; saveColl('orders', O);
        auth.record(req, 'orders', o.id, old, o);
        return sendJson(res, 200, { ok: true, id: o.id });
      }
      if (p === '/api/ext/material' && method === 'POST') {
        // Danh dau 1 dong VT: { orderId, index, name, status, noteAdd }. name phai khop dong do (chong lech dong).
        const b = JSON.parse((await readBody(req)) || '{}');
        const ok = ['Đã nhận', 'Đã có', 'Đã đặt', 'Đã đặt mua', 'Đang gia công'];
        if (ok.indexOf(b.status) < 0) return sendJson(res, 400, { error: 'status khong hop le' });
        const O = loadColl('orders'); const o = O[String(b.orderId || '')];
        if (!o) return sendJson(res, 404, { error: 'khong co don' });
        const m = (o.materials || [])[b.index];
        const nk = function (x) { return String(x || '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim(); };
        if (!m || m.section || nk(m.name) !== nk(b.name)) return sendJson(res, 409, { error: 'dong VT khong khop', name: m ? m.name : null });
        const before = auth.clone(o);
        m.status = b.status;
        if (b.noteAdd) m.note = (m.note ? m.note + '; ' : '') + String(b.noteAdd).slice(0, 200);
        cleanOrderDoc(o); saveColl('orders', O);
        auth.record(req, 'orders', o.id, before, o);
        return sendJson(res, 200, { ok: true, id: o.id, material: m });
      }
      // Nhan file .xlsx do Google Apps Script cua anh Quoc day len moi sang (Sheet Co khi RIENG TU, khong chia se cong khai)
      // roi script tren may anh Quoc tai ve de cap nhat. Chi cho phep ten file co dinh, toi da 30MB.
      if ((mx = p.match(/^\/api\/ext\/file\/(cokhi\.xlsx)$/))) {
        const fdir = path.join(DATA_DIR, 'ext_files'); fs.mkdirSync(fdir, { recursive: true });
        const fp = path.join(fdir, mx[1]), mp = fp + '.meta';
        if (method === 'PUT') {
          const chunks = []; let size = 0, tooBig = false;
          await new Promise(function (resolve, reject) {
            req.on('data', function (c) { size += c.length; if (size > 30 * 1024 * 1024) { tooBig = true; return; } chunks.push(c); });
            req.on('end', resolve); req.on('error', reject);
          });
          if (tooBig) return sendJson(res, 413, { error: 'qua 30MB' });
          const buf = Buffer.concat(chunks);
          if (buf.length < 1000 || buf[0] !== 0x50 || buf[1] !== 0x4B) return sendJson(res, 400, { error: 'khong phai file xlsx' });
          fs.writeFileSync(fp, buf); fs.writeFileSync(mp, JSON.stringify({ at: Date.now(), size: buf.length }));
          return sendJson(res, 200, { ok: true, size: buf.length });
        }
        if (method === 'GET') {
          if (!fs.existsSync(fp)) return sendJson(res, 404, { error: 'chua co file' });
          let at = 0; try { at = JSON.parse(fs.readFileSync(mp, 'utf8')).at || 0; } catch (e) {}
          const b = fs.readFileSync(fp);
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': b.length, 'x-uploaded-at': String(at), 'Cache-Control': 'no-store' });
          return res.end(b);
        }
      }
      // Dong bo Sheet TU DONG (script tren may anh Quoc, khong can Chrome): doc / ghi 1 tai lieu cua 'orders' hoac guong Sheet.
      // Chan ghi don thieu id/code (tranh lam mat du lieu don) va chi cho phep dung cac bo suu tap nay.
      if ((mx = p.match(/^\/api\/ext\/doc\/([^/]+)\/(.+)$/))) {
        const cn = mx[1], did = decodeURIComponent(mx[2]);
        if (!(cn === 'orders' || cn === 'kho' || /^(cokhi|electric|cokhi_old)_(s\d+|meta)$/.test(cn))) return sendJson(res, 403, { error: 'bo suu tap khong duoc phep' });
        const data = loadColl(cn);
        if (method === 'GET') { const has = Object.prototype.hasOwnProperty.call(data, did); return sendJson(res, 200, { exists: has, data: has ? data[did] : null }); }
        if (method === 'PUT') {
          const patch = JSON.parse((await readBody(req)) || '{}'); const mode = u.searchParams.get('mode') || 'set';
          if (cn === 'kho' && (mode !== 'set' || (did !== 'cokhi' && did !== 'dien') || !patch || !Array.isArray(patch.rows) || patch.rows.length < 20)) return sendJson(res, 400, { error: 'kho: chi nhan cokhi/dien, mode=set, rows>=20' });
          if (cn === 'orders') {
            if (mode === 'set' && (!patch || patch.id !== did || !patch.code)) return sendJson(res, 400, { error: 'don thieu id/code' });
            cleanOrderDoc(patch);
          }
          const before = (cn === 'orders' && data[did] != null) ? auth.clone(data[did]) : null;
          if (mode === 'update' && data[did] && typeof data[did] === 'object') Object.assign(data[did], patch); else data[did] = patch;
          saveColl(cn, data);
          if (cn === 'orders') auth.record(req, 'orders', did, before, data[did]);
          return sendBytes(res, 204, 'text/plain', Buffer.alloc(0));
        }
      }
      if ((mx = p.match(/^\/api\/ext\/hoso(?:\/([^/]+))?(?:\/([^/]+))?$/))) return handleHoso(req, res, u, mx[1] ? decodeURIComponent(mx[1]) : '', mx[2] ? decodeURIComponent(mx[2]) : '', method, true);
      if ((mx = p.match(/^\/api\/ext\/ofile\/([^/]+)(?:\/([^/]+))?$/))) return handleOfile(req, res, u, decodeURIComponent(mx[1]), mx[2] ? decodeURIComponent(mx[2]) : '', method, true);
      if (p === '/api/ext/chats' && method === 'GET') return sendJson(res, 200, { chats: zalo.ext.chats() });
      if (p === '/api/ext/chatname' && method === 'POST') {
        const b = JSON.parse((await readBody(req)) || '{}');
        if (!b.chatId) return sendJson(res, 400, { error: 'thieu chatId' });
        return sendJson(res, 200, { ok: zalo.ext.setChatName(b.chatId, b.name), chats: zalo.ext.chats() });
      }
      // Xem truoc bao cao tuan (thu Hai toi) de Javis lam demo cho chu duyet
      if (p === '/api/ext/week/preview' && method === 'GET') return sendJson(res, 200, zalo.ext.weekPreview());
      if (p === '/api/ext/week/preview.png' && method === 'GET') return sendBytes(res, 200, 'image/png', zalo.ext.weekPng());
      // Bao cao cong viec Dien (Bot san xuat dien): xem truoc / bat-tat / dang ky webhook / gui thu
      if (p === '/api/ext/dien/status' && method === 'GET') return sendJson(res, 200, zalo.ext.dien.status());
      if (p === '/api/ext/dien/preview' && method === 'GET') return sendJson(res, 200, zalo.ext.dien.preview());
      if (p === '/api/ext/dien/register' && method === 'POST') { try { return sendJson(res, 200, await zalo.ext.dien.register()); } catch (e) { return sendJson(res, 200, { ok: false, error: String((e && e.message) || e) }); } }
      if (p === '/api/ext/dien/set' && method === 'POST') { let b = {}; try { b = JSON.parse((await readBody(req)) || '{}'); } catch (e) {} try { return sendJson(res, 200, Object.assign({ ok: true }, zalo.ext.dien.set(b.on, b.chatId))); } catch (e) { return sendJson(res, 400, { ok: false, error: String((e && e.message) || e) }); } }
      if (p === '/api/ext/dien/send' && method === 'POST') { let b = {}; try { b = JSON.parse((await readBody(req)) || '{}'); } catch (e) {} try { return sendJson(res, 200, Object.assign({ ok: true }, await zalo.ext.dien.send(b.chatId))); } catch (e) { return sendJson(res, 200, { ok: false, error: String((e && e.message) || e) }); } }
      if (p === '/api/ext/notify' && method === 'POST') {
        const b = JSON.parse((await readBody(req)) || '{}');
        if (!b.chatId || !b.text) return sendJson(res, 400, { error: 'thieu chatId/text' });
        const r = await zalo.ext.send(b.chatId, b.text);
        return sendJson(res, 200, { ok: !!(r && !r.error && r.status === 200), zalo: r });
      }
      return sendJson(res, 404, { error: 'not found' });
    }
    if (p.indexOf('/api/') === 0) {
      const g = auth.allow(req, p, method);
      if (!g.ok) return sendJson(res, g.status, { error: g.error, needLogin: g.status === 401, perm: !!g.perm });
    }
    if (p.indexOf('/hoanung') === 0 || p.indexOf('/api/hu/') === 0) { if (await hoanung.handle(req, res, u, p, method)) return; }

    { const ma = p.match(/^\/api\/adjust\/([^/]+)$/); if (ma) return handleAdjust(req, res, decodeURIComponent(ma[1])); }
    { const mh = p.match(/^\/api\/hoso(?:\/([^/]+))?(?:\/([^/]+))?$/); if (mh) return handleHoso(req, res, u, mh[1] ? decodeURIComponent(mh[1]) : '', mh[2] ? decodeURIComponent(mh[2]) : '', method, false); }
    if (p === '/api/ping') return sendJson(res, 200, { ok: true, app: 'nmsx-pq', port: PORT, env: 'render' });
    { const mo = p.match(/^\/api\/ofile\/([^/]+)(?:\/([^/]+))?$/); if (mo) return handleOfile(req, res, u, decodeURIComponent(mo[1]), mo[2] ? decodeURIComponent(mo[2]) : '', method, false); }

    // Tai lai Sheet Dien truc tiep tu Google (cong khai, khong can dang nhap)
    // xuong dung vi tri /_local/electric.xlsx tren may chu Render — de nut
    // "Nap tu file co san tren may chu" trong app hoat dong y het ban may.
    if (p === '/api/fetch-electric' && (method === 'POST' || method === 'GET')) {
      try {
        const bytes = await fetchToFile(
          'https://docs.google.com/spreadsheets/d/' + ELECTRIC_SHEET_ID + '/export?format=xlsx',
          path.join(ROOT, 'electric.xlsx')
        );
        return sendJson(res, 200, { ok: true, bytes: bytes });
      } catch (e) {
        return sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
      }
    }

    if (p.indexOf('/api/zalo/') === 0) { if (await zalo.handle(req, res, u, p, method)) return; }

    let m;
    if ((m = p.match(/^\/api\/rev\/([^/]+)$/))) return sendJson(res, 200, { rev: getRev(m[1]) });

    if ((m = p.match(/^\/api\/coll\/([^/]+)$/))) {
      const c = m[1];
      if (method === 'GET') return sendJson(res, 200, { rev: getRev(c), docs: loadColl(c) });
      if (method === 'PUT') {
        const body = await readBody(req);
        const data = body.trim() ? JSON.parse(body) : {};
        if (c === 'orders') Object.keys(data).forEach(function (k) { cleanOrderDoc(data[k]); });
        { const dn = auth.canBulk(req, c); if (dn) return sendJson(res, 403, { error: dn, perm: true }); }
        const mode = u.searchParams.get('mode') || 'replace';
        const prev = auth.authOn() ? loadColl(c) : null;
        if (mode === 'merge') { const cur = loadColl(c); Object.assign(cur, data); saveColl(c, cur); if (prev) auth.recordBulk(req, c, prev, cur); }
        else { saveColl(c, data); if (prev) auth.recordBulk(req, c, prev, data); }
        return sendBytes(res, 204, 'text/plain', Buffer.alloc(0));
      }
    }

    if ((m = p.match(/^\/api\/doc\/([^/]+)\/(.+)$/))) {
      const c = m[1], id = m[2];
      const data = loadColl(c);
      if (method === 'GET') {
        const has = Object.prototype.hasOwnProperty.call(data, id);
        return sendJson(res, 200, { exists: has, data: has ? data[id] : null });
      }
      if (method === 'DELETE') {
        if (Object.prototype.hasOwnProperty.call(data, id)) { const old = data[id]; { const dn = auth.canWrite(req, c, id, old, null, 'DELETE'); if (dn) return sendJson(res, 403, { error: dn, perm: true }); } delete data[id]; saveColl(c, data); auth.record(req, c, id, old, null); }
        return sendBytes(res, 204, 'text/plain', Buffer.alloc(0));
      }
      if (method === 'PUT') {
        const body = await readBody(req);
        const patch = body.trim() ? JSON.parse(body) : {};
        if (c === 'orders') cleanOrderDoc(patch);
        const mode = u.searchParams.get('mode') || 'set';
        const before = auth.authOn() && data[id] != null ? auth.clone(data[id]) : null;
        if (auth.authOn()) { const ex = data[id] != null ? data[id] : null; const af = (mode === 'update' && ex && typeof ex === 'object') ? Object.assign({}, ex, patch) : patch; const dn = auth.canWrite(req, c, id, ex, af, 'PUT'); if (dn) return sendJson(res, 403, { error: dn, perm: true }); }
        if (mode === 'update' && data[id] && typeof data[id] === 'object') Object.assign(data[id], patch);
        else data[id] = patch;
        saveColl(c, data);
        auth.record(req, c, id, before, data[id]);
        return sendBytes(res, 204, 'text/plain', Buffer.alloc(0));
      }
    }

    // Sao luu / phuc hoi toan bo kho du lieu — AN TOAN cho ban web khi
    // chua gan Persistent Disk (Render free co the mat dia bat cu luc nao
    // deploy lai). "backup-widget.js" goi 2 duong nay.
    if (p === '/api/export' && method === 'GET') {
      const names = fs.readdirSync(DATA_DIR).filter(function (f) { return f.endsWith('.json'); }).map(function (f) { return f.slice(0, -5); });
      const out = {};
      names.forEach(function (n) { if (n !== 'sessions') out[n] = loadColl(n); });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': 'attachment; filename="nmsx-sao-luu-' + new Date().toISOString().slice(0, 10) + '.json"',
        'Cache-Control': 'no-store'
      });
      return res.end(JSON.stringify(out));
    }
    if (p === '/api/import' && method === 'POST') {
      const body = await readBody(req);
      const obj = JSON.parse(body);
      Object.keys(obj).forEach(function (n) { if (n !== 'sessions') saveColl(n, obj[n] || {}); });
      auth.invalidate(); hoanung.invalidate();
      return sendJson(res, 200, { ok: true, collections: Object.keys(obj) });
    }

    sendText(res, 404, 'Not found');
  }).catch(function (e) {
    try { sendJson(res, 500, { error: String((e && e.message) || e) }); } catch (e2) {}
  });
});

// 13/12: don Dien tu co lo trinh 8 muc, ngay giao luon theo Co khi (chay moi phut)
const DIEN_STEPS = [['vo', 'Thiết kế vỏ tủ và dự toán vật tư', 'Hạ', 'recv', 3], ['bv', 'Thiết kế bản vẽ', 'Hạ', 'recv', 'gate'],
  ['tc', 'Lắp đặt - Thi công tủ điện', 'Trường', 'ship', 10], ['lt', 'Kiểm tra tủ', 'Trí', 'ship', 5], ['lap', 'Lập trình', 'Trí', 'ship', 5],
  ['hmi', 'Thiết kế giao diện HMI', 'Can', 'ship', 8], ['hc', 'Hoàn công, in bản vẽ, HDVH', 'Hạ', 'ship', 4], ['rd', 'Ra dây, gá tủ, chạy vận hành, đóng gói', 'Vũ', 'ship', 1]];
function dienAuto() {
  const iso = function (v) { const m = /^\d{4}-\d{2}-\d{2}/.exec(String(v || '')); return m ? m[0] : ''; };
  const add = function (d, n) { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const diff = function (a, b) { return Math.round((Date.parse(a) - Date.parse(b)) / 86400000); };
  const shipOf = function (o) { let d = iso(o.sched && o.sched.ship); if (d) return d; (o.progressSnapshots || []).forEach(function (s) { const x = iso(s && s.deliveryDate); if (x && (!d || x < d)) d = x; }); return d; };
  const daysOfFile = function (o) {
    const ids = [o.id, o.code, String(o.id).replace(/^D-/, '')];
    for (let i = 0; i < ids.length; i++) {
      try {
        const f = path.join(DATA_DIR, 'order_files', String(ids[i]).replace(/[^A-Za-z0-9_\-.]/g, '_').slice(0, 80), 'index.json');
        const L = JSON.parse(fs.readFileSync(f, 'utf8'));
        for (let j = 0; j < L.length; j++) { const m = /(\d{2,3})\s*(?:DAY|NG[ÀA]Y)/i.exec(String(L[j].name || '')); if (m) return +m[1]; }
      } catch (e) {}
    }
    return 0;
  };
  const O = loadColl('orders'), all = Object.keys(O).map(function (k) { return O[k]; });
  const ck = {}; all.forEach(function (o) { if (o && !o.legacy && o.dept !== 'dien' && o.code) { const d = shipOf(o); if (d) ck[o.code] = d; } });
  const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  const done = [];
  all.forEach(function (o) {
    if (!o || o.legacy || o.dept !== 'dien' || !o.code || /DL/i.test(o.code)) return;
    const its = (o.items || []).filter(function (i) { return i && String(i.name || '').trim(); });
    if (!its.length || its.every(function (i) { return i.status === 'ĐÃ GIAO' || i.status === 'TẠM HOÃN'; }) || (o.hold && o.hold.since)) return;
    const own = shipOf(o), ship = ck[o.code] || own;
    let changed = false;
    if (ship && own !== ship) {
      const s0 = o.sched || {}, n = (s0.rev || 0) + 1, d = own ? diff(ship, own) : 0;
      o.sched = { ship: ship, at: today, by: 'theo Cơ khí', orig: s0.orig || own || ship, rev: n, log: (s0.log || []).concat([{ n: n, at: today, by: 'theo Cơ khí', prev: own || null, ship: ship, note: '' }]).slice(-30) };
      if (d && o.tdSteps) o.tdSteps.forEach(function (x) { if ({ tc: 1, lt: 1, lap: 1, hmi: 1, hc: 1, rd: 1 }[x.k] && x.due) x.due = add(x.due, d); });
      changed = true;
    }
    if ((!o.tdSteps || !o.tdSteps.length) && ship) {
      let r = o.route;
      if (!r || !r.recv) {
        const days = daysOfFile(o) || 60, kind = days <= 30 ? 1 : 2;
        r = o.route = { recv: add(ship, -days), days: days, kind: kind, gate: kind === 1 ? 7 : 10, d: {}, who: {}, auto: 1 };
      }
      o.tdSteps = DIEN_STEPS.map(function (s) {
        const n = s[4] === 'gate' ? +r.gate : (r.d && r.d[s[0]] !== undefined && r.d[s[0]] !== '' ? +r.d[s[0]] : s[4]);
        return { k: s[0], t: s[1], def: '', who: r.who && r.who[s[0]] !== undefined ? r.who[s[0]] : s[2], due: s[3] === 'recv' ? add(r.recv, n) : add(ship, -n), done: false, note: '' };
      });
      changed = true;
    } else if (o.tdSteps) {
      const i = o.tdSteps.map(function (x) { return x.k; }).indexOf('lt');
      if (i >= 0 && !o.tdSteps.some(function (x) { return x.k === 'lap'; })) {
        const lt = o.tdSteps[i], x = { k: 'lap', t: 'Lập trình', def: '', who: lt.who || '', due: lt.due || '', done: false, note: '' };
        if (lt.dueSet) x.dueSet = lt.dueSet; if (lt.moved) x.moved = lt.moved;
        o.tdSteps.splice(i + 1, 0, x); changed = true;
      }
    }
    if (changed) done.push(o.id);
  });
  if (done.length) { saveColl('orders', O); console.log('dienAuto: ' + done.join(', ')); }
  return done;
}
const dienAutoRun = function () { try { dienAuto(); } catch (e) { console.log('dienAuto loi: ' + (e && e.message)); } };
setTimeout(dienAutoRun, 15000);
setInterval(dienAutoRun, 60000);

server.listen(PORT, '0.0.0.0', function () {
  console.log('Nha May San Xuat Phuong Quan - web server dang chay tren cong ' + PORT);
  console.log('Du lieu luu tai: ' + DATA_DIR);
});
