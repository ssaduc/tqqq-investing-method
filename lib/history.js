// TQQQ 일봉 종가 조회: Yahoo → Nasdaq.com → Tiingo 순서. 아직 마감 전인 오늘 봉은 제외.
const NY = 'America/New_York';
function nyParts(ms) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: NY, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const o = {}; f.formatToParts(new Date(ms)).forEach(p => { o[p.type] = p.value; });
  return { date: o.year + '-' + o.month + '-' + o.day, mins: +o.hour * 60 + +o.minute };
}
function completed(bars, nowMs) {
  const ny = nyParts(nowMs);
  return bars.filter(b => b.c > 0 && (b.d < ny.date || (b.d === ny.date && ny.mins >= 16 * 60 + 15)));
}
function parseYahoo(j) {
  const r = j && j.chart && j.chart.result && j.chart.result[0];
  if (!r || !r.timestamp) throw new Error('yahoo 형식 오류');
  const cl = r.indicators.quote[0].close;
  return r.timestamp.map((t, i) => ({ d: nyParts(t * 1000).date, c: cl[i] == null ? null : Math.round(cl[i] * 10000) / 10000 })).filter(b => b.c != null);
}
function parseStooq(csv) {
  const bars = csv.trim().split(/\r?\n/).slice(1).map(l => l.split(',')).map(a => ({ d: a[0], c: parseFloat(a[4]) })).filter(b => /^\d{4}-\d\d-\d\d$/.test(b.d) && b.c > 0);
  if (!bars.length) throw new Error('stooq 형식 오류');
  return bars;
}
// Nasdaq.com 과거 시세 JSON: rows[{date:'12/17/2026', close:'51.51'}], 최신이 앞
function parseNasdaq(j) {
  const rows = j && j.data && j.data.tradesTable && j.data.tradesTable.rows;
  if (!Array.isArray(rows) || !rows.length) throw new Error('nasdaq 형식 오류' + (j && j.status && j.status.bCodeMessage ? ' (' + JSON.stringify(j.status.bCodeMessage).slice(0, 80) + ')' : ''));
  return rows.map(r => {
    const m = String(r.date || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    const c = parseFloat(String(r.close || '').replace(/[$,]/g, ''));
    return m ? { d: m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0'), c } : null;
  }).filter(b => b && b.c > 0).sort((a, b) => (a.d < b.d ? -1 : 1));
}
// Tiingo 일봉 JSON: [{date:'2026-12-17T00:00:00.000Z', close, splitFactor}]. 분할이 있으면 이전 종가를 분할 기준으로 맞춤
function parseTiingo(j) {
  if (!Array.isArray(j) || !j.length) throw new Error('tiingo 형식 오류' + (j && j.detail ? ' (' + String(j.detail).slice(0, 80) + ')' : ''));
  const bars = j.map(r => ({ d: String(r.date || '').slice(0, 10), c: +r.close, f: +r.splitFactor || 1 })).filter(b => /^\d{4}-\d\d-\d\d$/.test(b.d) && b.c > 0).sort((a, b) => (a.d < b.d ? -1 : 1));
  let k = 1;
  for (let i = bars.length - 1; i >= 0; i--) { const f = bars[i].f; bars[i] = { d: bars[i].d, c: Math.round(bars[i].c / k * 10000) / 10000 }; k *= f; }
  return bars;
}
const ymd = ms => new Date(ms).toISOString().slice(0, 10);
async function getJsonUrl(url, headers, ms) {
  const r = await fetch(url, { headers: headers || {}, signal: AbortSignal.timeout(ms || 8000) });
  if (!r.ok) throw new Error('http ' + r.status);
  return r.json();
}
// 가장 최근에 마감했어야 할 미국 거래일 (주말만 고려, 휴일은 무시)
function expectedLastClose(nowMs) {
  const ny = nyParts(nowMs); const t = new Date(ny.date + 'T12:00:00Z');
  if (ny.mins < 16 * 60 + 15 || [0, 6].includes(t.getUTCDay())) { do { t.setUTCDate(t.getUTCDate() - 1); } while ([0, 6].includes(t.getUTCDay())); }
  return t.toISOString().slice(0, 10);
}
const UA = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', accept: 'application/json' };
// 종가 출처: Yahoo(query1) → Yahoo(query2) → Nasdaq.com → Tiingo(TIINGO_API_KEY가 있을 때).
// 최신 거래일 종가가 있는 첫 출처를 쓰고, 모두 늦으면 가장 최근 자료를 씁니다. 실패 이유는 tried에 남깁니다.
async function fetchHistory(ticker, nowMs) {
  const now = nowMs || Date.now(), want = expectedLastClose(now), tried = [];
  const sources = [
    ['Yahoo Finance', async () => parseYahoo(await getJsonUrl('https://query1.finance.yahoo.com/v8/finance/chart/' + ticker + '?range=2y&interval=1d', UA))],
    ['Yahoo Finance (query2)', async () => parseYahoo(await getJsonUrl('https://query2.finance.yahoo.com/v8/finance/chart/' + ticker + '?range=2y&interval=1d', UA))],
    ['Nasdaq.com', async () => parseNasdaq(await getJsonUrl('https://api.nasdaq.com/api/quote/' + ticker + '/historical?assetclass=etf&fromdate=' + ymd(now - 760 * 864e5) + '&todate=' + ymd(now) + '&limit=9999', UA, 12000))],
  ];
  const tk = process.env.TIINGO_API_KEY;
  if (tk) sources.push(['Tiingo', async () => parseTiingo(await getJsonUrl('https://api.tiingo.com/tiingo/daily/' + ticker + '/prices?startDate=' + ymd(now - 760 * 864e5) + '&token=' + encodeURIComponent(tk), { accept: 'application/json' }))]);
  let best = null;
  for (const [name, get] of sources) {
    try {
      const s = completed(await get(), now).slice(-520);
      if (s.length < 30) throw new Error('자료 ' + s.length + '개뿐');
      const last = s[s.length - 1].d;
      tried.push(name + ': ' + last + '까지');
      if (!best || last > best.series[best.series.length - 1].d) best = { series: s, src: name };
      if (last >= want) break;
    } catch (e) { tried.push(name + ': ' + ((e && e.message) || e)); }
  }
  if (!best) { const err = new Error('모든 출처 실패 (' + tried.join(' / ') + ')'); err.tried = tried; throw err; }
  return Object.assign(best, { tried, want, stale: best.series[best.series.length - 1].d < want });
}
// 원/달러 환율 일봉: Yahoo(KRW=X, 거래소 현지 날짜) → 실패 시 Stooq(usdkrw). 양도세 원화 환산용.
function parseYahooFx(j) {
  const r = j && j.chart && j.chart.result && j.chart.result[0];
  if (!r || !r.timestamp) throw new Error('yahoo fx 형식 오류');
  const meta = r.meta || {}, cl = r.indicators.quote[0].close, m = new Map();
  let day = t => new Date((t + (meta.gmtoffset || 0)) * 1000).toISOString().slice(0, 10);
  if (meta.exchangeTimezoneName) { try { const f = new Intl.DateTimeFormat('en-CA', { timeZone: meta.exchangeTimezoneName, year: 'numeric', month: '2-digit', day: '2-digit' }); day = t => f.format(new Date(t * 1000)); } catch (e) {} }
  r.timestamp.forEach((t, i) => { const c = cl[i]; if (c > 0) m.set(day(t), Math.round(c * 100) / 100); });
  return [...m.entries()].map(([d, c]) => ({ d, c })).sort((a, b) => (a.d < b.d ? -1 : 1));
}
// Frankfurter(유럽중앙은행 기준환율): 작년 1월 1일부터, 1년 단위로 나눠 요청
function parseFrankfurter(j) {
  const out = [];
  if (j && j.rates && !Array.isArray(j.rates)) Object.keys(j.rates).forEach(d => { const v = j.rates[d] && j.rates[d].KRW; if (/^\d{4}-\d\d-\d\d$/.test(d) && v > 0) out.push({ d, c: Math.round(v * 100) / 100 }); });
  else if (Array.isArray(j)) j.forEach(r => { if (r && /^\d{4}-\d\d-\d\d$/.test(r.date) && r.rate > 0) out.push({ d: r.date, c: Math.round(r.rate * 100) / 100 }); });
  if (!out.length) throw new Error('frankfurter 형식 오류');
  return out;
}
async function fetchFrankfurter(nowMs) {
  const y = new Date(nowMs || Date.now()).getUTCFullYear(), m = new Map();
  for (const q of [(y - 1) + '-01-01..' + (y - 1) + '-12-31', y + '-01-01..']) {
    const r = await fetch('https://api.frankfurter.dev/v1/' + q + '?base=USD&symbols=KRW');
    if (!r.ok) throw new Error('frankfurter http ' + r.status);
    parseFrankfurter(await r.json()).forEach(b => m.set(b.d, b.c));
  }
  return [...m.entries()].map(([d, c]) => ({ d, c })).sort((a, b) => (a.d < b.d ? -1 : 1));
}
// 원/달러 환율: Yahoo → Frankfurter → Stooq 순으로 시도
async function fetchFx(nowMs) {
  const errs = [], ok = s => s.filter(b => b.c > 500 && b.c < 3000);
  try {
    const r = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/KRW=X?range=2y&interval=1d', { headers: { 'user-agent': 'Mozilla/5.0' } });
    if (!r.ok) throw new Error('yahoo http ' + r.status);
    const s = ok(parseYahooFx(await r.json()));
    if (!s.length) throw new Error('yahoo 빈 자료');
    return { series: s.slice(-520), src: 'Yahoo Finance USD/KRW' };
  } catch (e) { errs.push(e.message); }
  try {
    const s = ok(await fetchFrankfurter(nowMs));
    if (!s.length) throw new Error('frankfurter 빈 자료');
    return { series: s.slice(-520), src: 'Frankfurter (ECB 기준환율)' };
  } catch (e) { errs.push(e.message); }
  try {
    const r = await fetch('https://stooq.com/q/d/l/?s=usdkrw&i=d');
    if (!r.ok) throw new Error('stooq http ' + r.status);
    return { series: ok(parseStooq(await r.text())).slice(-520), src: 'Stooq USD/KRW' };
  } catch (e) { errs.push(e.message); }
  throw new Error('환율 ' + errs.join(', '));
}
module.exports = { fetchHistory, fetchFx, completed, parseYahoo, parseYahooFx, parseFrankfurter, parseStooq, parseNasdaq, parseTiingo, expectedLastClose, nyParts };
