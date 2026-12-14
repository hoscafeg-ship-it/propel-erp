// 자가 점검: 틀리면 안 되는 계산을 가짜(데모) 데이터 위에서 자동으로 돌려 봄
// - 실제 구글 시트에는 절대 연결하지 않습니다 (구글 주소로 가는 요청을 모두 가짜 저장소가 받음)
// - 소스를 고친 뒤(특히 AI로 고친 뒤) selftest.html 을 열어 모두 "통과"인지 확인하세요
import { installDemoBackend, seedDemoData, seedDemoScenario, setDemoLatency } from '../services/demo.js';
import { enableDemoAuth, fetchProfile } from '../services/auth.js';
import { createDb, connectDb } from '../services/dbService.js';
import { state } from '../core/state.js';
import { LOCK } from '../core/config.js';

installDemoBackend(); // ← 가장 먼저: 이후 모든 구글 요청은 브라우저 안 가짜 저장소로
setDemoLatency(0);

const results = [];
const log = document.getElementById('log');
const sum = document.getElementById('sum');
const show = () => {
  const fail = results.filter((r) => !r.ok).length;
  sum.textContent = `${results.length}개 중 통과 ${results.length - fail} · 실패 ${fail}`;
  sum.className = fail ? 'bad' : 'good';
};
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok });
  log.insertAdjacentHTML('beforeend', `<li class="${ok ? 'ok' : 'ng'}"><b>${ok ? '통과' : '실패'}</b> ${name}${detail && !ok ? `<div class="d">${String(detail).replace(/</g, '&lt;')}</div>` : ''}</li>`);
  show();
}
async function throwsAsync(fn) { try { await fn(); return null; } catch (e) { return e; } }
const section = (t) => log.insertAdjacentHTML('beforeend', `<li class="sec">${t}</li>`);

async function run() {
  // ---------- 1. 계산만 하는 것 (데이터 없이) ----------
  section('1. 판정 규칙');
  const { shippedMatch } = await import('../services/transactionService.js');
  const shipped = new Map([['20261208-0000123-01', [{ co: 'CO01', pid: 'P1', txnId: 'T1' }]], ['OLD-1', [{ co: '', pid: 'P9', txnId: 'T9' }]]]);
  check('같은 상호·같은 주문번호·같은 제품 → 이미 출고', shippedMatch(shipped, { orderNo: '20261208-0000123-01', companyCode: 'CO01', productId: 'P1' })?.kind === 'same');
  check('같은 상호·같은 주문번호·다른 제품 → 다른 제품으로 이미 출고', shippedMatch(shipped, { orderNo: '20261208-0000123-01', companyCode: 'CO01', productId: 'P2' })?.kind === 'other');
  check('다른 상호의 같은 주문번호 → 통과 (RH-0810 사례)', shippedMatch(shipped, { orderNo: '20261208-0000123-01', companyCode: 'CO03', productId: 'P2' }) === null);
  check('제품을 못 정한 줄도 같은 주문이면 막음', shippedMatch(shipped, { orderNo: '20261208-0000123-01', companyCode: 'CO01', productId: '' })?.kind === 'other');
  check('상호가 비어 있는 옛 기록은 어느 상호와도 겹침', shippedMatch(shipped, { orderNo: 'OLD-1', companyCode: 'CO02', productId: 'P9' })?.kind === 'same');
  check('주문번호 없으면 판정 안 함', shippedMatch(shipped, { orderNo: '', companyCode: 'CO01', productId: 'P1' }) === null);

  const { labelIdOf, sortEvents } = await import('../services/unitService.js');
  check('라벨: QR 주소에서 번호 꺼냄', labelIdOf('https://x.github.io/erp/#/units?id=R000123') === 'R000123');
  check('라벨: 예전 자산 QR 주소도 읽음', labelIdOf('https://x/#/assets?open=a000045') === 'A000045');
  check('라벨: 번호만 찍어도 읽음', labelIdOf(' q000007 ') === 'Q000007');
  const ev = sortEvents([{ at: '2026-12-09 19:58', what: '검수 판정', seq: 3 }, { at: '2026-12-09', what: '판매 처리', seq: 7 }, { at: '2026-12-08', what: '접수', seq: 0 }]);
  check('이력: 날짜순, 같은 날은 진행 순서대로', ev.map((e) => e.what).join('>') === '접수>검수 판정>판매 처리', ev.map((e) => e.what).join('>'));

  // ---------- 2. 가짜 저장소 준비 ----------
  section('2. 가짜 데이터 준비');
  state.demo = true; LOCK.settleMs = 0;
  enableDemoAuth();
  state.user = await fetchProfile();
  const meta = await createDb();
  await seedDemoData();
  const { sheetsApi } = await import('../services/api.js');
  await connectDb(await sheetsApi.meta(meta.spreadsheetId)); // 1~3월엔 지난해 원장 시트도 생김
  await seedDemoScenario();
  check('데모 데이터 생성', state.products.length > 0 && state.warehouses.length > 0, `제품 ${state.products.length}, 창고 ${state.warehouses.length}`);

  // ---------- 3. 재고 계산 ----------
  section('3. 재고 계산');
  const { postInOut, shippedOrderKeys } = await import('../services/transactionService.js');
  const { stockByProduct } = await import('../services/inventoryService.js');
  const p = state.products.find((x) => x.active !== 'N');
  const wh = state.warehouses.find((w) => w.active !== 'N').id;
  const qty = () => stockByProduct().get(p.id)?.byWarehouse?.[wh] || 0;
  const q0 = qty();
  await postInOut({ type: 'IN_GENERAL', warehouseId: wh, items: [{ productId: p.id, qty: 10 }], memo: '자가 점검 입고' });
  check('입고 10 → 재고 +10', qty() === q0 + 10, `${q0} → ${qty()}`);
  await postInOut({ type: 'OUT_ONLINE', warehouseId: wh, companyCode: 'CO01', items: [{ productId: p.id, qty: 3 }], memo: '자가 점검 출고', allowNegative: true });
  check('출고 3 → 재고 −3', qty() === q0 + 7, `${q0 + 10} → ${qty()}`);

  // ---------- 4. 주문 중복 출고 막기 ----------
  section('4. 주문 중복 출고 막기');
  const { postOutWithOrders } = await import('../services/orderService.js');
  const no = `ST${Date.now()}-01`;
  const order = (co) => ({ type: 'OUT_ONLINE', warehouseId: wh, companyCode: co, memo: '자가 점검', allowNegative: true, requestId: `st-${co}-${Math.random()}`,
    items: [{ productId: p.id, qty: 1, refNo: no, order: { orderNo: no, receiver: '점검', productName: p.name } }] });
  await postOutWithOrders(order('CO01'));
  check('주문 출고 기록됨', (await shippedOrderKeys()).has(no));
  const dupErr = await throwsAsync(() => postOutWithOrders(order('CO01')));
  check('같은 상호로 다시 출고 → 막힘', dupErr && /이미|중복/.test(dupErr.message), dupErr?.message || '막히지 않음');
  const otherErr = await throwsAsync(() => postOutWithOrders(order('CO03')));
  check('다른 상호의 같은 주문번호 → 출고됨', !otherErr, otherErr?.message);
  const overErr = await throwsAsync(() => postOutWithOrders({ ...order('CO01'), allowDupOrderNos: [no] }));
  check('사유 적은 예외 출고 → 출고됨', !overErr, overErr?.message);

  // ---------- 5. 물건 추적: 반품 → 검수 → 수리 → 리퍼 ----------
  section('5. 물건 추적 (반품 → 검수 → 수리 → 리퍼)');
  const rmaSvc = await import('../services/rmaService.js');
  const repSvc = await import('../services/repairService.js');
  const { findUnit } = await import('../services/unitService.js');
  const r = await rmaSvc.createRma({ type: '반품', qty: 1, companyCode: 'CO01', productId: p.id, productName: p.name, receiver: '점검고객', reasonCode: state.codes?.find?.((c) => c.group === 'RETURN_REASON')?.code || '', reason: '자가 점검' });
  let u = await findUnit(r.id, { force: true });
  check('접수 → 회수·입고 대기', u?.phase === 'pickup', u?.phase);
  await rmaSvc.receiveRma(r, { warehouseId: wh, condition: '불량', symptom: '점검 불량' });
  u = await findUnit(r.id, { force: true });
  check('불량 입고 → 검수 대기', u?.phase === 'inspect', u?.phase);
  const q = u.insps.find((x) => x.status === '대기');
  await rmaSvc.resolveInspection(q, { result: 'REPAIR', warehouseId: wh, memo: '점검' });
  u = await findUnit(r.id, { force: true });
  check('검수 수리 진행 → 수리 대기 (진단 전)', u?.phase === 'repairwait', u?.phase);
  check('검수번호로 찍어도 같은 물건', (await findUnit(q.id))?.id === r.id);
  await repSvc.saveDiagnosis(u.repairs[0], '점검 진단', { partsNeed: 'N' });
  u = await findUnit(r.id, { force: true });
  check('진단 "부품 필요 없음" → 수리 진행', u?.phase === 'repair', `${u?.phase} ${u?.status}`);
  const s = u.repairs[0];
  await repSvc.completeRepair(s, { content: '점검 수리' });
  u = await findUnit(r.id, { force: true });
  await repSvc.finishRepair(u.repairs[0], { result: 'REFURB', warehouseId: wh });
  u = await findUnit(r.id, { force: true });
  check('판매 처리(리퍼) → 판매·대여 가능', u?.phase === 'ready', `${u?.phase} ${u?.status}`);
  const aid = u.assets[0]?.id;
  check('리퍼 자산 번호로 찍어도 처음 라벨(R)로 찾아감', aid && (await findUnit(aid))?.id === r.id, aid);
  const realPrint = window.print; window.print = () => {};
  const { printLabelsFor } = await import('../components/unitLabel.js');
  await printLabelsFor([r.id, aid]);
  const pages = document.querySelectorAll('#print-area .ul-page');
  check('라벨: 반품 번호와 그 리퍼 자산 번호를 같이 골라도 A4 한 장', pages.length === 1, `${pages.length}장`);
  check('라벨: 리퍼가 된 반품은 "리퍼 · 반품에서"로 표시', /리퍼/.test(pages[0]?.querySelector('.ul-kind')?.textContent || ''), pages[0]?.querySelector('.ul-kind')?.textContent);
  document.getElementById('print-area')?.remove(); document.getElementById('print-style')?.remove();
  await printLabelsFor([s.id, q.id]); // 수리·검수 화면에서 라벨 인쇄 → 처음 반품 라벨(R) 그대로
  const pages2 = document.querySelectorAll('#print-area .ul-page');
  check('라벨: 수리·검수 번호로 인쇄해도 처음 반품 라벨(R) 한 장', pages2.length === 1 && (pages2[0]?.textContent || '').includes(r.id), `${pages2.length}장`);
  document.getElementById('print-area')?.remove(); document.getElementById('print-style')?.remove(); window.print = realPrint;
  check('이력에 접수·입고·검수·수리·자산이 모두 있음', ['접수', '입고', '검수 판정', '수리 완료', '자산 등록'].every((w) => u.events.some((e) => e.what.includes(w))), u.events.map((e) => e.what).join(', '));

  // ---------- 6. 대여 반납 ----------
  section('6. 대여 반납');
  const { returnRental } = await import('../services/rentalService.js');
  const c = await import('../services/unitService.js');
  const rented = (await c.loadUnits(true)).units.find((x) => x.phase === 'rented');
  if (rented) {
    await returnRental(rented.rentals.find((x) => x.status === '대여중'), { condition: '이상', symptom: '점검 이상' });
    u = await findUnit(rented.id, { force: true });
    check('이상 반납 → 검수 대기', u?.phase === 'inspect', u?.phase);
  } else check('대여 중 장비가 있어야 함', false, '데모 데이터에 대여 중 장비 없음');
  await cancelTests();
  await undoTests();
  await undoTests2();
  await productTests();
  await concurrencyTests();
  await linkTests();
  await holdingTests();
  await searchTests();
  await todoTests();
  await navTests();
  await dictionaryTests();
  await damageTests();
  await sameTimeTests();
  await integrityTests();
}


// ---------- 7. 취소·되돌리기 ----------
async function cancelTests() {
  section('7. 취소·되돌리기');
  const T = await import('../services/transactionService.js');
  const O = await import('../services/orderService.js');
  const R = await import('../services/rmaService.js');
  const S = await import('../services/repairService.js');
  const A = await import('../services/assetService.js');
  const L = await import('../services/rentalService.js');
  const { stockByProduct } = await import('../services/inventoryService.js');
  const { findUnit } = await import('../services/unitService.js');
  const whs = state.warehouses.filter((w) => w.active !== 'N');
  const wh = whs[0].id; const wh2 = whs[1]?.id;
  const [p1, p2] = state.products.filter((x) => x.active !== 'N').slice(5, 7);
  const qty = (p, w = wh) => stockByProduct().get(p.id)?.byWarehouse?.[w] || 0;

  // 입출고 취소: 재고가 정확히 되돌아가는지
  const a0 = qty(p1);
  const outRes = await T.postInOut({ type: 'OUT_ONLINE', warehouseId: wh, companyCode: 'CO01', items: [{ productId: p1.id, qty: 3 }], memo: '취소 점검', allowNegative: true });
  await T.cancelTxn(outRes.txnId, '점검: 출고 취소', { allowNegative: true });
  check('출고 취소 → 재고가 출고 전으로', qty(p1) === a0, `${a0} → ${qty(p1)}`);
  let er = await throwsAsync(() => T.cancelTxn(outRes.txnId, '두 번째'));
  check('같은 거래 두 번 취소 → 막힘', er && /이미 취소/.test(er.message), er?.message || '막히지 않음');
  const cxlId = (await T.findTxn(outRes.txnId, { fresh: true }))[0].cancelTxnId;
  er = await throwsAsync(() => T.cancelTxn(cxlId, '취소의 취소'));
  check('취소 거래를 다시 취소 → 막힘', er && /취소 거래는/.test(er.message), er?.message || '막히지 않음');
  er = await throwsAsync(() => T.cancelTxn(outRes.txnId, '  '));
  check('사유 없이 취소 → 막힘', er && /사유/.test(er.message), er?.message || '막히지 않음');

  // 줄 일부 취소
  const b1 = qty(p1); const b2 = qty(p2);
  const two = await T.postInOut({ type: 'IN_GENERAL', warehouseId: wh, items: [{ productId: p1.id, qty: 4 }, { productId: p2.id, qty: 6 }], memo: '부분 취소 점검' });
  await T.cancelTxn(two.txnId, '점검: 2번 줄만', { lines: [2] });
  check('두 줄 중 한 줄만 취소 → 그 줄만 되돌아감', qty(p1) === b1 + 4 && qty(p2) === b2, `p1 ${b1}→${qty(p1)}, p2 ${b2}→${qty(p2)}`);
  er = await throwsAsync(() => T.cancelTxn(two.txnId, '점검', { lines: [2] }));
  check('이미 취소한 줄 다시 취소 → 막힘', !!er, er?.message || '막히지 않음');

  // 입고 취소로 재고가 마이너스가 되면 확인 없이 막힘
  const c0 = qty(p2);
  const inRes = await T.postInOut({ type: 'IN_GENERAL', warehouseId: wh, items: [{ productId: p2.id, qty: 5 }], memo: '마이너스 점검' });
  await T.postInOut({ type: 'OUT_ETC', warehouseId: wh, companyCode: 'CO01', items: [{ productId: p2.id, qty: c0 + 5 }], memo: '전부 출고', allowNegative: true });
  er = await throwsAsync(() => T.cancelTxn(inRes.txnId, '점검: 이미 다 나간 입고 취소'));
  check('입고 취소로 재고가 마이너스 → 확인 없이는 막힘', !!er && qty(p2) === 0, er?.message || `막히지 않음 (재고 ${qty(p2)})`);

  // 창고 이동은 통째로만
  if (wh2) {
    const tr = await T.postTransfer({ fromId: wh, toId: wh2, items: [{ productId: p1.id, qty: 1 }, { productId: p2.id, qty: 1 }], allowNegative: true });
    er = await throwsAsync(() => T.cancelTxn(tr.txnId, '점검', { lines: [1] }));
    check('창고 이동 한 줄만 취소 → 막힘', er && /창고 이동/.test(er.message), er?.message || '막히지 않음');
    const t0 = qty(p1, wh2);
    await T.cancelTxn(tr.txnId, '점검: 이동 취소', { allowNegative: true });
    check('창고 이동 전체 취소 → 두 창고 모두 되돌아감', qty(p1, wh2) === t0 - 1, `${t0} → ${qty(p1, wh2)}`);
  }

  // 주문 출고 취소 → 같은 주문번호를 다시 출고할 수 있어야 함
  const no = `CX${Date.now()}-01`;
  const ord = () => ({ type: 'OUT_ONLINE', warehouseId: wh, companyCode: 'CO02', memo: '취소 점검', allowNegative: true, requestId: `cx-${Math.random()}`,
    items: [{ productId: p1.id, qty: 1, refNo: no, order: { orderNo: no, receiver: '점검', productName: p1.name } }] });
  const o1 = await O.postOutWithOrders(ord());
  await T.cancelTxn(o1.txnId, '점검: 주문 취소', { allowNegative: true });
  check('주문 출고를 취소하면 이미 출고 목록에서 빠짐', !(await T.shippedOrderKeys()).has(no));
  er = await throwsAsync(() => O.postOutWithOrders(ord()));
  check('취소한 주문은 다시 출고 가능', !er, er?.message);

  // 반품 접수 취소
  const mk = () => R.createRma({ type: '반품', qty: 1, companyCode: 'CO01', productId: p1.id, productName: p1.name, receiver: '취소점검', reason: '점검' });
  const r1 = await mk();
  await R.cancelRma(r1, '고객 철회');
  const u1 = await findUnit(r1.id, { force: true });
  check('입고 전 반품 접수 취소 → 물건 추적에서 끝남', u1?.phase === 'done', u1?.phase);
  er = await throwsAsync(() => R.cancelRma(state.rma.find((x) => x.id === r1.id), '또'));
  check('이미 취소한 접수 다시 취소 → 막힘', !!er, er?.message || '막히지 않음');
  const r2 = await mk();
  await R.receiveRma(r2, { warehouseId: wh, condition: '불량', symptom: '점검' });
  er = await throwsAsync(() => R.cancelRma(state.rma.find((x) => x.id === r2.id), '입고 후 취소'));
  check('입고한 반품은 접수 취소 막힘', !!er, er?.message || '막히지 않음');

  // 반품·검수·수리와 연결된 거래를 입출고 내역에서 따로 취소하면 기록이 어긋남 → 막거나 함께 되돌려야 함
  const linkedOk = async (name, txnId, reread) => {
    const e1 = await throwsAsync(() => T.cancelTxn(txnId, '점검: 연결된 거래 단독 취소', { allowNegative: true }));
    const after = await reread();
    check(`${name}: 입출고 내역에서 단독 취소 → 막고 물건 카드로 안내`, !!e1 && /물건 추적/.test(e1.message), e1?.message || (after ? '함께 되돌아감' : '취소됐는데 원래 기록은 그대로 (어긋남)'));
  };
  const r3 = await mk();
  const r3s = await R.receiveRma(r3, { warehouseId: wh, condition: '정상' });
  await linkedOk('정상 반품 입고 거래', r3s.receiveTxnId, async () => { const x = (await R.loadRma(true)).find((y) => y.id === r3.id); return !x.receiveTxnId && x.status === '입고대기'; });
  const r4 = await R.createRma({ type: '교환', qty: 1, companyCode: 'CO01', productId: p1.id, productName: p1.name, receiver: '교환점검', reason: '점검' });
  const r4s = await R.shipExchange(r4, { warehouseId: wh, allowNegative: true });
  await linkedOk('교환품 발송 거래', r4s.shipTxnId, async () => { const x = (await R.loadRma(true)).find((y) => y.id === r4.id); return !x.shipTxnId && !x.shippedAt; });
  const r5 = await mk();
  await R.receiveRma(r5, { warehouseId: wh, condition: '불량', symptom: '점검' });
  const q5 = (await R.loadInspections(true)).find((q) => q.sourceId === r5.id);
  const q5s = await R.resolveInspection(q5, { result: '정상', warehouseId: wh });
  await linkedOk('검수 정상 판정 입고 거래', q5s.resultTxnId, async () => { const x = (await R.loadInspections(true)).find((y) => y.id === q5.id); return x.status === '대기'; });

  // 자산 등록 취소
  const [as1] = await A.registerAssets({ productId: p2.id, warehouseId: wh, status: 'USED', qty: 1, source: 'EXTERNAL', identifier: '취소점검', reason: '점검' });
  await A.cancelRegistration(as1, '잘못 등록');
  const as1b = (await A.loadAssets(true)).find((x) => x.id === as1.id);
  check('자산 등록 취소 → 종료(등록 취소)', as1b?.state === '종료' && as1b.closeReason === '등록 취소', `${as1b?.state} ${as1b?.closeReason}`);
  er = await throwsAsync(() => A.cancelRegistration(as1b, '또'));
  check('이미 등록 취소한 자산 다시 취소 → 막힘', !!er, er?.message || '막히지 않음');

  // 대여 장비 삭제·되살리기
  const items = await L.loadRentalItems(true); const rentals = await L.loadRentals(true);
  const busy = items.find((it) => rentals.some((x) => x.itemCode === it.code && x.status === '대여중'));
  if (busy) { er = await throwsAsync(() => L.deleteRentalItem(busy, '점검')); check('대여 중인 장비 삭제 → 막힘', er && /대여 중/.test(er.message), er?.message || '막히지 않음'); }
  const waitQ = (await R.loadInspections(true)).filter((q) => q.sourceType === '대여' && q.status === '대기').map((q) => q.assetId);
  const inspecting = items.find((it) => waitQ.includes(it.code));
  if (inspecting) { er = await throwsAsync(() => L.deleteRentalItem(inspecting, '점검')); check('검수 대기 중인 장비 삭제 → 막힘', er && /검수 대기/.test(er.message), er?.message || '막히지 않음'); }
  const idle = items.find((it) => it.active !== 'N' && !waitQ.includes(it.code) && !rentals.some((x) => x.itemCode === it.code && x.status === '대여중'));
  if (idle) {
    await L.deleteRentalItem(idle, '점검');
    let now = (await L.loadRentalItems(true)).find((x) => x.code === idle.code);
    check('대여 장비 삭제 → 사용 안 함', now.active === 'N');
    await L.restoreRentalItem(now);
    now = (await L.loadRentalItems(true)).find((x) => x.code === idle.code);
    check('삭제한 대여 장비 되살리기', now.active === 'Y');
  }
}


// ---------- 8. 되돌리기 (잘못 처리한 단계를 기록과 함께 되돌림) ----------
async function undoTests() {
  section('8. 되돌리기 (물건 카드 · 반품 화면)');
  const R = await import('../services/rmaService.js');
  const S = await import('../services/repairService.js');
  const A = await import('../services/assetService.js');
  const U = await import('../services/undoService.js');
  const { stockByProduct } = await import('../services/inventoryService.js');
  const { findUnit } = await import('../services/unitService.js');
  const wh = state.warehouses.find((w) => w.active !== 'N').id;
  const [p1, p2] = state.products.filter((x) => x.active !== 'N').slice(8, 10);
  const qty = (p) => stockByProduct().get(p.id)?.byWarehouse?.[wh] || 0;
  // 가짜 데이터는 오늘 날짜를 기준으로 만들어져 날마다 재고가 다름 → 쓸 재고를 먼저 채워 둠
  const T = await import('../services/transactionService.js');
  await T.postInOut({ type: 'IN_GENERAL', warehouseId: wh, items: [{ productId: p1.id, qty: 5 }, { productId: p2.id, qty: 5 }], memo: '되돌리기 점검 준비' });
  const mk = (type = '반품') => R.createRma({ type, qty: 1, companyCode: 'CO01', productId: p1.id, productName: p1.name, receiver: '되돌림점검', reason: '점검' });
  const rmaOf = async (id) => (await R.loadRma(true)).find((x) => x.id === id);
  const inspOf = async (rid) => (await R.loadInspections(true)).filter((q) => q.sourceId === rid);
  let er;

  // 정상 입고 되돌리기
  const r1 = await mk(); const s0 = qty(p1);
  await R.receiveRma(r1, { warehouseId: wh, condition: '정상' });
  check('정상 반품 입고 → 재고 +1', qty(p1) === s0 + 1);
  er = await throwsAsync(async () => U.undoReceive(await rmaOf(r1.id), ''));
  check('이유 없이 되돌리기 → 막힘', er && /이유/.test(er.message), er?.message || '막히지 않음');
  await U.undoReceive(await rmaOf(r1.id), '점검: 다른 물건이었음');
  let x = await rmaOf(r1.id);
  check('정상 입고 되돌리기 → 재고 원래대로, 반품은 입고 대기', qty(p1) === s0 && x.status === '입고대기' && !x.receiveTxnId && !x.arrivedDate, `재고 ${qty(p1)} / ${x.status}`);
  check('되돌린 뒤 물건 추적: 회수·입고 대기', (await findUnit(r1.id, { force: true }))?.phase === 'pickup');
  er = await throwsAsync(() => U.undoReceive(x, '또'));
  check('입고 안 한 건 되돌리기 → 막힘', !!er, er?.message || '막히지 않음');
  await R.receiveRma(x, { warehouseId: wh, condition: '정상' });
  check('되돌린 건 다시 입고 가능', qty(p1) === s0 + 1);

  // 불량 입고 되돌리기
  const r2 = await mk();
  await R.receiveRma(r2, { warehouseId: wh, condition: '불량', symptom: '점검' });
  await U.undoReceive(await rmaOf(r2.id), '점검: 정상이었음');
  const q2 = await inspOf(r2.id);
  check('불량 입고 되돌리기 → 검수 대기 건 취소, 반품은 입고 대기', q2.every((q) => q.status === '취소') && (await rmaOf(r2.id)).status === '입고대기');
  check('물건 추적에서 검수 대기로 남지 않음', (await findUnit(r2.id, { force: true }))?.phase === 'pickup');

  // 검수 판정 되돌리기: 수리 진행
  const r3 = await mk();
  await R.receiveRma(r3, { warehouseId: wh, condition: '불량', symptom: '점검' });
  let [q3] = (await inspOf(r3.id)).filter((q) => q.status === '대기');
  await R.resolveInspection(q3, { result: 'REPAIR', warehouseId: wh });
  er = await throwsAsync(async () => U.undoReceive(await rmaOf(r3.id), '점검'));
  check('판정한 뒤 입고 되돌리기 → "판정 먼저 되돌리세요"로 막힘', er && /판정/.test(er.message), er?.message || '막히지 않음');
  let u3 = await findUnit(r3.id, { force: true });
  check('물건 카드 되돌리기 버튼 = 검수 판정 되돌리기', /검수 판정/.test(U.lastUndo(u3)?.label || ''), U.lastUndo(u3)?.label);
  await U.lastUndo(u3).run('점검: 수리 아님');
  u3 = await findUnit(r3.id, { force: true });
  const rep3 = (await S.loadRepairs(true)).find((s) => s.inspectionId === q3.id);
  check('수리 진행 판정 되돌리기 → 검수 대기, 수리 건은 취소', u3.phase === 'inspect' && rep3?.status === '취소', `${u3.phase} / 수리 ${rep3?.status}`);

  // 검수 판정 되돌리기: 정상(재고) · 리퍼(자산)
  [q3] = (await inspOf(r3.id)).filter((q) => q.status === '대기');
  const s3 = qty(p1);
  await R.resolveInspection(q3, { result: '정상', warehouseId: wh });
  await U.undoInspection((await inspOf(r3.id)).find((q) => q.id === q3.id), '점검');
  check('정상 판정 되돌리기 → 재고 원래대로', qty(p1) === s3, `${s3} → ${qty(p1)}`);
  [q3] = (await inspOf(r3.id)).filter((q) => q.status === '대기');
  const q3r = await R.resolveInspection(q3, { result: 'REFURB', warehouseId: wh });
  await U.undoInspection(q3r, '점검');
  const a3 = (await A.loadAssets(true)).find((a) => a.id === q3r.resultAssetId);
  check('리퍼 판정 되돌리기 → 자산 닫힘(판정 취소), 다시 검수 대기', a3?.state === '종료' && a3.closeReason === '판정 취소' && (await findUnit(r3.id, { force: true })).phase === 'inspect');

  // 수리 완료 · 판매 처리 되돌리기 (재고 부품 사용 포함)
  [q3] = (await inspOf(r3.id)).filter((q) => q.status === '대기');
  await R.resolveInspection(q3, { result: 'REPAIR', warehouseId: wh });
  let rep = (await S.loadRepairs(true)).find((s) => s.inspectionId === q3.id && s.status === '진행');
  const sp = qty(p2);
  await S.addPart(rep, { productId: p2.id, qty: 1, procure: '재고' });
  rep = (await S.loadRepairs(true)).find((s) => s.id === rep.id);
  await S.completeRepair(rep, { content: '점검 수리' });
  check('수리 완료 → 재고 부품 −1', qty(p2) === sp - 1, `${sp} → ${qty(p2)}`);
  rep = (await S.loadRepairs(true)).find((s) => s.id === rep.id);
  await U.undoRepairComplete(rep, '점검');
  rep = (await S.loadRepairs(true)).find((s) => s.id === rep.id);
  const parts = (state.repairParts || []).filter((p) => p.repairId === rep.id);
  check('수리 완료 되돌리기 → 수리 진행, 부품 재고로 복귀', rep.status === '진행' && qty(p2) === sp && parts.every((p) => p.state === '재고'), `${rep.status} / 재고 ${qty(p2)} / ${parts.map((p) => p.state)}`);
  await S.completeRepair(rep, { content: '점검 수리 2' });
  rep = (await S.loadRepairs(true)).find((s) => s.id === rep.id);
  const s5 = qty(p1);
  await S.finishRepair(rep, { result: '정상', warehouseId: wh });
  rep = (await S.loadRepairs(true)).find((s) => s.id === rep.id);
  await U.undoRepairFinish(rep, '점검');
  rep = (await S.loadRepairs(true)).find((s) => s.id === rep.id);
  check('판매 처리(정상) 되돌리기 → 판매 등록 대기, 재고 원래대로', rep.status === '수리완료' && qty(p1) === s5, `${rep.status} / ${s5} → ${qty(p1)}`);
  await S.finishRepair(rep, { result: 'REFURB', warehouseId: wh });
  rep = (await S.loadRepairs(true)).find((s) => s.id === rep.id);
  const sold = (await A.loadAssets(true)).find((a) => a.id === rep.resultAssetId);
  await A.sellAsset(sold, { companyCode: 'CO01', receiver: '점검 손님', reason: '점검 판매' });
  er = await throwsAsync(() => U.undoRepairFinish(rep, '점검'));
  check('리퍼가 이미 팔렸으면 판매 처리 되돌리기 → 막힘', er && /자산/.test(er.message), er?.message || '막히지 않음');
  const repAfter = (await S.loadRepairs(true)).find((s) => s.id === rep.id);
  check('막혔을 때 수리 기록은 그대로', repAfter.status === '완료', repAfter.status);

  // 교환품 발송 되돌리기
  const r6 = await mk('교환'); const s6 = qty(p1);
  await R.shipExchange(r6, { warehouseId: wh, allowNegative: true });
  await U.undoShipExchange(await rmaOf(r6.id), '점검', { allowNegative: true });
  x = await rmaOf(r6.id);
  check('교환품 발송 되돌리기 → 재고 원래대로, 발송 전으로', qty(p1) === s6 && !x.shippedAt && !x.shipTxnId, `${s6} → ${qty(p1)}`);
}


// ---------- 9. 대여·판매·처리완료 되돌리기 ----------
async function undoTests2() {
  section('9. 대여 취소 · 반납 되돌리기 · 판매 취소 · 처리완료 되돌리기');
  const R = await import('../services/rmaService.js');
  const A = await import('../services/assetService.js');
  const L = await import('../services/rentalService.js');
  const U = await import('../services/undoService.js');
  const { findUnit } = await import('../services/unitService.js');
  const wh = state.warehouses.find((w) => w.active !== 'N').id;
  const p1 = state.products.filter((x) => x.active !== 'N')[12];
  const today = new Date().toISOString().slice(0, 10);
  let er;

  // 대여 시작 취소
  const fleet = await L.rentalFleet(true);
  const free = fleet.find((x) => x.available);
  if (!free) { check('대여 가능한 장비가 있어야 함', false); return; }
  const rent = await L.startRental(free.item, { renter: '잘못등록', startDate: today, dueDate: today });
  let u = await findUnit(free.item.code, { force: true });
  check('대여 등록 → 대여 중', u.phase === 'rented');
  check('물건 카드 되돌리기 = 대여 취소', /대여 취소/.test(U.lastUndo(u)?.label || ''), U.lastUndo(u)?.label);
  await U.lastUndo(u).run('장비 잘못 고름');
  u = await findUnit(free.item.code, { force: true });
  check('대여 취소 → 다시 대여 가능, 기록은 취소로 남음', u.phase === 'ready' && (await L.loadRentals(true)).find((x) => x.id === rent.id)?.status === '취소', u.phase);
  er = await throwsAsync(async () => U.undoStartRental((await L.loadRentals(true)).find((x) => x.id === rent.id), '또'));
  check('이미 취소한 대여 다시 취소 → 막힘', !!er, er?.message || '막히지 않음');
  check('취소 뒤 같은 장비 다시 대여 가능', !(await throwsAsync(() => L.startRental(free.item, { renter: '진짜손님', startDate: today, dueDate: today }))));

  // 반납 되돌리기 (정상 · 이상)
  let act = (await L.loadRentals(true)).find((x) => x.itemCode === free.item.code && x.status === '대여중');
  await L.returnRental(act, { condition: '정상' });
  u = await findUnit(free.item.code, { force: true });
  check('물건 카드 되돌리기 = 반납 되돌리기', /반납 되돌리기/.test(U.lastUndo(u)?.label || ''), U.lastUndo(u)?.label);
  await U.lastUndo(u).run('반납 잘못 누름');
  u = await findUnit(free.item.code, { force: true });
  check('정상 반납 되돌리기 → 다시 대여 중', u.phase === 'rented', u.phase);
  act = (await L.loadRentals(true)).find((x) => x.itemCode === free.item.code && x.status === '대여중');
  const ret2 = await L.returnRental(act, { condition: '이상', symptom: '점검' });
  await U.undoReturnRental(ret2, '이상 아님');
  const q2 = (await R.loadInspections(true)).find((q) => q.id === ret2.inspectionId);
  u = await findUnit(free.item.code, { force: true });
  check('이상 반납 되돌리기 → 대여 중, 검수 대기 건 취소', u.phase === 'rented' && q2?.status === '취소', `${u.phase} / 검수 ${q2?.status}`);
  act = (await L.loadRentals(true)).find((x) => x.itemCode === free.item.code && x.status === '대여중');
  const ret3 = await L.returnRental(act, { condition: '이상', symptom: '점검2' });
  const q3 = (await R.loadInspections(true)).find((q) => q.id === ret3.inspectionId);
  await R.resolveInspection(q3, { result: '정상' });
  er = await throwsAsync(() => U.undoReturnRental(ret3, '점검'));
  check('반납 검수를 이미 판정했으면 반납 되돌리기 → 막힘', er && /판정/.test(er.message), er?.message || '막히지 않음');

  // 판매 취소
  const [as] = await A.registerAssets({ productId: p1.id, warehouseId: wh, status: 'USED', qty: 1, source: 'EXTERNAL', identifier: '판매점검', reason: '점검' });
  await A.sellAsset(as, { companyCode: 'CO01', receiver: '판매점검 손님', reason: '점검' });
  u = await findUnit(as.id, { force: true });
  check('판매 → 끝남', u.phase === 'done', u.phase);
  check('물건 카드 되돌리기 = 판매 취소', /판매 취소/.test(U.lastUndo(u)?.label || ''), U.lastUndo(u)?.label);
  await U.lastUndo(u).run('다른 자산을 팔았음');
  const asNow = (await A.loadAssets(true)).find((x) => x.id === as.id);
  const ord = (await (await import('../services/api.js')).table.read('주문상세')).find((o) => String(o.productName || '').includes(`(${as.id})`));
  check('판매 취소 → 자산 다시 보유, 판매 주문 상세는 "판매 취소"', asNow.state === '보유' && /취소$/.test(ord?.status || ''), `${asNow.state} / ${ord?.status}`);
  check('판매 취소한 자산 다시 판매 가능', !(await throwsAsync(() => A.sellAsset(asNow, { companyCode: 'CO01', receiver: '진짜 손님' }))));

  // 처리완료 되돌리기
  const r = await R.createRma({ type: '반품', qty: 1, companyCode: 'CO01', productId: p1.id, productName: p1.name, receiver: '완료점검', reason: '점검' });
  await R.completeRma(r, { handler: '점검' });
  u = await findUnit(r.id, { force: true });
  check('물건 카드 되돌리기 = 처리 완료 되돌리기', /처리 완료/.test(U.lastUndo(u)?.label || ''), U.lastUndo(u)?.label);
  await U.lastUndo(u).run('잘못 누름');
  const rNow = (await R.loadRma(true)).find((x) => x.id === r.id);
  check('처리완료 되돌리기 → 다시 입고대기 (입고 전 건)', rNow.status === '입고대기' && !rNow.doneDate, rNow.status);
}


// ---------- 10. 제품 등록 · 사용 중지 ----------
async function productTests() {
  section('10. 제품 등록 · 사용 중지');
  const P = await import('../services/productService.js');
  const T = await import('../services/transactionService.js');
  const D = await import('../services/dictionaryService.js');
  const { stockByProduct } = await import('../services/inventoryService.js');
  const brand = state.codes.BRAND[0].code; const cat = (state.codes.CATEGORY.find((c) => c.code !== 'CT98') || state.codes.CATEGORY[0]).code;
  const wh = state.warehouses.find((w) => w.active !== 'N').id;
  const tag = String(Date.now()).slice(-6);
  const base = (o = {}) => ({ name: `점검 제품 ${tag}`, groupId: `ZT-${tag}`, barcode: `880${tag}0001`, brandCode: brand, categoryCode: cat, safetyStock: '0', baseSafetyStock: '0', ...o });
  const fields = (e) => Object.keys(e?.fields || {}).join(',');
  let er;

  const p = await P.createProduct(base());
  check('새 제품 등록 → 제품ID 발급, 사용 중', /^P\d{6}$/.test(p.id) && p.active === 'Y', p.id);
  er = await throwsAsync(() => P.createProduct(base({ name: '', groupId: `ZT-${tag}-X`, barcode: '' })));
  check('제품명 빈칸 → 막힘', fields(er).includes('name'), er?.message);
  er = await throwsAsync(() => P.createProduct(base({ brandCode: '', categoryCode: '', groupId: `ZT-${tag}-Y`, barcode: '' })));
  check('브랜드·분류 빈칸 → 막힘', fields(er).includes('brandCode') && fields(er).includes('categoryCode'), fields(er));
  er = await throwsAsync(() => P.createProduct(base({ name: '다른 이름', barcode: '' })));
  check('같은 모델코드 → 막힘', fields(er).includes('groupId'), er?.message);
  er = await throwsAsync(() => P.createProduct(base({ name: '다른 이름', groupId: `zt${tag}`, barcode: '' })));
  check('표기만 다른 모델코드 (zt123456 = ZT-123456) → 막힘', fields(er).includes('groupId'), er ? fields(er) : '등록됨 (중복)');
  er = await throwsAsync(() => P.createProduct(base({ name: '다른 이름', groupId: `ZT-${tag}-B` })));
  check('같은 바코드 → 막힘', fields(er).includes('barcode'), er?.message);
  const q = await P.quickCreateProducts([{ groupId: `ZT-${tag}`, name: '빠른 등록 중복', brandCode: brand, categoryCode: cat, kind: '본제품' }]);
  check('빠른 등록(주문 파일·입고 화면)에서도 중복 → 등록 안 됨', q.created.length === 0 && q.errors.length === 1, JSON.stringify(q.errors));

  // 재고가 남은 제품 사용 중지
  await T.postInOut({ type: 'IN_GENERAL', warehouseId: wh, items: [{ productId: p.id, qty: 2 }], memo: '점검' });
  er = await throwsAsync(() => P.setProductActive(state.products.find((x) => x.id === p.id), 'N'));
  check('재고가 남은 제품 사용 중지 → 막힘 (재고가 안 보이게 사라짐 방지)', !!er && /재고/.test(er.message), er?.message || '사용 중지됨');
  await T.postInOut({ type: 'OUT_ETC', warehouseId: wh, companyCode: 'CO01', items: [{ productId: p.id, qty: 2 }], memo: '점검', allowNegative: true });
  const off = await P.setProductActive(state.products.find((x) => x.id === p.id), 'N');
  check('재고 0이면 사용 중지 가능', off.active === 'N');
  er = await throwsAsync(() => T.postInOut({ type: 'IN_GENERAL', warehouseId: wh, items: [{ productId: p.id, qty: 1 }], memo: '점검' }));
  check('사용 중지 제품 입고 → 막힘', !!er, er?.message || '입고됨');

  // 같은 모델코드·바코드로 새 제품 (잘못 등록해서 사용 중지 → 다시 등록)
  const p2 = await P.createProduct(base({ name: `점검 제품 새 ${tag}` }));
  check('사용 중지 제품의 모델코드·바코드로 새 제품 등록 가능', p2.id !== p.id);
  check('바코드를 찍으면 새(사용 중) 제품이 잡힘', D.resolve(`880${tag}0001`).product?.id === p2.id, D.resolve(`880${tag}0001`).product?.id);
  check('모델코드를 입력하면 새(사용 중) 제품이 잡힘', D.resolve(`ZT-${tag}`).product?.id === p2.id, D.resolve(`ZT-${tag}`).product?.id);
  er = await throwsAsync(() => P.setProductActive(state.products.find((x) => x.id === p.id), 'Y'));
  check('옛 제품 되살리기 → 같은 모델코드가 쓰이고 있어 막힘', fields(er).includes('groupId') || fields(er).includes('barcode'), er?.message || '되살아남');

  // 모델코드 변경 → 제품사전 연결 유지
  const raw = `점검 마켓 상품명 ${tag}`;
  await D.addMappings([{ rawName: raw, modelCode: p2.groupId }], '자가 점검');
  check('제품사전 연결 확인', D.resolve(raw).product?.id === p2.id);
  await P.updateProduct(state.products.find((x) => x.id === p2.id), { ...state.products.find((x) => x.id === p2.id), groupId: `ZT-${tag}-NEW` });
  check('모델코드를 바꿔도 제품사전 연결이 그대로 (마켓 상품명 → 같은 제품)', D.resolve(raw).product?.id === p2.id, D.resolve(raw).product?.id || '연결 끊김');
}


// ---------- 11. 동시 사용 (두 사람이 같은 건을 동시에) ----------
async function concurrencyTests() {
  section('11. 동시 사용');
  const P = await import('../services/productService.js');
  const O = await import('../services/orderService.js');
  const R = await import('../services/rmaService.js');
  const L = await import('../services/rentalService.js');
  const brand = state.codes.BRAND[0].code; const cat = state.codes.CATEGORY[0].code;
  const wh = state.warehouses.find((w) => w.active !== 'N').id;
  const tag = String(Date.now()).slice(-6);
  const settle = (ps) => Promise.allSettled(ps).then((rs) => ({ ok: rs.filter((x) => x.status === 'fulfilled').length, fail: rs.filter((x) => x.status === 'rejected').map((x) => x.reason?.message) }));

  // 오래된 화면에서 저장
  const p = await P.createProduct({ name: `동시 점검 ${tag}`, groupId: `CC-${tag}`, brandCode: brand, categoryCode: cat, safetyStock: '0', baseSafetyStock: '0' });
  await P.updateProduct(p, { ...p, note: 'A가 먼저 고침' });
  const er = await throwsAsync(() => P.updateProduct(p, { ...p, note: 'B가 옛 화면에서 고침' }));
  check('옛 화면에서 제품 저장 → "다른 사용자가 먼저 수정" 으로 막힘 (덮어쓰기 방지)', er && /먼저/.test(er.message), er?.message || '덮어씀');

  // 같은 모델코드 동시 등록
  let res = await settle([1, 2].map((i) => P.createProduct({ name: `동시 등록 ${tag} ${i}`, groupId: `CD-${tag}`, brandCode: brand, categoryCode: cat, safetyStock: '0', baseSafetyStock: '0' })));
  check('같은 모델코드를 두 사람이 동시에 등록 → 하나만 등록', res.ok === 1, JSON.stringify(res));

  // 같은 주문 동시 출고
  const p2 = state.products.filter((x) => x.active !== 'N')[15];
  const no = `CC${tag}-01`;
  const ord = (i) => ({ type: 'OUT_ONLINE', warehouseId: wh, companyCode: 'CO01', memo: '동시', allowNegative: true, requestId: `cc-${tag}-${i}`,
    items: [{ productId: p2.id, qty: 1, refNo: no, order: { orderNo: no, receiver: '동시', productName: p2.name } }] });
  res = await settle([1, 2].map((i) => O.postOutWithOrders(ord(i))));
  check('같은 주문을 두 사람이 동시에 출고 → 한 번만 출고', res.ok === 1, JSON.stringify(res));

  // 같은 반품 동시 입고
  const r = await R.createRma({ type: '반품', qty: 1, companyCode: 'CO01', productId: p2.id, productName: p2.name, receiver: '동시', reason: '점검' });
  res = await settle([1, 2].map(() => R.receiveRma(r, { warehouseId: wh, condition: '정상' })));
  check('같은 반품을 두 사람이 동시에 입고 → 한 번만', res.ok === 1, JSON.stringify(res));

  // 같은 장비 동시 대여
  const free = (await L.rentalFleet(true)).find((x) => x.available);
  if (free) {
    const d = new Date().toISOString().slice(0, 10);
    res = await settle([1, 2].map((i) => L.startRental(free.item, { renter: `손님${i}`, startDate: d, dueDate: d })));
    check('같은 장비를 두 사람이 동시에 대여 → 한 번만', res.ok === 1, JSON.stringify(res));
  }

  // 같은 검수 동시 판정
  const r2 = await R.createRma({ type: '반품', qty: 1, companyCode: 'CO01', productId: p2.id, productName: p2.name, receiver: '동시2', reason: '점검' });
  await R.receiveRma(r2, { warehouseId: wh, condition: '불량', symptom: '점검' });
  const q = (await R.loadInspections(true)).find((x) => x.sourceId === r2.id);
  res = await settle([R.resolveInspection(q, { result: '정상', warehouseId: wh }), R.resolveInspection(q, { result: 'REFURB', warehouseId: wh })]);
  check('같은 검수를 두 사람이 동시에 판정 → 하나만 반영', res.ok === 1, JSON.stringify(res));
}

// ---------- 12. 장부 맞춤 (모든 점검이 끝난 뒤) ----------
async function integrityTests() {
  section('12. 장부 맞춤 · 기록 연결');
  const T = await import('../services/transactionService.js');
  const { table } = await import('../services/api.js');
  const { SHEET } = await import('../core/schema.js');
  const rc = await T.recalcPreview();
  check(`원장 ${rc.lineCount}줄 합계 = 현재 재고 (차이 없음)`, rc.diffs.length === 0, JSON.stringify(rc.diffs.slice(0, 5)));
  const [rma, insps, repairs, assets, rentals, products, orders] = await table.readMany([SHEET.RMA, SHEET.INSPECTIONS, SHEET.REPAIRS, SHEET.ASSETS, SHEET.RENTALS, SHEET.PRODUCTS, SHEET.ORDERS]);
  const ids = (list) => new Set(list.map((x) => x.id));
  const dupIds = (list) => list.length - ids(list).size;
  check('번호 겹침 없음 (반품·검수·수리·자산·대여·제품·주문상세)', [rma, insps, repairs, assets, rentals, products, orders].every((l) => dupIds(l) === 0), [rma, insps, repairs, assets, rentals, products, orders].map(dupIds).join(','));
  const qIds = ids(insps); const sIds = ids(repairs); const aIds = ids(assets);
  const broken = [];
  rma.forEach((r) => String(r.inspectionId || '').split(',').filter(Boolean).forEach((q) => { if (!qIds.has(q.trim())) broken.push(`${r.id}→${q}`); }));
  insps.forEach((q) => { if (q.repairId && !sIds.has(q.repairId)) broken.push(`${q.id}→${q.repairId}`); String(q.resultAssetId || '').split(',').filter((x) => /^A\d+$/.test(x)).forEach((a) => { if (!aIds.has(a)) broken.push(`${q.id}→${a}`); }); });
  repairs.forEach((s) => { if (s.inspectionId && !qIds.has(s.inspectionId)) broken.push(`${s.id}→${s.inspectionId}`); });
  check('반품→검수→수리→자산 연결이 끊긴 곳 없음', broken.length === 0, broken.slice(0, 8).join(', '));
  // 취소 거래 짝 맞춤
  const ledger = await T.ledgerBetween('2000-01-01', '2099-12-31');
  const byTxn = new Map(); ledger.forEach((l) => { if (!byTxn.has(l.txnId)) byTxn.set(l.txnId, []); byTxn.get(l.txnId).push(l); });
  const bad = [];
  ledger.filter((l) => l.cancelled === 'Y').forEach((l) => { const c = byTxn.get(l.cancelTxnId); if (!c || c[0].kind !== 'CXL' && c[0].type !== 'CXL') bad.push(`${l.txnId}-${l.line}`); });
  ledger.filter((l) => l.type === 'CXL').forEach((l) => { if (!byTxn.has(l.originTxnId)) bad.push(`CXL ${l.txnId}`); });
  check('취소한 거래와 취소 거래가 서로 짝이 맞음', bad.length === 0, bad.slice(0, 8).join(', '));
  check('원장 수량이 모두 0이 아닌 정수', ledger.every((l) => Number.isInteger(l.qty) && l.qty !== 0), ledger.filter((l) => !Number.isInteger(l.qty) || l.qty === 0).slice(0, 3).map((l) => `${l.txnId}:${l.qty}`).join(','));
  const openRentals = new Map(); rentals.filter((x) => x.status === '대여중').forEach((x) => openRentals.set(x.itemCode, (openRentals.get(x.itemCode) || 0) + 1));
  // 통계: 일별 합 = 기간 합계, 마지막 달 월말 재고 = 지금 재고
  const { buildReport } = await import('../services/reportService.js');
  const { totalStock } = await import('../services/inventoryService.js');
  const { dateString } = await import('../utils/formatter.js');
  const today = dateString(); const from = dateString(new Date(Date.now() - 75 * 864e5));
  const rep = await buildReport(from, today);
  const sumIn = rep.daily.reduce((a, d) => a + d.inQty, 0); const sumOut = rep.daily.reduce((a, d) => a + d.outQty, 0);
  check('통계: 일별 입고·출고 합 = 기간 합계', sumIn === rep.totals.inQty && sumOut === rep.totals.outQty, `입고 ${sumIn}/${rep.totals.inQty}, 출고 ${sumOut}/${rep.totals.outQty}`);
  const lastM = rep.monthly[rep.monthly.length - 1];
  check('통계: 이번 달 월말 재고 = 지금 재고', lastM && lastM.endStock === totalStock(), `${lastM?.endStock} / ${totalStock()}`);
  const bad2 = JSON.stringify(rep).match(/NaN|Infinity|null,"inQty"/g);
  check('통계 숫자에 NaN·Infinity 없음', !bad2, bad2?.slice(0, 3).join(','));
  check('한 장비가 동시에 두 번 대여 중인 경우 없음', [...openRentals.values()].every((n) => n === 1), JSON.stringify([...openRentals].filter(([, n]) => n > 1)));
}


// ---------- 13. 재고 ↔ 대여 장비 ↔ 자산 연결, 직접 접수 확인 ----------
async function linkTests() {
  section('13. 재고 → 대여 장비 → 중고 자산 · 직접 접수 확인');
  const L = await import('../services/rentalService.js');
  const T = await import('../services/transactionService.js');
  const A = await import('../services/assetService.js');
  const U = await import('../services/undoService.js');
  const O = await import('../services/orderService.js');
  const { stockByProduct } = await import('../services/inventoryService.js');
  const { findUnit } = await import('../services/unitService.js');
  const wh = state.warehouses.find((w) => w.active !== 'N').id;
  const p = state.products.filter((x) => x.active !== 'N')[20];
  const qty = () => stockByProduct().get(p.id)?.byWarehouse?.[wh] || 0;
  const tag = String(Date.now()).slice(-5);
  let er;

  await T.postInOut({ type: 'IN_GENERAL', warehouseId: wh, items: [{ productId: p.id, qty: 3 }], memo: '대여 전환 점검' });
  const s0 = qty();
  const it = await L.createRentalItem({ code: `RS-${tag}`, item: '점검 장비', model: p.groupId }, { fromStock: { productId: p.id, warehouseId: wh } });
  check('재고에서 꺼내 대여 장비 등록 → 재고 −1, 장비에 연결 제품·거래 기록', qty() === s0 - 1 && it.productId === p.id && /^T/.test(it.stockTxnId), `${s0}→${qty()} ${it.stockTxnId}`);
  const ln = (await T.findTxn(it.stockTxnId, { fresh: true }))[0];
  check('전환 거래는 출고가 아님 (통계 출고에 안 잡힘)', ln.kind === 'CNV' && ln.type === 'CNV_TO_RENTAL', `${ln.kind}/${ln.type}`);
  er = await throwsAsync(() => T.cancelTxn(it.stockTxnId, '단독 취소'));
  check('입출고 내역에서 전환 거래만 취소 → 막고 물건 카드로 안내', er && /대여 장비/.test(er.message), er?.message || '취소됨');
  let u = await findUnit(it.code, { force: true });
  check('물건 카드 되돌리기 = 일반 재고로 되돌리기', /재고로 되돌리기/.test(U.lastUndo(u)?.label || ''), U.lastUndo(u)?.label);
  await U.lastUndo(u).run('잘못 꺼냄');
  const it2 = (await L.loadRentalItems(true)).find((x) => x.code === it.code);
  check('되돌리기 → 재고 원래대로, 장비는 사용 안 함', qty() === s0 && it2.active === 'N', `${qty()} / ${it2.active}`);

  // 대여한 적 있는 장비는 재고로 되돌릴 수 없음
  const it3 = await L.createRentalItem({ code: `RS2-${tag}`, item: '점검 장비2', model: p.groupId }, { fromStock: { productId: p.id, warehouseId: wh } });
  const d = new Date().toISOString().slice(0, 10);
  const rt = await L.startRental(it3, { renter: '손님', startDate: d, dueDate: d });
  await L.returnRental(rt, { condition: '정상' });
  er = await throwsAsync(() => U.undoRentalFromStock(it3, '점검'));
  check('대여한 적 있는 장비 → 재고로 되돌리기 막힘 (중고 자산으로 안내)', er && /중고 자산/.test(er.message), er?.message || '되돌려짐');

  // 대여 장비 → 중고 자산
  const rt2 = await L.startRental(it3, { renter: '손님2', startDate: d, dueDate: d });
  er = await throwsAsync(() => L.convertRentalToAsset(it3, { productId: p.id, warehouseId: wh }));
  check('대여 중인 장비 → 자산 전환 막힘', er && /대여 중/.test(er.message), er?.message || '전환됨');
  await L.returnRental(rt2, { condition: '정상' });
  const s1 = qty();
  const a = await L.convertRentalToAsset(it3, { productId: p.id, warehouseId: wh, status: 'USED', reason: '대여 종료' });
  const it4 = (await L.loadRentalItems(true)).find((x) => x.code === it3.code);
  check('대여 장비 → 중고 자산: 자산 보유, 장비 사용 안 함, 일반 재고는 그대로', a.state === '보유' && a.source === '대여 장비 전환' && it4.active === 'N' && it4.closeAssetId === a.id && qty() === s1);
  u = await findUnit(a.id, { force: true });
  check('자산 번호로 찍어도 처음 대여 장비 라벨로 이어짐, 판매·대여 가능 칸', u?.id === it3.code && u.phase === 'ready', `${u?.id} ${u?.phase} ${u?.status}`);
  check('물건 카드 되돌리기 = 자산 전환 되돌리기', /자산 전환 되돌리기/.test(U.lastUndo(u)?.label || ''), U.lastUndo(u)?.label);
  await U.lastUndo(u).run('잘못 돌림');
  const a2 = (await A.loadAssets(true)).find((x) => x.id === a.id); const it5 = (await L.loadRentalItems(true)).find((x) => x.code === it3.code);
  check('자산 전환 되돌리기 → 자산 닫힘, 장비 다시 사용', a2.state === '종료' && it5.active === 'Y' && !it5.closeAssetId, `${a2.state} / ${it5.active}`);
  const a3 = await L.convertRentalToAsset(it5, { productId: p.id, warehouseId: wh, status: 'USED' });
  await A.sellAsset(a3, { companyCode: 'CO01', receiver: '중고 손님' });
  u = await findUnit(it3.code, { force: true });
  check('전환한 자산을 팔면 물건 카드 되돌리기 = 판매 취소', /판매 취소/.test(U.lastUndo(u)?.label || ''), U.lastUndo(u)?.label);

  // 직접 접수: 출고 기록이 있는 주문번호 찾기
  const no = `DR${tag}-01`;
  const o1 = await O.postOutWithOrders({ type: 'OUT_ONLINE', warehouseId: wh, companyCode: 'CO02', memo: '직접 접수 점검', allowNegative: true, requestId: `dr-${tag}`,
    items: [{ productId: p.id, qty: 1, refNo: no, order: { orderNo: no, receiver: '직접점검', productName: p.name } }] });
  check('직접 접수: 출고한 주문번호면 찾아냄', (await O.findShippedOrdersByNo(no, 'CO02')).length === 1);
  check('직접 접수: 다른 상호면 별건', (await O.findShippedOrdersByNo(no, 'CO03')).length === 0);
  await T.cancelTxn(o1.txnId, '점검', { allowNegative: true });
  check('직접 접수: 출고를 취소한 주문은 별건', (await O.findShippedOrdersByNo(no, 'CO02')).length === 0);
}

async function holdingTests() {
  section('14. 새상품 · 자산 · 대여 장비 따로 세기 (총 보유는 옮겨도 그대로)');
  const L = await import('../services/rentalService.js');
  const T = await import('../services/transactionService.js');
  const A = await import('../services/assetService.js');
  const { stockByProduct, holdingsByProduct, holdingTotal } = await import('../services/inventoryService.js');
  const { modelKey } = await import('../services/productService.js');
  const wh = state.warehouses.find((w) => w.active !== 'N').id;
  const act = state.products.filter((x) => x.active !== 'N' && x.groupId);
  const p = act.filter((x) => act.filter((y) => modelKey(y.groupId) === modelKey(x.groupId)).length === 1)[7];
  const tag = String(Date.now()).slice(-5);
  const H = async () => {
    await Promise.all([A.loadAssets(true), L.loadRentalItems(true), L.loadRentals(true)]);
    const h = holdingsByProduct().get(p.id); const n = stockByProduct().get(p.id)?.total || 0;
    return { n, a: h?.assets || 0, r: h?.rental || 0, out: h?.rentalOut || 0, all: holdingTotal(n, h), h };
  };
  await T.postInOut({ type: 'IN_GENERAL', warehouseId: wh, items: [{ productId: p.id, qty: 4 }], memo: '총 보유 점검' });
  const h0 = await H();
  const [a1] = await A.registerAssets({ productId: p.id, warehouseId: wh, status: 'REFURB', qty: 1, source: 'CONVERT', reason: '점검' });
  const h1 = await H();
  check('새상품 → 리퍼 자산: 새상품 −1, 자산 +1, 총 보유 그대로', h1.n === h0.n - 1 && h1.a === h0.a + 1 && h1.all === h0.all && (h1.h.byStatus.REFURB || 0) >= 1, `새 ${h0.n}→${h1.n} 자산 ${h0.a}→${h1.a} 총 ${h0.all}→${h1.all}`);
  const it = await L.createRentalItem({ code: `HS-${tag}`, item: '총보유 장비', model: p.groupId }, { fromStock: { productId: p.id, warehouseId: wh } });
  const h2 = await H();
  check('새상품 → 대여 장비: 새상품 −1, 대여 장비 +1, 총 보유 그대로', h2.n === h1.n - 1 && h2.r === h1.r + 1 && h2.all === h1.all, `새 ${h1.n}→${h2.n} 대여 ${h1.r}→${h2.r} 총 ${h2.all}`);
  const d = new Date().toISOString().slice(0, 10);
  const rt = await L.startRental(it, { renter: '총보유 손님', startDate: d, dueDate: d });
  const h3 = await H();
  check('대여 내보냄: 대여 중 +1, 총 보유 그대로 (회사 물건)', h3.out === h2.out + 1 && h3.all === h2.all, `대여 중 ${h2.out}→${h3.out}`);
  await L.returnRental(rt, { condition: '정상' });
  const it2 = (await L.loadRentalItems(true)).find((x) => x.code === it.code);
  const a2 = await L.convertRentalToAsset(it2, { productId: p.id, warehouseId: wh, status: 'USED', reason: '점검' });
  const h4 = await H();
  check('대여 장비 → 중고 자산: 대여 장비 −1, 자산 +1, 두 번 세지 않음', h4.r === h3.r - 1 && h4.a === h3.a + 1 && h4.all === h3.all, `대여 ${h3.r}→${h4.r} 자산 ${h3.a}→${h4.a} 총 ${h4.all}`);
  await A.sellAsset(a2, { companyCode: 'CO01', receiver: '총보유 손님' });
  const h5 = await H();
  check('자산 판매: 자산 −1, 총 보유 −1, 새상품은 그대로', h5.a === h4.a - 1 && h5.all === h4.all - 1 && h5.n === h4.n);
  // 연결 제품이 없는 옛 대여 장비: 모델명이 모델코드와 같으면 그 제품에 붙음
  await L.createRentalItem({ code: `HM-${tag}`, item: '옛 장비', model: ` ${p.groupId.toLowerCase()} ` });
  const h6 = await H();
  check('연결 없는 대여 장비 → 모델명이 같으면 그 제품 대여 장비로 셈', h6.r === h5.r + 1, `대여 ${h5.r}→${h6.r}`);
  await L.createRentalItem({ code: `HX-${tag}`, item: '모르는 장비', model: `없는모델-${tag}` });
  const h7 = await H();
  check('모델명이 아무 제품과도 안 맞는 장비 → 어느 제품에도 안 붙음', h7.all === h6.all);
  void a1;
}

async function searchTests() {
  section('15. 통합 검색 (손님 이름·전화 뒷자리·주문번호·라벨 번호·바코드)');
  const O = await import('../services/orderService.js');
  const R = await import('../services/rmaService.js');
  const Q = await import('../services/searchService.js');
  const wh = state.warehouses.find((w) => w.active !== 'N').id;
  const [p1, p2] = state.products.filter((x) => x.active !== 'N' && x.barcode).slice(3, 5);
  const tag = String(Date.now()).slice(-6);
  const phone = `010-77${tag.slice(0, 2)}-${tag.slice(2, 6)}`;
  const tail = tag.slice(2, 6);
  const grp = `G${tag}`;
  await O.postOutWithOrders({ type: 'OUT_ONLINE', warehouseId: wh, companyCode: 'CO01', memo: '검색 점검', allowNegative: true, requestId: `sr-${tag}`,
    items: [
      { productId: p1.id, qty: 1, refNo: `${grp}-01`, order: { orderNo: `${grp}-01`, orderGroupNo: grp, receiver: `검색손님${tag}`, mobile: phone, productName: p1.name } },
      { productId: p2.id, qty: 2, refNo: `${grp}-02`, order: { orderNo: `${grp}-02`, orderGroupNo: grp, receiver: `검색손님${tag}`, mobile: phone, productName: p2.name } },
    ] });
  let g = await Q.searchOrderGroups(tail);
  const mine = g.find((x) => x.orderNo === grp);
  check('전화 뒷자리 4개 → 그 주문 (품목 2줄이 한 주문으로 묶임)', mine && mine.lines.length === 2 && mine.qty === 3, `${g.length}건 / ${mine?.lines.length}줄`);
  g = await Q.searchOrderGroups(`검색손님${tag}`);
  check('손님 이름 → 그 주문', g.some((x) => x.orderNo === grp));
  g = await Q.searchOrderGroups(`${grp}-02`);
  check('품목별 주문번호 → 같은 주문 카드로 묶임', g.length === 1 && g[0].orderNo === grp, g.map((x) => x.orderNo).join());
  check('숫자 3개 이하 → 주문은 찾지 않음 (너무 많이 걸림)', (await Q.searchOrderGroups('77')).length === 0);
  const lines = await Q.orderLinesOf(mine.lines[0]);
  check('주문 카드: 한 줄로 열어도 그 주문 품목을 모두 모음', lines.length === 2 && lines.every((o) => o.orderGroupNo === grp));
  const grp2 = `H${tag}`;
  await O.postOutWithOrders({ type: 'OUT_ONLINE', warehouseId: wh, companyCode: 'CO02', memo: '검색 점검 2', allowNegative: true, requestId: `sr2-${tag}`,
    items: [{ productId: p1.id, qty: 1, refNo: `${grp2}-01`, order: { orderNo: `${grp2}-01`, orderGroupNo: grp2, receiver: `검색손님${tag}`, mobile: phone.replace(/-/g, ''), productName: p1.name } }] });
  const others = await Q.otherOrdersOf(mine.lines[0]);
  check('주문 카드: 같은 휴대전화의 다른 주문 (상호가 달라도, 하이픈 없이 적혀도)', others.some((x) => x.orderNo === grp2) && !others.some((x) => x.orderNo === grp), others.map((x) => x.orderNo).join());
  // 물건 (반품·수리·대여·자산)
  const r = await R.createRma({ type: '반품', qty: 1, companyCode: 'CO01', productId: p1.id, productName: p1.name, receiver: `물건손님${tag}`, mobile: phone, reason: '검색 점검' });
  let u = await Q.searchUnits(r.id);
  check('라벨 번호 → 그 물건이 맨 위', u[0]?.id === r.id, u.map((x) => x.id).slice(0, 3).join());
  u = await Q.searchUnits(`물건손님${tag}`);
  check('손님 이름 → 그 물건 (직접 접수한 반품도)', u.some((x) => x.id === r.id));
  u = await Q.searchUnits(tail);
  check('전화 뒷자리 → 그 물건', u.some((x) => x.id === r.id));
  // 제품
  const pr = Q.searchProducts(p2.barcode);
  check('바코드 → 그 제품이 딱 맞음 (스캐너로 찍으면 제품 카드)', pr.exact?.id === p2.id);
  const all = await Q.searchAll(tail);
  check('한 번에 찾기: 주문·물건이 같이 나옴', all.orders.some((x) => x.orderNo === grp) && all.units.some((x) => x.id === r.id));
}

async function todoTests() {
  section('16. 할 일 목록 (손댈 물건을 한 건씩)');
  const R = await import('../services/rmaService.js');
  const L = await import('../services/rentalService.js');
  const { workItems } = await import('../services/todoService.js');
  const wh = state.warehouses.find((w) => w.active !== 'N').id;
  const p = state.products.filter((x) => x.active !== 'N')[12];
  const tag = String(Date.now()).slice(-5);
  const find = async (id) => (await workItems()).find((x) => x.id === id);
  const r = await R.createRma({ type: '반품', qty: 1, companyCode: 'CO01', productId: p.id, productName: p.name, receiver: `할일손님${tag}`, reason: '할 일 점검' });
  let t = await find(r.id);
  check('반품 접수 → "회수·입고 대기"로 바로 나옴', t?.label === '회수·입고 대기' && t.level === 'warn' && t.who === `할일손님${tag}`, JSON.stringify(t));
  await R.receiveRma((await R.loadRma()).find((x) => x.id === r.id), { warehouseId: wh, condition: '불량', symptom: '전원 안 들어옴' });
  t = await find(r.id);
  check('불량 입고 → 같은 물건이 "검수 대기"로 바뀜 (증상 표시)', t?.label === '검수 대기' && /전원/.test(t.sub), JSON.stringify(t));
  const q = (await R.loadInspections(true)).find((x) => x.sourceId === r.id && x.status === '대기');
  await R.resolveInspection(q, { result: 'REPAIR', warehouseId: wh });
  t = await find(r.id);
  check('수리 판정 → "진단 · 부품이 필요한지 정하기"', /^진단/.test(t?.label || ''), t?.label);
  // 대여: 반납 지남(급함) · 내일 반납(참고)
  const { dateString } = await import('../utils/formatter.js'); // 한국 날짜 기준 (UTC로 만들면 새벽에 하루 어긋남)
  const d = (n) => { const x = new Date(); x.setDate(x.getDate() + n); return dateString(x); };
  const it = await L.createRentalItem({ code: `TD-${tag}`, item: '할일 장비', model: 'TD' });
  const rt = await L.startRental(it, { renter: '늦은손님', startDate: d(-5), dueDate: d(-2) });
  t = await find(it.code);
  check('반납 예정일 지남 → "반납 지남" 급함, 며칠 지났는지', t?.level === 'danger' && t.label === '반납 지남 · 고객 연락' && t.days === 2, JSON.stringify(t));
  {
    const K = await import('../services/contactService.js');
    const { findUnit } = await import('../services/unitService.js');
    await K.logContact(await findUnit(it.code, { force: true }), '통화 · 내일 보내기로');
    t = await find(it.code);
    check('연락함 기록 → 할 일에 "마지막 연락 오늘"', new RegExp(`마지막 연락 ${d(0).slice(5)}`).test(t?.sub || ''), t?.sub);
    const cur = (await L.loadRentals(true)).find((x) => x.id === rt.id);
    const ext = await K.extendRental(cur, d(3), '고객 요청');
    t = await find(it.code);
    check('반납일 연장 → 반납 지남에서 빠짐 · 메모에 기록', ext.dueDate === d(3) && /반납일 .* → /.test(ext.memo) && (!t || t.level !== 'danger'), JSON.stringify(t));
    rt.version = ext.version; rt._row = ext._row; Object.assign(rt, ext);
  }
  const all = await workItems();
  check('급함이 맨 위', all.findIndex((x) => x.level !== 'danger') === -1 || all.slice(0, all.findIndex((x) => x.level !== 'danger')).every((x) => x.level === 'danger') && all.slice(all.findIndex((x) => x.level !== 'danger')).every((x) => x.level !== 'danger'));
  await L.returnRental(rt, { condition: '정상' });
  check('반납하면 목록에서 빠짐', !(await find(it.code)));
  const it2 = await L.createRentalItem({ code: `TD2-${tag}`, item: '할일 장비2', model: 'TD' });
  const rt2 = await L.startRental(it2, { renter: '내일손님', startDate: d(0), dueDate: d(1) });
  t = await find(it2.code);
  check('내일 반납 예정 → 참고', t?.level === 'info' && t.label === '내일 반납 예정', JSON.stringify(t));
  await L.returnRental(rt2, { condition: '정상' });
}

async function navTests() {
  section('17. 메뉴 묶음 (예전 주소도 그대로 열림)');
  const { NAV, findPage } = await import('../components/sidebar.js');
  check('왼쪽 메뉴 7개', NAV.length === 7, NAV.map((g) => g.label).join(' / '));
  const routes = ['/dashboard', '/unloading', '/defects', '/inventory', '/transfers', '/adjustments', '/units', '/returns', '/inspections', '/repairs', '/rentals', '/assets', '/products', '/dictionary', '/warehouses', '/reports', '/settings'];
  const lost = routes.filter((r) => !findPage(r));
  check('모든 화면이 어느 묶음엔가 들어 있음', !lost.length, lost.join());
  const g = (path, tab) => findPage(path, tab)?.g.label;
  check('주문 파일 출고·직접 출고·주문 조회 → 출고', ['orders', 'out', 'detail'].every((t) => g('/transactions', t) === '출고'));
  check('직접 입고·파일 입고 → 입고, 입출고 내역 → 재고', g('/transactions', 'in') === '입고' && g('/transactions', 'bulkin') === '입고' && g('/transactions', 'history') === '재고');
  check('반품·검수·수리·자산 → 물건 추적 묶음', ['/returns', '/inspections', '/repairs', '/assets', '/units'].every((r) => g(r) === '물건 추적'));
  const all = NAV.flatMap((x) => x.pages.map((p) => `${p.path}?${p.tab || ''}`));
  check('같은 화면이 두 묶음에 겹치지 않음', new Set(all).size === all.length);
}

async function dictionaryTests() {
  section('18. 제품사전 (주문 상품명 → 제품) 집중 점검');
  const D = await import('../services/dictionaryService.js');
  const P = await import('../services/productService.js');
  const { table } = await import('../services/api.js');
  const { SHEET } = await import('../core/schema.js');
  const { loadAll } = await import('../services/dbService.js');
  const tag = String(Date.now()).slice(-5);
  const br = state.codes.BRAND.find((b) => b.active !== 'N').code; const ct = state.codes.CATEGORY.find((c) => c.active !== 'N' && c.code !== 'CT98').code;
  const mk = async (groupId, extra = {}) => (await P.quickCreateProducts([{ groupId, name: `사전점검 ${groupId}`, brandCode: br, categoryCode: ct, kind: '본제품', ...extra }], { note: '자가 점검' })).created[0];
  const A = await mk(`ZD${tag}`, { barcode: `77${tag}001` });
  const B = await mk(`ZD${tag}B`);
  const C = await mk(`ZX-${tag}`);
  check('점검용 제품 3개 등록', A && B && C, [A, B, C].map((x) => x?.groupId).join());
  const r = (t) => D.resolve(t);
  const is = (t, prod, method) => { const x = r(t); return x.product?.id === prod.id && (!method || x.method === method); };
  const why = (t) => { const x = r(t); return `${x.method} → ${x.product?.groupId || x.modelCode || '-'}`; };
  // 찾는 규칙
  check('바코드 그대로 → 바코드', is(`77${tag}001`, A, '바코드'), why(`77${tag}001`));
  check('제품ID를 소문자로 → 제품ID', is(A.id.toLowerCase(), A, '제품ID'), why(A.id.toLowerCase()));
  check('모델코드: 소문자·하이픈·앞뒤 공백 무시', is(` zd-${tag} `, A, '모델코드') && is(`zx${tag}`, C, '모델코드'), `${why(` zd-${tag} `)} / ${why(`zx${tag}`)}`);
  const full = `ＺＤ${tag}`.replace(/\d/g, (d) => String.fromCharCode(0xFF10 + Number(d)));
  check('전각 글자(ＺＤ１２…)도 같은 모델', is(full, A), why(full));
  check('상품명 속 모델코드(한글에 붙어 있어도) → 모델코드 추정', is(`히다찌ZD${tag}해머드릴 특가`, A, '모델코드 추정'), why(`히다찌ZD${tag}해머드릴 특가`));
  check('긴 모델코드가 우선 (ZD…B 가 들어 있으면 B)', is(`세트 ZD-${tag}B 본품`, B), why(`세트 ZD-${tag}B 본품`));
  check('띄어 쓰면 다른 글자 (ZD… B → A)', is(`ZD${tag} B 세트`, A), why(`ZD${tag} B 세트`));
  check('모델코드 뒤에 글자가 붙으면 다른 모델로 보지 않음 (ZD…BX → 못 찾음)', !r(`ZD${tag}BX 신형`).product, why(`ZD${tag}BX 신형`));
  check('옵션값(=모델코드)이 상품명 속 코드보다 우선', is(`해머드릴 모음 ZX-${tag} (모델 선택=ZD${tag}B)`, B, '옵션 추정'), why(`해머드릴 모음 ZX-${tag} (모델 선택=ZD${tag}B)`));
  const amb = r(`ZD${tag.slice(0, 4)}`);
  check('앞부분이 여러 모델에 맞으면 → 후보 여러 개 (멋대로 고르지 않음)', amb.method === '후보 여러 개' && amb.candidates?.includes(A.groupId) && amb.candidates?.includes(B.groupId), `${amb.method} ${amb.candidates?.join(',') || ''}`);
  check('앞부분이 한 모델에만 맞으면 → 앞부분 일치', is(`ZX${tag.slice(0, 4)}`, C, '앞부분 일치'), why(`ZX${tag.slice(0, 4)}`));
  check('빈 글자·모르는 상품 → 미매칭', r('').method === '미매칭' && r(`아무도 모르는 상품 ${tag}`).method === '미매칭');
  // 사전 일치
  const n1 = `사전 점검   상품  ${tag}`;
  await D.addMappings([{ rawName: n1, modelCode: A.groupId }], '자가 점검');
  check('사전 일치: 띄어쓰기·대소문자·전각이 달라도 같은 이름', is(`사전 점검 상품 ${tag}`, A, '사전 일치') && is(`  사전 점검 상품 ${tag}`.toUpperCase(), A, '사전 일치'), why(`사전 점검 상품 ${tag}`));
  const n2 = `특가 ZD${tag}B 호환 ${tag}`;
  await D.addMappings([{ rawName: n2, modelCode: C.groupId }], '자가 점검');
  check('사전 일치가 상품명 속 모델코드보다 우선 (사람이 정한 것이 먼저)', is(n2, C, '사전 일치'), why(n2));
  // 다른 사람이 바꾼 것 반영 (같은 개수로 바뀌어도)
  let row = (await table.read(SHEET.DICTIONARY)).find((d) => d.rawName === n1);
  await table.writeRow(SHEET.DICTIONARY, row._row, { ...row, modelCode: B.groupId });
  await loadAll();
  check('다른 사람이 연결을 바꾼 뒤 새로 읽으면 바로 새 연결 (사전 줄 수는 그대로여도)', is(n1, B, '사전 일치'), why(n1));
  const n3 = `다른 사람이 넣은 이름 ${tag}`;
  await table.append(SHEET.DICTIONARY, [{ rawName: n3, modelCode: C.groupId, source: '다른 사람', createdAt: '', createdBy: '' }]);
  const before = r(n3).product?.id;
  await D.refreshCatalog({ force: true });
  check('주문 파일을 찾기 직전 다시 읽기 → 다른 사람이 방금 넣은 이름도 찾음', !before && is(n3, C, '사전 일치'), `${before || '전: 못 찾음'} → ${why(n3)}`);
  const n4 = `동시에 넣은 이름 ${tag}`;
  const stale = state.dictionary;
  await table.append(SHEET.DICTIONARY, [{ rawName: n4, modelCode: A.groupId, source: '다른 사람', createdAt: '', createdBy: '' }]);
  state.dictionary = stale; // 이 컴퓨터는 아직 모름
  const added = await D.addMappings([{ rawName: n4, modelCode: A.groupId }], '자가 점검');
  const cnt = (await table.read(SHEET.DICTIONARY)).filter((d) => D.normalizeName(d.rawName) === D.normalizeName(n4)).length;
  check('다른 사람이 같은 이름을 먼저 넣었으면 겹쳐 만들지 않음', added === 0 && cnt === 1, `추가 ${added}, 시트 ${cnt}줄`);
  // 연결 고치기
  const changed = await D.relinkNames([`사전 점검 상품 ${tag}`], C.groupId, '자가 점검');
  check('연결 수정: 사전과 띄어쓰기가 달라도 그 줄을 고침', changed === 1 && is(n1, C, '사전 일치'), `${changed}건 / ${why(n1)}`);
  const k = await D.rememberChoices([{ rawName: n1, modelCode: A.groupId }, { rawName: `새로 고른 이름 ${tag}`, modelCode: B.groupId }], '자가 점검');
  check('화면에서 고른 연결 기억: 잘못 연결된 이름은 바꾸고, 없는 이름은 추가', k === 2 && is(n1, A, '사전 일치') && is(`새로 고른 이름 ${tag}`, B, '사전 일치'), `${k}건 / ${why(n1)}`);
  const rowsBefore = (await table.read(SHEET.DICTIONARY)).length;
  await D.removeMapping(state.dictionary.find((d) => d.rawName === n2));
  check('연결 해제 → 사전 일치로 안 찾음 (상품명 속 모델코드로 돌아감)', r(n2).method !== '사전 일치' && is(n2, B), why(n2));
  await D.addMappings([{ rawName: n2, modelCode: C.groupId }], '자가 점검');
  check('해제한 이름을 다시 연결 → 새 줄을 만들지 않고 그 줄을 다시 씀', (await table.read(SHEET.DICTIONARY)).length === rowsBefore && is(n2, C, '사전 일치'));
  // 모델코드 바꾸기 → 사전도 따라감
  await P.updateProduct(state.products.find((x) => x.id === A.id), { ...state.products.find((x) => x.id === A.id), groupId: `ZD${tag}R` });
  check('모델코드를 바꾸면 사전 연결도 새 코드로 (같은 제품으로 찾음)', r(n1).product?.id === A.id && r(n1).modelCode === `ZD${tag}R`, why(n1));
  // 사용 중지 + 같은 코드 새 제품
  const Z = await mk(`ZQ${tag}`);
  await D.addMappings([{ rawName: `옛 제품 이름 ${tag}`, modelCode: Z.groupId }], '자가 점검');
  await P.setProductActive(state.products.find((x) => x.id === Z.id), 'N');
  const zr = r(`옛 제품 이름 ${tag}`);
  check('사전이 사용 중지 제품만 가리키면 → 그 제품을 돌려줌 (주문 파일 화면이 "다른 제품 고르기"로 표시)', zr.product?.id === Z.id && zr.product.active === 'N', why(`옛 제품 이름 ${tag}`));
  const Z2 = await mk(`ZQ${tag}`);
  check('같은 모델코드로 새 제품을 만들면 사전 이름도 새(사용 중) 제품으로', r(`옛 제품 이름 ${tag}`).product?.id === Z2.id, why(`옛 제품 이름 ${tag}`));
  // 카페24 주문 한 줄 (자체코드)
  check('주문 줄: 사전 일치가 자체코드보다 우선', D.resolveOrder({ name: n2, codes: [B.groupId] }).product?.id === C.id);
  const ro = D.resolveOrder({ name: `모르는 이름 ZX-${tag}`, codes: [B.groupId] });
  check('주문 줄: 상품명(모델코드 추정)과 자체코드가 다르면 "확인 필요"로 표시', ro.product?.id === B.id && ro.method === '자체코드 (상품명과 다름)', `${ro.method}`);
  check('주문 줄: 한글 자체코드("그룹상품")는 코드로 안 씀', D.resolveOrder({ name: `모르는 이름 ${tag}`, codes: ['그룹상품'] }).method === '미매칭');
  const ad = D.resolveOrder({ name: '후레쉬클린 1L(추천 세제=후레쉬클린 1L)', codes: [B.groupId] });
  check('주문 줄: 카페24 추가구성 상품은 본상품 자체코드를 쓰지 않음', ad.addon && ad.product?.id !== B.id, ad.method);
  // 일괄 등록 (붙여넣기)
  const pairs = D.parsePastedPairs(`상품명\t모델코드\n엑셀 줄 ${tag}\tzd${tag}b\n손으로 쓴 줄 ${tag}, ZX-${tag}\n충전드릴 18V, 배터리2개 ${tag}, zx${tag}\n띄어쓰기 줄 ${tag} ZD${tag}B\n엑셀 줄 ${tag}\tZX-${tag}\n모르는 모델 ${tag}\tNOPE-${tag}\n${n1}\t${B.groupId}\n모델 없는 줄`);
  const pv = D.bulkMappingPreview(pairs);
  check('일괄 등록: 엑셀(탭)·쉼표·띄어쓰기 줄을 섞어도 각각 읽음, 상품명 속 쉼표 그대로', pv.add.length === 4 && pv.add.some((x) => x.rawName === `충전드릴 18V, 배터리2개 ${tag}` && x.modelCode === C.groupId), JSON.stringify(pv.add.map((x) => `${x.rawName}→${x.modelCode}`)));
  check('일괄 등록: 같은 이름 두 번·모르는 모델·모델 없는 줄·다른 모델로 연결된 이름을 따로 알려 줌', pv.invalid.length === 2 && pv.unknown.length === 1 && pv.conflict.length === 1 && pv.conflict[0].current === A.groupId.replace(A.groupId, `ZD${tag}R`), `오류 ${pv.invalid.length}, 모름 ${pv.unknown.length}, 다른 모델 ${pv.conflict.length}`);
  // product_map.js 내보내기 → 가져오기
  const weird = [`따옴표 "안" 이름 ${tag}`, `역슬래시 \\ 이름 ${tag}`, `이상한 }; 이름 ${tag}`, `이모지 🔧 이름 ${tag}`, `줄바꿈\n이름 ${tag}`];
  await D.addMappings(weird.map((w) => ({ rawName: w, modelCode: C.groupId })), '자가 점검');
  const js = D.exportProductMapJs({ codeName: (g, c) => c });
  const parsed = D.parseDictionaryFile(js);
  const live = state.dictionary.filter((d) => d.modelCode);
  check('내보내기 → 다시 읽기: 따옴표·역슬래시·"};"·이모지·줄바꿈 이름도 그대로', weird.every((w) => parsed.map[w.trim()] === C.groupId || parsed.map[w] === C.groupId) && Object.keys(parsed.map).length === new Set(live.map((d) => d.rawName)).size, `${Object.keys(parsed.map).length} / ${live.length}`);
  let pvI = D.previewImport(parsed);
  check('방금 내보낸 파일 가져오기 → 새 항목 0, 바뀐 연결 0', pvI.newEntries === 0 && pvI.changed.length === 0 && pvI.newProducts.length === 0, `새 ${pvI.newEntries}, 바뀜 ${pvI.changed.length}`);
  parsed.map[n1] = C.groupId; // 편집기에서 고친 연결
  pvI = D.previewImport(parsed);
  check('가져오기: 사전과 다른 모델로 적힌 이름을 "바뀐 연결"로 보여 줌', pvI.changed.length === 1 && pvI.changed[0].to === C.groupId, JSON.stringify(pvI.changed));
  await D.applyImport(pvI);
  check('가져오기: 체크 안 하면 바뀐 연결은 그대로 둠 (옛 파일로 덮어쓰기 방지)', is(n1, A, '사전 일치'), why(n1));
  await D.applyImport(D.previewImport(parsed), { overwrite: true });
  check('가져오기: "파일대로 바꾸기"를 체크하면 바뀜', is(n1, C, '사전 일치'), why(n1));
  let bad = null; try { D.parseDictionaryFile('그냥 글자'); } catch (e) { bad = e; }
  check('엉뚱한 파일 → 알아듣는 말로 거절', bad && /PRODUCT_NAME_MAP/.test(bad.message), bad?.message);
  // 많이 넣었을 때 속도
  const keepD = state.dictionary;
  state.dictionary = [...keepD, ...Array.from({ length: 5000 }, (_, i) => ({ rawName: `대량 상품명 ${i} ${tag}`, modelCode: i % 2 ? B.groupId : C.groupId, _row: 900000 + i }))];
  const t0 = performance.now();
  let hit = 0;
  for (let i = 0; i < 1000; i += 1) if (D.resolve(i % 2 ? `대량 상품명 ${i * 3} ${tag}` : `모르는 상품 ${i} ZX-${tag} 특가`).product) hit += 1;
  const ms = Math.round(performance.now() - t0);
  state.dictionary = keepD; D.invalidateIndex();
  check('사전 5천 줄에서 주문 1천 줄 찾기 → 1초 안', hit === 1000 && ms < 1000, `${ms}ms, 찾음 ${hit}`);
}

async function damageTests() {
  section('19. 파손 → 택배사 보상 · 수리 대기/진행 · 판매 등급');
  const R = await import('../services/rmaService.js');
  const S = await import('../services/repairService.js');
  const C = await import('../services/compensationService.js');
  const F = await import('../services/freightService.js');
  const { findUnit } = await import('../services/unitService.js');
  const { workItems } = await import('../services/todoService.js');
  const { stockByProduct } = await import('../services/inventoryService.js');
  const { dateString } = await import('../utils/formatter.js');
  const wh = state.warehouses.find((w) => w.active !== 'N').id;
  const p = state.products.filter((x) => x.active !== 'N')[15];
  const tag = String(Date.now()).slice(-5);
  const d = (n) => { const x = new Date(); x.setDate(x.getDate() + n); return dateString(x); };
  const plus = (day, n) => { const x = new Date(`${day}T00:00:00`); x.setDate(x.getDate() + n); return dateString(x); };
  const fresh = async (id) => (await R.loadRma(true)).find((x) => x.id === id);
  const held = (e) => e && /택배사 보상을 먼저/.test(e.message);

  // 주문에서 접수하면 출고일을 기억 → 신고 기한 = 출고일 + 14일
  const { searchOrders } = await import('../services/orderService.js');
  const o = (await searchOrders({ from: d(-30) })).find((x) => x.status === '출고' && x.qty - (x.returnedQty || 0) > 0);
  if (o) {
    const ro = await R.createRma({ orderId: o.id, type: '반품', qty: 1, reasonCode: 'RR05', reason: '파손 점검' });
    check('주문에서 접수한 파손 건: 출고일 기억 → 신고 기한 = 출고일 + 14일', ro.outDate === o.bizDate && C.compDue(ro)?.due === plus(o.bizDate, 14) && C.compDue(ro).basis === '출고일', `${ro.outDate} / ${JSON.stringify(C.compDue(ro))}`);
    await R.cancelRma(ro, '점검 끝');
  }

  const r = await R.createRma({ type: '교환', qty: 1, companyCode: 'CO01', productId: p.id, productName: p.name, receiver: `파손손님${tag}`, reasonCode: 'RR05', reason: '배송 중 손잡이 깨짐' });
  let rr = await fresh(r.id);
  check('파손 접수 → 보상 신청 전 · 수리·폐기 보류', C.compHold(rr) && C.compInfo(rr).status === '' && C.compInfo(rr).target);
  rr = await C.editCompDetails(rr, { receivedDate: d(-10) });
  let i = C.compInfo(rr);
  check('기준일(고객 수령일)을 넣으면 그 날 + 14일이 기한 (D-4)', i.due?.due === d(4) && i.due.left === 4 && /기준일/.test(i.due.basis), JSON.stringify(i.due));
  check('사유를 파손에서 바꾸면 확인 없이는 막힘 (보류가 조용히 풀리지 않게)', /보류/.test((await throwsAsync(() => R.updateRmaInfo(rr, { reasonCode: 'RR01' })))?.message || ''));
  {
    const r2 = await R.createRma({ type: '반품', qty: 1, companyCode: 'CO01', productId: p.id, productName: p.name, receiver: `사유변경${tag}`, reasonCode: 'RR05', reason: '점검' });
    const r2b = await R.updateRmaInfo(await fresh(r2.id), { reasonCode: 'RR01', releaseHold: true });
    check('확인하고 사유를 바꾸면 보류 풀림 + 보상 메모에 기록', !C.compHold(r2b) && /보류 풀림/.test(r2b.compMemo || ''), r2b.compMemo);
    await R.cancelRma(await fresh(r2.id), '점검 끝');
    // 반품 오는 길에 깨진 건 (사유가 파손이 아님): 신고 기한은 우리가 받은 날 기준
    const r3 = await R.createRma({ type: '반품', qty: 1, companyCode: 'CO01', productId: p.id, productName: p.name, receiver: `반품파손${tag}`, reasonCode: 'RR01', reason: '단순 변심' });
    const r3b = await R.receiveRma(await fresh(r3.id), { warehouseId: wh, condition: '불량', symptom: '상자 찌그러짐', arrivedDate: d(-3) });
    const due3 = C.compDue(r3b);
    check('반품 오는 길 파손(다른 사유): 기한 기준 = 우리 입고일', due3?.basis === '우리 입고일' && due3.base === d(-3) && due3.left === 11, JSON.stringify(due3));
    const ar3 = await C.applyComp(r3b, { carrier: '한진택배' });
    check('파손 사유가 아닌 건도 보상 신청 가능 (보류는 없음)', ar3.compStatus === '신청' && !C.compHold(ar3));
  }
  let t = (await workItems({ force: true })).find((x) => x.id === r.id && /보상/.test(x.label));
  check('할 일: "택배사 보상 신청 (D-4)"', t?.label === '택배사 보상 신청 (D-4)' && t.level === 'warn', JSON.stringify(t));
  check('보상 신청 전 "정상 입고" → 막힘 (팔 수 있는 재고가 되지 않게)', held(await throwsAsync(() => R.receiveRma(rr, { warehouseId: wh, condition: '정상' }))));
  {
    const { actionFor } = await import('../components/unitActions.js');
    const a0 = actionFor(await findUnit(r.id, { force: true }));
    check('카드: 보상 신청 전 입고는 "불량 → 검수 대기"만', a0?.key === 'receive' && !/value="정상"/.test(a0.html) && /value="불량"/.test(a0.html), a0?.html?.slice(0, 200));
  }
  await R.receiveRma(rr, { warehouseId: wh, condition: '불량', symptom: '손잡이 깨짐' });
  const q = (await R.loadInspections(true)).find((x) => x.sourceId === r.id && x.status === '대기');
  check('보상 신청 전 검수 "폐기" → 막힘', held(await throwsAsync(() => R.resolveInspection(q, { result: 'DISPOSED', warehouseId: wh }))));
  check('보상 신청 전 "택배사에 넘김" → 막힘', held(await throwsAsync(() => R.resolveInspection(q, { result: '택배사인계', warehouseId: wh }))));
  check('보상 신청 전 검수 "리퍼 → 자산" → 막힘', held(await throwsAsync(() => R.resolveInspection(q, { result: 'REFURB', warehouseId: wh }))));
  check('보상 신청 전 검수 "정상" → 막힘', held(await throwsAsync(() => R.resolveInspection(q, { result: '정상', warehouseId: wh }))));
  {
    const { actionFor } = await import('../components/unitActions.js');
    const a1 = actionFor(await findUnit(r.id, { force: true }));
    check('카드: 보상 신청 전 검수 판정은 "수리 진행"만', a1?.key === 'inspect' && /value="REPAIR"/.test(a1.html) && !/value="REFURB"|value="정상"|value="DISPOSED"/.test(a1.html));
  }
  await R.resolveInspection(q, { result: 'REPAIR', warehouseId: wh, memo: '외관 깨짐 확인' });
  let u = await findUnit(r.id, { force: true });
  check('이력: 검수 판정에 메모가 보임', u.events.some((x) => x.what === '검수 판정' && /외관 깨짐 확인/.test(x.detail)), u.events.map((x) => `${x.what}:${x.detail}`).join(' | '));
  check('검수 수리 진행 → 수리 대기 (진단)', u.phase === 'repairwait' && /진단/.test(u.status), `${u.phase} ${u.status}`);
  await S.saveDiagnosis(u.repairs[0], '손잡이 파손', { partsNeed: 'Y' });
  u = await findUnit(r.id, { force: true });
  check('이력: 수리 접수 줄에 진단이 보임', u.events.some((x) => x.what === '수리 접수' && /진단: 손잡이 파손 \(부품 필요\)/.test(x.detail)), u.events.map((x) => `${x.what}:${x.detail}`).join(' | '));
  check('부품 필요 → 수리 대기 · 필요한 부품 적기', u.phase === 'repairwait' && S.stageOf(u.repairs[0]).key === 1, u.status);
  await S.addPart(u.repairs[0], { name: '손잡이 ASSY', qty: 1, procure: '발주', unitCost: 12000 });
  u = await findUnit(r.id, { force: true });
  await S.updateParts(u.repairs[0], S.partsOf(u.repairs[0].id), 'order', { supplier: '제조사', eta: d(3) });
  u = await findUnit(r.id, { force: true });
  check('부품 발주 → 수리 대기 · 부품 도착 기다림 (예정일)', u.phase === 'repairwait' && /도착 기다림/.test(u.status), u.status);
  await S.updateParts(u.repairs[0], S.partsOf(u.repairs[0].id), 'arrive', {});
  u = await findUnit(r.id, { force: true });
  check('부품 도착해도 보상 신청 전이면 수리 대기 (보류)', u.phase === 'repairwait' && /보상 신청 먼저/.test(u.status), `${u.phase} ${u.status}`);
  check('보상 신청 전 수리 완료 → 막힘', held(await throwsAsync(() => S.completeRepair(u.repairs[0], { content: '손잡이 교체' }))));
  check('보상 신청 전 수리 불가(폐기) → 막힘', held(await throwsAsync(() => S.finishRepair(u.repairs[0], { result: '폐기', warehouseId: wh }))));
  rr = await fresh(r.id);
  {
    // 사진: 여러 장 중 중간에 실패해도 앞 사진은 기록 / 그사이 다른 사람이 연 보상 창(옛 버전)으로도 신청 가능
    const img = (n) => new File([new Uint8Array(200)], `p${n}.jpg`, { type: 'image/jpeg' });
    const big = new File([new Uint8Array(11 * 1048576)], 'big.png', { type: 'image/png' });
    const er = await throwsAsync(() => C.attachCompPhotos(rr, [img(1), img(2), big, img(4)], '외박스'));
    const after = await fresh(r.id);
    check('사진 4장 중 3번째에서 실패 → 앞 2장은 기록, 몇 장 남았는지 알려 줌', C.compPhotosOf(after).length === 2 && /2장은 올려 기록했고/.test(er?.message || '') && /2장은 올리지 못했습니다/.test(er?.message || ''), `${C.compPhotosOf(after).length}장 · ${er?.message}`);
  }
  const noCarrier = await throwsAsync(() => C.applyComp(rr, {}));
  check('택배사 없이 신청 → 알아듣게 거절', noCarrier && /택배사/.test(noCarrier.message), noCarrier?.message);
  rr = await C.applyComp(rr, { carrier: 'CJ대한통운', trackingNo: '1234 5678 9012', accidentNo: 'A-77' });
  check('보상 신청 → 보류 풀림 · 송장 띄어쓰기 정리', !C.compHold(rr) && rr.compStatus === '신청' && rr.compTrackingNo === '123456789012' && rr.compAppliedDate === d(0));
  u = await findUnit(r.id, { force: true });
  check('보상 신청 뒤 → 수리 진행 · 부품 도착', u.phase === 'repair' && /부품 도착/.test(u.status), `${u.phase} ${u.status}`);
  t = (await workItems()).find((x) => x.id === r.id);
  check('할 일: "부품 도착 · 수리 시작"', t?.label === '부품 도착 · 수리 시작', JSON.stringify(t));
  const s1 = await S.completeRepair(u.repairs[0], { content: '손잡이 교체', laborCost: '20,000' });
  check('수리 완료: 부품비 12,000 · 공임 20,000', s1.partsCost === 12000 && s1.laborCost === 20000, `${s1.partsCost} ${s1.laborCost}`);
  await F.loadFreight(true);
  await F.saveFreight(rr, { kind: '회수', amount: '4,000' });
  await S.loadRepairs(true); await R.loadInspections(true);
  const sug = C.suggestAmount(await fresh(r.id));
  check('청구 금액 제안 = 부품비 + 공임 + 운임 (36,000)', sug.total === 36000 && sug.repaired, JSON.stringify(sug));
  t = (await workItems({ force: true })).find((x) => x.id === r.id && /서류/.test(x.label));
  check('수리 끝 + 신청함 → 할 일 "보상 서류 제출"', !!t, JSON.stringify((await workItems()).filter((x) => x.id === r.id)));
  rr = await fresh(r.id);
  const noAmt = await throwsAsync(() => C.submitDocs(rr, {}));
  check('청구 금액 없이 서류 제출 → 거절', noAmt && /청구 금액/.test(noAmt.message));
  rr = await C.submitDocs(rr, { amount: sug.total, memo: '사진 3장, 부품 영수증' });
  check('서류 제출 → 결과 기다림', C.compInfo(rr).step === 2 && rr.compAmount === 36000 && rr.compDocsDate === d(0));
  const noWhy = await throwsAsync(() => C.recordResult(rr, { result: '반려' }));
  check('반려는 이유가 있어야 함', noWhy && /반려 이유/.test(noWhy.message));
  rr = await C.recordResult(rr, { result: '부분승인', approved: '30,000' });
  check('부분 승인 30,000원 기록 → 보상 끝 (입금 확인 단계 없음)', rr.compStatus === '부분승인' && rr.compApproved === 30000 && C.compInfo(rr).done);
  check('손실 = 수리비 + 운임 − 승인 (6,000)', C.compLoss(rr).loss === 6000, JSON.stringify(C.compLoss(rr)));
  u = await findUnit(r.id, { force: true });
  await S.finishRepair(u.repairs[0], { result: 'USED', warehouseId: wh });
  u = await findUnit(r.id, { force: true });
  check('판매 등록 "중고" → 자산 중고로 잡힘 (판매·대여 가능)', u.phase === 'ready' && u.assets.some((a) => a.status === 'USED' && a.state === '보유'), `${u.phase} ${u.assets.map((a) => a.status).join()}`);
  check('같은 라벨 이력에 보상 신청 · 서류 제출 · 부분 승인', ['택배사 보상 신청', '보상 서류 제출', '보상 부분 승인'].every((w) => u.events.some((e) => e.what === w)), u.events.map((e) => e.what).join(', '));
  const st = C.compStats([rr]);
  check('택배사별 합계 (건수·승인 금액·손실)', st[0]?.carrier === 'CJ대한통운' && st[0].approved === 30000 && st[0].approvedN === 1 && st[0].loss === 6000, JSON.stringify(st));
  const wb = C.compWorkbook([rr]);
  check('엑셀: 보상 목록 · 택배사별 · 제품별 파손 3장', wb.length === 3 && wb[0].rows[0][0] === r.id && wb[1].rows.length === 1);
  rr = await C.stepBackComp(await fresh(r.id), '금액 잘못 적음'); // 판매 등록이 반품 건의 "제품처리" 칸을 바꿨으므로 새로 읽어서
  check('한 단계 되돌리기: 부분 승인 → 서류 제출', rr.compStatus === '서류제출' && !rr.compApproved);

  // 보상 안 함 → 보류 풀림, 고친 뒤 새상품 판매 허용
  const r2 = await R.createRma({ type: '반품', qty: 1, companyCode: 'CO01', productId: p.id, productName: p.name, receiver: `파손손님2${tag}`, reasonCode: 'RR05', reason: '모서리 찍힘' });
  await R.receiveRma(r2, { warehouseId: wh, condition: '불량', symptom: '모서리' });
  await R.resolveInspection((await R.loadInspections(true)).find((x) => x.sourceId === r2.id && x.status === '대기'), { result: 'REPAIR', warehouseId: wh });
  let u2 = await findUnit(r2.id, { force: true });
  await S.saveDiagnosis(u2.repairs[0], '외관만 정리', { partsNeed: 'N' });
  u2 = await findUnit(r2.id, { force: true });
  check('부품 필요 없음이어도 보상 신청 전이면 수리 대기', u2.phase === 'repairwait', `${u2.phase} ${u2.status}`);
  const noReason = await throwsAsync(() => C.declineComp(u2.rma, ''));
  check('"보상 안 함"은 이유가 있어야 함', noReason && /이유/.test(noReason.message));
  await C.declineComp(await fresh(r2.id), '금액이 작음');
  u2 = await findUnit(r2.id, { force: true });
  check('보상 안 함 → 보류 풀림, 수리 진행', u2.phase === 'repair' && !u2.comp.hold, `${u2.phase} ${u2.status}`);
  const qty = () => stockByProduct().get(p.id)?.byWarehouse?.[wh] || 0;
  const before = qty();
  const s2 = await S.completeRepair(u2.repairs[0], { content: '외관 정리' });
  await S.finishRepair(s2, { result: '정상', warehouseId: wh });
  check('고친 뒤 "새상품"으로 판매 등록 → 일반재고 +1', qty() === before + 1, `${before} → ${qty()}`);

  // 택배사에 넘김 (전액 보상): 재고·자산에 남지 않음
  const r3 = await R.createRma({ type: '반품', qty: 1, companyCode: 'CO01', productId: p.id, productName: p.name, receiver: `파손손님3${tag}`, reasonCode: 'RR05', reason: '완전 파손' });
  await R.receiveRma(r3, { warehouseId: wh, condition: '불량', symptom: '완파' });
  await C.applyComp(await fresh(r3.id), { carrier: '롯데택배' });
  const q3 = (await R.loadInspections(true)).find((x) => x.sourceId === r3.id && x.status === '대기');
  const done3 = await R.resolveInspection(q3, { result: '택배사인계', warehouseId: wh, memo: '전액 보상' });
  let u3 = await findUnit(r3.id, { force: true });
  check('보상 신청 뒤 "택배사에 넘김" → 끝남, 자산은 종료(택배사 인계)', u3.phase === 'done' && u3.assets.some((a) => a.id === done3.resultAssetId && a.state === '종료' && a.closeReason === '택배사 인계'), `${u3.phase} ${u3.status}`);
  const U = await import('../services/undoService.js');
  const undoErr = await throwsAsync(() => U.undoInspection(done3, '잘못 고름'));
  check('되돌리기 오류 없음', !undoErr, undoErr?.message);
  u3 = await findUnit(r3.id, { force: true });
  check('"택배사에 넘김" 판정 되돌리기 → 다시 검수 대기', u3.phase === 'inspect', `${u3.phase} ${u3.status}`);

  // 예전 처리상태 "보상신청" 건도 그대로
  const legacy = (await R.loadRma(true)).find((x) => x.status === '보상신청' && !x.compStatus);
  check('예전 처리상태 "보상신청" → 보상 "신청함"으로 읽힘', legacy && C.compStatusOf(legacy) === '신청', legacy?.id);
  if (legacy) {
    const l2 = await C.submitDocs(legacy, { amount: 10000 });
    check('예전 건도 이어서 서류 제출, 처리상태는 입고대기·입고완료로 돌아감', l2.compStatus === '서류제출' && ['입고대기', '입고완료'].includes(l2.status), `${l2.compStatus} ${l2.status}`);
  }

  // 라벨: 보상 신청 전 파손 건은 "수리·폐기 금지"를 크게
  const r4 = await R.createRma({ type: '반품', qty: 1, companyCode: 'CO01', productId: p.id, productName: p.name, receiver: `파손손님4${tag}`, reasonCode: 'RR05', reason: '찌그러짐' });
  const realPrint = window.print; window.print = () => {};
  const { printLabelsFor } = await import('../components/unitLabel.js');
  await printLabelsFor([r4.id]);
  const box = document.querySelector('#print-area .ul-dmg');
  check('라벨: 보상 신청 전 파손 → "수리·폐기 금지 (보관)" 인쇄', box?.classList.contains('hold') && /수리·폐기 금지/.test(box.textContent), box?.textContent);
  document.getElementById('print-area')?.remove(); document.getElementById('print-style')?.remove(); window.print = realPrint;
}

run().then(() => {
  const fail = results.filter((r) => !r.ok).length;
  document.title = fail ? `실패 ${fail} · 자가 점검` : '모두 통과 · 자가 점검';
  window.SELFTEST = { done: true, total: results.length, fail };
}).catch((e) => {
  check(`점검 도중 멈춤: ${e.message}`, false, e.stack);
  window.SELFTEST = { done: true, total: results.length, fail: results.filter((r) => !r.ok).length, error: e.message };
});

// ---------- 20. 동시 사용 · 다시 누르기 · 되돌리기 · 보상 숫자 ----------
async function sameTimeTests() {
  section('20. 동시 사용 · 신호 끊겨 다시 누르기 · 되돌리기 · 보상 숫자');
  const R = await import('../services/rmaService.js');
  const S = await import('../services/repairService.js');
  const C = await import('../services/compensationService.js');
  const T = await import('../services/transactionService.js');
  const U = await import('../services/undoService.js');
  const { table } = await import('../services/api.js');
  const { SHEET } = await import('../core/schema.js');
  const { stockByProduct } = await import('../services/inventoryService.js');
  const wh = state.warehouses.find((w) => w.active !== 'N').id;
  const p = state.products.filter((x) => x.active !== 'N')[16];
  const tag = String(Date.now()).slice(-5);
  const qty = () => stockByProduct().get(p.id)?.byWarehouse?.[wh] || 0;
  const fresh = async (id) => (await R.loadRma(true)).find((x) => x.id === id);
  const mk = (extra = {}) => R.createRma({ type: '반품', qty: 1, companyCode: 'CO01', productId: p.id, productName: p.name, receiver: `동시${tag}`, reasonCode: 'RR02', reason: '점검', ...extra });
  // 한 번만 시트 쓰기를 실패시킴 (휴대폰 신호가 끊긴 것처럼)
  const failOnce = (sheet) => { const real = table.writeRow; let done = false; table.writeRow = async (sh, row, obj) => { if (!done && sh === sheet) { done = true; table.writeRow = real; const e = new Error('네트워크 끊김 (시험)'); e.code = 'network'; throw e; } return real.call(table, sh, row, obj); }; return () => { table.writeRow = real; }; };

  // 1) 검수 "정상" 중 신호 끊김 → 다시 눌러도 재고 +1 한 번만
  const r1 = await mk();
  await R.receiveRma(await fresh(r1.id), { warehouseId: wh, condition: '불량', symptom: '점검' });
  const q1 = (await R.loadInspections(true)).find((x) => x.sourceId === r1.id && x.status === '대기');
  const s0 = qty();
  const undoFail = failOnce(SHEET.INSPECTIONS);
  const e1 = await throwsAsync(() => R.resolveInspection(q1, { result: '정상', warehouseId: wh }));
  undoFail();
  await R.resolveInspection(q1, { result: '정상', warehouseId: wh }); // 같은 화면에서 다시 누름 (옛 버전 그대로)
  check('검수 "정상" 저장 중 끊김 → 다시 눌러도 재고 +1 한 번만', e1 && qty() === s0 + 1, `${e1?.message} / ${s0} → ${qty()}`);

  // 2) 불량 입고 중 끊김 → 다시 눌러도 검수 대기 1건만
  const r2 = await mk();
  const undo2 = failOnce(SHEET.RMA);
  const e2 = await throwsAsync(() => R.receiveRma(r2, { warehouseId: wh, condition: '불량', symptom: '점검' }));
  undo2();
  await R.receiveRma(r2, { warehouseId: wh, condition: '불량', symptom: '점검' });
  const q2 = (await R.loadInspections(true)).filter((x) => x.sourceId === r2.id && x.status === '대기');
  check('불량 입고 중 끊김 → 다시 눌러도 검수 대기 1건만', e2 && q2.length === 1, `${q2.length}건`);

  // 3) 같은 주문번호를 두 사람이 동시에 출고 → 한 번만
  const no = `9${tag}${String(Date.now()).slice(-6)}`;
  await T.postInOut({ type: 'IN_GENERAL', warehouseId: wh, items: [{ productId: p.id, qty: 5 }], memo: '동시 출고 점검' });
  const out = (who) => T.postInOut({ type: 'OUT_ONLINE', warehouseId: wh, companyCode: 'CO01', refNo: no, items: [{ productId: p.id, qty: 1 }], memo: `동시 출고 ${who}`, allowNegative: true });
  const res3 = await Promise.allSettled([out('휴대폰'), out('PC')]);
  check('같은 주문번호 동시 출고 → 하나만 나가고 하나는 "이미 출고된 주문번호"', res3.filter((x) => x.status === 'fulfilled').length === 1 && /이미 출고된 주문번호/.test(res3.find((x) => x.status === 'rejected')?.reason?.message || ''), res3.map((x) => x.status).join(','));

  // 4) 입고 되돌리기 중 다른 사람이 같은 건을 바꿈 → 재고도 그대로 (반쪽 되돌리기 없음)
  const r4 = await mk();
  const in4 = await R.receiveRma(await fresh(r4.id), { warehouseId: wh, condition: '정상' });
  const s4 = qty();
  await C.attachCompPhotos(in4, [new File([new Uint8Array(100)], 'x.jpg', { type: 'image/jpeg' })], '외박스'); // 다른 사람이 사진 올림 → 버전 바뀜
  const realRead = table.read; let calls = 0;
  table.read = async function (sh, ...rest) { const rows = await realRead.call(table, sh, ...rest); if (sh === SHEET.RMA && ++calls === 1) return rows.map((x) => (x.id === r4.id ? { ...x, version: in4.version } : x)); return rows; }; // 되돌리기 시작 때는 옛 버전을 봤다고 침
  const e4 = await throwsAsync(() => U.undoReceive(in4, '시험'));
  table.read = realRead;
  const after4 = await fresh(r4.id);
  check('입고 되돌리기 도중 다른 사람이 바꿈 → 멈추고 재고·기록 모두 그대로', e4?.code === 'conflict' && qty() === s4 && after4.receiveTxnId === in4.receiveTxnId, `${e4?.message} / ${s4} → ${qty()}`);
  check('되돌리기가 멈춘 뒤 다시 하면 됨 (영영 막히지 않음)', !(await throwsAsync(() => U.undoReceive(after4, '시험 다시'))) && qty() === s4 - 1);

  // 5) 폐기 판정 되돌리기 → 자산이 "판정 취소"로 남아 따로 떨어진 물건이 생기지 않음
  const r5 = await mk();
  await R.receiveRma(await fresh(r5.id), { warehouseId: wh, condition: '불량', symptom: '점검' });
  const q5 = (await R.loadInspections(true)).find((x) => x.sourceId === r5.id && x.status === '대기');
  const d5 = await R.resolveInspection(q5, { result: 'DISPOSED', warehouseId: wh });
  await U.undoInspection(d5, '잘못 고름');
  const a5 = (await table.read(SHEET.ASSETS)).find((a) => a.id === d5.resultAssetId);
  const { findUnit } = await import('../services/unitService.js');
  check('폐기 판정 되돌리기 → 자산은 "판정 취소"로 닫히고 따로 떨어진 물건으로 안 보임', /판정 취소/.test(a5?.closeReason || '') && !(await findUnit(a5.id, { force: true })), a5?.closeReason);

  // 6) 수리 불가 되돌리기 → 함께 뺀 부품 줄이 원래대로 / 수리 완료 되돌려도 공임 남음
  const q6 = (await R.loadInspections(true)).find((x) => x.id === q5.id);
  await R.resolveInspection(q6, { result: 'REPAIR', warehouseId: wh, memo: '점검' });
  let rep = (await S.loadRepairs(true)).find((x) => x.inspectionId === q6.id && x.status === '진행');
  await S.addPart(rep, { name: '시험 부품', qty: 1, procure: '발주', unitCost: 5000 });
  rep = (await S.loadRepairs(true)).find((x) => x.id === rep.id);
  const g6 = await S.finishRepair(rep, { result: '부품용', warehouseId: wh, memo: '시험' });
  await U.undoRepairFinish(g6, '잘못 고름');
  const part6 = (await table.read(SHEET.REPAIR_PARTS)).find((x) => x.repairId === rep.id);
  check('수리 불가 되돌리기 → 같이 뺀 부품 줄이 "발주필요"로 돌아옴', part6?.state === '발주필요', `${part6?.state} · ${part6?.memo}`);
  await table.writeRow(SHEET.REPAIR_PARTS, part6._row, { ...part6, state: '취소' }); // 부품 없이 고침
  rep = (await S.loadRepairs(true)).find((x) => x.id === rep.id);
  const c6 = await S.completeRepair(rep, { content: '시험', laborCost: 15000 });
  const b6 = await U.undoRepairComplete(c6, '잘못 고름');
  check('수리 완료 되돌려도 공임은 남음 (다시 완료할 때 채워짐)', b6.laborCost === 15000, b6.laborCost);

  // 6-1) 물건 카드: 아무것도 고르지 않고 "처리하기" → 첫 번째 선택지로 몰래 처리되지 않음
  {
    const { actionFor, runAction } = await import('../components/unitActions.js');
    const r8 = await mk();
    const u8 = await findUnit(r8.id, { force: true });
    const act8 = actionFor(u8);
    const form = document.createElement('div'); form.innerHTML = act8.html;
    const s8 = qty();
    const e8 = await throwsAsync(() => runAction(act8, form));
    const after8 = await fresh(r8.id);
    check('카드: 아무것도 안 고르고 처리하기 → "골라 주세요", 입고 안 됨', act8.key === 'receive' && /골라 주세요/.test(e8?.message || '') && !after8.arrivedDate && qty() === s8, e8?.message);
  }
  // 7) 보상 숫자: 승인 금액 확인 · 운임 두 번 청구 방지 · 택배사 이름 맞춤
  check('택배사 이름: "CJ 대한통운"·"cj"·"대한통운" → CJ대한통운', ['CJ 대한통운', 'cj', '대한통운'].every((x) => C.normalizeCarrier(x) === 'CJ대한통운') && C.normalizeCarrier('천일택배') === '천일택배');
  const r7 = await mk({ reasonCode: 'RR05', reason: '파손 점검' });
  let c7 = await C.applyComp(await fresh(r7.id), { carrier: 'cj 대한통운', amount: 20000, trackingNo: '1234-5678-9012' });
  check('신청: 택배사 이름 맞춤 · 송장 하이픈 정리', c7.compCarrier === 'CJ대한통운' && c7.compTrackingNo === '123456789012', `${c7.compCarrier} ${c7.compTrackingNo}`);
  const over = await throwsAsync(() => C.recordResult(c7, { result: '승인', approved: 200000 }));
  check('승인 금액이 청구 금액보다 크면 확인 없이는 막힘', over && /보다 큽니다/.test(over.message), over?.message);
  c7 = await C.recordResult(c7, { result: '승인', approved: 20000 });
  const fake = { ...c7, claimStatus: '입금완료', settledAmount: 3000 };
  check('배송비 청구로 운임을 따로 받았으면 보상 제안에서 운임 빼고, 손실에서는 받은 돈을 뺌', C.suggestAmount(fake).freightClaimed && C.suggestAmount(fake).freight === 0 && C.compLoss(fake).freightBack === 3000);
}
