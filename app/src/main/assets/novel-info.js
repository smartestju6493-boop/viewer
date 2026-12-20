/**
 * 연재처 정보 (novel-info.js)
 *
 * 파일 이름에서 작품 제목·작가를 뽑아 웹 검색으로 연재처(네이버 시리즈, 카카오페이지, 리디,
 * 문피아, 노벨피아, 조아라 등) 작품 페이지를 찾고, 그 페이지를 직접 열어
 * 평점·댓글·조회수·관심(추천)·화수·완결 여부를 읽어 온다.
 *
 * - 검색: Ollama 웹 검색 API / Groq Compound / Claude API(web_search) 중 하나
 * - 숫자 읽기: 페이지 안 JSON·메타 태그·본문 글자에서 먼저 찾고, 모자라면 AI에게 정리를 맡김
 * - 연결한 주소는 저장해 두고 다시 검색하지 않음 (검색 비용은 작품 수만큼만)
 * - 네트워크 요청은 안드로이드(AndroidBridge.httpRequest) / PC(pywebview http_request)
 *   네이티브 쪽에서 보낸다. 웹뷰의 fetch로는 다른 사이트 페이지를 읽을 수 없기 때문.
 *
 * app.js 의 전역(state, showToast, persistSettingsQuiet, escapeHTML, fxExt …)을 사용하므로
 * index.html 에서 app.js 다음에 불러온다.
 */

/* ---------------- 플랫폼 ---------------- */

const NI_PLATFORMS = [
  { id: 'series', name: '네이버 시리즈', short: '시리즈', domain: 'series.naver.com',
    re: /^https?:\/\/(?:m\.)?series\.naver\.com\/novel\/detail\.series\?(?:[^#]*&)?productNo=(\d+)/i,
    canon: m => `https://series.naver.com/novel/detail.series?productNo=${m[1]}` },
  { id: 'naverweb', name: '네이버 웹소설', short: '네이버웹소설', domain: 'novel.naver.com',
    re: /^https?:\/\/(?:m\.)?novel\.naver\.com\/(webnovel|best|challenge)\/list\?(?:[^#]*&)?novelId=(\d+)/i,
    canon: m => `https://novel.naver.com/${m[1].toLowerCase()}/list?novelId=${m[2]}` },
  { id: 'kakao', name: '카카오페이지', short: '카카오', domain: 'page.kakao.com',
    re: /^https?:\/\/page\.kakao\.com\/content\/(\d+)/i,
    canon: m => `https://page.kakao.com/content/${m[1]}` },
  { id: 'ridi', name: '리디', short: '리디', domain: 'ridibooks.com',
    re: /^https?:\/\/(?:www\.)?ridibooks\.com\/books\/(\d+)/i,
    canon: m => `https://ridibooks.com/books/${m[1]}` },
  { id: 'munpia', name: '문피아', short: '문피아', domain: 'munpia.com',
    re: /^https?:\/\/(?:(?:m\.)?novel\.munpia\.com\/(\d+)|(?:www\.|m\.)?munpia\.com\/novel\/detail\/(\d+))/i,
    canon: m => `https://www.munpia.com/novel/detail/${m[1] || m[2]}` },
  { id: 'novelpia', name: '노벨피아', short: '노벨피아', domain: 'novelpia.com',
    re: /^https?:\/\/(?:www\.|m\.)?novelpia\.com\/novel\/(\d+)/i,
    canon: m => `https://novelpia.com/novel/${m[1]}` },
  { id: 'joara', name: '조아라', short: '조아라', domain: 'joara.com',
    re: /^https?:\/\/(?:www\.|m\.)?joara\.com\/(?:book\/(\d+)|[^?#]*\?(?:[^#]*&)?book_code=(\d+))/i,
    canon: m => `https://www.joara.com/book/${m[1] || m[2]}` }
];
const NI_DOMAINS = NI_PLATFORMS.map(p => p.domain);

function niMatchPlatform(url) {
  if (!url || typeof url !== 'string') return null;
  for (const p of NI_PLATFORMS) {
    const m = url.match(p.re);
    if (m) return { platform: p.id, url: p.canon(m) };
  }
  return null;
}
const niPlatformById = id => NI_PLATFORMS.find(p => p.id === id) || { id, name: id, short: id };

/* ---------------- 파일 이름 → 제목·작가 ---------------- */

const NI_TAGS = new Set(['완결', '완', '完', '完結', '연재', '연재중', '미완', '외전', '외전포함', '19', '성인', '무협', '판타지', '현판', '현대판타지', '로판', '로맨스판타지', '로맨스', 'bl', 'gl', 'sf', '게임', '퓨전', '대체역사', '라노벨', '텍본', 'txt', '합본', '추리', '스릴러', '공포', '무협지', '수정', '최신']);

function niParseName(fileName) {
  let s = String(fileName || '').replace(/\.(txt|epub|zip)$/i, '').replace(/_+/g, ' ').trim();
  let author = '';
  s = s.replace(/[\[\(【〔{<「『]([^\]\)】〕}>」』]{1,30})[\]\)】〕}>」』]/g, (m, inner) => {
    const t = inner.trim(), k = t.replace(/\s/g, '').toLowerCase();
    if (NI_TAGS.has(k) || /완결|完/.test(t)) return ' ';
    if (/^\d+\s*[-~]\s*\d+\s*(화|편|회|권)?$/.test(t) || /^(제)?\s*\d{1,4}\s*(권|부|화)?$/.test(t)) return ' ';
    if (!author && t.length <= 16 && !/\d{3,}/.test(t)) { author = t.replace(/^(작가|저자|글)\s*[:：]?\s*/, ''); return ' '; }
    return ' ';
  });
  s = s.replace(/(^|\s)(完結|完|완결|외전\s*포함|외전|연재중|미완)(?=\s|$)/g, ' ');
  s = s.replace(/\d+\s*[-~]\s*\d+\s*(화|편|회|권)?/g, ' ');
  s = s.replace(/\s*(?:제\s*)?\d{1,4}\s*(권|부|화)\s*$/, '');
  s = s.replace(/\s+(?:vol\.?|v)\s*\d{1,3}\s*$/i, '').replace(/\s+0*\d{1,3}\s*$/, '');
  s = s.replace(/@\s*([^\s@]{1,16})\s*$/, (m, a) => { if (!author) author = a; return ''; });
  s = s.replace(/\s{2,}/g, ' ').replace(/^[\s\-_.,·~]+|[\s\-_.,·~]+$/g, '').trim();
  return { title: s || String(fileName || '').replace(/\.[^.]+$/, ''), author };
}

const niNorm = s => String(s || '').toLowerCase().replace(/[\s\[\](){}<>「」『』【】〈〉《》·:;,.!?~\-_'"“”‘’…|/\\#@+=*&^%$]/g, '');
// 같은 작품의 여러 권·작가명이 빠진 파일도 한데 묶이도록 제목만으로 구분
function niWorkKey(fileName) {
  return niNorm(niParseName(fileName).title);
}

/* 제목 비슷한 정도 0~1 */
function niSimilar(a, b) {
  a = niNorm(a); b = niNorm(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const short = a.length < b.length ? a : b, long = a.length < b.length ? b : a;
  if (long.includes(short) && short.length >= 2) return 0.55 + 0.45 * (short.length / long.length);
  const grams = t => { const g = new Map(); for (let i = 0; i < t.length - 1; i++) { const k = t.slice(i, i + 2); g.set(k, (g.get(k) || 0) + 1); } return g; };
  const ga = grams(a), gb = grams(b);
  let hit = 0;
  for (const [k, n] of ga) hit += Math.min(n, gb.get(k) || 0);
  const tot = Math.max(1, a.length - 1 + b.length - 1);
  return (2 * hit) / tot;
}

/* 검색 결과 제목에서 플랫폼 꼬리표 떼기 */
function niCleanResultTitle(t) {
  return String(t || '')
    .replace(/\s*[-|:·–]\s*(네이버\s*(시리즈|웹소설)|카카오페이지|카카오\s*페이지|리디북스|리디|RIDI|문피아|노벨피아|조아라|NAVER).*$/i, '')
    .replace(/\s*[-|]\s*(웹소설|소설|e북|전자책).*$/i, '')
    .replace(/^\s*\[[^\]]{1,12}\]\s*/, '')
    .replace(/\s*\((완결|연재|독점|선독점|단행본)\)\s*/g, ' ')
    .trim();
}

/* ---------------- 숫자 ---------------- */

function niParseNum(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return isFinite(v) ? v : null;
  let s = String(v).replace(/,/g, '').replace(/\s+/g, '').trim();
  const m = s.match(/^(\d+(?:\.\d+)?)(억|만|천|k|m|b)?/i);
  if (!m) return null;
  let n = parseFloat(m[1]);
  const u = (m[2] || '').toLowerCase();
  if (u === '억') n *= 1e8; else if (u === '만') n *= 1e4; else if (u === '천' || u === 'k') n *= 1e3; else if (u === 'm') n *= 1e6; else if (u === 'b') n *= 1e9;
  return Math.round(n * 100) / 100;
}

function niFmt(n) {
  if (n === null || n === undefined || !isFinite(n)) return '';
  if (n >= 1e8) return (n / 1e8).toFixed(n >= 1e9 ? 0 : 1).replace(/\.0$/, '') + '억';
  if (n >= 1e4) { const m = n / 1e4; return (m >= 100 ? Math.round(m).toLocaleString() : m.toFixed(1).replace(/\.0$/, '')) + '만'; }
  return Math.round(n).toLocaleString();
}

/* ---------------- 저장 ---------------- */

const NI = {
  db: { v: 1, works: {} },
  loaded: false,
  saveTimer: null,
  batch: { running: false, cancel: false },
  refreshing: false,
  refreshedThisSession: false
};

function niSettings() {
  const s = state.settings;
  return {
    provider: s.niProvider || 'ollama',
    ollamaKey: (s.niOllamaKey || '').trim(),
    ollamaHost: (s.niOllamaHost || 'http://localhost:11434').trim().replace(/\/+$/, ''),
    ollamaModel: (s.niOllamaModel || '').trim(),
    groqKey: (s.niGroqKey || '').trim(),
    groqModel: (s.niGroqModel || 'openai/gpt-oss-20b').trim(),
    claudeKey: (s.niClaudeKey || '').trim(),
    claudeModel: (s.niClaudeModel || 'claude-haiku-5-5').trim(),
    refreshDays: s.niRefreshDays === undefined ? 7 : Number(s.niRefreshDays)
  };
}

async function niLoad() {
  if (NI.loaded) return;
  let data = null;
  try {
    if (state.isNative && window.pywebview && window.pywebview.api && window.pywebview.api.load_novel_info) {
      data = await window.pywebview.api.load_novel_info();
    } else {
      const raw = localStorage.getItem('novel_info_v1');
      if (raw) data = JSON.parse(raw);
    }
  } catch (e) { console.warn('연재처 정보 불러오기 실패', e); }
  if (data && data.works) NI.db = data;
  NI.loaded = true;
}

function niSave() {
  clearTimeout(NI.saveTimer);
  NI.saveTimer = setTimeout(() => {
    try {
      if (state.isNative && window.pywebview && window.pywebview.api && window.pywebview.api.save_novel_info) {
        window.pywebview.api.save_novel_info(NI.db);
      } else {
        localStorage.setItem('novel_info_v1', JSON.stringify(NI.db));
      }
    } catch (e) { console.warn('연재처 정보 저장 실패', e); }
  }, 500);
}

function niGetWork(fileName) {
  return NI.db.works[niWorkKey(fileName)] || null;
}
function niEnsureWork(fileName) {
  const key = niWorkKey(fileName);
  if (!NI.db.works[key]) {
    const p = niParseName(fileName);
    NI.db.works[key] = { title: p.title, author: p.author, status: 'new', links: [], candidates: [], checkedAt: 0 };
  } else if (!NI.db.works[key].author) {
    const p = niParseName(fileName);
    if (p.author) NI.db.works[key].author = p.author;
  }
  return NI.db.works[key];
}

/* ---------------- 네이티브 HTTP ---------------- */

const niHttpPending = {};
let niHttpSeq = 0;
window.__nativeHttpCb = function (id, resultJson) {
  const p = niHttpPending[id];
  if (!p) return;
  delete niHttpPending[id];
  clearTimeout(p.timer);
  try { p.resolve(typeof resultJson === 'string' ? JSON.parse(resultJson) : resultJson); }
  catch (e) { p.resolve({ status: 0, error: '응답을 읽지 못했습니다' }); }
};

function niHttp(req) {
  req = { method: 'GET', headers: {}, timeout: 30000, ...req };
  if (state.isAndroid && window.AndroidBridge && window.AndroidBridge.httpRequest) {
    return new Promise((resolve) => {
      const id = 'h' + (++niHttpSeq) + '_' + Date.now();
      niHttpPending[id] = { resolve, timer: setTimeout(() => window.__nativeHttpCb(id, JSON.stringify({ status: 0, error: '시간 초과' })), req.timeout + 15000) };
      window.AndroidBridge.httpRequest(id, JSON.stringify(req));
    });
  }
  if (state.isNative && window.pywebview && window.pywebview.api && window.pywebview.api.http_request) {
    return window.pywebview.api.http_request(req).then(r => r || { status: 0, error: '응답 없음' }, e => ({ status: 0, error: String(e) }));
  }
  // 브라우저 모드: 대부분의 사이트는 막혀 있어 API 호출 정도만 됨
  return fetch(req.url, { method: req.method, headers: req.headers, body: req.body || undefined })
    .then(async r => ({ status: r.status, body: await r.text(), url: r.url }))
    .catch(e => ({ status: 0, error: '이 화면에서는 다른 사이트에 접속할 수 없습니다 (' + e.message + ')' }));
}

async function niJson(req) {
  const r = await niHttp(req);
  if (!r || !r.status) throw new Error(r && r.error ? r.error : '네트워크 오류');
  let j = null;
  try { j = JSON.parse(r.body || 'null'); } catch (e) {}
  if (r.status === 401 || r.status === 403) throw new Error('API 키가 올바르지 않거나 권한이 없습니다');
  if (r.status === 429) throw Object.assign(new Error('요청이 너무 많습니다. 잠시 뒤에 다시 해 주세요'), { rate: true });
  if (r.status >= 400) {
    const msg = j && (j.error && (j.error.message || j.error) || j.message);
    throw new Error(`오류 ${r.status}${msg ? ': ' + (typeof msg === 'string' ? msg : JSON.stringify(msg)).slice(0, 160) : ''}`);
  }
  return j;
}

/* ---------------- 검색 ---------------- */

/* 아무 JSON 안에서나 플랫폼 작품 주소를 모은다 (제목 필드가 옆에 있으면 같이) */
function niCollectLinks(obj, out, depth = 0) {
  if (!obj || depth > 12) return;
  if (typeof obj === 'string') {
    const re = /https?:\/\/[^\s"'<>()\]]+/g;
    let m;
    while ((m = re.exec(obj))) {
      const hit = niMatchPlatform(m[0]);
      if (hit && !out.some(o => o.url === hit.url)) out.push({ ...hit, title: '', snippet: '' });
    }
    return;
  }
  if (Array.isArray(obj)) { obj.forEach(x => niCollectLinks(x, out, depth + 1)); return; }
  if (typeof obj === 'object') {
    const url = obj.url || obj.link || obj.href;
    const hit = niMatchPlatform(url);
    if (hit) {
      const prev = out.find(o => o.url === hit.url);
      const title = obj.title || obj.name || '';
      const snippet = obj.content || obj.snippet || obj.description || '';
      if (prev) { if (!prev.title && title) prev.title = title; if (!prev.snippet && snippet) prev.snippet = String(snippet).slice(0, 300); }
      else out.push({ ...hit, title: String(title), snippet: String(snippet).slice(0, 300) });
    }
    for (const k in obj) if (k !== 'encrypted_content' && k !== 'encrypted_index') niCollectLinks(obj[k], out, depth + 1);
  }
}

async function niSearchOllama(query, cfg) {
  if (!cfg.ollamaKey) throw new Error('설정에서 Ollama API 키를 넣어 주세요 (ollama.com/settings/keys, 무료 계정)');
  const j = await niJson({
    url: 'https://ollama.com/api/web_search', method: 'POST',
    headers: { Authorization: `Bearer ${cfg.ollamaKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, max_results: 10 })
  });
  const out = [];
  niCollectLinks(j && j.results, out);
  return out;
}

const NI_SEARCH_PROMPT = (title, author) =>
  `한국 웹소설 「${title}」${author ? ` (작가: ${author})` : ''}의 연재처 작품 페이지를 웹에서 찾아 줘.\n` +
  `대상 사이트: ${NI_DOMAINS.join(', ')}.\n` +
  `작품 목록이나 회차 페이지가 아니라 작품 소개(상세) 페이지 주소가 필요해. 같은 작품이 여러 곳에 있으면 모두 알려 줘.\n` +
  `마지막에 JSON 배열 하나로만 답해: [{"title":"페이지에 적힌 작품 제목","url":"작품 페이지 주소"}]. 못 찾으면 [].`;

async function niSearchGroq(title, author, cfg) {
  if (!cfg.groqKey) throw new Error('설정에서 Groq API 키를 넣어 주세요');
  const j = await niJson({
    url: 'https://api.groq.com/openai/v1/chat/completions', method: 'POST', timeout: 60000,
    headers: { Authorization: `Bearer ${cfg.groqKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'groq/compound-mini', messages: [{ role: 'user', content: NI_SEARCH_PROMPT(title, author) }] })
  });
  const out = [];
  niCollectLinks(j, out);
  return out;
}

async function niSearchClaude(title, author, cfg) {
  if (!cfg.claudeKey) throw new Error('설정에서 Claude API 키를 넣어 주세요');
  const j = await niJson({
    url: 'https://api.anthropic.com/v1/messages', method: 'POST', timeout: 90000,
    headers: { 'x-api-key': cfg.claudeKey, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: cfg.claudeModel, max_tokens: 1024,
      tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3, allowed_domains: NI_DOMAINS }],
      messages: [{ role: 'user', content: NI_SEARCH_PROMPT(title, author) }]
    })
  });
  const out = [];
  niCollectLinks(j && j.content, out);
  return out;
}

async function niSearch(title, author) {
  const cfg = niSettings();
  let found = [];
  if (cfg.provider === 'groq') found = await niSearchGroq(title, author, cfg);
  else if (cfg.provider === 'claude') found = await niSearchClaude(title, author, cfg);
  else {
    found = await niSearchOllama(`${title} ${author || ''} 웹소설`.replace(/\s+/g, ' '), cfg);
    if (found.length < 2) {
      for (const q of [`${title} 카카오페이지 네이버 시리즈`, `${title} 문피아 노벨피아 리디`]) {
        try {
          const more = await niSearchOllama(q, cfg);
          more.forEach(m => { if (!found.some(f => f.url === m.url)) found.push(m); });
        } catch (e) { if (e.rate) throw e; }
      }
    }
  }
  return niScore(found, title, author);
}

function niScore(cands, title, author) {
  const a = niNorm(author);
  return cands.map(c => {
    const ct = niCleanResultTitle(c.title);
    let score = ct ? niSimilar(title, ct) : 0.35;
    if (a && niNorm(c.title + ' ' + c.snippet).includes(a)) score += 0.15;
    return { ...c, cleanTitle: ct, score: Math.min(1, Math.round(score * 100) / 100) };
  }).sort((x, y) => y.score - x.score);
}

/* 플랫폼마다 가장 그럴듯한 하나씩, 충분히 비슷하면 자동으로 연결 */
function niAutoPick(cands) {
  const best = {};
  cands.forEach(c => { if (!best[c.platform] || best[c.platform].score < c.score) best[c.platform] = c; });
  return Object.values(best).filter(c => c.score >= 0.85);
}

/* ---------------- 페이지에서 숫자 읽기 ---------------- */

const NI_KEYS = {
  rating: /^(rating|ratingvalue|averagerating|avgrating|starrate|starrating|starscore|starpoint|staravg|avgstar|avgscore|ratingscore|ratingavg|averagescore|reviewscore|grade|gradeaverage)$/,
  ratingCount: /^(ratingcount|reviewcount|starcount|ratingcnt|reviewcnt|ratingparticipantcount|totalreviewcount|reviewtotalcount|starratingcount|ratingtotalcount|gradecount)$/,
  views: /^(viewcount|readcount|hitcount|readcnt|viewcnt|hitcnt|pageview|pageviewcount|totalview|totalviewcount|totalreadcount|readercount|viewercount|readusercount|views|hits)$/,
  comments: /^(commentcount|commentcnt|totalcommentcount|commenttotalcount|replycount|replycnt|reviewcommentcount)$/,
  likes: /^(likecount|likecnt|favoritecount|favoritecnt|interestcount|subscribecount|subscribercount|subscriptioncount|recommendcount|recommendcnt|goodcount|bookmarkcount|followercount|preferencecount|prefercount)$/,
  episodes: /^(episodecount|totalepisodecount|episodecnt|chaptercount|totalchaptercount|lastepisodeno|totalepisode|totalepisodes|episodetotalcount|seriesepisodecount)$/
};

function niWalkJson(root, found) {
  // 너비 우선: 얕은 곳(작품 자체 정보)을 먼저, 추천 목록 같은 깊은 곳은 나중에
  const queue = [[root, 0]];
  let steps = 0;
  while (queue.length && steps < 60000) {
    const [o, d] = queue.shift(); steps++;
    if (!o || typeof o !== 'object' || d > 14) continue;
    if (Array.isArray(o)) { for (let i = 0; i < Math.min(o.length, 40); i++) queue.push([o[i], d + 1]); continue; }
    for (const k of Object.keys(o)) {
      const v = o[k], lk = k.toLowerCase();
      if (v !== null && typeof v === 'object') { queue.push([v, d + 1]); continue; }
      for (const f in NI_KEYS) {
        if (found[f] !== undefined) continue;
        if (!NI_KEYS[f].test(lk)) continue;
        const n = niParseNum(v);
        if (n === null) continue;
        if (f === 'rating' && !(n > 0 && n <= 10)) continue;
        if (f !== 'rating' && n < 0) continue;
        found[f] = n;
        found._src = found._src || {};
        found._src[f] = k;
      }
      if (found.completed === undefined) {
        if (/^(iscomplete|iscompleted|completed|isend|isfinished|finished|iscompletion)$/.test(lk) && typeof v === 'boolean') found.completed = v;
        else if (/^(onissue|serialstatus|serialstate|publishstatus)$/.test(lk) && typeof v === 'string') {
          if (/complete|end|finish|완결|stop/i.test(v)) found.completed = true;
          else if (/ing|serial|연재|onissue|progress/i.test(v)) found.completed = false;
        }
      }
    }
  }
  return found;
}

function niTextFind(text, re) {
  const m = text.match(re);
  return m ? niParseNum(m[1]) : null;
}

function niExtract(html, platformId) {
  const out = { title: '', author: '', rating: null, ratingCount: null, views: null, comments: null, likes: null, likesLabel: '', episodes: null, completed: null };
  let doc = null;
  try { doc = new DOMParser().parseFromString(html, 'text/html'); } catch (e) {}
  const meta = (sel) => { const el = doc && doc.querySelector(sel); return el ? (el.getAttribute('content') || '').trim() : ''; };
  out.title = meta('meta[property="og:title"]') || (doc && doc.title) || '';
  const desc = meta('meta[property="og:description"]') || meta('meta[name="description"]');
  out.author = meta('meta[name="author"]') || meta('meta[property="book:author"]') || '';

  const found = {};
  const blobs = [];
  // JSON-LD
  if (doc) doc.querySelectorAll('script[type="application/ld+json"]').forEach(s => {
    try {
      const j = JSON.parse(s.textContent);
      const list = Array.isArray(j) ? j : [j];
      list.forEach(x => {
        const ar = x && (x.aggregateRating || (x['@graph'] && x['@graph'].map(g => g.aggregateRating).find(Boolean)));
        if (ar) {
          const rv = niParseNum(ar.ratingValue), best = niParseNum(ar.bestRating) || 10;
          if (rv !== null && found.rating === undefined) { found.rating = rv; found.ratingMax = best; }
          const rc = niParseNum(ar.ratingCount || ar.reviewCount);
          if (rc !== null && found.ratingCount === undefined) found.ratingCount = rc;
        }
        if (x && x.author && !out.author) out.author = typeof x.author === 'string' ? x.author : (x.author.name || (Array.isArray(x.author) && x.author[0] && x.author[0].name) || '');
        if (x && x.name && !out.title) out.title = x.name;
      });
      blobs.push(j);
    } catch (e) {}
  });
  // Next.js / Nuxt 같은 페이지 데이터
  if (doc) doc.querySelectorAll('script').forEach(s => {
    const t = (s.textContent || '').trim();
    if (!t || t.length < 20 || s.type === 'application/ld+json') return;
    if (s.id === '__NEXT_DATA__' || s.type === 'application/json') { try { blobs.push(JSON.parse(t)); } catch (e) {} return; }
    // window.__X__ = {...}; 형태
    const m = t.match(/^(?:window\.)?[\w$.]+\s*=\s*(\{[\s\S]*\})\s*;?\s*$/);
    if (m) { try { blobs.push(JSON.parse(m[1])); } catch (e) {} }
  });
  blobs.forEach(b => niWalkJson(b, found));

  // 스크립트 안의 "key": 숫자 를 직접 훑기 (JSON으로 읽히지 않는 경우)
  if (Object.keys(NI_KEYS).some(f => found[f] === undefined)) {
    const scriptText = doc ? [...doc.querySelectorAll('script')].map(s => s.textContent || '').join('\n') : html;
    const re = /["']?([A-Za-z_]{3,40})["']?\s*:\s*["']?(\d+(?:\.\d+)?)["']?/g;
    let m, guard = 0;
    while ((m = re.exec(scriptText)) && guard++ < 200000) {
      const lk = m[1].toLowerCase();
      for (const f in NI_KEYS) {
        if (found[f] !== undefined || !NI_KEYS[f].test(lk)) continue;
        const n = parseFloat(m[2]);
        if (f === 'rating' && !(n > 0 && n <= 10)) continue;
        found[f] = n; found._src = found._src || {}; found._src[f] = m[1] + '(text)';
      }
    }
  }

  // 화면 글자에서 찾기
  let text = '';
  if (doc && doc.body) {
    doc.querySelectorAll('script,style,noscript,svg').forEach(el => el.remove());
    text = (doc.body.textContent || '').replace(/\s+/g, ' ').slice(0, 30000);
  }
  const all = `${out.title} ${desc} ${text}`;
  if (found.rating === undefined) { const v = niTextFind(all, /(?:평점|별점|★|⭐)\s*[:：]?\s*(\d{1,2}(?:\.\d{1,2})?)(?!\s*[만천억,\d])/); if (v !== null && v > 0 && v <= 10) found.rating = v; }
  if (found.views === undefined) { const v = niTextFind(all, /(?:누적\s*)?(?:조회수?|열람자?수?|읽은\s*수|독자수?)\s*[:：]?\s*(\d[\d,.]*\s*(?:억|만|천)?)/); if (v !== null) found.views = v; }
  if (found.comments === undefined) { const v = niTextFind(all, /댓글\s*(?:수)?\s*[:：(]?\s*(\d[\d,.]*\s*(?:만|천)?)/); if (v !== null) found.comments = v; }
  if (found.likes === undefined) {
    const m = all.match(/(관심|추천|좋아요|선호작?|구독자?|찜)\s*(?:수)?\s*[:：]?\s*(\d[\d,.]*\s*(?:억|만|천)?)/);
    if (m) { found.likes = niParseNum(m[2]); found.likesLabel = m[1].replace(/수$/, ''); }
  }
  if (found.episodes === undefined) {
    const v = niTextFind(all, /총\s*(\d[\d,]*)\s*(?:화|회|편)/) ?? niTextFind(all, /회차\s*(\d[\d,]*)\s*회차/) ?? niTextFind(all, /(\d[\d,]*)\s*화\s*(?:완결|연재)/);
    if (v !== null) found.episodes = v;
  }
  if (found.completed === undefined) {
    const head = `${out.title} ${desc}`;
    if (/완결/.test(head)) found.completed = true;
    else if (/연재\s*중|연재중|매주|[월화수목금토일]{1,7}\s*연재/.test(head)) found.completed = false;
    else if (/#완결(?![가-힣])|완결작/.test(text)) found.completed = true;
    else if (/#연재중|연재\s*중/.test(text)) found.completed = false;
  }

  for (const f of ['rating', 'ratingCount', 'views', 'comments', 'likes', 'episodes', 'completed']) if (found[f] !== undefined && found[f] !== null) out[f] = found[f];
  if (found.ratingMax) out.ratingMax = found.ratingMax;
  if (found.likesLabel) out.likesLabel = found.likesLabel;
  else if (found._src && found._src.likes) {
    const k = found._src.likes.toLowerCase();
    out.likesLabel = /recommend|good/.test(k) ? '추천' : /subscri|follow/.test(k) ? '구독' : /bookmark|prefer/.test(k) ? '선호' : /like/.test(k) ? '좋아요' : '관심';
  }
  out.title = String(out.title).replace(/^노벨피아\s*-\s*[^-]*-\s*/, '').replace(/\s*[-|:]\s*(네이버\s*시리즈|카카오페이지|리디|문피아|노벨피아|조아라).*$/i, '').trim();
  out._text = text;
  out._desc = desc;
  out._src = found._src || {};
  return out;
}

/* ---------------- AI에게 정리 맡기기 ---------------- */

function niHasLLM(cfg = niSettings()) {
  if (cfg.provider === 'ollama') return !!cfg.ollamaModel;
  if (cfg.provider === 'groq') return !!cfg.groqKey;
  if (cfg.provider === 'claude') return !!cfg.claudeKey;
  return false;
}

async function niAsk(prompt) {
  const cfg = niSettings();
  let text = '';
  if (cfg.provider === 'ollama') {
    const j = await niJson({
      url: `${cfg.ollamaHost}/api/chat`, method: 'POST', timeout: 120000,
      headers: { 'Content-Type': 'application/json', ...(cfg.ollamaHost.includes('ollama.com') && cfg.ollamaKey ? { Authorization: `Bearer ${cfg.ollamaKey}` } : {}) },
      body: JSON.stringify({ model: cfg.ollamaModel, stream: false, format: 'json', messages: [{ role: 'user', content: prompt }], options: { temperature: 0 } })
    });
    text = j && j.message ? j.message.content : '';
  } else if (cfg.provider === 'groq') {
    const j = await niJson({
      url: 'https://api.groq.com/openai/v1/chat/completions', method: 'POST', timeout: 60000,
      headers: { Authorization: `Bearer ${cfg.groqKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: cfg.groqModel, temperature: 0, response_format: { type: 'json_object' }, messages: [{ role: 'user', content: prompt }] })
    });
    text = j && j.choices && j.choices[0] ? j.choices[0].message.content : '';
  } else {
    const j = await niJson({
      url: 'https://api.anthropic.com/v1/messages', method: 'POST', timeout: 60000,
      headers: { 'x-api-key': cfg.claudeKey, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: cfg.claudeModel, max_tokens: 600, messages: [{ role: 'user', content: prompt }] })
    });
    text = j && j.content ? j.content.filter(b => b.type === 'text').map(b => b.text).join('') : '';
  }
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('AI 응답을 읽지 못했습니다');
  return JSON.parse(m[0]);
}

async function niAiExtract(ex, platformName) {
  const prompt =
    `아래는 웹소설 플랫폼(${platformName}) 작품 페이지에서 뽑은 글이야. 이 작품 자체의 값만 골라 JSON 하나로 답해.\n` +
    `추천작·다른 작품·회차별 숫자는 쓰지 마. 페이지에 없으면 null. 지어내지 마.\n` +
    `"1.2만"처럼 쓰인 숫자는 12000 같은 숫자로 바꿔.\n` +
    `{"title":string,"author":string|null,"rating":number|null,"ratingCount":number|null,"views":number|null,"comments":number|null,"likes":number|null,"likesLabel":"관심|추천|좋아요|구독|선호"|null,"episodes":number|null,"completed":true|false|null}\n\n` +
    `제목: ${ex.title}\n설명: ${ex._desc}\n이미 찾은 값: ${JSON.stringify({ rating: ex.rating, views: ex.views, comments: ex.comments, likes: ex.likes, episodes: ex.episodes })}\n` +
    `페이지 글:\n${(ex._text || '').slice(0, 7000)}`;
  const j = await niAsk(prompt);
  const merged = { ...ex };
  for (const f of ['rating', 'ratingCount', 'views', 'comments', 'likes', 'episodes']) {
    if ((merged[f] === null || merged[f] === undefined) && j[f] !== null && j[f] !== undefined) {
      const n = niParseNum(j[f]);
      if (n !== null && !(f === 'rating' && !(n > 0 && n <= 10))) merged[f] = n;
    }
  }
  if (merged.completed === null && typeof j.completed === 'boolean') merged.completed = j.completed;
  if (!merged.likesLabel && j.likesLabel) merged.likesLabel = String(j.likesLabel).slice(0, 4);
  if (!merged.author && j.author) merged.author = String(j.author).slice(0, 30);
  merged._ai = true;
  return merged;
}

/* ---------------- 연결 · 새로고침 ---------------- */

/* 화면을 스크립트로 그려서 HTML에 숫자가 없는 플랫폼은 그 페이지가 쓰는 작품 정보 주소를 직접 읽는다 */
const NI_ADAPTERS = {
  kakao: async (link) => {
    const id = (link.url.match(/content\/(\d+)/) || [])[1];
    if (!id) return null;
    const j = await niJson({ url: `https://bff-page.kakao.com/api/gateway/api/v1/content/overview?series_id=${id}`, headers: { Referer: 'https://page.kakao.com/', Accept: 'application/json' }, timeout: 20000 });
    const c = j && j.result && j.result.content;
    if (!c) return null;
    const sp = c.service_property || {};
    const rc = niParseNum(sp.rating_count), rs = niParseNum(sp.rating_sum);
    return {
      title: c.title || '', author: c.authors || '',
      rating: rc && rs ? Math.round(rs / rc * 10) / 10 : null, ratingMax: 10, ratingCount: rc,
      views: niParseNum(sp.view_count), comments: niParseNum(sp.comment_count), likes: null, likesLabel: '',
      episodes: niParseNum(c.on_sale_count), completed: c.on_issue === 'N' ? true : c.on_issue === 'Y' ? false : null
    };
  },
  munpia: async (link) => {
    const id = (link.url.match(/detail\/(\d+)/) || [])[1];
    if (!id) return null;
    const j = await niJson({ url: `https://www.munpia.com/api/v1/pc/novel-detail/${id}`, headers: { Referer: link.url, Accept: 'application/json' }, timeout: 20000 });
    const n = j && j.result && j.result.novelInfo;
    if (!n) return null;
    return {
      title: n.title || '', author: n.authorName || '',
      rating: null, ratingCount: null, views: niParseNum(n.viewCount), comments: null,
      likes: niParseNum(n.likeCount), likesLabel: '좋아요', prefers: niParseNum(n.preferenceCount),
      episodes: niParseNum(n.chapterCount), completed: typeof n.finish === 'boolean' ? n.finish : null
    };
  }
};

async function niFetchLink(link, opts = {}) {
  let ex = null;
  if (NI_ADAPTERS[link.platform]) {
    try { ex = await NI_ADAPTERS[link.platform](link); } catch (e) { console.warn('작품 정보 API 실패, 페이지로 다시 시도', e); }
  }
  if (!ex) {
    const r = await niHttp({ url: link.url, headers: { 'Accept-Language': 'ko-KR,ko;q=0.9', Accept: 'text/html,application/xhtml+xml' }, timeout: 25000 });
    if (!r || !r.status) throw new Error(r && r.error ? r.error : '페이지를 열 수 없습니다');
    if (r.status >= 400) throw new Error(`페이지 응답 ${r.status}`);
    ex = niExtract(r.body || '', link.platform);
  }
  const coreMissing = ex.rating === null && ex.views === null && ex.comments === null && ex.likes === null;
  if ((coreMissing || opts.forceAi) && niHasLLM() && ex._text !== undefined) {
    try { ex = await niAiExtract(ex, niPlatformById(link.platform).name); } catch (e) { console.warn('AI 정리 실패', e); }
  }
  const prev = link.stats || null;
  const stats = {};
  for (const f of ['rating', 'ratingMax', 'ratingCount', 'views', 'comments', 'likes', 'likesLabel', 'prefers', 'episodes', 'completed']) if (ex[f] !== null && ex[f] !== undefined && ex[f] !== '') stats[f] = ex[f];
  link.pageTitle = ex.title || link.pageTitle || '';
  if (ex.author) link.pageAuthor = ex.author;
  link.stats = stats;
  link.at = Date.now();
  link.err = '';
  link.ai = !!ex._ai;
  // 새 화 · 완결 알림
  if (prev) {
    if (stats.episodes && prev.episodes && stats.episodes > prev.episodes) link.news = { text: `새 화 +${stats.episodes - prev.episodes}`, at: Date.now() };
    if (stats.completed === true && prev.completed === false) link.news = { text: '완결', at: Date.now() };
  }
  return link;
}

async function niLink(work, cand) {
  let link = work.links.find(l => l.platform === cand.platform);
  if (link) { link.url = cand.url; }
  else { link = { platform: cand.platform, url: cand.url, stats: null, at: 0 }; work.links.push(link); }
  work.status = 'linked';
  try { await niFetchLink(link); }
  catch (e) { link.err = e.message; }
  // 페이지 제목이 많이 다르면 확인 필요로 표시
  if (link.pageTitle && niSimilar(work.title, niCleanResultTitle(link.pageTitle)) < 0.5) link.doubt = true; else delete link.doubt;
  niSave();
  return link;
}

/* 작품 하나: 검색 → (자동이면) 연결 → 숫자 읽기 */
async function niFindWork(fileName, { auto = false } = {}) {
  const work = niEnsureWork(fileName);
  const cands = await niSearch(work.title, work.author);
  work.candidates = cands.slice(0, 12).map(c => ({ platform: c.platform, url: c.url, title: c.cleanTitle || c.title, snippet: c.snippet, score: c.score }));
  work.checkedAt = Date.now();
  if (!cands.length) { work.status = work.links.length ? 'linked' : 'none'; niSave(); return work; }
  if (auto) {
    const picks = niAutoPick(cands).filter(c => !work.links.some(l => l.url === c.url));
    for (const c of picks) { await niLink(work, c); await niSleep(800); }
    if (!work.links.length) work.status = 'review';
  } else if (!work.links.length) work.status = 'review';
  niSave();
  return work;
}

const niSleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------------- 목록에 붙는 한 줄 ---------------- */

function niMainLink(work) {
  if (!work || !work.links || !work.links.length) return null;
  // 조회수가 가장 큰 곳을 대표로
  return work.links.slice().sort((a, b) => ((b.stats && b.stats.views) || 0) - ((a.stats && a.stats.views) || 0))[0];
}

function niStatsLine(stats, withLabels = true) {
  if (!stats) return '';
  const parts = [];
  if (stats.rating) parts.push(`★${stats.rating}`);
  if (stats.views) parts.push(`${withLabels ? '조회 ' : ''}${niFmt(stats.views)}`);
  if (stats.comments) parts.push(`댓글 ${niFmt(stats.comments)}`);
  if (stats.likes) parts.push(`${stats.likesLabel || '관심'} ${niFmt(stats.likes)}`);
  if (stats.episodes) parts.push(`${niFmt(stats.episodes)}화`);
  if (stats.completed === true) parts.push('완결');
  return parts.join(' · ');
}

window.niRowSuffix = function (f) {
  if (!f || !NI.loaded) return '';
  const ext = (f.name.match(/\.([^.]+)$/) || [])[1];
  if (ext && ext.toLowerCase() === 'zip') return '';
  const w = niGetWork(f.name);
  if (!w) return '';
  if (w.status === 'review' && !w.links.length) return ' · 연재처 확인 필요';
  const l = niMainLink(w);
  if (!l) return '';
  const p = niPlatformById(l.platform);
  const line = niStatsLine(l.stats, false);
  const news = w.links.map(x => x.news && Date.now() - x.news.at < 14 * 864e5 ? x.news.text : '').filter(Boolean)[0];
  return ` · ${p.short}${w.links.length > 1 ? `+${w.links.length - 1}` : ''}${line ? ' ' + line : ''}${news ? ' · 🆕' + news : ''}`;
};

window.niSortValue = function (f, sort) {
  const w = niGetWork(f.name);
  const l = niMainLink(w);
  if (!l || !l.stats) return -1;
  return sort === 'rating' ? ((l.stats.rating || 0) / (l.stats.ratingMax || 10) * 10) : (l.stats.views || 0);
};

/* ---------------- 창 (작품 하나) ---------------- */

const niModal = { el: null, file: null, busy: false };

function niEnsureModal() {
  if (niModal.el) return niModal.el;
  const el = document.createElement('div');
  el.className = 'ni-backdrop';
  el.id = 'ni-modal';
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = '<div class="ni-box" role="dialog" aria-label="연재처 정보"><div class="ni-head"><div class="ni-title" id="ni-title"></div><button class="ni-x" id="ni-close" aria-label="닫기">✕</button></div><div class="ni-body" id="ni-body"></div></div>';
  document.body.appendChild(el);
  el.addEventListener('click', niModalClick);
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); niClose(); }
    if (e.key === 'Enter' && e.target.id === 'ni-url') niManualUrl();
  });
  niModal.el = el;
  return el;
}

window.niOpen = async function (file) {
  if (!file || !file.name) return;
  await niLoad();
  niModal.file = file;
  const el = niEnsureModal();
  el.classList.add('show');
  el.setAttribute('aria-hidden', 'false');
  niRender();
  const w = niGetWork(file.name);
  // 연결은 돼 있는데 오래됐으면 바로 새로고침
  const cfg = niSettings();
  if (w && w.links.length && cfg.refreshDays > 0 && w.links.some(l => Date.now() - (l.at || 0) > cfg.refreshDays * 864e5)) niRefreshWork(w);
};

function niClose() {
  if (!niModal.el) return;
  niModal.el.classList.remove('show');
  niModal.el.setAttribute('aria-hidden', 'true');
  niModal.file = null;
  if (typeof refreshExplorerLists === 'function') refreshExplorerLists();
}

function niRender(msg) {
  if (!niModal.el || !niModal.file) return;
  const f = niModal.file;
  const p = niParseName(f.name);
  const w = niGetWork(f.name);
  const cfg = niSettings();
  const pname = { ollama: 'Ollama', groq: 'Groq', claude: 'Claude' }[cfg.provider] || cfg.provider;
  document.getElementById('ni-title').textContent = p.title + (p.author ? ` · ${p.author}` : '');
  let h = '';
  if (msg) h += `<div class="ni-msg">${escapeHTML(msg)}</div>`;
  if (niModal.busy) h += `<div class="ni-msg ni-busy">${escapeHTML(niModal.busy === true ? '찾는 중…' : niModal.busy)}</div>`;

  if (w && w.links.length) {
    h += '<div class="ni-sec">연결된 연재처</div>';
    w.links.forEach((l, i) => {
      const pl = niPlatformById(l.platform), s = l.stats || {};
      const cells = [
        ['평점', s.rating ? `★ ${s.rating}${s.ratingMax && s.ratingMax !== 10 ? `<small>/${s.ratingMax}</small>` : ''}${s.ratingCount ? ` <small>(${niFmt(s.ratingCount)}명)</small>` : ''}` : ''],
        ['조회', niFmt(s.views)],
        ['댓글', niFmt(s.comments)],
        [s.likesLabel || '관심', niFmt(s.likes)],
        ['선호작', niFmt(s.prefers)],
        ['화수', s.episodes ? niFmt(s.episodes) + '화' : ''],
        ['상태', s.completed === true ? '완결' : s.completed === false ? '연재 중' : '']
      ].filter(c => c[1]);
      h += `<div class="ni-card">
        <div class="ni-card-head"><span class="ni-plat ni-p-${l.platform}">${escapeHTML(pl.name)}</span><span class="ni-card-t">${escapeHTML(l.pageTitle || '')}</span></div>
        ${cells.length ? `<div class="ni-grid">${cells.map(c => `<div><span>${c[0]}</span><b>${c[1]}</b></div>`).join('')}</div>` : `<div class="ni-note">${l.err ? '숫자를 읽지 못했어요: ' + escapeHTML(l.err) : '페이지에서 숫자를 찾지 못했어요.' + (niHasLLM() ? '' : ' 설정에서 AI 정리를 켜면 더 찾아볼 수 있어요.')}</div>`}
        ${l.doubt ? '<div class="ni-warn">페이지 제목이 파일 이름과 많이 달라요. 맞는 작품인지 확인해 주세요.</div>' : ''}
        ${l.news ? `<div class="ni-news">🆕 ${escapeHTML(l.news.text)} · ${fxDate(l.news.at)}</div>` : ''}
        <div class="ni-card-foot"><span>${l.at ? fxDate(l.at) + ' 기준' : ''}${l.ai ? ' · AI 정리' : ''}</span>
          <span class="ni-acts"><button data-ni="open" data-i="${i}">페이지 열기</button><button data-ni="refresh" data-i="${i}">새로고침</button><button data-ni="unlink" data-i="${i}">연결 해제</button></span></div>
      </div>`;
    });
  } else if (w && w.status === 'none') {
    h += `<div class="ni-msg">검색으로 연재처를 찾지 못했어요. 제목을 고쳐 다시 찾거나 주소를 직접 넣어 주세요.</div>`;
  } else if (!w || !w.candidates || !w.candidates.length) {
    h += `<div class="ni-msg">이 작품이 어느 플랫폼에 있는지 ${pname}로 찾아볼게요. 찾은 뒤 맞는 작품을 고르면 평점·댓글·조회수를 읽어 와요.</div>`;
  }

  // 검색 후보
  const linked = new Set((w && w.links || []).map(l => l.url));
  const cands = (w && w.candidates || []).filter(c => !linked.has(c.url));
  if (cands.length) {
    h += `<div class="ni-sec">찾은 페이지 <small>맞는 작품을 눌러 연결하세요</small></div><ul class="ni-cands">`;
    cands.forEach((c) => {
      const pl = niPlatformById(c.platform);
      h += `<li><div class="ni-cand-body"><span class="ni-plat ni-p-${c.platform}">${escapeHTML(pl.short)}</span> <b>${escapeHTML(c.title || c.url)}</b>
        <span class="ni-score ${c.score >= 0.85 ? 'hi' : c.score >= 0.6 ? 'mid' : ''}">${Math.round(c.score * 100)}%</span>
        ${c.snippet ? `<div class="ni-snip">${escapeHTML(c.snippet.slice(0, 120))}</div>` : ''}</div>
        <button data-ni="link" data-url="${escapeHTML(c.url)}">연결</button></li>`;
    });
    h += '</ul>';
  }

  // 다시 찾기 / 직접 넣기
  h += `<div class="ni-sec">${w && w.links.length ? '다른 플랫폼 더 찾기' : '찾기'}</div>
    <div class="ni-row"><input class="ni-input" id="ni-q" value="${escapeHTML((w && w.title) || p.title)}" placeholder="작품 제목"><input class="ni-input ni-input-s" id="ni-a" value="${escapeHTML((w && w.author) || p.author)}" placeholder="작가"></div>
    <div class="ni-row"><button class="ni-btn pri" data-ni="search" ${niModal.busy ? 'disabled' : ''}>${pname}로 찾기</button></div>
    <div class="ni-row"><input class="ni-input" id="ni-url" placeholder="작품 페이지 주소 붙여넣기 (예: https://page.kakao.com/content/…)"><button class="ni-btn" data-ni="url">연결</button></div>
    <div class="ni-foot">지원: ${NI_PLATFORMS.map(x => x.name).join(' · ')}<br>검색 방식과 API 키는 설정 → 연재처 정보 찾기에서 바꿀 수 있어요.</div>`;
  document.getElementById('ni-body').innerHTML = h;
}

async function niModalClick(e) {
  if (e.target === niModal.el || e.target.id === 'ni-close') { niClose(); return; }
  const b = e.target.closest('[data-ni]');
  if (!b || !niModal.file) return;
  const act = b.getAttribute('data-ni');
  const f = niModal.file;
  const w = niGetWork(f.name);
  const i = parseInt(b.getAttribute('data-i'), 10);
  if (act === 'open' && w) niOpenUrl(w.links[i].url);
  else if (act === 'unlink' && w) { w.links.splice(i, 1); if (!w.links.length) w.status = w.candidates.length ? 'review' : 'new'; niSave(); niRender(); }
  else if (act === 'refresh' && w) {
    niModal.busy = '페이지를 다시 읽는 중…'; niRender();
    try { await niFetchLink(w.links[i], { forceAi: e.shiftKey }); niSave(); niModal.busy = false; niRender('새로 읽었어요.'); }
    catch (err) { w.links[i].err = err.message; niModal.busy = false; niRender(err.message); }
  }
  else if (act === 'link') {
    const url = b.getAttribute('data-url');
    const c = (w && w.candidates || []).find(x => x.url === url);
    if (!c) return;
    niModal.busy = '연결하고 숫자를 읽는 중…'; niRender();
    await niLink(niEnsureWork(f.name), c);
    niModal.busy = false; niRender();
  }
  else if (act === 'search') {
    const work = niEnsureWork(f.name);
    const q = (document.getElementById('ni-q').value || '').trim();
    const a = (document.getElementById('ni-a').value || '').trim();
    if (q) work.title = q;
    work.author = a;
    niModal.busy = '찾는 중…'; niRender();
    try {
      await niFindWork(f.name, { auto: false });
      niModal.busy = false;
      const n = (work.candidates || []).length;
      niRender(n ? `${n}개 페이지를 찾았어요.` : '');
    } catch (err) { niModal.busy = false; niRender(err.message); }
  }
  else if (act === 'url') niManualUrl();
}

async function niManualUrl() {
  const input = document.getElementById('ni-url');
  if (!input || !niModal.file) return;
  const hit = niMatchPlatform(input.value.trim());
  if (!hit) { niRender('지원하는 플랫폼의 작품 페이지 주소가 아니에요.'); return; }
  niModal.busy = '연결하고 숫자를 읽는 중…'; niRender();
  await niLink(niEnsureWork(niModal.file.name), { ...hit, title: '', score: 1 });
  niModal.busy = false; niRender();
}

function niOpenUrl(url) {
  if (!/^https?:\/\//i.test(url)) return;
  try {
    if (state.isAndroid && window.AndroidBridge && window.AndroidBridge.openExternal) { window.AndroidBridge.openExternal(url); return; }
    if (state.isNative && window.pywebview && window.pywebview.api && window.pywebview.api.open_external) { window.pywebview.api.open_external(url); return; }
  } catch (e) {}
  window.open(url, '_blank', 'noopener');
}

async function niRefreshWork(w) {
  for (const l of w.links) {
    try { await niFetchLink(l); } catch (e) { l.err = e.message; }
    await niSleep(1200);
  }
  niSave();
  if (niModal.file && niGetWork(niModal.file.name) === w) niRender();
}

/* ---------------- 전체 텍스트: 한꺼번에 찾기 · 자동 새로고침 ---------------- */

function niLibraryTargets() {
  const rows = (typeof libraryState !== 'undefined' && libraryState.rows && libraryState.rows.length) ? libraryState.rows : (typeof libraryState !== 'undefined' ? libraryState.files || [] : []);
  const seen = new Set(), out = [];
  for (const f of rows) {
    if (!f || !f.name || fxExt(f.name) === 'zip') continue;
    const k = niWorkKey(f.name);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(f);
  }
  return out;
}

function niBatchUI(text, running) {
  const bar = document.getElementById('ni-batch-bar');
  if (!bar) return;
  bar.style.display = text ? 'flex' : 'none';
  const t = document.getElementById('ni-batch-text');
  if (t) t.textContent = text || '';
  const stop = document.getElementById('ni-batch-stop');
  if (stop) stop.style.display = running ? '' : 'none';
}

async function niBatch() {
  await niLoad();
  if (NI.batch.running) { NI.batch.cancel = true; return; }
  const cfg = niSettings();
  const keyOk = cfg.provider === 'ollama' ? cfg.ollamaKey : cfg.provider === 'groq' ? cfg.groqKey : cfg.claudeKey;
  if (!keyOk) { showToast('설정 → 연재처 정보 찾기에서 API 키를 먼저 넣어 주세요.'); return; }
  const all = niLibraryTargets();
  const todo = all.filter(f => { const w = niGetWork(f.name); return !w || (w.status === 'new') || (!w.links.length && w.status !== 'review' && Date.now() - (w.checkedAt || 0) > 30 * 864e5); });
  if (!todo.length) { showToast(all.length ? '보이는 목록의 작품은 모두 찾아봤어요. 확인이 필요한 작품은 길게 눌러 골라 주세요.' : '먼저 전체 텍스트 목록을 스캔해 주세요.'); return; }
  NI.batch = { running: true, cancel: false };
  let linked = 0, review = 0, none = 0, i = 0;
  for (const f of todo) {
    if (NI.batch.cancel) break;
    i++;
    niBatchUI(`연재처 찾는 중 ${i}/${todo.length} · 연결 ${linked} · 확인 필요 ${review}`, true);
    try {
      const w = await niFindWork(f.name, { auto: true });
      if (w.links.length) linked++; else if (w.status === 'review') review++; else none++;
    } catch (e) {
      if (e.rate) { niBatchUI(`요청이 많아 멈췄어요 (${i - 1}/${todo.length}). 잠시 뒤 다시 눌러 주세요.`, false); NI.batch.running = false; renderLibraryList(); return; }
      if (/API 키|권한/.test(e.message)) { niBatchUI(e.message, false); NI.batch.running = false; return; }
      none++;
    }
    if (i % 5 === 0) renderLibraryList();
    await niSleep(1500);
  }
  NI.batch.running = false;
  niBatchUI(`끝 · 자동 연결 ${linked} · 확인 필요 ${review} · 못 찾음 ${none}${review ? ' — 확인 필요한 작품은 길게 눌러 연재처 정보에서 골라 주세요' : ''}`, false);
  renderLibraryList();
}

async function niAutoRefresh() {
  if (NI.refreshing || NI.refreshedThisSession) return;
  await niLoad();
  const cfg = niSettings();
  if (!(cfg.refreshDays > 0)) return;
  const due = [];
  Object.values(NI.db.works).forEach(w => (w.links || []).forEach(l => { if (Date.now() - (l.at || 0) > cfg.refreshDays * 864e5) due.push({ w, l }); }));
  if (!due.length) return;
  NI.refreshing = true;
  NI.refreshedThisSession = true;
  const news = [];
  for (const { w, l } of due.slice(0, 30)) {
    const before = l.news && l.news.at;
    try { await niFetchLink(l); } catch (e) { l.err = e.message; }
    if (l.news && l.news.at !== before) news.push(`${w.title} ${l.news.text}`);
    await niSleep(3000);
  }
  niSave();
  NI.refreshing = false;
  if (news.length) showToast(`🆕 ${news.slice(0, 3).join(', ')}${news.length > 3 ? ` 외 ${news.length - 3}개` : ''}`);
  if (typeof refreshExplorerLists === 'function') refreshExplorerLists();
}

/* ---------------- 설정 ---------------- */

function niApplySettingsUI() {
  const s = state.settings;
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  set('ni-provider', s.niProvider || 'ollama');
  set('ni-ollama-key', s.niOllamaKey || '');
  set('ni-ollama-host', s.niOllamaHost || 'http://localhost:11434');
  set('ni-ollama-model', s.niOllamaModel || '');
  set('ni-groq-key', s.niGroqKey || '');
  set('ni-claude-key', s.niClaudeKey || '');
  set('ni-claude-model', s.niClaudeModel || 'claude-haiku-5-5');
  set('ni-refresh', String(s.niRefreshDays === undefined ? 7 : s.niRefreshDays));
  const prov = s.niProvider || 'ollama';
  document.querySelectorAll('[data-ni-for]').forEach(el => { el.style.display = el.getAttribute('data-ni-for') === prov ? 'flex' : 'none'; });
}

async function niTestConnection() {
  const st = document.getElementById('ni-test-status');
  const say = t => { if (st) st.textContent = t; };
  const cfg = niSettings();
  say('확인 중…');
  try {
    if (cfg.provider === 'ollama') {
      const r = await niSearchOllama('카카오페이지 웹소설', cfg);
      let extra = '';
      if (cfg.ollamaModel) {
        try { await niAsk('{"ok":true} 를 그대로 JSON으로 답해.'); extra = ` · ${cfg.ollamaModel} 응답 확인`; }
        catch (e) { extra = ` · 로컬 모델 연결 실패(${e.message})`; }
      }
      say(`검색 연결됨 (연재처 ${r.length}곳)${extra}`);
    } else if (cfg.provider === 'groq') {
      if (!cfg.groqKey) throw new Error('API 키를 넣어 주세요');
      await niAsk('{"ok":true} 를 그대로 JSON으로 답해.');
      say('Groq 연결됨');
    } else {
      if (!cfg.claudeKey) throw new Error('API 키를 넣어 주세요');
      await niAsk('{"ok":true} 를 그대로 JSON으로 답해.');
      say(`Claude 연결됨 (${cfg.claudeModel})`);
    }
  } catch (e) { say('실패: ' + e.message); }
}

window.initNovelInfo = async function () {
  if (window.__niBound) { niApplySettingsUI(); return; }
  window.__niBound = true;
  await niLoad();
  niApplySettingsUI();
  const bind = (id, key, transform) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('change', () => {
      state.settings[key] = transform ? transform(el.value) : el.value.trim();
      persistSettingsQuiet();
      niApplySettingsUI();
    });
  };
  bind('ni-provider', 'niProvider');
  bind('ni-ollama-key', 'niOllamaKey');
  bind('ni-ollama-host', 'niOllamaHost');
  bind('ni-ollama-model', 'niOllamaModel');
  bind('ni-groq-key', 'niGroqKey');
  bind('ni-claude-key', 'niClaudeKey');
  bind('ni-claude-model', 'niClaudeModel');
  bind('ni-refresh', 'niRefreshDays', v => Number(v));
  const test = document.getElementById('ni-test-btn');
  if (test) test.addEventListener('click', niTestConnection);
  const batch = document.getElementById('ni-batch-btn');
  if (batch) batch.addEventListener('click', niBatch);
  const stop = document.getElementById('ni-batch-stop');
  if (stop) stop.addEventListener('click', () => { NI.batch.cancel = true; niBatchUI('멈추는 중…', false); });
  const cur = document.getElementById('ni-current-btn');
  if (cur) cur.addEventListener('click', () => {
    const f = typeof v4CurrentFile === 'function' ? v4CurrentFile() : null;
    if (!f || !f.name) { showToast('먼저 파일을 열어 주세요.'); return; }
    niOpen(f);
  });
  // 전체 텍스트 목록이 처음 그려지면 연결된 작품 숫자를 조용히 새로 받음
  setTimeout(() => { niAutoRefresh(); }, 8000);
  if (typeof refreshExplorerLists === 'function') refreshExplorerLists();
};
