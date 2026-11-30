// 마켓 상품명 여러 개를 보고 모델의 브랜드·분류·대표 제품명을 추정합니다.
// 제품사전을 가져올 때 새 제품을 만들기 위한 초안이며, 등록 후 제품관리에서 고칠 수 있습니다.

const BRAND_WORDS = [
  ['BR03', /프로펠/], ['BR04', /다보/], ['BR01', /레인트/], ['BR05', /레칸/], ['BR06', /셰파흐/], ['BR02', /카처/],
];
export const BRAND_LABEL = { BR01: '레인트', BR02: '카처', BR03: '프로펠', BR04: '다보', BR05: '레칸', BR06: '셰파흐', BR99: '' };

// 위에서부터 먼저 맞는 분류를 사용 (예: '낙엽청소기'는 청소기보다 블로워가 먼저)
const CATEGORY_RULES = [
  ['CT98', /에어리스 팁|엔진오일|흡입호스|먼지봉투|스크러버|연장대|에어리스 오일|WTIP/],
  ['CT02', /블로워|브로워|송풍기/],
  ['CT15', /함마|해머드릴|굴착기|굴삭기|콤팩터|콤팩타|람마|믹서기|절단기|항타기|압착기|파이프머신/],
  ['CT16', /살포기|분무기/],
  ['CT01', /고압세척기|고압 세척기/],
  ['CT05', /발전기/],
  ['CT06', /콤프레샤|콤프레셔/],
  ['CT07', /도장기|도색기|뿜칠|방수기계|인젝션/],
  ['CT08', /예초기|잔디깎|잔디깍|제초기/],
  ['CT09', /관리기|경작기/],
  ['CT10', /제설기|제설장비/],
  ['CT11', /파쇄기|분쇄기/],
  ['CT12', /파레트|파렛트|대차|전동카트|전동수레|손수레|테이블리프트/],
  ['CT13', /윈치/],
  ['CT14', /열풍기/],
  ['CT03', /양수기|배수펌프/],
  ['CT17', /체인톱|엔진톱|전기톱|고지가위|고지톱/],
  ['CT04', /청소기/],
];

// 하이픈만 없애고 공백은 하나로 유지 (공백도 단어 경계로 써야 'PMW230 2홀'이 'PMW2302'가 되지 않음)
const compact = (s) => String(s).normalize('NFKC').toUpperCase().replace(/_/g, ' ').replace(/-/g, '').replace(/\s+/g, ' ').trim();

const CATEGORY_NAME = {
  CT01: '고압세척기', CT02: '블로워', CT03: '양수기', CT04: '청소기', CT05: '발전기', CT06: '콤프레샤', CT07: '도장기',
  CT08: '예초기', CT09: '관리기', CT10: '제설기', CT11: '나무파쇄기', CT12: '운반장비', CT13: '윈치', CT14: '열풍기',
  CT15: '건설장비', CT16: '살포기', CT17: '톱', CT98: '악세사리', CT99: '',
};

function cleanTitle(raw) {
  return String(raw).normalize('NFKC')
    .replace(/\*분리배송/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\([^()]*=.*$/, '')        // 옵션 괄호(…=…)부터 끝까지
    .replace(/\([^)]*\)?$/g, '')        // 끝의 남은 괄호
    .replace(/\s+/g, ' ')
    .trim();
}

/** 상품명 안에 모델코드가 앞뒤 경계를 지켜 들어 있는지 (PMW230 이 PMW230S 에 걸리지 않게) */
function hasCode(title, code) {
  // 코드가 비어 있으면 찾을 것이 없음 (빈 글자를 찾으면 같은 자리를 끝없이 돌던 문제)
  if (!code) return false;
  const t = compact(title);
  const alnum = (ch) => ch && /[A-Z0-9]/.test(ch);
  for (let from = 0; from <= t.length;) {
    const i = t.indexOf(code, from);
    if (i < 0) return false;
    if (!alnum(t[i - 1]) && !alnum(t[i + code.length])) return true;
    from = i + 1;
  }
  return false;
}

export function inferProduct(modelCode, rawNames) {
  const all = rawNames.join(' ');
  // 브랜드: 가장 많이 언급된 브랜드
  let brandCode = 'BR99';
  let best = 0;
  BRAND_WORDS.forEach(([code, re]) => {
    const n = rawNames.filter((r) => re.test(r)).length;
    if (n > best) { best = n; brandCode = code; }
  });
  const categoryCode = (CATEGORY_RULES.find(([, re]) => re.test(all)) || ['CT99'])[0];

  // 대표 이름: 모델코드와 브랜드가 함께 들어 있는 가장 짧은 상품명(옵션 제거) → 없으면 모델코드 포함 상품명
  const code = compact(modelCode.replace(/\(.*\)$/, ''));
  const titles = [...new Set(rawNames.map(cleanTitle))].filter((t) => t.length > 3 && t.length <= 60);
  const withCode = titles.filter((t) => hasCode(t, code) && compact(t) !== code);
  const brandName = BRAND_LABEL[brandCode];
  const pick = (list) => list.sort((a, b) => a.length - b.length)[0];
  let name = pick(withCode.filter((t) => brandName && t.includes(brandName))) || pick(withCode)
    || [brandName, CATEGORY_NAME[categoryCode], modelCode.replace(/\(.*\)$/, '')].filter(Boolean).join(' ');
  if (brandName && !name.includes(brandName)) name = `${brandName} ${name}`;
  // 조립 여부 같은 변형은 모델코드 괄호를 이름에 붙임
  const variant = modelCode.match(/\(([^)]*)\)$/);
  if (variant && !name.includes(variant[1])) name = `${name} (${variant[1]})`;
  return { brandCode, categoryCode, name: name.slice(0, 100) };
}

/** 여러 모델을 한꺼번에 추정. 브랜드를 못 찾은 모델은 같은 영문 접두어(RGP 등) 모델의 브랜드를 따름 */
export function inferAll(byModel) {
  const result = new Map([...byModel.entries()].map(([code, names]) => [code, inferProduct(code, names)]));
  const family = (code) => (String(code).normalize('NFKC').toUpperCase().match(/^[A-Z]+/) || [''])[0];
  result.forEach((r, code) => {
    if (r.brandCode !== 'BR99' || !family(code)) return;
    const votes = {};
    result.forEach((o, other) => { if (other !== code && family(other) === family(code) && o.brandCode !== 'BR99') votes[o.brandCode] = (votes[o.brandCode] || 0) + 1; });
    const best = Object.entries(votes).sort((a, b) => b[1] - a[1])[0];
    if (best) {
      r.brandCode = best[0];
      const brandName = BRAND_LABEL[best[0]];
      if (!r.name.includes(brandName)) r.name = `${brandName} ${r.name}`.slice(0, 100);
    }
  });
  return result;
}
