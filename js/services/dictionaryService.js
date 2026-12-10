// 제품사전: 마켓 주문상품명 → 모델코드 → 제품
// 1) 사전에 똑같은 상품명이 있으면 그 모델 (사전 일치)
// 2) 옵션값(…=모델코드)에 모델코드가 있으면 그 모델 (옵션 추정)
// 3) 상품명 안에 알려진 모델코드가 있으면 가장 긴 것 (모델코드 추정)
// 4) 바코드·제품ID·모델코드를 그대로 입력(스캔)한 경우 바로 제품
import { SHEET } from '../core/schema.js';
import { state, notifyStateChange } from '../core/state.js';
import { table, withLock, ApiError } from './api.js';
import { reserveSequence, writeLog } from './dbService.js';
import { nowString } from '../utils/formatter.js';
import { formatSeqId } from '../utils/idGenerator.js';
import { inferAll } from '../utils/productInference.js';

export const normalizeName = (s) => String(s ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
// 하이픈만 없애고 공백은 경계로 유지 ('RH0810' = 'RH-0810', 'PMW230 2홀' ≠ 'PMW2302')
const compactCode = (s) => String(s ?? '').normalize('NFKC').toUpperCase().replace(/_/g, ' ').replace(/-/g, '').replace(/\s+/g, ' ').trim();

let index = null;      // { byName: Map, codes: [{code, compact}], built: dictionary length }

function buildIndex() {
  const byName = new Map();
  state.dictionary.forEach((d) => byName.set(normalizeName(d.rawName), d.modelCode));
  const codes = new Set(state.dictionary.map((d) => d.modelCode));
  state.products.forEach((p) => { if (p.groupId) codes.add(p.groupId); });
  const list = [...codes].map((code) => ({ code, compact: compactCode(code.replace(/\(.*\)$/, '')), full: compactCode(code) }))
    .filter((c) => c.compact.length >= 4)
    .sort((a, b) => b.full.length - a.full.length);
  index = { byName, codes: list, dict: state.dictionary, products: state.products };
  return index;
}
// 사전·제품 목록이 통째로 바뀌면(다른 사람 변경을 다시 읽음 등) 새로 만듦. 개수만 보면 "해제 후 다른 모델로 연결"처럼
// 개수가 같은 변경을 놓쳐 옛 연결로 찾는 문제가 있었음
const getIndex = () => (index && index.dict === state.dictionary && index.products === state.products ? index : buildIndex());
export const invalidateIndex = () => { index = null; };

function findCodeIn(text) {
  const t = compactCode(text);
  const { codes } = getIndex();
  // 변형 모델(조립O 등)을 먼저: 괄호까지 포함한 전체 코드가 들어 있으면 그것
  for (const c of codes) if (c.full && c.full !== c.compact && t.includes(c.full)) return c.code;
  const alnum = (ch) => ch && /[A-Z0-9]/.test(ch);
  const hits = codes.filter((c) => {
    if (!c.compact) return false; // 빈 코드는 찾지 않음 (끝없이 도는 것 방지)
    for (let from = 0; from <= t.length;) {
      const i = t.indexOf(c.compact, from);
      if (i < 0) return false;
      if (!alnum(t[i - 1]) && !alnum(t[i + c.compact.length])) return true;
      from = i + 1;
    }
    return false;
  });
  if (!hits.length) return null;
  // 같은 길이면 괄호 없는 기본 모델 우선
  hits.sort((a, b) => b.compact.length - a.compact.length || a.full.length - b.full.length);
  return hits[0].code;
}

export function productByModel(modelCode) {
  return state.products.find((p) => p.groupId === modelCode && p.active !== 'N')
    || state.products.find((p) => p.groupId === modelCode) || null;
}

/**
 * 입력 한 줄을 제품으로 해석.
 * 반환: { product, modelCode, method: '바코드'|'제품ID'|'모델코드'|'사전 일치'|'옵션 추정'|'모델코드 추정'|'미매칭' }
 */
export function resolve(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return { product: null, modelCode: '', method: '미매칭' };
  // 사용 중지한 옛 제품과 같은 바코드·모델코드를 새 제품이 쓰는 경우 → 사용 중인 제품을 먼저
  const live = (fn) => state.products.find((p) => p.active !== 'N' && fn(p)) || state.products.find(fn);
  const direct = live((p) => p.barcode && p.barcode === raw);
  if (direct) return { product: direct, modelCode: direct.groupId, method: '바코드' };
  const byId = state.products.find((p) => p.id === raw.toUpperCase());
  if (byId) return { product: byId, modelCode: byId.groupId, method: '제품ID' };
  const byModel = live((p) => p.groupId && compactCode(p.groupId) === compactCode(raw));
  if (byModel) return { product: byModel, modelCode: byModel.groupId, method: '모델코드' };

  const exact = getIndex().byName.get(normalizeName(raw));
  if (exact) return { product: productByModel(exact), modelCode: exact, method: '사전 일치' };

  const options = [...raw.normalize('NFKC').matchAll(/=([^,)]+)/g)].map((m) => m[1]);
  for (const o of options.reverse()) {
    const code = findCodeIn(o);
    if (code) return { product: productByModel(code), modelCode: code, method: '옵션 추정' };
  }
  const code = findCodeIn(raw);
  if (code) return { product: productByModel(code), modelCode: code, method: '모델코드 추정' };
  // 코드처럼 짧게 입력했는데 그 글자로 시작하는 모델이 하나뿐이면 그 모델 (예: rps-390 → RPS-390P)
  const short = compactCode(raw);
  if (short.length >= 4 && !short.includes(' ')) {
    const starts = [...new Set(getIndex().codes.filter((c) => c.full.startsWith(short) || c.compact.startsWith(short)).map((c) => c.code))];
    if (starts.length === 1) return { product: productByModel(starts[0]), modelCode: starts[0], method: '앞부분 일치' };
    if (starts.length > 1) return { product: null, modelCode: '', method: '후보 여러 개', candidates: starts.slice(0, 8) };
  }
  return { product: null, modelCode: '', method: '미매칭' };
}

/** 자체코드 칸에 실제 코드처럼 생긴 값이 있는지 (한글·'그룹상품' 등 제외) */
const looksLikeCode = (c) => !!c && c.length >= 3 && c.length <= 40 && !/[가-힣]/.test(c);

/**
 * 주문 파일 한 줄 해석. codes = [자체품목코드, 자체 상품코드] (카페24)
 * 순서: 자체코드가 모델코드·바코드와 정확히 같으면 → 상품명(사전·옵션·모델코드) → 자체코드 앞부분 일치
 * 못 찾으면 suggestModel 에 새 제품으로 등록할 모델코드 후보를 담아 돌려줌
 */
export function resolveOrder({ name, codes = [] }) {
  // 1. 사람이 확인해 사전에 기억시킨 상품명이 가장 우선
  const exact = resolve(name);
  if (exact.product && exact.method === '사전 일치') return exact;
  // 2. 카페24 추가구성 상품: "후레쉬클린 1L(추천 세제=후레쉬클린 1L)"처럼 이름과 옵션값이 같음
  //    → 자체코드 칸에 본상품 코드가 들어 있으므로 코드를 쓰지 않음
  if (isAddonItem(name)) {
    return exact.product ? { ...exact, addon: true } : { ...exact, product: null, method: '추가구성 상품 (확인 필요)', addon: true, suggestModel: '' };
  }
  const cs = codes.map((c) => String(c ?? '').trim()).filter(looksLikeCode);
  for (const c of cs) {
    const r = resolve(c);
    if (r.product && ['바코드', '제품ID', '모델코드'].includes(r.method)) {
      // 상품명으로 다른 제품이 나오면 확인 필요로 표시
      if (exact.product && exact.product.id !== r.product.id) return { ...r, method: '자체코드 (상품명과 다름)' };
      return { ...r, method: '자체코드' };
    }
  }
  if (exact.product) return exact;
  for (const c of cs) {
    const r = resolve(c);
    if (r.product) return { ...r, method: `자체코드 ${r.method}` };
  }
  return { ...exact, suggestModel: exact.modelCode || cs[0] || '' };
}

/** 카페24 추가구성 상품 형식인지: 이름 끝 괄호의 "항목=값"에서 값이 이름 앞부분과 같음 */
export function isAddonItem(name) {
  const t = String(name ?? '').normalize('NFKC').trim();
  const m = t.match(/^(.*)\(([^()=]+)=(.+)\)$/);
  if (!m) return false;
  const base = m[1].replace(/\s+/g, ' ').trim();
  const value = m[3].replace(/\s+/g, ' ').trim();
  return !!base && base === value;
}

let catalogAt = 0;
/**
 * 제품·제품사전을 시트에서 다시 읽음 (다른 사람이 그사이 추가·수정한 연결을 반영).
 * 주문 파일·입고 파일·이동 일괄 등록처럼 많은 줄을 한 번에 찾기 직전에 부름. maxAgeMs 안에 읽었으면 건너뜀
 */
export async function refreshCatalog({ maxAgeMs = 60000, force = false } = {}) {
  if (!force && Date.now() - catalogAt < maxAgeMs) return false;
  const [products, dictionary] = await table.readMany([SHEET.PRODUCTS, SHEET.DICTIONARY]);
  state.products = products;
  state.dictionary = dictionary;
  catalogAt = Date.now();
  invalidateIndex();
  notifyStateChange();
  return true;
}

/** 사전만 시트에서 새로 읽음 (저장 직전 확인용) */
async function freshDictionary() {
  state.dictionary = await table.read(SHEET.DICTIONARY);
  invalidateIndex();
  return state.dictionary;
}

/** 상품명 → 모델코드 연결을 사전에 추가 (이미 있으면 건너뜀) */
export async function addMappings(pairs, source = '직접등록') {
  // 저장 직전에 시트를 다시 읽어, 다른 사람이 그사이 같은 이름을 넣었으면 겹쳐 만들지 않음
  await freshDictionary();
  // 연결된 이름은 건너뛰고, 예전에 해제해 모델코드가 빈 줄이 있으면 새 줄을 만들지 않고 그 줄을 다시 채움
  const have = new Set(state.dictionary.filter((d) => d.modelCode).map((d) => normalizeName(d.rawName)));
  const unlinked = new Map(state.dictionary.filter((d) => !d.modelCode).map((d) => [normalizeName(d.rawName), d]));
  const now = nowString();
  const who = state.user?.email || '';
  const rows = []; const refill = [];
  pairs.forEach(({ rawName, modelCode }) => {
    const key = normalizeName(rawName);
    if (!key || !modelCode || have.has(key)) return;
    have.add(key);
    const old = unlinked.get(key);
    if (old) refill.push({ ...old, modelCode, source, createdAt: now, createdBy: who });
    else rows.push({ rawName: String(rawName).trim(), modelCode, source, createdAt: now, createdBy: who });
  });
  if (!rows.length && !refill.length) return 0;
  if (refill.length) await table.writeRows(SHEET.DICTIONARY, refill);
  const saved = rows.length ? await table.append(SHEET.DICTIONARY, rows) : [];
  const byRow = new Map(refill.map((r) => [r._row, r]));
  state.dictionary = [...state.dictionary.map((d) => byRow.get(d._row) || d), ...saved];
  invalidateIndex();
  notifyStateChange();
  await writeLog('제품사전', '제품사전', '', `${rows.length + refill.length}건 추가 (${source})`);
  return rows.length + refill.length;
}

/**
 * 사전 일괄 등록 미리보기. rows = 2차원 배열 (머리글 있으면 '상품명'·'모델코드' 열을 찾고, 없으면 1열 상품명·2열 모델코드)
 * 모델코드는 대소문자·하이픈을 무시하고 제품마스터의 모델코드로 맞춤
 */
export function bulkMappingPreview(rows) {
  const head = rows[0] || [];
  const iName = head.findIndex((h) => /상품명|원본/.test(h));
  const iCode = head.findIndex((h) => /모델/.test(h));
  const hasHeader = iName >= 0 && iCode >= 0;
  const body = hasHeader ? rows.slice(1) : rows;
  const codes = new Map();
  state.products.forEach((p) => { if (p.groupId) codes.set(compactCode(p.groupId), p.groupId); });
  state.dictionary.forEach((d) => { if (d.modelCode && !codes.has(compactCode(d.modelCode))) codes.set(compactCode(d.modelCode), d.modelCode); });
  const have = new Map(state.dictionary.filter((d) => d.modelCode).map((d) => [normalizeName(d.rawName), d.modelCode]));
  const seen = new Set();
  const out = { add: [], exists: [], conflict: [], unknown: [], invalid: [] };
  body.forEach((r, i) => {
    const rowNo = i + (hasHeader ? 2 : 1);
    const rawName = String(r[hasHeader ? iName : 0] ?? '').trim();
    const codeText = String(r[hasHeader ? iCode : 1] ?? '').trim();
    if (!rawName && !codeText) return;
    if (!rawName || !codeText) { out.invalid.push({ rowNo, rawName, codeText, msg: '상품명과 모델코드가 모두 있어야 합니다.' }); return; }
    const modelCode = codes.get(compactCode(codeText));
    const key = normalizeName(rawName);
    if (!modelCode) { out.unknown.push({ rowNo, rawName, codeText }); return; }
    if (seen.has(key)) { out.invalid.push({ rowNo, rawName, codeText, msg: '파일 안에 같은 상품명이 또 있습니다.' }); return; }
    seen.add(key);
    if (have.has(key)) {
      if (have.get(key) === modelCode) out.exists.push({ rowNo, rawName, modelCode });
      else out.conflict.push({ rowNo, rawName, modelCode, current: have.get(key) });
      return;
    }
    out.add.push({ rowNo, rawName, modelCode });
  });
  return out;
}

/**
 * 사전에 있는 상품명들을 다른 모델로 다시 연결 (newCode 가 비면 연결 해제).
 * 띄어쓰기·대소문자·전각 문자가 달라도 같은 이름으로 봄 (찾을 때와 같은 기준) — 글자가 조금 다른 사전 줄을
 * 못 고쳐 다음에도 옛 모델로 찾던 문제를 막음. 반환: 고친 줄 수
 */
export async function relinkNames(raws, newCode, source = '연결 수정') {
  const keys = new Set(raws.map(normalizeName).filter(Boolean));
  if (!keys.size) return 0;
  await freshDictionary();
  const olds = state.dictionary.filter((d) => d.modelCode && keys.has(normalizeName(d.rawName)) && d.modelCode !== newCode);
  if (!olds.length) return 0;
  const now = nowString();
  const rows = olds.map((d) => ({ ...d, modelCode: newCode || '', source: newCode ? `${source} (이전 ${d.modelCode} · ${now})` : `${d.source} (해제 ${now})` }));
  await table.writeRows(SHEET.DICTIONARY, rows);
  const byRow = new Map(rows.map((r) => [r._row, r]));
  state.dictionary = state.dictionary.map((d) => byRow.get(d._row) || d);
  invalidateIndex();
  notifyStateChange();
  await writeLog('제품사전', '제품사전', '', `${olds.length}건 ${newCode ? `${newCode}(으)로 다시 연결` : '연결 해제'} (${source}): ${olds.map((d) => `${d.rawName.slice(0, 30)} ${d.modelCode}`).join(', ').slice(0, 300)}`);
  return olds.length;
}

/**
 * 사람이 화면에서 고른 연결을 기억 (주문 파일·입고 파일·이동·새 제품 등록·하역일정):
 * 사전에 없는 이름은 추가하고, 다른 모델로 연결돼 있던 이름은 고른 모델로 바꿈
 * (예전에는 이미 있는 이름은 건너뛰어, 잘못 연결된 이름을 화면에서 고쳐도 다음에 또 옛 모델로 찾았음)
 * 반환: 추가 + 바꾼 줄 수
 */
export async function rememberChoices(pairs, source = '화면에서 선택') {
  const list = pairs.filter((x) => normalizeName(x.rawName) && x.modelCode);
  if (!list.length) return 0;
  await freshDictionary();
  const linked = new Map(state.dictionary.filter((d) => d.modelCode).map((d) => [normalizeName(d.rawName), d.modelCode]));
  const change = new Map(); // 새 모델 → 이름들
  list.forEach((x) => {
    const cur = linked.get(normalizeName(x.rawName));
    if (cur && cur !== x.modelCode) (change.get(x.modelCode) || change.set(x.modelCode, []).get(x.modelCode)).push(x.rawName);
  });
  let changed = 0;
  for (const [code, raws] of change) changed += await relinkNames(raws, code, source);
  const added = await addMappings(list.filter((x) => !linked.has(normalizeName(x.rawName))), source);
  return added + changed;
}

/**
 * 붙여 넣은 글 → [상품명, 모델코드] 줄들. 줄마다 따로 봄:
 * 탭이 있으면 탭으로 칸을 나누고(엑셀에서 복사), 없으면 마지막 쉼표, 그것도 없으면 마지막 띄어쓰기 뒤를 모델코드로
 * → 엑셀 줄과 손으로 쓴 "상품명, 모델코드" 줄을 섞어도 되고, 상품명 안의 쉼표도 그대로 둠
 */
export function parsePastedPairs(text) {
  const unq = (v) => String(v ?? '').trim().replace(/^"(.*)"$/s, '$1').replace(/""/g, '"').trim();
  return String(text ?? '').split(/\r?\n/).map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim()).map((l) => {
    if (l.includes('\t')) return l.split('\t').map(unq);
    const cut = l.includes(',') ? l.lastIndexOf(',') : l.trim().lastIndexOf(' ') + (l.length - l.trimStart().length);
    if (cut <= 0) return [unq(l), ''];
    const name = unq(l.slice(0, cut)); const code = unq(l.slice(cut + 1));
    // 띄어쓰기로만 나눈 줄은 마지막 낱말이 코드처럼 생겼을 때만 모델코드로 (한글 낱말이면 모델코드 없는 줄)
    if (!l.includes(',') && (/[가-힣]/.test(code) || !/[A-Za-z0-9]/.test(code))) return [unq(l), ''];
    return [name, code];
  });
}

/** 사전에서 한 모델의 상품명 목록 */
export const namesOfModel = (modelCode) => state.dictionary.filter((d) => d.modelCode === modelCode);

export async function removeMapping(entry) {
  // 사전 행은 삭제하지 않고 모델코드를 비워 무효 처리 (이력 보존)
  if (!entry?._row) throw new ApiError('not_found', '사전 줄을 찾을 수 없습니다. 새로고침 후 다시 시도해 주세요.');
  await table.writeRow(SHEET.DICTIONARY, entry._row, { ...entry, modelCode: '', source: `${entry.source} (해제 ${nowString()})` });
  state.dictionary = state.dictionary.map((d) => (d._row === entry._row ? { ...d, modelCode: '' } : d));
  invalidateIndex();
  notifyStateChange();
}

// ---------- 사전 파일 가져오기 (product_map.js) ----------

/** product_map.js 내용을 안전하게 해석 (코드를 실행하지 않고 JSON 부분만 읽음) */
export function parseDictionaryFile(text) {
  const map = readJsonValue(text, 'PRODUCT_NAME_MAP');
  if (map === undefined) throw new ApiError('format', 'PRODUCT_NAME_MAP 을 찾을 수 없습니다. product_map.js 파일이 맞는지 확인해 주세요.');
  if (map === null || typeof map !== 'object' || Array.isArray(map)) throw new ApiError('format', 'PRODUCT_NAME_MAP 형식을 읽을 수 없습니다.');
  const known = readJsonValue(text, 'KNOWN_MODEL_CODES');
  // 모델별 브랜드·구분 (새 형식). 없으면 상품명에서 추정
  const info = readJsonValue(text, 'PRODUCT_CODE_INFO');
  return { map, known: Array.isArray(known) ? known : [], info: info && typeof info === 'object' && !Array.isArray(info) ? info : {} };
}

/**
 * "NAME = { … };" 의 값을 코드 실행 없이 JSON 으로 읽음. 문자열 안의 괄호·따옴표·"};" 를 건너뛰며 짝을 맞춤
 * 없으면 undefined, 깨졌으면 null
 */
function readJsonValue(text, name) {
  const m = new RegExp(`${name}\\s*=\\s*`).exec(text);
  if (!m) return undefined;
  const start = m.index + m[0].length;
  const open = text[start];
  if (open !== '{' && open !== '[') return null;
  let depth = 0; let inStr = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inStr) { if (ch === '\\') i += 1; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '{' || ch === '[') depth += 1;
    else if (ch === '}' || ch === ']') { depth -= 1; if (!depth) { try { return JSON.parse(text.slice(start, i + 1)); } catch { return null; } } }
  }
  return null;
}

// PRODUCT_CODE_INFO 의 구분 → 악세사리 여부 (액세서리·부품, 소모품은 분류 '악세사리')
const ACC_TYPES = ['액세서리·부품', '소모품', '악세사리'];

/** 가져오기 미리보기: 새로 만들 제품과 사전 항목 수 */
export function previewImport({ map, known, info = {} }) {
  const byModel = new Map();
  Object.entries(map).forEach(([rawName, code]) => { if (code) (byModel.get(code) || byModel.set(code, []).get(code)).push(rawName); });
  known.forEach((code) => { if (!byModel.has(code)) byModel.set(code, [code]); });
  const existingModels = new Set(state.products.map((p) => p.groupId).filter(Boolean));
  const inferred = inferAll(byModel);
  const brandByName = new Map((state.codes.BRAND || []).map((b) => [b.name, b.code]));
  const newBrands = new Set();
  const newProducts = [...byModel.entries()].filter(([code]) => !existingModels.has(code))
    .map(([code, names]) => {
      const guess = inferred.get(code); const inf = info[code] || {};
      const brandName = String(inf.brand || '').trim();
      if (brandName && !brandByName.has(brandName)) newBrands.add(brandName);
      const acc = ACC_TYPES.includes(inf.type);
      return {
        modelCode: code, ...guess, sampleCount: names.length,
        brandCode: brandName ? (brandByName.get(brandName) || `NEW:${brandName}`) : guess.brandCode,
        categoryCode: acc ? 'CT98' : (inf.type === '본품' && guess.categoryCode === 'CT98' ? 'CT99' : guess.categoryCode),
        type: inf.type || '', fromInfo: !!info[code],
      };
    });
  // 사전에 이미 있는 이름: 같은 모델이면 "이미 있음", 다른 모델이면 "바뀐 연결" (편집기에서 고친 것일 수도, 옛 파일일 수도)
  const linked = new Map(state.dictionary.filter((d) => d.modelCode).map((d) => [normalizeName(d.rawName), d.modelCode]));
  const entries = Object.entries(map).filter(([raw, code]) => code && normalizeName(raw));
  const newEntries = entries.filter(([raw]) => !linked.has(normalizeName(raw)));
  const changed = entries.filter(([raw, code]) => linked.has(normalizeName(raw)) && linked.get(normalizeName(raw)) !== code)
    .map(([rawName, to]) => ({ rawName, from: linked.get(normalizeName(rawName)), to }));
  return { models: byModel.size, newProducts, newBrands: [...newBrands], newEntries: newEntries.length, existingEntries: entries.length - newEntries.length - changed.length, changed, map };
}

/** 미리보기 결과대로 제품과 사전을 등록. overwrite = 바뀐 연결도 파일대로 바꿈 */
export async function applyImport(preview, { overwrite = false } = {}) {
  let created = [];
  // 코드표에 없는 브랜드는 먼저 추가 (BR07, BR08 …)
  if (preview.newBrands?.length) {
    const added = await withLock('브랜드 추가', async () => {
      const codes = await table.read(SHEET.CODES);
      const brands = codes.filter((c) => c.group === 'BRAND');
      let max = brands.reduce((m, c) => Math.max(m, c.code === 'BR99' ? 0 : Number(String(c.code).replace('BR', '')) || 0), 0);
      const rows = preview.newBrands.filter((n) => !brands.some((b) => b.name === n)).map((name) => { max += 1; return { group: 'BRAND', code: `BR${String(max).padStart(2, '0')}`, name, sortOrder: max, active: 'Y' }; });
      if (rows.length) await table.append(SHEET.CODES, rows);
      return rows;
    });
    const { loadAll } = await import('./dbService.js');
    await loadAll();
    if (added.length) await writeLog('설정', '코드마스터', '', `제품사전에서 브랜드 ${added.length}개 추가: ${added.map((b) => b.name).join(', ')}`);
  }
  const brandCode = (c) => (String(c).startsWith('NEW:') ? (state.codes.BRAND || []).find((b) => b.name === c.slice(4))?.code || 'BR99' : c);
  if (preview.newProducts.length) {
    created = await withLock('제품사전 가져오기', async () => {
      const fresh = await table.read(SHEET.PRODUCTS);
      const existing = new Set(fresh.map((p) => p.groupId).filter(Boolean));
      const todo = preview.newProducts.filter((p) => !existing.has(p.modelCode));
      if (!todo.length) return [];
      const first = await reserveSequence('마지막제품번호', todo.length);
      const now = nowString();
      const who = state.user?.email || '';
      const rows = todo.map((p, i) => ({
        id: formatSeqId('P', first + i, 6), barcode: '', name: p.name, standardName: '', groupId: p.modelCode,
        brandCode: brandCode(p.brandCode), categoryCode: p.categoryCode, safetyStock: 0, baseSafetyStock: 0, active: 'Y',
        note: p.fromInfo ? `제품사전에서 자동 생성 (${p.type || '구분 없음'})` : '제품사전에서 자동 생성', createdAt: now, createdBy: who, updatedAt: now, updatedBy: who, version: 1,
        kind: p.categoryCode === 'CT98' ? '악세사리' : '본제품', parentModel: '',
      }));
      const saved = await table.append(SHEET.PRODUCTS, rows);
      state.products = [...fresh, ...saved];
      return saved;
    });
    await writeLog('제품', '제품마스터', '', `제품사전에서 제품 ${created.length}개 생성`);
  }
  const added = await addMappings(Object.entries(preview.map).map(([rawName, modelCode]) => ({ rawName, modelCode })), '사전 가져오기');
  const changed = overwrite && preview.changed?.length ? await rememberChoices(preview.changed.map((x) => ({ rawName: x.rawName, modelCode: x.to })), '사전 가져오기 (파일대로 변경)') : 0;
  invalidateIndex();
  notifyStateChange();
  return { createdProducts: created.length, addedEntries: added, changedEntries: changed };
}

/**
 * 지금 제품사전을 product_map.js 형식으로 (회사 "상품명 사전 편집기"에서 다시 쓸 수 있게)
 * PRODUCT_NAME_MAP: 원본상품명 → 모델코드 (해제한 것 제외)
 * KNOWN_MODEL_CODES: 제품마스터의 모든 모델코드
 * PRODUCT_CODE_INFO: 모델코드 → { brand, type(본품/액세서리·부품), group }
 */
export function exportProductMapJs({ codeName }) {
  const map = {};
  state.dictionary.filter((d) => d.modelCode).forEach((d) => { map[d.rawName] = d.modelCode; });
  const models = [...new Set([...state.products.map((p) => p.groupId).filter(Boolean), ...Object.values(map)])];
  const info = {};
  models.forEach((m) => {
    const p = state.products.find((x) => x.groupId === m);
    const brand = p ? codeName('BRAND', p.brandCode) : '';
    info[m] = { brand: brand === '기타' ? '' : brand, type: p ? (p.categoryCode === 'CT98' || p.kind === '악세사리' ? '액세서리·부품' : '본품') : '', group: '' };
  });
  return `const PRODUCT_NAME_MAP = ${JSON.stringify(map)};\nconst KNOWN_MODEL_CODES = ${JSON.stringify(models)};\nconst PRODUCT_CODE_INFO = ${JSON.stringify(info)};\n`;
}
