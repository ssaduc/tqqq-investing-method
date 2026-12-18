const { getJson, setJson } = require('../lib/redis');
const { authorized } = require('../lib/auth');
const { fetchHistory, fetchFx } = require('../lib/history');
const KEY = 'vt:prices', FXKEY = 'vt:fx';

// GET: 저장된 TQQQ 종가와 원/달러 환율. ?refresh=1: 둘 다 새로 가져와 저장 (Vercel Cron도 이 경로를 부릅니다)
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!authorized(req)) return res.status(401).json({ error: 'unauthorized' });
  try {
    const refresh = (req.query && req.query.refresh) || /[?&]refresh=1/.test(req.url || '');
    let doc = (await getJson(KEY)) || { series: [], src: '', updatedAt: '' };
    let fx = await getJson(FXKEY);
    const out = {};
    if (refresh) {
      const now = new Date().toISOString();
      const [h, f] = await Promise.allSettled([fetchHistory('TQQQ'), fetchFx()]);
      if (h.status === 'fulfilled') {
        doc = { series: h.value.series, src: h.value.src, updatedAt: now }; await setJson(KEY, doc);
        out.tried = h.value.tried;
        if (h.value.stale) { out.stale = h.value.want; console.warn('[prices] 최신 종가 없음, 기대 ' + h.value.want + ': ' + h.value.tried.join(' / ')); }
      } else {
        out.error = String((h.reason && h.reason.message) || h.reason);
        console.error('[prices] 종가 갱신 실패: ' + out.error);
      }
      if (f.status === 'fulfilled') { fx = { series: f.value.series, src: f.value.src, updatedAt: now }; await setJson(FXKEY, fx); }
      else { out.fxError = String((f.reason && f.reason.message) || f.reason); console.error('[prices] 환율 갱신 실패: ' + out.fxError); }
    }
    return res.status(200).json(Object.assign({}, doc, { fx: fx || null }, out));
  } catch (e) {
    console.error('[prices] 오류: ' + String((e && e.message) || e));
    return res.status(500).json({ error: String(e.message || e) });
  }
};
