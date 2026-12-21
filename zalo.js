/* ================================================================
   zalo.js - Nhan yeu cau xuat hang tu Zalo Bot (nhom vat tu), AI doc tin nhan + anh.
   ----------------------------------------------------------------
   Duoc server.js goi:  const zalo = require('./zalo.js')({ loadColl, saveColl, readBody, sendJson, sendBytes, DATA_DIR });
                        if (await zalo.handle(req, res, u, p, method)) return;
   Bien moi truong (dat trong Render > Environment, KHONG ghi vao code):
     ZALO_BOT_TOKEN        token cua bot Zalo
     ZALO_WEBHOOK_SECRET   chuoi >= 8 ky tu, Zalo gui kem moi tin (header X-Bot-Api-Secret-Token)
     ANTHROPIC_API_KEY     khoa AI (neu thieu: chi tach dong bang quy tac, khong ton tien)
     AI_MODEL              mac dinh claude-sonnet-5-5
     PUBLIC_URL            mac dinh https://chetao.onrender.com
     ZALO_API_BASE         mac dinh https://bot-api.zaloplatforms.com
   Code viet tuong thich Node 12 tro len (khong dung ?. va ??).
   ================================================================ */
'use strict';
const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

module.exports = function (ctx) {
  const DATA_DIR = ctx.DATA_DIR;
  const IMG_DIR = path.join(DATA_DIR, 'zalo_img');
  try { fs.mkdirSync(IMG_DIR, { recursive: true }); } catch (e) {}

  function env(k, d) { const v = process.env[k]; return (v && String(v).trim()) ? String(v).trim() : d; }
  function cfg() {
    return {
      token: env('ZALO_BOT_TOKEN', ''),
      secret: env('ZALO_WEBHOOK_SECRET', ''),
      aiKey: env('ANTHROPIC_API_KEY', ''),
      model: env('AI_MODEL', 'claude-sonnet-5-5'),
      publicUrl: env('PUBLIC_URL', 'https://chetao.onrender.com').replace(/\/+$/, ''),
      apiBase: env('ZALO_API_BASE', 'https://bot-api.zaloplatforms.com').replace(/\/+$/, ''),
      aiBase: env('ANTHROPIC_API_BASE', 'https://api.anthropic.com').replace(/\/+$/, ''),
      aiMock: env('AI_MOCK', '') === '1'
    };
  }

  /* ---------------- HTTP helper (https/http, Node 12) ---------------- */
  function request(urlStr, opt) {
    opt = opt || {};
    return new Promise(function (resolve, reject) {
      let u;
      try { u = new URL(urlStr); } catch (e) { return reject(e); }
      const lib = u.protocol === 'http:' ? http : https;
      const body = opt.body == null ? null : (Buffer.isBuffer(opt.body) ? opt.body : Buffer.from(String(opt.body), 'utf8'));
      const headers = Object.assign({}, opt.headers || {});
      if (body) headers['Content-Length'] = body.length;
      const req = lib.request({
        method: opt.method || 'GET', hostname: u.hostname, port: u.port || (u.protocol === 'http:' ? 80 : 443),
        path: u.pathname + u.search, headers: headers, timeout: opt.timeout || 30000
      }, function (res) {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && (opt.redirects == null ? 3 : opt.redirects) > 0) {
          res.resume();
          return resolve(request(new URL(res.headers.location, urlStr).toString(), Object.assign({}, opt, { redirects: (opt.redirects == null ? 3 : opt.redirects) - 1 })));
        }
        const chunks = []; let size = 0; const cap = opt.maxBytes || 12 * 1024 * 1024;
        res.on('data', function (c) { size += c.length; if (size > cap) { req.destroy(new Error('Phan hoi qua lon')); return; } chunks.push(c); });
        res.on('end', function () { resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }); });
        res.on('error', reject);
      });
      req.on('timeout', function () { req.destroy(new Error('Het gio cho')); });
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
  }
  function jsonOf(r) { try { return JSON.parse(r.body.toString('utf8')); } catch (e) { return null; } }

  /* ---------------- Zalo Bot API ---------------- */
  function zaloCall(method, payload) {
    const c = cfg();
    if (!c.token) return Promise.reject(new Error('Chua co ZALO_BOT_TOKEN'));
    return request(c.apiBase + '/bot' + c.token + '/' + method, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload || {}), timeout: 20000
    }).then(function (r) { return { status: r.status, data: jsonOf(r), raw: r.body.toString('utf8').slice(0, 400) }; });
  }
  function sendText(chatId, text) {
    if (!chatId || !cfg().token) return Promise.resolve(null);
    return zaloCall('sendMessage', { chat_id: String(chatId), text: String(text).slice(0, 1900) }).catch(function (e) { return { error: String(e && e.message || e) }; });
  }

  /* ---------------- Xu ly tin Zalo gui toi ---------------- */
  function findPhotoUrl(o, depth) {
    depth = depth || 0;
    if (!o || depth > 4) return '';
    if (typeof o === 'string') return '';
    if (Array.isArray(o)) { for (let i = 0; i < o.length; i++) { const r = typeof o[i] === 'string' && /^https?:\/\//i.test(o[i]) ? o[i] : findPhotoUrl(o[i], depth + 1); if (r) return r; } return ''; }
    const keys = Object.keys(o);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i], v = o[k];
      if (/avatar|icon|sticker/i.test(k)) continue;
      if (typeof v === 'string' && /^https?:\/\//i.test(v) && /photo|image|img|picture|thumb|file|url|link/i.test(k)) return v;
    }
    for (let j = 0; j < keys.length; j++) {
      const v2 = o[keys[j]];
      if (v2 && typeof v2 === 'object' && !/avatar|from|sender|chat/i.test(keys[j])) { const r2 = findPhotoUrl(v2, depth + 1); if (r2) return r2; }
    }
    return '';
  }
  function extract(body) {
    const upd = (body && body.result && typeof body.result === 'object') ? body.result : (body || {});
    const msg = (upd.message && typeof upd.message === 'object') ? upd.message : upd;
    const from = msg.from || msg.sender || {};
    const chat = msg.chat || {};
    const text = typeof msg.text === 'string' ? msg.text : (typeof msg.caption === 'string' ? msg.caption : '');
    const photo = findPhotoUrl(msg);
    const mid = String(msg.message_id || msg.msg_id || msg.id || upd.event_id || '') || '';
    return {
      event: String(upd.event_name || upd.event || ''),
      chatId: String(chat.id || msg.chat_id || from.id || ''),
      chatType: String(chat.chat_type || chat.type || ''),
      fromId: String(from.id || from.user_id || ''),
      fromName: String(from.display_name || from.name || from.username || '').trim(),
      text: text.replace(/\r/g, '').trim(),
      photoUrl: photo,
      messageId: mid
    };
  }

  // Zalo also delivers group replies that quote the bot. Only a direct @mention
  // may start an order, stock lookup, or group response.
  function groupMentionsBot(x) {
    if (String(x.chatType || '').toUpperCase() !== 'GROUP') return true;
    return /@\s*bot\s+tro\s+li\s+san\s+xuat\b/.test(stripD(x.text || ''));
  }

  /* ---------------- Tach dong bang quy tac (khong AI) ---------------- */
  const RULES = require('./rules.js');
  function ruleParse(text) { return RULES.parseMessage(text); }

  /* ---------------- AI doc tin nhan + anh ---------------- */
  const SCHEMA = {
    type: 'object',
    properties: {
      is_request: { type: 'boolean' },
      intent: { type: 'string', enum: ['mua', 'xuat', 'hoi', 'khac'] },
      need_date: { type: 'string' },
      order_code: { type: 'string' },
      requester: { type: 'string' },
      note: { type: 'string' },
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' }, spec: { type: 'string' }, qty: { type: 'number' }, unit: { type: 'string' }, order_code: { type: 'string' }, need_date: { type: 'string' }, spare: { type: 'boolean' }
          },
          required: ['name', 'spec', 'qty', 'unit', 'order_code', 'need_date', 'spare'], additionalProperties: false
        }
      }
    },
    required: ['is_request', 'intent', 'need_date', 'order_code', 'requester', 'note', 'items'], additionalProperties: false
  };
  function activeOrdersText() {
    const O = ctx.loadColl('orders'); const rows = [];
    Object.keys(O).forEach(function (id) {
      const o = O[id]; if (!o || o.legacy || !o.code) return;
      const its = (o.items || []).filter(function (i) { return i && String(i.name || '').trim(); });
      if (its.length && its.every(function (i) { return i.status === 'ĐÃ GIAO'; })) return;
      const dd = (o.progressSnapshots || []).map(function (sn) { return sn && sn.deliveryDate; }).filter(Boolean).sort()[0] || '9999';
      const cust = String(o.customerInfo || '').split('\n')[0].replace(/\s+/g, ' ').slice(0, 28);
      rows.push({ d: dd, t: o.code + '|' + (its[0] ? String(its[0].name).replace(/\s+/g, ' ').slice(0, 36) : '') + '|' + cust });
    });
    rows.sort(function (a, b) { return a.d < b.d ? -1 : 1; });
    return rows.slice(0, 40).map(function (r) { return r.t; }).join('\n');
  }
  function mediaTypeOf(buf) {
    if (buf.length > 3 && buf[0] === 0xFF && buf[1] === 0xD8) return 'image/jpeg';
    if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
    if (buf.length > 12 && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'image/webp';
    if (buf.length > 3 && buf.slice(0, 3).toString() === 'GIF') return 'image/gif';
    return '';
  }
  function priceOf(model) {
    if (/haiku/.test(model)) return { i: 1, o: 5 };
    if (/opus-5-5/.test(model)) return { i: 4, o: 20 };
    if (/opus|fable|mythos/.test(model)) return { i: 5, o: 25 };
    return { i: 2, o: 10 };
  }
  function aiParse(text, imageBuf) {
    const c = cfg();
    if (c.aiMock) return Promise.resolve({ result: ruleParse(text), usage: { input: 0, output: 0, usd: 0 }, model: 'mock' });
    if (!c.aiKey) return Promise.reject(new Error('Chua co ANTHROPIC_API_KEY'));
    const content = [];
    const mt = imageBuf ? mediaTypeOf(imageBuf) : '';
    if (imageBuf && mt) content.push({ type: 'image', source: { type: 'base64', media_type: mt, data: imageBuf.toString('base64') } });
    content.push({ type: 'text', text: (text ? 'Tin nhắn:\n' + text : 'Tin nhắn không có chữ, chỉ có ảnh.') + (imageBuf && !mt ? '\n(Ảnh không đọc được định dạng.)' : '') });
    const system = 'Bạn là trợ lý kho và mua hàng của Nhà máy Phương Quân (cơ khí và điện). Hôm nay là ' + vnToday() + '. Nhân viên nhắn tin Zalo (kèm ảnh nếu có) để YÊU CẦU MUA vật tư (đặt mua, nhờ người đi mua) hoặc YÊU CẦU XUẤT vật tư có sẵn từ kho. ' +
      'intent: "mua" nếu nhờ mua / đề xuất mua / đặt mua / đặt hàng / mua giúp; "xuat" nếu xin lấy / xuất từ kho; "hoi" nếu chỉ hỏi còn hàng / có trong kho không; "khac" nếu là tin thường (chào hỏi, trao đổi, không đòi mua hay xuất). Tuyệt đối không coi tin thường là yêu cầu. Dòng tiêu đề kiểu "CÔNG TY … - MS : 2026-232 - TĐ : 23/10/2026" nghĩa là MS = mã công trình, TĐ = ngày tiến độ giao của cả công trình (KHÔNG phải ngày cần hàng). Dòng nằm dưới chữ "mua dự phòng"/"DP"/"dự phòng" thì spare = true (vật tư mua dự phòng), còn lại spare = false. need_date: hạn cần hàng dạng YYYY-MM-DD nếu tin nhắn nói (ví dụ "cần ngày 20/10", "trước thứ 6"), không có thì chuỗi rỗng; mỗi vật tư cũng có need_date riêng (giống hạn chung nếu không khác). ' +
      'Hãy trích danh sách vật tư: name (tên vật tư, giữ nguyên chữ nhân viên viết), spec (quy cách/kích thước nếu có, không có thì chuỗi rỗng), qty (số lượng là số; không rõ thì 0), unit (đơn vị: cái, bộ, mét, cây, tấm, kg…; không rõ thì rỗng), order_code (mã công trình của dòng đó nếu rõ). ' +
      'Nếu một dòng nhắc TÊN KHÁCH (ví dụ "htx thượng nhật", "cty vitech") thì order_code của dòng đó là mã công trình của khách đó trong danh sách bên dưới — KHÔNG lấy mã của dòng khác. order_code ở cấp trên là mã công trình chung của yêu cầu (dạng 2026-187, 2026-DL09…). Chỉ dùng mã có trong danh sách công trình đang làm bên dưới; nếu tin nhắn nhắc tên khách hoặc tên máy thì chọn mã tương ứng; không chắc thì để rỗng. ' +
      'requester: tên người cần nhận hàng nếu tin nhắn nói rõ, không thì rỗng. note: ghi chú ngắn (hạn cần, nơi giao…) nếu có. ' +
      'is_request = false nếu tin nhắn không phải yêu cầu xuất vật tư (chào hỏi, hỏi thăm…). Tách mỗi vật tư thành một dòng; các thông số như đường kính, kích thước, số rãnh… đi vào spec. Ghi chú thêm như "thay thế cho…" đi vào note. Không bịa thêm vật tư không có trong tin/ảnh. Trả lời đúng định dạng JSON yêu cầu.\n\nDanh sách công trình đang làm (mã | hạng mục | khách):\n' + activeOrdersText();
    const payload = {
      model: c.model, max_tokens: 3000,
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: content }],
      output_config: /haiku/.test(c.model) ? { format: { type: 'json_schema', schema: SCHEMA } } : { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } }
    };
    return request(c.aiBase + '/v1/messages', {
      method: 'POST', timeout: 90000,
      headers: { 'content-type': 'application/json', 'x-api-key': c.aiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify(payload)
    }).then(function (r) {
      const j = jsonOf(r);
      if (r.status !== 200 || !j) throw new Error('AI loi HTTP ' + r.status + ': ' + r.body.toString('utf8').slice(0, 300));
      if (j.stop_reason === 'refusal') throw new Error('AI tu choi doc noi dung nay');
      let txt = '';
      (j.content || []).forEach(function (b) { if (b && b.type === 'text') txt += b.text; });
      txt = txt.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
      let out; try { out = JSON.parse(txt); } catch (e) { throw new Error('AI tra loi khong phai JSON'); }
      const u = j.usage || {}; const pr = priceOf(c.model);
      const inTok = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) * 1.25 + (u.cache_read_input_tokens || 0) * 0.1;
      const usd = (inTok * pr.i + (u.output_tokens || 0) * pr.o) / 1e6;
      return { result: out, usage: { input: u.input_tokens || 0, output: u.output_tokens || 0, usd: Math.round(usd * 100000) / 100000 }, model: c.model };
    });
  }

  /* ---------------- Luu yeu cau ---------------- */
  function nextId() {
    const X = ctx.loadColl('xuathang'); const y = new Date().getFullYear(); let mx = 0;
    Object.keys(X).forEach(function (id) { const m = /^XH-(\d{4})-(\d+)$/.exec(id); if (m && +m[1] === y) mx = Math.max(mx, +m[2]); });
    return 'XH-' + y + '-' + ('00' + (mx + 1)).slice(-3);
  }
  function orderIdByCode(code) {
    if (!code) return '';
    const O = ctx.loadColl('orders'); const k = String(code).toUpperCase().replace(/\s+/g, '');
    const ids = Object.keys(O);
    for (let i = 0; i < ids.length; i++) { const o = O[ids[i]]; if (o && String(o.code || '').toUpperCase().replace(/\s+/g, '') === k && o.dept !== 'dien') return ids[i]; }
    for (let j = 0; j < ids.length; j++) { const o2 = O[ids[j]]; if (o2 && String(o2.code || '').toUpperCase().replace(/\s+/g, '') === k) return ids[j]; }
    return '';
  }
  function normItems(res, topCode) {
    return (res.items || []).map(function (it) {
      const code = String(it.order_code || (it.who ? '' : topCode) || '').trim();
      return { name: String(it.name || '').trim(), spec: String(it.spec || '').trim(), qty: (typeof it.qty === 'number' && isFinite(it.qty) && it.qty > 0) ? it.qty : '', unit: String(it.unit || '').trim(), orderCode: code, orderId: orderIdByCode(code), needDate: /^\d{4}-\d{2}-\d{2}$/.test(String(it.need_date || '')) ? String(it.need_date) : '', spare: !!it.spare, who: String(it.who || '').slice(0, 80), fallback: String(it.fallback || '').trim(), note: String(it.note || '').slice(0, 120) };
    }).filter(function (it) { return it.name; });
  }
  function saveDoc(id, patch, replace) {
    const X = ctx.loadColl('xuathang');
    X[id] = replace ? patch : Object.assign(X[id] || {}, patch);
    ctx.saveColl('xuathang', X);
    return X[id];
  }
  function logRaw(body, note) {
    try {
      const L = ctx.loadColl('zalo_log'); const k = String(Date.now());
      L[k] = { at: Date.now(), note: note || '', body: JSON.parse(JSON.stringify(body || {})) };
      const ks = Object.keys(L).sort(); while (ks.length > 40) delete L[ks.shift()];
      ctx.saveColl('zalo_log', L);
    } catch (e) {}
  }
  function addUsage(usd, ok) {
    try {
      const M = ctx.loadColl('zalo_meta'); const U = M.usage || { calls: 0, usd: 0, fails: 0, month: {} };
      const mk = new Date().toISOString().slice(0, 7);
      U.calls += 1; U.usd = Math.round((U.usd + (usd || 0)) * 100000) / 100000; if (!ok) U.fails += 1;
      U.month[mk] = Math.round(((U.month[mk] || 0) + (usd || 0)) * 100000) / 100000;
      M.usage = U; ctx.saveColl('zalo_meta', M);
    } catch (e) {}
  }
  // Han muc tien AI moi thang (USD), mac dinh 5; dat AI_MONTH_CAP_USD=0 de bo han muc. Gioi han 60 luot AI moi gio de chong lam dung.
  function capOf() { const v = process.env.AI_MONTH_CAP_USD; return (v == null || String(v).trim() === '') ? 5 : (Number(v) || 0); }
  let aiTimes = [];
  function rateOk() { const now = Date.now(); aiTimes = aiTimes.filter(function (t) { return now - t < 3600000; }); if (aiTimes.length >= 60) return false; aiTimes.push(now); return true; }
  function monthSpend() { const M = ctx.loadColl('zalo_meta'); const U = M.usage; return (U && U.month && U.month[new Date().toISOString().slice(0, 7)]) || 0; }

  /* ---------------- HAN MUC AI THEO NGAY / THEO NGUOI (chu = khong gioi han) ---------------- */
  function roundU(x) { return Math.round(x * 100000) / 100000; }
  function aiCfg() {
    const M = ctx.loadColl('ai_settings'); const c = M.cfg || {};
    c.limits = Object.assign({ zaloPerDay: 30, drawPerDay: 0, dayUsdCap: 1 }, c.limits || {});
    c.people = c.people || {}; c.ownerZalo = c.ownerZalo || [];
    return c;
  }
  function aiCfgSave(c) { const M = ctx.loadColl('ai_settings'); M.cfg = c; ctx.saveColl('ai_settings', M); }
  function hashPin(pin, salt) { return crypto.pbkdf2Sync(String(pin), salt, 60000, 32, 'sha256').toString('hex'); }
  let pinFails = [];
  function pinOk(pin) {
    const c = aiCfg(); if (!c.ownerHash || !pin) return false;
    const now = Date.now(); pinFails = pinFails.filter(function (t) { return now - t < 600000; });
    if (pinFails.length >= 8) return false;
    const ok = safeEq(hashPin(pin, c.ownerSalt), c.ownerHash);
    if (!ok) pinFails.push(now);
    return ok;
  }
  // Chua dat PIN chu -> chua co "chu": tam coi moi nguoi nhu chu (van bi tran thang), UI nhac dat PIN
  function authSession(req) { return ctx.authOn && ctx.authOn() && ctx.sessionOf ? ctx.sessionOf(req) : null; }
  function ownerMode(req) {
    const as = authSession(req);
    if (as && as.role === 'owner') return true;
    if (ctx.authOn && ctx.authOn()) { const c1 = aiCfg(); return !!c1.ownerHash && pinOk(String(req.headers['x-owner-pin'] || '')); }
    const c = aiCfg(); if (!c.ownerHash) return true; return pinOk(String(req.headers['x-owner-pin'] || ''));
  }
  function identOfReq(req) {
    const as = authSession(req);
    if (as) return { key: 'w:' + (stripD(as.name).replace(/[^a-z0-9]/g, '') || 'khach'), name: as.name };
    let name = ''; try { name = decodeURIComponent(String(req.headers['x-user-name'] || '')).trim().slice(0, 60); } catch (e) {}
    return { key: 'w:' + (stripD(name).replace(/[^a-z0-9]/g, '') || 'khach'), name: name || '(chưa nhập tên)' };
  }
  function isOwnerZalo(id) { const c = aiCfg(); return !c.ownerHash || (!!id && c.ownerZalo.indexOf(String(id)) >= 0); }
  function usageLoad() { const U = ctx.loadColl('ai_usage'); const d = vnToday(); if (!U[d]) U[d] = { date: d, usd: 0, ownerUsd: 0, by: {} }; return { U: U, day: U[d] }; }
  function usageAdd(ident, kind, usd, owner) {
    const L = usageLoad(), day = L.day;
    const b = day.by[ident.key] = day.by[ident.key] || { name: ident.name, msgs: 0, draws: 0, usd: 0 };
    b.name = ident.name || b.name; b.owner = !!owner;
    if (kind === 'msg' || kind === 'ask') b.msgs += 1; else if (kind === 'draw') b.draws += 1;
    if (kind === 'ask') b.asks = (b.asks || 0) + 1;
    day.kinds = day.kinds || {}; day.kinds[kind] = roundU((day.kinds[kind] || 0) + (usd || 0));
    b.usd = roundU(b.usd + (usd || 0));
    if (owner) day.ownerUsd = roundU(day.ownerUsd + (usd || 0)); else day.usd = roundU(day.usd + (usd || 0));
    const ks = Object.keys(L.U).sort(); while (ks.length > 62) delete L.U[ks.shift()];
    ctx.saveColl('ai_usage', L.U);
  }
  // luu cau hoi va cau tra loi 'Hoi nhanh' de chu xem lai; giu 300 cau gan nhat
  function askLog(ident, q, answer, usd, ok) {
    try {
      const A = ctx.loadColl('ai_asks');
      const id = Date.now() + '-' + Math.random().toString(36).slice(2, 6);
      A[id] = { t: Date.now(), name: ident.name, q: String(q).slice(0, 600), a: String(answer || '').slice(0, 1500), usd: roundU(usd || 0), ok: ok };
      const ks = Object.keys(A).sort(); while (ks.length > 300) delete A[ks.shift()];
      ctx.saveColl('ai_asks', A);
    } catch (e) {}
  }
  function gate(kind, ident, owner) {
    if (owner) return { ok: true };
    const c = aiCfg(), p = c.people[ident.key] || {}, lim = c.limits, L = usageLoad(), b = L.day.by[ident.key] || { msgs: 0, draws: 0 };
    if (kind === 'msg') {
      const mx = p.zaloPerDay != null ? p.zaloPerDay : lim.zaloPerDay;
      if (b.msgs >= mx) return { ok: false, reason: 'Hôm nay đã dùng hết ' + mx + ' lượt AI của "' + (ident.name || 'bạn') + '"' };
    } else {
      const mx = p.drawPerDay != null ? p.drawPerDay : lim.drawPerDay;
      if (!(mx > 0)) return { ok: false, reason: 'Tài khoản "' + (ident.name || '') + '" chưa được cấp quyền đọc bản vẽ bằng AI. Nhờ anh Quốc cấp quyền.' };
      if (b.draws >= mx) return { ok: false, reason: 'Hôm nay đã đọc hết ' + mx + ' bản vẽ được cấp' };
    }
    if (lim.dayUsdCap > 0 && L.day.usd >= lim.dayUsdCap) return { ok: false, reason: 'Hôm nay công ty đã dùng hết hạn mức AI trong ngày (' + lim.dayUsdCap + ' USD)' };
    return { ok: true };
  }
  // Tin qua ngan / khong co so, khong co tu khoa vat tu -> khong goi AI (mien phi)
  function looksLikeRequest(text, hasPhoto) {
    if (hasPhoto) return true;
    const t = stripD(String(text || '')).replace(/@\S+/g, ' ').trim();
    if (t.length < 8) return false;
    if (/\d/.test(t)) return true;
    return /(mua|dat |can |lay |xuat|cap |giup|them|bo sung|thieu|het )/.test(t);
  }
  function seenZalo() {
    const L = ctx.loadColl('zalo_log'), seen = {}, out = [];
    Object.keys(L).sort().reverse().forEach(function (k) {
      const b = L[k] && L[k].body || {}; const r = b.result && typeof b.result === 'object' ? b.result : b; const m = (r.message && typeof r.message === 'object') ? r.message : r;
      const f = m.from || m.sender || {}; const id = String(f.id || f.user_id || '');
      if (id && !seen[id]) { seen[id] = 1; out.push({ id: id, name: String(f.display_name || f.name || '').trim() }); }
    });
    return out.slice(0, 40);
  }
  function numIn(v, lo, hi, d) { const n = Number(v); return (isFinite(n) && n >= lo && n <= hi) ? n : d; }

  function seenBefore(mid) {
    if (!mid) return false;
    const M = ctx.loadColl('zalo_meta'); const S = M.seen || [];
    if (S.indexOf(mid) >= 0) return true;
    S.push(mid); while (S.length > 300) S.shift(); M.seen = S; ctx.saveColl('zalo_meta', M);
    return false;
  }
  function downloadPhoto(url, id) {
    return request(url, { timeout: 25000, maxBytes: 8 * 1024 * 1024 }).then(function (r) {
      if (r.status !== 200 || !r.body.length || !mediaTypeOf(r.body)) throw new Error('Khong tai duoc anh (HTTP ' + r.status + ')');
      fs.writeFileSync(path.join(IMG_DIR, id + '.img'), r.body);
      return r.body;
    });
  }
  function itemLine(it, i) {
    return (i + 1) + '. ' + it.name + (it.spare ? ' (dự phòng)' : '') + (it.spec ? ' (' + it.spec + ')' : '') + (it.qty ? ' x ' + it.qty : '') + (it.unit ? ' ' + it.unit : '') + stockLine(it);
  }
  const BOT_TAG = process.env.ZALO_BOT_TAG != null ? process.env.ZALO_BOT_TAG : '(Thử nghiệm) ';
  const BUYER = process.env.ZALO_BUYER_NAME || 'Chú 9';
  function missingItems(doc) { return (doc.items || []).filter(function (it) { return it.stock && (it.stock.st === 'het' || it.stock.st === 'thieu' || it.stock.st === 'khong'); }); }
  function buyLine(doc) {
    const stocked = (doc.items || []).filter(function (it) { return it.stock && (it.stock.st === 'co' || it.stock.st === 'thieu'); });
    const warehouse = stocked.length ? '\nNhờ thủ kho kiểm tra và cấp các mục có tồn kho đúng mã, quy cách và số lượng; báo lại trên nhóm sau khi cấp.' : '';
    const miss = missingItems(doc); if (!miss.length) return warehouse;
    return warehouse + '\nCó ' + miss.length + ' mục thiếu, hết hoặc chưa tìm thấy mã trong kho. @' + BUYER + ' kiểm tra các mục này và đặt phần còn thiếu giúp nhé; mục chưa rõ mã cần thủ kho xác nhận trước khi đặt.';
  }
  function summaryText(doc) {
    const t0 = summaryCore(doc);
    if (!t0) return '';
    const who = doc.fromName ? '@' + doc.fromName + ' ' : '';
    return BOT_TAG + who + t0;
  }
  function summaryCore(doc) {
    const n = (doc.items || []).length;
    if (doc.intent === 'khac' || doc.status === 'ignored') return '';
    if (doc.intent === 'hoi') {
      if (!n) return '';
      let t = 'Tra cứu tồn kho:';
      doc.items.slice(0, 8).forEach(function (it, i) { t += '\n' + (i + 1) + '. ' + it.name + (it.stock ? stockLine(it).replace(/^ → /, ' — ') : ' — chưa có dữ liệu kho'); });
      if (missingItems(doc).length) t += '\nCần đặt thì nhắn: @Bot mua <tên hàng> <số lượng> <mã công trình>.';
      return t;
    }
    if (doc.status === 'applied' && doc.applied) {
      let t = 'Đã ghi ĐỀ XUẤT MUA ' + doc.id + ' (' + n + ' mục) vào VT:';
      (doc.items || []).slice(0, 8).forEach(function (it, i) { t += '\n' + itemLine(it, i); });
      t += '\nCông trình: ' + (doc.orderCode || (doc.items[0] && doc.items[0].orderCode) || '') + '. Đã lập phiếu đề nghị mua ' + doc.applied.purchaseId + ' (chờ duyệt).';
      return t + buyLine(doc);
    }
    if (doc.intent === 'mua' && n && !(doc.items || []).every(function (it) { return it.orderId; })) return 'Đã đọc đề xuất MUA ' + doc.id + ' nhưng chưa rõ công trình nào. Anh/chị nhắn lại kèm mã đơn (ví dụ 2026-191), hoặc thủ kho chọn công trình trên web.' + (function () { let t = ''; (doc.items || []).slice(0, 8).forEach(function (it, i) { t += '\n' + itemLine(it, i); }); return t; })() + buyLine(doc);
    const kind = doc.intent === 'mua' ? 'MUA' : (doc.intent === 'xuat' ? 'XUẤT KHO' : 'chưa rõ MUA hay XUẤT');
    let t = 'Đã nhận yêu cầu ' + kind + ' ' + doc.id + (n ? ' gồm ' + n + ' mục:' : ': chưa đọc được mục nào, thủ kho sẽ xem tin gốc.');
    (doc.items || []).slice(0, 8).forEach(function (it, i) { t += '\n' + itemLine(it, i); });
    if (n > 8) t += '\n… và ' + (n - 8) + ' mục nữa';
    if (doc.orderCode) t += '\nCông trình: ' + doc.orderCode;
    return t + buyLine(doc) + '\nChờ thủ kho xử lý.';
  }


  /* ---------------- HOI NHANH BANG AI (chi tra loi tu du lieu nha may) ---------------- */
  function askSnapshot(q) {
    const O = ctx.loadColl('orders'), T = ctx.loadColl('tasks'), P = ctx.loadColl('purchase');
    const ord = [], mats = [];
    Object.keys(O).forEach(function (id) {
      const o = O[id]; if (!o || o.legacy) return;
      const its = (o.items || []).filter(function (i) { return i && String(i.name || '').trim(); });
      if (its.length && its.every(function (i) { return i.status === 'ĐÃ GIAO'; })) return;
      let due = ''; (o.progressSnapshots || []).forEach(function (sn) { if (sn && sn.deliveryDate && (!due || sn.deliveryDate < due)) due = sn.deliveryDate; });
      let have = 0, need = 0;
      (o.materials || []).forEach(function (m) {
        if (!m || isSec(m) || !String(m.name || '').trim()) return;
        if (/da co|da nhan|da mua|nhap kho|du kho|co tai kho/.test(stripD(m.status || ''))) have++;
        else { need++; if (mats.length < 240) mats.push((o.code || id) + ': ' + String(m.name).replace(/\s+/g, ' ').slice(0, 70) + (m.spec ? ' ' + m.spec : '') + ' | ' + (m.qty != null ? m.qty : '') + ' ' + (m.unit || '') + ' | ' + (m.status || 'chưa xem') + (m.reqDate ? ' | cần ' + m.reqDate : '') + (m.supplier ? ' | NCC ' + m.supplier : '')); }
      });
      ord.push((o.code || id) + (o.dept === 'dien' ? ' [Điện]' : ' [Cơ khí]') + ' | ' + String(o.customerInfo || '').replace(/\s+/g, ' ').slice(0, 60) + ' | giao ' + (due ? due.slice(0, 10) : '?') + ' | hạng mục: ' + its.map(function (i) { return String(i.name).slice(0, 30) + '(' + (i.status || '-') + ')'; }).join('; ').slice(0, 220) + ' | VT: đã có ' + have + ', cần ' + need);
    });
    const tasks = [];
    Object.keys(T).forEach(function (id) { const x = T[id]; if (x && x.status !== 'Xong' && tasks.length < 120) tasks.push((x.code || '') + ': ' + String(x.title || '').slice(0, 70) + ' | ' + (x.who || 'chưa có người') + (x.team ? ' (' + x.team + ')' : '') + (x.date ? ' | hạn ' + x.date : '') + ' | ' + (x.status || '')); });
    const prs = Object.keys(P).sort().slice(-15).map(function (id) { const x = P[id]; return id + ' | ' + (x.status || '') + ' | ' + (x.date || '') + ' | ' + ((x.lines || []).length) + ' dòng | ' + (x.by || ''); });
    let stock = [], kinfo = '';
    try {
      const K = ctx.loadColl('kho'), kr = khoRows();
      kinfo = ['cokhi', 'dien'].map(function (k) { const d = K[k]; return d && d.rows ? (d.name || k) + ' ' + d.rows.length + ' dòng, cập nhật ' + (d.at || '?') : ''; }).filter(Boolean).join('; ');
      const kx = {}; kr.forEach(function (r) { kx[r.wh + '|' + r.c] = r; });
      stock = RULES.stockMatch(q, '', kr, true).map(function (x) { const r = kx[x.wh + '|' + x.c] || x; return (x.c ? x.c + ' · ' : '') + x.n + ' | còn dùng được ' + x.q + ' ' + (x.u || '') + (r.h ? ' (tồn MISA ' + r.q0 + ', đã giữ ' + r.h + ' cho đơn chưa giao)' : '') + ' | ' + x.wh; });
    } catch (e) {}
    return 'ĐƠN ĐANG LÀM (' + ord.length + '):\n' + ord.join('\n') + '\n\nVẬT TƯ CẦN MUA / CHƯA CÓ (' + mats.length + ' dòng đầu):\n' + mats.join('\n') + '\n\nVIỆC ĐANG MỞ (' + tasks.length + '):\n' + tasks.join('\n') + '\n\nPHIẾU ĐỀ NGHỊ MUA GẦN ĐÂY:\n' + prs.join('\n') + '\n\nTỒN KHO (MISA: ' + (kinfo || 'chưa có dữ liệu kho') + ') — dòng khớp câu hỏi:\n' + (stock.length ? stock.join('\n') : '(máy tra không thấy dòng nào khớp tên/mã trong câu hỏi)');
  }
  function aiAsk(q, history) {
    const c = cfg();
    if (c.aiMock) return Promise.resolve({ answer: '[thử] ' + q, usage: { input: 0, output: 0, usd: 0 } });
    if (!c.aiKey) return Promise.reject(new Error('Chua co ANTHROPIC_API_KEY'));
    const msgs = [];
    (Array.isArray(history) ? history : []).slice(-6).forEach(function (h) {
      const role = h && h.role === 'assistant' ? 'assistant' : 'user'; const text = String((h && h.text) || '').slice(0, 800);
      if (!text) return;
      if (!msgs.length && role !== 'user') return;
      if (msgs.length && msgs[msgs.length - 1].role === role) { msgs[msgs.length - 1].content += '\n' + text; return; }
      msgs.push({ role: role, content: text });
    });
    if (msgs.length && msgs[msgs.length - 1].role === 'user') msgs.pop();
    msgs.push({ role: 'user', content: q });
    const sys = 'Bạn là trợ lý hỏi đáp của Nhà máy Phương Quân (cơ khí và điện), trả lời cho anh Quốc (chủ) và nhân viên. Hôm nay là ' + vnToday() + '. Chỉ dựa vào DỮ LIỆU NHÀ MÁY bên dưới; không bịa; nếu dữ liệu không có thì nói rõ "không có trong dữ liệu". Hỏi kho còn/không: chỉ dựa vào mục TỒN KHO; có dòng khớp thì nêu mã, tên, số tồn, kho; không có dòng khớp thì nói "máy tra kho không thấy" (KHÔNG khẳng định kho không có) và nhắc ghi rõ mã (ví dụ UCP212) hoặc nhờ thủ kho kiểm. Trả lời tiếng Việt, ngắn gọn, đi thẳng vào ý, dạng gạch đầu dòng nếu có nhiều mục, kèm số liệu. Khi nhắc đơn thì viết mã dạng 2026-187. Không dùng bảng markdown.';
    const payload = { model: c.model, max_tokens: 900, system: [{ type: 'text', text: sys }, { type: 'text', text: 'DỮ LIỆU NHÀ MÁY (lúc này):\n' + askSnapshot(q).slice(0, 60000), cache_control: { type: 'ephemeral' } }], messages: msgs };
    return request(c.aiBase + '/v1/messages', { method: 'POST', timeout: 60000, headers: { 'content-type': 'application/json', 'x-api-key': c.aiKey, 'anthropic-version': '2023-06-01' }, body: JSON.stringify(payload) }).then(function (r) {
      const j = jsonOf(r);
      if (r.status !== 200 || !j) throw new Error('AI loi HTTP ' + r.status + ': ' + r.body.toString('utf8').slice(0, 200));
      let txt = ''; (j.content || []).forEach(function (b2) { if (b2 && b2.type === 'text') txt += b2.text; });
      const u = j.usage || {}; const pr = priceOf(c.model);
      const inTok = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) * 1.25 + (u.cache_read_input_tokens || 0) * 0.1;
      return { answer: txt.trim() || '(AI không trả lời)', usage: { input: u.input_tokens || 0, output: u.output_tokens || 0, usd: Math.round(((inTok * pr.i + (u.output_tokens || 0) * pr.o) / 1e6) * 100000) / 100000 } };
    });
  }

  /* ---------------- Yeu cau MUA: tu dien vao VT cua don + lap phieu de nghi mua ---------------- */
  function stripD(x) { return String(x == null ? '' : x).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase(); }
  function vnToday() { return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10); }
  function keysOf(o) {
    const seen = {};
    return (o.materials || []).map(function (m) {
      const base = o.id + '|' + stripD(m.name || '') + '|' + stripD(m.spec || '');
      seen[base] = (seen[base] || 0) + 1;
      return base + '|' + seen[base];
    });
  }
  function isSec(m) { return !!(m && (m.section === true || (m.no && /^[IVXLC]+$/.test(String(m.no)) && !m.qty && !m.unit))); }
  function nextPrId(P) {
    const y = new Date().getFullYear(); let mx = 0;
    Object.keys(P).forEach(function (id) { const m = /^DN-(\d{4})-(\d+)$/.exec(id); if (m && +m[1] === y) mx = Math.max(mx, +m[2]); });
    return 'DN-' + y + '-' + ('00' + (mx + 1)).slice(-3);
  }
  /* ---------------- Doan cong trinh theo TEN KHACH ("htx thuong nhat" -> 2026-076) ---------------- */
  const CUST_STOP = ['htx', 'hop', 'tac', 'xa', 'cty', 'cong', 'ty', 'tnhh', 'cp', 'co', 'phan', 'so', 'nha', 'may', 'mr', 'anh', 'chi', 'ong', 'ba'];
  const ELEC_RX = /(bien tan|mccb|aptomat|contactor|khoi dong tu|role|relay|plc|hmi|tu dien|nut nhan|den bao|cap dien|day dien|cam bien|encoder)/;
  function resolveHint(it) {
    const ws = stripD(it.who || '').replace(/[^a-z0-9]+/g, ' ').split(' ').filter(function (w) { return w.length >= 2 && CUST_STOP.indexOf(w) < 0; });
    if (!ws.length) return null;
    const O = ctx.loadColl('orders'); let hits = [];
    Object.keys(O).forEach(function (id) {
      const o = O[id]; if (!o || o.legacy) return;
      const hay = stripD((o.customerInfo || '') + ' ' + (o.items || []).map(function (i) { return (i && i.name) || ''; }).join(' '));
      if (ws.every(function (w) { return hay.indexOf(w) >= 0; })) hits.push(o);
    });
    if (!hits.length) return null;
    const elec = ELEC_RX.test(stripD(String(it.name || '') + ' ' + String(it.spec || '')));
    const byDept = hits.filter(function (o) { return elec ? o.dept === 'dien' : o.dept !== 'dien'; });
    if (byDept.length) hits = byDept;
    if (hits.length > 1) {
      const live = hits.filter(function (o) { const its = (o.items || []).filter(function (i) { return i && String(i.name || '').trim(); }); return !(its.length && its.every(function (i) { return i.status === 'ĐÃ GIAO'; })); });
      if (live.length) hits = live;
    }
    if (hits.length > 1) { // hoa nhau: chon don co vat tu giong ten vat tu dang xin
      const qw = stripD(String(it.name || '')).replace(/[^a-z0-9]+/g, ' ').split(' ').filter(function (w) { return w.length >= 3; });
      const sc = hits.map(function (o) { const mh = stripD((o.materials || []).map(function (m) { return (m && m.name) || ''; }).join(' ')); return qw.filter(function (w) { return mh.indexOf(w) >= 0; }).length; });
      const mx = Math.max.apply(null, sc);
      if (mx > 0 && sc.filter(function (x) { return x === mx; }).length === 1) return { pick: hits[sc.indexOf(mx)] };
      return { cands: hits.map(function (o) { return o.code || o.id; }) };
    }
    return hits.length === 1 ? { pick: hits[0] } : null;
  }
  function resolveItems(doc) {
    (doc.items || []).forEach(function (it) {
      if (it.orderId) return;
      const r = it.who ? resolveHint(it) : null;
      if (r && r.pick) { it.orderCode = r.pick.code || r.pick.id; it.orderId = r.pick.id; it.hintResolved = true; }
      else if (r && r.cands) { it.hintCands = r.cands.slice(0, 6); }          // khach co nhieu don: de thu kho chon, KHONG tu lay ma chung
      else if (it.fallback) { it.orderCode = it.fallback; it.orderId = orderIdByCode(it.fallback); }
    });
    if (doc.parse && doc.parse.by === 'rule') {
      const allId = doc.items.length > 0 && doc.items.every(function (i) { return i.orderId; });
      const okAll = doc.intent === 'mua' && allId && doc.items.every(function (i) { return i.qty > 0; }) && !doc.parse.unsure;
      doc.parse.level = okAll ? 'cao' : 'thap';
      if (allId) doc.parse.notes = (doc.parse.notes || []).filter(function (n) { return n.indexOf('chưa rõ công trình') < 0; });
    }
  }

  /* ---------------- Ton kho (so sanh co / khong) ---------------- */
  // 08d: so luong da giu cho don chua giao (m.khoHold do app ghi; bo dong da bam Da xuat kho)
  function khoHeldMap() {
    const O = ctx.loadColl('orders'), h = {};
    Object.keys(O).forEach(function (id) {
      const o = O[id]; if (!o || o.legacy || o.shop) return;
      const its = (o.items || []).filter(function (i) { return i && i.status; });
      if (its.length && its.every(function (i) { return i.status === 'ĐÃ GIAO'; })) return;
      (o.materials || []).forEach(function (m) {
        const k = m && m.khoHold; if (!k || m.khoOut || !/^(da co|co tai kho)/.test(stripD(m.status || '').trim())) return;
        const key = String(k.wh || '') + '|' + String(k.c || ''); h[key] = (h[key] || 0) + (Number(k.q) || 0);
      });
    });
    return h;
  }
  function khoRows() {
    const K = ctx.loadColl('kho'); let rows = []; const H = khoHeldMap();
    ['cokhi', 'dien'].forEach(function (k) { const d = K[k]; if (d && d.rows) { const wh = d.name || (k === 'dien' ? 'Kho Tổ Điện' : 'Kho Cơ Khí'); d.rows.forEach(function (r) { const w2 = r.wh || wh, hq = H[w2 + '|' + (r.c || '')] || 0; rows.push({ c: r.c, n: r.n, u: r.u, q: (Number(r.q) || 0) - hq, q0: r.q, h: hq, wh: w2 }); }); } });
    return rows;
  }
  function stockFor(it, rows) {
    if (!rows || !rows.length) return null;
    const c = RULES.stockMatch(it.name, it.spec, rows);
    const have = c.filter(function (x) { return x.q > 0; });
    const best = have[0] || c[0], qty = Number(String(it.qty || '').replace(',', '.'));
    const unitMatch = best && (!it.unit || stripD(it.unit).trim() === stripD(best.u).trim());
    const insufficient = best && best.q > 0 && qty > 0 && unitMatch && Number(best.q) < qty;
    return { st: insufficient ? 'thieu' : (have.length ? 'co' : (c.length ? 'het' : 'khong')), shortage: insufficient ? qty - Number(best.q) : 0, compared: !!(qty > 0 && unitMatch), c: (best ? [best] : []).map(function (x) { return { c: x.c, n: x.n, u: x.u, q: x.q, wh: x.wh }; }) };
  }
  function attachStock(doc) {
    const rows = khoRows(); doc.khoRows = rows.length;
    (doc.items || []).forEach(function (it) { it.stock = stockFor(it, rows); });
  }
  function stockLine(it) {
    const s = it.stock; if (!s) return '';
    if (s.st === 'khong') return ' → kho: không thấy';
    const b = s.c[0]; const tag = b ? (b.n + ' · ' + b.q + ' ' + (b.u || '') + ' (' + String(b.wh || '').replace(/^Kho\s*/i, '') + ')') : '';
    if (s.st === 'thieu') return ' → kho CÓ NHƯNG THIẾU: ' + tag + '; cần thêm ' + s.shortage + ' ' + (b.u || '');
    return s.st === 'co' ? ' → kho CÓ: ' + tag + (s.compared ? '; đủ số lượng yêu cầu' : '; thủ kho xác nhận số lượng/đơn vị trước khi cấp') : ' → kho hết: ' + tag;
  }
  function applyBuy(doc, itemsOverride) {
    const items = (itemsOverride || doc.items || []).filter(function (it) { return it && String(it.name || '').trim(); }).map(function (it) {
      if (it.spare && !/d[ựu] ph[òo]ng/i.test(it.name)) it = Object.assign({}, it, { name: String(it.name).trim() + ' (dự phòng)' });
      return it;
    });
    if (!items.length) throw new Error('Chua co dong vat tu nao');
    items.forEach(function (it) { if (!it.orderId) throw new Error('Dong "' + it.name + '" chua co cong trinh'); });
    const O = ctx.loadColl('orders'); const P = ctx.loadColl('purchase');
    items.forEach(function (it) { if (!O[it.orderId]) throw new Error('Khong thay don ' + it.orderId); });
    const when = new Date(Date.now() + 7 * 3600 * 1000).toISOString();
    const stamp = when.slice(8, 10) + '/' + when.slice(5, 7) + ' ' + when.slice(11, 16);
    const who = doc.fromName || doc.requester || 'Zalo';
    const touched = {}; const plines = []; const applied = { at: Date.now(), orders: [], purchaseId: '' };
    items.forEach(function (it) {
      const o = O[it.orderId];
      o.materials = o.materials || [];
      const qty = (it.qty === '' || it.qty == null || !isFinite(Number(it.qty))) ? null : Number(it.qty);
      const need = it.needDate || doc.needDate || '';
      const noteTxt = (it.spare ? 'DỰ PHÒNG · ' : '') + 'Zalo ' + who + ' ' + stamp + (doc.note ? ' - ' + doc.note : '') + (it.note ? ' - ' + it.note : '');
      let rec = touched[o.id]; if (!rec) { rec = touched[o.id] = { orderId: o.id, added: [], updated: [] }; applied.orders.push(rec); }
      let idx = -1;
      for (let i = 0; i < o.materials.length; i++) { const m = o.materials[i]; if (m && !isSec(m) && stripD(String(m.name || '').trim()) === stripD(String(it.name).trim())) { idx = i; break; } }
      if (idx >= 0) {
        const m = o.materials[idx];
        rec.updated.push({ name: m.name, spec: m.spec || '', prev: { status: m.status == null ? null : m.status, qty: m.qty == null ? null : m.qty, note: m.note == null ? null : m.note, reqDate: m.reqDate == null ? null : m.reqDate, reqSrc: m.reqSrc == null ? null : m.reqSrc } });
        m.status = 'Yêu cầu đặt';
        if ((m.qty == null || m.qty === '') && qty) m.qty = qty;
        m.note = m.note ? (m.note + ' | ' + noteTxt) : noteTxt;
        if (need && !m.reqDate) { m.reqDate = need; m.reqSrc = 'app'; }
      } else {
        const nm = { no: '', name: String(it.name).trim(), spec: String(it.spec || '').trim() || null, unit: String(it.unit || '').trim() || null, qty: qty || null, status: 'Yêu cầu đặt', supplier: null, issuedTo: null, note: noteTxt, reqDate: need || null, reqSrc: need ? 'app' : null, fromZalo: doc.id };
        o.materials.push(nm);
        rec.added.push({ name: nm.name, spec: nm.spec || '' });
      }
    });
    items.forEach(function (it) {
      const o = O[it.orderId]; const ks = keysOf(o); let key = '', idx = -1;
      for (let i = o.materials.length - 1; i >= 0; i--) { if (stripD(String(o.materials[i].name || '').trim()) === stripD(String(it.name).trim())) { idx = i; break; } }
      if (idx >= 0) key = ks[idx];
      plines.push({ key: key, orderId: o.id, code: o.code || '', name: String(it.name).trim(), spec: String(it.spec || '').trim(), unit: String(it.unit || '').trim(), qty: (it.qty === '' || it.qty == null || !isFinite(Number(it.qty))) ? null : Number(it.qty) });
    });
    const first = O[items[0].orderId];
    const prId = nextPrId(P);
    const needAll = doc.needDate || (items.map(function (it) { return it.needDate; }).filter(Boolean).sort()[0]) || '';
    P[prId] = { id: prId, dept: first && first.dept === 'dien' ? 'dien' : 'cokhi', date: vnToday(), by: who, supplier: '', needDate: needAll, note: 'Tu dong tu Zalo ' + doc.id + (doc.note ? ' - ' + doc.note : ''), status: 'Chờ duyệt', at: Date.now(), lines: plines, fromZalo: doc.id };
    ctx.saveColl('orders', O); ctx.saveColl('purchase', P);
    applied.purchaseId = prId;
    doc.applied = applied; doc.status = 'applied'; doc.items = items;
    return doc;
  }
  function undoBuy(doc) {
    const a = doc.applied; if (!a) throw new Error('Yeu cau nay chua duoc tu dien');
    const O = ctx.loadColl('orders'); const P = ctx.loadColl('purchase');
    (a.orders || []).forEach(function (rec) {
      const o = O[rec.orderId]; if (!o || !o.materials) return;
      (rec.added || []).forEach(function (ad) {
        const i = o.materials.findIndex(function (m) { return m && m.fromZalo === doc.id && stripD(m.name) === stripD(ad.name); });
        if (i >= 0) o.materials.splice(i, 1);
      });
      (rec.updated || []).forEach(function (up) {
        const m = o.materials.find(function (x) { return x && !isSec(x) && stripD(String(x.name || '').trim()) === stripD(String(up.name || '').trim()); });
        if (m) { Object.keys(up.prev).forEach(function (k) { m[k] = up.prev[k]; }); }
      });
    });
    if (a.purchaseId && P[a.purchaseId]) { if (P[a.purchaseId].status === 'Chờ duyệt') delete P[a.purchaseId]; else P[a.purchaseId].status = 'Huỷ'; }
    ctx.saveColl('orders', O); ctx.saveColl('purchase', P);
    doc.status = 'undone'; doc.undoneAt = Date.now();
    return doc;
  }


  /* ---------------- DOC BAN VE (PDF / anh) bang AI -> bang boc tach + danh sach cum cho TD ---------------- */
  const DRAW_SCHEMA = {
    type: 'object',
    properties: {
      title: { type: 'string' },
      machine_type: { type: 'string' },
      pages: { type: 'array', items: { type: 'object', properties: { page: { type: 'number' }, kind: { type: 'string', enum: ['liet_ke', 'dien_giai', 'khac'] }, title: { type: 'string' } }, required: ['page', 'kind', 'title'], additionalProperties: false } },
      steel: { type: 'array', items: { type: 'object', properties: { profile: { type: 'string' }, code: { type: 'string' }, length_mm: { type: 'number' }, qty: { type: 'number' }, page: { type: 'number' }, conf: { type: 'number' }, note: { type: 'string' } }, required: ['profile', 'code', 'length_mm', 'qty', 'page', 'conf', 'note'], additionalProperties: false } },
      steel_recap: { type: 'array', items: { type: 'object', properties: { profile: { type: 'string' }, bars_stated: { type: 'number' }, page: { type: 'number' } }, required: ['profile', 'bars_stated', 'page'], additionalProperties: false } },
      plates: { type: 'array', items: { type: 'object', properties: { thickness_mm: { type: 'number' }, width_mm: { type: 'number' }, length_mm: { type: 'number' }, qty: { type: 'number' }, nham: { type: 'boolean' }, code: { type: 'string' }, page: { type: 'number' }, conf: { type: 'number' }, note: { type: 'string' } }, required: ['thickness_mm', 'width_mm', 'length_mm', 'qty', 'nham', 'code', 'page', 'conf', 'note'], additionalProperties: false } },
      parts: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, spec: { type: 'string' }, qty: { type: 'number' }, unit: { type: 'string' }, page: { type: 'number' }, conf: { type: 'number' }, note: { type: 'string' } }, required: ['name', 'spec', 'qty', 'unit', 'page', 'conf', 'note'], additionalProperties: false } },
      components: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, spec: { type: 'string' }, qty: { type: 'number' }, kind: { type: 'string', enum: ['gia_cong', 'lap_rap', 'khac'] }, page: { type: 'number' } }, required: ['name', 'spec', 'qty', 'kind', 'page'], additionalProperties: false } }
    },
    required: ['title', 'machine_type', 'pages', 'steel', 'steel_recap', 'plates', 'parts', 'components'], additionalProperties: false
  };
  const DRAW_SYSTEM = 'Bạn là kỹ sư dự toán vật tư cơ khí của Nhà máy Phương Quân. Nhiệm vụ: đọc bản vẽ gia công (PDF hoặc ảnh) và bóc tách vật tư CHÍNH XÁC để mua hàng và lập việc sản xuất. Quy tắc bắt buộc:\n' +
    '1. Đọc từng trang. Ghi vào pages: kind = "liet_ke" nếu trang có bảng khối lượng / bảng chi tiết / ghi chú liệt kê vật tư (VD "HH10-12 x 3950 x 2 cây", "tôn 10mm x 4 tấm"); "dien_giai" nếu chỉ là hình vẽ diễn giải; "khac" cho trang bìa, tiêu chuẩn.\n' +
    '2. Chỉ lấy số liệu ở trang/khung LIỆT KÊ. KHÔNG suy diễn kích thước từ hình vẽ để tạo danh sách.\n' +
    '3. steel (thép hình/thép hộp): mỗi dòng cắt một thanh: profile chuẩn hóa (I250, I150, U80, U200, V50 cho thép góc L50x50x5, "Hộp 30x60", "Hộp 30x30"…), code (mã chi tiết nếu có, không có thì chuỗi rỗng), length_mm, qty (nếu ghi "x 2 cây đối xứng" thì qty = 2), page, conf, note.\n' +
    '4. steel_recap: các con số TỔNG mà bản vẽ tự ghi (VD "I250 x 17 cây") để đối chiếu; không cộng hộ.\n' +
    '5. plates (tôn/bản mã): thickness_mm, width_mm và length_mm (0 nếu bản vẽ không ghi), qty (số tấm/chi tiết), nham = true nếu tôn nhám / chống trượt / caro, code, page, conf, note.\n' +
    '6. parts: vật tư mua hoặc chi tiết khác (motor, hộp giảm tốc, vòng bi, gối đỡ, nhông, xích, puly, dây curoa, bu lông…): name, spec, qty, unit, page, conf, note.\n' +
    '7. components: các cụm / chi tiết CHÍNH cần gia công hoặc lắp ráp để lập danh sách việc sản xuất (VD "Trục chính", "Khung đỡ", "Lô chủ động", "Vỏ máy", "Cầu thang"): name, spec (mô tả sơ bộ ngắn: kích thước / vật liệu), qty, kind (gia_cong | lap_rap | khac), page. Gộp chi tiết giống nhau, không liệt kê từng bu lông.\n' +
    '8. KHÔNG bịa. Chữ/số không rõ: bỏ dòng đó hoặc cho conf thấp (< 0.5) và nêu lý do trong note. conf: 1.0 = đọc rất rõ, 0.7 = hơi mờ, dưới 0.5 = đoán.\n' +
    '9. Dùng đơn vị mm cho kích thước. Giữ nguyên mã chi tiết như bản vẽ ghi. Trả lời đúng định dạng JSON yêu cầu, tiếng Việt cho mọi chữ mô tả.';

  function drawCall(contentBlock, fileName, extra) {
    const c = cfg();
    if (c.aiMock) return Promise.resolve({ result: drawMock(), usage: { input: 0, output: 0, usd: 0 }, model: 'mock' });
    if (!c.aiKey) return Promise.reject(new Error('Chưa có ANTHROPIC_API_KEY trên Render'));
    const effort = env('DRAW_EFFORT', 'medium');
    const payload = {
      model: env('DRAW_MODEL', c.model), max_tokens: 24000,
      system: [{ type: 'text', text: DRAW_SYSTEM }],
      messages: [{ role: 'user', content: [contentBlock, { type: 'text', text: 'Bản vẽ: ' + fileName + '. Hãy đọc toàn bộ các trang và bóc tách theo đúng quy tắc.' + (extra || '') }] }],
      output_config: /haiku/.test(env('DRAW_MODEL', c.model)) ? { format: { type: 'json_schema', schema: DRAW_SCHEMA } } : { effort: effort, format: { type: 'json_schema', schema: DRAW_SCHEMA } }
    };
    return request(c.aiBase + '/v1/messages', {
      method: 'POST', timeout: 900000, maxBytes: 32 * 1024 * 1024,
      headers: { 'content-type': 'application/json', 'x-api-key': c.aiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify(payload)
    }).then(function (r) {
      const j = jsonOf(r);
      if (r.status !== 200 || !j) throw new Error('AI lỗi HTTP ' + r.status + ': ' + r.body.toString('utf8').slice(0, 300));
      if (j.stop_reason === 'refusal') throw new Error('AI từ chối đọc nội dung này');
      if (j.stop_reason === 'max_tokens') throw new Error('Bản vẽ quá dài, AI chưa đọc hết. Hãy tách file thành vài phần.');
      let txt = ''; (j.content || []).forEach(function (b) { if (b && b.type === 'text') txt += b.text; });
      txt = txt.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
      let out; try { out = JSON.parse(txt); } catch (e) { throw new Error('AI trả lời không phải JSON'); }
      const u = j.usage || {}; const pr = priceOf(payload.model);
      const inTok = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) * 1.25 + (u.cache_read_input_tokens || 0) * 0.1;
      return { result: out, usage: { input: u.input_tokens || 0, output: u.output_tokens || 0, usd: Math.round(((inTok * pr.i + (u.output_tokens || 0) * pr.o) / 1e6) * 100000) / 100000 }, model: payload.model };
    });
  }
  function drawMock() {
    return {
      title: 'KHUNG CẤP LIỆU MÁY ÉP VIÊN (mẫu thử)', machine_type: 'Khung thép',
      pages: [{ page: 1, kind: 'dien_giai', title: 'Tổng thể' }, { page: 3, kind: 'liet_ke', title: 'Khung đỡ chính I250' }, { page: 19, kind: 'liet_ke', title: 'Sàn, bậc, chiếu nghỉ' }],
      steel: [
        { profile: 'I250', code: 'HH10-10', length_mm: 4984, qty: 3, page: 3, conf: 0.95, note: '' },
        { profile: 'I250', code: 'HH10-11', length_mm: 4984, qty: 1, page: 3, conf: 0.9, note: '' },
        { profile: 'I250', code: 'HH10-13', length_mm: 3950, qty: 2, page: 4, conf: 0.55, note: 'ghi x 2 cây đối xứng, bảng tổng ghi 1' },
        { profile: 'U80', code: 'HH10-25', length_mm: 1207, qty: 1, page: 9, conf: 0.9, note: '' },
        { profile: 'Hộp 30x60', code: '', length_mm: 5800, qty: 13, page: 26, conf: 0.8, note: '' }
      ],
      steel_recap: [{ profile: 'I250', bars_stated: 17, page: 2 }, { profile: 'U80', bars_stated: 6, page: 2 }],
      plates: [
        { thickness_mm: 3, width_mm: 7688, length_mm: 1202, qty: 2, nham: true, code: '', page: 17, conf: 0.85, note: '' },
        { thickness_mm: 10, width_mm: 0, length_mm: 0, qty: 4, nham: false, code: 'BM1', page: 5, conf: 0.6, note: 'không ghi kích thước' }
      ],
      parts: [{ name: 'Bu lông M16', spec: 'x 60', qty: 48, unit: 'bộ', page: 6, conf: 0.8, note: '' }],
      components: [
        { name: 'Khung đỡ chính I250', spec: 'I250 dài 4984, 12 thanh', qty: 1, kind: 'gia_cong', page: 3 },
        { name: 'Sàn tôn nhám 3mm', spec: '7688 x 1202', qty: 2, kind: 'gia_cong', page: 17 },
        { name: 'Cầu thang 2 vế', spec: 'U200, bậc tôn nhám', qty: 1, kind: 'lap_rap', page: 19 },
        { name: 'Lan can', spec: 'Hộp 30x60 / 30x30', qty: 1, kind: 'gia_cong', page: 26 }
      ]
    };
  }
  // Gop ket qua 2 lan doc: dong trung khop -> tin cay cao; dong lech so luong / chi co 1 ben -> danh dau can kiem
  function nz(x) { return stripD0(String(x == null ? '' : x)).replace(/[^a-z0-9]/g, ''); }
  function stripD0(x) { return String(x).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\u0111/gi, 'd').toLowerCase(); }
  function mergeDraw(A, B) {
    if (!B) {
      ['steel', 'plates', 'parts'].forEach(function (k) { (A[k] || []).forEach(function (r) { r.check = (r.conf < 0.7) ? 'thap' : ''; }); });
      A.passes = 1; return A;
    }
    const out = JSON.parse(JSON.stringify(A)); out.passes = 2;
    const keyOf = {
      steel: function (r) { return nz(r.code) ? nz(r.code) + '|' + nz(r.profile) : nz(r.profile) + '|' + Math.round(r.length_mm); },
      plates: function (r) { return Math.round(r.thickness_mm * 10) + '|' + Math.round(r.width_mm) + '|' + Math.round(r.length_mm) + '|' + (r.nham ? 'n' : '') + '|' + nz(r.code); },
      parts: function (r) { return nz(r.name) + '|' + nz(r.spec); }
    };
    ['steel', 'plates', 'parts'].forEach(function (k) {
      const mapB = {}; (B[k] || []).forEach(function (r) { const kk = keyOf[k](r); (mapB[kk] = mapB[kk] || []).push(r); });
      const used = {};
      (out[k] || []).forEach(function (r) {
        const kk = keyOf[k](r), cand = mapB[kk] && mapB[kk].shift();
        if (!cand) { r.check = 'chi1'; r.conf = Math.min(r.conf, 0.5); r.note = (r.note ? r.note + ' · ' : '') + 'lần đọc 2 không thấy dòng này'; return; }
        used[kk] = 1;
        if (Math.abs(cand.qty - r.qty) > 1e-9) { r.check = 'lech'; r.conf = Math.min(r.conf, cand.conf, 0.5); r.note = (r.note ? r.note + ' · ' : '') + 'lần 1 đọc SL ' + r.qty + ', lần 2 đọc SL ' + cand.qty; r.alt_qty = cand.qty; }
        else { r.check = (r.conf < 0.7 || cand.conf < 0.7) ? 'thap' : ''; r.conf = Math.min(r.conf, cand.conf); }
      });
      Object.keys(mapB).forEach(function (kk) { mapB[kk].forEach(function (r) { r.check = 'chi1'; r.conf = Math.min(r.conf, 0.5); r.note = (r.note ? r.note + ' · ' : '') + 'chỉ lần đọc 2 thấy dòng này'; out[k].push(r); }); });
    });
    // cum chinh: hop 2 lan (theo ten)
    const seen = {}; (out.components || []).forEach(function (r) { seen[nz(r.name)] = 1; });
    (B.components || []).forEach(function (r) { if (!seen[nz(r.name)]) { seen[nz(r.name)] = 1; out.components.push(r); } });
    return out;
  }
  const DRAW_JOBS = {};
  function newJobId() { return 'DR-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function gcJobs() { const now = Date.now(); Object.keys(DRAW_JOBS).forEach(function (k) { if (now - DRAW_JOBS[k].at > 3 * 3600 * 1000) delete DRAW_JOBS[k]; }); }
  async function drawRun(job, block, name, careful) {
    try {
      const capUsd = capOf();
      if (capUsd && monthSpend() >= capUsd) throw new Error('Đã dùng hết hạn mức AI tháng này (' + capUsd + ' USD). Nâng AI_MONTH_CAP_USD trên Render nếu cần.');
      job.stage = careful ? 'Đang đọc lần 1/2…' : 'Đang đọc…';
      const p1 = await drawCall(block, name, '');
      addUsage(p1.usage.usd, true);
      let p2 = null, usd = p1.usage.usd;
      if (careful) {
        job.stage = 'Đang đọc lần 2/2 để đối chiếu…';
        p2 = await drawCall(block, name, ' Đây là lần đọc kiểm tra độc lập: đọc lại từng trang từ đầu, cẩn thận từng con số.');
        addUsage(p2.usage.usd, true); usd += p2.usage.usd;
      }
      job.result = mergeDraw(p1.result, p2 && p2.result);
      job.usd = Math.round(usd * 10000) / 10000; job.model = p1.model; job.status = 'done'; job.stage = 'Xong';
      usageAdd(job.ident || { key: 'w:khach', name: '' }, 'draw', job.usd, !!job.owner);
      try { const dc = ctx.loadColl('draw_cache'); dc[job.hash] = { at: Date.now(), name: job.name, result: job.result }; const ks = Object.keys(dc).sort(function (a, b) { return dc[a].at - dc[b].at; }); while (ks.length > 25) delete dc[ks.shift()]; ctx.saveColl('draw_cache', dc); } catch (e2) {}
    } catch (e) { job.status = 'error'; job.error = String((e && e.message) || e); addUsage(0, false); }
  }

  let chain = Promise.resolve();
  function processMessage(x) {
    chain = chain.then(function () { return processOne(x); }).catch(function () {});
    return chain;
  }
  async function processOne(x) {
    const id = nextId();
    const doc = { id: id, at: Date.now(), status: 'draft', source: 'zalo', fromName: x.fromName, fromId: x.fromId, chatId: x.chatId, chatType: x.chatType, text: x.text, hasPhoto: !!x.photoUrl, messageId: x.messageId, items: [], orderCode: '', orderId: '', note: '', ai: null, aiError: '', dept: 'cokhi' };
    saveDoc(id, doc, true);
    let imgBuf = null;
    if (x.photoUrl) {
      try { imgBuf = await downloadPhoto(x.photoUrl, id); doc.photoSaved = true; } catch (e) { doc.photoError = String(e && e.message || e); }
    }
    await analyse(doc, imgBuf, { key: 'z:' + (x.fromId || 'khach'), name: x.fromName || '' }, isOwnerZalo(x.fromId));
    saveDoc(id, doc, true);
    const reply = summaryText(doc);
    if (reply) await sendText(x.chatId, reply);
  }
  // Doc noi dung bang AI (neu co khoa va chua vuot tran thang), khong thi dung quy tac
  async function analyse(doc, imgBuf, ident, owner) {
    const c = cfg(); let parsed = null; ident = ident || { key: 'w:khach', name: '' };
    const capUsd = capOf();
    if (c.aiKey || c.aiMock) {
      const g = gate('msg', ident, owner);
      if (!looksLikeRequest(doc.text, !!imgBuf || !!doc.hasPhoto)) { doc.aiError = ''; doc.skipAi = true; }
      else if (capUsd && monthSpend() >= capUsd) { doc.aiError = 'Da dung het han muc AI thang nay (' + capUsd + ' USD), dung quy tac thay the.'; }
      else if (!g.ok) { doc.aiError = g.reason + ' — hệ thống chỉ tách dòng đơn giản, thủ kho xử lý.'; }
      else if (!rateOk()) { doc.aiError = 'Qua nhieu luot doc AI trong 1 gio, dung quy tac thay the.'; }
      else {
        try {
          const r = await aiParse(doc.text, imgBuf);
          parsed = r.result; doc.ai = { model: r.model, input: r.usage.input, output: r.usage.output, usd: r.usage.usd, at: Date.now() };
          addUsage(r.usage.usd, true); usageAdd(ident, 'msg', r.usage.usd, owner); doc.aiError = '';
        } catch (e) { doc.aiError = String(e && e.message || e); addUsage(0, false); }
      }
    } else doc.aiError = 'Chua co khoa AI - dung quy tac tach dong.';
    if (!parsed) parsed = ruleParse(doc.text);
    doc.orderCode = String(parsed.order_code || '').trim();
    doc.orderId = orderIdByCode(doc.orderCode);
    doc.items = normItems(parsed, doc.orderCode);
    doc.note = String(parsed.note || '').trim();
    doc.intent = (['mua', 'xuat', 'hoi', 'chua_ro', 'khac'].indexOf(parsed.intent) >= 0) ? parsed.intent : (doc.items.length ? 'chua_ro' : 'khac');
    if (!doc.items.length && !String(doc.text || '').trim() && doc.hasPhoto && doc.intent === 'khac') doc.intent = 'chua_ro';
    if (parsed.parse) doc.parse = parsed.parse;
    else {
      // AI doc xong -> doi chieu voi bo quy tac: chi "tin cay cao" (tu dien) khi 2 ben doc giong nhau
      const ru = ruleParse(doc.text || '');
      const sig = function (arr) { return (arr || []).map(function (i) { return (Number(i.qty) || 0) + '|' + String(i.order_code || i.orderCode || '').toUpperCase() + '|' + (i.spare ? 1 : 0); }).sort().join(','); };
      // dong nhac TEN KHACH ("htx thuong nhat") ma bo quy tac thay -> khong de AI lay ma cong trinh chung cua ca tin
      if (ru.items.length === doc.items.length) {
        doc.items.forEach(function (it, i) {
          const r0 = ru.items[i];
          if (r0 && r0.who && !r0.order_code) { it.who = r0.who; it.fallback = it.orderCode || r0.fallback || ''; it.orderCode = ''; it.orderId = ''; }
        });
      }
      const hasText = String(doc.text || '').trim().length > 0;
      const agree = hasText && ru.items.length === doc.items.length && sig(ru.items) === sig(doc.items);
      doc.parse = { by: 'ai', level: agree ? 'cao' : 'thap', notes: [] };
      if (agree) doc.parse.notes.push('AI và quy tắc đọc giống nhau');
      else if (!hasText) doc.parse.notes.push('tin chỉ có ảnh — thủ kho kiểm tra trước khi điền');
      else doc.parse.notes.push('AI đọc ' + doc.items.length + ' dòng, quy tắc đọc ' + ru.items.length + ' dòng, hai bên khác nhau — kiểm tra trước khi điền');
      if (!agree && hasText && ru.items.length) doc.altItems = ru.items.slice(0, 12).map(function (i) { return { name: i.name, qty: i.qty, unit: i.unit, order_code: i.order_code, spare: !!i.spare, note: i.note || '' }; });
    }
    doc.notRequest = doc.intent === 'khac';
    if (doc.intent === 'khac') doc.status = 'ignored'; else if (doc.intent === 'hoi') doc.status = 'answered';
    resolveItems(doc);
    attachStock(doc);
    doc.needDate = /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.need_date || '')) ? String(parsed.need_date) : '';
    if (parsed.requester && !doc.requester) doc.requester = String(parsed.requester).trim();
    // Yeu cau MUA do AI doc va xac dinh duoc cong trinh -> tu dien vao VT + lap de nghi mua
    if (doc.intent === 'mua' && (doc.parse && doc.parse.level === 'cao') && doc.status !== 'applied' && doc.items.length && doc.items.every(function (it) { return it.orderId && it.qty > 0; })) {
      try { applyBuy(doc); } catch (e) { doc.aiError = (doc.aiError ? doc.aiError + ' | ' : '') + 'Khong tu dien duoc: ' + String((e && e.message) || e); }
    }
    return doc;
  }

  /* ---------------- NHAC VIEC TU DONG (qua nhom Zalo) ---------------- */
  function vnNow() { return new Date(Date.now() + 7 * 3600 * 1000); }
  function remindCfg() { const M = ctx.loadColl('zalo_meta'); const r = M.remind || {}; return { on: !!r.on, hour: r.hour == null ? 7 : r.hour, minute: r.minute == null ? 30 : r.minute, chatId: String(r.chatId || ''), lastDate: String(r.lastDate || ''), hold: (r.hold && typeof r.hold === 'object') ? r.hold : {}, week: (r.week && typeof r.week === 'object') ? r.week : {}, buy: (r.buy && typeof r.buy === 'object') ? r.buy : {} }; }
  function remindSave(r) { const M = ctx.loadColl('zalo_meta'); M.remind = r; ctx.saveColl('zalo_meta', M); }
  function seenChats() {
    const out = {}, L = ctx.loadColl('zalo_log'), X = ctx.loadColl('xuathang');
    Object.keys(L).sort().forEach(function (k) { try { const e = extract(L[k].body || {}); if (e.chatId) out[e.chatId] = { id: e.chatId, type: e.chatType, last: e.fromName || (out[e.chatId] && out[e.chatId].last) || '' }; } catch (er) {} });
    Object.keys(X).sort().forEach(function (k) { const d = X[k]; if (d && d.chatId) out[d.chatId] = { id: d.chatId, type: d.chatType || (out[d.chatId] && out[d.chatId].type) || '', last: d.fromName || (out[d.chatId] && out[d.chatId].last) || '' }; });
    const CN = (ctx.loadColl('zalo_meta').chatNames) || {};
    return Object.keys(out).map(function (k) { const c = out[k]; if (CN[c.id]) c.name = String(CN[c.id]); return c; }).concat(chats3());
  }
  function setChatName(id, name) { id = String(id || '').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 80); name = String(name || '').trim().slice(0, 60); if (!id) return false; const M = ctx.loadColl('zalo_meta'); M.chatNames = M.chatNames || {}; if (name) M.chatNames[id] = name; else delete M.chatNames[id]; ctx.saveColl('zalo_meta', M); return true; }
  function dayDiff(iso, today) { const a = Date.parse(String(iso).slice(0, 10) + 'T00:00:00Z'), b = Date.parse(today + 'T00:00:00Z'); return isFinite(a) && isFinite(b) ? Math.round((a - b) / 86400000) : null; }
  function remindParts() {
    const T = ctx.loadColl('tasks'), O = ctx.loadColl('orders'), today = vnToday();
    const done = {}; Object.keys(O).forEach(function (id) { const o = O[id]; const its = ((o && o.items) || []).filter(function (i) { return i && String(i.name || '').trim(); }); if (o && ((its.length && its.every(function (i) { return i.status === 'ĐÃ GIAO'; })) || (o.hold && o.hold.since))) done[id] = 1; });
    const G = { late: [], today: [], soon: [] };
    Object.keys(T).forEach(function (id) {
      const x = T[id]; if (!x || x.status === 'Xong' || !x.date || (x.orderId && done[x.orderId])) return;
      const d = dayDiff(x.date, today); if (d == null) return;
      const rec = { who: x.who || 'Chưa có người', title: String(x.title || '').replace(/\s+/g, ' ').slice(0, 70), code: x.code || '', dept: x.dept === 'dien' ? 'Điện' : 'Cơ khí', d: d };
      if (d < 0) G.late.push(rec); else if (d === 0) G.today.push(rec); else if (d <= 7) G.soon.push(rec);
    });
    const lines = [];
    const sec = function (head, arr, tag) {
      if (!arr.length) return;
      arr.sort(function (a, b) { return (a.who < b.who ? -1 : a.who > b.who ? 1 : a.d - b.d); });
      lines.push(head + ' (' + arr.length + '):');
      arr.slice(0, 45).forEach(function (r) { lines.push('• ' + r.who + ' — ' + r.title + (r.code ? ' [' + r.code + ']' : '') + ' (' + r.dept + ') — ' + tag(r)); });
      if (arr.length > 45) lines.push('… và ' + (arr.length - 45) + ' việc nữa');
      lines.push('');
    };
    sec('⚠️ QUÁ HẠN', G.late, function (r) { return 'trễ ' + Math.abs(r.d) + ' ngày'; });
    sec('⏰ ĐẾN HẠN HÔM NAY', G.today, function () { return 'hôm nay'; });
    sec('📅 TRONG 7 NGÀY TỚI', G.soon, function (r) { return 'còn ' + r.d + ' ngày'; });
    const n = vnNow(), dow = ['Chủ nhật', 'Thứ hai', 'Thứ ba', 'Thứ tư', 'Thứ năm', 'Thứ sáu', 'Thứ bảy'][n.getUTCDay()];
    const head = '📋 NHẮC VIỆC — ' + dow + ' ' + today.slice(8, 10) + '/' + today.slice(5, 7) + '/' + today.slice(0, 4);
    if (!lines.length) return [head + '\nHôm nay không có việc quá hạn hoặc đến hạn trong 7 ngày tới. Chúc cả nhà làm việc tốt!'];
    const parts = []; let cur = head + '\n';
    lines.forEach(function (ln) { if ((cur + ln + '\n').length > 1600) { parts.push(cur.trim()); cur = ''; } cur += ln + '\n'; });
    if (cur.trim()) parts.push(cur.trim());
    return parts;
  }
  async function remindSend(chatId) { const ps = remindParts(); for (let i = 0; i < ps.length; i++) { await sendText(chatId, ps[i]); } return ps.length; }
  let remindBusy = false;
  async function remindTick() {
    if (remindBusy) return; const r = remindCfg(); if (!r.on || !r.chatId) return;
    const n = vnNow(), today = vnToday(); if (r.lastDate === today) return;
    if (n.getUTCHours() * 60 + n.getUTCMinutes() < r.hour * 60 + r.minute) return;
    remindBusy = true;
    try { r.lastDate = today; remindSave(r); await remindSend(r.chatId); } catch (e) {} finally { remindBusy = false; }
  }
  setInterval(function () { remindTick().catch(function () {}); }, 60000);

  function holdParts() {
    const O = ctx.loadColl('orders'), today = vnToday(), L = [];
    Object.keys(O).forEach(function (id) {
      const o = O[id]; if (!o || !o.hold || !o.hold.since || o.legacy || o.dept === 'dien') return;   // 21/12: don Dien tam dung = van de do, khong dua vao bao cao
      const its = (o.items || []).filter(function (i) { return i && String(i.name || '').trim(); });
      if (its.length && its.every(function (i) { return i.status === 'ĐÃ GIAO'; })) return;
      let due = ''; (o.progressSnapshots || []).forEach(function (sn) { const d = sn && sn.deliveryDate ? String(sn.deliveryDate).slice(0, 10) : ''; if (d && (!due || d < due)) due = d; });
      if (o.sched && o.sched.ship) due = String(o.sched.ship).slice(0, 10);
      const title = String((its[0] && its[0].name) || o.customerInfo || '').replace(/\s+/g, ' ').slice(0, 60) + (its.length > 1 ? ' +' + (its.length - 1) + ' hạng mục' : '');
      const cust = String(o.customerInfo || '').split(/[\r\n]+/)[0].replace(/\s+/g, ' ').trim().slice(0, 45);
      L.push({ since: String(o.hold.since).slice(0, 10), code: o.code || id, title: title, cust: cust, dept: o.dept === 'dien' ? 'Điện' : 'Cơ khí', due: due, why: String(o.hold.reason || '').replace(/\s+/g, ' ').slice(0, 100) });
    });
    L.sort(function (a, b) { return a.since < b.since ? -1 : a.since > b.since ? 1 : 0; });
    if (!L.length) return [];
    const fd = function (iso) { return iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4) : ''; };
    const n = vnNow(), dow = ['Chủ nhật', 'Thứ hai', 'Thứ ba', 'Thứ tư', 'Thứ năm', 'Thứ sáu', 'Thứ bảy'][n.getUTCDay()];
    const head = '⏸ ĐƠN ĐANG TẠM DỪNG — kiểm tra lại lịch (' + dow + ' ' + fd(today) + ')\nCó ' + L.length + ' đơn tạm dừng. Bộ phận xem đơn nào đã đủ điều kiện làm lại để lên kế hoạch:';
    const lines = L.map(function (r, i) {
      const d = r.due ? dayDiff(r.due, today) : null;
      return (i + 1) + '. [' + r.code + '] ' + r.title + (r.cust ? ' — ' + r.cust : '') + ' (' + r.dept + ')' + (r.due ? ' — hạn giao ' + fd(r.due) + (d != null && d < 0 ? ' (trễ ' + Math.abs(d) + ' ngày)' : '') : '') + ' — tạm dừng từ ' + fd(r.since) + (r.why ? ' — lý do: ' + r.why : '');
    });
    const parts = []; let cur = head + '\n';
    lines.forEach(function (ln) { if ((cur + ln + '\n').length > 1600) { parts.push(cur.trim()); cur = ''; } cur += ln + '\n'; });
    if (cur.trim()) parts.push(cur.trim());
    return parts;
  }
  function O_count() { const O = ctx.loadColl('orders'); return Object.keys(O).filter(function (k) { return O[k] && O[k].hold && O[k].hold.since && !O[k].legacy; }).length; }
  async function holdSend(chatId) { const ps = holdParts(); for (let i = 0; i < ps.length; i++) { await sendText(chatId, ps[i]); } return ps.length; }
  let holdBusy = false;
  async function holdTick() {
    if (holdBusy) return; const r = remindCfg(), h = r.hold || {}; if (!h.on || !h.chatId) return;
    const n = vnNow(), today = vnToday(); if (n.getUTCDay() !== 1 || h.lastDate === today) return;
    if (n.getUTCHours() * 60 + n.getUTCMinutes() < 7 * 60 + 30) return;
    holdBusy = true;
    try { h.lastDate = today; r.hold = h; remindSave(r); await holdSend(h.chatId); } catch (e) {} finally { holdBusy = false; }
  }
  setInterval(function () { holdTick().catch(function () {}); }, 60000);

  /* ---------------- NHAC MUA VAT TU (dong "Yeu cau dat" co ngay yeu cau), 7:30 sang thu Hai ---------------- */
  function noDau(s) { return String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\u0111/gi, 'd').toLowerCase(); }
  // Loc dong GIONG trang "Vat tu theo ngay yeu cau" tren web (isMatSection / isRealMaterial / matOrders)
  function buyIsSection(l) {
    if (l.section === true) return true;
    const nm = String(l.name == null ? '' : l.name).trim(); if (!nm) return false;
    const hasQty = l.qty !== undefined && l.qty !== null && l.qty !== '' && !isNaN(parseFloat(l.qty));
    if (String(l.unit || '').trim() || hasQty || String(l.spec || '').trim() || String(l.supplier || '').trim()) return false;
    if (/^[0-9IVXLCDM]+([.\- ][0-9IVXLCDM]+)*[.:]?$/i.test(nm)) return true;
    if (/^\d{1,3}$/.test(String(l.no == null ? '' : l.no).trim()) && /[A-Za-z\u00c0-\u1ef9]/.test(nm)) return true;
    const plain = nm.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\u0111/g, 'd').replace(/\u0110/g, 'D');
    return plain.replace(/[^A-Za-z]/g, '').length >= 3 && plain === plain.toUpperCase() && plain !== plain.toLowerCase();
  }
  function buyIsReal(m) {
    if (!m || !String(m.name || '').trim()) return false;
    if (/(^|[^a-z])x{3,}([^a-z]|$)/i.test(String(m.note || ''))) return false;
    if (buyIsSection(m)) return false;
    const raw = String(m.name).trim(), n = noDau(raw);
    if (/van\s*chuyen|lap\s*dat|chuyen\s*giao\s*cong\s*nghe/.test(n)) return false;
    if (/^tien\s*do/.test(n) || /^cum\s*\d*$/.test(n) || (/\d\s*%\s*\)?\s*$/.test(raw) && !/[\(\[]/.test(raw) && (/\)\s*$/.test(raw) || raw.length < 25)) || (/[\)\]]\s*$/.test(raw) && !/[\(\[]/.test(raw) && raw.length < 30) || /^[\d\s%().,\-\u2013\u2014:+]+$/.test(raw) || n.replace(/[^a-z]/g, '').length < 3) return false;
    return true;
  }
  function buyOrderOpen(o) {
    if (!o || o.legacy) return false;
    if (o.shop === true) return true;
    if (o.hold && o.hold.since) return false;
    const its = o.items || [], st = its.map(function (i) { return i && i.status; }).filter(Boolean);
    if (st.length && st.every(function (s) { return s === 'T\u1ea0M HO\u00c3N'; })) return false;
    if (st.length && st.every(function (s) { return s === '\u0110\u00c3 GIAO'; })) return false;
    const named = its.filter(function (i) { return i && String(i.name || '').trim(); });
    return !(named.length && named.every(function (i) { return i.status === 'S\u1ea2N XU\u1ea4T XONG' || i.status === '\u0110\u00c3 GIAO'; }));
  }
  function buyData(today) {
    const O = ctx.loadColl('orders'), G = []; let rows = 0, noDate = 0;
    Object.keys(O).forEach(function (id) {
      const o = O[id]; if (!buyOrderOpen(o)) return;
      const L = [];
      (o.materials || []).forEach(function (m) {
        if (!buyIsReal(m) || !/^\s*yeu cau dat/.test(noDau(m.status))) return;
        const d = String(m.reqDate || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) { noDate++; return; }
        L.push({ m: m, d: d });
      });
      if (!L.length) return;
      L.sort(function (a, b) { return a.d < b.d ? -1 : a.d > b.d ? 1 : 0; });
      let due = ''; (o.progressSnapshots || []).forEach(function (sn) { const x = sn && sn.deliveryDate ? String(sn.deliveryDate).slice(0, 10) : ''; if (x && (!due || x < due)) due = x; });
      if (o.sched && o.sched.ship) due = String(o.sched.ship).slice(0, 10);
      const its = (o.items || []).filter(function (i) { return i && String(i.name || '').trim(); });
      const title = String((its[0] && its[0].name) || (o.shop ? 'Nh\u00e0 x\u01b0\u1edfng' : o.customerInfo) || '').replace(/\s+/g, ' ').trim().slice(0, 55) + (its.length > 1 ? ' +' + (its.length - 1) + ' h\u1ea1ng m\u1ee5c' : '');
      G.push({ code: o.code || id, title: title, due: due, dien: o.dept === 'dien', rows: L, first: L[0].d });
      rows += L.length;
    });
    G.sort(function (a, b) { return a.first < b.first ? -1 : a.first > b.first ? 1 : String(a.code) < String(b.code) ? -1 : 1; });
    return { today: today, G: G, rows: rows, noDate: noDate, late: G.reduce(function (n, g) { return n + g.rows.filter(function (r) { return r.d < today; }).length; }, 0) };
  }
  function buyParts(base) {
    const B = buyData(base || vnToday()); if (!B.rows) return { parts: [], rows: 0, projects: 0, noDate: B.noDate };
    const fd = function (iso) { return iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4) : ''; };
    const dow = ['Ch\u1ee7 nh\u1eadt', 'Th\u1ee9 Hai', 'Th\u1ee9 Ba', 'Th\u1ee9 T\u01b0', 'Th\u1ee9 N\u0103m', 'Th\u1ee9 S\u00e1u', 'Th\u1ee9 B\u1ea3y'][new Date(B.today + 'T00:00:00Z').getUTCDay()];
    const head = '\ud83d\uded2 NH\u1eaeC MUA V\u1eacT T\u01af \u2014 ' + dow + ' ' + fd(B.today) + '\nC\u00f2n ' + B.rows + ' d\u00f2ng "Y\u00eau c\u1ea7u \u0111\u1eb7t", ' + B.G.length + ' c\u00f4ng tr\u00ecnh' + (B.late ? ' (' + B.late + ' d\u00f2ng qu\u00e1 ng\u00e0y y\u00eau c\u1ea7u)' : '') + '. K\u1ebf to\u00e1n ki\u1ec3m tra gi\u00fap.';
    const parts = []; let cur = head, n = 0;
    B.G.forEach(function (g) {
      const gh = '[' + g.code + '] ' + g.title + (g.dien ? ' (\u0110i\u1ec7n)' : '') + (g.due ? ' \u2014 giao ' + fd(g.due) : '');
      g.rows.forEach(function (r, i) {
        const m = r.m, name = String(m.name).replace(/\s+/g, ' ').trim().slice(0, 110), spec = String(m.spec || '').replace(/\s+/g, ' ').trim();
        const sp = spec && noDau(name).indexOf(noDau(spec)) < 0 ? ' (' + (spec.length > 60 ? spec.slice(0, 57) + '\u2026' : spec) + ')' : '';
        const q = (m.qty === undefined || m.qty === null || String(m.qty).trim() === '') ? 'ch\u01b0a ghi SL' + (m.unit ? ' (' + m.unit + ')' : '') : (String(m.qty) + (m.unit ? ' ' + m.unit : ''));
        const d = dayDiff(r.d, B.today);
        const line = (++n) + '. ' + name + sp + ' \u2014 ' + q + ' \u2014 c\u1ea7n ' + fd(r.d) + (d < 0 ? ' (tr\u1ec5 ' + (-d) + ' ng\u00e0y)' : d === 0 ? ' (h\u00f4m nay)' : ' (c\u00f2n ' + d + ' ng\u00e0y)');
        let add = (i === 0 ? '\n\n' + gh : '') + '\n' + line;
        if ((cur + add).length > 1650) { parts.push(cur); cur = gh + (i ? ' (ti\u1ebfp)' : '') + '\n' + line; } else cur += add;
      });
    });
    const foot = '\n\n\u0110\u00e3 mua / \u0111\u00e3 v\u1ec1 th\u00ec \u0111\u1ed5i t\u00ecnh tr\u1ea1ng tr\u00ean web \u0111\u1ec3 bot ng\u1eebng nh\u1eafc.';
    if ((cur + foot).length > 1700) { parts.push(cur); cur = foot.trim(); } else cur += foot;
    parts.push(cur);
    return { parts: parts, rows: B.rows, projects: B.G.length, noDate: B.noDate };
  }
  function buyPatch(p) { const r = remindCfg(), b = r.buy || {}; Object.keys(p).forEach(function (k) { b[k] = p[k]; }); r.buy = b; remindSave(r); }
  // resume = gui tu dong: loi giua chung thi lan sau gui tiep tin con thieu, khong gui lai tin da toi nhom
  async function buySend(chatId, resume) {
    const day = vnToday(); let dv = (remindCfg().buy || {}).delivery;
    if (!resume || !dv || dv.day !== day || dv.chatId !== chatId) { const B = buyParts(); dv = { day: day, chatId: chatId, done: 0, texts: B.parts, rows: B.rows, projects: B.projects }; }
    for (let i = dv.done; i < dv.texts.length; i++) {
      const res = await sendText(chatId, dv.texts[i]);
      if (!sentOk(res)) throw new Error('L\u1ed7i g\u1eedi tin ' + (i + 1) + '/' + dv.texts.length + '. ' + String((res && (res.error || res.raw)) || 'Zalo kh\u00f4ng x\u00e1c nh\u1eadn (ki\u1ec3m tra bot c\u00f2n trong nh\u00f3m)').slice(0, 200));
      dv.done = i + 1; if (resume) buyPatch({ delivery: dv });
    }
    return { parts: dv.done, rows: dv.rows, projects: dv.projects };
  }
  let buyBusy = false;
  async function buyTick() {
    if (buyBusy) return; const b = remindCfg().buy || {}; if (!b.on || !b.chatId || (b.retryAfter && b.retryAfter > Date.now())) return;
    const n = vnNow(), today = vnToday(); if (n.getUTCDay() !== 1 || b.lastDate === today) return;
    if (n.getUTCHours() * 60 + n.getUTCMinutes() < 7 * 60 + 30) return;
    buyBusy = true;
    try { await buySend(b.chatId, true); buyPatch({ lastDate: today, lastError: '', retryAfter: 0 }); }
    catch (e) { buyPatch({ lastError: String((e && e.message) || e), retryAfter: Date.now() + 15 * 60000 }); console.error('Buy reminder failed:', String((e && e.message) || e)); }
    finally { buyBusy = false; }
  }
  setInterval(function () { buyTick().catch(function () {}); }, 60000);

  // ---- 07/12: BAO THIEU VO TU (don Dien) — moi sang 7:45 neu co don qua 10 ngay ke tu ngay nhan don ma Vat tu chua co dong "vo tu" o muc Yeu cau dat tro len ----
  function votuCfg() { const M = ctx.loadColl('zalo_meta'); const v = M.votu || {}; return { on: !!v.on, chatId: String(v.chatId || ''), lastDate: String(v.lastDate || ''), lastError: String(v.lastError || ''), retryAfter: Number(v.retryAfter) || 0, w2: (v.w2 && typeof v.w2 === 'object') ? v.w2 : {} }; }
  function votuPatch(p) { const M = ctx.loadColl('zalo_meta'); const v = M.votu || {}; Object.keys(p).forEach(function (k) { v[k] = p[k]; }); M.votu = v; ctx.saveColl('zalo_meta', M); }
  function votuOk(m) { const st = stripD(m && m.status || '').trim(); return !!st && st !== 'chua xem' && st !== 'check'; }
  function votuRows(today) {
    const O = ctx.loadColl('orders'), out = [];
    Object.keys(O).forEach(function (id) {
      const o = O[id]; if (!o || o.dept !== 'dien' || (o.hold && o.hold.since) || !o.route || !o.route.recv || /DL/i.test(o.code || '')) return;
      const its = (o.items || []).filter(function (i) { return i && String(i.name || '').trim(); });
      if (its.length && its.every(function (i) { return i.status === 'ĐÃ GIAO' || i.status === 'SẢN XUẤT XONG'; })) return;
      const since = -(dayDiff(o.route.recv, today) || 0);
      const s1 = (o.tdSteps || []).filter(function (x) { return x && x.k === 'vo'; })[0], d1 = s1 ? String(s1.moved || s1.due || '') : '';
      const late1 = d1 ? -(dayDiff(d1, today) || 0) : 0;
      if (since < 10 && late1 <= 0) return;
      const vt = (o.materials || []).filter(function (m) { return m && !isSec(m) && stripD(m.name || '').indexOf('vo tu') >= 0; });
      if (vt.some(votuOk)) return;
      out.push({ code: o.code || id, name: String(its[0] ? its[0].name : (o.customerInfo || '')).replace(/\s+/g, ' ').slice(0, 60), recv: o.route.recv, since: since, n: vt.length, late1: late1, d1: d1 });
    });
    out.sort(function (a, b) { return b.since - a.since; });
    return out;
  }
  // 07f: ngày giao của đơn (giống app: sched.ship, nếu không có thì ngày giao gần nhất trong progressSnapshots)
  function rtShip(o, today) {
    if (o.sched && o.sched.ship) return String(o.sched.ship).slice(0, 10);
    const ds = (o.progressSnapshots || []).map(function (x) { return x && x.deliveryDate ? String(x.deliveryDate).slice(0, 10) : ''; }).filter(Boolean);
    if (!ds.length) return '';
    ds.sort(function (a, b) { return dayDiff(a, today) - dayDiff(b, today); });
    return ds[0];
  }
  const RT_T = { vo: 'Thiết kế vỏ tủ và dự toán vật tư', bv: 'Thiết kế bản vẽ', tc: 'Lắp đặt - Thi công tủ điện', lt: 'Kiểm tra tủ', lap: 'Lập trình', hmi: 'Thiết kế giao diện HMI', hc: 'Hoàn công, in bản vẽ, HDVH', rd: 'Ra dây, gá tủ, chạy vận hành, đóng gói' };
  const DIEN_PROD_K = { vo: 1, bv: 1, tc: 1, lt: 1 };
  function dienProdDone(o) { const its = ((o && o.items) || []).filter(function (i) { return i && String(i.name || '').trim(); }); return its.length > 0 && its.every(function (i) { return i.status === 'SẢN XUẤT XONG' || i.status === 'ĐÃ GIAO'; }); }
  function dienNorm(o) { if (!o || !o.tdSteps || !dienProdDone(o)) return o; const c = Object.assign({}, o); c.tdSteps = o.tdSteps.map(function (t) { return (t && !t.na && !t.done && DIEN_PROD_K[t.k]) ? Object.assign({}, t, { done: true }) : t; }); return c; }
  function rtLiveOrders() {
    const O = ctx.loadColl('orders'), out = [];
    Object.keys(O).forEach(function (id) {
      const o = O[id]; if (!o || o.dept !== 'dien' || (o.hold && o.hold.since) || /DL/i.test(o.code || '') || !(o.tdSteps && o.tdSteps.length)) return;
      const its = (o.items || []).filter(function (i) { return i && String(i.name || '').trim(); });
      if (its.length && its.every(function (i) { return i.status === 'ĐÃ GIAO'; })) return;
      out.push({ id: id, o: dienNorm(o), name: String(its[0] ? its[0].name : (o.customerInfo || '')).replace(/\s+/g, ' ').slice(0, 60) });
    });
    return out;
  }
  function rt2wRows(today, sent) {
    const out = [];
    rtLiveOrders().forEach(function (r) {
      const sh = rtShip(r.o, today), l = sh ? dayDiff(sh, today) : null; if (l === null || l < 0 || l > 14) return;
      if (sent && sent[r.id] === sh) return;
      const open = r.o.tdSteps.map(function (x, i) { return x && !x.done && !x.na ? (i + 1) : 0; }).filter(Boolean);
      out.push({ id: r.id, code: r.o.code || r.id, name: r.name, sh: sh, l: l, open: open });
    });
    return out.sort(function (a, b) { return a.l - b.l; });
  }
  function rtWhoRows() {
    const need = { vo: 1, bv: 1, lt: 1, lap: 1, hmi: 1 }, out = [];
    rtLiveOrders().forEach(function (r) {
      const miss = []; r.o.tdSteps.forEach(function (x, i) { if (x && need[x.k] && !x.done && !x.na && !String(x.who || '').trim()) miss.push((i + 1) + '. ' + (RT_T[x.k] || x.t || '')); });
      if (miss.length) out.push({ code: r.o.code || r.id, name: r.name, miss: miss });
    });
    return out;
  }
  function rtLateRows(today) {
    const out = [];
    rtLiveOrders().forEach(function (r) {
      r.o.tdSteps.forEach(function (x, i) {
        if (!x || x.done) return; const e = String(x.moved || x.due || ''); if (!e) return;
        const l = dayDiff(e, today); if (l === null || l >= 0) return;
        out.push({ code: r.o.code || r.id, step: (i + 1) + '. ' + (RT_T[x.k] || x.t || ''), who: String(x.who || '').trim(), late: -l });
      });
    });
    return out.sort(function (a, b) { return b.late - a.late; });
  }
  function votuParts(info) {
    const today = vnToday(), R = votuRows(today), W = rt2wRows(today, votuCfg().w2), H = rtWhoRows(), L = rtLateRows(today);
    if (info) { info.count = R.length + W.length + H.length + L.length; info.w2 = W; }
    if (!R.length && !W.length && !H.length && !L.length) return [];
    const fd = function (iso) { return iso.slice(8, 10) + '/' + iso.slice(5, 7); };
    const lines = ['📣 BÁO VIỆC ĐIỆN ' + fd(today)];
    if (R.length) {
      lines.push('', '🚨 CHƯA ĐẶT VỎ TỦ (' + R.length + ' đơn) — cần đặt tủ sớm nhất:');
      R.forEach(function (r) { lines.push('• ' + r.code + ' — ' + r.name + ' — nhận đơn ' + fd(r.recv) + ', đã ' + r.since + ' ngày' + (r.late1 > 0 ? ', quá hạn thiết kế ' + r.late1 + ' ngày' : '') + (r.n ? ' (có ' + r.n + ' dòng vỏ tủ nhưng chưa "Yêu cầu đặt")' : ' (Vật tư chưa có dòng vỏ tủ)')); });
    }
    if (W.length) {
      lines.push('', '⏰ ĐƠN CÒN 2 TUẦN GIAO (' + W.length + '):');
      W.forEach(function (r) { lines.push('• ' + r.code + ' — ' + r.name + ' — giao ' + fd(r.sh) + ' (còn ' + r.l + ' ngày)' + (r.open.length ? ' — mục chưa xong: ' + r.open.join(', ') : ' — 7 mục đã xong')); });
    }
    if (L.length) {
      lines.push('', '⛔ TRỄ HẠN (' + L.length + ' việc):');
      L.forEach(function (r) { lines.push('• ' + r.code + ' — ' + r.step + ' — ' + (r.who || 'CHƯA CÓ NGƯỜI') + ' — trễ ' + r.late + ' ngày'); });
    }
    if (H.length) {
      lines.push('', '👤 CHƯA SẮP XẾP NGƯỜI (' + H.length + ' đơn):');
      H.forEach(function (r) { lines.push('• ' + r.code + ' — ' + r.name + ': ' + r.miss.join('; ')); });
    }
    lines.push('', 'Xem chi tiết ở tab TD của từng đơn trên web.');
    return [lines.join('\n')];
  }
  async function votuSend(chatId) {
    const info = {}, ps = votuParts(info);
    for (let i = 0; i < ps.length; i++) { const r = await sendText(chatId, ps[i]); if (!sentOk(r)) throw new Error('Zalo không nhận tin: ' + ((r && (r.error || r.raw)) || '').toString().slice(0, 160)); }
    if (ps.length && info.w2 && info.w2.length) { const w2 = votuCfg().w2; info.w2.forEach(function (r) { w2[r.id] = r.sh; }); votuPatch({ w2: w2 }); }
    return ps.length;
  }
  let votuBusy = false;
  async function votuTick() {
    if (votuBusy) return; const v = votuCfg(); if (!v.on || !v.chatId || (v.retryAfter && v.retryAfter > Date.now())) return;
    const n = vnNow(), today = vnToday(); if (v.lastDate === today) return;
    if (n.getUTCHours() * 60 + n.getUTCMinutes() < 7 * 60 + 45) return;
    votuBusy = true;
    try { await votuSend(v.chatId); votuPatch({ lastDate: today, lastError: '', retryAfter: 0 }); }
    catch (e) { votuPatch({ lastError: String((e && e.message) || e), retryAfter: Date.now() + 15 * 60000 }); }
    finally { votuBusy = false; }
  }
  setInterval(function () { votuTick().catch(function () {}); }, 60000);

  /* ---------------- Bot thu 3: bot thiet ke — chi gui nhac viec ve thu Hai. Token: ZALO_BOT3_TOKEN ---------------- */
  function cfg3() {
    const tok = env('ZALO_BOT3_TOKEN', ''), base = env('ZALO_WEBHOOK_SECRET', '');
    const sec = env('ZALO_BOT3_SECRET', '') || (base ? crypto.createHash('sha256').update(base + '|bot3').digest('hex').slice(0, 32) : '');
    return { token: tok, secret: sec };
  }
  function zaloCall3(method, payload) {
    const c = cfg3();
    if (!c.token) return Promise.reject(new Error('Chua co ZALO_BOT3_TOKEN'));
    return request(cfg().apiBase + '/bot' + c.token + '/' + method, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload || {}), timeout: 20000
    }).then(function (r) { return { status: r.status, data: jsonOf(r), raw: r.body.toString('utf8').slice(0, 400) }; });
  }
  function sendText3(chatId, text) { return zaloCall3('sendMessage', { chat_id: String(chatId), text: String(text).slice(0, 1900) }).catch(function (e) { return { error: String(e && e.message || e) }; }); }
  function chats3() {
    const M = ctx.loadColl('zalo_meta'), C = M.chats3 || {}, CN = M.chatNames || {};
    return Object.keys(C).map(function (k) { const c = Object.assign({ bot: 'thiet ke' }, C[k]); if (CN[c.id]) c.name = String(CN[c.id]); return c; });
  }
  function note3(x) {
    const M = ctx.loadColl('zalo_meta'); M.chats3 = M.chats3 || {};
    const isNew = !M.chats3[x.chatId];
    M.chats3[x.chatId] = { id: x.chatId, type: x.chatType || (M.chats3[x.chatId] && M.chats3[x.chatId].type) || '', last: x.fromName || '', at: Date.now() };
    ctx.saveColl('zalo_meta', M); return isNew;
  }
  async function register3() {
    const c = cfg3(); if (!c.token || c.secret.length < 8) return { ok: false, error: 'Chua co token hoac secret bot thiet ke' };
    const r = await zaloCall3('setWebhook', { url: cfg().publicUrl + '/api/zalo/webhook3', secret_token: c.secret });
    return { ok: r.status === 200 && !!(r.data && r.data.ok), zalo: r.data || r.raw };
  }
  if (cfg3().token) setTimeout(function () { register3().then(function (r) { console.log('webhook bot thiet ke: ' + (r.ok ? 'ok' : 'LOI')); }).catch(function (e) { console.error('webhook bot thiet ke loi:', String((e && e.message) || e)); }); }, 5000);

  /* ---------------- 13/12: NHAC TIEN DO CO KHI — thu Hai 7:30 (tk = nhom thiet ke, sx = nhom san xuat). Mac dinh TAT ---------------- */
  const XUONG_KINDS = ['tk', 'sx', 'pt'];
  function xuongCfg(k) { const M = ctx.loadColl('zalo_meta'); const c = (M.xuong || {})[k] || {}; return { on: !!c.on, chatId: String(c.chatId || ''), lastDate: String(c.lastDate || ''), lastError: String(c.lastError || ''), retryAfter: Number(c.retryAfter) || 0, token: String(c.token || '') }; }
  function xuongPatch(k, p) { const M = ctx.loadColl('zalo_meta'); const all = M.xuong || {}; const c = all[k] || {}; Object.keys(p).forEach(function (x) { c[x] = p[x]; }); all[k] = c; M.xuong = all; ctx.saveColl('zalo_meta', M); }
  function xuongOrders(src) {
    const O = src || ctx.loadColl('orders'), out = [];
    Object.keys(O).forEach(function (id) {
      const o = O[id]; if (!o || o.dept === 'dien' || o.shop || o.legacy || (o.hold && o.hold.since)) return;
      const its = (o.items || []).filter(function (i) { return i && String(i.name || '').trim(); });
      if (!its.length || its.every(function (i) { return i.status === 'ĐÃ GIAO'; })) return;
      if (its.every(function (i) { return i.status === 'TẠM HOÃN'; })) return;   // tam hoan ca don: web cung an
      const X = o.tdx || {}, seen = {};
      const rows = its.map(function (i) {
        let key = String(i.name).normalize('NFC').trim().toLowerCase(); seen[key] = (seen[key] || 0) + 1; if (seen[key] > 1) key += '#' + seen[key];
        const t = (X.it || {})[key] || {}, tk = t.tk || {}, h = (X.h || {}).tk || {}, st = i.status || '';
        const done = st === 'SẢN XUẤT XONG' || st === 'ĐÃ GIAO';
        const ok = done || (((o.bvMap || {})[key] || []).length > 0) || i.bv === true || (tk.ok != null ? !!tk.ok : (st === 'ĐANG SẢN XUẤT' || st === 'GIA CÔNG NGOÀI'));
        return { name: String(i.name).trim().replace(/[:\s]+$/, ''), st: st, done: done, ok: ok, who: tk.who != null ? tk.who : (h.who != null ? h.who : 'Minh'), dl: tk.dl || h.dl || '' };
      });
      let due = String((o.sched && o.sched.ship) || '').slice(0, 10);
      if (!due) (o.progressSnapshots || []).forEach(function (sn) { const d = sn && sn.deliveryDate ? String(sn.deliveryDate).slice(0, 10) : ''; if (d && (!due || d < due)) due = d; });
      const code = String(o.code || id);
      const nm = rows[0].name + (rows.length > 1 ? ' +' + (rows.length - 1) + ' hạng mục' : '');
      const cust = String(o.customerInfo || '').split(/[\r\n]+/)[0].split(/\s[-–—]\s/)[0].trim().slice(0, 50);
      out.push({ code: code, dl: /-DL/i.test(code), name: nm, cust: cust, due: due, rows: rows });
    });
    return out.sort(function (a, b) { return (a.dl - b.dl) || String(a.due || '9999').localeCompare(String(b.due || '9999')) || a.code.localeCompare(b.code); });
  }
  function dm(iso) { return iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) : ''; }
  function dueText(due, today) { if (!due) return 'chưa có ngày giao'; const n = dayDiff(due, today); return 'giao ' + dm(due) + (n < 0 ? ' (TRỄ ' + (-n) + ' ngày)' : ' (còn ' + n + ' ngày)'); }
  // chung loai theo chu dau ten thiet bi
  const LOAI_MAY = [['Băng tải', /^băng tải/i], ['Xích tải', /^xích tải/i], ['Vít tải', /^vít tải/i], ['Airlock', /^air ?lock/i], ['Quạt', /^quạt/i], ['Cyclone', /^cyclone/i], ['Máy nghiền', /^máy nghiền/i], ['Búa nghiền', /^búa/i], ['Lưới nghiền', /^lưới/i], ['Buồng đốt / buồng nhiệt', /^buồng/i], ['Trống sấy', /^trống/i], ['Khung đỡ', /^khung/i], ['Đường ống / ống khói', /^(đường ống|ống)/i], ['Máy xé / phóng bao', /^máy (xé|rủ)/i]];
  function tongMay(O) {
    const count = {}; let total = 0, dang = 0, ngoai = 0, chua = 0;
    O.forEach(function (o) {
      o.rows.forEach(function (r) {
        if (r.done || r.st === 'TẠM HOÃN' || r.st === 'GIA CÔNG NGOÀI') return;
        total++; if (r.st === 'ĐANG SẢN XUẤT') dang++; else if (r.st === 'GIA CÔNG NGOÀI') ngoai++; else chua++;
        const n = r.name.normalize('NFC'), hit = LOAI_MAY.filter(function (l) { return l[1].test(n); })[0], k = hit ? hit[0] : 'Thiết bị khác';
        count[k] = (count[k] || 0) + 1;
      });
    });
    const L = ['TỔNG MÁY / THIẾT BỊ CẦN SẢN XUẤT: ' + total, '(đang sản xuất ' + dang + ' · chưa làm ' + chua + ')'];
    Object.keys(count).sort(function (a, b) { return count[b] - count[a] || a.localeCompare(b); }).forEach(function (k) { L.push('• ' + k + ': ' + count[k]); });
    return L.join('\n');
  }

  /* 18/12: NHAC VIEC PHAY TIEN (kind 'pt') — to GC chua xong theo don / hang muc, gui nhom Phay tien bang bot 3, thu Hai 7:30. Mac dinh TAT */
  const PT_RES = { '': 'chưa làm', lam: 'đang làm', phoi: 'chờ phôi / vật tư', tk: 'đợi chỉnh thiết kế' };
  function ptOrders() {
    const O = ctx.loadColl('orders'), out = [];
    const nrm = function (s) { return String(s || '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase(); };
    Object.keys(O).forEach(function (id) {
      const o = O[id]; if (!o || o.dept === 'dien' || o.shop || o.legacy || (o.hold && o.hold.since)) return;
      const jobs = (o.gcJobs || []).filter(Boolean); if (!jobs.length) return;
      const X = o.tdx || {}, items = o.items || [], groups = {}, order = [];
      if (!items.filter(function (i) { return i && String(i.name || '').trim() && i.status !== 'ĐÃ GIAO' && i.status !== 'TẠM HOÃN'; }).length) return;   // đơn đã giao / tạm hoãn hết
      jobs.forEach(function (j) {
        const res = j.result === 'ok' ? 'xong' : (j.result === 'no' ? 'tk' : (j.result || '')); if (res === 'xong') return;
        const it = items.filter(function (i) { return i && nrm(i.name) === nrm(j.item); })[0];
        if (it && (it.status === 'ĐÃ GIAO' || it.status === 'TẠM HOÃN' || it.status === 'GIA CÔNG NGOÀI')) return;
        const k = nrm(j.item) || '(chưa gắn hạng mục)';
        if (!groups[k]) { const t = (X.it || {})[k] || {}; groups[k] = { name: String(j.item || '').trim() || 'Chưa gắn hạng mục', dl: String((t.gc && t.gc.dl) || ((X.h || {}).gc || {}).dl || '').slice(0, 10), jobs: [] }; order.push(k); }
        groups[k].jobs.push({ sheet: String(j.sheet || '').replace(/^(?:PQ\d{2}-\d{2}|\d{4}-\d{2,4})-/, ''), ten: String(j.ten || '').trim(), team: String(j.team || ''), person: String(j.person || '').trim(), res: res });
      });
      if (!order.length) return;
      let due = String((o.sched && o.sched.ship) || '').slice(0, 10);
      if (!due) (o.progressSnapshots || []).forEach(function (sn) { const d = sn && sn.deliveryDate ? String(sn.deliveryDate).slice(0, 10) : ''; if (d && (!due || d < due)) due = d; });
      const code = String(o.code || id), nm = String((items[0] && items[0].name) || '').trim() + (items.length > 1 ? ' +' + (items.length - 1) + ' hạng mục' : '');
      const cust = String(o.customerInfo || '').split(/[\r\n]+/)[0].split(/\s[-–—]\s/)[0].trim().slice(0, 50);
      out.push({ code: code, title: nm + (cust ? ' — ' + cust : ''), due: due, groups: order.map(function (k) { return groups[k]; }) });
    });
    return out.sort(function (a, b) { return String(a.due || '9999').localeCompare(String(b.due || '9999')) || a.code.localeCompare(b.code); });
  }
  function ptText(today) {
    today = today || vnToday();
    const O = ptOrders(), L = [], who = {}, cnt = { '': 0, lam: 0, phoi: 0, tk: 0 }; let nJob = 0, late = 0;
    const days = function (iso) { const n = dayDiff(iso, today); return n < 0 ? 'TRỄ ' + (-n) + ' ngày' : 'còn ' + n + ' ngày'; };
    O.forEach(function (o) {
      const n = o.groups.reduce(function (s, g) { return s + g.jobs.length; }, 0);
      L.push('', '• ' + o.code + ' — ' + (o.due ? 'xuất ' + dm(o.due) + ' (' + days(o.due) + ')' : 'chưa có ngày xuất') + ' — ' + n + ' tờ');
      L.push('   ' + o.title);
      o.groups.forEach(function (g) {
        L.push('   ▸ ' + g.name + (g.dl ? ' · hạn gia công ' + dm(g.dl) + ' (' + days(g.dl) + ')' : ' · chưa có hạn gia công'));
        g.jobs.forEach(function (j) {
          nJob++; cnt[j.res in cnt ? j.res : ''] = (cnt[j.res in cnt ? j.res : ''] || 0) + 1; const w = j.person || 'chưa có thợ'; who[w] = (who[w] || 0) + 1; if (g.dl && g.dl < today) late++;
          L.push('      - ' + j.sheet + (j.ten ? ' ' + j.ten : '') + ' · ' + (j.team ? j.team + ' · ' : '') + w + ' · ' + (PT_RES[j.res] || 'chưa làm'));
        });
      });
    });
    if (!nJob) return { text: '', orders: 0, items: 0 };
    L.push('', '━━━━━━━━━━', 'TỔNG KẾT', '• Chưa xong: ' + nJob + ' tờ GC / ' + O.length + ' đơn', '• Đang làm ' + cnt.lam + ' · chưa làm ' + cnt[''] + ' · chờ phôi/vật tư ' + cnt.phoi + ' · đợi chỉnh thiết kế ' + cnt.tk,
      '• Tờ quá hạn gia công: ' + late, '• Theo thợ: ' + Object.keys(who).map(function (w) { return w + ' ' + who[w]; }).join(' · '));
    return { text: 'VIỆC PHAY TIỆN — ' + dm(today) + '\n' + O.length + ' đơn, ' + nJob + ' tờ gia công chưa xong\n' + L.join('\n'), orders: O.length, items: nJob };
  }
  function ptChartPath() { return path.join(DATA_DIR, 'pt_chart.png'); }
  function ptChart(today) { const list = ptOrders(); return list.length ? REPORT.ptPng(list, today || vnToday()) : null; }
  async function ptSendChart(chatId, day, demo) {
    const png = ptChart(day); if (!png) return;
    fs.writeFileSync(ptChartPath(), png);
    let token = xuongCfg('pt').token; if (!token) { token = crypto.randomBytes(12).toString('hex'); xuongPatch('pt', { token: token }); }
    const url = cfg().publicUrl + '/api/zalo/week/img/pt-' + token + '.png?d=' + vnToday();
    const r = await (cfg3().token ? zaloCall3 : zaloCall)('sendPhoto', { chat_id: String(chatId), photo: url, caption: (demo ? 'DEMO · ' : '') + 'VIỆC PHAY TIỆN — TỜ GC CHƯA XONG' });
    if (!sentOk(r)) throw new Error('Không gửi được ảnh Phay tiện: ' + String((r && r.raw) || '').slice(0, 160));
  }
  function xuongText(kind, today) {
    today = today || vnToday();
    if (kind === 'pt') return ptText(today);
    const O = xuongOrders(), L = []; let nOrd = 0, nItem = 0, dlHead = false;
    const days = function (iso) { const n = dayDiff(iso, today); return n < 0 ? 'trễ ' + (-n) + ' ngày' : 'còn ' + n + ' ngày'; };
    O.forEach(function (o) {
      const rows = o.rows.filter(function (r) { return r.st !== 'TẠM HOÃN' && (kind === 'tk' ? !r.ok : (!r.done && r.st !== 'GIA CÔNG NGOÀI')); });
      if (!rows.length) return;
      nOrd++; nItem += rows.length;
      if (o.dl && !dlHead) { dlHead = true; L.push('', '— ĐƠN DL —'); }
      const ship = o.due ? 'giao ' + dm(o.due) + ' (' + days(o.due) + ')' : 'chưa có ngày giao';
      L.push('', '• ' + o.code + ' — ' + ship);
      if (kind === 'tk') {
        L.push('   ' + o.name + (o.cust ? ' — ' + o.cust : ''));
        const all = o.rows.filter(function (r) { return r.st !== 'TẠM HOÃN'; });
        L.push('   Đã thiết kế ' + (all.length - rows.length) + '/' + all.length + ', còn chưa thiết kế:');
        rows.forEach(function (r) { L.push('   - ' + r.name + ' · ' + (r.who || 'chưa có người') + (r.dl ? ' · hạn vẽ ' + dm(r.dl) + ' (' + days(r.dl) + ')' : '')); });
      } else rows.forEach(function (r) { L.push('   - ' + r.name); });
    });
    if (!nOrd) return { text: '', orders: 0, items: 0 };
    const used = [];
    O.forEach(function (o) { const rows = o.rows.filter(function (r) { return r.st !== 'TẠM HOÃN' && (kind === 'tk' ? !r.ok : (!r.done && r.st !== 'GIA CÔNG NGOÀI')); }); if (rows.length) used.push({ code: o.code, due: o.due, rows: rows }); });
    const late = used.filter(function (o) { return o.due && o.due < today; });
    L.push('', '━━━━━━━━━━', 'TỔNG KẾT');
    if (kind === 'tk') {
      const who = {}; let week = 0; const d = new Date(today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 6 - ((d.getUTCDay() + 6) % 7)); const sun = d.toISOString().slice(0, 10);
      used.forEach(function (o) { o.rows.forEach(function (r) { const w = r.who || 'chưa có người'; who[w] = (who[w] || 0) + 1; if (r.dl && r.dl <= sun) week++; }); });
      L.push('• Chưa thiết kế: ' + nItem + ' hạng mục / ' + nOrd + ' đơn', '• Hạn vẽ trong tuần này: ' + week + ' hạng mục', '• Theo người vẽ: ' + Object.keys(who).map(function (w) { return w + ' ' + who[w]; }).join(', '));
    } else {
      const all = used.reduce(function (a, o) { return a.concat(o.rows); }, []), dang = all.filter(function (r) { return r.st === 'ĐANG SẢN XUẤT'; }).length;
      L.push('• Cần sản xuất: ' + nItem + ' máy/thiết bị / ' + nOrd + ' đơn', '• Đang sản xuất: ' + dang + ' · chưa làm: ' + (nItem - dang),
        '• Đơn trễ ngày xuất: ' + late.length + (late.length ? ' (' + late.map(function (o) { return o.code; }).join(', ') + ')' : ''), '• Không tính hàng gia công ngoài');
    }
    const head = (kind === 'tk' ? 'CHƯA THIẾT KẾ' : 'ĐƠN CƠ KHÍ CẦN LÀM') + ' — ' + dm(today) + '\n' + nOrd + ' đơn, ' + nItem + (kind === 'tk' ? ' hạng mục chưa có bản vẽ' : ' thiết bị chưa xong');
    return { text: head + (kind === 'sx' ? '\n\n' + tongMay(O) + '\n\nCHI TIẾT TỪNG ĐƠN:' : '') + '\n' + L.join('\n'), orders: nOrd, items: nItem };
  }
  /* 13/12: tong may con phai gia cong, so voi 2 tuan truoc (dung lich su chinh sua de dung lai tinh trang cu) */
  function ordersAt(cutMs) {
    const O = JSON.parse(JSON.stringify(ctx.loadColl('orders')));
    let files = [];
    try { files = fs.readdirSync(DATA_DIR).filter(function (f) { return /^audit-\d{4}-\d{2}\.jsonl$/.test(f); }).sort().reverse(); } catch (e) {}
    let oldest = Infinity;
    for (let fi = 0; fi < files.length; fi++) {
      const lines = fs.readFileSync(path.join(DATA_DIR, files[fi]), 'utf8').split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i]) continue;
        let e; try { e = JSON.parse(lines[i]); } catch (er) { continue; }
        if (e.t < oldest) oldest = e.t;
        if (e.t <= cutMs || e.c !== 'orders') continue;
        const o = O[e.id]; if (!o) continue;
        if (e.op === 'tạo') { delete O[e.id]; continue; }
        const ch = e.ch || [];
        for (let k = ch.length - 1; k >= 0; k--) {
          const m = /^Hạng mục "(.*)": (?:Trạng thái|Tình trạng): (.*) → (.*)$/.exec(ch[k]); if (!m) continue;
          const norm = function (v) { v = String(v == null ? '' : v).trim(); return v === '(trống)' ? '' : v; };
          const name = m[1].replace(/…$/, '').trim(), from = norm(m[2]), to = norm(m[3]);
          const same = (o.items || []).filter(function (x) { return x && String(x.name || '').trim().indexOf(name) === 0; });
          const it = same.filter(function (x) { return norm(x.status) === to; })[0] || same[0];
          if (it) it.status = from || null;
        }
      }
    }
    return { orders: O, full: oldest <= cutMs };
  }
  function tienDoCount(list, day) {
    const c = { don: 0, may: 0, chua: 0, dang: 0, ngoai: 0, donTre: 0, mayTre: 0, tre: [] };
    list.forEach(function (o) {
      const open = o.rows.filter(function (r) { return !r.done && r.st !== 'TẠM HOÃN' && r.st !== 'GIA CÔNG NGOÀI'; });
      if (!open.length) return;
      c.don++; c.may += open.length;
      open.forEach(function (r) { if (r.st === 'ĐANG SẢN XUẤT') c.dang++; else if (r.st === 'GIA CÔNG NGOÀI') c.ngoai++; else c.chua++; });
      if (o.due && o.due < day) { c.donTre++; c.mayTre += open.length; c.tre.push({ code: o.code, late: -dayDiff(o.due, day), n: open.length }); }
    });
    return c;
  }
  function tienDoText(today) {
    today = today || vnToday();
    const cut = Date.parse(today + 'T07:00:00+07:00') - 14 * 86400000, day0 = new Date(cut + 7 * 3600000).toISOString().slice(0, 10);
    const A = ordersAt(cut), now = tienDoCount(xuongOrders(), today), old = tienDoCount(xuongOrders(A.orders), day0);
    const diff = function (a, b) { const d = a - b; return d > 0 ? 'tăng ' + d : d < 0 ? 'giảm ' + (-d) : 'không đổi'; };
    const row = function (label, a, b) { return '• ' + label + ': ' + a + ' (' + dm(day0) + ': ' + b + ' → ' + diff(a, b) + ')'; };
    const L = ['MÁY CÒN PHẢI GIA CÔNG (Cơ khí) — ' + dm(today), 'So với 2 tuần trước (' + dm(day0) + ')', '',
      row('Đơn chưa xong', now.don, old.don), row('Máy/hạng mục chưa xong', now.may, old.may), row('  trong đó chưa làm', now.chua, old.chua),
      row('  đang sản xuất', now.dang, old.dang), row('Đơn trễ hẹn giao', now.donTre, old.donTre), row('Máy thuộc đơn trễ', now.mayTre, old.mayTre)];
    if (now.tre.length) { L.push('', 'Đơn đang trễ:'); now.tre.sort(function (a, b) { return b.late - a.late; }).forEach(function (r) { L.push('• ' + r.code + ': trễ ' + r.late + ' ngày, còn ' + r.n + ' máy'); }); }
    if (!A.full) L.push('', '(Lịch sử chưa đủ 2 tuần, số cũ chỉ mang tính tham khảo)');
    return L.join('\n');
  }
  function tienDoParts(today) { try { return reportChunks(tienDoText(today)); } catch (e) { console.error('Tien do co khi loi:', String((e && e.message) || e)); return []; } }

  function xuongParts(kind, B, day) { return reportChunks(B.text).concat(kind === 'sx' ? tienDoParts(day) : []); }
  function tkChartPath() { return path.join(DATA_DIR, 'tk_chart.png'); }
  function tkChart(today) {
    today = today || vnToday();
    const list = xuongOrders().map(function (o) { return { code: o.code, title: o.name + (o.cust ? ' — ' + o.cust : ''), due: o.due, rows: o.rows.filter(function (r) { return !r.ok && r.st !== 'TẠM HOÃN'; }) }; }).filter(function (o) { return o.rows.length; });
    return list.length ? REPORT.designPng(list, today) : null;
  }
  async function tkSendChart(chatId, day, demo) {
    const png = tkChart(day); if (!png) return;
    fs.writeFileSync(tkChartPath(), png);
    let token = xuongCfg('tk').token; if (!token) { token = crypto.randomBytes(12).toString('hex'); xuongPatch('tk', { token: token }); }
    const url = cfg().publicUrl + '/api/zalo/week/img/tk-' + token + '.png?d=' + vnToday();
    const r = await (cfg3().token ? zaloCall3 : zaloCall)('sendPhoto', { chat_id: String(chatId), photo: url, caption: (demo ? 'DEMO · ' : '') + 'LỊCH THIẾT KẾ 2 TUẦN' });
    if (!sentOk(r)) throw new Error('Không gửi được biểu đồ thiết kế: ' + String((r && r.raw) || '').slice(0, 160));
  }
  function sxChartPath() { return path.join(DATA_DIR, 'sx_chart.png'); }
  function sxChart(today) {
    today = today || vnToday();
    const list = [];
    xuongOrders().forEach(function (o) {
      const rows = o.rows.filter(function (r) { return !r.done && r.st !== 'TẠM HOÃN' && r.st !== 'GIA CÔNG NGOÀI'; }); if (!rows.length) return;
      list.push({ code: o.code, title: o.name + (o.cust ? ' — ' + o.cust : ''), due: o.due, rows: rows });
    });
    list.sort(function (a, b) { return String(a.due || '9999').localeCompare(String(b.due || '9999')) || a.code.localeCompare(b.code); });
    return list.length ? REPORT.prodPng(list, today) : null;
  }
  async function sxSendChart(chatId, day, demo) {
    const png = sxChart(day); if (!png) return;
    fs.writeFileSync(sxChartPath(), png);
    let token = xuongCfg('sx').token; if (!token) { token = crypto.randomBytes(12).toString('hex'); xuongPatch('sx', { token: token }); }
    const url = cfg().publicUrl + '/api/zalo/week/img/sx-' + token + '.png?d=' + vnToday();
    const r = await zaloCall('sendPhoto', { chat_id: String(chatId), photo: url, caption: (demo ? 'DEMO · ' : '') + 'CƠ KHÍ CẦN SẢN XUẤT & LỊCH XUẤT HÀNG' });
    if (!sentOk(r)) throw new Error('Không gửi được biểu đồ cơ khí: ' + String((r && r.raw) || '').slice(0, 160));
  }
  async function xuongSend(kind, chatId, day, demo) {
    const B = xuongText(kind, day), parts = xuongParts(kind, B, day);
    if (demo && parts.length) parts.unshift('*** DEMO (bản gửi thử) ***\nCác tuần sau tin này tự gửi lúc 7:30 sáng thứ Hai.');
    for (let i = 0; i < parts.length; i++) { const r = await ((kind === 'tk' || kind === 'pt') && cfg3().token ? sendText3 : sendText)(chatId, parts[i]); if (!sentOk(r)) throw new Error('Zalo không nhận tin: ' + ((r && (r.error || r.raw)) || '').toString().slice(0, 160)); }
    if (kind === 'tk' && parts.length) { try { await tkSendChart(chatId, day, demo); } catch (e) { console.error(String((e && e.message) || e)); xuongPatch('tk', { chartError: String((e && e.message) || e) }); } }
    if (kind === 'pt' && parts.length) { try { await ptSendChart(chatId, day, demo); } catch (e) { console.error(String((e && e.message) || e)); xuongPatch('pt', { chartError: String((e && e.message) || e) }); } }
    if (kind === 'sx' && parts.length) { try { await sxSendChart(chatId, day, demo); } catch (e) { console.error(String((e && e.message) || e)); xuongPatch('sx', { chartError: String((e && e.message) || e) }); } }
    return parts.length;
  }
  let xuongBusy = false;
  async function xuongTick() {
    if (xuongBusy) return; xuongBusy = true;
    try {
      for (let i = 0; i < XUONG_KINDS.length; i++) {
        const k = XUONG_KINDS[i], c = xuongCfg(k); if (!c.on || !c.chatId || (c.retryAfter && c.retryAfter > Date.now())) continue;
        const n = vnNow(), today = vnToday(); if (n.getUTCDay() !== 1 || c.lastDate === today || n.getUTCHours() * 60 + n.getUTCMinutes() < 7 * 60 + 30) continue;
        try { await xuongSend(k, c.chatId); xuongPatch(k, { lastDate: today, lastError: '', retryAfter: 0 }); }
        catch (e) { xuongPatch(k, { lastError: String((e && e.message) || e), retryAfter: Date.now() + 15 * 60000 }); console.error('Xuong reminder failed:', String((e && e.message) || e)); }
      }
    } finally { xuongBusy = false; }
  }
  setInterval(function () { xuongTick().catch(function () {}); }, 60000);

  /* ---------------- BAO CAO TUAN (7h sang thu Hai): anh dashboard + 2 tin chu rieng ---------------- */
  const REPORT = (function () { try { return require('./report.js'); } catch (e) { return null; } })();
  function nextMon() { const tt = vnToday(), dw = new Date(tt + 'T00:00:00Z').getUTCDay(); return REPORT.addDays(tt, (8 - dw) % 7); }
  function weekBuild(base) { if (!REPORT) throw new Error('Thieu report.js'); const D = REPORT.buildData(ctx.loadColl('orders'), ctx.loadColl('tasks'), base || vnToday()); return { D: D, M: REPORT.messages(D) }; }
  function weekImgPath() { return path.join(DATA_DIR, 'week_report.png'); }
  function reportChunks(text) {
    const out = []; let part = '';
    String(text || '').split('\n').forEach(function (line) {
      while (line.length > 1700) { if (part) { out.push(part); part = ''; } out.push(line.slice(0, 1700)); line = line.slice(1700); }
      if ((part + '\n' + line).length > 1700) { out.push(part); part = ''; }
      part += (part ? '\n' : '') + line;
    });
    if (part.trim()) out.push(part);
    return out;
  }
  function sentOk(r) { return !!(r && !r.error && r.status === 200 && r.data && r.data.ok === true); }
  async function weekSend(chatId, resume) {
    const B = weekBuild(), r = remindCfg(), w = r.week || {}, res = { photo: null, parts: 0, projects: B.D.P.length };
    const day = vnToday();
    let delivery = w.delivery;
    if (!resume || !delivery || delivery.day !== day || delivery.chatId !== chatId) delivery = { day: day, chatId: chatId, photo: false, parts: 0, texts: reportChunks(B.M.tin1).concat(reportChunks(B.M.tin2)) };
    const checkpoint = function () { if (resume) { w.delivery = delivery; const cur = remindCfg(); cur.week = w; remindSave(cur); } };
    checkpoint();
    if ((B.D.pending || B.D.P).length && !delivery.photo) {
      try {
        fs.writeFileSync(weekImgPath(), REPORT.dashboardPng(B.D));
        w.token = w.token || crypto.randomBytes(12).toString('hex'); const cur = remindCfg(); cur.week = w; remindSave(cur);
        const url = cfg().publicUrl + '/api/zalo/week/img/' + w.token + '.png?d=' + B.D.base;
        const pr = await zaloCall('sendPhoto', { chat_id: String(chatId), photo: url, caption: 'DASHBOARD TIẾN ĐỘ — tuần ' + B.D.base.slice(8, 10) + '/' + B.D.base.slice(5, 7) });
        res.photo = sentOk(pr); if (!res.photo) throw new Error('Không gửi được ảnh báo cáo: ' + String((pr && pr.raw) || '').slice(0, 200));
        delivery.photo = true; checkpoint();
      } catch (e) { throw new Error('Báo cáo nhóm ' + chatId + ': ' + String((e && e.message) || e)); }
    }
    for (let i = delivery.parts; i < delivery.texts.length; i++) {
      const result = await sendText(chatId, delivery.texts[i]);
      if (!sentOk(result)) throw new Error('Báo cáo nhóm ' + chatId + ': lỗi tin chữ ' + (i + 1) + '/' + delivery.texts.length + '; đã gửi ' + delivery.parts + ' tin chữ, ảnh ' + (delivery.photo ? 'đã gửi' : 'chưa gửi') + '. ' + String((result && (result.error || result.raw)) || 'Không nhận xác nhận từ Zalo').slice(0, 200));
      delivery.parts = i + 1; checkpoint();
    }
    res.photo = delivery.photo; res.parts = delivery.parts;
    return res;
  }
  let weekBusy = false;
  async function weekTick() {
    if (weekBusy) return; const r = remindCfg(), w = r.week || {}; if (!w.on || !w.chatId || (w.retryAfter && w.retryAfter > Date.now())) return;
    const n = vnNow(), today = vnToday(); if (n.getUTCDay() !== 1 || w.lastDate === today) return;
    if (n.getUTCHours() * 60 + n.getUTCMinutes() < 7 * 60 + 30) return;
    weekBusy = true;
    try {
      await weekSend(w.chatId, true);
      const done = remindCfg(); done.week.lastDate = today; done.week.lastError = ''; done.week.retryAfter = 0; remindSave(done);
    } catch (e) {
      const failed = remindCfg(); failed.week.lastError = String((e && e.message) || e); failed.week.retryAfter = Date.now() + 15 * 60000; remindSave(failed);
      console.error('Weekly report failed:', failed.week.lastError);
    } finally { weekBusy = false; }
  }
  setInterval(function () { weekTick().catch(function () {}); }, 60000);

  /* ---------------- Bot thu 2: "Bot san xuat dien" — chi gui bao cao cong viec Dien 7:30 thu Hai ----------------
     ZALO_BOT2_TOKEN   token bot dien
     ZALO_BOT2_SECRET  (tuy chon) secret webhook; mac dinh suy ra tu ZALO_WEBHOOK_SECRET */
  function cfg2() {
    const tok = env('ZALO_BOT2_TOKEN', ''), base = env('ZALO_WEBHOOK_SECRET', '');
    const sec = env('ZALO_BOT2_SECRET', '') || (base ? crypto.createHash('sha256').update(base + '|bot2').digest('hex').slice(0, 32) : '');
    return { token: tok, secret: sec };
  }
  function zaloCall2(method, payload) {
    const c = cfg2();
    if (!c.token) return Promise.reject(new Error('Chua co ZALO_BOT2_TOKEN'));
    return request(cfg().apiBase + '/bot' + c.token + '/' + method, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload || {}), timeout: 20000
    }).then(function (r) { return { status: r.status, data: jsonOf(r), raw: r.body.toString('utf8').slice(0, 400) }; });
  }
  function sendText2(chatId, text) {
    if (!chatId || !cfg2().token) return Promise.resolve(null);
    return zaloCall2('sendMessage', { chat_id: String(chatId), text: String(text).slice(0, 1900) }).catch(function (e) { return { error: String(e && e.message || e) }; });
  }
  function dienCfg() { const M = ctx.loadColl('zalo_meta'); return (M.dienWeek && typeof M.dienWeek === 'object') ? M.dienWeek : {}; }   // de rieng, khong nam trong remind (remindSave ghi de remind)
  function dienSave(d) { const M = ctx.loadColl('zalo_meta'); M.dienWeek = d; ctx.saveColl('zalo_meta', M); }
  function dienChats() {
    const C = (ctx.loadColl('zalo_meta').chats2) || {}, CN = (ctx.loadColl('zalo_meta').chatNames) || {};
    return Object.keys(C).map(function (k) { const c = Object.assign({}, C[k]); if (CN[c.id]) c.name = String(CN[c.id]); return c; });
  }
  function dienNote(x) {
    const M = ctx.loadColl('zalo_meta'); M.chats2 = M.chats2 || {};
    const isNew = !M.chats2[x.chatId];
    M.chats2[x.chatId] = { id: x.chatId, type: x.chatType || (M.chats2[x.chatId] && M.chats2[x.chatId].type) || '', last: x.fromName || '', at: Date.now() };
    ctx.saveColl('zalo_meta', M); return isNew;
  }
  function dienBuild(base) { if (!REPORT || !REPORT.buildDien) throw new Error('Thieu report.js (buildDien)'); const D = REPORT.buildDien(ctx.loadColl('orders'), base || vnToday()); return { D: D, text: REPORT.dienMessage(D) }; }
  const DIEN_TAG = process.env.ZALO_BOT2_TAG != null ? process.env.ZALO_BOT2_TAG : '';   // chu da duyet: ban chinh thuc, khong nhan DEMO
  function dienChartPath() { return path.join(DATA_DIR, 'dien_chart.png'); }
  async function dienSendChart(chatId, B, demo) {
    if (!REPORT || !REPORT.dienPng || !(B.D.P.length + B.D.loose.length)) return;
    fs.writeFileSync(dienChartPath(), REPORT.dienPng(B.D));
    let token = dienCfg().token; if (!token) { token = crypto.randomBytes(12).toString('hex'); const c = dienCfg(); c.token = token; dienSave(c); }
    const url = cfg().publicUrl + '/api/zalo/week/img/dien-' + token + '.png?d=' + vnToday();
    const r = await zaloCall2('sendPhoto', { chat_id: String(chatId), photo: url, caption: (demo ? 'DEMO · ' : '') + 'CÔNG VIỆC ĐIỆN' });
    if (!sentOk(r)) throw new Error('Không gửi được biểu đồ Điện: ' + String((r && r.raw) || '').slice(0, 160));
  }
  async function dienSend(chatId, resume, demo) {
    const B = dienBuild(demo ? nextMon() : null), d = dienCfg(), day = vnToday();
    let dl = d.delivery;
    if (!resume || !dl || dl.day !== day || dl.chatId !== chatId) dl = { day: day, chatId: chatId, parts: 0, texts: reportChunks(DIEN_TAG + B.text) };
    if (demo) dl.texts.unshift('*** DEMO (bản gửi thử) ***\nCác tuần sau tin này tự gửi lúc 7:30 sáng thứ Hai.');
    const checkpoint = function () { if (resume) { const cur = dienCfg(); cur.delivery = dl; dienSave(cur); } };
    checkpoint();
    for (let i = dl.parts; i < dl.texts.length; i++) {
      const result = await sendText2(chatId, dl.texts[i]);
      if (!sentOk(result)) throw new Error('Báo cáo Điện nhóm ' + chatId + ': lỗi tin ' + (i + 1) + '/' + dl.texts.length + ', đã gửi ' + dl.parts + ' tin. ' + String((result && (result.error || result.raw)) || 'Không nhận xác nhận từ Zalo').slice(0, 200));
      dl.parts = i + 1; checkpoint();
    }
    let chartError = '';
    try { await dienSendChart(chatId, B, demo); } catch (e) { chartError = String((e && e.message) || e); console.error(chartError); }
    { const c = dienCfg(); c.chartError = chartError; dienSave(c); }
    return { parts: dl.parts, projects: B.D.P.length, chartError: chartError };
  }
  let dienBusy = false;
  async function dienTick() {
    if (dienBusy) return; const d = dienCfg(); if (!d.on || !d.chatId || !cfg2().token || (d.retryAfter && d.retryAfter > Date.now())) return;
    const n = vnNow(), today = vnToday(); if (n.getUTCDay() !== 1 || d.lastDate === today) return;
    if (n.getUTCHours() * 60 + n.getUTCMinutes() < 7 * 60 + 30) return;
    dienBusy = true;
    try {
      await dienSend(d.chatId, true);
      const done = dienCfg(); done.lastDate = today; done.lastError = ''; done.retryAfter = 0; dienSave(done);
    } catch (e) {
      const failed = dienCfg(); failed.lastError = String((e && e.message) || e); failed.retryAfter = Date.now() + 15 * 60000; dienSave(failed);
      console.error('Dien weekly report failed:', failed.lastError);
    } finally { dienBusy = false; }
  }
  setInterval(function () { dienTick().catch(function () {}); }, 60000);
  function dienSet(on, chatId) {
    const d = dienCfg(); d.on = !!on; d.chatId = String(chatId || '').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 80);
    if (d.on && !d.chatId) throw new Error('Chưa chọn nhóm nhận báo cáo Điện');
    const n0 = vnNow(); if (d.on && n0.getUTCDay() === 1 && n0.getUTCHours() * 60 + n0.getUTCMinutes() >= 7 * 60 + 30 && !d.lastDate) d.lastDate = vnToday();   // bat sau 7:30 thu Hai: de tuan sau
    d.lastError = ''; d.retryAfter = 0; dienSave(d); return { on: d.on, chatId: d.chatId };
  }
  async function dienRegister() {
    const c = cfg2(); if (!c.token) throw new Error('Chua co ZALO_BOT2_TOKEN tren Render'); if (c.secret.length < 8) throw new Error('Thieu secret webhook bot 2');
    const r = await zaloCall2('setWebhook', { url: cfg().publicUrl + '/api/zalo/webhook2', secret_token: c.secret });
    return { ok: r.status === 200 && !!(r.data && r.data.ok), zalo: r.data || r.raw };
  }
  function dienStatus() { const d = dienCfg(); return { tokenSet: !!cfg2().token, on: !!d.on, chatId: String(d.chatId || ''), lastDate: String(d.lastDate || ''), lastError: String(d.lastError || ''), chats: dienChats() }; }

  /* ---------------- Cac duong /api/zalo/* ---------------- */
  function safeEq(a, b) {
    const A = Buffer.from(String(a || '')), B = Buffer.from(String(b || ''));
    if (A.length !== B.length) return false;
    try { return crypto.timingSafeEqual(A, B); } catch (e) { return false; }
  }
  async function handle(req, res, u, p, method) {
    if (p.indexOf('/api/zalo/') !== 0) return false;
    const c = cfg();

    // Webhook bot thu 2 (Bot san xuat dien): chi ghi nhan nhom de chon noi gui bao cao Dien; tra loi 1 lan khi duoc tag o nhom moi.
    if (p === '/api/zalo/webhook2' && method === 'POST') {
      const c2 = cfg2();
      if (!c2.secret || !safeEq(req.headers['x-bot-api-secret-token'], c2.secret)) { ctx.sendJson(res, 403, { ok: false, error: 'forbidden' }); return true; }
      const raw = await ctx.readBody(req);
      if (raw.length > 1024 * 1024) { ctx.sendJson(res, 413, { ok: false }); return true; }
      let body = {}; try { body = JSON.parse(raw); } catch (e) {}
      ctx.sendJson(res, 200, { ok: true });
      try {
        const x = extract(body);
        if (!x.chatId || (x.event && !/message/i.test(x.event))) return true;
        const isNew = dienNote(x);
        if (isNew && /@\s*bot\s+s[aả]n\s+xu[aấ]t\s+[dđ]i[eệ]n/i.test(x.text || '')) sendText2(x.chatId, 'Bot sản xuất điện đã ghi nhận nhóm này. Báo cáo công việc Điện sẽ gửi 7:30 sáng thứ Hai khi được bật trên web.');
      } catch (e) {}
      return true;
    }

    if (p === '/api/zalo/webhook3' && method === 'POST') {
      const c3 = cfg3();
      if (!c3.secret || !safeEq(req.headers['x-bot-api-secret-token'], c3.secret)) { ctx.sendJson(res, 403, { ok: false, error: 'forbidden' }); return true; }
      const raw = await ctx.readBody(req);
      if (raw.length > 1024 * 1024) { ctx.sendJson(res, 413, { ok: false }); return true; }
      let body = {}; try { body = JSON.parse(raw); } catch (e) {}
      ctx.sendJson(res, 200, { ok: true });
      try {
        const x = extract(body);
        if (!x.chatId || (x.event && !/message/i.test(x.event))) return true;
        const isNew = note3(x), c = xuongCfg('tk');
        if (/group/i.test(x.chatType || '') && !c.chatId && !c.on) { xuongPatch('tk', { on: true, chatId: x.chatId }); sendText3(x.chatId, 'Bot thiết kế đã nhận nhóm này. Mỗi 7:30 sáng thứ Hai bot sẽ báo số mục đang chờ thiết kế.'); }
        else if (isNew) sendText3(x.chatId, 'Bot thiết kế đã ghi nhận nhóm này.');
      } catch (e) {}
      return true;
    }

    if (p === '/api/zalo/webhook' && method === 'POST') {
      if (!c.secret || !safeEq(req.headers['x-bot-api-secret-token'], c.secret)) { ctx.sendJson(res, 403, { ok: false, error: 'forbidden' }); return true; }
      const raw = await ctx.readBody(req);
      if (raw.length > 1024 * 1024) { ctx.sendJson(res, 413, { ok: false }); return true; }
      let body = {}; try { body = JSON.parse(raw); } catch (e) {}
      ctx.sendJson(res, 200, { ok: true });   // tra loi ngay, xu ly sau (Zalo cho toi da 30 giay)
      try {
        const x = extract(body);
        logRaw(body, x.event);
        if (!(x.text || x.photoUrl) || !x.chatId) return true;
        if (x.event && !/message/i.test(x.event)) return true;
        if (!groupMentionsBot(x)) return true;
        if (seenBefore(x.messageId)) return true;
        processMessage(x);
      } catch (e) {}
      return true;
    }

    if (p === '/api/zalo/status' && method === 'GET') {
      const out = {
        ok: true, tokenSet: !!c.token, secretSet: c.secret.length >= 8, aiSet: !!c.aiKey || c.aiMock, model: c.model, publicUrl: c.publicUrl,
        webhookUrl: c.publicUrl + '/api/zalo/webhook', capUsd: capOf()
      };
      const M = ctx.loadColl('zalo_meta'); out.usage = M.usage || { calls: 0, usd: 0, fails: 0, month: {} }; out.monthUsd = monthSpend();
      if (c.token) {
        try { const me = await zaloCall('getMe', {}); out.me = me.data && (me.data.result || me.data); out.meStatus = me.status; } catch (e) { out.meError = String(e && e.message || e); }
        try { const wi = await zaloCall('getWebhookInfo', {}); out.webhook = wi.data && (wi.data.result || wi.data); } catch (e) { out.webhookError = String(e && e.message || e); }
      }
      ctx.sendJson(res, 200, out); return true;
    }

    if (p === '/api/zalo/register-webhook' && method === 'POST') {
      if (!c.token) { ctx.sendJson(res, 400, { ok: false, error: 'Chua co ZALO_BOT_TOKEN tren Render' }); return true; }
      if (c.secret.length < 8) { ctx.sendJson(res, 400, { ok: false, error: 'ZALO_WEBHOOK_SECRET phai tu 8 ky tu' }); return true; }
      try {
        const r = await zaloCall('setWebhook', { url: c.publicUrl + '/api/zalo/webhook', secret_token: c.secret });
        ctx.sendJson(res, 200, { ok: r.status === 200, zaloStatus: r.status, zalo: r.data || r.raw });
      } catch (e) { ctx.sendJson(res, 500, { ok: false, error: String(e && e.message || e) }); }
      return true;
    }

    let m;
    if ((m = p.match(/^\/api\/zalo\/img\/([A-Za-z0-9\-]+)$/)) && method === 'GET') {
      const f = path.join(IMG_DIR, m[1] + '.img');
      let b = null; try { b = fs.readFileSync(f); } catch (e) {}
      if (!b) { ctx.sendBytes(res, 404, 'text/plain', Buffer.from('no image')); return true; }
      ctx.sendBytes(res, 200, mediaTypeOf(b) || 'application/octet-stream', b); return true;
    }

    // Doc lai bang AI (nut "Doc lai bang AI" tren trang Yeu cau xuat hang); body tuy chon: {text}
    if ((m = p.match(/^\/api\/zalo\/reparse\/([A-Za-z0-9\-]+)$/)) && method === 'POST') {
      const X = ctx.loadColl('xuathang'); const doc = X[m[1]];
      if (!doc) { ctx.sendJson(res, 404, { ok: false, error: 'khong thay yeu cau' }); return true; }
      if (doc.status === 'applied') { ctx.sendJson(res, 400, { ok: false, error: 'Hay hoan tac phan da dien vao VT truoc khi doc lai' }); return true; }
      let b = {}; try { b = JSON.parse((await ctx.readBody(req)) || '{}'); } catch (e) {}
      if (typeof b.text === 'string') doc.text = b.text;
      let imgBuf = null; try { imgBuf = fs.readFileSync(path.join(IMG_DIR, doc.id + '.img')); } catch (e) {}
      await analyse(doc, imgBuf, identOfReq(req), ownerMode(req));
      saveDoc(doc.id, doc, true);
      ctx.sendJson(res, 200, { ok: true, doc: doc }); return true;
    }

    // ---- Han muc AI: /api/zalo/ai/settings (GET xem, POST luu - chi chu), /api/zalo/ai/owner (dat / doi / kiem tra PIN chu) ----
    if (p === '/api/zalo/ai/settings' && method === 'GET') {
      const c = aiCfg(), ident = identOfReq(req), owner = ownerMode(req), L = usageLoad();
      const me = L.day.by[ident.key] || { msgs: 0, draws: 0 }, pp = c.people[ident.key] || {};
      const ownEff = !!c.ownerHash || !!(ctx.authOn && ctx.authOn());
      const out = { ok: true, ownerSet: ownEff, owner: owner && ownEff, limits: c.limits,
        you: { key: ident.key, name: ident.name, msgsToday: me.msgs, drawsToday: me.draws, msgMax: pp.zaloPerDay != null ? pp.zaloPerDay : c.limits.zaloPerDay, drawMax: pp.drawPerDay != null ? pp.drawPerDay : c.limits.drawPerDay },
        dayUsd: L.day.usd, ownerDayUsd: L.day.ownerUsd, monthUsd: monthSpend(), capUsd: capOf() };
      if (owner && ownEff) {
        out.people = c.people; out.ownerZalo = c.ownerZalo; out.todayBy = L.day.by; out.seen = seenZalo();
        out.history = Object.keys(L.U).sort().slice(-14).map(function (k) { return { date: k, usd: L.U[k].usd, ownerUsd: L.U[k].ownerUsd }; });
      }
      ctx.sendJson(res, 200, out); return true;
    }
    if (p === '/api/zalo/ai/owner' && method === 'POST') {
      let b = {}; try { b = JSON.parse((await ctx.readBody(req)) || '{}'); } catch (e) {}
      const c = aiCfg(), action = String(b.action || '');
      if (action === 'check') { ctx.sendJson(res, 200, { ok: pinOk(String(b.pin || '')) }); return true; }
      const np = String(b.newPin || '');
      if (np.length < 4 || np.length > 40) { ctx.sendJson(res, 400, { ok: false, error: 'PIN phải từ 4 ký tự trở lên' }); return true; }
      if (action === 'set' && c.ownerHash) { ctx.sendJson(res, 400, { ok: false, error: 'Đã có PIN chủ — dùng chức năng đổi PIN' }); return true; }
      if (action === 'change' && !pinOk(String(b.pin || ''))) { ctx.sendJson(res, 403, { ok: false, error: 'PIN hiện tại không đúng' }); return true; }
      if (action !== 'set' && action !== 'change') { ctx.sendJson(res, 400, { ok: false, error: 'Sai thao tác' }); return true; }
      c.ownerSalt = crypto.randomBytes(16).toString('hex'); c.ownerHash = hashPin(np, c.ownerSalt); aiCfgSave(c);
      ctx.sendJson(res, 200, { ok: true }); return true;
    }
    if (p === '/api/zalo/ai/settings' && method === 'POST') {
      const c = aiCfg();
      if (!((c.ownerHash || (ctx.authOn && ctx.authOn())) && ownerMode(req))) { ctx.sendJson(res, 403, { ok: false, error: 'Chỉ chủ mới sửa được hạn mức' }); return true; }
      let b = {}; try { b = JSON.parse((await ctx.readBody(req)) || '{}'); } catch (e) {}
      const L0 = b.limits || {};
      c.limits = { zaloPerDay: numIn(L0.zaloPerDay, 0, 1000, c.limits.zaloPerDay), drawPerDay: numIn(L0.drawPerDay, 0, 100, c.limits.drawPerDay), dayUsdCap: numIn(L0.dayUsdCap, 0, 1000, c.limits.dayUsdCap) };
      const people = {}; Object.keys(b.people || {}).slice(0, 80).forEach(function (k) { const v = b.people[k] || {}; if (!/^[wz]:[A-Za-z0-9_\-]{1,60}$/.test(k)) return; people[k] = { name: String(v.name || '').slice(0, 60) }; if (v.zaloPerDay !== '' && v.zaloPerDay != null) people[k].zaloPerDay = numIn(v.zaloPerDay, 0, 1000, c.limits.zaloPerDay); if (v.drawPerDay !== '' && v.drawPerDay != null) people[k].drawPerDay = numIn(v.drawPerDay, 0, 100, 0); });
      c.people = people;
      c.ownerZalo = (Array.isArray(b.ownerZalo) ? b.ownerZalo : []).map(String).filter(function (x) { return /^[A-Za-z0-9_\-]{1,60}$/.test(x); }).slice(0, 10);
      aiCfgSave(c); ctx.sendJson(res, 200, { ok: true }); return true;
    }

    if (p.indexOf('/api/zalo/week/img/tk-') === 0 && method === 'GET') {
      const tok = xuongCfg('tk').token, mm = /^\/api\/zalo\/week\/img\/tk-([a-f0-9]{24})\.png$/.exec(p);
      if (mm && tok && mm[1] === tok) { try { ctx.sendBytes(res, 200, 'image/png', fs.readFileSync(tkChartPath())); } catch (e) { ctx.sendJson(res, 404, { error: 'no image' }); } } else ctx.sendJson(res, 404, { error: 'not found' });
      return true;
    }
    if (p === '/api/zalo/remind/xuong/chart.png' && method === 'GET') {
      const c0 = aiCfg();
      if (!((c0.ownerHash || (ctx.authOn && ctx.authOn())) && ownerMode(req))) { ctx.sendJson(res, 403, { ok: false }); return true; }
      try { const png = tkChart(nextMon()); if (png) ctx.sendBytes(res, 200, 'image/png', png); else ctx.sendJson(res, 404, { ok: false, error: 'khong co muc cho thiet ke' }); } catch (e) { ctx.sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }); }
      return true;
    }
    if (p.indexOf('/api/zalo/week/img/pt-') === 0 && method === 'GET') {
      const tok = xuongCfg('pt').token, mm = /^\/api\/zalo\/week\/img\/pt-([a-f0-9]{24})\.png$/.exec(p);
      if (mm && tok && mm[1] === tok) { try { ctx.sendBytes(res, 200, 'image/png', fs.readFileSync(ptChartPath())); } catch (e) { ctx.sendJson(res, 404, { error: 'no image' }); } } else ctx.sendJson(res, 404, { error: 'not found' });
      return true;
    }
    if (p === '/api/zalo/remind/xuong/pt.png' && method === 'GET') {
      const c0 = aiCfg();
      if (!((c0.ownerHash || (ctx.authOn && ctx.authOn())) && ownerMode(req))) { ctx.sendJson(res, 403, { ok: false }); return true; }
      try { const png = ptChart(nextMon()); if (png) ctx.sendBytes(res, 200, 'image/png', png); else ctx.sendJson(res, 404, { ok: false, error: 'khong co to GC chua xong' }); } catch (e) { ctx.sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }); }
      return true;
    }
    if (p.indexOf('/api/zalo/week/img/sx-') === 0 && method === 'GET') {
      const tok = xuongCfg('sx').token, mm = /^\/api\/zalo\/week\/img\/sx-([a-f0-9]{24})\.png$/.exec(p);
      if (mm && tok && mm[1] === tok) { try { ctx.sendBytes(res, 200, 'image/png', fs.readFileSync(sxChartPath())); } catch (e) { ctx.sendJson(res, 404, { error: 'no image' }); } } else ctx.sendJson(res, 404, { error: 'not found' });
      return true;
    }
    if (p === '/api/zalo/remind/xuong/sx.png' && method === 'GET') {
      const c0 = aiCfg();
      if (!((c0.ownerHash || (ctx.authOn && ctx.authOn())) && ownerMode(req))) { ctx.sendJson(res, 403, { ok: false }); return true; }
      try { const png = sxChart(nextMon()); if (png) ctx.sendBytes(res, 200, 'image/png', png); else ctx.sendJson(res, 404, { ok: false, error: 'khong co may can san xuat' }); } catch (e) { ctx.sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }); }
      return true;
    }
    if (p.indexOf('/api/zalo/week/img/dien-') === 0 && method === 'GET') {
      const tok = dienCfg().token, mm = /^\/api\/zalo\/week\/img\/dien-([a-f0-9]{24})\.png$/.exec(p);
      if (mm && tok && mm[1] === tok) { try { ctx.sendBytes(res, 200, 'image/png', fs.readFileSync(dienChartPath())); } catch (e) { ctx.sendJson(res, 404, { error: 'no image' }); } } else ctx.sendJson(res, 404, { error: 'not found' });
      return true;
    }
    // ---- Anh bao cao tuan (cong khai, theo ma ngau nhien — Zalo tai anh ve) ----
    if (p.indexOf('/api/zalo/week/img/') === 0 && method === 'GET') {
      const tk = (remindCfg().week || {}).token || '', mm = /^\/api\/zalo\/week\/img\/([a-f0-9]{24})\.png$/.exec(p);
      if (mm && tk && mm[1] === tk) { try { ctx.sendBytes(res, 200, 'image/png', fs.readFileSync(weekImgPath())); } catch (e) { ctx.sendJson(res, 404, { error: 'no image' }); } } else ctx.sendJson(res, 404, { error: 'not found' });
      return true;
    }
    // ---- Nhac viec tu dong (chi chu): /api/zalo/remind (GET xem, POST luu), /api/zalo/remind/now (POST gui thu ngay) ----
    if (p.indexOf('/api/zalo/remind') === 0) {
      const c = aiCfg();
      if (!((c.ownerHash || (ctx.authOn && ctx.authOn())) && ownerMode(req))) { ctx.sendJson(res, 403, { ok: false, error: 'Chỉ chủ mới dùng được nhắc việc' }); return true; }
      if (p === '/api/zalo/remind/dien' && method === 'GET') { ctx.sendJson(res, 200, Object.assign({ ok: true }, dienStatus())); return true; }
      if (p === '/api/zalo/remind/dien/preview' && method === 'GET') { try { const B = dienBuild(nextMon()); ctx.sendJson(res, 200, { ok: true, parts: reportChunks(DIEN_TAG + B.text), count: B.D.P.length, base: B.D.base }); } catch (e) { ctx.sendJson(res, 200, { ok: false, error: String((e && e.message) || e) }); } return true; }
      if (p === '/api/zalo/remind/dien' && method === 'POST') { let b = {}; try { b = JSON.parse((await ctx.readBody(req)) || '{}'); } catch (e) {} try { ctx.sendJson(res, 200, Object.assign({ ok: true }, dienSet(b.on, b.chatId))); } catch (e) { ctx.sendJson(res, 400, { ok: false, error: String((e && e.message) || e) }); } return true; }
      if (p === '/api/zalo/remind/dien/now' && method === 'POST') { let b = {}; try { b = JSON.parse((await ctx.readBody(req)) || '{}'); } catch (e) {} const chatId = String(b.chatId || '').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 80); if (!chatId) { ctx.sendJson(res, 400, { ok: false, error: 'Chưa chọn nhóm' }); return true; } try { ctx.sendJson(res, 200, Object.assign({ ok: true }, await dienSend(chatId))); } catch (e) { ctx.sendJson(res, 200, { ok: false, error: String((e && e.message) || e) }); } return true; }
      if (p === '/api/zalo/remind/dien/demo' && method === 'POST') { const d0 = dienCfg(); if (!d0.chatId) { ctx.sendJson(res, 400, { ok: false, error: 'Chưa chọn nhóm' }); return true; } try { ctx.sendJson(res, 200, Object.assign({ ok: true }, await dienSend(d0.chatId, false, true))); } catch (e) { ctx.sendJson(res, 200, { ok: false, error: String((e && e.message) || e) }); } return true; }
      if (p === '/api/zalo/remind/dien/chart.png' && method === 'GET') { try { ctx.sendBytes(res, 200, 'image/png', REPORT.dienPng(dienBuild(nextMon()).D)); } catch (e) { ctx.sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }); } return true; }
      if (p === '/api/zalo/remind/dien/register-webhook' && method === 'POST') { try { ctx.sendJson(res, 200, await dienRegister()); } catch (e) { ctx.sendJson(res, 200, { ok: false, error: String((e && e.message) || e) }); } return true; }
      if (p === '/api/zalo/remind/votu/preview' && method === 'GET') { const info = {}, parts = votuParts(info); ctx.sendJson(res, 200, { ok: true, parts: parts, count: info.count || 0 }); return true; }
      if (p === '/api/zalo/remind/votu' && method === 'POST') {
        let b = {}; try { b = JSON.parse((await ctx.readBody(req)) || '{}'); } catch (e) {}
        const chat = String(b.chatId || '').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 80);
        if (b.on && !chat) { ctx.sendJson(res, 400, { ok: false, error: 'Chưa chọn nhóm nhận báo' }); return true; }
        votuPatch({ on: !!b.on, chatId: chat, lastError: '', retryAfter: 0 }); ctx.sendJson(res, 200, { ok: true }); return true;
      }
      if (p === '/api/zalo/remind/votu/now' && method === 'POST') {
        let b = {}; try { b = JSON.parse((await ctx.readBody(req)) || '{}'); } catch (e) {}
        const chat = String(b.chatId || '').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 80);
        if (!chat) { ctx.sendJson(res, 400, { ok: false, error: 'Chưa chọn nhóm' }); return true; }
        try { const n = await votuSend(chat); ctx.sendJson(res, 200, { ok: true, parts: n }); } catch (e) { ctx.sendJson(res, 200, { ok: false, error: String((e && e.message) || e) }); }
        return true;
      }
      if (p === '/api/zalo/remind' && method === 'GET') { const r = remindCfg(); ctx.sendJson(res, 200, { ok: true, votu: votuCfg(), on: r.on, hour: r.hour, minute: r.minute, chatId: r.chatId, lastDate: r.lastDate, hold: { on: !!(r.hold && r.hold.on), chatId: String((r.hold && r.hold.chatId) || ''), lastDate: String((r.hold && r.hold.lastDate) || '') }, week: { on: !!(r.week && r.week.on), chatId: String((r.week && r.week.chatId) || ''), lastDate: String((r.week && r.week.lastDate) || '') }, buy: { on: !!r.buy.on, chatId: String(r.buy.chatId || ''), lastDate: String(r.buy.lastDate || ''), lastError: String(r.buy.lastError || '') }, chats: seenChats() }); return true; }
      if (p === '/api/zalo/remind/week/preview' && method === 'GET') { try { const B = weekBuild(nextMon()); ctx.sendJson(res, 200, { ok: true, parts: [B.M.tin1, B.M.tin2].filter(Boolean), count: B.D.P.length, base: B.D.base }); } catch (e) { ctx.sendJson(res, 200, { ok: false, error: String((e && e.message) || e) }); } return true; }
      if (p === '/api/zalo/remind/week/preview.png' && method === 'GET') { try { const B = weekBuild(nextMon()); ctx.sendBytes(res, 200, 'image/png', REPORT.dashboardPng(B.D)); } catch (e) { ctx.sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }); } return true; }
      if (p === '/api/zalo/remind/week' && method === 'POST') {
        let b = {}; try { b = JSON.parse((await ctx.readBody(req)) || '{}'); } catch (e) {}
        const r = remindCfg(), w = r.week || {}; w.on = !!b.on; w.chatId = String(b.chatId || '').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 80);
        if (w.on && !w.chatId) { ctx.sendJson(res, 400, { ok: false, error: 'Chưa chọn nhóm nhận báo cáo' }); return true; }
        const n0 = vnNow(); if (w.on && n0.getUTCDay() === 1 && n0.getUTCHours() * 60 + n0.getUTCMinutes() >= 7 * 60 + 30 && !w.lastDate) w.lastDate = vnToday();   // bat sau 7h thu Hai: de tuan sau, khong gui bu
        r.week = w; remindSave(r); ctx.sendJson(res, 200, { ok: true }); return true;
      }
      if (p === '/api/zalo/remind/week/now' && method === 'POST') {
        let b = {}; try { b = JSON.parse((await ctx.readBody(req)) || '{}'); } catch (e) {}
        const chatId = String(b.chatId || '').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 80);
        if (!chatId) { ctx.sendJson(res, 400, { ok: false, error: 'Chưa chọn nhóm' }); return true; }
        try { const k = await weekSend(chatId); ctx.sendJson(res, 200, { ok: true, photo: k.photo, photoErr: k.photoErr || '', parts: k.parts, projects: k.projects }); } catch (e) { ctx.sendJson(res, 200, { ok: false, error: String((e && e.message) || e) }); }
        return true;
      }
      if (p === '/api/zalo/remind/hold/preview' && method === 'GET') { const ps = holdParts(); ctx.sendJson(res, 200, { ok: true, parts: ps, count: ps.length ? (O_count()) : 0 }); return true; }
      if (p === '/api/zalo/remind/hold' && method === 'POST') {
        let b = {}; try { b = JSON.parse((await ctx.readBody(req)) || '{}'); } catch (e) {}
        const r = remindCfg(), h = r.hold || {}; h.on = !!b.on; h.chatId = String(b.chatId || '').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 80);
        if (h.on && !h.chatId) { ctx.sendJson(res, 400, { ok: false, error: 'Chưa chọn nhóm nhận nhắc' }); return true; }
        const n0 = vnNow(); if (h.on && n0.getUTCDay() === 1 && n0.getUTCHours() * 60 + n0.getUTCMinutes() >= 7 * 60 + 30 && !h.lastDate) h.lastDate = vnToday();   // vua bat sau 7:30 thu Hai: de tuan sau, khong gui bu
        r.hold = h; remindSave(r); ctx.sendJson(res, 200, { ok: true }); return true;
      }
      if (p === '/api/zalo/remind/hold/now' && method === 'POST') {
        let b = {}; try { b = JSON.parse((await ctx.readBody(req)) || '{}'); } catch (e) {}
        const chatId = String(b.chatId || '').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 80);
        if (!chatId) { ctx.sendJson(res, 400, { ok: false, error: 'Chưa chọn nhóm' }); return true; }
        try { const k = await holdSend(chatId); ctx.sendJson(res, 200, { ok: true, parts: k }); } catch (e) { ctx.sendJson(res, 200, { ok: false, error: String((e && e.message) || e) }); }
        return true;
      }
      if (p === '/api/zalo/remind/buy/preview' && method === 'GET') { try { const t = vnToday(), dw = new Date(t + 'T00:00:00Z').getUTCDay(); const mon = new Date(Date.parse(t + 'T00:00:00Z') + ((8 - dw) % 7) * 86400000).toISOString().slice(0, 10); const B = buyParts(u.searchParams && u.searchParams.get('now') ? t : mon); ctx.sendJson(res, 200, { ok: true, parts: B.parts, rows: B.rows, projects: B.projects, noDate: B.noDate }); } catch (e) { ctx.sendJson(res, 200, { ok: false, error: String((e && e.message) || e) }); } return true; }
      if (p === '/api/zalo/remind/buy' && method === 'POST') {
        let b = {}; try { b = JSON.parse((await ctx.readBody(req)) || '{}'); } catch (e) {}
        const r = remindCfg(), y = r.buy || {}, chat = String(b.chatId || '').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 80);
        if (b.on && !chat) { ctx.sendJson(res, 400, { ok: false, error: 'Ch\u01b0a ch\u1ecdn nh\u00f3m nh\u1eadn nh\u1eafc' }); return true; }
        if (chat !== y.chatId) { y.delivery = null; y.lastError = ''; y.retryAfter = 0; }
        y.on = !!b.on; y.chatId = chat;
        const n0 = vnNow(); if (y.on && n0.getUTCDay() === 1 && n0.getUTCHours() * 60 + n0.getUTCMinutes() >= 7 * 60 + 30 && !y.lastDate) y.lastDate = vnToday();   // bat sau 7:30 thu Hai: de tuan sau
        r.buy = y; remindSave(r); ctx.sendJson(res, 200, { ok: true }); return true;
      }
      if (p === '/api/zalo/remind/buy/now' && method === 'POST') {
        let b = {}; try { b = JSON.parse((await ctx.readBody(req)) || '{}'); } catch (e) {}
        const chatId = String(b.chatId || '').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 80);
        if (!chatId) { ctx.sendJson(res, 400, { ok: false, error: 'Ch\u01b0a ch\u1ecdn nh\u00f3m' }); return true; }
        if (buyBusy) { ctx.sendJson(res, 200, { ok: false, error: '\u0110ang g\u1eedi, ch\u1edd m\u1ed9t ch\u00fat' }); return true; }
        buyBusy = true;
        try { const k = await buySend(chatId); ctx.sendJson(res, 200, { ok: true, parts: k.parts, rows: k.rows, projects: k.projects }); } catch (e) { ctx.sendJson(res, 200, { ok: false, error: String((e && e.message) || e) }); } finally { buyBusy = false; }
        return true;
      }
      if (p === '/api/zalo/remind/xuong' && method === 'GET') {
        const out = { ok: true, tkToken: !!cfg3().token, tkChats: chats3() }; XUONG_KINDS.forEach(function (k) { const B = xuongText(k, nextMon()); out[k] = Object.assign(xuongCfg(k), { parts: xuongParts(k, B, nextMon()), orders: B.orders, items: B.items }); });
        ctx.sendJson(res, 200, out); return true;
      }
      if (p === '/api/zalo/remind/xuong/demo' && method === 'POST') {   // gui thu vao nhom da chon, khong doi lich thu Hai
        let b = {}; try { b = JSON.parse((await ctx.readBody(req)) || '{}'); } catch (e) {}
        const kind = XUONG_KINDS.indexOf(b.kind) >= 0 ? b.kind : '', c = kind ? xuongCfg(kind) : {};
        if (!kind || !c.chatId) { ctx.sendJson(res, 400, { ok: false, error: 'Chưa chọn loại nhắc hoặc nhóm' }); return true; }
        try { xuongPatch(kind, { chartError: '' }); const n = await xuongSend(kind, c.chatId, nextMon(), true); ctx.sendJson(res, 200, { ok: true, parts: n, chartError: xuongCfg(kind).chartError || '' }); }
        catch (e) { ctx.sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }); }
        return true;
      }
      if (p === '/api/zalo/remind/xuong' && method === 'POST') {
        let b = {}; try { b = JSON.parse((await ctx.readBody(req)) || '{}'); } catch (e) {}
        const kind = XUONG_KINDS.indexOf(b.kind) >= 0 ? b.kind : '', chat = String(b.chatId || '').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 80);
        if (!kind || (b.on && !chat)) { ctx.sendJson(res, 400, { ok: false, error: 'Chưa chọn loại nhắc hoặc nhóm' }); return true; }
        const c = xuongCfg(kind), patch = { on: !!b.on, chatId: chat, lastError: '', retryAfter: 0 };
        const n0 = vnNow(); if (b.on && n0.getUTCDay() === 1 && n0.getUTCHours() * 60 + n0.getUTCMinutes() >= 7 * 60 + 30 && !c.lastDate) patch.lastDate = vnToday();   // bat sau 7:30 thu Hai: de tuan sau
        xuongPatch(kind, patch); ctx.sendJson(res, 200, { ok: true }); return true;
      }
      if (p === '/api/zalo/remind/preview' && method === 'GET') { ctx.sendJson(res, 200, { ok: true, parts: remindParts() }); return true; }
      if (p === '/api/zalo/remind' && method === 'POST') {
        let b = {}; try { b = JSON.parse((await ctx.readBody(req)) || '{}'); } catch (e) {}
        const r = remindCfg(); r.on = !!b.on; r.hour = numIn(b.hour, 0, 23, r.hour); r.minute = numIn(b.minute, 0, 59, r.minute); r.chatId = String(b.chatId || '').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 80);
        if (r.on && !r.chatId) { ctx.sendJson(res, 400, { ok: false, error: 'Chưa chọn nhóm nhận nhắc' }); return true; }
        const n0 = vnNow(); if (r.on && n0.getUTCHours() * 60 + n0.getUTCMinutes() >= r.hour * 60 + r.minute && !r.lastDate) r.lastDate = vnToday();   // vua bat sau gio gui: de mai gui, khong gui bu ngay
        remindSave(r); ctx.sendJson(res, 200, { ok: true }); return true;
      }
      if (p === '/api/zalo/remind/now' && method === 'POST') {
        let b = {}; try { b = JSON.parse((await ctx.readBody(req)) || '{}'); } catch (e) {}
        const chatId = String(b.chatId || '').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 80);
        if (!chatId) { ctx.sendJson(res, 400, { ok: false, error: 'Chưa chọn nhóm' }); return true; }
        try { const k = await remindSend(chatId); ctx.sendJson(res, 200, { ok: true, parts: k }); } catch (e) { ctx.sendJson(res, 200, { ok: false, error: String((e && e.message) || e) }); }
        return true;
      }
    }
    // ---- Chi phi AI (chi chu): /api/zalo/ai/usage ----
    if (p === '/api/zalo/ai/usage' && method === 'GET') {
      const c = aiCfg();
      if (!((c.ownerHash || (ctx.authOn && ctx.authOn())) && ownerMode(req))) { ctx.sendJson(res, 403, { ok: false, error: 'Chỉ chủ mới xem được chi phí AI' }); return true; }
      const M = ctx.loadColl('zalo_meta'); const U0 = M.usage || {}; const L = usageLoad();
      const days = Object.keys(L.U).sort().slice(-30).map(function (k) { return { date: k, usd: L.U[k].usd, ownerUsd: L.U[k].ownerUsd, kinds: L.U[k].kinds || {} }; });
      ctx.sendJson(res, 200, { ok: true, month: monthSpend(), monthKey: new Date().toISOString().slice(0, 7), cap: capOf(), calls: U0.calls || 0, fails: U0.fails || 0, total: U0.usd || 0, model: cfg().model, days: days, today: L.day, monthTable: U0.month || {} });
      return true;
    }
    // ---- Lich su cau hoi AI (chi chu) ----
    if (p === '/api/zalo/ai/asks' && method === 'GET') {
      if (!((aiCfg().ownerHash || (ctx.authOn && ctx.authOn())) && ownerMode(req))) { ctx.sendJson(res, 403, { ok: false, error: 'Chỉ chủ mới xem được lịch sử hỏi' }); return true; }
      const A = ctx.loadColl('ai_asks');
      ctx.sendJson(res, 200, { ok: true, items: Object.keys(A).sort().reverse().slice(0, 100).map(function (k) { return A[k]; }) });
      return true;
    }
    // ---- Hoi nhanh bang AI: /api/zalo/ask {q, history} ----
    if (p === '/api/zalo/ask' && method === 'POST') {
      let b = {}; try { b = JSON.parse((await ctx.readBody(req)) || '{}'); } catch (e) {}
      const q = String(b.q || '').trim().slice(0, 600);
      if (!q) { ctx.sendJson(res, 400, { ok: false, error: 'Chưa có câu hỏi' }); return true; }
      const c0 = cfg(); if (!c0.aiKey && !c0.aiMock) { ctx.sendJson(res, 200, { ok: false, error: 'noai' }); return true; }
      const ident = identOfReq(req), owner = ownerMode(req);
      const g = gate('msg', ident, owner); if (!g.ok) { ctx.sendJson(res, 200, { ok: false, error: g.reason, limit: true }); return true; }
      const capUsd = capOf(); if (capUsd && monthSpend() >= capUsd) { ctx.sendJson(res, 200, { ok: false, error: 'Đã dùng hết hạn mức AI tháng này (' + capUsd + ' USD)', limit: true }); return true; }
      if (!rateOk()) { ctx.sendJson(res, 200, { ok: false, error: 'Hỏi quá nhiều trong 1 giờ, thử lại sau', limit: true }); return true; }
      try {
        const r = await aiAsk(q, b.history);
        addUsage(r.usage.usd, true); usageAdd(ident, 'ask', r.usage.usd, owner);
        askLog(ident, q, r.answer, r.usage.usd, true);
        ctx.sendJson(res, 200, { ok: true, answer: r.answer, usd: owner ? r.usage.usd : undefined });
      } catch (e) { addUsage(0, false); askLog(ident, q, 'Lỗi: ' + String((e && e.message) || e), 0, false); ctx.sendJson(res, 200, { ok: false, error: String((e && e.message) || e) }); }
      return true;
    }

    // ---- Doc ban ve: /api/zalo/draw/start (POST {name,mime,data(base64),careful}) va /api/zalo/draw/job/<id> (GET) ----
    if (p === '/api/zalo/draw/start' && method === 'POST') {
      let b = {}; try { b = JSON.parse(await ctx.readBody(req)); } catch (e) {}
      const mime = String(b.mime || ''), data = String(b.data || '');
      if (!data || data.length > 30 * 1024 * 1024) { ctx.sendJson(res, 400, { ok: false, error: 'File trống hoặc lớn quá 22MB' }); return true; }
      if (!/^(application\/pdf|image\/(jpeg|png|webp|gif))$/.test(mime)) { ctx.sendJson(res, 400, { ok: false, error: 'Chỉ nhận PDF hoặc ảnh (JPG/PNG/WEBP)' }); return true; }
      const c0 = cfg(); if (!c0.aiKey && !c0.aiMock) { ctx.sendJson(res, 400, { ok: false, error: 'Chưa có ANTHROPIC_API_KEY trên Render' }); return true; }
      const ident = identOfReq(req), owner = ownerMode(req), g = gate('draw', ident, owner);
      if (!g.ok) { ctx.sendJson(res, 403, { ok: false, error: g.reason }); return true; }
      const capUsd0 = capOf(); if (capUsd0 && monthSpend() >= capUsd0) { ctx.sendJson(res, 403, { ok: false, error: 'Đã dùng hết hạn mức AI tháng này (' + capUsd0 + ' USD).' }); return true; }
      gcJobs();
      const hash = crypto.createHash('sha256').update(data).update(b.careful ? '2' : '1').digest('hex').slice(0, 32);
      const job = { id: newJobId(), at: Date.now(), status: 'running', stage: 'Bắt đầu', name: String(b.name || 'ban-ve').slice(0, 120), ident: ident, owner: owner, hash: hash };
      DRAW_JOBS[job.id] = job;
      const cache = ctx.loadColl('draw_cache');
      if (cache[hash] && cache[hash].result) { job.result = cache[hash].result; job.usd = 0; job.model = 'cache'; job.status = 'done'; job.stage = 'Đã đọc trước đó (lấy lại kết quả, không tốn tiền)'; ctx.sendJson(res, 200, { ok: true, jobId: job.id, cached: true }); return true; }
      const block = mime === 'application/pdf' ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: data } } : { type: 'image', source: { type: 'base64', media_type: mime, data: data } };
      drawRun(job, block, job.name, !!b.careful);
      ctx.sendJson(res, 200, { ok: true, jobId: job.id }); return true;
    }
    if ((m = p.match(/^\/api\/zalo\/draw\/job\/([A-Za-z0-9\-]+)$/)) && method === 'GET') {
      const job = DRAW_JOBS[m[1]];
      if (!job) { ctx.sendJson(res, 404, { ok: false, error: 'Không thấy lượt đọc này (máy chủ có thể vừa khởi động lại) — bấm đọc lại' }); return true; }
      ctx.sendJson(res, 200, { ok: true, status: job.status, stage: job.stage, error: job.error || '', result: job.status === 'done' ? job.result : null, usd: job.usd || 0, model: job.model || '', secs: Math.round((Date.now() - job.at) / 1000) }); return true;
    }

    // Dien vao VT + lap de nghi mua (nut tren web, sau khi chon cong trinh): body {items?}
    if ((m = p.match(/^\/api\/zalo\/apply\/([A-Za-z0-9\-]+)$/)) && method === 'POST') {
      const X = ctx.loadColl('xuathang'); const doc = X[m[1]];
      if (!doc) { ctx.sendJson(res, 404, { ok: false, error: 'khong thay yeu cau' }); return true; }
      if (doc.status === 'applied') { ctx.sendJson(res, 400, { ok: false, error: 'Da dien roi' }); return true; }
      let b = {}; try { b = JSON.parse((await ctx.readBody(req)) || '{}'); } catch (e) {}
      try { applyBuy(doc, Array.isArray(b.items) ? b.items : null); saveDoc(doc.id, doc, true); ctx.sendJson(res, 200, { ok: true, doc: doc }); }
      catch (e) { ctx.sendJson(res, 400, { ok: false, error: String((e && e.message) || e) }); }
      return true;
    }
    if ((m = p.match(/^\/api\/zalo\/undo\/([A-Za-z0-9\-]+)$/)) && method === 'POST') {
      const X = ctx.loadColl('xuathang'); const doc = X[m[1]];
      if (!doc) { ctx.sendJson(res, 404, { ok: false, error: 'khong thay yeu cau' }); return true; }
      try { undoBuy(doc); saveDoc(doc.id, doc, true); ctx.sendJson(res, 200, { ok: true, doc: doc }); }
      catch (e) { ctx.sendJson(res, 400, { ok: false, error: String((e && e.message) || e) }); }
      return true;
    }

    // Tao yeu cau thu tu giao dien web (vi du dan tin Zalo vao): {text, fromName}
    if (p === '/api/zalo/manual' && method === 'POST') {
      let b = {}; try { b = JSON.parse((await ctx.readBody(req)) || '{}'); } catch (e) {}
      const text = String(b.text || '').slice(0, 4000).trim();
      if (!text) { ctx.sendJson(res, 400, { ok: false, error: 'thieu noi dung' }); return true; }
      const id = nextId();
      const doc = { id: id, at: Date.now(), status: 'draft', source: 'web', fromName: String(b.fromName || '').slice(0, 80), text: text, items: [], orderCode: '', orderId: '', note: '', ai: null, aiError: '', dept: 'cokhi' };
      saveDoc(id, doc, true);
      await analyse(doc, null, identOfReq(req), ownerMode(req)); saveDoc(id, doc, true);
      ctx.sendJson(res, 200, { ok: true, doc: doc }); return true;
    }

    ctx.sendJson(res, 404, { ok: false, error: 'Not found' });
    return true;
  }

  function extSend(chatId, text) { return sendText(chatId, BOT_TAG + String(text || '')); }
  return { handle: handle, ext: { dien: { status: dienStatus, preview: function () { const B = dienBuild(nextMon()); return { base: B.D.base, count: B.D.P.length, parts: reportChunks(DIEN_TAG + B.text) }; }, set: dienSet, register: dienRegister, send: function (chatId) { return dienSend(String(chatId || '')); } }, chats: seenChats, setChatName: setChatName, send: extSend, weekPreview: function () { const B = weekBuild(nextMon()); return { base: B.D.base, count: B.D.P.length, pendingCount: (B.D.pending || []).length, parts: [B.M.tin1, B.M.tin2].filter(Boolean) }; }, weekPng: function () { return REPORT.dashboardPng(weekBuild(nextMon()).D); } }, _test: { dienBuild: dienBuild, dienTick: dienTick, dienSend: dienSend, buyParts: buyParts, buyTick: buyTick, stockFor: stockFor, stockLine: stockLine, buyLine: buyLine, weekSend: weekSend, weekTick: weekTick, reportChunks: reportChunks, remindParts: remindParts, holdParts: holdParts, ruleParse: ruleParse, extract: extract, findPhotoUrl: findPhotoUrl, mediaTypeOf: mediaTypeOf } };
};
