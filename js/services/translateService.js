// 한국어 → 영어 번역 (반품 불량 사유 → 검수 라벨용)
//  1순위: Google Gemini API (무료 등급, 시스템 설정에 키 입력)
//  2순위: 구글 시트 GOOGLETRANSLATE 함수 (SYS_번역 시트에 잠깐 넣고 결과만 읽은 뒤 지움)
// 번역에는 상세사유 글만 보냅니다 (고객 이름·연락처는 보내지 않음).
import { SHEET } from '../core/schema.js';
import { state } from '../core/state.js';
import { table, sheetsApi } from './api.js';
import { getSetting } from './dbService.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/models';
// 모델 이름은 구글이 자주 바꾸므로, 설정한 모델이 없으면 차례로 시도
const FALLBACK_MODELS = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-flash-latest', 'gemini-1.5-flash'];
export const lastTranslate = { engine: '', error: '' };

function prompt(text) {
  return `Translate the following Korean text into concise, natural English for a warehouse inspection label.
Context: it is a customer's return/defect reason for power tools, pressure washers, generators or cleaning equipment.
Rules: output ONLY the English translation (no quotes, no notes, no Korean). Keep model codes, numbers and units as they are.

Korean: ${text}`;
}

const BLOCKED = '이 화면에서는 Gemini에 연결할 수 없어요 (온라인 데모 미리보기는 외부 서비스 호출이 막혀 있음). PC에서 demo.html을 열거나 실제 프로그램에서 시험해 주세요.';

/** 한 모델로 번역 시도 → { text } | { status, message, google } */
async function tryModel(model, text, key) {
  let res;
  try {
    res = await fetch(`${GEMINI}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt(text) }] }], generationConfig: { temperature: 0.2, maxOutputTokens: 400 } }),
    });
  } catch (e) { return { status: 0, message: e.message, google: false }; }
  const data = await res.json().catch(() => null);
  if (!res.ok) return { status: res.status, message: data?.error?.message || '', google: !!data?.error }; // google: 구글이 보낸 오류인지
  const out = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim().replace(/^["'“]|["'”]$/g, '');
  return out ? { text: out } : { status: 200, message: '빈 응답', google: true };
}

/** 구글에 지금 쓸 수 있는 모델 목록을 물어 flash 모델 고르기 (모델 이름이 바뀌어도 따라가도록) */
async function discoverModels(key) {
  try {
    const res = await fetch(`${GEMINI}?key=${encodeURIComponent(key)}&pageSize=100`);
    const data = await res.json().catch(() => null);
    if (!res.ok || !Array.isArray(data?.models)) return { blocked: !data?.error, models: [] };
    const names = data.models.filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => String(m.name).replace(/^models\//, ''));
    const flash = names.filter((n) => /flash/.test(n) && !/(image|tts|audio|live|thinking|exp)/.test(n));
    return { blocked: false, models: flash.length ? flash : names };
  } catch { return { blocked: true, models: [] }; }
}

async function viaGemini(text, key) {
  const preferred = getSetting('Gemini 모델') || FALLBACK_MODELS[0];
  const tried = []; let anyGoogle = false;
  for (const model of [preferred, ...FALLBACK_MODELS.filter((m) => m !== preferred)].slice(0, 3)) {
    const r = await tryModel(model, text, key);
    if (r.text) return { text: r.text, engine: `Gemini (${model})` };
    tried.push(`${model}: ${r.status || '연결 실패'} ${r.message}`.trim());
    anyGoogle ||= r.google;
    if (r.google && [400, 401, 403, 429].includes(r.status)) throw new Error(`구글 오류 ${r.status}: ${r.message}`); // 키·권한·한도 문제는 다른 모델도 같음
    if (r.status !== 404) break;
  }
  // 모델 이름이 모두 없다고 나오면 구글에 쓸 수 있는 모델을 물어봄
  const found = await discoverModels(key);
  if (found.blocked && !anyGoogle) throw new Error(BLOCKED);
  for (const model of found.models.slice(0, 3)) {
    const r = await tryModel(model, text, key);
    if (r.text) return { text: r.text, engine: `Gemini (${model}, 자동 선택)` };
    tried.push(`${model}: ${r.status} ${r.message}`.trim());
  }
  throw new Error(found.models.length ? `번역 실패 — ${tried.join(' / ')}` : `쓸 수 있는 Gemini 모델을 찾지 못했어요 — ${tried.join(' / ')}`);
}

async function viaSheets(text) {
  if (state.demo || !state.sheetTitles.includes(SHEET.TRANSLATE)) return '';
  const notReady = (v) => v === '' || v == null || /^(Loading|로드 중|#N\/A|#ERROR)/i.test(String(v));
  const row = 2 + Math.floor(Math.random() * 500);
  const range = `${table.quote(SHEET.TRANSLATE)}!A${row}`;
  try {
    const res = await sheetsApi.updateFormula(range, [[`=GOOGLETRANSLATE("${text.replace(/"/g, '""').slice(0, 1000)}","ko","en")`]]);
    let v = res?.updatedData?.values?.[0]?.[0];
    for (let i = 0; i < 6 && notReady(v); i += 1) { await wait(700); v = (await sheetsApi.batchGet([range]))?.[0]?.[0]?.[0]; }
    return notReady(v) ? '' : String(v);
  } catch { return ''; } finally { sheetsApi.update(range, [['']]).catch(() => {}); }
}

/** 자세한 결과 { text, engine, error } (설정 화면의 번역 시험용) */
export async function translateDetailed(text) {
  const t = String(text || '').trim();
  if (!t) return { text: '', engine: '', error: '' };
  const key = getSetting('Gemini API 키');
  let error = '';
  if (key) {
    try { const r = await viaGemini(t, key); Object.assign(lastTranslate, { engine: r.engine, error: '' }); return { ...r, error: '' }; } catch (e) { error = e.message; }
  }
  const s = await viaSheets(t);
  if (s) { Object.assign(lastTranslate, { engine: '구글 시트 번역', error }); return { text: s, engine: '구글 시트 번역', error }; }
  if (state.demo) return { text: `(Demo) ${t}`, engine: '데모 (번역 안 됨)', error: error || (key ? '' : 'Gemini API 키 없음') };
  Object.assign(lastTranslate, { engine: '', error: error || '번역 실패' });
  return { text: '', engine: '', error: error || '번역 실패' };
}

/** 번역 결과 글 (실패하면 빈 글: 저장은 막지 않음) */
export async function translateKoToEn(text) { return (await translateDetailed(text)).text; }
