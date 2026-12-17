// Nightly job: download NSE bhavcopies, run the option-buyer screen, write docs/results.json
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';
const R = 0.065, NEED = +process.env.SESSIONS || 60, CACHE = 'data/days.json', OUT = 'docs/results.json';
const HDR = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36', Accept: '*/*', Referer: 'https://www.nseindia.com/' };
const pad = n => String(n).padStart(2, '0'), mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const MON = { Jan:'01',Feb:'02',Mar:'03',Apr:'04',May:'05',Jun:'06',Jul:'07',Aug:'08',Sep:'09',Oct:'10',Nov:'11',Dec:'12' };
const dmy2iso = s => { const [d, m, y] = s.trim().split('-'); return `${y}-${MON[m] || pad(m)}-${pad(d)}`; };
const dte = (a, b) => (new Date(b) - new Date(a)) / 864e5;
const annVol = a => Math.sqrt(Math.max(0, mean(a.map(r => r * r)) - mean(a) ** 2)) * Math.sqrt(252);
const logRets = c => c.map((x, i, a) => i ? Math.log(x.c / a[i - 1].c) : 0).slice(1);

// ---- parsing ----
function unzip(buf) {
  let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip');
  const cd = buf.readUInt32LE(e + 16), method = buf.readUInt16LE(cd + 10), size = buf.readUInt32LE(cd + 20), lh = buf.readUInt32LE(cd + 42);
  const data = buf.subarray(lh + 30 + buf.readUInt16LE(lh + 26) + buf.readUInt16LE(lh + 28), lh + 30 + buf.readUInt16LE(lh + 26) + buf.readUInt16LE(lh + 28) + size);
  return (method === 0 ? data : zlib.inflateRawSync(data)).toString('utf8');
}
function parseCSV(text) {
  const L = text.trim().split(/\r?\n/), h = L[0].split(',').map(s => s.trim());
  return L.slice(1).map(l => { const v = l.split(','), o = {}; h.forEach((k, i) => o[k] = (v[i] || '').trim()); return o; });
}
// ---- Black-Scholes ----
function ncdf(x) { const t = 1 / (1 + 0.2316419 * Math.abs(x)), d = 0.3989423 * Math.exp(-x * x / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; }
function bs(S, K, T, v, call) { const d1 = (Math.log(S / K) + (R + v * v / 2) * T) / (v * Math.sqrt(T)), d2 = d1 - v * Math.sqrt(T);
  return call ? S * ncdf(d1) - K * Math.exp(-R * T) * ncdf(d2) : K * Math.exp(-R * T) * ncdf(-d2) - S * ncdf(-d1); }
function impv(P, S, K, T, call) { let lo = 0.01, hi = 3; if (T <= 0 || P <= bs(S, K, T, lo, call) || P >= bs(S, K, T, hi, call)) return null;
  for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; bs(S, K, T, m, call) > P ? hi = m : lo = m; } return (lo + hi) / 2; }

// ---- reduce raw files ----
function reduceFO(rows, band = 0.12) {
  const fut = {}, chain = {}, atm = {}; let date = '', idx = null;
  for (const r of rows) {
    if (r.FinInstrmTp === 'IDF' && r.TckrSymb === 'NIFTY') { (idx ||= { c: +r.UndrlygPric, oi: 0 }).oi += +r.OpnIntrst; continue; }
    const t = r.FinInstrmTp; if (t !== 'STF' && t !== 'STO') continue;
    date = r.TradDt; const s = r.TckrSymb;
    if (t === 'STF') { (fut[s] ||= { oi: 0, lot: +r.NewBrdLotQty }).oi += +r.OpnIntrst; continue; }
    const S = +r.UndrlygPric, K = +r.StrkPric, p = +r.ClsPric || +r.SttlmPric;
    if (!p || Math.abs(K / S - 1) > band) continue;
    (chain[s] ||= []).push([r.XpryDt, K, r.OptnTp === 'CE' ? 1 : 0, p, +r.OpnIntrst, S, +r.TtlNbOfTxsExctd || 0, +r.HghPric || p, +r.LwPric || p]);
  }
  for (const s in chain) {
    const exps = [...new Set(chain[s].map(o => o[0]))].sort();
    chain[s] = chain[s].filter(o => exps.indexOf(o[0]) < 3);
    const ex = exps.find(e => dte(date, e) >= 7); if (!ex) continue;
    const rows = chain[s].filter(o => o[0] === ex), S = rows[0][5];
    const K = rows.reduce((b, o) => Math.abs(o[1] - S) < Math.abs(b - S) ? o[1] : b, rows[0][1]);
    const ivs = rows.filter(o => o[1] === K).map(o => impv(o[3], S, K, dte(date, ex) / 365, o[2])).filter(Boolean);
    if (ivs.length) atm[s] = mean(ivs);
  }
  return { date, fo: { fut, chain, atm, idx } };
}
function reduceCM(rows) {
  const cm = {}; let date = '';
  for (const r of rows) { if (r.SERIES !== 'EQ') continue; date = dmy2iso(r.DATE1);
    cm[r.SYMBOL] = { c: +r.CLOSE_PRICE, h: +r.HIGH_PRICE, l: +r.LOW_PRICE, v: +r.TTL_TRD_QNTY, dq: +r.DELIV_QTY || 0, dp: +r.DELIV_PER || 0 }; }
  return { date, cm };
}
const days = fs.existsSync(CACHE) ? JSON.parse(fs.readFileSync(CACHE, 'utf8')) : {};
function ingest(text) {
  const rows = parseCSV(text), h = Object.keys(rows[0] || {});
  const part = h.includes('FinInstrmTp') ? reduceFO(rows) : h.includes('DELIV_PER') ? reduceCM(rows) : null;
  if (!part?.date) throw new Error('unrecognised file'); Object.assign(days[part.date] ||= {}, part); return part.date;
}
async function get(url) { for (let i = 0; i < 2; i++) { try { const r = await fetch(url, { headers: HDR }); if (r.ok) return Buffer.from(await r.arrayBuffer()); if (r.status === 404) return null; } catch {} await new Promise(z => setTimeout(z, 1500)); } return null; }

// ---- screen ----
function stepOne(cm, oi) {
  const n = cm.length, t = cm[n - 1], prior = cm.slice(n - 21, n - 1);
  const hi = Math.max(...prior.map(x => x.h)), lo = Math.min(...prior.map(x => x.l)), volX = t.v / mean(prior.map(x => x.v));
  const trend = t.c > hi && volX > 1.2 ? 1 : t.c < lo && volX > 1.2 ? -1 : 0;
  const dpAvg = mean(prior.map(x => x.dp)), dqX = t.dq / (mean(prior.map(x => x.dq)) || 1), deliv = dqX >= 1.5 && t.dp >= 0.7 * dpAvg;
  const k = n - 4, pc = t.c / cm[k].c - 1, oc = oi[n - 1] / oi[k] - 1, fb = oc > 0.05 ? Math.sign(pc) : 0;
  const fbTxt = oc > 0.05 ? (pc > 0 ? 'Long buildup' : 'Short buildup') : oc < -0.05 ? (pc > 0 ? 'Short covering' : 'Long unwinding') : 'Flat OI';
  const dir = trend || fb, agree = dir ? (fb === dir) + (trend === dir) + (deliv && Math.sign(t.c - cm[n - 2].c) === dir) : 0;
  return { t, volX, trend, dpAvg, dqX, deliv, pc, fb, fbTxt, dir, agree };
}
function market(ds) {
  const ix = ds.map(d => d.fo.idx).filter(Boolean), n = ix.length; if (n < 21) return null;
  const c = ix[n - 1].c, prior = ix.slice(n - 21, n - 1).map(x => x.c);
  return { c, pc: c / ix[n - 4].c - 1, pc20: c / ix[n - 21].c - 1, oc: ix[n - 1].oi / ix[n - 4].oi - 1, trend: c > Math.max(...prior) ? 1 : c < Math.min(...prior) ? -1 : 0, above: c > mean(prior) };
}
// Bull call / bear put debit spread: buy the ATM option, sell one typical move away (nearest listed strike)
function pickSpread(rows, o, S, typ, isCall, lot, sg, td) {
  const target = isCall ? S * (1 + typ) : S * (1 - typ), cand = rows.filter(x => isCall ? x[1] > o[1] : x[1] < o[1]);
  if (!cand.length) return null;
  const sh = cand.reduce((b, x) => Math.abs(x[1] - target) < Math.abs(b[1] - target) ? x : b), debit = o[3] - sh[3], maxP = Math.abs(sh[1] - o[1]) - debit;
  if (debit <= 0 || maxP <= 0 || sh[3] <= 0) return null;
  const T = td / 252, pAbove = B => 1 - ncdf((Math.log(B / S) + 0.5 * sg * sg * T) / (sg * Math.sqrt(T)));
  const bePx = isCall ? o[1] + debit : o[1] - debit, be = isCall ? bePx / S - 1 : 1 - bePx / S;
  return { Ks: sh[1], ps: sh[3], debit, cost: debit * lot, maxP, maxPL: maxP * lot, rr: maxP / debit, be, beRatio: be / typ,
    pBE: isCall ? pAbove(bePx) : 1 - pAbove(bePx), pMax: isCall ? pAbove(sh[1]) : 1 - pAbove(sh[1]), saving: 1 - debit / o[3], tradesS: sh[6], oiS: sh[4] / lot };
}
function screen(ds) {
  const last = ds.at(-1), mk = market(ds), stocks = [];
  for (const s in last.fo.fut) {
    const ser = ds.filter(d => d.cm[s] && d.fo.fut[s]), n = ser.length; if (n < 21 || !last.cm[s]) continue;
    const cm = ser.map(d => d.cm[s]), st = stepOne(cm, ser.map(d => d.fo.fut[s].oi));   // stocks with no bias are kept too, so starred names never disappear
    const hv = annVol(logRets(cm.slice(n - 21)));
    const hvClean = n >= 24 ? annVol(logRets(cm.slice(n - 24, n - 3)).sort((a, b) => Math.abs(a) - Math.abs(b)).slice(0, -1)) : null;
    const hvRef = hvClean ? Math.min(hv, hvClean) : hv;
    const ivs = ser.map(d => d.fo.atm[s]).filter(Boolean), iv = last.fo.atm[s], prevIv = ivs.slice(-6, -1);
    const isCall = st.dir > 0 ? 1 : 0, lot = last.fo.fut[s].lot, ch = last.fo.chain[s] || [], opts = [];
    for (const ex of !st.dir ? [] : [...new Set(ch.map(o => o[0]))].sort().filter(e => dte(last.date, e) >= 7)) {
      const rows = ch.filter(o => o[0] === ex && o[2] === isCall); if (!rows.length) continue;
      const S = rows[0][5], o = rows.reduce((b, o) => Math.abs(o[1] - S) < Math.abs(b[1] - S) ? o : b);
      const oiv = impv(o[3], S, o[1], dte(last.date, ex) / 365, isCall);
      const hist = ser.slice(-6).map(d => { const q = d.fo.chain?.[s]?.find(x => x[0] === ex && x[1] === o[1] && x[2] === isCall); return q ? impv(q[3], q[5], q[1], dte(d.date, ex) / 365, isCall) : null; });
      const prev = hist.slice(0, -1).filter(Boolean), td = Math.max(1, Math.round(dte(last.date, ex) * 5 / 7)), typ = hvRef * Math.sqrt(td / 252);
      opts.push({ ex, td, K: o[1], type: isCall ? 'CE' : 'PE', p: o[3], cost: o[3] * lot, iv: oiv, ivSpike: oiv && prev.length >= 3 ? oiv > mean(prev) * 1.15 : null,
        be: isCall ? (o[1] + o[3]) / S - 1 : 1 - (o[1] - o[3]) / S, typ, lot, stale: !!(oiv && iv && oiv < 0.6 * iv), spread: pickSpread(rows, o, S, typ, isCall, lot, hvRef, td), trades: o[6], oiLots: o[4] / lot });
    }
    stocks.push({ s, dir: st.dir, fbTxt: st.fbTxt, fb: st.fb, trend: st.trend, volX: st.volX, dqX: st.dqX, dp: st.t.dp, dpAvg: st.dpAvg, deliv: st.deliv, agree: st.agree,
      rs: mk ? st.pc - mk.pc : null, rs20: mk && n >= 21 ? (cm[n - 1].c / cm[n - 21].c - 1) - mk.pc20 : null, hv: hvRef, hvRaw: hv, atmIv: iv || null, atmSpike: !!iv && prevIv.length >= 3 && iv > mean(prevIv) * 1.15,
      ivRank: iv && ivs.length >= 10 ? (iv - Math.min(...ivs)) / ((Math.max(...ivs) - Math.min(...ivs)) || 1) : null,
      pxSpike: Math.abs(st.pc) > 2.5 * hv * Math.sqrt(3 / 252), opts });
  }
  return { mk, stocks };
}
function backtest(ds) {
  const out = {}, H = [5, 10]; if (ds.length < 31) return null;
  for (const s in ds.at(-1).fo.fut) {
    const ser = ds.filter(d => d.cm[s] && d.fo.fut[s]), cm = ser.map(d => d.cm[s]), oi = ser.map(d => d.fo.fut[s].oi);
    for (let e = 21; e < cm.length - 5; e++) { const st = stepOne(cm.slice(0, e), oi.slice(0, e)); if (!st.dir) continue;
      for (const h of H) if (e - 1 + h < cm.length) (out[`${st.agree}|${h}`] ||= []).push(st.dir * (cm[e - 1 + h].c / cm[e - 1].c - 1)); }
  }
  return [3, 2, 1].flatMap(a => H.map(h => { const v = out[`${a}|${h}`] || [];
    return { agree: a, hold: h, n: v.length, avg: v.length ? mean(v) : null, right: v.length ? v.filter(x => x > 0).length / v.length : null, big: v.length ? v.filter(x => x >= 0.03).length / v.length : null }; }));
}

// ---- option trade simulator: shared by the weekly backtest and the nightly live scorecard ----
const SIM = { COST: 0.015, MINT: 50, MINOI: 100, STOP: 0.65, TARGET: 1.6, HOLD: 10 };
const priceMap = day => { const px = new Map(); for (const s in day.fo.chain) for (const r of day.fo.chain[s]) px.set(`${s}|${r[0]}|${r[1]}|${r[2]}`, r); return px; };
function engine(state = { open: [], done: [] }) {
  const { COST, MINT, MINOI, STOP, TARGET, HOLD } = SIM, { open, done } = state;
  const mark = (c, tr) => c.reduce((a, x, j) => a + tr.legs[j].w * x, 0), gross = c => c.reduce((a, x) => a + Math.abs(x), 0);
  function finish(tr) {
    const eEff = mark(tr.ec, tr) + COST * gross(tr.ec); if (eEff <= 0) return;
    const ret = c => Math.max(0, mark(c, tr) - COST * gross(c)) / eEff - 1, at = k => tr.path[k].c;   // a worthless position costs no exit fee
    const mS = tr.ec.reduce((a, _, j) => a + (tr.legs[j].w > 0 ? tr.eh[j] : -tr.el[j]), 0), eS = mS + COST * gross(tr.ec);
    let rs = null; const lo0 = STOP * tr.mark0, hi0 = TARGET * tr.mark0;
    for (const p of tr.path) { const lo = tr.legs.length === 1 ? p.l[0] : mark(p.c, tr), hi = tr.legs.length === 1 ? p.h[0] : mark(p.c, tr);
      if (lo <= lo0) { rs = (lo0 * (1 - COST)) / eEff - 1; break; } if (hi >= hi0) { rs = (hi0 * (1 - COST)) / eEff - 1; break; } }
    const r10 = ret(at(HOLD - 1));
    done.push({ s: tr.s, sig: tr.sig, kind: tr.kind, variant: tr.variant, agree: tr.agree, ratio: tr.ratio, beR: tr.beR, al: tr.al, rsk: tr.rsk,
      r5: ret(at(4)), r10, rs: rs ?? r10, rS: Math.max(0, mark(at(HOLD - 1), tr) - COST * gross(at(HOLD - 1))) / eS - 1 });
  }
  function advance(px) {
    for (let i = open.length - 1; i >= 0; i--) {
      const tr = open[i], rows = tr.legs.map(l => px.get(l.key));
      if (!tr.on) {                                                // entry session: the next close after the signal
        if (rows.some(r => !r || r[6] < MINT)) { open.splice(i, 1); continue; }
        Object.assign(tr, { on: true, ec: rows.map(r => r[3]), eh: rows.map(r => r[7] ?? r[3]), el: rows.map(r => r[8] ?? r[3]), path: [] }); tr.mark0 = mark(tr.ec, tr); continue;
      }
      const prev = tr.path.at(-1)?.c || tr.ec, c = rows.map((r, j) => r ? r[3] : prev[j]);
      tr.path.push({ c, h: rows.map((r, j) => r ? r[7] ?? r[3] : c[j]), l: rows.map((r, j) => r ? r[8] ?? r[3] : c[j]) });
      if (tr.path.length === HOLD) { finish(tr); open.splice(i, 1); }
    }
  }
  // Register today's suggestions (the screen's single options and debit spreads); they enter at the next close
  function signal(day, scr, minAgree = 1) {
    for (const st of scr.stocks) {
      if (!st.dir || st.agree < minAgree || st.pxSpike) continue;
      const al = scr.mk ? (st.dir > 0 ? scr.mk.above : !scr.mk.above) : null, rsk = st.rs20 != null ? st.dir * st.rs20 > 0 : null;
      for (const [variant, minD] of [['short', 15], ['long', 35]]) {
        const o = st.opts.find(o => dte(day.date, o.ex) >= minD) || st.opts.at(-1);
        if (!o || o.stale || o.trades < MINT || o.oiLots < MINOI || (o.ivSpike ?? st.atmSpike)) continue;
        const ic = st.dir > 0 ? 1 : 0, key = K => `${st.s}|${o.ex}|${K}|${ic}`, ivU = o.iv || st.atmIv;
        const base = { s: st.s, sig: day.date, variant, agree: st.agree, ratio: ivU ? ivU / st.hv : null, beR: o.be / o.typ, al, rsk };
        open.push({ ...base, kind: 'single', legs: [{ key: key(o.K), w: 1 }] });
        if (o.spread && o.spread.tradesS >= MINT && o.spread.oiS >= MINOI) open.push({ ...base, kind: 'spread', legs: [{ key: key(o.K), w: 1 }, { key: key(o.spread.Ks), w: -1 }] });
      }
    }
  }
  return { open, done, advance, signal };
}
function buildGroups(done) {
  const stats = a => { if (!a.length) return null; const srt = [...a].sort((x, y) => x - y), w = a.filter(x => x > 0), l = a.filter(x => x <= 0);
    return { avg: mean(a), med: srt[srt.length >> 1], win: w.length / a.length, wl: w.length && l.length ? mean(w) / Math.abs(mean(l)) : null, big: a.filter(x => x < -0.5).length / a.length, worst: srt[0] }; };
  const grp = (section, name, pred) => { const t = done.filter(pred); return { section, name, n: t.length, h5: stats(t.map(x => x.r5)), h10: stats(t.map(x => x.r10)), st: stats(t.map(x => x.rs)), stress: stats(t.map(x => x.rS)) }; };
  const groups = [], V = { short: 'expiry 15d+', long: 'expiry 25 trading days+' }, A = [['3/3', x => x.agree === 3], ['2/3 or better', x => x.agree >= 2], ['any signal', x => x.agree >= 1]];
  for (const kind of ['single', 'spread']) for (const v of ['short', 'long']) for (const [an, ap] of A)
    groups.push(grp('Signal strength', `${kind === 'single' ? 'Single option' : 'Debit spread'} · ${V[v]} · ${an}`, x => x.kind === kind && x.variant === v && ap(x)));
  for (const v of ['short', 'long']) {
    const base = x => x.kind === 'single' && x.variant === v && x.agree >= 2;
    for (const [nm, f] of [['IV/HV under 1.0', r => r < 1], ['IV/HV 1.0 to 1.2', r => r >= 1 && r < 1.2], ['IV/HV over 1.2', r => r >= 1.2]])
      groups.push(grp('Option cheapness (single, 2/3+)', `${nm} · ${V[v]}`, x => base(x) && x.ratio != null && f(x.ratio)));
    for (const [nm, f] of [['Breakeven ≤0.5× typical', r => r <= 0.5], ['Breakeven 0.5 to 0.8×', r => r > 0.5 && r <= 0.8], ['Breakeven over 0.8×', r => r > 0.8]])
      groups.push(grp('Breakeven vs typical move (single, 2/3+)', `${nm} · ${V[v]}`, x => base(x) && f(x.beR)));
    for (const [nm, f] of [['With Nifty trend', x => x.al === true], ['Against Nifty trend', x => x.al === false], ['Outperforming Nifty (20d)', x => x.rsk === true],
      ['Not outperforming Nifty', x => x.rsk === false], ['With trend and outperforming', x => x.al === true && x.rsk === true]])
      groups.push(grp('Market trend and relative strength (single, 2/3+)', `${nm} · ${V[v]}`, x => base(x) && f(x)));
  }
  return groups;
}
const roundNum = (k, v) => typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v;
async function runBacktest() {
  const N = +process.env.BT_SESSIONS || 250, hist = [], eng = engine();
  async function* source() {
    if (local) { for (const k of Object.keys(days).sort()) if (days[k].fo && days[k].cm) yield days[k]; return; }
    const end = Date.now() + 5.5 * 3600e3, d = new Date(end); d.setUTCDate(d.getUTCDate() - Math.ceil(N * 7 / 5) - 12);
    for (; d.getTime() <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      if ([0, 6].includes(d.getUTCDay())) continue;
      const y = d.getUTCFullYear(), m = pad(d.getUTCMonth() + 1), dd = pad(d.getUTCDate());
      const fo = await get(`https://nsearchives.nseindia.com/content/fo/BhavCopy_NSE_FO_0_0_0_${y}${m}${dd}_F_0000.csv.zip`);
      const cm = fo && await get(`https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_${dd}${m}${y}.csv`);
      if (!fo || !cm) continue;
      const a = reduceFO(parseCSV(unzip(fo))), b = reduceCM(parseCSV(cm.toString('utf8')));
      for (const k in b.cm) if (!a.fo.fut[k]) delete b.cm[k];          // keep F&O stocks only
      yield { date: a.date, fo: a.fo, cm: b.cm };
      await new Promise(z => setTimeout(z, 250));
    }
  }
  for await (const day of source()) {
    hist.push(day); if (hist.length > 7) hist[hist.length - 8].fo.chain = {};
    eng.advance(priceMap(day));
    if (hist.length >= 26) eng.signal(day, screen(hist.slice(-80)));
  }
  if (!eng.done.length) { console.error('No completed trades. Not enough sessions, or the downloads failed.'); process.exit(1); }
  fs.mkdirSync('docs', { recursive: true });
  fs.writeFileSync('docs/backtest.json', JSON.stringify({ generated: new Date().toISOString(), sessions: hist.length, first: hist[0].date, last: hist.at(-1).date, trades: eng.done.length,
    assumptions: { cost: SIM.COST, stop: SIM.STOP, target: SIM.TARGET, minTrades: SIM.MINT, minOi: SIM.MINOI }, groups: buildGroups(eng.done) }, roundNum));
  console.log(`backtest: ${eng.done.length} completed trades over ${hist.length} sessions -> docs/backtest.json`);
}
const localIdx = process.argv.indexOf('--local'), local = localIdx > 0;
if (process.argv.includes('--backtest')) {
  if (local) { const dir = process.argv[localIdx + 1]; for (const f of fs.readdirSync(dir)) { try { const b = fs.readFileSync(path.join(dir, f)); ingest(f.toLowerCase().endsWith('.zip') ? unzip(b) : b.toString('utf8')); } catch {} } }
  await runBacktest(); process.exit(0);
}
// ---- main ----
const inbox = local ? process.argv[localIdx + 1] : 'inbox';
let nIn = 0;
if (fs.existsSync(inbox)) for (const f of fs.readdirSync(inbox)) { if (f.startsWith('.')) continue;
  try { const b = fs.readFileSync(path.join(inbox, f)); ingest(f.toLowerCase().endsWith('.zip') ? unzip(b) : b.toString('utf8')); nIn++; } catch (e) { console.warn('skip', f, e.message); } }
if (nIn) console.log(`imported ${nIn} files from ${inbox}`);
if (!local) {
  const d = new Date(Date.now() + 5.5 * 3600e3); let have = 0, tried = 0, fails = 0;
  for (let i = 0; i < NEED * 1.6 + 15 && have < NEED; i++, d.setUTCDate(d.getUTCDate() - 1)) {
    if ([0, 6].includes(d.getUTCDay())) continue;
    const y = d.getUTCFullYear(), m = pad(d.getUTCMonth() + 1), dd = pad(d.getUTCDate()), iso = `${y}-${m}-${dd}`, c = days[iso];
    if (c?.fo && c?.cm) { have++; continue; }
    tried++;
    const fo = c?.fo ? 1 : await get(`https://nsearchives.nseindia.com/content/fo/BhavCopy_NSE_FO_0_0_0_${y}${m}${dd}_F_0000.csv.zip`);
    const cm = c?.cm ? 1 : fo && await get(`https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_${dd}${m}${y}.csv`);
    if (!fo || !cm) { fails++; continue; }   // holiday, or not yet published
    if (fo !== 1) ingest(unzip(fo)); if (cm !== 1) ingest(cm.toString('utf8'));
    have++; await new Promise(z => setTimeout(z, 300));
  }
  console.log(`downloaded ${tried - fails}/${tried} missing days, ${have} sessions in total`);
}
const dates = Object.keys(days).filter(k => days[k].fo && days[k].cm).sort().slice(-NEED);
for (const k of Object.keys(days)) if (!dates.includes(k)) delete days[k];
dates.slice(0, -6).forEach(k => { days[k].fo.chain = {}; });          // chains are only needed for the last 6 sessions
fs.mkdirSync('data', { recursive: true }); fs.writeFileSync(CACHE, JSON.stringify(days));
if (dates.length < 21) { console.error(`Only ${dates.length} sessions available (need 21). NSE may be blocking the download: put bhavcopy files in the inbox/ folder and rerun.`); process.exit(1); }
const ds = dates.map(k => days[k]), { mk, stocks } = screen(ds);
fs.mkdirSync('docs', { recursive: true });
fs.writeFileSync(OUT, JSON.stringify({ asOf: ds.at(-1).date, generated: new Date().toISOString(), sessions: ds.length, first: ds[0].date, market: mk, stocks, backtest: backtest(ds) },
  (k, v) => typeof v === 'number' ? Math.round(v * 1e5) / 1e5 : v));
console.log(`wrote ${OUT}: ${stocks.length} stocks (${stocks.filter(x => x.dir).length} with a bias), as of ${ds.at(-1).date}`);

// ---- live scorecard: log today's suggestions before the outcome is known, then mark them to market ----
const SC = 'log/scorecard-state.json', prior = fs.existsSync(SC) ? JSON.parse(fs.readFileSync(SC, 'utf8')) : null;
const eng = engine(prior ? { open: prior.open, done: prior.done } : undefined);
for (let i = prior ? ds.findIndex(d => d.date > prior.lastDate) : ds.length - 1; i >= 0 && i < ds.length; i++) {
  if (!Object.keys(ds[i].fo.chain).length) continue;                 // older than the 6 sessions of option prices we keep
  eng.advance(priceMap(ds[i])); eng.signal(ds[i], screen(ds.slice(0, i + 1)), 2);
}
fs.mkdirSync('log', { recursive: true });
fs.writeFileSync(SC, JSON.stringify({ since: prior?.since || ds.at(-1).date, lastDate: ds.at(-1).date, open: eng.open, done: eng.done }, roundNum));
fs.writeFileSync('docs/scorecard.json', JSON.stringify({ since: prior?.since || ds.at(-1).date, updated: ds.at(-1).date, open: eng.open.length, completed: eng.done.length,
  assumptions: { cost: SIM.COST, stop: SIM.STOP, target: SIM.TARGET, minTrades: SIM.MINT, minOi: SIM.MINOI }, groups: buildGroups(eng.done).filter(g => g.n > 0) }, roundNum));
console.log(`scorecard: ${eng.open.length} open, ${eng.done.length} completed`);
