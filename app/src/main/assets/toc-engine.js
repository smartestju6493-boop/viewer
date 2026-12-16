/*
 * toc-engine.js — 소설 텍스트 화(챕터) 자동 구분 엔진
 *
 * 1) 네이티브(Kotlin/Python)가 CANDIDATE_PATTERN 으로 "후보 줄"을 넓게 모은다 → [{title, offset}]
 * 2) analyze() 가 후보를 형식(N화, N장, [N], N., Chapter N …)별로 나누고,
 *    번호가 1, 2, 3 … 으로 꾸준히 이어지는 가장 긴 흐름을 가진 형식을 '이 파일의 화 형식'으로 고른다.
 * 3) 같은 번호의 중복 제목·"N화 끝" 같은 끝 표시·본문 속 소제목 번호(1. 2. 3.)를 걸러내고,
 *    작가의 말/공지처럼 화마다 반복되는 꼬리말은 숨긴다.
 *
 * 브라우저(window.TocEngine)와 Node(require) 양쪽에서 쓸 수 있다.
 */
(function (root) {
  'use strict';

  // 네이티브 스캔용 넓은 후보 패턴 (Java / Python / JS 정규식 공통 문법, MULTILINE + 대소문자 무시)
  const CANDIDATE_PATTERN = String.raw`^(?:[\uFEFF \t\u3000]*[\[(<〈《【「『▶▷◆◇■□●○★☆◈#*=~─━_\-–—·]*[ \t\u3000]*(?:제[ \t]*)?(?:\d{1,5}|chapter|chap|ch\.|episode|ep|프롤로그|에필로그|외전|서장|종장|번외|후기|작가의[ \t]*말|작가[ \t]*후기|작가[ \t]*공지|공지|prologue|epilogue)|.{0,45}?[^0-9A-Za-z가-힣\r\n]\d{1,5}[ \t]*(?:화|話|장|章|편|권|부|회)(?![가-힣A-Za-z])|.{1,45}[(\[]\d{1,3}[)\]][ \t\r]*$)`;

  const LEAD_RE = /^[\s\u3000\uFEFF]*[\[(<〈《【「『▶▷◆◇■□●○★☆◈#*=~─━_\-–—·\s\u3000]*/;
  const UNIT_FAMILY = { '화': 'hwa', '話': 'hwa', '장': 'jang', '章': 'jang', '편': 'pyeon', '권': 'gwon', '부': 'bu', '회': 'hoe', '챕터': 'hwa' };
  const FAMILY_LABEL = {
    hwa: 'N화', jang: 'N장', pyeon: 'N편', gwon: 'N권', bu: 'N부', hoe: 'N회',
    ep: 'Chapter / EP N', bracket: '[N] 괄호 번호', hash: '#N', dot: 'N. 번호', bare: '숫자만', arc: '소제목(N)'
  };
  // 오탐이 많은 형식은 점수를 조금 깎는다
  const FAMILY_WEIGHT = { hwa: 1.0, jang: 1.0, pyeon: 1.0, gwon: 0.9, bu: 0.9, hoe: 0.95, ep: 1.0, bracket: 0.95, hash: 0.9, dot: 0.85, bare: 0.7, arc: 0.85 };
  // 상위 묶음(권/부/편/장)으로 함께 보여줄 수 있는 형식
  const GROUP_FAMILIES = ['gwon', 'bu', 'pyeon', 'jang'];
  const END_RE = /^[\s.\-:·]*[(\[]?\s*(끝|完|완|완결|종료|end|fin)\s*[)\]]?[\s.!]*$/i;

  /** 한 줄이 여러 형식에 해당할 수 있음 (예: "2. 태양처럼 살아왔다 (1)" → N. 이면서 소제목(N)) */
  function parseAll(rawTitle) {
    const out = [];
    const first = parseTitle(rawTitle);
    if (!first) return out;
    out.push(first);
    const t = String(rawTitle || '').replace(/\r/g, '').trim();
    // 소제목(N) 해석도 추가 ("서장(3)", "에필로그 (2)" 처럼 특수 구간이 여러 화로 나뉜 경우 포함)
    if (first.fam !== 'arc') {
      const m = t.match(/^(.{1,45}?)\s*[(\[](\d{1,3})[)\]]\s*$/);
      if (m && !/^\d+$/.test(m[1].trim())) {
        const arcName = m[1].replace(/[\s\u3000]+/g, '').replace(/^[^가-힣A-Za-z]+/, '').replace(/^\d+[.)]?/, '');
        if (arcName) out.push({ kind: 'num', fam: 'arc', num: parseInt(m[2], 10), arc: arcName, end: false });
      }
    }
    return out;
  }

  /** 후보 줄 하나를 해석: {kind:'num', fam, num, sub, end, rest} | {kind:'special', sub} | null */
  function parseTitle(rawTitle) {
    const t = String(rawTitle || '').replace(/\r/g, '').trim();
    if (!t) return null;
    const lead = (t.match(LEAD_RE) || [''])[0];
    const core = t.slice(lead.length);
    const hasBracket = /[\[(<〈《【「『▶▷◆◇■□●○★☆]/.test(lead);
    const hasHash = lead.includes('#');
    let m;

    // 특수 구간
    if ((m = core.match(/^(프롤로그|서장|prologue)/i))) return { kind: 'special', sub: 'prologue' };
    if ((m = core.match(/^(에필로그|종장|epilogue)/i))) return { kind: 'special', sub: 'epilogue' };
    if ((m = core.match(/^(외전|번외)\s*(\d{1,4})?/))) return { kind: 'special', sub: 'side', num: m[2] ? parseInt(m[2], 10) : null };
    if ((m = core.match(/^(작가의\s*말|작가\s*후기|후기|작가\s*공지|공지)/))) {
      return { kind: 'special', sub: /후기/.test(m[1]) ? 'afterword' : 'note' };
    }

    // Chapter / EP N
    if ((m = core.match(/^(?:chapter|chap\.?|ch\.|episode|ep\.?)\s*(\d{1,5})(?!\d)(.*)$/i))) {
      return { kind: 'num', fam: 'ep', num: parseInt(m[1], 10), rest: m[2], end: END_RE.test(m[2]) };
    }

    // (제) N (-M) 화/장/편/권/부/회
    if ((m = core.match(/^(?:제\s*)?(\d{1,5})(?:\s*[-~]\s*(\d{1,4}))?\s*(화|話|장|章|편|권|부|회|챕터)(.*)$/))) {
      const rest = m[4];
      // "3장의 종이", "2화살" 처럼 단위 뒤에 글자가 바로 붙으면 제목이 아님
      if (rest && /^[가-힣A-Za-z0-9]/.test(rest)) return null;
      return {
        kind: 'num', fam: UNIT_FAMILY[m[3]], num: parseInt(m[1], 10), sub: m[2] ? parseInt(m[2], 10) : null,
        rest, end: END_RE.test(rest)
      };
    }

    // 앞에 작품 제목 등이 붙은 'N화' (예: "작가무림 12화", "◈ 하북팽가 역대급 무공 천재 002화")
    if ((m = core.match(/^(.{1,45}?[^0-9A-Za-z가-힣])(?:제\s*)?(\d{1,5})(?:\s*[-~]\s*(\d{1,4}))?\s*(화|話|장|章|편|권|부|회)(.*)$/))) {
      const rest = m[5];
      if (!(rest && /^[가-힣A-Za-z0-9]/.test(rest))) {
        return {
          kind: 'num', fam: UNIT_FAMILY[m[4]], num: parseInt(m[2], 10), sub: m[3] ? parseInt(m[3], 10) : null,
          rest, end: END_RE.test(rest), prefix: m[1].replace(/\s+/g, ' ').trim()
        };
      }
    }

    // 소제목(N): "억울한 마법사(1)", "망나니가 만든 촉매 (2)"
    if (!/^\d/.test(core) && (m = t.match(/^(.{1,45}?)\s*[(\[](\d{1,3})[)\]]\s*$/)) && !/^\d+$/.test(m[1].trim())) {
      const arcName = m[1].replace(/[\s\u3000]+/g, '').replace(/^[^0-9A-Za-z가-힣]+/, '');
      if (arcName && !/\d{1,5}\s*(화|장)/.test(m[1])) return { kind: 'num', fam: 'arc', num: parseInt(m[2], 10), arc: arcName, end: false };
    }

    // 숫자로 시작: N. / N) / [N] / #N / 숫자만
    if ((m = core.match(/^(\d{1,5})(?:\s*[-~]\s*(\d{1,4}))?(\s*[.)]|\s*[\]>〉》】」』◀◁)])?(.*)$/))) {
      const num = parseInt(m[1], 10);
      const punct = (m[3] || '').trim();
      const rest = m[4] || '';
      const sub = m[2] ? parseInt(m[2], 10) : null;
      if (punct === '.' || punct === ')') {
        if (hasBracket && punct === ')') return { kind: 'num', fam: 'bracket', num, sub, rest, end: END_RE.test(rest) };
        if (/^\d/.test(rest)) return null; // 1.5 같은 소수
        if (rest && !/^\s/.test(rest)) return null;
        return { kind: 'num', fam: hasHash ? 'hash' : 'dot', num, sub, rest, end: END_RE.test(rest) };
      }
      if (punct) return { kind: 'num', fam: 'bracket', num, sub, rest, end: END_RE.test(rest) };
      // 단위 없는 숫자: 뒤가 비었거나 공백/구분자로 이어질 때만
      if (rest && !/^[\s\-:·]/.test(rest)) return null;
      if (hasHash) return { kind: 'num', fam: 'hash', num, sub, rest, end: END_RE.test(rest) };
      if (hasBracket) return { kind: 'num', fam: 'bracket', num, sub, rest, end: END_RE.test(rest) };
      // "12 제목" 류는 숫자 뒤 제목이 짧을 때만 (본문 문장 오탐 방지)
      if (rest.trim().length > 30) return null;
      return { kind: 'num', fam: 'bare', num, sub, rest, end: END_RE.test(rest) };
    }
    return null;
  }

  /**
   * 번호가 꾸준히 늘어나는 가장 긴 흐름 (한 번에 1~maxStep 증가 허용).
   * 같은 번호가 여러 번 나오면 가장 먼저 나온 것을 남긴다(중복 제목 제거).
   * items: offset 순 [{num, offset, ...}] → 선택된 항목 배열
   */
  function longestChain(items, maxStep) {
    const best = new Map(); // num → {len, idx}
    const len = new Array(items.length).fill(0);
    const parent = new Array(items.length).fill(-1);
    let bestEnd = -1;
    for (let i = 0; i < items.length; i++) {
      const n = items[i].num;
      let l = 1;
      let p = -1;
      for (let s = 1; s <= maxStep; s++) {
        const b = best.get(n - s);
        if (b && b.len + 1 > l) {
          l = b.len + 1;
          p = b.idx;
        }
      }
      len[i] = l;
      parent[i] = p;
      const cur = best.get(n);
      if (!cur || l > cur.len) best.set(n, { len: l, idx: i }); // 동점이면 먼저 나온 것 유지
      if (bestEnd < 0 || l > len[bestEnd]) bestEnd = i;
    }
    const chain = [];
    for (let i = bestEnd; i >= 0; i = parent[i]) chain.push(items[i]);
    return chain.reverse();
  }

  /** 목차에 보일 제목: 앞쪽 장식 기호와 번호 뒤 닫는 화살표만 정리 */
  function tidyTitle(title) {
    let t = String(title || '').replace(/^[\s\u3000\uFEFF▶▷◆◇■□●○★☆◈#*=~─━_\-–—·]+/, '');
    t = t.replace(/^((?:제\s*)?\d{1,5}\s*(?:화|話|장|章|편|회))\s*[◀◁◆◇■□●○★☆◈]+\s*/, '$1 ');
    t = t.trim();
    return t || String(title || '').trim();
  }

  /** 소제목(N) 형식: 소제목마다 1(또는 0)부터 이어지는 번호 묶음만 모은다. 소제목 3종 이상일 때만 유효 */
  function arcChain(items) {
    const groups = new Map();
    items.forEach((p) => {
      if (!groups.has(p.arc)) groups.set(p.arc, []);
      groups.get(p.arc).push(p);
    });
    let out = [];
    let arcs = 0;
    groups.forEach((list) => {
      const chain = longestChain(list, 2);
      if (chain.length && chain[0].num <= 2) {
        out = out.concat(chain);
        arcs++;
      }
    });
    if (arcs < 3) return [];
    return out.sort((a, b) => a.offset - b.offset);
  }

  function familyScore(chain, fileSize, fam) {
    if (chain.length === 0) return 0;
    const first = chain[0].offset;
    const last = chain[chain.length - 1].offset;
    const span = fileSize > 0 ? Math.min(1, (last - first) / fileSize) : 1;
    // 화 간격이 너무 들쭉날쭉하면 감점 (본문 속 목록 번호 등)
    let regular = 1;
    if (chain.length >= 4) {
      const gaps = [];
      for (let i = 1; i < chain.length; i++) gaps.push(chain[i].offset - chain[i - 1].offset);
      gaps.sort((a, b) => a - b);
      const med = gaps[gaps.length >> 1] || 1;
      const tiny = gaps.filter(g => g < med * 0.05).length / gaps.length;
      regular = 1 - Math.min(0.6, tiny);
    }
    return chain.length * (0.4 + 0.6 * Math.min(1, span / 0.7)) * regular * (FAMILY_WEIGHT[fam] || 0.8);
  }

  function cleanTitle(raw) {
    return String(raw || '').replace(/\r/g, '').replace(/^\uFEFF/, '').trim();
  }

  /**
   * candidates: [{title, offset}] (offset 오름차순이 아니어도 됨)
   * opts: { fileSize, preferFamily, showNotes }
   * 반환: { entries:[{title, offset, level, kind}], family, families:[{id,label,count}], stats }
   */
  function analyze(candidates, opts) {
    opts = opts || {};
    const fileSize = opts.fileSize || 0;
    const parsed = [];
    (candidates || []).forEach((c) => {
      const title = cleanTitle(c.title);
      if (!title || title.length > 60) return;
      parseAll(title).forEach(p => parsed.push(Object.assign({ title, offset: c.offset }, p)));
    });
    parsed.sort((a, b) => a.offset - b.offset);

    // 형식별로 흐름 찾기
    const byFam = {};
    parsed.forEach((p) => {
      if (p.kind !== 'num' || p.end) return;
      (byFam[p.fam] = byFam[p.fam] || []).push(p);
    });
    const fams = Object.keys(byFam).map((fam) => {
      const chain = fam === 'arc' ? arcChain(byFam[fam]) : longestChain(byFam[fam], 3);
      return { id: fam, label: FAMILY_LABEL[fam] || fam, chain, count: chain.length, score: familyScore(chain, fileSize, fam) };
    }).filter(f => f.count >= 2).sort((a, b) => b.score - a.score);

    let main = null;
    if (opts.preferFamily) main = fams.find(f => f.id === opts.preferFamily) || null;
    if (!main && fams.length && fams[0].count >= 3) main = fams[0];

    const entries = [];
    const stats = { duplicates: 0, endMarkers: 0, notesHidden: 0, noise: 0 };

    if (main) {
      const mainFirst = main.chain[0].offset;
      const mainLast = main.chain[main.chain.length - 1].offset;
      const prefixCount = {};
      main.chain.forEach((p) => { if (p.prefix) prefixCount[p.prefix] = (prefixCount[p.prefix] || 0) + 1; });
      const arcItems = parsed.filter(p => p.fam === 'arc');
      let ai = 0;
      main.chain.forEach((p, idx) => {
        let title = p.title;
        // 대부분의 제목에 같은 작품 제목이 붙어 있으면 떼고 'N화 …'로 표시
        if (p.prefix && prefixCount[p.prefix] >= 3 && !/\d/.test(p.prefix)) {
          title = title.slice(title.indexOf(p.prefix) + p.prefix.length).trim();
        }
        // 제목이 번호뿐이면 바로 아래(600바이트 안, 다음 화 전) 소제목을 붙임
        if (/^[^가-힣A-Za-z]*(제\s*)?\d+\s*(화|話|장|章|편|권|부|회)?[^가-힣A-Za-z]*$/.test(title)) {
          const next = main.chain[idx + 1];
          while (ai < arcItems.length && arcItems[ai].offset <= p.offset) ai++;
          const sub = arcItems[ai];
          if (sub && sub.offset - p.offset <= 600 && (!next || sub.offset < next.offset)) title = `${title} · ${sub.title}`;
        }
        entries.push({ title: tidyTitle(title), offset: p.offset, level: 1, kind: 'chapter', num: p.num });
      });
      // 중복 제목: 같은 화 번호가 그 화 안에서 다시 나온 줄 ("12화 제목" 다음 줄의 "12화. 제목" 등)
      {
        const inChain = new Set(main.chain);
        let ci = 0;
        byFam[main.id].forEach((p) => {
          if (inChain.has(p)) return;
          while (ci + 1 < main.chain.length && main.chain[ci + 1].offset <= p.offset) ci++;
          const c = main.chain[ci];
          if (c && c.offset <= p.offset && c.num === p.num) stats.duplicates++;
        });
      }
      stats.endMarkers = parsed.filter(p => p.kind === 'num' && p.fam === main.id && p.end).length;

      // 주 형식이 크게 비워 둔 구간(중간에 제목 형식이 바뀐 파일)을 다른 강한 형식으로 보충
      const chapterOffsets = () => entries.filter(e => e.kind === 'chapter').map(e => e.offset).sort((a, b) => a - b);
      let offs = chapterOffsets();
      const gapsOf = (list) => {
        const g = [];
        for (let i = 1; i < list.length; i++) g.push(list[i] - list[i - 1]);
        return g.sort((a, b) => a - b);
      };
      const medGap = (() => { const g = gapsOf(offs); return g.length ? g[g.length >> 1] : 0; })();
      if (medGap > 0) {
        fams.forEach((f) => {
          if (f === main || f.count < 10 || GROUP_FAMILIES.includes(f.id) || f.id === 'bare' || f.id === 'hoe') return;
          const bounds = [0].concat(offs, [fileSize || Infinity]);
          const add = [];
          f.chain.forEach((p) => {
            // p 가 들어갈 자리의 앞뒤 주 형식 항목
            let lo = 0;
            let hi = bounds.length - 1;
            while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (bounds[mid] <= p.offset) lo = mid; else hi = mid; }
            const before = bounds[lo];
            const after = bounds[hi];
            const gap = after - before;
            if (gap > medGap * 1.8 && p.offset - before > medGap * 0.4 && after - p.offset > medGap * 0.4) add.push(p);
          });
          if (add.length >= 3) {
            add.forEach(p => entries.push({ title: p.title, offset: p.offset, level: 1, kind: 'chapter', num: p.num, filled: f.id }));
            stats.filled = (stats.filled || 0) + add.length;
            offs = chapterOffsets();
          }
        });
      }

      // 상위 묶음 (예: 1권 / 2부) — 본 형식보다 적고 2개 이상 이어질 때
      fams.forEach((f) => {
        if (f === main || !GROUP_FAMILIES.includes(f.id)) return;
        if (main.id !== 'hwa' && main.id !== 'ep' && main.id !== 'hoe' && f.id === 'jang') return;
        if (f.count >= 2 && f.count * 2 <= main.count) {
          f.chain.forEach(p => entries.push({ title: p.title, offset: p.offset, level: 0, kind: 'group', num: p.num }));
        }
      });

      // 특수 구간
      const specials = parsed.filter(p => p.kind === 'special');
      const countBy = {};
      specials.forEach((p) => { countBy[p.sub] = (countBy[p.sub] || 0) + 1; });
      specials.forEach((p) => {
        const before = p.offset < mainFirst;
        const after = p.offset > mainLast;
        let keep = false;
        if (p.sub === 'prologue') keep = before || countBy.prologue <= 2;
        else if (p.sub === 'epilogue') keep = after || countBy.epilogue <= 2;
        else if (p.sub === 'side') keep = after || countBy.side <= 3;
        else if (p.sub === 'afterword') keep = after || countBy.afterword <= 1;
        else if (p.sub === 'note') keep = opts.showNotes || (after && countBy.note <= 2);
        if (!keep && opts.showNotes && (p.sub === 'note' || p.sub === 'afterword')) keep = true;
        if (keep) entries.push({ title: tidyTitle(p.title), offset: p.offset, level: p.sub === 'note' ? 2 : 1, kind: p.sub });
        else if (p.sub === 'note' || p.sub === 'afterword') stats.notesHidden++;
      });
      stats.noise = parsed.length - entries.length - stats.duplicates - stats.endMarkers - stats.notesHidden;
    } else {
      // 이어지는 번호가 없는 파일: 단위가 분명한 제목 + 특수 구간만
      parsed.forEach((p) => {
        if (p.kind === 'special') {
          if (p.sub === 'note' && !opts.showNotes) { stats.notesHidden++; return; }
          entries.push({ title: p.title, offset: p.offset, level: 1, kind: p.sub });
        } else if (!p.end && ['hwa', 'jang', 'pyeon', 'gwon', 'bu', 'hoe', 'ep'].includes(p.fam)) {
          entries.push({ title: p.title, offset: p.offset, level: 1, kind: 'chapter', num: p.num });
        }
      });
    }

    entries.sort((a, b) => a.offset - b.offset || a.level - b.level);
    // 같은 위치·바로 이웃한 동일 제목 정리
    const out = [];
    entries.forEach((e) => {
      const prev = out[out.length - 1];
      if (prev && (prev.offset === e.offset || (prev.title === e.title && e.offset - prev.offset < 2000))) return;
      out.push(e);
    });

    return {
      entries: out,
      family: main ? main.id : null,
      families: fams.filter(f => f.count >= 3).slice(0, 6).map(f => ({ id: f.id, label: f.label, count: f.count })),
      stats
    };
  }

  /** 시리즈 이름 추정: "화산귀환 1-500.txt" / "화산귀환 501-1000.txt" → "화산귀환" */
  function seriesKey(fileName) {
    let s = String(fileName || '').replace(/\.(txt|epub|zip)$/i, '');
    s = s.replace(/@\S+$/, '');
    s = s.replace(/[\[(【][^\])】]*[\])】]/g, ' ');
    s = s.replace(/\d+\s*[-~]\s*\d+\s*(화|권|부)?/g, ' ').replace(/\d+\s*(화|권|부)?/g, ' ');
    s = s.replace(/(^|[^가-힣])(완결|본편|외전|후기|完|완)(?=[^가-힣]|$)/g, '$1 ');
    s = s.replace(/[^가-힣A-Za-z]+/g, ' ').trim().replace(/\s+/g, ' ');
    return s.toLowerCase();
  }

  const api = { CANDIDATE_PATTERN, parseTitle, parseAll, analyze, seriesKey, longestChain, FAMILY_LABEL };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TocEngine = api;
})(typeof window !== 'undefined' ? window : this);
