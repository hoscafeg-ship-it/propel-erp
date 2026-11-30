// 붙여넣은 글을 품목 줄로 해석합니다.
//   "rh-0810 10개", "RPS-390P	3", "상품명, 2", "상품명	2	주문번호"
//   경로 줄: "석적>남도", "석적 → 남도", "석적->남도"
const QTY_TAIL = /\s+(\d{1,5})\s*(개|ea|EA|대|세트|set|SET|박스)?\s*$/;

/** 한 줄 → { text, qty, extra[] }. 수량이 없으면 1 */
export function parseItemLine(line) {
  const raw = String(line ?? '').trim();
  if (!raw) return null;
  const tabs = raw.split('\t').map((x) => x.trim());
  if (tabs.length >= 2 && /^\d+\s*(개|ea|EA)?$/.test(tabs[1])) return { text: tabs[0], qty: Number(tabs[1].replace(/\D/g, '')), extra: tabs.slice(2) };
  const comma = raw.match(/^(.*?),\s*(\d+)\s*(?:개)?\s*(?:,\s*(.+))?$/);
  if (comma) return { text: comma[1].trim(), qty: Number(comma[2]), extra: comma[3] ? [comma[3].trim()] : [] };
  const tail = raw.match(QTY_TAIL);
  if (tail) return { text: raw.slice(0, tail.index).trim(), qty: Number(tail[1]), extra: [] };
  return { text: raw, qty: 1, extra: [] };
}

/** 경로 줄이면 { from, to } (창고 이름 그대로), 아니면 null */
export function parseRouteLine(line) {
  const m = String(line ?? '').trim().match(/^([^>→\-=\s][^>→]*?)\s*(?:>|→|->|=>)\s*(.+)$/);
  return m ? { from: m[1].trim(), to: m[2].trim() } : null;
}
