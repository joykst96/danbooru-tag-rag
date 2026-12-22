// 태그 데이터(/danbooru-tags.csv): 자동완성 인덱스 + 결과 뱃지 호버 설명(tagInfo).
// anima-webgpu 자동완성 포팅: Web Worker CSV 파싱 + IndexedDB 캐시 + bigram 역인덱스.
// 프롬프트는 서버로 안 나감(검색 전부 로컬).
//   영어: prefix 매칭. 한글: 2글자↑ bigram 역인덱스 → desc substring. post_count 내림차순.
// CSV 한 번만 파싱해 자동완성용(ac.tags)과 결과 뱃지용(tagInfo) 둘 다 채운다.

const AC_CSV_URL = "/danbooru-tags.csv";
const AC_DB_NAME = "dtr-tagac";
const AC_DB_VER = 1;
const AC_STORE = "index";

// 결과 뱃지용: tag → { desc, category }
export const tagInfo = new Map();
export const ac = { ready: false, loading: false, tags: null, bigram: null };

// 데이터가 준비됐을 때 호출(캐시·워커 빌드 둘 다). 이미 떠 있는 결과 뱃지의
// 설명 툴팁·카테고리 색을 다시 채우는 용도. main.js 가 정한다.
let onBuilt = null;
export function setOnTagDataBuilt(fn) {
  onBuilt = fn;
}
function notifyBuilt() {
  if (onBuilt) {
    try { onBuilt(); } catch (e) {}
  }
}

// ── IndexedDB: 빌드 결과 저장/로드 (재방문 시 파싱 스킵) ──
function acIdbOpen() {
  return new Promise((resolve, reject) => {
    const rq = indexedDB.open(AC_DB_NAME, AC_DB_VER);
    rq.onupgradeneeded = () => {
      const db = rq.result;
      if (db.objectStoreNames.contains(AC_STORE)) db.deleteObjectStore(AC_STORE);
      db.createObjectStore(AC_STORE);
    };
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => reject(rq.error);
  });
}
async function acIdbGet(key) {
  const db = await acIdbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(AC_STORE, "readonly");
    const rq = tx.objectStore(AC_STORE).get(key);
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => reject(rq.error);
  });
}
async function acIdbSet(key, val) {
  const db = await acIdbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(AC_STORE, "readwrite");
    tx.objectStore(AC_STORE).put(val, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function fillTagInfo(infoKeys, infoVals) {
  tagInfo.clear();
  for (let i = 0; i < infoKeys.length; i++) tagInfo.set(infoKeys[i], infoVals[i]);
}
function rebuildBigram(keys, vals) {
  ac.bigram = new Map();
  for (let i = 0; i < keys.length; i++) ac.bigram.set(keys[i], vals[i]);
}

// 받은 데이터를 한꺼번에 갈아 끼운다(중간에 await 이 없어 검색이 반쯤 바뀐 상태를 보지 않는다).
function useData(d) {
  ac.tags = d.tags;
  rebuildBigram(d.bigramKeys, d.bigramVals);
  if (d.infoKeys) fillTagInfo(d.infoKeys, d.infoVals);
  ac.ready = true;
}

// Worker 로 CSV 를 받아 파싱·인덱스 빌드하고, IndexedDB 에 저장한다(다음 방문 즉시).
async function buildFromCsv() {
  const wk = new Worker(new URL("./tag-worker.js", import.meta.url), { type: "module" });
  let result;
  try {
    result = await new Promise((resolve, reject) => {
      wk.onmessage = (ev) => {
        const m = ev.data;
        if (m.type === "done") resolve(m);
        else if (m.type === "error") reject(new Error(m.message));
      };
      wk.onerror = (e) => reject(new Error(e.message || "worker 오류"));
      wk.postMessage({ url: new URL(AC_CSV_URL, location.href).href });
    });
  } finally {
    wk.terminate();
  }
  useData(result);
  acIdbSet("data", {
    etag: result.etag,
    tags: result.tags,
    bigramKeys: result.bigramKeys, bigramVals: result.bigramVals,
    infoKeys: result.infoKeys, infoVals: result.infoVals,
  }).catch(() => {});
}

// 앞단(nginx·Cloudflare)이 압축하면 같은 파일이라도 ETag 앞에 W/ 가 붙을 수 있다.
const normEtag = (s) => (s || "").replace(/^W\//, "");

// 서버 CSV 가 캐시를 만들 때와 다른 파일인가. 같으면 서버가 본문 없이 304 를 준다.
// 다르면 응답 헤더의 ETag 만 보고 본문은 끊는다(앞단이 If-None-Match 를 떼어 200 이 와도 ETag 로 다시 가린다).
// 확인할 수 없으면(오류 응답, ETag 없음) 캐시를 그대로 쓴다.
// etag 를 저장하지 않던 때의 캐시는 언제 것인지 알 수 없으므로 한 번 새로 받는다.
async function csvChanged(cachedEtag) {
  const abort = new AbortController();
  const headers = cachedEtag ? { "If-None-Match": cachedEtag } : {};
  const res = await fetch(AC_CSV_URL, { cache: "no-store", headers, signal: abort.signal });
  const etag = normEtag(res.headers.get("etag"));
  abort.abort();
  return res.ok && etag !== "" && etag !== normEtag(cachedEtag);
}

async function refreshIfChanged(cachedEtag) {
  try {
    if (!(await csvChanged(cachedEtag))) return;
    console.log("태그 데이터가 바뀌어 새로 받는 중...");
    await buildFromCsv();
    console.log("태그 자동완성 갱신됨 (" + ac.tags.length + "개)");
    notifyBuilt();
  } catch (e) {
    console.warn("태그 데이터 갱신 실패(캐시를 그대로 씀):", e);
  }
}

export async function acEnsureLoaded() {
  if (ac.ready || ac.loading) return;
  ac.loading = true;
  try {
    // 1) IndexedDB 캐시 우선. 바로 쓰고, 서버의 CSV 가 바뀌었는지는 뒤에서 확인한다(기다리지 않는다).
    const cached = await acIdbGet("data");
    if (cached && cached.tags && cached.bigramKeys) {
      useData(cached);
      console.log("태그 자동완성 준비됨 (캐시 " + ac.tags.length + "개)");
      notifyBuilt();
      refreshIfChanged(cached.etag);
      return;
    }
    // 2) 캐시가 없으면 CSV 를 받아 만든다
    console.log("태그 자동완성 데이터 빌드 중... (최초 1회)");
    await buildFromCsv();
    console.log("태그 자동완성 준비됨 (" + ac.tags.length + "개)");
    notifyBuilt();
  } catch (e) {
    console.warn("태그 자동완성 로드 실패:", e);
  } finally {
    ac.loading = false;
  }
}

// ── 검색 ──
const AC_LIMIT = 50;
const HANGUL_RE = /[가-힣]/;
export function acSearch(qRaw) {
  if (!ac.ready) return [];
  const q = qRaw.trim();
  if (!q) return [];
  const out = [];
  if (HANGUL_RE.test(q)) {
    if (q.length < 2) return [];   // 한글 1글자 스킵
    const cand = ac.bigram.get(q.slice(0, 2));
    if (!cand) return [];
    for (let i = 0; i < cand.length; i++) {
      const r = ac.tags[cand[i]];
      if (r.desc.includes(q)) { out.push(r); if (out.length >= AC_LIMIT) break; }
    }
  } else {
    // 영어 prefix(언더스코어/공백 양쪽 정규화)
    const ql = q.toLowerCase().replace(/_/g, " ");
    for (let i = 0; i < ac.tags.length; i++) {
      if (ac.tags[i].tagNorm.startsWith(ql)) {
        out.push(ac.tags[i]); if (out.length >= AC_LIMIT) break;
      }
    }
  }
  return out;
}
