'use strict';
// Bao cao cong viec Dien (bot thu 2): chi don Dien, dung token bot 2, webhook2 ghi nhan nhom, gui tiep khi loi giua chung.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const report = require('../report');
async function main() {
  const orders = {
    ck: { id: '2026-301', code: '2026-301', items: [{ name: 'Máy Cơ khí', status: 'ĐANG SẢN XUẤT' }] },
    d1: { id: 'D-2026-264', code: '2026-264', dept: 'dien', customerInfo: 'CÔNG TY CỔ PHẦN THIẾT BỊ VITECH', items: [{ name: 'Tủ điện máy nghiền', status: 'ĐANG SẢN XUẤT' }], progressSnapshots: [{ deliveryDate: '2027-01-12', tien: 0.2 }],
      materials: [{ name: 'KHONG_DUOC_DANG_VAT_TU' }],
      tdSteps: [{ t: 'Thiết kế bản vẽ', due: '2026-12-01', done: false }, { t: 'Thi công tủ', due: '2026-12-17', done: false, who: 'Nam' }, { t: 'Lập trình', due: '2027-01-05', res: 'Đang làm' }, { t: 'Vỏ tủ', due: '2026-11-01', done: true }] },
    d2: { id: 'D-2026-199', code: '2026-199', dept: 'dien', items: [{ name: 'Tủ', status: 'ĐÃ GIAO' }] },
    d3: { id: 'D-2026-250', code: '2026-250', dept: 'dien', items: [{ name: 'Tủ tạm dừng', status: 'ĐANG SẢN XUẤT' }], hold: { since: '2026-11-01' } }
  };
  const D = report.buildDien(orders, '2026-12-14');
  assert.deepStrictEqual(D.P.map(p => p.code), ['2026-264']);
  assert.strictEqual(D.held, 1);
  const t = report.dienMessage(D);
  assert(t.includes('Thiết kế bản vẽ') && t.includes('trễ 13 ngày'));
  assert(t.includes('Thi công tủ (Nam): hạn Thứ Năm 17/12'));
  assert(t.includes('Lập trình: đang làm'));
  assert(!t.includes('Vỏ tủ') && !t.includes('KHONG_DUOC_DANG_VAT_TU') && !t.includes('2026-301'));
  let calls = [], failText = true;
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', b => { body += b; }); req.on('end', () => {
      calls.push({ url: req.url, msg: JSON.parse(body || '{}') });
      const bad = req.url.endsWith('/sendMessage') && failText;
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: !bad }));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const saved = {}; ['ZALO_BOT_TOKEN', 'ZALO_BOT2_TOKEN', 'ZALO_API_BASE', 'ZALO_WEBHOOK_SECRET'].forEach(k => { saved[k] = process.env[k]; });
  process.env.ZALO_BOT_TOKEN = 'bot1'; process.env.ZALO_BOT2_TOKEN = 'bot2'; process.env.ZALO_WEBHOOK_SECRET = 'secret-main-123';
  process.env.ZALO_API_BASE = 'http://127.0.0.1:' + server.address().port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pq-dien-'));
  const db = { orders: orders, tasks: {}, zalo_meta: { remind: { week: { on: true } } } };
  const iv = [], nat = global.setInterval; global.setInterval = function (fn, ms) { const h = nat(fn, ms); iv.push(h); return h; };
  let api; try { api = require('../zalo')({ DATA_DIR: dir, loadColl: k => db[k] || {}, saveColl: (k, v) => { db[k] = v; } }); } finally { global.setInterval = nat; iv.forEach(clearInterval); }
  try {
    await assert.rejects(api._test.dienSend('grp-dien', true), /Báo cáo Điện/);
    assert.strictEqual(db.zalo_meta.dienWeek.delivery.parts, 0);
    failText = false;
    const r = await api._test.dienSend('grp-dien', true);
    assert(r.parts >= 1);
    assert(calls.every(c => c.url.startsWith('/botbot2/')), 'phai gui bang token bot 2');
    assert.strictEqual(calls[calls.length - 1].msg.chat_id, 'grp-dien');
    const n = calls.length; await api._test.dienSend('grp-dien', true); assert.strictEqual(calls.length, n, 'khong gui lap');
    // set/status/remind khong lam mat cau hinh Dien
    api.ext.dien.set(true, 'grp-dien');
    db.zalo_meta.remind = { week: { on: true, chatId: 'x' } };
    assert.strictEqual(api.ext.dien.status().on, true);
    assert.strictEqual(api.ext.dien.status().chatId, 'grp-dien');
    console.log('PASS: chi don Dien, tdSteps tre/den han/dang lam, khong vat tu, token bot 2, gui tiep khi loi, khong gui lap');
  } finally {
    server.close(); Object.keys(saved).forEach(k => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch(e => { console.error(e); process.exit(1); });
