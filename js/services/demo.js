// 데모 모드: 로그인과 Google Drive 없이 실행합니다.
// Google Sheets/Drive API를 흉내 내는 메모리 저장소를 fetch 앞에 끼워 넣기 때문에,
// 화면과 업무 규칙은 실제와 똑같은 코드로 동작합니다. 새로고침하면 모든 데이터가 사라집니다.
import { GOOGLE } from '../core/config.js';
import { SHEET } from '../core/schema.js';
import { state } from '../core/state.js';
import { table } from './api.js';
import { ensureLedgerSheet } from './dbService.js';
import { previewImport, applyImport } from './dictionaryService.js';
import { nowString, dateString } from '../utils/formatter.js';
import { formatSeqId } from '../utils/idGenerator.js';

const files = new Map();
let seq = 0;

function colNum(s) { let n = 0; for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }

function parseRange(r) {
  const m = r.match(/^'((?:[^']|'')+)'!(.*)$/);
  const sheet = m[1].replace(/''/g, "'");
  const [a, b] = m[2].split(':');
  const cell = (x) => { const mm = (x || '').match(/^([A-Z]*)(\d*)$/); return { c: mm[1] ? colNum(mm[1]) : null, r: mm[2] ? Number(mm[2]) : null }; };
  const s = cell(a);
  const e = b !== undefined ? cell(b) : { c: s.c, r: s.r };
  return { sheet, c1: s.c || 1, r1: s.r || 1, c2: e.c, r2: e.r };
}

function grid(id, sheet) {
  const f = files.get(id);
  if (!f.sheets.has(sheet)) throw Object.assign(new Error(`시트 없음: ${sheet}`), { status: 400 });
  return f.sheets.get(sheet);
}

const isBlank = (v) => v === '' || v == null;

function readRange(id, r) {
  const p = parseRange(r);
  const g = grid(id, p.sheet);
  const out = [];
  const last = p.r2 ?? g.length;
  for (let i = p.r1; i <= last && i <= g.length; i += 1) {
    const row = g[i - 1] || [];
    out.push(row.slice(p.c1 - 1, p.c2 ?? row.length));
  }
  while (out.length && out[out.length - 1].every(isBlank)) out.pop();
  return out.map((row) => { const rr = [...row]; while (rr.length && isBlank(rr[rr.length - 1])) rr.pop(); return rr; });
}

function writeRange(id, r, values) {
  const p = parseRange(r);
  const g = grid(id, p.sheet);
  values.forEach((row, i) => {
    const ri = p.r1 - 1 + i;
    while (g.length <= ri) g.push([]);
    row.forEach((v, j) => { g[ri][p.c1 - 1 + j] = v; });
  });
}

const reply = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
// 데모 저장소 응답 지연 (실제 인터넷 느낌). 시험에서는 setDemoLatency(0, 0)으로 끔
let latency = [40, 100];
export const setDemoLatency = (min, max = min) => { latency = [min, max]; };
const delay = () => (latency[1] > 0 ? new Promise((r) => setTimeout(r, latency[0] + Math.random() * (latency[1] - latency[0]))) : Promise.resolve());

export const demoStats = { calls: 0, cellsRead: 0 };
/** 시트 번호(sheetId): 시트를 지우거나 이름을 바꿔도 변하지 않게 따로 관리 */
let sheetSeq = 100;
function sheetIdOf(f, title) {
  if (!f.ids) f.ids = new Map();
  if (!f.ids.has(title)) f.ids.set(title, ++sheetSeq);
  return f.ids.get(title);
}
const titleOfId = (f, id) => [...(f.ids || new Map()).entries()].find(([, v]) => v === Number(id))?.[0];

async function handle(url, opts = {}) {
  demoStats.calls += 1;
  await delay();
  const u = new URL(url);
  const method = opts.method || 'GET';
  // 파일 올리기 (영수증): multipart 본문에서 메타데이터와 파일 내용을 꺼내 메모리에 보관
  if (url.startsWith('https://www.googleapis.com/upload/drive/v3/files')) {
    const bytes = new Uint8Array(await opts.body.arrayBuffer());
    const latin = new TextDecoder('latin1').decode(bytes);
    const boundary = String(opts.headers?.['Content-Type'] || '').match(/boundary=(\S+)/)?.[1] || '';
    const sep = `\r\n--${boundary}`;
    const metaStart = latin.indexOf('\r\n\r\n') + 4; const metaEnd = latin.indexOf(sep, metaStart);
    const meta = JSON.parse(new TextDecoder('utf-8').decode(bytes.slice(metaStart, metaEnd)));
    const dataStart = latin.indexOf('\r\n\r\n', metaEnd + sep.length) + 4; const dataEnd = latin.lastIndexOf(`${sep}--`);
    const nid = `DEMOFILE${++seq}`;
    files.set(nid, { id: nid, title: meta.name, app: meta.appProperties || {}, blob: new Blob([bytes.slice(dataStart, dataEnd)], { type: meta.mimeType }) });
    return reply({ id: nid, name: meta.name, mimeType: meta.mimeType, webViewLink: `#demo-file-${nid}` });
  }
  const body = typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
  if (url.startsWith(GOOGLE.userInfo)) return reply({ email: 'demo@propel.local', name: '데모 사용자' });

  if (url.startsWith(GOOGLE.driveBase)) {
    const rest = u.pathname.replace('/drive/v3/files', '');
    if (!rest && method === 'GET') {
      const m = (u.searchParams.get('q') || '').match(/key='(\w+)' and value='(\w+)'/);
      return reply({ files: [...files.values()].filter((f) => m && f.app[m[1]] === m[2]).map((f) => ({ id: f.id, name: f.title })) });
    }
    if (!rest && method === 'POST') { // 폴더 만들기
      const nid = `DEMOFOLDER${++seq}`;
      files.set(nid, { id: nid, title: body.name, app: body.appProperties || {}, folder: true });
      return reply({ id: nid, name: body.name, webViewLink: '#' });
    }
    const [, id, op] = rest.split('/');
    if (!files.has(id)) return reply({ error: { message: 'File not found' } }, 404);
    if (op === 'permissions' && method === 'POST') return reply({ id: 'anyoneWithLink' });
    if (method === 'GET' && u.searchParams.get('alt') === 'media' && files.get(id).blob) return new Response(files.get(id).blob, { status: 200 });
    if (method === 'PATCH') { Object.assign(files.get(id).app, body.appProperties); return reply({ id }); }
    if (op === 'copy') {
      const src = files.get(id);
      const nid = `DEMO${++seq}`;
      files.set(nid, { id: nid, title: body.name, app: { ...src.app, ...body.appProperties }, sheets: new Map([...src.sheets].map(([k, v]) => [k, v.map((r) => [...r])])) });
      return reply({ id: nid, name: `${body.name} (데모, 실제로 저장되지 않음)`, webViewLink: '#/settings' });
    }
  }

  const path = decodeURIComponent(u.pathname.replace('/v4/spreadsheets', ''));
  if (path === '' && method === 'POST') {
    const id = `DEMO${++seq}`;
    files.set(id, { id, title: `${body.properties.title} (데모)`, app: {}, sheets: new Map(body.sheets.map((s) => [s.properties.title, []])) });
    return reply({ spreadsheetId: id });
  }
  const m = path.match(/^\/([^/:]+)(.*)$/);
  const id = m?.[1];
  const rest = m?.[2] ?? '';
  if (!files.has(id)) return reply({ error: { message: 'Requested entity was not found.' } }, 404);
  const f = files.get(id);
  try {
    if (rest === '' && method === 'GET') {
      return reply({
        spreadsheetId: id, spreadsheetUrl: '#/settings', properties: { title: f.title },
        // 실제 구글처럼: 새 시트는 1,000행 × 26열, 줄을 더하면 행이 늘어남
        sheets: [...f.sheets.keys()].map((t) => ({ properties: { sheetId: sheetIdOf(f, t), title: t, gridProperties: { rowCount: Math.max(1000, f.sheets.get(t).length), columnCount: Math.max(26, ...f.sheets.get(t).map((r) => r.length)) } } })),
      });
    }
    if (rest === ':batchUpdate') {
      body.requests.forEach((r) => {
        if (r.addSheet) { f.sheets.set(r.addSheet.properties.title, []); sheetIdOf(f, r.addSheet.properties.title); }
        else if (r.deleteSheet) { const t = titleOfId(f, r.deleteSheet.sheetId); f.sheets.delete(t); f.ids.delete(t); }
        else if (r.deleteDimension) { const d = r.deleteDimension.range; const rows = f.sheets.get(titleOfId(f, d.sheetId)); rows.splice(d.startIndex, d.endIndex - d.startIndex); }
        else if (r.updateCells && !r.updateCells.rows) { const g = r.updateCells.range; const rows = f.sheets.get(titleOfId(f, g.sheetId)); for (let i = g.startRowIndex; i < Math.min(g.endRowIndex, rows.length); i += 1) rows[i] = []; } // 값 지우기 (기록 초기화)
        else if (r.updateSheetProperties) { const pr = r.updateSheetProperties.properties; const old = titleOfId(f, pr.sheetId); const rows = f.sheets.get(old); f.sheets.delete(old); f.ids.delete(old); f.sheets.set(pr.title, rows); f.ids.set(pr.title, pr.sheetId); }
        else throw Object.assign(new Error(`데모에서 지원하지 않는 구조 변경: ${Object.keys(r)[0]}`), { status: 400 });
      });
      return reply({});
    }
    if (rest.startsWith('/sheets/') && rest.endsWith(':copyTo')) {
      const t = titleOfId(f, Number(rest.slice(8, -7)));
      const dest = files.get(body.destinationSpreadsheetId);
      if (!t || !dest) return reply({ error: { message: '복사할 시트나 대상 파일이 없습니다.' } }, 404);
      const nt = `${t}의 사본`;
      dest.sheets.set(nt, f.sheets.get(t).map((r) => [...r]));
      return reply({ sheetId: sheetIdOf(dest, nt), title: nt });
    }
    if (rest === '/values:batchGet') { const vr = u.searchParams.getAll('ranges').map((r) => ({ range: r, values: readRange(id, r) })); vr.forEach((v) => v.values.forEach((row) => { demoStats.cellsRead += row.length; })); return reply({ valueRanges: vr }); }
    if (rest === '/values:batchUpdate') { body.data.forEach((d) => writeRange(id, d.range, d.values)); return reply({}); }
    if (rest.startsWith('/values/') && rest.endsWith(':append')) {
      const p = parseRange(rest.slice(8, -7));
      const g = grid(id, p.sheet);
      let last = g.length;
      while (last > 0 && (g[last - 1] || []).every(isBlank)) last -= 1;
      body.values.forEach((row, i) => { g[last + i] = [...row]; });
      return reply({ updates: { updatedRange: `'${p.sheet}'!A${last + 1}:Z${last + body.values.length}` } });
    }
    if (rest.startsWith('/values/') && method === 'PUT') { writeRange(id, rest.slice(8), body.values); return reply({}); }
  } catch (e) {
    return reply({ error: { message: e.message } }, e.status || 500);
  }
  return reply({ error: { message: `데모에서 지원하지 않는 요청: ${method} ${path}` } }, 400);
}

let installed = false;
/** Google API 주소로 가는 fetch 만 가로챕니다. 다른 요청은 그대로 통과합니다. */
export function installDemoBackend() {
  if (installed) return;
  installed = true;
  const realFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (input, opts) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('https://sheets.googleapis.com/') || url.startsWith('https://www.googleapis.com/')) return handle(url, opts);
    return realFetch(input, opts);
  };
}

// ---------- 예시 데이터: 제품사전 + 90일 운영 흉내 ----------
// 같은 결과가 나오도록 고정된 난수를 씁니다.
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

let demoPeople = [];

export async function seedDemoData() {
  const { PRODUCT_NAME_MAP, KNOWN_MODEL_CODES, PRODUCT_CODE_INFO } = await import('../data/productMap.js');
  state.demo = true;
  // 1. 실제 기능(제품사전 가져오기)으로 제품과 사전을 만듦
  await applyImport(previewImport({ map: PRODUCT_NAME_MAP, known: KNOWN_MODEL_CODES, info: PRODUCT_CODE_INFO || {} }));

  const rand = rng(20261120);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const who = 'demo@propel.local';
  const popularity = new Map();
  Object.values(PRODUCT_NAME_MAP).forEach((code) => popularity.set(code, (popularity.get(code) || 0) + 1));

  // 2. 바코드(예시)와 안전재고: 마켓 상품명이 많은 모델일수록 잘 팔리는 것으로 가정
  const products = (await table.read(SHEET.PRODUCTS)).map((p, i) => {
    const pop = popularity.get(p.groupId) || 1;
    const safety = p.categoryCode === 'CT98' ? 0 : Math.max(3, Math.min(25, Math.round(pop * 1.1)));
    return { ...p, pop, barcode: `880${String(1000000000 + i * 7919).slice(0, 10)}`, safetyStock: safety, baseSafetyStock: Math.ceil(safety / 2) };
  });
  // 악세사리(부품·소모품 분류)는 같은 브랜드의 대표 본제품에 연결 (예시)
  products.forEach((p) => {
    p.kind = p.categoryCode === 'CT98' ? '악세사리' : '본제품';
    if (p.kind === '악세사리') {
      const want = /팁|오일|WTIP|TSL/i.test(p.name) ? 'CT07' : 'CT01';
      const parent = products.filter((x) => x.categoryCode === want && x.brandCode === p.brandCode).sort((a, b) => b.pop - a.pop)[0];
      p.parentModel = parent?.groupId || '';
    }
  });
  await table.writeRows(SHEET.PRODUCTS, products);
  const weighted = products.flatMap((p) => Array(Math.max(1, Math.round(p.pop ** 1.3))).fill(p));

  // 예시 받는 사람 60명 (흔한 성+이름 조합, 연락처는 010-0000-xxxx 로 실제 번호가 아님)
  const SUR = ['김', '이', '박', '최', '정', '강', '조', '윤', '장', '임', '한', '오', '서', '신', '권'];
  const GIV = ['민준', '서연', '도윤', '지우', '예준', '하은', '시우', '수아', '주원', '지호', '현우', '은서', '건우', '채원', '우진'];
  const CITY = ['경북 구미시', '대구 북구', '경북 칠곡군', '충남 보령시', '경기 화성시', '서울 강서구', '부산 사하구', '전북 전주시', '강원 원주시', '경남 김해시'];
  const people = demoPeople = Array.from({ length: 60 }, (_, i) => ({
    name: `${SUR[i % SUR.length]}${GIV[(i * 7) % GIV.length]}`, mobile: i % 3 === 0 ? `0502-0000-${String(2001 + i * 13).slice(-4)}` : `010-0000-${String(1001 + i * 37).slice(-4)}`,
    address: `${CITY[i % CITY.length]} 예시로 ${10 + i}`,
  }));
  const orderRows = [];

  // 3. 90일 거래 흉내
  const W = ['W001', 'W002', 'W003', 'W004'];
  const stock = new Map();
  const get = (p, w) => stock.get(`${p}|${w}`) || 0;
  const lines = [];
  const txns = [];
  const today = new Date();
  const dayCounter = new Map();
  let clock = null;
  const newTxn = (date) => {
    const ds = dateString(date).replace(/-/g, '');
    const n = (dayCounter.get(ds) || 0) + 1;
    dayCounter.set(ds, n);
    clock = new Date(clock.getTime() + (8 + Math.floor(rand() * 25)) * 60000);
    return { txnId: `T${ds}${String(n).padStart(4, '0')}`, createdAt: nowString(clock) };
  };
  const post = (date, header, items) => {
    const t = newTxn(date);
    const out = items.map((it, i) => {
      const after = get(it.productId, it.warehouseId) + it.qty;
      stock.set(`${it.productId}|${it.warehouseId}`, after);
      const kind = it.type === 'CXL' ? 'CXL' : it.type.split('_')[0];
      return {
        txnId: t.txnId, line: i + 1, bizDate: dateString(date), createdAt: t.createdAt, kind, type: it.type,
        productId: it.productId, warehouseId: it.warehouseId, qty: it.qty, after, counterWarehouseId: it.counter || '',
        refNo: header.refNo || '', partner: header.partner || '', memo: it.memo || header.memo || '', originTxnId: it.origin || '',
        cancelled: 'N', cancelTxnId: '', assetId: it.assetId || '', adjustmentId: it.adjustmentId || '', requestId: `demo-${t.txnId}`, createdBy: who,
        companyCode: it.companyCode ?? header.companyCode ?? '', taskNo: '',
      };
    });
    lines.push(...out);
    txns.push({ txnId: t.txnId, date, lines: out });
    return t.txnId;
  };

  const OUT_MIX = [['OUT_ONLINE', '카페24'], ['OUT_ONLINE', '카페24'], ['OUT_ONLINE', '스마트스토어'], ['OUT_ONLINE', '11번가'], ['OUT_ROCKET', '쿠팡 로켓그로스'], ['OUT_ROCKET', '쿠팡 로켓그로스'], ['OUT_RETAIL', '매장 판매'], ['OUT_EXCHANGE', '교환']];
  const WH_MIX = ['W001', 'W001', 'W001', 'W001', 'W001', 'W001', 'W002', 'W002', 'W003', 'W004'];
  const adjustments = []; const assets = []; const assetHistory = [];
  let adjSeq = 0; let assetSeq = 0; let cancelled = 0;

  for (let back = 89; back >= 0; back -= 1) {
    const date = new Date(today); date.setDate(date.getDate() - back);
    clock = new Date(date); clock.setHours(8, 30, 0, 0);
    if (back === 89) {
      // 기초재고: 창고별 한 거래
      W.forEach((w, wi) => {
        const items = products.filter(() => wi === 0 || rand() < 0.45).map((p) => ({
          type: 'IN_GENERAL', productId: p.id, warehouseId: w, qty: Math.max(1, Math.round((wi === 0 ? 1.2 : 0.4) * p.pop * (0.5 + rand()) + (wi === 0 ? 2 : 0))),
        }));
        post(date, { memo: '기초재고 등록', partner: '' }, items);
      });
      continue;
    }
    const weekend = [0, 6].includes(date.getDay());
    // 반품 (전날 출고분 중 하나)
    if (rand() < 0.25) post(date, { partner: '카페24', memo: '고객 반품', companyCode: pick(['CO01', 'CO02', 'CO03']) }, [{ type: 'IN_RETURN', productId: pick(weighted).id, warehouseId: 'W001', qty: 1 }]);
    // 주문 출고
    const orders = Math.round((weekend ? 3 : 9) + rand() * (weekend ? 4 : 9));
    for (let o = 0; o < orders; o += 1) {
      const p = pick(weighted);
      const qty = rand() < 0.85 ? 1 : 2;
      let w = pick(WH_MIX);
      if (get(p.id, w) < qty) w = W.find((x) => get(p.id, x) >= qty);
      if (!w) continue;
      const [type, partner] = pick(OUT_MIX);
      const companyCode = pick(['CO01', 'CO01', 'CO01', 'CO02', 'CO02', 'CO03']);
      const refNo = `${dateString(date).replace(/-/g, '')}-${String(Math.floor(rand() * 1e7)).padStart(7, '0')}-0`;
      const txnId = post(date, { refNo, partner, companyCode }, [{ type, productId: p.id, warehouseId: w, qty: -qty }]);
      if (type !== 'OUT_EXCHANGE') {
        const who2 = pick(people);
        const names = Object.entries(PRODUCT_NAME_MAP).filter(([, m]) => m === p.groupId);
        orderRows.push({ bizDate: dateString(date), companyCode, channel: partner, orderNo: refNo, orderGroupNo: refNo.slice(0, -2), marketOrderNo: '', productId: p.id,
          productName: names.length ? pick(names)[0] : p.name, qty, receiver: who2.name, buyer: who2.name, mobile: who2.mobile, phone: '', address: who2.address,
          deliveryMemo: rand() < 0.3 ? '문 앞' : '', txnId, line: 1, returnedQty: 0, status: '출고', createdAt: nowString(clock), createdBy: who });
      }
    }
    // 가끔 며칠 전 출고를 고객 취소 (원거래에 취소 표시 + 오늘 날짜로 역거래)
    if (cancelled < 4 && back % 17 === 5) {
      const candidates = txns.filter((t) => t.lines[0].kind === 'OUT' && t.lines[0].cancelled === 'N' && (date - t.date) / 864e5 >= 1);
      const t = candidates[Math.floor(rand() * candidates.length)];
      if (t) {
        const cxl = post(date, { memo: '취소: 고객 주문 취소', refNo: t.lines[0].refNo }, t.lines.map((l) => ({ type: 'CXL', productId: l.productId, warehouseId: l.warehouseId, qty: -l.qty, origin: t.txnId, memo: '취소: 고객 주문 취소', companyCode: l.companyCode })));
        orderRows.forEach((o) => { if (o.txnId === t.txnId) o.status = '주문취소'; });
        t.lines.forEach((l) => { l.cancelled = 'Y'; l.cancelTxnId = cxl; });
        cancelled += 1;
      }
    }
    // 3일마다 발주 입고: 전체 재고가 안전재고 이하인 제품
    if (back % 3 === 0 && back > 4) {
      // 최근 마지막 며칠은 일부러 보충하지 않아 안전재고 미달 알림이 보이도록 함
      const items = products.filter((p) => p.safetyStock && W.reduce((a, w) => a + get(p.id, w), 0) <= Math.ceil(p.safetyStock * 1.6) && (back > 20 ? rand() < 0.9 : rand() < 0.45))
        .map((p) => ({ type: 'IN_PO', productId: p.id, warehouseId: 'W001', qty: p.safetyStock * 2 + 4 + Math.floor(rand() * 6) }));
      if (items.length) post(date, { partner: '본사 발주', refNo: `PO-${dateString(date)}`, memo: '정기 발주 입고' }, items);
    }
    // 주 1회 창고 이동: 남도 → 다른 창고 (인기 제품 보충)
    if (date.getDay() === 2) {
      ['W002', 'W003'].forEach((to) => {
        const items = [];
        products.filter((p) => p.pop >= 8 && get(p.id, to) < 2 && get(p.id, 'W001') > 6).slice(0, 4).forEach((p) => {
          items.push({ type: 'TRF_OUT', productId: p.id, warehouseId: 'W001', qty: -3, counter: to }, { type: 'TRF_IN', productId: p.id, warehouseId: to, qty: 3, counter: 'W001' });
        });
        if (items.length) post(date, { memo: '주간 재고 보충' }, items);
      });
    }
    // 2일 전: 업체 대량 주문으로 인기 모델 6개가 안전재고 아래로 (알림 기능 확인용 시나리오)
    if (back === 2) {
      const ranked = products.filter((p) => p.safetyStock).sort((a, b) => b.pop - a.pop);
      const items = [];
      [2, 5, 9, 14, 20, 27].map((i) => ranked[i]).filter(Boolean).forEach((p) => {
        const total = W.reduce((a, w) => a + get(p.id, w), 0);
        let need = total - Math.max(0, p.safetyStock - 1 - Math.floor(rand() * 3));
        W.forEach((w) => {
          const take = Math.min(need, get(p.id, w));
          if (take > 0) { items.push({ type: 'OUT_RETAIL', productId: p.id, warehouseId: w, qty: -take }); need -= take; }
        });
      });
      if (items.length) post(date, { partner: '○○건설 (대량 주문)', refNo: `B2B-${dateString(date)}`, memo: '업체 대량 납품', companyCode: 'CO01' }, items);
    }
    // 30일 전: 반품 리퍼·전시 자산 전환
    if (back === 30) {
      [['RH-0810', 'REFURB', '반품 점검 결과 리퍼 판정'], ['PHW407G', 'DISPLAY', '매장 전시용'], ['PIG22R', 'REFURB', '외관 스크래치']].forEach(([model, status, reason]) => {
        const p = products.find((x) => x.groupId === model);
        if (!p || get(p.id, 'W001') < 1) return;
        assetSeq += 1;
        const id = formatSeqId('A', assetSeq, 6);
        const txnId = post(date, { memo: '자산 전환' }, [{ type: 'CNV_TO_ASSET', productId: p.id, warehouseId: 'W001', qty: -1, assetId: id, memo: `자산 전환: ${reason}` }]);
        const at = nowString(clock);
        assets.push({ id, productId: p.id, status, warehouseId: 'W001', identifier: '', source: '일반재고 전환', sourceTxnId: txnId, state: '보유', closedAt: '', closeReason: '', closeTxnId: '', createdAt: at, createdBy: who, updatedAt: at, updatedBy: who, version: 1 });
        assetHistory.push({ id: `H${txnId}${assetSeq}`, assetId: id, event: '등록', fromStatus: '', toStatus: status, fromWarehouseId: '', toWarehouseId: 'W001', reason, by: who, at });
      });
    }
    // 12일 전: 중고 매입 자산 (일반재고 영향 없음) + 하나는 판매 종료
    if (back === 12) {
      const p = products.find((x) => x.groupId === 'PHWG190') || products[0];
      ['USED', 'USED'].forEach((status, i) => {
        assetSeq += 1;
        const id = formatSeqId('A', assetSeq, 6);
        const at = nowString(clock);
        const closed = i === 1;
        assets.push({ id, productId: p.id, status, warehouseId: 'W002', identifier: `중고 매입 #${i + 1}`, source: '외부 입고', sourceTxnId: '', state: closed ? '종료' : '보유', closedAt: closed ? at : '', closeReason: closed ? '판매' : '', closeTxnId: '', createdAt: at, createdBy: who, updatedAt: at, updatedBy: who, version: closed ? 2 : 1 });
        assetHistory.push({ id: `HU${assetSeq}`, assetId: id, event: '등록', fromStatus: '', toStatus: status, fromWarehouseId: '', toWarehouseId: 'W002', reason: '중고 매입', by: who, at });
        if (closed) assetHistory.push({ id: `HU${assetSeq}C`, assetId: id, event: '종료(판매)', fromStatus: status, toStatus: status, fromWarehouseId: 'W002', toWarehouseId: 'W002', reason: '중고 판매', by: who, at });
      });
    }
    // 20일 전: 남도 정기 실사 (3품목 차이)
    if (back === 20) {
      const counted = products.filter((p) => get(p.id, 'W001') > 4).slice(5, 11);
      const at = nowString(clock);
      const recs = counted.map((p, i) => {
        adjSeq += 1;
        const book = get(p.id, 'W001');
        const diff = i < 3 ? [-1, 1, -2][i] : 0;
        return { id: formatSeqId('J', adjSeq, 6), countedAt: at, productId: p.id, warehouseId: 'W001', bookQty: book, countedQty: book + diff, diff, reasonCode: 'AR01', reason: '월말 정기 실사', manager: who, confirmedAt: at, txnId: '' };
      });
      const txnId = post(date, { memo: '재고조정 실사 차이' }, recs.filter((r) => r.diff).map((r) => ({ type: r.diff > 0 ? 'ADJ_PLUS' : 'ADJ_MINUS', productId: r.productId, warehouseId: 'W001', qty: r.diff, adjustmentId: r.id, memo: '실사 차이: 월말 정기 실사' })));
      recs.forEach((r) => { if (r.diff) r.txnId = txnId; });
      adjustments.push(...recs);
    }
  }

  // 4. 시트에 저장
  const byYear = new Map();
  lines.forEach((l) => { const y = Number(l.txnId.slice(1, 5)); (byYear.get(y) || byYear.set(y, []).get(y)).push(l); });
  let lastRowValue = '';
  for (const [year, rows] of byYear) {
    const sheet = await ensureLedgerSheet(year);
    rows.sort((a, b) => a.txnId.localeCompare(b.txnId) || a.line - b.line);
    const saved = await table.append(sheet, rows);
    if (year === today.getFullYear()) lastRowValue = `${sheet}:${saved[saved.length - 1]._row}`;
  }
  const now = nowString();
  const lastLine = new Map();
  lines.forEach((l) => lastLine.set(`${l.productId}|${l.warehouseId}`, l));
  await table.append(SHEET.STOCK, [...stock.entries()].map(([k, qty]) => {
    const [productId, warehouseId] = k.split('|');
    const l = lastLine.get(k);
    return { productId, warehouseId, qty, lastTxnId: l.txnId, lastLine: l.line, updatedAt: now };
  }));
  orderRows.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).forEach((o, i) => { o.id = formatSeqId('O', i + 1, 7); });
  await table.append(SHEET.ORDERS, orderRows);
  await table.append(SHEET.ADJUSTMENTS, adjustments);
  await table.append(SHEET.ASSETS, assets);
  await table.append(SHEET.ASSET_HISTORY, assetHistory);
  const settings = await table.read(SHEET.SETTINGS);
  const set = (key, value) => { const r = settings.find((x) => x.key === key); return r ? { ...r, value } : null; };
  const todayKey = dateString(today).replace(/-/g, '');
  const todayCount = lines.filter((l) => l.txnId.startsWith(`T${todayKey}`)).reduce((m, l) => Math.max(m, Number(l.txnId.slice(9))), 0);
  await table.writeRows(SHEET.SETTINGS, [set('마지막거래번호', `${todayKey}:${todayCount}`), set('마지막자산번호', String(assetSeq)), set('마지막조정번호', String(adjSeq)), set('원장마지막행', lastRowValue), set('마지막주문상세번호', String(orderRows.length)), set('주문상세마지막행', String(orderRows.length + 1))].filter(Boolean));
}

/**
 * 데모 시나리오: 실제 업무 기능(반품·교환·검수·대여)을 그대로 호출해 진행 중인 건을 만듭니다.
 * seedDemoData 후 DB에 연결된 상태에서 호출하세요.
 */
export async function seedDemoScenario() {
  const people = demoPeople.length ? demoPeople : [{ name: '예시고객', mobile: '010-0000-0000', address: '예시로 1' }];
  const { searchOrders } = await import('./orderService.js');
  const rma = await import('./rmaService.js');
  const rental = await import('./rentalService.js');
  const { postInOut } = await import('./transactionService.js');
  const { RENTAL_ITEMS } = await import('../data/rentalItems.js');
  const ago = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return dateString(d); };
  // 대여 장비: 회사 대여 리스트의 장비 정보
  const now = nowString();
  const items = RENTAL_ITEMS.map((x) => ({ ...x, note: '', active: 'Y', createdAt: now, createdBy: 'demo@propel.local', updatedAt: now, updatedBy: 'demo@propel.local', version: 1 }));
  for (let i = 0; i < items.length; i += 400) await table.append(SHEET.RENTAL_ITEMS, items.slice(i, i + 400));
  await rental.loadRentalItems(true);
  const fleet = (await rental.rentalFleet(true)).filter((x) => x.available);
  const pickUnit = (re) => fleet.find((x) => re.test(`${x.item.item} ${x.item.subCat}`) && !used.has(x.item.code)) || fleet.find((x) => !used.has(x.item.code));
  const used = new Set();
  const rent = async (re, who2, start, due) => { const x = pickUnit(re); used.add(x.item.code); return rental.startRental(x.item, { renter: who2, mobile: '010-0000-30' + String(used.size).padStart(2, '0'), address: '경북 구미시 예시로 ' + used.size, startDate: ago(start), dueDate: ago(due), channel: '전화' }); };
  await rent(/고압세척기/, '김예시', 1, -2);
  await rent(/발전기/, '박예시', 6, 2);
  await rent(/열풍기/, '최예시', 3, -1);
  const back = await rent(/청소기/, '이예시', 8, 3);
  await rental.returnRental(back, { returnedDate: ago(1), condition: '이상', symptom: '흡입 호스 찢어짐' });

  // 반품·교환: 주문 상세에서 접수한 건 + 직접 접수 건, 처리 상태별
  const recent = (await searchOrders({ from: ago(20) })).filter((o) => o.status === '출고' && o.receiver);
  const pickOrder = (i) => recent[(i * 3) % recent.length];
  const base = state.warehouses.find((w) => w.isBase === 'Y')?.id || 'W001';
  const stockOf = (pid) => state.stock.find((s) => s.productId === pid && s.warehouseId === base)?.qty || 0;
  const h = '데모담당';
  await rma.createRma({ orderId: pickOrder(0).id, type: '반품', qty: 1, reasonCode: 'RR01', reason: '단순 변심, 미개봉', pickupDate: ago(1), handler: h, progress: `${ago(1).slice(5).replace('-', '/')} 회수요청 완료` });
  const o2 = pickOrder(1);
  const r2 = await rma.createRma({ orderId: o2.id, type: '교환', qty: 1, reasonCode: 'RR02', reason: '작동 불량', exchangeProductId: o2.productId, handler: h });
  if (stockOf(o2.productId) < 1) await postInOut({ type: 'IN_PO', warehouseId: base, items: [{ productId: o2.productId, qty: 3 }], memo: '데모 보충' });
  await rma.shipExchange(r2, { warehouseId: base, productId: o2.productId, qty: 1 });
  const r3 = await rma.createRma({ orderId: pickOrder(2).id, type: '교환', qty: 1, reasonCode: 'RR04', reason: '다른 모델 수령', handler: h });
  await rma.receiveRma(r3, { warehouseId: base, condition: '정상' });
  const r4 = await rma.createRma({ orderId: pickOrder(3).id, type: '반품', qty: 1, reasonCode: 'RR05', reason: '배송 중 박스 찌그러짐', handler: h });
  await rma.receiveRma(r4, { warehouseId: base, condition: '불량', symptom: '외관 파손, 작동 확인 필요' });
  const r5 = await rma.createRma({ orderId: pickOrder(4).id, type: '반품', qty: 1, reasonCode: 'RR03', reason: '고객 오주문', handler: h });
  const r5b = await rma.receiveRma(r5, { warehouseId: base, condition: '정상' });
  await rma.completeRma(r5b, { handler: h });
  const r6 = await rma.createRma({ orderId: pickOrder(5).id, type: '반품', qty: 1, reasonCode: 'RR05', reason: '쿠팡 배송 중 파손', handler: h });
  await rma.setCompensation(r6, '보상신청', '쿠팡 파손 보상 신청');
  const anyProduct = state.products.find((p) => p.groupId === 'RH-0810') || state.products[0];
  // 같은 모델을 "10명이 1개씩" 산 일괄 출고와 "1명이 10개" 산 출고 (거래 내역·주문 상세에서 차이 확인용)
  const { postOutWithOrders } = await import('./orderService.js');
  await postInOut({ type: 'IN_PO', warehouseId: base, items: [{ productId: anyProduct.id, qty: 25 }], partner: '본사 발주', memo: '데모: 예시 출고용 입고' });
  const today = dateString().replace(/-/g, '');
  await postOutWithOrders({ type: 'OUT_ONLINE', warehouseId: base, companyCode: 'CO01', memo: '데모: 10명이 1개씩 (카페24 일괄 출고)', items: Array.from({ length: 10 }, (_, i) => {
    const who2 = people[(i * 5) % people.length]; const ch = i % 3 ? '스마트스토어' : '쿠팡'; const no = `${today}-90000${i}-01`;
    return { productId: anyProduct.id, qty: 1, refNo: no, partner: ch, order: { channel: ch, orderNo: no, productName: anyProduct.name, receiver: who2.name, mobile: who2.mobile, address: who2.address } };
  }) });
  await postOutWithOrders({ type: 'OUT_ONLINE', warehouseId: base, companyCode: 'CO01', memo: '데모: 1명이 10개 (업체 주문)', items: [{
    productId: anyProduct.id, qty: 10, refNo: `${today}-9000099-01`, partner: '스마트스토어',
    order: { channel: '스마트스토어', orderNo: `${today}-9000099-01`, productName: anyProduct.name, receiver: '○○건설 (예시)', mobile: '010-0000-5000', address: '경북 구미시 예시로 500', deliveryMemo: '화물 배송' } }] });
  await rma.createRma({ type: 'AS', companyCode: 'CO02', channel: '전화', productName: `${anyProduct.groupId} 수리 문의`, productId: anyProduct.id, receiver: '정예시', mobile: '010-0000-4001', qty: 1, reasonCode: 'RR02', reason: '스위치 고장, 수리 요청', handler: h });
}
