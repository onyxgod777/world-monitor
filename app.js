/* ═══════════════════════════════════════════════════════════
   WORLD MONITOR — app.js
   Real live feeds where easy (crypto markets, world clocks, news
   RSS via CORS proxy). Heuristic/illustrative panels are labelled.
   Every fetch degrades gracefully to a fallback so the dashboard
   always renders. Refresh cycle: clocks 1s, crypto 60s, news 2m.
   ═══════════════════════════════════════════════════════════ */

'use strict';

const $ = (s, r=document) => r.querySelector(s);
const $$ = (s, r=document) => Array.from(r.querySelectorAll(s));

/* ───────── helpers ───────── */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const mono = (n, d=2) => Number(n).toLocaleString('en-US', {minimumFractionDigits:d, maximumFractionDigits:d});
const signed = n => (n>0?'+':'') + mono(n);
const clsDelta = n => n>0?'up':(n<0?'dn':'flat');
const pct = n => (n>0?'+':'') + mono(n,2) + '%';

// Robust feed-date parsing + age label. Feed dates come in two formats:
//  - RFC822 GMT from live RSS  ("Sat, 05 Sep 2026 21:16:33 GMT")
//  - naive "YYYY-MM-DD HH:MM:SS" from rss2json (which is GMT under the hood)
// Date.parse on the naive form is browser-dependent; normalize it to UTC. If a
// date cannot be parsed at all we return NaN — callers must NEVER treat that as
// "now": an undatable item is shown with no age and ranked as oldest, not fresh.
function parseTs(pub){
  if(!pub) return NaN;
  const p = String(pub).trim();
  let t = Date.parse(p);
  if(isNaN(t)){
    const m = p.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)/);
    if(m) t = Date.parse(m[1] + 'T' + m[2] + 'Z');   // treat naive feed time as UTC/GMT
  }
  return t; // may still be NaN -> caller ranks it oldest, no "now"
}
function agoLabel(ts, now){
  if(!(ts > 0)) return '';                 // unknown age -> show nothing, never 'now'
  const ago = Math.max(0, Math.round((now - ts) / 60000));
  return ago < 1 ? 'now' : (ago < 60 ? ago + 'm' : Math.round(ago / 60) + 'h');
}

const PROXIES = [
  'https://api.allorigins.win/raw?url=',
  'https://api.codetabs.com/v1/proxy?quest=',
  'https://api.corsproxy.io/?url=',
  'https://test.cors.workers.dev/?url=',
  'https://cors.eu.org/',
  'https://api.cors.lol/?url=',
];
// remember the first proxy that works this session
let _activeProxy = 0;
async function fetchTimeout(url, ms=5000, opts){
  const ctl = new AbortController();
  const t = setTimeout(()=>ctl.abort(), ms);
  try{ return await fetch(url, Object.assign({signal:ctl.signal}, opts||{})); }
  finally{ clearTimeout(t); }
}
async function proxied(url){
  const target = encodeURIComponent(url);
  // Fire all proxies in parallel and resolve on the FIRST success, so a slow or
  // dead proxy can't stall the dashboard and a working one answers immediately.
  return new Promise((resolve,reject)=>{
    let settled=0; let lastErr;
    for(let i=0;i<PROXIES.length;i++){
      (async (idx)=>{
        try{
          const res = await fetchTimeout(PROXIES[idx]+target, 4200);
          if(!res.ok) throw new Error('proxy '+idx+' '+res.status);
          _activeProxy=idx; resolve(res);
        }catch(e){
          lastErr=e;
          if(++settled===PROXIES.length) reject(lastErr||new Error('no proxy'));
        }
      })(i);
    }
  });
}

/* ───────── app state ───────── */
const S = { coins: [], news: [], online: false, lastFetch: 0 };

/* ══════════════ 0. SETTINGS (localStorage, client-side only) ══════════════ */
// Every option lives in the browser — no account, no backend, nothing to sync.
// Display options are applied as classes on <body>; content and map-layer options
// are read directly by the render functions, so flipping one never has to re-fetch
// anything. This block is deliberately first so SET exists before any render runs.
const SETTINGS_KEY = 'wm_settings_v1';
const SETTINGS_DEFS = [
  { group:'Display', opts:[
    { k:'fx',     lab:'HUD effects',     hint:'Corner brackets, glows and the header scan sweep' },
    { k:'motion', lab:'Motion',          hint:'Animated live pulse and scrolling market ticker' },
    { k:'grid',   lab:'Grid backdrop',   hint:'44px technical grid behind the panels' },
    { k:'dense',  lab:'Compact density', hint:'Tighter feed, alert and tile spacing' },
  ]},
  { group:'Intel sources', opts:[
    { k:'tg',     lab:'Telegram',    hint:'Public channel previews · unverified first reports' },
    { k:'reddit', lab:'Reddit',      hint:'Public subreddit feeds · unverified first reports' },
    { k:'x',      lab:'X / Twitter', hint:'Public timeline widget — cached per handle' },
  ]},
  { group:'World panels', opts:[
    { k:'clocks',   lab:'World clocks on the map', hint:'City pins with live local time on the 2D map and the 3D globe, plus the day/night line' },
    { k:'worldpop', lab:'World population',        hint:'Live ticking estimate from the World Bank figure + its published growth rate' },
  ]},
  { group:'Market panels', opts:[
    { k:'penny',  lab:'Penny stocks',       hint:'Live sub-$5 US + Canadian listings from the TradingView scanner' },
  ]},
  { group:'Map layers', opts:[
    { k:'quakes', lab:'Seismic activity',   hint:'Live USGS — dashed magnitude rings, M2.5+' },
    { k:'floods', lab:'Flood alerts',       hint:'Live GDACS global events + NOAA/NWS US warnings' },
    { k:'outbreaks', lab:'Outbreak reports', hint:'Live WHO Disease Outbreak News bulletins' },
    { k:'amber',  lab:'Missing-child alerts', hint:'NCMEC alert cases (US-anchored registry) — map pins and the Alerts panel' },
    { k:'flights', lab:'Aircraft (flight radar)', hint:'Live aircraft positions from the adsb.lol community network, sampled worldwide. A snapshot, not a real-time feed — free ADS-B APIs do not allow browser access.' },
    { k:'iss',    lab:'ISS tracker',        hint:'Live International Space Station — orbit track, visibility footprint' },
  ]},
];
const SETTINGS_SEGS = [
  { k:'view',    lab:'Default view',    hint:'Section shown when the page opens', vals:[
      ['markets','Markets'],['intel','Intel'],['prophecy','Prophecy'],['gematria','Gematria'],['world','World'],['alerts','Alerts'] ] },
  { k:'clock24', lab:'Clock format',    hint:'World clocks and the UTC readout', vals:[
      [true,'24h'],[false,'12h'] ] },
  { k:'refresh', lab:'Intel refresh',   hint:'How often the feed re-reads the snapshot', vals:[
      [0,'Off'],[120000,'2 min'],[300000,'5 min'],[900000,'15 min'] ] },
  { k:'mapMode', lab:'World map view',  hint:'2D map or 3D rotating globe', vals:[
      ['2d','2D map'],['3d','3D globe'] ] },
];
const SETTINGS_DEFAULTS = { fx:true, motion:true, grid:true, dense:false,
  tg:true, reddit:true, x:true, quakes:true, floods:true, outbreaks:true, amber:true, iss:true, penny:true,
  flights:true,
  clocks:true, worldpop:true,
  regions:[], view:'markets', clock24:true, refresh:120000, mapMode:'2d' };
let SET = (function(){
  try{ return Object.assign({}, SETTINGS_DEFAULTS, JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')); }
  catch(e){ return Object.assign({}, SETTINGS_DEFAULTS); }   // corrupt/blocked storage -> defaults
})();
function saveSettings(){ try{ localStorage.setItem(SETTINGS_KEY, JSON.stringify(SET)); }catch(e){} }
// a platform toggle silences that whole source (region tag doubles as the platform id)
function platformEnabled(region){
  if(region === 'TELEGRAM') return !!SET.tg;
  if(region === 'REDDIT')   return !!SET.reddit;
  if(region === 'X')        return !!SET.x;
  return true;
}
function regionOptions(){
  return [...new Set(NEWS_FEEDS.map(f=>f.region).concat(['TELEGRAM','REDDIT','X']))];
}
let _refreshTimer = null;
function restartRefresh(){
  if(_refreshTimer){ clearInterval(_refreshTimer); _refreshTimer = null; }
  if(SET.refresh > 0) _refreshTimer = setInterval(loadNews, SET.refresh);
}
function applySettings(){
  const b = document.body;
  b.classList.toggle('fx-off',     !SET.fx);
  b.classList.toggle('motion-off', !SET.motion);
  b.classList.toggle('grid-off',   !SET.grid);
  b.classList.toggle('dense',      !!SET.dense);
  try{ loadNews(); }catch(e){ /* panel not built yet */ }
  try{ if(_map) updateMapSignals(); }catch(e){}

  try{
    const cc = $('#clockcard'); if(cc) cc.hidden = !SET.clocks;
    if(!SET.clocks) clearMapClocks(); else renderMapClocks();
    const wp = $('#worldpopcard'); if(wp) wp.hidden = !SET.worldpop;
  }catch(e){}
  try{ renderAmber(); }catch(e){ /* panel not built yet */ }
  try{
    const pc = $('#pennycard'); if(pc) pc.hidden = !SET.penny;
    if(SET.penny && !_pennyTimer) _pennyTimer = setInterval(loadPenny, 120000);
    if(!SET.penny && _pennyTimer){ clearInterval(_pennyTimer); _pennyTimer = null; }
  }catch(e){}
  // reflect the saved world-map mode (initialise the globe only when it is on-screen)
  try{
    const is3 = SET.mapMode === '3d';
    const worldActive = $('#view-world') && $('#view-world').classList.contains('is-active');
    if(is3 && worldActive){
      setMapMode('3d');
    }else{
      const gb = $('#globebox'); if(gb) gb.hidden = !is3;
      const two = $('#worldmap'); if(two) two.style.display = is3 ? 'none' : '';
      const b2 = $('#map2dBtn'), b3 = $('#map3dBtn');
      if(b2){ b2.classList.toggle('is-on', !is3); b2.setAttribute('aria-pressed', String(!is3)); }
      if(b3){ b3.classList.toggle('is-on', is3);  b3.setAttribute('aria-pressed', String(is3)); }
      if(!is3) stopGlobe();
    }
  }catch(e){}
  try{ tickClocks(); }catch(e){}
  restartRefresh();
  const st = $('#settingsSaved');
  if(st) st.textContent = 'saved ' + new Date().toLocaleTimeString('en-GB');
}
function renderSettings(){
  const sw = o => `<label class="switch">
      <span class="setlab"><b>${esc(o.lab)}</b><i>${esc(o.hint)}</i></span>
      <input type="checkbox" data-opt="${o.k}" ${SET[o.k] ? 'checked' : ''}>
      <span class="track" aria-hidden="true"></span>
    </label>`;
  let html = SETTINGS_DEFS.map(g =>
    `<div class="setgrp"><h3>${esc(g.group)}</h3>${g.opts.map(sw).join('')}</div>`).join('');
  html += `<div class="setgrp"><h3>Focus regions</h3>
    <div class="chips">${regionOptions().map(r =>
      `<button class="chip${SET.regions.indexOf(r) >= 0 ? ' on' : ''}" data-region="${esc(r)}">${esc(r)}</button>`).join('')}</div>
    <div class="sethint">Nothing selected = every region. A selection filters the Intel feed and the map's news signals.</div></div>`;
  html += `<div class="setgrp"><h3>Android app</h3>
    <div class="sethint">The same dashboard as a native Android app — no browser chrome, pull down to refresh, and links to other sites open in your browser.
      <a href="download/WorldMonitor-1.0.apk" download>Download the APK (v1.0, 130 KB)</a> — it installs straight from the file, no store involved.</div></div>`;
  html += `<div class="setgrp"><h3>Behaviour</h3>` + SETTINGS_SEGS.map(s =>
    `<div class="setrow"><span class="setlab"><b>${esc(s.lab)}</b><i>${esc(s.hint)}</i></span>
      <span class="seg" data-seg="${s.k}">${s.vals.map(([v, l]) =>
        `<button data-val="${v}" class="${String(SET[s.k]) === String(v) ? 'on' : ''}">${esc(l)}</button>`).join('')}</span>
    </div>`).join('') + `</div>`;
  $('#settingsBody').innerHTML = html;
}
function bindSettings(){
  const modal = $('#settings'), panel = $('#settingsBody');
  const close = () => { modal.hidden = true; };
  const open  = () => { renderSettings(); modal.hidden = false; };
  $('#settingsBtn').addEventListener('click', open);
  $('#closeSettings').addEventListener('click', close);
  $('#doneSettings').addEventListener('click', close);
  modal.addEventListener('click', e => { if(e.target === modal) close(); });
  document.addEventListener('keydown', e => { if(e.key === 'Escape' && !modal.hidden) close(); });
  $('#resetSettings').addEventListener('click', () => {
    SET = Object.assign({}, SETTINGS_DEFAULTS);
    saveSettings(); renderSettings(); applySettings();
  });
  panel.addEventListener('change', e => {
    const k = e.target && e.target.dataset ? e.target.dataset.opt : null;
    if(!k) return;
    SET[k] = e.target.checked;
    saveSettings(); applySettings();
  });
  panel.addEventListener('click', e => {
    const chip = e.target.closest && e.target.closest('.chip');
    if(chip){
      const r = chip.dataset.region, i = SET.regions.indexOf(r);
      if(i >= 0) SET.regions.splice(i, 1); else SET.regions.push(r);
      chip.classList.toggle('on', SET.regions.indexOf(r) >= 0);
      saveSettings(); applySettings();
      return;
    }
    const segBtn = e.target.closest && e.target.closest('.seg button');
    if(segBtn){
      const seg = segBtn.closest('.seg'), k = seg.dataset.seg, raw = segBtn.dataset.val;
      const d = SETTINGS_DEFAULTS[k];
      SET[k] = (typeof d === 'boolean') ? (raw === 'true') : (typeof d === 'number' ? Number(raw) : raw);
      saveSettings();
      seg.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === segBtn));
      applySettings();
    }
  });
}

function setStatus(ok, label){
  const el = $('#connStatus');
  el.className = 'conn mono ' + (ok?'ok':'bad');
  el.innerHTML = `<span class="dot"></span>${label}`;
  S.online = ok;
}

/* ══════════════ 1. WORLD CLOCKS (real, client-side) ══════════════ */
// One clock per city — the Markets grid, the World-view grid and the clock markers
// on the 2D map / 3D globe all read this same list. Coordinates are the cities'
// Nominatim geocode (verified, not from memory) so the pin sits where the clock is.
const ZONES = [
  { city:'Los Angeles', zone:'America/Los_Angeles', lat:34.0537,  lng:-118.2428 },
  { city:'New York',    zone:'America/New_York',    lat:40.7127,  lng:-74.0060  },
  { city:'Toronto',     zone:'America/Toronto',     lat:43.6535,  lng:-79.3839  },
  { city:'Sao Paulo',   zone:'America/Sao_Paulo',   lat:-23.5507, lng:-46.6334  },
  { city:'UTC',         zone:'UTC',                 lat:51.4821,  lng:-0.0045,  label:'Greenwich' },
  { city:'London',      zone:'Europe/London',       lat:51.5074,  lng:-0.1278  },
  { city:'Frankfurt',   zone:'Europe/Berlin',       lat:50.1106,  lng:8.6821   },
  { city:'Moscow',      zone:'Europe/Moscow',       lat:55.6256,  lng:37.6064  },
  { city:'Istanbul',    zone:'Europe/Istanbul',     lat:41.0064,  lng:28.9759  },
  { city:'Dubai',       zone:'Asia/Dubai',          lat:25.0743,  lng:55.1886  },
  { city:'New Delhi',   zone:'Asia/Kolkata',        lat:28.6139,  lng:77.2090  },
  { city:'Singapore',   zone:'Asia/Singapore',      lat:1.3571,   lng:103.8195 },
  { city:'Beijing',     zone:'Asia/Shanghai',       lat:39.9057,  lng:116.3913 },
  { city:'Tokyo',       zone:'Asia/Tokyo',          lat:35.6769,  lng:139.7639 },
  { city:'Sydney',      zone:'Australia/Sydney',    lat:-33.8698, lng:151.2083 },
  { city:'Auckland',    zone:'Pacific/Auckland',    lat:-36.8521, lng:174.7632 },
];
function zoneFmt(zone, now){
  const h12 = !SET.clock24;
  const opts = { timeZone: zone, hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:h12 };
  const time = new Intl.DateTimeFormat(h12 ? 'en-US' : 'en-GB', opts).format(now);
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday:'short' }).format(now);
  return { time, day };
}
function clockCells(now){
  return ZONES.map(z=>{
    const {time,day} = zoneFmt(z.zone, now);
    const off = (z.zone==='UTC') ? '' : `<span class="utc-tag">${utcOffsetLabel(z.zone,now)}</span>`;
    const name = z.label ? z.city + ' · ' + z.label : z.city;
    return `<div class="clock"><div class="city">${esc(name)}</div><div class="ct">${time}</div><div class="cd">${day} ${off}</div></div>`;
  }).join('');
}
function clockShort(zone, now){
  return new Intl.DateTimeFormat(SET.clock24 ? 'en-GB' : 'en-US',
    { timeZone: zone, hour:'2-digit', minute:'2-digit', second:'2-digit', hour12: !SET.clock24 }).format(now);
}
function tickClocks(){
  const now = new Date();
  const utc = $('#utcClock');
  if(utc) utc.textContent = new Intl.DateTimeFormat(SET.clock24 ? 'en-GB' : 'en-US',
    {timeZone:'UTC',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:!SET.clock24}).format(now) + ' UTC';
  const cells = clockCells(now);
  // One clock card, in the World view (the Markets view used to duplicate it).
  const wg = $('#worldclockgrid'); if(wg) wg.innerHTML = cells;
  updateMapClocks(now);
  popTick(now);
}

/* ── clock markers on the 2D map: one pin per city, live on its face ─────────
   Leaflet markers rebuilt whenever the map re-renders; the per-second tick writes
   straight into each icon's DOM node (no marker churn, no popup flicker). */
let _clockMarkers = [];
function clearMapClocks(){
  _clockMarkers.forEach(m => { try{ m.remove(); }catch(e){} });
  _clockMarkers = [];
}
function mapClockHTML(z, now, big, compact){
  const off = (z.zone==='UTC') ? 'UTC' : utcOffsetLabel(z.zone, now);
  const name = z.label ? z.city + ' · ' + z.label : z.city;
  if(compact) return `<span class="mc-time">${esc(clockShort(z.zone, now))}</span>`;
  const {day} = zoneFmt(z.zone, now);
  return `${big?'<span class="mc-day">'+esc(day)+'</span>':''}<span class="mc-city">${esc(name)}</span>`
       + `<span class="mc-time">${esc(clockShort(z.zone, now))}</span>`
       + `<span class="mc-off">${esc(off)}</span>`;
}
function renderMapClocks(){
  const map = _map; if(!map) return;
  if(!SET.clocks){ clearMapClocks(); return; }
  // Governor: at world zoom sixteen name+time+offset pills cover continents, so
  // the pins drop to a bare time and come back to full pills once there is room.
  const compact = govTier().clocks === 'dot';
  // Nothing about a clock pin changes between redraws except that detail level,
  // and re-creating sixteen Leaflet markers costs more than the rest of the
  // redraw put together — so leave the DOM alone unless the tier moved.
  if(_clockMarkers.length === ZONES.length && _clockMarkers[0].__compact === compact) return;
  clearMapClocks();
  const now = new Date();
  ZONES.forEach(z=>{
    const ic = L.divIcon({ className:'mapclockwrap', html:`<div class="mapclock${compact?' is-dot':''}">${mapClockHTML(z, now, false, compact)}</div>`,
                           iconSize:[0,0], iconAnchor:[-6,10] });
    const m = L.marker([z.lat, z.lng], { icon:ic, interactive:true, keyboard:false, zIndexOffset:300 });
    // Built when the card opens: the sun maths behind it used to run for all
    // sixteen cities on every redraw, which was most of the redraw's cost.
    m.bindPopup(() => clockPopup(z, new Date()));
    m.on('popupopen', ()=>{ const tip = m.getPopup().getElement();
      if(tip) tip._clockZone = z.zone; });
    m.addTo(map);
    m.__zone = z.zone;
    m.__compact = compact;
    _clockMarkers.push(m);
  });
}
function updateMapClocks(now){
  if(!_clockMarkers.length) return;
  _clockMarkers.forEach(m=>{
    const el = m.getElement();
    if(el){ const box = el.querySelector('.mapclock'); if(box) box.innerHTML = mapClockHTML(ZONES.find(z=>z.zone===m.__zone), now, false, m.__compact); }
    const pop = m.getPopup && m.getPopup();
    if(pop && pop.isOpen && pop.isOpen()){ const z = ZONES.find(x=>x.zone===m.__zone); if(z) pop.setContent(clockPopup(z, now)); }
  });
  // an open clock card on the globe ticks too, so the canvas popup is never stale
  const tip = $('#globeTip');
  if(tip && !tip.hidden && tip.dataset.live === 'clock' && tip.dataset.zone){
    const z = ZONES.find(x=>x.zone === tip.dataset.zone);
    const body = tip.querySelector('.gt-body');
    if(z && body) body.innerHTML = gtLinesHTML(clockPayload(z, now));
  }
}
/* ── where the sun is overhead, and how high it is over any point ─────────────
   Standalone (no satellite.js): the same low-precision solar series used for the
   ISS eclipse test, rotated from ECI to Earth-fixed coordinates with GMST. */
function sunSubpoint(now){
  const n = now.getTime() / 86400000 + 2440587.5 - 2451545.0;
  const L = (280.460 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * Math.PI / 180;
  const lam = (L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * Math.PI / 180;
  const eps = (23.439 - 0.0000004 * n) * Math.PI / 180;
  const x = Math.cos(lam), y = Math.cos(eps) * Math.sin(lam), z = Math.sin(eps) * Math.sin(lam);
  const th = (280.46061837 + 360.98564736629 * n) * Math.PI / 180;
  return { lat: Math.asin(z) * 180 / Math.PI,
           lng: Math.atan2(-x * Math.sin(th) + y * Math.cos(th), x * Math.cos(th) + y * Math.sin(th)) * 180 / Math.PI };
}
function sunElevAt(lat, lng, when){
  const s = sunSubpoint(when);
  return 90 - (issKmBetween(lat, lng, s.lat, s.lng) / 6371) * 180 / Math.PI;
}
// Solar elevation now, plus when it next crosses the horizon (sampled forward).
function sunElevation(lat, lng, now){
  const elev = sunElevAt(lat, lng, now);
  let cross = null;
  for(let m = 10; m <= 1440; m += 10){
    const t = new Date(now.getTime() + m * 60000);
    if((elev > 0) !== (sunElevAt(lat, lng, t) > 0)){ cross = m; break; }
  }
  return { elev, nextMinutes: cross, nextIsSunset: elev > 0 };
}
// One payload feeds both the Leaflet popup (2D) and the canvas globe card, so the
// two views can never disagree about a city's time. The sun maths behind it
// (elevation now + a 144-sample horizon search) is not free and the globe asks
// for it on every frame, so it is computed once per zone per minute and cached —
// a minute is the finest rate at which any of those answers can change.
const _clockPayloadCache = new Map();
function clockPayload(z, now){
  const key = z.zone + '|' + Math.floor(now.getTime() / 60000);
  const cached = _clockPayloadCache.get(key);
  if(cached) return cached;
  const {time, day} = zoneFmt(z.zone, now);
  const off = (z.zone==='UTC') ? 'UTC (prime meridian)' : utcOffsetLabel(z.zone, now);
  const date = new Intl.DateTimeFormat('en-GB', { timeZone:z.zone, weekday:'long', day:'2-digit', month:'short', year:'numeric' }).format(now);
  const sun = sunElevation(z.lat, z.lng, now);
  const light = sun.elev > 0 ? '☀ daylight' : (sun.elev > -6 ? '🌆 civil twilight' : '🌙 night');
  const when = (sun.nextMinutes == null) ? 'no horizon crossing in the next 24 h'
    : `${sun.nextIsSunset ? 'sunset' : 'sunrise'} in ${Math.floor(sun.nextMinutes/60)}h ${String(sun.nextMinutes % 60).padStart(2,'0')}m`;
  const payload = {
    color:'#fbbf24', live:'clock', zone:z.zone,
    title: z.city + (z.label ? ' · ' + z.label : ''),
    lines: [
      'Local time ' + time + ' · ' + day + ' · ' + date,
      'UTC offset ' + off + ' · ' + z.lat.toFixed(3) + '°, ' + z.lng.toFixed(3) + '°',
      light + ' — sun ' + sun.elev.toFixed(1) + '° above the horizon',
      when,
      'Local time from the browser IANA zone database (' + z.zone + ')',
    ],
  };
  if(_clockPayloadCache.size > 240) _clockPayloadCache.clear();   // 16 zones × 15 minutes
  _clockPayloadCache.set(key, payload);
  return payload;
}
function clockPopup(z, now){
  const d = clockPayload(z, now);
  return `<div class="mp-title">${esc(d.title)}</div>` +
         `<div style="margin:3px 0 4px;font:600 15px var(--mono)">${esc(zoneFmt(z.zone, now).time)}</div>` +
         d.lines.map(l => `<div class="mp-meta">${esc(l)}</div>`).join('');
}

/* ══════════════ 1b. WORLD POPULATION — FIGU scan series, ticked ══════════════
   Source of record: https://ca.figu.org/overpopulation.html — that page publishes the
   population scans (its own `epochs` / `populations` arrays, 2004-04-08 → the latest
   scan) and runs a counter of its own. The page is cross-origin and sends no CORS
   headers, so the browser cannot read it directly: fetch_worldpop.py scrapes it in the
   snapshot workflow and commits worldpop.js. The tick below evaluates a quadratic
   through the published scans around the current instant — the same fit the FIGU
   page's own counter builds from its newest scans — so the number stays FIGU's.
   The World Bank / UN figure carried in the same snapshot is shown only as a labelled
   cross-check, because the two published sources differ by more than a billion people. */
const FIGU_URL = 'https://ca.figu.org/overpopulation.html';
let _pop = null;
function popSeries(){ return (_pop && _pop.series && _pop.series.length >= 2) ? _pop.series : null; }
function popLagrange(t, p1, p2, p3){
  const x1 = p1[0], y1 = p1[1], x2 = p2[0], y2 = p2[1], x3 = p3[0], y3 = p3[1];
  return y1 * (t - x2) * (t - x3) / ((x1 - x2) * (x1 - x3))
       + y2 * (t - x1) * (t - x3) / ((x2 - x1) * (x2 - x3))
       + y3 * (t - x1) * (t - x2) / ((x3 - x1) * (x3 - x2));
}
function popLinear(t, p1, p2){
  const x1 = p1[0], y1 = p1[1], x2 = p2[0], y2 = p2[1];
  return y1 + (y2 - y1) * (t - x1) / (x2 - x1);
}
// The three published scans bracketing t; the last three when t is newer than them all.
function popWindow(t){
  const s = popSeries(); if(!s) return null;
  if(t <= s[0][0]) return s.slice(0, Math.min(3, s.length));
  let i = 1; while(i < s.length - 1 && s[i][0] < t) i++;
  return s.slice(Math.max(0, i - 2), i + 1);
}
function popValueAt(t){
  const w = popWindow(t); if(!w || w.length < 2) return null;
  const tri = w.length >= 3 ? w.slice(-3) : null;
  let value = tri ? popLagrange(t, tri[0], tri[1], tri[2]) : popLinear(t, w[0], w[1]);
  let method = tri ? 'quadratic' : 'linear';
  const lin = popLinear(t, w[w.length - 2], w[w.length - 1]);
  // Guard: a quadratic carried far past its newest scan can bend. If it drifts more
  // than 2% from the straight line through the same scans, use the line instead.
  if(tri && (value < 0 || Math.abs(value - lin) > Math.abs(lin) * 0.02)){ value = lin; method = 'linear'; }
  return { value, method };
}
function popEstimate(now){ const v = popValueAt((now || new Date()).getTime() / 1000); return v ? v.value : null; }
function popPerSecond(now){
  const t = (now || new Date()).getTime() / 1000;
  const a = popValueAt(t), b = popValueAt(t + 60);
  return (a && b) ? (b.value - a.value) / 60 : null;
}
function popFmt(n){ return (n == null) ? '—' : Math.round(n).toLocaleString('en-US'); }
function loadWorldPop(){
  if(window.WORLDPOP && window.WORLDPOP.series && window.WORLDPOP.series.length >= 2) _pop = window.WORLDPOP;
  renderWorldPop();
}
function renderWorldPop(){
  const box = $('#worldpopbody'); if(!box) return;
  const src = $('#popSrc');
  if(!_pop){
    if(src) src.textContent = 'UNAVAILABLE';
    box.innerHTML = '<div class="ph mono" style="padding:16px">The FIGU population snapshot did not load — it is committed by the snapshot workflow and served from this site.</div>';
    return;
  }
  const now = new Date();
  const est = popEstimate(now);
  const perSec = popPerSecond(now);
  const head = _pop.headline || {};
  const series = _pop.series;
  const last = series[series.length - 1];
  const day = sec => new Date(sec * 1000).toISOString().slice(0, 10);
  const sample = popValueAt(now.getTime() / 1000) || {};
  const ext = _pop.naturalExtent, cross = _pop.crossCheck;
  if(src) src.textContent = (_pop.source || 'FIGU').toUpperCase();
  const yEl = $('#popYear');
  if(yEl) yEl.textContent = 'scan ' + day(last[0]);
  box.innerHTML =
    `<div class="popwrap">
       <div class="popnum" id="popnum">${popFmt(est)}</div>
       <div class="poplabel">people on Earth right now · ticked from the FIGU scans</div>
       <div class="poprates">
         <span class="poprate"><b>+${perSec < 10 ? perSec.toFixed(1) : popFmt(perSec)}</b>/sec</span>
         <span class="poprate"><b>+${popFmt(perSec * 3600)}</b>/hour</span>
         <span class="poprate"><b>+${popFmt(perSec * 86400)}</b>/day</span>
         <span class="poprate"><b>+${popFmt(perSec * 86400 * 365.2425)}</b>/year</span>
       </div>
       ${head.quote ? `<div class="popquote">“${esc(head.quote)}”</div>` : ''}
       <div class="popmeta">Source of record: <b>FIGU</b> — <a href="${FIGU_URL}" target="_blank" rel="noopener">ca.figu.org/overpopulation.html</a>.
         Latest published scan: <b>${popFmt(last[1])}</b> (${day(last[0])}); ${series.length} scans on the page, ${day(series[0][0])} → ${day(last[0])}.</div>
       <div class="popmeta">Method: a quadratic through the published scans bracketing the current instant — the same fit the FIGU page's own counter builds from its newest scans${sample.method === 'linear' ? ' (here it fell back to a straight line: the curve had drifted)' : ''}. The tick is ours; every number it is built from is the page's.</div>
       ${head.increase ? `<div class="popmeta">Increase reported on the page for the latest scan: <b>+${popFmt(head.increase)}</b> since the year before.</div>` : ''}
       ${ext ? `<div class="popmeta">Goblet of the Truth, quoted on the same page: the extent appropriate for the planet and nature for the whole Earth is <b>${popFmt(ext)}</b> human beings — the figure above is <b>${(est / ext).toFixed(1)}×</b> that extent.</div>` : ''}
       ${cross ? `<div class="popmeta" style="margin-top:8px;padding-top:7px;border-top:1px dashed var(--line)">
          Cross-check, a separate publisher: World Bank / UN world population for ${cross.year} = <b>${popFmt(cross.value)}</b>, i.e.
          <b>${popFmt(Math.abs(est - cross.value))}</b> ${est > cross.value ? 'below' : 'above'} the figure ticked above. The two published
          sources disagree; the counter follows FIGU's, as asked.</div>` : ''}
       <div class="popmeta">Snapshot ${esc(_pop._updated || '—')} · refetched from the FIGU page by the snapshot workflow.</div>
     </div>`;
}
function popTick(now){
  const el = $('#popnum'); if(!el || !_pop) return;
  const est = popEstimate(now || new Date());
  if(est != null) el.textContent = popFmt(est);
}
function utcOffsetLabel(zone, now){
  try{
    const dtf = new Intl.DateTimeFormat('en-US',{timeZone:zone,timeZoneName:'shortOffset'});
    const parts = dtf.formatToParts(now).find(p=>p.type==='timeZoneName');
    return (parts && parts.value) || '';
  }catch(e){ return ''; }
}

/* ══════════════ 2. CRYPTO MARKETS (real, CoinGecko) ══════════════ */
const COINS = ['bitcoin','ethereum','solana','binancecoin','ripple','cardano','dogecoin','avalanche-2','chainlink','polkadot','polygon-ecosystem-token','litecoin'];
const COIN_NAME = {bitcoin:'BTC',ethereum:'ETH',solana:'SOL',binancecoin:'BNB',ripple:'XRP',cardano:'ADA',dogecoin:'DOGE','avalanche-2':'AVAX',chainlink:'LINK',polkadot:'DOT','polygon-ecosystem-token':'POL',litecoin:'LTC'};
const COIN_BRAND = {bitcoin:'#F7931A',ethereum:'#627EEA',solana:'#14F195',binancecoin:'#F3BA2F',ripple:'#23A8DF',dogecoin:'#C2A633',chainlink:'#2A5ADA',litecoin:'#3D7BD6'};
const brandOf=id=>COIN_BRAND[id]||null;

// Persist the last good CoinGecko snapshot so a transient throttle / network blip
// falls back to real (recent) prices instead of a blank "unreachable" panel.
const _MKT_CACHE_KEY = 'wm_mkt_cache_v1';
function cacheGet(){
  try{ const raw = localStorage.getItem(_MKT_CACHE_KEY); return raw ? JSON.parse(raw) : null; }
  catch(e){ return null; }
}
function cacheSet(coins){
  try{
    localStorage.setItem(_MKT_CACHE_KEY, JSON.stringify(coins.map(c=>({
      id:c.id, name:c.name, symbol:c.symbol, image:c.image,
      current_price:c.current_price, price_change_percentage_24h:c.price_change_percentage_24h,
      price_change_percentage_7d:c.price_change_percentage_7d, market_cap:c.market_cap,
      market_cap_rank:c.market_cap_rank,
      sparkline_in_7d:c.sparkline_in_7d ? {price:c.sparkline_in_7d.price} : undefined
    }))));
  }catch(e){ /* localStorage full or blocked — non-fatal */ }
}
function markMkt(src){ $('#mktSrc').textContent = src; }

/* ══════════════ 2c. PENNY STOCKS — sub-$5 USD + CAD ══════════════
   Both lists come from the TradingView scanner, which answers a text/plain POST
   with CORS allowed, so the panel is live in the browser — no proxy and no key.
   The universe is the scanner's own, filtered to a price band, a share-volume
   floor and common stock, because leveraged ETPs also price under $5 and are not
   penny stocks. A committed penny.js snapshot from fetch_penny.py covers the case
   where the browser cannot reach the scanner at all. */
const PENNY_SCAN = 'https://scanner.tradingview.com/%s/scan';
const PENNY_MARKETS = [
  { cur:'usd', market:'america', lo:0.01, hi:4.99, minVol:500000, keep:12, money:'US$', label:'USD · US listings' },
  { cur:'cad', market:'canada',  lo:0.01, hi:4.99, minVol:100000, keep:12, money:'C$',  label:'CAD · TSX / TSXV / CSE' },
];
const _PENNY_CACHE_KEY = 'wm_penny_cache_v1';
let _pennyTimer = null;
function pennyCacheGet(){
  try{ const raw = localStorage.getItem(_PENNY_CACHE_KEY); return raw ? JSON.parse(raw) : null; }
  catch(e){ return null; }
}
function pennyCacheSet(data){
  try{ localStorage.setItem(_PENNY_CACHE_KEY, JSON.stringify({ at: Date.now(), usd: data.usd, cad: data.cad })); }
  catch(e){}
}
const volFmt = v => v >= 1e9 ? (v/1e9).toFixed(2)+'B'
                : v >= 1e6 ? (v/1e6).toFixed(1)+'M'
                : v >= 1e3 ? (v/1e3).toFixed(0)+'K' : String(v ?? 0);
function pennyScan(cfg){
  const body = {
    filter: [
      { left:'close',  operation:'greater', right: cfg.lo },
      { left:'close',  operation:'less',    right: cfg.hi },
      { left:'volume', operation:'greater', right: cfg.minVol },
      { left:'type',   operation:'equal',   right:'stock' },
    ],
    options: { lang:'en' },
    columns: ['name','description','close','change','volume','currency','exchange'],
    sort: { sortBy:'volume', sortOrder:'desc' },
    range: [0, 40],
  };
  // The body goes out as text/plain ON PURPOSE: a JSON content-type would make the
  // browser send a CORS preflight, and the scanner's policy does not allow that
  // header — but it does allow this response to be read. So: keep it a simple request.
  return fetchTimeout(PENNY_SCAN.replace('%s', cfg.market), 12000,
                      { method:'POST', body: JSON.stringify(body) })
    .then(r => r.ok ? r.json() : null)
    .then(j => {
      if(!j || !Array.isArray(j.data)) return null;
      const rows = j.data.map(it => {
        const d = it.d || [];
        return { sym:d[0], name:d[1], price:Number(d[2]), chg:Number(d[3]), vol:Number(d[4]),
                 cur:d[5], exch:d[6],
                 tv:'https://www.tradingview.com/symbols/' + String(it.s||'').replace(':', '-') + '/' };
      }).filter(r => r.sym && r.cur && isFinite(r.price) && r.price > 0);
      rows.sort((a,b) => b.vol - a.vol);
      return rows.slice(0, cfg.keep);
    })
    .catch(() => null);
}
async function loadPenny(){
  const box = $('#pennylist'); if(!box || !SET.penny) return;
  const res = await Promise.all(PENNY_MARKETS.map(cfg => pennyScan(cfg)));
  if(res.some(r => r && r.length)){
    const data = { usd: res[0] || [], cad: res[1] || [], at: Date.now() };
    pennyCacheSet(data);
    renderPenny(data, 'SCANNER · LIVE');
    return;
  }
  const cached = pennyCacheGet();
  if(cached && ((cached.usd||[]).length || (cached.cad||[]).length)){
    renderPenny(cached, 'LAST KNOWN · ' + agoLabel(cached.at, Date.now()) + ' AGO');
    return;
  }
  if(window.PENNY && ((window.PENNY.usd||[]).length || (window.PENNY.cad||[]).length)){
    renderPenny({ usd: window.PENNY.usd, cad: window.PENNY.cad }, 'SNAPSHOT · ' + (window.PENNY._updated || ''));
    return;
  }
  $('#pennySrc').textContent = 'OFFLINE · RETRYING';
  box.innerHTML = '<div class="ph mono" style="padding:16px">Sub-$5 quotes unavailable right now — retrying automatically.</div>';
}
function renderPenny(data, label){
  const box = $('#pennylist'); if(!box) return;
  const src = $('#pennySrc'); if(src) src.textContent = label;
  const n = (data.usd||[]).length + (data.cad||[]).length;
  const cnt = $('#pennyCount'); if(cnt) cnt.textContent = n ? n + ' under $5' : '—';
  box.innerHTML = PENNY_MARKETS.map(cfg => {
    const rows = data[cfg.cur] || [];
    const body = rows.length ? rows.map(r => {
      const up = r.chg >= 0;
      return `<a class="prow" href="${esc(r.tv)}" target="_blank" rel="noopener"><span class="psym">${esc(r.sym)}<span class="pex">${esc(r.exch||'')}</span></span><span class="pname" title="${esc(r.name)}">${esc(r.name||'—')}</span><span class="ppx">${cfg.money}${mono(r.price, r.price < 1 ? 3 : 2)}</span><span class="pchg ${up?'up':'dn'}">${pct(r.chg)}</span><span class="pvol">${volFmt(r.vol)}</span></a>`;
    }).join('') : '<div class="ph mono" style="padding:12px">no qualifying listings in this session</div>';
    return `<div class="pcol">
      <div class="phead"><span class="pcur">${esc(cfg.label)}</span>
        <span class="prule">${cfg.money}${cfg.lo.toFixed(2)}–${cfg.hi.toFixed(2)} · ≥${volFmt(cfg.minVol)} shares · by volume</span></div>
      <div class="prow phd"><span>Symbol</span><span>Name</span><span class="r">Price</span><span class="r">Chg</span><span class="r">Vol</span></div>
      ${body}</div>`;
  }).join('');
}

async function loadMarkets(){
  // 1) Full CoinGecko snapshot (direct, then via any working proxy). Best data.
  const cg = await tryCoinGecko();
  if(cg && cg.length){ commitCoins(cg, 'COINGECKO · LIVE', true); return; }
  // 2) Fresh 24h prices via Binance, merged over the last known snapshot so the
  //    panel keeps mcap/rank/sparkline. Best-effort: api.binance.com returns 451
  //    for some regions, in which case this fails cleanly and we move on.
  const bin = await tryBinance();
  if(bin && bin.length){ commitCoins(bin, 'BINANCE · LIVE', true); return; }
  // 3) CoinGecko throttled/down and no fresh overlay: keep the last good snapshot
  //    (stale but real). Recovers automatically on the next successful live tick.
  const cached = cacheGet();
  if(cached && cached.length){ commitCoins(cached, 'LAST KNOWN · STALE', false); return; }
  // 4) Nothing has ever loaded — genuine offline state (cold visit + every source down).
  renderMarketsOffline();
}

async function tryCoinGecko(){
  const ids = COINS.join(',');
  const url = `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${ids}&order=market_cap_desc&per_page=50&sparkline=true&price_change_percentage=24h%2C7d`;
  let res=null;
  try{ res = await fetchTimeout(url, 9000); if(!res.ok) res=null; }catch(e){ res=null; }
  if(!res){ try{ res = await proxied(url); }catch(e){ res=null; } }
  if(!res) return null;
  try{ const j = await res.json(); return Array.isArray(j) ? j.filter(c=>COIN_NAME[c.id]) : null; }
  catch(e){ return null; }
}

const _SYM2ID = Object.fromEntries(Object.entries(COIN_NAME).map(([id,sym])=>[sym,id]));
async function tryBinance(){
  const syms = COINS.map(id=>COIN_NAME[id]+'USDT').filter(Boolean);
  if(!syms.length) return null;
  try{
    const res = await fetchTimeout('https://api.binance.com/api/v3/ticker/24hr?symbols='+encodeURIComponent(JSON.stringify(syms)), 8000);
    if(!res.ok) return null;
    const arr = await res.json(); if(!Array.isArray(arr)) return null;
    const px = {};
    arr.forEach(t=>{ const id=_SYM2ID[(t.symbol||'').replace(/USDT$/,'')]; if(id) px[id]={ current_price:parseFloat(t.lastPrice), price_change_percentage_24h:parseFloat(t.priceChangePercent) }; });
    if(!Object.keys(px).length) return null;
    const base = (S.coins && S.coins.length) ? S.coins : COINS.map(id=>({id, name:COIN_NAME[id]}));
    return base.map(c=>Object.assign({}, c, px[c.id]||{}));
  }catch(e){ return null; }
}

function commitCoins(coins, label, persist){
  S.coins = coins;
  S.online = !label.includes('STALE');
  markMkt(label);
  if(persist) cacheSet(coins);
  renderMarkets();
  renderEcon();
  renderRisk();
}
function renderMarkets(){
  const coins = S.coins;
  // ticker
  const tk = coins.map(c=>{
    const cls = clsDelta(c.price_change_percentage_24h);
    const bc = brandOf(c.id);
    return `<span class="tk"><span class="c" style="color:${bc||'var(--text-dim)'}">${COIN_NAME[c.id]}</span> <b>$${mono(c.current_price)}</b> <span class="${cls}">${pct(c.price_change_percentage_24h)}</span></span><span class="sep"></span>`;
  }).join('');
  $('#ticker').innerHTML = `<span class="ticker-inner">${tk}${tk}</span>`;
  // watch tiles with sparkline
  const max = coins.reduce((m,c)=>Math.max(m,...(c.sparkline_in_7d?.price||[])),1);
  const min = coins.reduce((m,c)=>Math.min(m,...(c.sparkline_in_7d?.price||[])),0);
  $('#watchgrid').innerHTML = coins.map(c=>{
    const d1 = c.price_change_percentage_24h ?? 0;
    const bc = brandOf(c.id);
    const spark = sparkSVG(c.sparkline_in_7d?.price, min, max, d1>=0?'#22c55e':'#ef4444');
    return `<div class="tile">
      <div class="symrow"><span class="sym" style="color:${bc||'var(--text)'}">${COIN_NAME[c.id]}</span><span class="nm">${esc(c.name)} · #${c.market_cap_rank||''}</span></div>
      <div class="px">$${mono(c.current_price)}</div>
      <div class="chg"><span class="delta ${clsDelta(d1)}">${pct(d1)}</span>${spark}<span style="margin-left:auto;font-size:9px;color:var(--faint)">7D</span></div>
    </div>`;
  }).join('');
}
function sparkSVG(arr,min,max,col){
  if(!arr||!arr.length) return '';
  const W=72,H=18; const span=(max-min)||1;
  const pts=arr.map((v,i)=>`${(i/(arr.length-1)*W).toFixed(1)},${(H-2-((v-min)/span)*(H-4)).toFixed(1)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="${col}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" opacity=".9"/></svg>`;
}
function renderMarketsOffline(){
  $('#mktSrc').textContent = 'OFFLINE · RETRYING';
  const tpl=['BTC','ETH','SOL','XRP'];
  $('#ticker').innerHTML = `<span class="ticker-inner">${tpl.map(s=>`<span class="tk">${s} <span class="flat">— offline —</span></span><span class="sep"></span>`).join('')}${tpl.map(s=>`<span class="tk">${s} <span class="flat">— offline —</span></span><span class="sep"></span>`).join('')}</span>`;
  $('#watchgrid').innerHTML = `<div class="ph mono" style="grid-column:1/-1;padding:20px;text-align:center">Live price feed unavailable right now — retrying automatically. If this persists on this network, the feed is rate-limiting your connection.</div>`;
}

/* ══════════════ 3. ECONOMIC SNAPSHOT (crypto-derived, real) ══════════════ */
function renderEcon(){
  const c = S.coins; if(!c.length) return;
  const totalMCap = c.reduce((s,x)=>s+(x.market_cap||0),0);
  const avg24 = c.reduce((s,x)=>s+(x.price_change_percentage_24h||0),0)/c.length;
  const avg7d = c.reduce((s,x)=>s+(x.price_change_percentage_7d||0),0)/c.length;
  const adv = c.filter(x=>(x.price_change_percentage_24h||0)>0).length;
  const btc = c.find(x=>x.id==='bitcoin');
  const eth = c.find(x=>x.id==='ethereum');
  const rows = [
    ['BTC dominance','Global', btc? pctDisp(btc.market_cap, totalMCap):'—', signed(btc?btc.price_change_percentage_24h:0)+'%', btc&&btc.price_change_percentage_24h>0?'up':'dn'],
    ['Bitcoin 24h','BTC', '$'+mono(btc?btc.current_price:0), pct(btc?btc.price_change_percentage_24h:0), btc&&btc.price_change_percentage_24h>0?'up':'dn'],
    ['Ethereum 24h','ETH', '$'+mono(eth?eth.current_price:0), pct(eth?eth.price_change_percentage_24h:0), eth&&eth.price_change_percentage_24h>0?'up':'dn'],
    ['Sector avg 24h','Watchlist', signed(avg24)+'%', avg24>=0?'broad gain':'broad loss', avg24>0?'up':'dn'],
    ['Sector avg 7d','Watchlist', signed(avg7d)+'%', avg7d>=0?'uptrend':'downtrend', avg7d>0?'up':'dn'],
    ['Advancers / total','24h', `${adv}/${c.length}`, adv>c.length/2?'risk-on tilt':'risk-off tilt', adv>=c.length/2?'up':'dn'],
    ['Total market cap','Watchlist', '$'+(totalMCap/1e9).toFixed(1)+'B', '', 'watch'],
  ];
  $('#econRows').innerHTML = rows.map(r=>`<tr><td>${r[0]}</td><td class="mono" style="font-size:11px">${r[1]}</td><td class="num">${r[2]}</td><td class="num ${clsDelta(parseFloat(r[3])||0)}">${r[3]}</td><td class="right"><span class="pill ${r[4]==='up'?'up':r[4]==='dn'?'dn':'watch'}">${r[4]==='up'?'BULLISH':r[4]==='dn'?'BEARISH':'NEUTRAL'}</span></td></tr>`).join('');
  $('#econSrc').textContent = 'CRYPTO-DERIVED · LIVE';
}
function pctDisp(part,total){ return (total? (part/total*100):0).toFixed(1)+'%'; }

/* ───────── Risk gauge (heuristic, labelled) ───────── */
function renderRisk(){
  const c=S.coins; if(!c.length){return;}
  const avg = c.reduce((s,x)=>s+Math.abs(x.price_change_percentage_24h||0),0)/c.length;
  const btc7 = (c.find(x=>x.id==='bitcoin')||{}).price_change_percentage_7d||0;
  // low avg move + steady 7d = calm
  let score = Math.round(Math.min(100, Math.max(4, avg*5 - btc7*0.4 + 22)));
  score = Math.max(2, Math.min(98, score));
  const val = score<40?'ok':(score<70?'warn':'crit');
  $('#riskblock').innerHTML = `
    <div class="risklabel"><span>Risk Appetite</span><span class="mono">composite</span></div>
    <div class="riskbar"><div class="riskfill" style="width:${score}%"></div></div>
    <div class="risksub">
      <span class="gauge-tag">${val==='ok'?'Calm':val==='warn'?'Caution':'Elevated'}</span>
      <span class="gauge-val ${val}">${score}<span style="font-size:11px">/100</span></span>
    </div>
    <div class="riskmeta">
      <b>Volatility score</b> derived from live 24h move magnitude &amp; 7-day BTC trend.
      Illustrative heuristic — not investment advice.
    </div>`;
}

/* ══════════════ 3b. PREDICTION MARKETS (Polymarket) & FX/METALS ══════════════ */
const _PRED_CACHE='wm_pred_cache_v1';
function predCacheGet(){ try{ const r=localStorage.getItem(_PRED_CACHE); return r? JSON.parse(r) : null; }catch(e){ return null; } }
function predCacheSet(list){ try{ localStorage.setItem(_PRED_CACHE, JSON.stringify(list)); }catch(e){ /* non-fatal */ } }

async function loadPrediction(){
  // 1) Polymarket — canonical, but its API sends no CORS headers, so it is only
  //    reachable from a browser through a working proxy. Try direct, then proxy.
  const pm = await tryPolymarket();
  if(pm && pm.length){ commitPred(pm, 'POLYMARKET · LIVE', true); return; }
  // 2) Manifold Markets — CORS-enabled, reachable directly, so the panel stays
  //    live even when no public CORS proxy is working. Active binary markets,
  //    ranked by 24h volume.
  const mf = await tryManifold();
  if(mf && mf.length){ commitPred(mf, 'MANIFOLD · LIVE', true); return; }
  // 3) Last-known snapshot — never blank on a transient failure; recovers next tick.
  const cached = predCacheGet();
  if(cached && cached.length){ commitPred(cached, 'LAST KNOWN · STALE', false); return; }
  // 4) Cold visit + every source down.
  $('#predSrc').textContent = 'OFFLINE · RETRYING';
  $('#predlist').innerHTML = `<div class="ph mono" style="padding:18px">Prediction feed unavailable right now — retrying automatically. The rest of the dashboard stays live.</div>`;
}

function commitPred(list, label, persist){
  $('#predSrc').textContent = label;
  $('#predCount').textContent = list.length + ' markets';
  renderPrediction(list);
  if(persist) predCacheSet(list);
}

async function tryPolymarket(){
  const url = 'https://gamma-api.polymarket.com/markets?active=true&closed=false&order=volume24hr&ascending=false&limit=15';
  let d = null;
  try{
    const res = await fetchTimeout(url, 9000);
    if(!res.ok) throw new Error('pm ' + res.status);
    d = await res.json();
  }catch(e){
    try{ d = await (await proxied(url)).json(); }catch(e2){ d = null; }
  }
  const arr = Array.isArray(d) ? d : [];
  const list = arr.filter(m=>{
    try{ const o = JSON.parse(m.outcomes || '[]'); return o.length === 2 && parseFloat(m.liquidity) > 0; }
    catch(e){ return false; }
  });
  return list.slice(0, 10);
}

async function tryManifold(){
  try{
    // Manifold list has no volume sort, so pull recently-active markets and rank
    // the open BINARY ones by 24h volume client-side.
    const res = await fetchTimeout('https://api.manifold.markets/v0/markets?limit=200&sort=last-bet-time', 9000);
    if(!res.ok) return null;
    const arr = await res.json(); if(!Array.isArray(arr)) return null;
    const bins = arr.filter(m => m.outcomeType === 'BINARY' && m.isResolved === false
      && typeof m.probability === 'number' && m.probability > 0.03 && m.probability < 0.97
      && (parseFloat(m.volume24Hours) || 0) > 0);
    bins.sort((a, b) => (parseFloat(b.volume24Hours) || 0) - (parseFloat(a.volume24Hours) || 0));
    return bins.slice(0, 10).map(m => ({
      question: m.question || '',
      outcomes: ['Yes', 'No'],
      // renderPrediction JSON.parses outcomePrices, so it must be a JSON string
      outcomePrices: JSON.stringify([String(m.probability), String(1 - m.probability)]),
      volume24hr: String(m.volume24Hours || ''),
      endDate: m.closeTime,   // ms epoch — renderPrediction calls new Date(endDate)
      liquidity: m.liquidity,
    }));
  }catch(e){ return null; }
}
function renderPrediction(list){
  $('#predlist').innerHTML=list.map(m=>{
    const prices=JSON.parse(m.outcomePrices||'[0]');
    const yes=parseFloat(prices[0]); const prob=Math.round((isFinite(yes)?yes:0)*100);
    const dy=parseFloat(m.oneDayPriceChange)||0; const dyCls=dy>0?'up':(dy<0?'dn':'');
    const vol=$vol(m.volume24hr);
    const end=m.endDate? new Date(m.endDate).toISOString().slice(0,10):'';
    const pcol=prob>=60?'var(--green)':(prob<=40?'var(--red)':'var(--amber)');
    return `<div class="prow">
      <div class="pq"><span class="p" style="color:${pcol}">${prob}%</span><span>${esc(m.question||'')}</span></div>
      <div class="pbar"><span class="yes" style="width:${Math.max(0,Math.min(100,prob))}%"></span><span class="no"></span></div>
      <div class="pmeta"><span>24h vol <b class="vol">${vol}</b></span><span>${end?'ends '+end:''}</span>${dy?`<span class="dy ${dyCls}">${dy>0?'+':''}${(dy*100).toFixed(1)} pts 24h</span>`:''}</div>
    </div>`;
  }).join('');
}
const $vol=v=>{ v=parseFloat(v)||0; return v>=1e9?'$'+(v/1e9).toFixed(2)+'B':(v>=1e6?'$'+(v/1e6).toFixed(1)+'M':(v>=1e3?'$'+(v/1e3).toFixed(1)+'K':'$'+Math.round(v).toLocaleString())); };

const FXDEF=[['EUR/USD','EUR',0],['GBP/USD','GBP',0],['USD/JPY','JPY',1],['USD/CHF','CHF',1],['USD/CAD','CAD',1],['AUD/USD','AUD',0]];
async function loadFX(){
  const to=FXDEF.map(x=>x[1]).join(',');
  const now=new Date(); const start=new Date(Date.now()-7*864e5).toISOString().slice(0,10);
  const end=now.toISOString().slice(0,10);
  let fx=null, hist=null, gold=null;
  try{
    const [lr,hr,gr]=await Promise.all([
      fetchTimeout(`https://api.frankfurter.dev/v1/latest?base=USD&symbols=${to}`,7000).then(r=>r.ok?r.json():null).catch(()=>null),
      fetchTimeout(`https://api.frankfurter.dev/v1/${start}..${end}?base=USD&symbols=${to}`,7000).then(r=>r.ok?r.json():null).catch(()=>null),
      fetchTimeout('https://api.gold-api.com/price/XAU',6000).then(r=>r.ok?r.json():null).catch(()=>null)
    ]);
    fx=lr; hist=hr; gold=gr;
  }catch(e){}
  if(!fx || !fx.rates){
    $('#fxSrc').textContent='OFFLINE · SAMPLE';
    $('#fxgold').innerHTML=`<div class="ph mono" style="padding:18px">FX/metals unreachable — retrying automatically.</div>`;
    return;
  }
  renderFX(fx,hist,gold);
  $('#fxSrc').textContent='ECB + GOLDAPI · LIVE';
}
function fxVal(r,direct){ return direct? r : 1/r; }
function fxFmt(v){ return v>=100? v.toFixed(1) : v>=10? v.toFixed(3) : v>=1? v.toFixed(4) : v.toFixed(4); }
function renderFX(fx,hist,gold){
  const dates=hist&&hist.rates? Object.keys(hist.rates).sort():[];
  const prevDate= dates.length>=2? dates[dates.length-2]: null;
  const prevRates= prevDate&&hist? hist.rates[prevDate]: null;
  const goldHtml= gold&&gold.price
    ? `<div class="goldtile"><div class="gn">Gold · XAU/USD</div><div class="gp">$${mono(gold.price)}</div><div class="gmeta">${esc(gold.updatedAtReadable||gold.updatedAt||'')} · per troy oz</div></div>`
    : `<div class="ph mono">Gold offline</div>`;
  const rows=FXDEF.map(([pair,cur,direct])=>{
    const r=parseFloat(fx.rates[cur]); if(!isFinite(r)||!r) return '';
    const v=fxVal(r,direct);
    let chg=0;
    if(prevRates && prevRates[cur]!=null){ const pv=fxVal(parseFloat(prevRates[cur]),direct); chg=(v-pv)/pv*100; }
    const cls=chg>0.0001?'up':(chg<-0.0001?'dn':'flat');
    return `<div class="fxrow"><span class="c">${pair}</span><span class="r">${fxFmt(v)}</span><span class="ch ${cls}">${chg!==0?(chg>0?'+':'')+chg.toFixed(2)+'%':''}</span></div>`;
  }).filter(Boolean).join('');
  $('#fxgold').innerHTML=`${goldHtml}<div class="fxrows">${rows}</div>`;
}

/* ── FiatLeak movers (fiatleak.js, refreshed hourly by a scraper cron) ── */
function flPct(v){ return (v>=0?'+':'')+Number(v).toFixed(2)+'%'; }
function renderFiatleak(){
  const box=$('#flRows'); if(!box) return;
  const F=window.FIATLEAK;
  $('#flSrc').textContent = (F && F._updated) ? 'FIATLEAK · '+F._updated : 'FIATLEAK';
  if(!F || !F.assets){
    box.innerHTML='<div class="ph mono">FiatLeak data not loaded yet.</div>';
    return;
  }
  const b=F.breadth||{};
  $('#flBreadth').textContent = (b.g!=null) ? b.g+'↑ / '+b.l+'↓' : '';
  const chip=(s,v)=>`<span class="flchip ${v>=0?'up':'dn'}"><span class="fls">${s}</span>${flPct(v)}</span>`;
  const gain=(F.topGainers||[]).map(([s,v])=>chip(s,v)).join('');
  const loss=(F.topLosers||[]).map(([s,v])=>chip(s,v)).join('');
  const marq=Object.keys(F.marquee||{}).map(s=>{ const a=F.marquee[s]; return `<span class="flprice ${a[1]>=0?'up':'dn'}"><span class="fls">${s}</span><b>$${a[0]}</b>${flPct(a[1])}</span>`; }).join('');
  box.innerHTML =
    `<div class="flhalf"><div class="flmh">TOP GAINERS</div><div class="flm">${gain||'<span class="muted">none</span>'}</div>`+
    `<div class="flmh">TOP LOSERS</div><div class="flm">${loss||'<span class="muted">none</span>'}</div></div>`+
    `<div class="flhalf flp"><div class="flmh">KEY PRICES · CRYPTO + US STOCKS</div><div class="flm marq">${marq||'<span class="muted">n/a</span>'}</div></div>`;
}
async function refreshFiatleak(){
  try{
    const r=await fetchTimeout('fiatleak.js?t='+Date.now(),8000);
    if(r.ok){
      const txt=await r.text();
      const scope={}; new Function('window', txt)(scope);   // fiatleak.js does window.FIATLEAK=…
      if(scope.FIATLEAK && scope.FIATLEAK.assets) window.FIATLEAK=scope.FIATLEAK;
    }
  }catch(e){ /* keep last */ }
  renderFiatleak();
}

/* ══════════════ 4. INTEL FEED (news RSS, best-effort) ══════════════ */
const NEWS_FEEDS = [
  { region:'World', src:'Google News', url:'https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en' },
  { region:'Markets', src:'Google News', url:'https://news.google.com/rss/search?q=global%20markets%20economy&hl=en-US&gl=US&ceid=US:en' },
  { region:'Cyber', src:'Google News', url:'https://news.google.com/rss/search?q=cybersecurity%20hack%20breach&hl=en-US&gl=US&ceid=US:en' },
  { region:'Geo', src:'Google News', url:'https://news.google.com/rss/search?q=geopolitics%20diplomacy&hl=en-US&gl=US&ceid=US:en' },
  { region:'Energy', src:'Google News', url:'https://news.google.com/rss/search?q=oil%20energy%20commodities&hl=en-US&gl=US&ceid=US:en' },
  // ── Independent / no-paywall outlets (direct feeds) ──
  // Journalism you can actually open, without the hard paywalls that Google News
  // aggregation keeps mixing in. Deliberately diverse: multiple geographies and
  // editorial stances so no single outlet (or one leaning) owns any story.
  { region:'World', src:'Al Jazeera', url:'https://www.aljazeera.com/xml/rss/all.xml' },
  { region:'World', src:'France 24', url:'https://www.france24.com/en/rss' },
  { region:'World', src:'The Conversation', url:'https://theconversation.com/us/articles.atom' },
  { region:'World', src:'Middle East Eye', url:'https://www.middleeasteye.net/rss' },
  { region:'World', src:'RFI', url:'https://www.rfi.fr/en/rss' },
  { region:'US', src:'ProPublica', url:'https://www.propublica.org/feeds/propublica/main' },
  { region:'US', src:'The Intercept', url:'https://theintercept.com/feed/?rss' },
  { region:'US', src:'Democracy Now', url:'https://www.democracynow.org/democracynow.rss' },
  { region:'US', src:'Reason', url:'https://reason.com/feed/' },
  { region:'Climate', src:'Grist', url:'https://grist.org/feed/' },
  { region:'Cyber',   src:'404 Media',       url:'https://www.404media.co/rss/' },
  // ── Expanded coverage (every URL below verified reachable with items) ──
  // Europe / Russia / ANZ
  { region:'Europe',  src:'DW',               url:'https://rss.dw.com/rdf/rss-en-all' },
  { region:'Europe',  src:'The Guardian',     url:'https://www.theguardian.com/world/rss' },
  { region:'Europe',  src:'El País',          url:'https://feeds.elpais.com/mrss-s/pages/ep/site/english.elpais.com/portada' },
  { region:'Europe',  src:'Meduza',           url:'https://meduza.io/rss/en/all' },
  { region:'Europe',  src:'The Moscow Times', url:'https://www.themoscowtimes.com/rss/news' },
  { region:'Europe',  src:'TASS',             url:'https://tass.com/rss/v2.xml' },
  { region:'Europe',  src:'CBC World',        url:'https://www.cbc.ca/webfeed/rss/rss-world' },
  { region:'Europe',  src:'ABC Australia',    url:'https://www.abc.net.au/news/feed/51120/rss.xml' },
  { region:'World',   src:'NPR',              url:'https://feeds.npr.org/1004/rss.xml' },
  // Middle East / South & East Asia / Africa
  { region:'Mideast', src:'Times of Israel',  url:'https://www.timesofisrael.com/feed/' },
  { region:'Mideast', src:'Al-Monitor',       url:'https://www.al-monitor.com/rss' },
  { region:'Mideast', src:'Tehran Times',     url:'https://www.tehrantimes.com/rss' },
  { region:'Mideast', src:'Anadolu Agency',   url:'https://www.aa.com.tr/en/rss/default?cat=guncel' },
  { region:'Asia',    src:'Dawn',             url:'https://www.dawn.com/feeds/home' },
  { region:'Asia',    src:'Channel NewsAsia', url:'https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml' },
  { region:'Asia',    src:'Bangkok Post',     url:'https://www.bangkokpost.com/rss/data/topstories.xml' },
  { region:'Africa',  src:'Premium Times',    url:'https://www.premiumtimesng.com/feed' },
  // Humanitarian / disaster / health — these also feed the World map
  { region:'Disaster',src:'ReliefWeb',        url:'https://reliefweb.int/updates/rss.xml' },
  { region:'Disaster',src:'GDACS',            url:'https://www.gdacs.org/xml/rss.xml' },
  { region:'Disaster',src:'FloodList',        url:'https://floodlist.com/feed' },
  { region:'Disaster',src:'Smithsonian GVP',  url:'https://volcano.si.edu/news/WeeklyVolcanoRSS.xml' },
  { region:'Health',  src:'WHO',              url:'https://www.who.int/rss-feeds/news-english.xml' },
  { region:'World',   src:'UN News',          url:'https://news.un.org/feed/subscribe/en/news/all/rss.xml' },
  // Security / cyber incident reporting
  { region:'Security',src:'Bellingcat',       url:'https://www.bellingcat.com/feed/' },
  { region:'Security',src:'The Record',       url:'https://therecord.media/feed' },
  { region:'Cyber',   src:'Krebs on Security',url:'https://krebsonsecurity.com/feed/' },
  { region:'Cyber',   src:'BleepingComputer', url:'https://www.bleepingcomputer.com/feed/' },
  { region:'Cyber',   src:'CISA Advisories',  url:'https://www.cisa.gov/cybersecurity-advisories/all.xml' },
  { region:'Cyber',   src:'SANS ISC',         url:'https://isc.sans.edu/rssfeed.xml' },
  // Energy / shipping / climate / space
  { region:'Energy',  src:'OilPrice',         url:'https://oilprice.com/rss/main' },
  { region:'Energy',  src:'gCaptain',         url:'https://gcaptain.com/feed/' },
  { region:'Climate', src:'Carbon Brief',     url:'https://www.carbonbrief.org/feed' },
  { region:'Space',   src:'Spaceflight Now',  url:'https://spaceflightnow.com/feed/' },
  { region:'Space',   src:'NASA',             url:'https://www.nasa.gov/rss/dyn/breaking_news.rss' },
  // Contact/FIGU-adjacent commentary — free, full-text, no paywall. Single-outlet
  // beat (Plejaren / Billy Meier case reporting), kept as its own region tag so it
  // reads as one voice rather than generic world coverage.
  { region:'FIGU',   src:'They Fly Blog', url:'https://theyflyblog.com/feed/' },
];
const SAMPLE_ITEMS = [
  {title:'Live feeds unreachable — sample item. Markets &amp; clocks remain live.', when:'now', region:'World', src:'SAMPLE', cat:'flat'},
];
// Outlets that hard-paywall their articles. Drop their items so every feed & alert
// link opens a source you can actually read. Matched word-boundary against the
// outlet name Google News attaches to each item.
const PAYWALLED = [
  // US national
  'new york times','nytimes','nyt','wall street journal','wsj','bloomberg','financial times',
  'the economist','washington post','the atlantic','barron','the information',
  'foreign policy','harvard business review','wired','new yorker','los angeles times',
  'chicago tribune','the new republic','american prospect',
  'the week','the dispatch','punchbowl news','the free press','the bulwark',
  'cook political report','foreign affairs','commentary',
  'new york review of books','london review of books','new scientist','spectator',
  'new statesman','prospect magazine','the times','sunday times','the telegraph',
  // US regional (mostly hard paywalled)
  'boston globe','philadelphia inquirer','seattle times','star tribune','st. louis post-dispatch',
  'post-dispatch','denver post','miami herald','sacramento bee','baltimore banner','news & observer',
  // US trade / entertainment / media
  'variety','hollywood reporter','business of fashion','stat news','statnews',
  // Business
  'nikkei','caixin','the australian','business insider','sydney morning herald','the age',
  'forbes','ft.com',
  // International
  'south china morning post','scmp','times of india','hindustan times','economic times',
  'livemint','the hindu','the globe and mail','national post','toronto star','la presse',
  'le monde','le figaro','handelsblatt','frankfurter allgemeine','der spiegel',
  'neue zuercher zeitung','il sole 24 ore','corriere della sera','haaretz','japan times',
  'asahi shimbun'
];
// Free outlets whose name happens to contain a paywalled substring and must
// never be dropped (e.g. "The Times of Israel" contains the "the times" token,
// but is a free site). Runs before the paywall match. Only list genuinely free
// outlets — do NOT list paywalled ones (Times of India, Hindustan Times,
// Economic Times, etc. are real paywalls and stay blocked).
const _FREE_SAFE = ['times of israel'];
const _pwRe = PAYWALLED.map(w=>new RegExp('(^|[^a-z0-9])'+w.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'([^a-z0-9]|$)'));
function isPaywalled(src){
  const s=(src||'').toLowerCase().trim();
  if(!s) return false;
  if(_FREE_SAFE.some(g=>s.includes(g))) return false;
  return _pwRe.some(r=>r.test(s));
}
// Outlet label for a feed card. Direct-RSS outlets carry their own name in `src`,
// while `source` falls back to whatever the feed put in <dc:creator>/<author>
// (e.g. the blogger's initials or the RFI journalist's byline). Prefer the outlet
// name for those; keep `source` for the Google News aggregate, where it is the
// actual publishing outlet.
function outletLabel(it){
  const src=(it.src||'').trim();
  if(src && src!=='Google News') return src;
  return (it.source||'').trim() || src;
}

// Pull raw RSS/Atom text live: try direct (for any CORS-enabled feed), then via
// public CORS proxies. allorigins /get wraps the body in {"contents":...} and is
// currently the most reliable route, so unwrap it. Returns null if unreachable.
const _RSS_PROXIES = [
  'https://api.allorigins.win/get?url=',
  'https://api.allorigins.win/raw?url=',
  'https://api.codetabs.com/v1/proxy?quest=',
  'https://corsproxy.io/?url=',
  'https://api.cors.lol/?url=',
  'https://cors.eu.org/',
];
async function fetchRssLive(url){
  try{ const r=await fetchTimeout(url,9000); if(r.ok){ const t=await r.text(); if(t && /<(rss|feed|item|entry)\b/.test(t)) return t; } }catch(e){}
  const target=encodeURIComponent(url);
  for(const base of _RSS_PROXIES){
    try{
      const r=await fetchTimeout(base+target,8000);
      if(!r.ok) continue;
      let t=await r.text(); if(!t) continue;
      const ct=t.trim();
      if(ct.startsWith('{')){ const j=JSON.parse(ct); t=(j && typeof j.contents==='string')?j.contents:''; }
      if(t && /<(rss|feed|item|entry)\b/.test(t)) return t;
    }catch(e){}
  }
  return null;
}
// fetch one feed fresh through the live route above (hits the outlet live => freshest)
async function fetchFeedProxy(f){
  const xml = await fetchRssLive(f.url);
  if(!xml) return [];
  const doc = new DOMParser().parseFromString(xml,'text/xml');
  const now = Date.now();
  return Array.from(doc.getElementsByTagName('item')).slice(0,20).map(it=>{
    let title=(it.querySelector('title')||{}).textContent||'';
    let source=(it.querySelector('source')||{}).textContent||'';
    const m=title.match(/\s-\s([^-]+)$/);
    if(m && !source){ source=m[1].trim(); title=title.slice(0,m.index).trim(); }
    const pub=(it.querySelector('pubDate')||{}).textContent||'';
    const rawTs=parseTs(pub);
    const ts = isNaN(rawTs) ? 0 : rawTs;    // undatable -> oldest, no fake 'now'
    return { title, source: source||'RSS', link:(it.querySelector('link')||{}).textContent||'', ts, ago: agoLabel(ts, now) };
  }).filter(x=>x.title && !isPaywalled(x.source));
}
// fallback: the same feed through the rss2json gateway (CORS, no key) if the live
// route fails. Note rss2json caches ~hours and caps items, so this is secondary.
async function fetchFeedJSON(f){
  const u = 'https://api.rss2json.com/v1/api.json?rss_url=' + encodeURIComponent(f.url);
  const res = await fetchTimeout(u);
  if(!res.ok) throw new Error('rss2json '+res.status);
  const d = await res.json();
  if(d.status!=='ok') throw new Error('rss2json status');
  const now = Date.now();
  return (d.items||[]).map(it=>{
    let title=(it.title||'').trim(); let source=(it.source||'').trim();
    if(!source){ const m=title.match(/\s-\s([^-]+)$/); if(m){ source=m[1].trim(); title=title.slice(0,m.index).trim(); } }
    const rawTs=parseTs(it.pubDate);
    const ts = isNaN(rawTs) ? 0 : rawTs;    // undatable -> oldest, no fake 'now'
    return { title, source: source||'RSS', link: it.link||'', ts, ago: agoLabel(ts, now) };
  }).filter(x=>x.title && !isPaywalled(x.source));
}
// Freshness window for the committed server-side snapshot (news.js). The cron
// rewrites it every ~30 min, so anything older than this means the scheduler is
// down or the file is absent — fall back to the live proxy/JSON path then.
const NEWS_SNAPSHOT_MAX_AGE = 4 * 60 * 60 * 1000;
function loadNewsFromSnapshot(){
  // Returns {items, via} from window.NEWS if it is present and fresh enough,
  // else null. Recomputes per-item 'ago' against now so age labels stay live
  // even though the snapshot is a committed static file.
  const N = window.NEWS;
  if(!N || !Array.isArray(N.items) || !N.items.length) return null;
  let stamp = 0;
  if(typeof N._updated === 'string'){
    const m = N._updated.replace('UTC','').trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
    if(m) stamp = Date.parse(m[1]+'T'+m[2]+':00Z');
  }
  if(!(stamp > 0) || (Date.now() - stamp) > NEWS_SNAPSHOT_MAX_AGE) return null;
  const now = Date.now();
  const items = N.items
    .map(it => ({ title: it.title, source: it.source, link: it.link,
                  ts: it.ts, region: it.region, src: it.src,
                  ago: agoLabel(it.ts, now) }))
    .filter(x => x.title && !isPaywalled(x.source));
  return { items, via: 'SNAPSHOT' };
}
// ── Public social signals (Telegram / Reddit / X) ────────────────────────────
// Fetched server-side by fetch_social.py into social.js (window.SOCIAL) and read
// same-origin here. These are UNVERIFIED first reports, not edited journalism:
// Telegram comes from public channel previews, Reddit from public Atom feeds, and
// X from Twitter's own public timeline widget — which is cached per handle, so a
// stale handle simply contributes nothing. Everything is freshness-gated below so
// a cached post is never presented as new.
const SOCIAL_MAX_AGE = { TELEGRAM: 72*60*60*1000, REDDIT: 48*60*60*1000, X: 7*24*60*60*1000 };
function loadSocialFromSnapshot(){
  const D = window.SOCIAL;
  if(!D || !Array.isArray(D.items) || !D.items.length) return [];
  const now = Date.now();
  return D.items
    .filter(it => it && it.title)
    .filter(it => platformEnabled(it.region))      // Settings: per-platform switches
    .filter(it => (now - (it.ts||0)) <= (SOCIAL_MAX_AGE[it.region] || 48*60*60*1000))
    .map(it => ({ title: it.title, source: it.source, link: it.link, ts: it.ts,
                  region: it.region || 'SOCIAL', src: it.src || it.source || 'Social',
                  platform: it.platform || it.region || 'SOCIAL', ago: agoLabel(it.ts, now) }));
}
// Balanced feed selection. A flat newest-N slice lets the highest-volume wire
// (Google News runs ~100 items/day) own the whole panel: a low-volume outlet —
// a blog that posts twice a week — never survives the cut, no matter how fresh
// its latest post is. Round-robin by source with a per-source cap keeps the
// panel genuinely multi-outlet; any slots left over are filled by pure recency.
function balancedFeed(list, perSource, max){
  const bySrc = new Map();
  for(const it of list){
    const k = it.src || it.source || 'News';
    if(!bySrc.has(k)) bySrc.set(k, []);
    bySrc.get(k).push(it);
  }
  const out=[], taken=new Set();
  // pass 1: every source gets its first slot before any source gets a second
  for(let round=0; round<perSource && out.length<max; round++){
    for(const arr of bySrc.values()){
      if(round < arr.length && out.length < max){ out.push(arr[round]); taken.add(arr[round]); }
    }
  }
  // pass 2: fill remaining slots by recency
  for(const it of list){
    if(out.length>=max) break;
    if(!taken.has(it)){ out.push(it); taken.add(it); }
  }
  return out.sort((a,b)=>b.ts-a.ts);
}
async function loadNews(){
  $('#intelSrc').textContent = 'CONTACTING…';
  let items=[]; let via='';
  // Preferred path: committed server-side snapshot (news.js) — instant and
  // independent of flaky public CORS proxies. Only if it is absent/stale do we
  // race the live proxy/JSON channels.
  const snap = loadNewsFromSnapshot();
  if(snap){
    items = snap.items; via = 'SNAPSHOT';
  }else{
    // Per feed, race a fresh CORS-proxy fetch against the rss2json fallback at the
    // same time (both bounded individually) and prefer the fresh proxy result when
    // it yields items. Everything runs in parallel, so the whole pass resolves in a
    // few seconds rather than one slow channel holding up the panel.
    const settled = await Promise.all(NEWS_FEEDS.map(async f=>{
      const [proxyRes, jsonRes] = await Promise.all([
        fetchFeedProxy(f).catch(()=>null),
        fetchFeedJSON(f).catch(()=>null)
      ]);
      const useProxy = proxyRes && proxyRes.length;
      return { via: useProxy?'PROXY':'JSON', list: (useProxy?proxyRes:jsonRes) || [] };
    }));
    let proxFeeds=0;
    settled.forEach((r,i)=>{
      if(r.list && r.list.length){ if(r.via==='PROXY') proxFeeds++; items.push(...r.list.map(it=>({...it, region:NEWS_FEEDS[i].region, src:NEWS_FEEDS[i].src}))); }
    });
    via = items.length ? (proxFeeds?'PROXY':'JSON') : '';
  }
  // Merge the committed public social snapshot (Telegram / Reddit / X) into the
  // same pool so those outlets appear as ordinary feed cards, tagged by platform.
  // Each platform has already been freshness-gated on its own window.
  const social = loadSocialFromSnapshot();
  if(social.length){
    items = items.concat(social);
    via = via ? via + '+SOCIAL' : 'SOCIAL';
  }
  if(!items.length){
    S.news = SAMPLE_ITEMS.map(it=>({...it,when:'now',ago:'0m'}));
    $('#intelSrc').textContent = 'RSS UNREACHABLE · SAMPLE';
  }else{
    // dedupe by title; sort newest-first; drop ancient leftovers so feed & map are live
    const cutoff = Date.now() - 48*60*60*1000;
    const seen = new Set();
    // social items carry their own (longer) platform freshness window — don't
    // re-cut them at the 48h news horizon.
    const recent = items.filter(it=> it.platform || it.ts>=cutoff)
      .sort((a,b)=>b.ts-a.ts)
      .filter(it=>{ const k=(it.title||'').toLowerCase().trim(); if(!k||seen.has(k)) return false; seen.add(k); return true; });
    // Region focus (Settings): filtered before the balanced selection so a chosen
    // subset still gets one slot per source rather than surviving on luck. An empty
    // selection means "everything".
    const pool = SET.regions.length ? recent.filter(it=>SET.regions.indexOf(it.region || 'News') >= 0) : recent;
    S.news = balancedFeed(pool.length ? pool : recent, 3, 90);
    if(SET.regions.length && !pool.length){
      $('#intelSrc').textContent = 'LIVE · NO ITEMS IN FOCUS REGIONS';
    }else{
      $('#intelSrc').textContent = 'LIVE · ' + (via || 'FEED') + (SET.regions.length ? ' · FOCUS' : '');
    }
    setStatus(true, 'STATUS: ONLINE — MARKETS + INTEL LIVE');
  }
  $('#feedFresh').textContent = 'updated '+new Date().toLocaleTimeString('en-GB');
  // Prophecy source selection: use the richer AUTHORED causal analyses
  // (prophecy-authors.js, written a few times a day by the scheduled causal
  // job from this feed) while they are fresh; otherwise fall back to the
  // always-on in-browser live engine (live-prophesy.js). Coverage counts are
  // always recomputed live against the current headlines either way.
  try{
    const AUTH = window.PROPHECIES_AUTHORED || null;
    const STAMP = window.PROPHECIES_AUTHORED_STAMP || '';
    let fresh = false;
    if(AUTH && AUTH.length && STAMP){
      const t = new Date(STAMP.replace(' ', 'T') + (/:00$/.test(STAMP) ? '' : ':00'));
      fresh = !isNaN(t) && (Date.now() - t.getTime()) < 24 * 60 * 60 * 1000;
    }
    if(fresh && AUTH && AUTH.length){
      window.PROPHECIES = Object.assign(AUTH.slice(), { _updated: STAMP });
    } else if(typeof window.buildLiveProphecies === 'function'){
      const live = window.buildLiveProphecies(S.news);
      live._updated = new Date().toLocaleString('en-GB');
      window.PROPHECIES = live;
    } else {
      window.PROPHECIES = [];
    }
  }catch(e){ /* keep last good list */ }
  // Render each dependent panel independently so one panel bug never blanks the rest.
  [renderFeed, renderAlerts, renderAmber, renderFloods, renderWeather, renderOutbreaks, renderDefcon, renderBrief, renderWorld, renderProphecy, ()=>{ if(window.gmRender) window.gmRender(); }].forEach(fn=>{ try{ fn(); }catch(e){ /* isolate */ } });
}
function renderFeed(){
  // Slot guarantee: take one (newest) item per source first, then fill the rest
  // by recency, then sort the selection newest-first so the list still reads
  // chronologically. Without this a two-posts-a-week outlet can never outrank
  // the wire on a 30-slot panel, so it silently never appears. The cap is set
  // above the outlet count so every configured source gets a slot each cycle.
  const list = balancedFeed(S.news, 3, 60);
  $('#feedCount').textContent = list.length + (S.news.length>list.length?'+':list.length===1?' item':' items');
  $('#feed').innerHTML = list.map(it=>`
    <a class="fitem${it.platform?' social':''}" href="${esc(it.link)}" target="_blank" rel="noopener">
      <span class="when">${it.ago}</span>
      <span class="felem">
        <div class="ftitle">${esc(it.title)}</div>
        <div class="fmeta">
          <span class="tag region">${esc(it.region||'News')}</span>
          <span class="tag src">${esc(outletLabel(it))}</span>
          ${it.platform?`<span class="tag unverified" title="Unverified public ${esc(it.platform)} post — first report, not edited journalism">unverified</span>`:''}
        </div>
      </span>
    </a>`).join('');
}

/* ══════════════ 5. ALERTS ══════════════ */
const ALERT_KEYWORDS = [
  {k:'cyber|hack|breach|ransom|leak', sev:'high', label:'CYBER'},
  {k:'war|milit|conflict|attack|strike|invasion', sev:'high', label:'SECURITY'},
  {k:'sanction|tariff|trade war|embargo', sev:'mid', label:'TRADE'},
  {k:'energy|oil|gas|supply', sev:'mid', label:'ENERGY'},
  {k:'crash|plunge|slump|rout|tumble', sev:'high', label:'MARKET'},
  {k:'rally|surge|record high', sev:'low', label:'MARKET'},
  {k:'rate|inflation|central bank', sev:'mid', label:'MACRO'},
];
function renderAlerts(){
  const alerts=[];
  // Real seismic events first: measured magnitude/depth from USGS, not keyword
  // inference. M4.5+ within 48h, strongest first — a quake is a fact with a
  // timestamp, so it outranks anything derived from a headline.
  const Q = window.QUAKES;
  if(Q && Array.isArray(Q.quakes)){
    const qcut = Date.now() - 48*60*60*1000;
    Q.quakes.filter(q=>q.mag>=4.5 && (q.ts||0)>=qcut)
      .sort((a,b)=>b.mag-a.mag).slice(0,6).forEach(q=>{
        alerts.push({sev: q.mag>=6?'high':'mid', label:'SEISMIC', fast:true,
                     title:'M'+q.mag+' — '+q.place+(q.depth!=null?' · depth '+q.depth+' km':'')+
                           (q.tsunami?' · TSUNAMI FLAG':''),
                     when: agoLabel(q.ts, Date.now()), src:'USGS', link:q.url||''});
      });
  }
  S.news.forEach(it=>{
    const t=(it.title||'').toLowerCase()+' '+(it.region||'').toLowerCase();
    for(const a of ALERT_KEYWORDS){
      if(new RegExp(a.k).test(t)){
        alerts.push({sev:a.sev,label:a.label,title:it.title,when:it.ago,src:it.source,link:it.link||''});
        break;
      }
    }
  });
  const sevRank={high:0,mid:1,low:2};
  // Measured events (seismic) lead the list within their severity band.
  const top = alerts.slice(0,20).sort((x,y)=>(sevRank[x.sev]-sevRank[y.sev]) || ((y.fast?1:0)-(x.fast?1:0))).slice(0,14);
  const sevTxt={high:'HIGH',mid:'MED',low:'LOW'};
  const cell = a => a.link
    ? `<a class="alert sev-${a.sev} alertlink" href="${esc(a.link)}" target="_blank" rel="noopener">
        <span class="sev">${a.label}</span>
        <span class="at">${a.when}</span>
        <div class="ab">
          <div class="atitle">${esc(a.title)}</div>
          <div class="asrc">${sevTxt[a.sev]} PRIORITY · ${esc(a.src||'')} · open ↗</div>
        </div>
      </a>`
    : `<div class="alert sev-${a.sev}">
        <span class="sev">${a.label}</span>
        <span class="at">${a.when}</span>
        <div class="ab">
          <div class="atitle">${esc(a.title)}</div>
          <div class="asrc">${sevTxt[a.sev]} PRIORITY · ${esc(a.src||'')}</div>
        </div>
      </div>`;
  $('#alertCount').textContent = top.length ? top.length+' active' : '0 active';
  $('#alertlist').innerHTML = top.length? top.map(cell).join('') : `<div class="ph mono" style="padding:18px">No priority alerts in current feed.</div>`;
}

/* ══════════════ 5b. AMBER (NCMEC missing-child alerts, real data) ══════════════ */
function renderAmber(){
  const A = window.AMBER;
  const bar = $('#amberbar');
  const countEl = $('#amberCount'); const srcEl = $('#amberSrc');
  // The switch is the one control for missing-child content: it owns the map
  // pins, the globe pins and this panel, so turning it off must empty the panel
  // too — a card of cases sitting under an "off" switch reads as a broken toggle.
  const card = $('#ambercard'); if(card) card.hidden = !SET.amber;
  if(!bar){ return; }
  if(!SET.amber){
    if(countEl) countEl.textContent = '';
    bar.innerHTML = '';
    return;
  }
  if(!A || !Array.isArray(A.cases) || !A.cases.length){
    if(countEl) countEl.textContent='0 active';
    if(srcEl) srcEl.textContent='NCMEC · OFFLINE';
    bar.innerHTML = `<div class="ph mono" style="padding:16px">Missing-child alert feed unavailable right now — retrying on next refresh. If this persists, the NCMEC feed is unreachable from this network.</div>`;
    return;
  }
  const cases = A.cases;
  if(countEl) countEl.textContent = cases.length+' active';
  if(srcEl) srcEl.textContent = 'NCMEC · '+(A._updated||'').split(' ')[0];
  const item = c => `
    <div class="amberitem">
      <div class="amflag">◉</div>
      <div class="ambody">
        <div class="amtitle"><b>${esc(c.name)}</b>${c.age!=null?' · age now '+c.age:''}</div>
        <div class="ammeta">Missing from <b>${esc(c.loc||c.city||'Location undisclosed')}</b>${c.missing?' · '+esc(c.missing):''}</div>
        <div class="amsrc">Real case · NCMEC missing-children registry · ${c.link?`<a href="${esc(c.link)}" target="_blank" rel="noopener">poster ↗</a>`:'source: NCMEC'} · Report tips: 1-800-THE-LOST</div>
      </div>
    </div>`;
  bar.innerHTML = cases.slice(0,12).map(item).join('');
  // coverage honesty: never claim this US-anchored feed is worldwide
  const note = document.getElementById('amberCoverage');
  if(note) note.textContent = 'Coverage: NCMEC missing-child alert cases (US-anchored registry). Not a global AMBER-activation feed — verify locally.';
}

/* ══════════════ 5c. FLOOD REPORT (GDACS global + NOAA/NWS, real data) ══════════════ */
function floodRank(l){ return l === 'Red' ? 0 : (l === 'Orange' ? 1 : 2); }
/* ══════════════ 2x. SEC EDGAR — insider & institutional filings ══════════════
   Snapshot-only, like the amber / flood / outbreak panels. SEC requires a
   descriptive User-Agent on every request and does not answer cross-origin
   browser calls, so fetch_edgar.py commits edgar.js and this panel draws it.
   The Form 4 transaction code is read out of each filing by the fetcher: a
   Form 4 without its code cannot honestly be labelled a buy or a sell, because
   grants, option exercises and tax withholding are filed on the same form. */
let _edTab = 'insiders';
function edSideChip(side){
  const cls = side === 'buy' ? 'ed-buy' : (side === 'sell' ? 'ed-sell' : 'ed-other');
  const label = side === 'buy' ? 'BUY' : (side === 'sell' ? 'SELL' : String(side || 'other').toUpperCase());
  return '<span class="edside ' + cls + '">' + esc(label) + '</span>';
}
function edMoney(v){
  if(!(v > 0)) return '—';
  return v >= 1e9 ? '$' + (v/1e9).toFixed(2) + 'B'
       : v >= 1e6 ? '$' + (v/1e6).toFixed(2) + 'M'
       : v >= 1e3 ? '$' + (v/1e3).toFixed(0) + 'K' : '$' + v.toFixed(0);
}
function renderEdgar(){
  const box = $('#edlist'); if(!box) return;
  const E = window.EDGAR;
  const cEl = $('#edCount'), sEl = $('#edSrc');
  if(!E){
    if(cEl) cEl.textContent = '—';
    if(sEl) sEl.textContent = 'SEC · EDGAR OFFLINE';
    box.innerHTML = '<div class="ph mono" style="padding:16px">No SEC filing snapshot available.</div>';
    return;
  }
  const C = E.counts || {};
  if(cEl) cEl.textContent = (C.buys||0) + ' insider buys · ' + (C.funds||0) + ' 13F · ' + (C.events||0) + ' 8-K';
  if(sEl) sEl.textContent = 'SEC · EDGAR' + (E._updated ? ' · ' + String(E._updated).slice(0,10) : '');

  const rows = _edTab === 'insiders' ? (E.insiders || [])
             : _edTab === 'funds'    ? (E.funds || [])
             : (E.events || []);

  let html = '';
  if(_edTab === 'insiders'){
    html = rows.map(i => `
      <div class="editem">
        ${edSideChip(i.side)}
        <div class="edbody">
          <div class="edtitle">${esc(i.company || i.entity || '')}${i.ticker ? ' · ' + esc(i.ticker) : ''}</div>
          <div class="edmeta">${esc(i.owner || '')}${i.role ? ' · ' + esc(i.role) : ''} · ${Number(i.shares || 0).toLocaleString('en-US')} sh${i.price ? ' @ $' + Number(i.price).toFixed(2) : ''} · ${edMoney(i.value)}${i.code ? ' · code ' + esc(i.code) : ''}</div>
          <div class="edsrc">${esc(String(i.date || i.filed || '').slice(0,10))} · Form 4${i.url ? ' · <a href="' + esc(i.url) + '" target="_blank" rel="noopener">filing ↗</a>' : ''}</div>
        </div>
      </div>`).join('');
  } else {
    html = rows.map(f => `
      <div class="editem">
        <span class="edside ed-other">${esc(f.form || '')}</span>
        <div class="edbody">
          <div class="edtitle">${esc(f.entity || '')}</div>
          <div class="edmeta">${_edTab === 'funds' ? 'Institutional holdings report' : 'Material event filing'}${f.role ? ' · ' + esc(f.role) : ''}</div>
          <div class="edsrc">${esc(String(f.filed || '').slice(0,10))}${f.cik ? ' · CIK ' + esc(f.cik) : ''}${f.url ? ' · <a href="' + esc(f.url) + '" target="_blank" rel="noopener">filing ↗</a>' : ''}</div>
        </div>
      </div>`).join('');
  }
  if(!html) html = '<div class="ph mono" style="padding:16px">Nothing filed in this category right now.</div>';
  box.innerHTML = html;
}
function wireEdTabs(){
  $$('.edtab').forEach(b => b.addEventListener('click', () => {
    _edTab = b.getAttribute('data-ed') || 'insiders';
    $$('.edtab').forEach(x => x.setAttribute('aria-selected', String(x === b)));
    renderEdgar();
  }));
}

/* ══════════════ 2y. Public CCTV — owner-published live traffic cameras ══════
   Snapshot-driven like the other panels: fetch_cams.py verifies each camera's
   still image AND its HLS playlist before writing cams.js, so nothing here is a
   dead feed. Stills re-pull every minute; clicking a tile plays the live stream.
   Only cameras their operator published are listed — never devices found by
   scanning, or indexed because they were left misconfigured and exposed. */
let _camHls = null, _camTimer = null;
function camMeta(c){
  return [c.region, c.route || c.place].filter(Boolean).join(' · ');
}
function renderCams(){
  const g = $('#camGrid'); if(!g) return;
  const C = window.CAMS;
  const cEl = $('#camCount'), sEl = $('#camSrc');
  if(!C || !(C.cams || []).length){
    if(cEl) cEl.textContent = '—';
    if(sEl) sEl.textContent = 'CALTRANS OFFLINE';
    g.innerHTML = '<div class="ph mono" style="padding:16px">No public camera snapshot available.</div>';
    return;
  }
  const live = C.cams.filter(c => c.kind === 'video').length;
  const regions = Array.from(new Set(C.cams.map(c => c.region).filter(Boolean))).length;
  if(cEl) cEl.textContent = C.cams.length + ' cameras · ' + live + ' live video · ' + regions + ' regions';
  if(sEl) sEl.textContent = (C.source || 'Caltrans') + (C._updated ? ' · ' + String(C._updated).slice(0,10) : '');

  g.innerHTML = C.cams.map((c, i) => (
    '<button class="camtile" type="button" data-i="' + i + '" title="' +
        (c.kind === 'video' ? 'Watch live video: ' : 'View camera: ') + esc(c.name) + '">' +
      '<img data-cam="' + i + '" loading="lazy" referrerpolicy="no-referrer" alt="' + esc(c.name) + '" src="' + esc(c.img) + '">' +
      '<span class="camtag' + (c.kind === 'video' ? '' : ' camtag-still') + '">' +
        (c.kind === 'video' ? '● LIVE VIDEO' : '● LIVE STILL') + (c.res ? ' ' + esc(c.res) : '') + '</span>' +
      '<span class="camlabel">' + esc(c.name) + (camMeta(c) ? '<em>' + esc(camMeta(c)) + '</em>' : '') + '</span>' +
    '</button>')).join('');

  $$('.camtile').forEach(t => t.addEventListener('click', () => playCam(parseInt(t.getAttribute('data-i'), 10))));

  // the source refreshes its stills every 1-5 minutes; re-pull each minute, but
  // not while the tab is hidden — no point burning bandwidth nobody is looking at
  if(_camTimer) clearInterval(_camTimer);
  _camTimer = setInterval(() => {
    if(document.hidden || !window.CAMS) return;
    $$('#camGrid img[data-cam]').forEach(im => {
      const c = (window.CAMS.cams || [])[parseInt(im.getAttribute('data-cam'), 10)];
      if(c) im.src = c.img + (c.img.indexOf('?') >= 0 ? '&' : '?') + 't=' + Date.now();
    });
  }, 60000);
}
function playCam(i){
  const C = window.CAMS; if(!C || !(C.cams || [])[i]) return;
  const c = C.cams[i], box = $('#camPlayer'), v = $('#camVideo');
  if(!box || !v) return;
  box.hidden = false;
  const now = $('#camNow');
  if(now) now.textContent = c.name + (c.route ? ' · ' + c.route : '') + (c.res ? ' · ' + c.res : '');
  stopCam(true);
  if(c.stream && window.Hls && window.Hls.isSupported()){
    _camHls = new Hls({ lowLatencyMode:true, enableWorker:true, maxBufferLength:8 });
    _camHls.loadSource(c.stream);
    _camHls.attachMedia(v);
    _camHls.on(Hls.Events.MANIFEST_PARSED, () => v.play().catch(() => {}));
    _camHls.on(Hls.Events.ERROR, (e, d) => {
      if(d && d.fatal && now) now.textContent += ' — stream unavailable right now';
    });
  } else if(v.canPlayType('application/vnd.apple.mpegurl')){
    v.src = c.stream;
    v.play().catch(() => {});
  }
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
function stopCam(keepOpen){
  const v = $('#camVideo'), box = $('#camPlayer');
  if(_camHls){ try { _camHls.destroy(); } catch(e){} _camHls = null; }
  if(v){ try { v.pause(); } catch(e){} v.removeAttribute('src'); try { v.load(); } catch(e){} }
  if(box && !keepOpen) box.hidden = true;
}
function wireCamStop(){ const b = $('#camStop'); if(b) b.addEventListener('click', () => stopCam(false)); }

function renderFloods(){
  const bar = $('#floodlist'); if(!bar) return;
  const F = window.FLOODS;
  const cEl = $('#floodCount'), sEl = $('#floodSrc');
  if(!F || !Array.isArray(F.events) || !F.events.length){
    if(cEl) cEl.textContent = '0 active';
    if(sEl) sEl.textContent = 'GDACS · OFFLINE';
    bar.innerHTML = `<div class="ph mono" style="padding:16px">Flood feed unavailable right now — retrying on next refresh. If this persists the GDACS/NWS feeds are unreachable.</div>`;
    return;
  }
  const ev = F.events.slice().sort((a,b)=> floodRank(a.level) - floodRank(b.level)
              || String(b.from||'').localeCompare(String(a.from||'')));
  if(cEl) cEl.textContent = F.global + ' global' + (F.usWarnings ? ' · ' + F.usWarnings + ' US' : '');
  if(sEl) sEl.textContent = 'GDACS · ' + String(F._updated||'').slice(0,10);
  const chip = l => {
    const c = l === 'Red' ? 'fl-red' : (l === 'Orange' ? 'fl-orange' : 'fl-green');
    return `<span class="fllevel ${c}">${esc(l)}</span>`;
  };
  bar.innerHTML = ev.slice(0,10).map(e=>`
    <div class="flitem">
      ${chip(e.level)}
      <div class="flbody">
        <div class="fltitle">${esc(e.name)}</div>
        <div class="flmeta">${esc(e.country || 'Location undisclosed')}${e.from ? ' · ' + esc(e.from) + (e.to ? ' → ' + esc(e.to) : '') : ''}</div>
        <div class="flsrc">Real event · GDACS global flood alerting${e.report ? ` · <a href="${esc(e.report)}" target="_blank" rel="noopener">report ↗</a>` : ''}</div>
      </div>
    </div>`).join('')
    + `<div class="flnote">${F.global} active global flood alerts — ${F.red} red · ${F.orange} orange across ${(F.countries||[]).length} countries.`
    + ` US: ${F.usWarnings} NWS flood warning${F.usWarnings === 1 ? '' : 's'}. Source: GDACS (EU JRC) + NOAA/NWS.</div>`;
}

/* ══════════════ 5e. WEATHER REPORT (Open-Meteo, keyless) ══════════════ */
function renderWeather(){
  const bar = $('#weathergrid'); if(!bar) return;
  const W = window.WEATHER;
  const cEl = $('#weatherCount'), sEl = $('#weatherSrc');
  if(!W || !Array.isArray(W.cities) || !W.cities.length){
    if(cEl) cEl.textContent = '0 cities';
    if(sEl) sEl.textContent = 'Open-Meteo · OFFLINE';
    bar.innerHTML = `<div class="ph mono" style="padding:16px">Weather feed unavailable right now — retrying on next refresh. If this persists Open-Meteo is unreachable.</div>`;
    return;
  }
  if(cEl) cEl.textContent = W.count + ' cities';
  if(sEl) sEl.textContent = 'Open-Meteo · ' + String(W._updated||'').slice(0,10);
  const t = v => (v==null || v==='' || isNaN(v)) ? '—' : Math.round(v);
  bar.innerHTML = W.cities.map(c=>`
    <div class="wtile">
      <div class="wcity">${esc(c.city)}</div>
      <div class="wmain"><span class="wemoji">${esc(c.emoji)}</span><span class="wtemp">${t(c.tempC)}°</span></div>
      <div class="wcond">${esc(c.cond)}</div>
      <div class="wmeta">H ${t(c.tMax)}° · L ${t(c.tMin)}°</div>
      <div class="wmeta2">💧 ${t(c.humidity)}% · 💨 ${t(c.windKmh)} km/h</div>
    </div>`).join('')
    + `<div class="flnote">Current conditions for ${W.count} major world cities — the same set as the World Clock. Feels-like ${W.cities.some(c=>c&&c.feelsC!=null&&Math.round(c.feelsC)!==Math.round(c.tempC))?'is shown as the apparent temperature where it differs; ':''}humidity is relative, wind is km/h, and H/L is today's forecast high/low. Source: Open-Meteo (free, keyless global forecast API).</div>`;
}

/* ══════════════ 5f. OUTBREAK REPORT (WHO Disease Outbreak News, real data) ══════════════ */
function renderOutbreaks(){
  const bar = $('#outbreaklist'); if(!bar) return;
  const O = window.OUTBREAKS;
  const cEl = $('#outbreakCount'), sEl = $('#outbreakSrc');
  if(!O || !Array.isArray(O.items) || !O.items.length){
    if(cEl) cEl.textContent = '0 reports';
    if(sEl) sEl.textContent = 'WHO · OFFLINE';
    bar.innerHTML = `<div class="ph mono" style="padding:16px">Outbreak feed unavailable right now — retrying on next refresh. If this persists the WHO DON feed is unreachable.</div>`;
    return;
  }
  // only current bulletins: WHO DON is an archive, so keep the last 120 days and
  // surface older ones as an explicit archive count rather than as "live" reports
  const nowMs = Date.now();
  const recent = O.items.filter(o => {
    const t = Date.parse(o.date || '');
    return isNaN(t) || (nowMs - t) <= 120 * 24 * 3600e3;
  });
  const archive = O.items.length - recent.length;
  if(cEl) cEl.textContent = recent.length + ' recent' + (O.countries ? ' · ' + O.countries.length + ' countries' : '');
  if(sEl) sEl.textContent = 'WHO DON · ' + String(O.latest || O._updated || '').slice(0, 10);
  const items = recent.slice(0, 12);
  if(!items.length){
    bar.innerHTML = `<div class="ph mono" style="padding:16px">No WHO outbreak bulletins in the last 120 days — ${archive} older bulletins sit in the WHO archive.</div>`;
    return;
  }
  bar.innerHTML = items.map(o=>`
    <div class="obitem">
      <div class="obflag">☣</div>
      <div class="obbody">
        <div class="obtitle">${esc(o.disease || o.title)}</div>
        <div class="obmeta"><span class="obcountry">${esc(o.country || 'Multi-location')}</span>${o.date ? ' · ' + esc(o.date) : ''}</div>
        ${o.summary ? `<div class="obsum">${esc(o.summary)}</div>` : ''}
        <div class="obsrc">Official WHO Disease Outbreak News bulletin${o.url ? ` · <a href="${esc(o.url)}" target="_blank" rel="noopener">WHO DON ${esc(o.id || '')} ↗</a>` : ''}</div>
      </div>
    </div>`).join('')
    + `<div class="outbreaknote">${recent.length} WHO Disease Outbreak News bulletins in the last 120 days${archive ? ` · ${archive} older in the WHO archive (not shown)` : ''} · ${O.geocoded || 0} placed on the map. Source: World Health Organization — official outbreak bulletins, not news reports.</div>`;
}

/* ══════════════ 5f. LIVE BROADCASTS (direct HLS from broadcaster CDNs) ══════════════
   No YouTube anywhere: each channel is the broadcaster's OWN public HLS endpoint.
   Every source below was verified reachable cross-origin (Access-Control-Allow-
   Origin present on the master AND the media playlist), so playback happens
   natively in this page — no account, no sign-in wall, no embed restriction.
   Each channel carries fallback sources; if one is unreachable from the viewer's
   network the player advances to the next automatically. */
const LIVE_CHANNELS = [
  { name:'DW English',  region:'Germany',       srcs:['https://dwamdstream102.akamaized.net/hls/live/2015525/dwstream102/index.m3u8'] },
  { name:'Tagesschau',  region:'Germany · ARD', srcs:['https://tagesschau.akamaized.net/hls/live/2020115/tagesschau/tagesschau_1/master.m3u8'] },
  { name:'Al Arabiya',  region:'UAE',           srcs:['https://live.alarabiya.net/alarabiapublish/alarabiya.smil/playlist.m3u8'] },
  { name:'WION',        region:'India',         srcs:['https://d7x8z4yuq42qn.cloudfront.net/index_7.m3u8'] },
  { name:'NDTV 24x7',   region:'India',         srcs:['https://ndtv24x7elemarchana.akamaized.net/hls/live/2003678/ndtv24x7/master.m3u8'] },
  { name:'CNA',         region:'Singapore',     srcs:['https://d2e1asnsl7br7b.cloudfront.net/7782e205e72f43aeb4a48ec97f66ebbe/index.m3u8',
                                                      'https://d2e1asnsl7br7b.cloudfront.net/7782e205e72f43aeb4a48ec97f66ebbe/index_5.m3u8'] },
  { name:'Arirang TV',  region:'South Korea',   srcs:['https://amdlive-ch01-ctnd-com.akamaized.net/arirang_1ch/smil:arirang_1ch.smil/playlist.m3u8'] },
  { name:'Reuters',     region:'Global',        srcs:['https://amg00453-reuters-amg00453c1-rakuten-uk-2110.playouts.now.amagi.tv/playlist/amg00453-reuters-reuters-rakutenuk/playlist.m3u8'] },
  { name:'VOA Africa',  region:'US · Africa',   srcs:['https://voa-ingest.akamaized.net/hls/live/2033874/tvmc06/playlist.m3u8'] },
  { name:'DW Arabic',   region:'Germany',       srcs:['https://dwamdstream104.akamaized.net/hls/live/2015530/dwstream104/index.m3u8'] },
];
let _liveCur = null, _liveHls = null;

function liveMessage(msg, bad){
  const box = $('#livePlayer'); if(!box) return;
  box.innerHTML = `<div class="livemsg mono${bad ? ' bad' : ''}">${esc(msg)}</div>`;
}
function playLiveSource(i){
  const ch = LIVE_CHANNELS.find(c => c.name === _liveCur); if(!ch) return;
  if(i >= ch.srcs.length){
    liveMessage('All sources for ' + ch.name + ' are unreachable from your network right now — try another channel.', true);
    return;
  }
  const box = $('#livePlayer'); if(!box) return;
  if(_liveHls){ try{ _liveHls.destroy(); }catch(e){} _liveHls = null; }
  if(i === 0){
    box.innerHTML = '<video class="livevideo" playsinline muted autoplay controls referrerpolicy="no-referrer"></video>' +
                    '<div class="livebadge">● LIVE</div>';
  }
  const v = box.querySelector('video'); if(!v) return;
  const url = ch.srcs[i];
  const advance = () => playLiveSource(i + 1);
  if(window.Hls && Hls.isSupported()){
    const hls = new Hls({ lowLatencyMode:true, enableWorker:true,
      manifestLoadingTimeOut:12000, manifestLoadingMaxRetry:1, fragLoadingMaxRetry:2 });
    _liveHls = hls;
    hls.loadSource(url);
    hls.attachMedia(v);
    hls.on(Hls.Events.MANIFEST_PARSED, () => { v.play().catch(()=>{}); });
    hls.on(Hls.Events.ERROR, (e, data) => { if(data && data.fatal) advance(); });
  }else if(v.canPlayType('application/vnd.apple.mpegurl')){
    v.src = url;                              // Safari / iOS native HLS
    v.addEventListener('error', advance, { once:true });
    v.play().catch(()=>{});
  }else{
    liveMessage('This browser cannot play HLS streams.', true);
  }
}
function setLiveChannel(name){
  _liveCur = name;
  document.querySelectorAll('#liveChips .lchip').forEach(b => b.classList.toggle('is-on', b.dataset.ch === name));
  playLiveSource(0);
}
function initLive(){
  const box = $('#liveChips'); if(!box) return;
  box.innerHTML = LIVE_CHANNELS.map((c, i) =>
    `<button class="lchip${i === 0 ? ' is-on' : ''}" type="button" data-ch="${esc(c.name)}" title="${esc(c.region)}"><span class="ldot"></span>${esc(c.name)}</button>`).join('');
  const cnt = $('#liveCount');
  if(cnt) cnt.textContent = LIVE_CHANNELS.length + ' channels' + (window.Hls ? '' : ' · native');
  box.querySelectorAll('.lchip').forEach(b => b.addEventListener('click', () => setLiveChannel(b.dataset.ch)));
  // start the first channel only once the card is actually on screen
  const card = document.querySelector('.card.live');
  if(!card || !('IntersectionObserver' in window)){ setLiveChannel(LIVE_CHANNELS[0].name); return; }
  const io = new IntersectionObserver(ents => {
    ents.forEach(e => {
      if(e.isIntersecting && !_liveCur){ setLiveChannel(LIVE_CHANNELS[0].name); io.disconnect(); }
    });
  }, { rootMargin:'250px' });
  io.observe(card);
}

/* ══════════════ 5d. GLOBAL READINESS (DEFCON-style, derived from live data) ══════════════ */
// Honest framing: the US does not publish DEFCON in real time. This is an
// independent, transparent composite of live open data, clearly labelled as
// derived — never presented as an official government readiness level.
function renderDefcon(){
  const body = $('#defconbody'); if(!body) return;
  const F = window.FLOODS || {}, Q = window.QUAKES || {}, OB = window.OUTBREAKS || {};
  const now = Date.now(), wk = 7 * 24 * 3600e3;
  // Each sub-index is normalised to 0..1 so one busy feed (e.g. a quiet-season
  // quake count) cannot saturate the gauge on its own. Weighted, then scaled.
  const fRed = F.red || 0, fOrg = F.orange || 0;
  const floodIdx = Math.min(1, fRed / 20 + fOrg / 60);

  const qs = (Q.quakes || []).filter(q => (q.ts || 0) >= now - wk);
  const maxQ = qs.reduce((m, q) => Math.max(m, q.mag || 0), 0);
  const big = qs.filter(q => (q.mag || 0) >= 5.5).length;
  const quakeIdx = Math.min(1, Math.max(0, (maxQ - 5.0)) / 3.5 + Math.min(0.3, big / 40));

  const recentOb = (OB.items || []).filter(o => {
    const t = Date.parse(o.date || '');
    return !isNaN(t) && (now - t) <= 90 * 24 * 3600e3;
  });
  const obCountries = new Set(recentOb.map(o => o.country).filter(Boolean)).size;
  const obIdx = Math.min(1, Math.min(0.5, recentOb.length / 30) + Math.min(0.3, obCountries / 20));

  let high = 0;
  (S.news || []).forEach(n => {
    const t = ((n.title || '') + ' ' + (n.region || '')).toLowerCase();
    if(/cyber|hack|breach|ransom|war|milit|conflict|attack|strike|invasion|crash|plunge|rout/.test(t)) high++;
  });
  const newsIdx = Math.min(0.25, high / 80);

  const score = Math.round(100 * (0.28 * floodIdx + 0.28 * quakeIdx + 0.24 * obIdx + 0.20 * newsIdx));
  const lvl = score < 18 ? 5 : (score < 36 ? 4 : (score < 58 ? 3 : (score < 78 ? 2 : 1)));
  const LAB = {5:'Normal readiness',4:'Increased watch',3:'Elevated',2:'High',1:'Maximum'};
  const COL = {5:'#22c55e',4:'#38bdf8',3:'#f59e0b',2:'#f97316',1:'#ef4444'};
  const col = COL[lvl];
  const pctOf = v => Math.round(v * 100) + '%';
  const sEl = $('#defconSrc'); if(sEl) sEl.textContent = 'DERIVED · ' + String(F._updated || '').slice(11, 16) + ' UTC';
  body.innerHTML = `
    <div class="dcwrap">
      <div class="dcnum" style="color:${col}">${lvl}<small>DEFCON</small></div>
      <div class="dcinfo">
        <div class="dclab" style="color:${col}">${LAB[lvl]}</div>
        <div class="dcbar"><i style="width:${score}%;background:${col}"></i></div>
        <div class="dcscore">composite threat index <b>${score}</b>/100</div>
      </div>
    </div>
    <div class="dcfac">
      <div class="dcrow"><span>Flood alerting</span><b>${fRed} red · ${fOrg} orange</b><i>${pctOf(floodIdx)}</i></div>
      <div class="dcrow"><span>Seismic (7d)</span><b>${big} at M5.5+ · max M${maxQ.toFixed(1)}</b><i>${pctOf(quakeIdx)}</i></div>
      <div class="dcrow"><span>Outbreaks (WHO, 90d)</span><b>${recentOb.length} bulletins · ${obCountries} countries</b><i>${pctOf(obIdx)}</i></div>
      <div class="dcrow"><span>High-severity headlines</span><b>${high}</b><i>${pctOf(newsIdx)}</i></div>
    </div>
    <div class="dcnote">Derived composite of live open data — flood, seismic, outbreak and headline severity, each normalised then weighted (28/28/24/20). The official US DEFCON is <b>not publicly published</b>; this is an independent indicator, not a government alert level.</div>`;
}

/* ══════════════ 6. AI SITUATION BRIEF (synthesis, labelled) ══════════════ */
function renderBrief(){
  const c=S.coins; const coins=c.length? c:[];
  const btc = coins.find(x=>x.id==='bitcoin');
  const eth = coins.find(x=>x.id==='ethereum');
  const adv = c.filter(x=>(x.price_change_percentage_24h||0)>0).length;
  const topNews = S.news.slice(0,3).map(n=>n.title).filter(Boolean);
  const mktLine = coins.length? `Markets are <b>${adv>coins.length/2?'risk-on':'risk-off'}</b>: ${adv}/${coins.length} watchlist assets up over 24h. BTC trades <b>$${mono(btc?btc.current_price:0)}</b> (${pct(btc?btc.price_change_percentage_24h:0)} 24h), ETH <b>$${mono(eth?eth.current_price:0)}</b>.`
    : 'Markets feed offline — no live synthesis available.';
  const newsLine = topNews.length? 'Headline signals this cycle: '+topNews.map((t,i)=>`<b>${i+1}</b>) ${esc(t)}`).join(' ') + '.' : 'No live headlines — news feed unreachable.';
  $('#briefSrc').textContent = 'SYNTHESIS · ' + (coins.length&&S.news.length?'LIVE':'PARTIAL');
  $('#briefBody').innerHTML = `
    <h3>Market posture</h3>
    <p style="margin:4px 0 0">${mktLine}</p>
    <h3>Intel roundup</h3>
    <p style="margin:4px 0 0">${newsLine}</p>
    <h3>Composition</h3>
    <div class="kv"><span class="k">Coverage</span><span>${coins.length} live assets · ${S.news.length} headlines · ${ZONES.length} time zones</span></div>
    <div class="kv"><span class="k">Method</span><span>Heuristic synthesis of live price + public news RSS</span></div>
    <div class="brief-note">AI-generated summary from live data. Illustrative — verify critical items at the source.</div>`;
}

/* ══════════════ 7. WORLD VIEW ══════════════ */
function renderWorld(){
  // Status board derived from alert keywords on live news (best effort)
  const t = (S.news.map(n=>(n.title||'')).join(' ')+' '+(S.news.map(n=>n.region).join(' '))).toLowerCase();
  const chk=(rx)=>new RegExp(rx).test(t);
  const rows=[
    ['Geopolitical', chk('war|invasion|conflict|milit')?'a':'g', chk('war|invasion')?'Elevated regional tension in coverage':'No conflict alerts in current feed'],
    ['Markets', chk('crash|plunge|rout|record high|surge')?'a':'g', advRatio()],
    ['Cyber', chk('cyber|hack|breach|ransom')?'r':'g', chk('cyber|hack|breach')?'Active breach/ransom reporting':'No cyber incident in current feed'],
    ['Trade / Macro', chk('sanction|tariff|trade war|inflation|rate')?'a':'g', chk('sanction|tariff|trade war')?'Trade action coverage present':'Quiet in current feed'],
    ['Energy', chk('oil|energy|gas|supply')?'a':'g', chk('oil|energy')?'Energy/commodity coverage present':'Quiet in current feed'],
  ];
  $('#statusboard').innerHTML = rows.map(r=>{
    const st = r[1]==='g'?'NOMINAL':(r[1]==='a'?'ELEVATED':'ALERT');
    return `<div class="srowline"><span class="led ${r[1]}"></span><span class="k">${r[0]}</span><span class="v">${r[2]}</span><span class="tag" style="color:${r[1]==='g'?'var(--green)':r[1]==='a'?'var(--amber)':'var(--red)'}">${st}</span></div>`;
  }).join('');
  // cyber grid (best-effort from feed + nominal baseline)
  const cyber=[
    ['Global DNS','NOMINAL','g','monitored'],['Web transport','NOMINAL','g','latency nominal'],
    ['Email / comms','NOMINAL','g','filtered'],['Network ops','NOMINAL','g','no incident'],
    ['Critical infra','WATCH','a', chk('energy|grid')?'energy coverage up':'no outage reported'],
    ['Zero-days','WATCH','a', chk('zero-day|exploit')?'exploit coverage':'no public exploit'],
  ];
  $('#cybergrid').innerHTML = cyber.map(x=>`
    <div class="cyb"><div class="cn"><span>${x[0]}</span><span style="color:${x[2]==='g'?'var(--green)':x[2]==='a'?'var(--amber)':'var(--red)'};font-size:10px">${x[1]}</span></div>
    <div class="cst" style="color:${x[2]==='g'?'var(--text)':'var(--amber)'}">${x[1]}</div><div class="cmeta">${x[3]}</div></div>`).join('');
  // Region pulse (derived keyword heat) — only show regions with live signal.
  const regions=[
    ['Americas', ['america','washington','canada','brazil','us ','mexico']],
    ['Europe', ['europe','germany','france','uk','ukraine','russia','eu ','nato','brussels']],
    ['Middle East', ['iran','israel','gaza','saudi','qatar','iraq','syria','lebanon','middle east']],
    ['Asia-Pacific', ['china','japan','korea','taiwan','india','indonesia','australia','asia']],
    ['Africa', ['africa','niger','sudan','nigeria','kenya','ethiopia','sahel']],
    ['Global Markets', ['market','stock','fed','oil','inflation','dollar','bond','crypto']],
  ];
  const activeRegions = regions
    .map(([name,kws])=>({
      name, kws,
      hits: S.news.filter(n=>kws.some(k=>(n.title||'').toLowerCase().includes(k))).length
    }))
    .filter(r=>r.hits>0);
  $('#regionrow').innerHTML = activeRegions.length
    ? activeRegions.map(({name,kws,hits})=>{
        const sev = hits<=2?'warn':'crit';
        const tags = S.news.filter(n=>kws.some(k=>(n.title||'').toLowerCase().includes(k))).slice(0,3)
          .map(n=>`<span class="tag region">${esc(n.region||'')}</span>`).join('');
        return `<div class="region ${sev}"><div class="rn"><span class="dot"></span>${name}</div>
      <div class="rtemp">${hits}<small> signals</small></div>
      <div class="rl">${hits} matching headline(s) in the live feed this cycle.</div>
      <div class="rtags">${tags}</div></div>`;
      }).join('')
    : '<div class="ph mono" style="grid-column:1/-1;padding:14px">No regional signal in the current feed cycle.</div>';
  updateMapSignals();
}
function advRatio(){
  const c=S.coins; if(!c.length) return '—';
  const adv=c.filter(x=>(x.price_change_percentage_24h||0)>0).length;
  return `${adv}/${c.length} watchlist assets higher on the day`;
}

/* ══════════════ 7b. LIVE WORLD SIGNAL MAP ══════════════ */
// Fallback place list, used only when gazetteer.js is absent (e.g. a cached page).
// Live placement uses window.GAZETTEER — see placeIndex() below.
const HUBS=[
  ['United States',38.9,-77.0,['us','u.s.','united states','washington','white house','pentagon','america']],
  ['Canada',45.4,-75.7,['canada','ottawa']],
  ['Mexico',19.4,-99.1,['mexico']],
  ['Brazil',-15.8,-47.9,['brazil']],
  ['Argentina',-34.6,-58.4,['argentina','milei']],
  ['United Kingdom',51.5,-0.1,['uk','britain','london','westminster','starmer']],
  ['France',48.9,2.35,['france','paris','macron']],
  ['Germany',52.5,13.4,['germany','berlin','scholz']],
  ['European Union',50.85,4.35,['eu','european union','brussels']],
  ['Russia',55.75,37.6,['russia','moscow','putin']],
  ['Ukraine',50.45,30.5,['ukraine','kyiv']],
  ['Turkey',41.0,28.9,['turkey','erdogan','istanbul']],
  ['Iran',35.7,51.4,['iran','tehran']],
  ['Israel',32.08,34.78,['israel','netanyahu','gaza']],
  ['Saudi Arabia',24.7,46.7,['saudi','riyadh']],
  ['United Arab Emirates',25.2,55.3,['uae','dubai','abu dhabi']],
  ['India',28.6,77.2,['india','delhi','modi']],
  ['China',39.9,116.4,['china','beijing','xi jinping','taiwan','chinese']],
  ['Japan',35.7,139.7,['japan','tokyo']],
  ['South Korea',37.57,126.98,['south korea','seoul','korea']],
  ['Taiwan',25.03,121.57,['taiwan']],
  ['Australia',-33.9,151.2,['australia','sydney','canberra']],
  ['Egypt',30.0,31.2,['egypt','cairo']],
  ['Nigeria',6.5,3.4,['nigeria','lagos']],
  ['Kenya',-1.3,36.8,['kenya','nairobi']],
  ['South Africa',-26.2,28.0,['south africa','johannesburg']],
];
/* ── Place resolution (gazetteer.js) ─────────────────────────────────────────
   The map used to place headlines with the 26 hub keyword lists above, which left
   most of the live feed (measured: ~72% in one cycle) unplotted. window.GAZETTEER
   — built by build_gazetteer.py from ISO 3166 country data plus sourced region
   coordinates — replaces that with every country and the multi-country regions
   (Black Sea, Sahel, West Bank …). HUBS stays as the fallback if the file is
   missing.

   Placement is keyword-derived and country-level: a headline is pinned to the
   place it NAMES, never to where the story was sourced, and a headline naming no
   place stays off the map rather than being guessed into one. The marker popup
   says so. */
let _placeIndex = null;
function placeIndex(){
  if(_placeIndex) return _placeIndex;
  const gz = (window.GAZETTEER && Array.isArray(window.GAZETTEER.places)) ? window.GAZETTEER.places : null;
  _placeIndex = gz
    ? gz.filter(p => typeof p.lat === 'number' && typeof p.lng === 'number' && p.k && p.k.length)
        .map(p => ({ n: p.n, lat: p.lat, lng: p.lng, t: p.t || 'country', ind: p.ind || 0, kws: p.k }))
    : HUBS.map(([n, lat, lng, kws]) => ({ n, lat, lng, t: 'hub', ind: 1, kws: kws.map(k => k.trim()).filter(Boolean) }));
  return _placeIndex;
}
// Word-ish matcher: finds `kw` in `hay` only where it is not butted against
// letters/digits. Regex \b could not do this — it never matches dotted aliases
// like "u.s.", which is why the old hub list had to write "us " with a space.
function kwIndex(hay, kw){
  let from = 0;
  for(;;){
    const i = hay.indexOf(kw, from);
    if(i < 0) return -1;
    const before = i === 0 ? '' : hay[i-1];
    const after = hay[i + kw.length] || '';
    if(!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return i;
    from = i + 1;
  }
}
// Best place for one headline: earliest mention wins (the subject usually leads),
// longest keyword breaks ties. Keywords prefixed '=' match case-sensitively, so
// short forms (US, UK, EU) cannot hit ordinary prose. Memoised: the globe redraws
// every frame, so the same titles get re-resolved constantly.
const _placeCache = new Map();
// Lexicographic compare over [number, number, number, number, string] tie-breakers.
function cmp4(a, b){
  for(let i = 0; i < 4; i++){ if(a[i] !== b[i]) return a[i] - b[i]; }
  return a[4] < b[4] ? -1 : (a[4] > b[4] ? 1 : 0);
}
function placeOf(title){
  const key = title || '';
  if(_placeCache.has(key)) return _placeCache.get(key);
  const lower = key.toLowerCase();
  let best = null;
  placeIndex().forEach(p => {
    let at = -1, len = 0, mkw = '';
    for(const kw of p.kws){
      const cs = kw.charCodeAt(0) === 61;             // '='
      const bare = cs ? kw.slice(1) : kw;
      const i = cs ? kwIndex(key, bare) : kwIndex(lower, bare);
      if(i >= 0 && (at < 0 || i < at || (i === at && bare.length > len))) {
        at = i; len = bare.length; mkw = bare.toLowerCase();
      }
      // Plurals of long noun forms ("Russian" → "Russians", "American" →
      // "Americans") are the same place, and long keywords cannot collide with
      // ordinary words the way short ones can.
      if(!cs && bare.length >= 5){
        const j = kwIndex(lower, bare + 's');
        if(j >= 0 && (at < 0 || j < at || (j === at && bare.length + 1 > len))) {
          at = j; len = bare.length + 1; mkw = bare.toLowerCase();
        }
      }
    }
    if(at < 0) return;
    // Order of preference for a shared alias: earliest mention, then the longest
    // keyword, then the entry the alias is the NAME of (so "Puerto Rico" lands on
    // Puerto Rico, not on the United States, whose spellings also list it), then
    // sovereign states over their territories, then name for determinism.
    const own = (p.n.toLowerCase() === mkw) ? 1 : 0;
    const key4 = [at, -len, -own, -p.ind, p.n];
    if(!best || cmp4(key4, best.key4) < 0) best = { p, key4 };
  });
  const hit = best ? best.p : null;
  if(_placeCache.size > 4000) _placeCache.clear();   // a feed cycle is ~250 titles
  _placeCache.set(key, hit);
  return hit;
}
// Live feed aggregated by resolved place — shared by the 2D map and the 3D globe
// so both layers always show the same picture. Cached per feed revision, because
// the globe's render loop asks for it on every frame.
let _placeAgg = { key: null, val: null };
function newsPlaces(){
  const news = S.news || [];
  const key = news.length + '|' + (news[0] && news[0].title || '') + '|'
            + (news[news.length-1] && news[news.length-1].title || '');
  if(_placeAgg.key === key) return _placeAgg.val;
  const groups = new Map();
  let placed = 0;
  news.forEach(n => {
    const p = placeOf(n.title);
    if(!p) return;
    placed++;
    if(!groups.has(p.n)) groups.set(p.n, { n: p.n, lat: p.lat, lng: p.lng, t: p.t, items: [] });
    groups.get(p.n).items.push(n);
  });
  const val = { groups: [...groups.values()].sort((a, b) => b.items.length - a.items.length),
                placed, total: news.length };
  _placeAgg = { key, val };
  return val;
}

// CARTO dark basemap, split into two layers: the base gets the theme's darkening
// filter, the labels ride in their own pane so place names keep full contrast.
// Filtering a single combined layer measured 5.4:1 -> 2.6:1 on map labels, which
// is a real legibility loss on a map; two layers cost one extra request each.
const TILE_KEY = 'key=cb1_2yip_1_fd870b7c1b2d39e0d7589096';
const TILE_BASE = 'https://{s}.basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}{r}.png?' + TILE_KEY;
const TILE_LABELS = 'https://{s}.basemaps.cartocdn.com/dark_only_labels/{z}/{x}/{y}{r}.png?' + TILE_KEY;
const TILE_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>';
let _map=null, _mapMarkers=[];
function ensureMap(){
  if(_map || typeof L==='undefined') return _map;
  const el=$('#worldmap'); if(!el) return null;
  _map = L.map('worldmap',{ zoomControl:true, worldCopyJump:true, minZoom:2, maxZoom:8 });
  _map.createPane('labelsPane');
  const lp = _map.getPane('labelsPane');
  lp.style.zIndex = 350;          // above the tile pane (200), below overlays (400)
  lp.style.pointerEvents = 'none';
  L.tileLayer(TILE_BASE, { attribution:TILE_ATTR, subdomains:'abcd', maxZoom:8 }).addTo(_map);
  L.tileLayer(TILE_LABELS, { subdomains:'abcd', maxZoom:8, pane:'labelsPane' }).addTo(_map);
  _viewportLock++;
  _map.setView([24,10],2);
  _map.on('moveend zoomend', writeView);   // the address follows the camera
  _map.on('zoomend', () => {               // a new tier means the layers are re-budgeted
    if(govIndex() === _lastLod) return;
    updateMapSignals();
  });
  _viewportLock--;
  applyPendingCam();                       // a shared link's camera wins over the default world view
  return _map;
}
/* ══════════════ 7a-2. FLIGHT RADAR — aircraft from adsb.lol ══════════════
   Drawn on a canvas in the overlay pane rather than as Leaflet markers: a few
   thousand L.marker objects would crawl, while one canvas redraws on move/zoom.

   Honest limitation, and the reason this is a snapshot: no free ADS-B API sends
   CORS headers, so the browser cannot poll one directly (adsb.lol and adsb.fi
   answer a preflight with 405, OpenSky allows only its own origin, airplanes.live
   requires a whitelisting email). Positions are pinned to the time fetch_flights.py
   sampled them, and the legend always shows that time — the aircraft are NOT live. */
let _flightCanvas = null, _flightStamp = '';
function flightColour(a){
  if(a[7]) return '#f59e0b';                 // military
  const alt = a[3];
  if(alt < 0)    return '#94a3b8';           // altitude unknown
  if(alt === 0)  return '#64748b';           // on the ground
  if(alt < 10000) return '#38bdf8';          // low
  if(alt < 25000) return '#22c55e';          // mid
  return '#c084fc';                          // cruise
}
function drawFlights(){
  const map = _map, c = _flightCanvas;
  if(!map || !c) return;
  const size = map.getSize();
  L.DomUtil.setPosition(c, map.containerPointToLayerPoint([0, 0]));
  if(c.width !== size.x)  c.width  = size.x;
  if(c.height !== size.y) c.height = size.y;
  const g = c.getContext('2d');
  if(!g) return;
  g.clearRect(0, 0, size.x, size.y);
  const F = (SET.flights && window.FLIGHTS) ? window.FLIGHTS : null;
  if(!F || !Array.isArray(F.ac)) return;
  _flightStamp = F._updated || '';
  const b = map.getBounds().pad(0.05);
  const z = map.getZoom();
  const s = z >= 7 ? 7 : (z >= 5 ? 6 : 5);
  // Governor: at world zoom a 3,000-triangle mesh is a smear, so plot an even
  // sample of the snapshot and say how many are on screen. Nothing is thrown away —
  // every stride step shrinks as the view narrows.
  const step = Math.max(1, Math.ceil(F.ac.length / govTier().ac));
  g.globalAlpha = 0.92;
  for(let i = 0; i < F.ac.length; i += step){
    const a = F.ac[i];
    if(a[0] < b.getSouth() || a[0] > b.getNorth()) continue;
    let p = null;
    for(const lon of [a[1], a[1] + 360, a[1] - 360]){      // worldCopyJump wraps the map
      if(lon >= b.getWest() && lon <= b.getEast()){ p = map.latLngToContainerPoint([a[0], lon]); break; }
    }
    if(!p) continue;
    if(p.x < -20 || p.y < -20 || p.x > size.x + 20 || p.y > size.y + 20) continue;
    g.fillStyle = flightColour(a);
    g.save();
    g.translate(p.x, p.y);
    g.rotate((a[2] || 0) * Math.PI / 180);
    g.beginPath();
    g.moveTo(0, -s);
    g.lineTo(s * 0.62, s * 0.72);
    g.lineTo(0, s * 0.30);
    g.lineTo(-s * 0.62, s * 0.72);
    g.closePath();
    g.fill();
    g.restore();
  }
  g.globalAlpha = 1;
}
function flightPick(pt){
  const F = (SET.flights && window.FLIGHTS) ? window.FLIGHTS : null;
  if(!F || !_map) return null;
  let best = null, bestD = 13 * 13;
  for(const a of F.ac){
    for(const lon of [a[1], a[1] + 360, a[1] - 360]){
      const p = _map.latLngToContainerPoint([a[0], lon]);
      const d = (p.x - pt.x) * (p.x - pt.x) + (p.y - pt.y) * (p.y - pt.y);
      if(d < bestD){ bestD = d; best = a; }
    }
  }
  return best;
}
function flightPopup(a){
  const alt = a[3] < 0 ? 'unknown' : (a[3] === 0 ? 'on the ground' : a[3].toLocaleString('en-US') + ' ft');
  const spd = a[4] ? a[4].toLocaleString('en-US') + ' kt' : '—';
  return '<div class="mp-title">' + esc(a[5] || 'Unknown callsign') + '</div>' +
    '<div class="mp-meta">' + (a[7] ? 'Military' : 'Civil') + ' aircraft' + (a[6] ? ' · ' + esc(a[6]) : '') + '</div>' +
    '<div class="mp-meta">Altitude: <b>' + esc(String(alt)) + '</b></div>' +
    '<div class="mp-meta">Ground speed: <b>' + esc(String(spd)) + '</b> · heading ' + Math.round(a[2] || 0) + '°</div>' +
    '<div class="mp-meta" style="margin-top:6px;font-size:10px">Position from the adsb.lol community ' +
    'network, sampled ' + esc(_flightStamp || 'recently') + '. This is a snapshot, not a live feed — ' +
    'the aircraft has moved since this was taken.</div>';
}
function flightLayerInit(map){
  if(_flightCanvas) return;
  const c = document.createElement('canvas');
  c.className = 'flightcanvas';
  c.style.pointerEvents = 'none';
  map.getPanes().overlayPane.appendChild(c);
  _flightCanvas = c;
  map.on('move zoom viewreset resize moveend zoomend', drawFlights);
  map.on('click', ev => {
    const a = flightPick(ev.containerPoint);
    if(!a) return;
    // Defer, so that if the click also landed on a city clock or signal marker, the
    // aircraft popup is the one left on top: clicking an aircraft should show the
    // aircraft, since that is what the cursor was on.
    setTimeout(() => {
      map.closePopup();
      L.popup({ maxWidth: 280 }).setLatLng([a[0], a[1]]).setContent(flightPopup(a)).openOn(map);
    }, 0);
  });
  const btn = $('#mapFlightsBtn');
  if(btn){
    btn.addEventListener('click', () => {
      toggleLayer('flights');
      btn.setAttribute('aria-pressed', String(SET.flights));
      btn.classList.toggle('is-on', SET.flights);
    });
  }
  // Small testing hook: lets the map's own coordinate maths be checked from outside
  // (the map and picker are module-scoped, so a console cannot otherwise reach them).
  window.WM_MAP = { get map(){ return _map; }, pick: flightPick, draw: drawFlights, redraw: updateMapSignals };
}

function updateMapSignals(){
  const map=ensureMap(); if(!map) return;
  const t0 = performance.now();
  _mapMarkers.forEach(m=>m.remove()); _mapMarkers=[];
  flightLayerInit(map);
  const agg=newsPlaces();
  const tier = govTier();
  let liveCount=0;
  const hubCap = tier.hubs;
  agg.groups.slice(0, hubCap).forEach(g=>{
    const count=g.items.length;
    liveCount++;
    const color = count<=2?'#22c55e':(count<=4?'#f59e0b':'#ef4444');
    const radius = 6 + Math.min(count,7)*2.3;
    const m = L.circleMarker([g.lat,g.lng],{
      radius, color:'#ffffff', weight:1,
      fillColor:color, fillOpacity:0.85
    }).addTo(map);
    const shown = g.items.slice(0,3).map(it =>
      `<div style="margin-top:5px">${esc(it.title)}</div>`+
      (it.link?`<div class="mp-meta" style="margin-top:2px"><a href="${esc(it.link)}" target="_blank" rel="noopener">open story ↗</a></div>`:'')
    ).join('');
    m.bindPopup(`<div class="mp-title">${esc(g.n)}</div>`+
      `<div class="mp-meta">${count} matching headline${count===1?'':'s'} in the live feed</div>`+
      shown+
      (count>3?`<div class="mp-meta" style="margin-top:5px">+${count-3} more in the Intel feed</div>`:'')+
      `<div class="mp-meta" style="margin-top:6px;font-size:10px">Place derived from headline keywords`+
      `${g.t==='region'?' (multi-country region)':''} — where the story is NAMED, not where it was sourced.</div>`);
    _mapMarkers.push(m);
  });
  // NCMEC missing-child (AMBER) icons on the map — drawn on top of the signal hubs.
  const A = (SET.amber && window.AMBER && Array.isArray(window.AMBER.cases)) ? window.AMBER : null;
  let amberOnMap = 0;
  if(A && typeof L !== 'undefined'){
    const amberIcon = L.divIcon({ className:'amber-marker', html:'<span class="amber-pin">◉</span>', iconSize:[22,22], iconAnchor:[11,11], popupAnchor:[0,-12] });
    A.cases.forEach(c=>{
      if(typeof c.lat==='number' && typeof c.lng==='number'){
        amberOnMap++;
        const m = L.marker([c.lat,c.lng],{ icon:amberIcon }).addTo(map);
        const ageTxt = c.age!=null ? 'Age now: <b>'+c.age+'</b>' : 'Age unknown';
        const missTxt = c.missing ? 'Missing since <b>'+esc(c.missing)+'</b>' : 'Missing';
        m.bindPopup(
          `<div class="mp-title" style="color:#f59e0b">◉ Missing-Child Alert</div>`+
          `<div style="margin:4px 0 2px"><b>${esc(c.name)}</b></div>`+
          `<div class="mp-meta">${ageTxt} · ${missTxt}</div>`+
          `<div class="mp-meta">${esc(c.loc||c.city||'Location undisclosed')}</div>`+
          (c.link?`<div style="margin-top:6px"><a href="${esc(c.link)}" target="_blank" rel="noopener">NCMEC case poster ↗</a></div>`:'')+
          `<div class="mp-meta" style="margin-top:4px;font-size:10px">Report tips to law enforcement / NCMEC 1-800-THE-LOST</div>`);
        _mapMarkers.push(m);
      }
    });
  }
  // ── Seismic (USGS) ────────────────────────────────────────────────────────
  // Real measured events, drawn as dashed rings so they never read as a news
  // signal hub. Size = magnitude, colour = magnitude band, opacity = age.
  const Q = (SET.quakes && window.QUAKES && Array.isArray(window.QUAKES.quakes)) ? window.QUAKES : null;
  let quakeOnMap = 0, quakeMax = 0, quakeHidden = 0;
  if(Q && typeof L !== 'undefined'){
    const week = Date.now() - 7*24*60*60*1000;
    const band = q => q.mag >= 5.5 ? '#ef4444' : (q.mag >= 4.2 ? '#f59e0b' : '#38bdf8');
    const magFloor = tier.mag;
    Q.quakes.slice()
      .filter(q => typeof q.lat==='number' && typeof q.lng==='number' && (q.ts||0)>=week)
      .sort((a,b)=>a.mag-b.mag)          // draw strong events last => on top
      .forEach(q=>{
        if(q.mag < magFloor){ quakeHidden++; return; }   // governor: too small to read at this scale
        quakeOnMap++;
        if(q.mag > quakeMax) quakeMax = q.mag;
        const ageH = (Date.now()-(q.ts||0))/3600000;
        const m = L.circleMarker([q.lat,q.lng],{
          radius: Math.min(4 + (q.mag-2.5)*2.6, 18),
          color: band(q), weight: 1.6, dashArray: '3,3',
          fillColor: band(q), fillOpacity: ageH<=6?0.42:(ageH<=24?0.3:0.18)
        }).addTo(map);
        const utc = new Date(q.ts).toISOString().replace('T',' ').slice(0,16)+' UTC';
        m.bindPopup(
          `<div class="mp-title" style="color:${band(q)}">M${q.mag} earthquake</div>`+
          `<div style="margin:3px 0 2px">${esc(q.place)}</div>`+
          `<div class="mp-meta">Depth <b>${q.depth!=null?q.depth+' km':'unknown'}</b> · ${esc(utc)}</div>`+
          `<div class="mp-meta">${agoLabel(q.ts, Date.now())} ago · USGS event ${esc(q.id||'')}</div>`+
          (q.tsunami?`<div class="mp-meta" style="color:#ef4444;font-weight:600">⚠ TSUNAMI FLAG SET BY USGS</div>`:'')+
          (q.alert?`<div class="mp-meta">USGS impact alert: ${esc(q.alert).toUpperCase()}</div>`:'')+
          (q.url?`<div style="margin-top:6px"><a href="${esc(q.url)}" target="_blank" rel="noopener">USGS event page ↗</a></div>`:''));
        _mapMarkers.push(m);
      });
  }
  // ── Flood alerts (GDACS global + NOAA/NWS US) ─────────────────────────────
  // Drawn as level-coloured triangles so they never read as a news signal hub.
  const FD = (SET.floods && window.FLOODS && Array.isArray(window.FLOODS.events)) ? window.FLOODS : null;
  let floodOnMap = 0, floodRed = 0;
  if(FD && typeof L !== 'undefined'){
    const fcol = l => l === 'Red' ? '#ef4444' : (l === 'Orange' ? '#f59e0b' : '#2dd4bf');
    FD.events.forEach(e=>{
      if(typeof e.lat !== 'number' || typeof e.lng !== 'number') return;
      floodOnMap++;
      if(e.level === 'Red') floodRed++;
      const col = fcol(e.level);
      const ic = L.divIcon({ className:'flood-marker',
        html:'<span class="flood-pin" style="color:'+col+'">▲</span>',
        iconSize:[18,18], iconAnchor:[9,9], popupAnchor:[0,-11] });
      const m = L.marker([e.lat,e.lng],{ icon:ic }).addTo(map);
      m.bindPopup(
        `<div class="mp-title" style="color:${col}">${esc(e.level)} flood alert</div>`+
        `<div style="margin:3px 0 2px">${esc(e.name)}</div>`+
        `<div class="mp-meta">${esc(e.country||'Location undisclosed')}${e.from?` · ${esc(e.from)}${e.to?' → '+esc(e.to):''}`:''}</div>`+
        `<div class="mp-meta">Source: GDACS global flood alerting</div>`+
        (e.report?`<div style="margin-top:6px"><a href="${esc(e.report)}" target="_blank" rel="noopener">GDACS report ↗</a></div>`:''));
      _mapMarkers.push(m);
    });
  }
  // ── Outbreak reports (WHO Disease Outbreak News) ──────────────────────────
  const OB = (SET.outbreaks && window.OUTBREAKS && Array.isArray(window.OUTBREAKS.items)) ? window.OUTBREAKS : null;
  let outbreakOnMap = 0;
  if(OB && typeof L !== 'undefined'){
    const obIcon = L.divIcon({ className:'outbreak-marker',
      html:'<span class="outbreak-pin">☣</span>', iconSize:[18,18], iconAnchor:[9,9], popupAnchor:[0,-11] });
    OB.items.forEach(o=>{
      if(typeof o.lat !== 'number' || typeof o.lng !== 'number') return;
      outbreakOnMap++;
      const m = L.marker([o.lat, o.lng],{ icon:obIcon }).addTo(map);
      m.bindPopup(
        `<div class="mp-title" style="color:#8b8bff">☣ Outbreak report</div>`+
        `<div style="margin:3px 0 2px"><b>${esc(o.disease||o.title||'')}</b></div>`+
        `<div class="mp-meta">${esc(o.country||'Multi-location')}${o.date?' · '+esc(o.date):''}</div>`+
        (o.summary?`<div class="mp-meta" style="margin-top:4px">${esc(o.summary.slice(0,180))}…</div>`:'')+
        `<div class="mp-meta" style="margin-top:4px">Source: WHO Disease Outbreak News</div>`+
        (o.url?`<div style="margin-top:6px"><a href="${esc(o.url)}" target="_blank" rel="noopener">WHO bulletin ↗</a></div>`:''));
      _mapMarkers.push(m);
    });
  }
  // ── ISS (live: propagated from the committed TLE) ─────────────────────────
  if(SET.iss && typeof L !== 'undefined' && issReady()){
    issMapMarker(map);
  }else if(_issMarker && _map){
    _map.removeLayer(_issMarker); _issMarker = null;
  }
  // ── world clocks (one pin per city, live on its face) ─────────────────────
  renderMapClocks();
  // Legend is assembled from whichever layers are actually switched on (Settings).
  const leg = [
    `<span class="li"><span class="sw" style="background:#22c55e"></span>active</span>`,
    `<span class="li"><span class="sw" style="background:#f59e0b"></span>heightened</span>`,
    `<span class="li"><span class="sw" style="background:#ef4444"></span>elevated</span>`,
  ];
  if(SET.quakes){
    leg.push(`<span class="li"><span class="sw quake-sw qk-minor"></span>M2.5–4.2 quake</span>`,
             `<span class="li"><span class="sw quake-sw qk-mid"></span>M4.2–5.5 quake</span>`,
             `<span class="li"><span class="sw quake-sw qk-major"></span>M5.5+ quake · USGS</span>`);
  }
  if(SET.amber){
    leg.push(`<span class="li"><span class="sw amber-dot"></span>◉ NCMEC missing-child alert</span>`);
  }
  if(SET.floods){
    leg.push(`<span class="li"><span class="sw flood-sw lv-red"></span>Red flood</span>`,
             `<span class="li"><span class="sw flood-sw lv-orange"></span>Orange flood</span>`,
             `<span class="li"><span class="sw flood-sw lv-green"></span>Green flood · GDACS</span>`);
  }
  if(SET.outbreaks){
    leg.push(`<span class="li"><span class="sw ob-sw"></span>☣ WHO outbreak report</span>`);
  }
  if(SET.flights && SET.mapMode !== '3d' && window.FLIGHTS && Array.isArray(window.FLIGHTS.ac)){
    leg.push(`<span class="li"><span class="sw fl-sw"></span>✈ aircraft · ${window.FLIGHTS.source || 'adsb.lol'}</span>`,
             `<span class="li"><span class="sw fl-sw lv-hi"></span>cruise</span>`,
             `<span class="li"><span class="sw fl-sw lv-mil"></span>military</span>`);
  }
  if(SET.iss && issReady()){
    leg.push(`<span class="li"><span class="sw iss-sw"></span>🛰 ISS · live orbit</span>`);
  }
  if(SET.clocks){
    leg.push(`<span class="li"><span class="sw clock-sw"></span>🕒 city clock (live)</span>`,
             `<span class="li"><span class="sw night-sw"></span>night side · terminator</span>`);
  }
  $('#mapLegend').innerHTML = leg.join('');
  const qtxt = !SET.quakes ? ''
    : (quakeOnMap
        ? ' · '+quakeOnMap+' quake'+(quakeOnMap===1?'':'s')+(quakeMax?' (max M'+quakeMax+')':'')
          + (quakeHidden ? ' · M'+tier.mag.toFixed(1)+'+ shown at this zoom' : '')
        : (Q ? ' · no quakes in window' : ''));
  const ftxt = !SET.floods ? ''
    : (floodOnMap
        ? ' · '+floodOnMap+' flood'+(floodOnMap===1?'':'s')+(floodRed?' ('+floodRed+' red)':'')
        : (FD ? ' · no flood alerts' : ''));
  const otxt = !SET.outbreaks ? ''
    : (outbreakOnMap ? ' · '+outbreakOnMap+' outbreak'+(outbreakOnMap===1?'':'s')
        : (OB ? ' · no outbreak reports' : ''));
  const fltxt = (!SET.flights || SET.mapMode === '3d') ? ''
    : (window.FLIGHTS && window.FLIGHTS.count
        ? ' · ' + (govAircraftShown() ? 'plotting ' + govAircraftShown().toLocaleString('en-US') + ' of ' : '')
          + window.FLIGHTS.count.toLocaleString('en-US') + ' aircraft (as of '
          + String(window.FLIGHTS._updated || '').replace(' UTC', ' UTC') + ')'
        : '');
  $('#mapCount').textContent =
    (liveCount ? liveCount+' place'+(liveCount===1?'':'s')+' with live signal' : 'no placeable headlines this cycle')
    + (agg.total ? ' · '+agg.placed+'/'+agg.total+' headlines placed' : '')
    + qtxt + ftxt + otxt + fltxt;
  const amc = $('#amberMapCount'); if(amc && amberOnMap) amc.textContent = amberOnMap+' on map';
  _govSpent = performance.now() - t0;    // what the governed redraw actually cost
  _lastLod = govIndex();
  renderLayerRail();          // the panel's per-layer counts move with the feed
}
function wakeMap(){
  if(SET.mapMode === '3d'){ setMapMode('3d'); return; }
  ensureMap(); if(_map){ _map.invalidateSize(); } updateMapSignals();
}

/* ══════════════ 7c. 3D GLOBE (canvas orthographic, auto-rotating) ══════════════
   A real globe (not a flat map): orthographic projection on a 2D canvas, so it
   needs no WebGL and renders everywhere. Same live layers as the 2D map —
   news signal hubs, USGS quakes, GDACS/NWS floods and NCMEC amber cases.
   Geometry comes from Natural Earth (world-atlas, via CDN like Leaflet). */
const GLOBE_CDN = {
  d3:    'https://unpkg.com/d3@7/dist/d3.min.js',
  topo:  'https://unpkg.com/topojson-client@3/dist/topojson-client.min.js',
  land:  'https://unpkg.com/world-atlas@2/land-110m.json',
  sat:   'https://unpkg.com/satellite.js@5.0.0/dist/satellite.min.js',
};
let _globe = null;
function loadScript(src){
  return new Promise((res, rej)=>{
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('load ' + src));
    document.head.appendChild(s);
  });
}
let _globeBoot = null;
// One globe, however many callers ask at once: the boot fetches d3, topojson and
// the land outline, so two concurrent calls used to build the globe twice and the
// later build silently dropped a camera that had already been restored onto it.
async function ensureGlobe(){
  if(_globe && _globe.ready) return _globe;
  if(_globeBoot) return _globeBoot;
  _globeBoot = bootGlobe();
  try{ return await _globeBoot; } finally { _globeBoot = null; }
}
async function bootGlobe(){
  const canvas = $('#globecanvas'); if(!canvas) return null;
  try{
    if(typeof d3 === 'undefined') await loadScript(GLOBE_CDN.d3);
    if(typeof topojson === 'undefined') await loadScript(GLOBE_CDN.topo);
    // ISS propagation is optional: if the CDN module is unreachable the globe
    // still draws every other layer, the station just does not appear.
    if(typeof satellite === 'undefined' && window.ISS){
      try{ await loadScript(GLOBE_CDN.sat); }catch(e){ /* ISS layer stays off */ }
      try{ issLegendTick(); }catch(e){}
    }
    if(!window.__wmLand){
      const r = await fetch(GLOBE_CDN.land); if(!r.ok) throw new Error('land ' + r.status);
      const topo = await r.json();
      window.__wmLand = topojson.feature(topo, topo.objects.land);
    }
    _globe = { canvas, ctx: canvas.getContext('2d'), land: window.__wmLand,
               rot:[12,-16,0], auto:true, ready:true, raf:null, drag:false, w:0, h:0, hits:[] };
    sizeGlobe();
    bindGlobeDrag();
    startGlobe();
    const fb = $('#globefallback');
    if(fb) fb.textContent = 'Drag the globe to spin · tap a marker for details · Natural Earth 110m';
    return _globe;
  }catch(e){
    const fb = $('#globefallback');
    if(fb) fb.textContent = '3D globe unavailable offline — showing the 2D map.';
    setMapMode('2d');
    return null;
  }
}
function sizeGlobe(){
  const g = _globe; if(!g) return;
  const box = $('#globebox'); if(!box) return;
  const w = box.clientWidth || 900, h = box.clientHeight || 430;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  g.canvas.width = Math.round(w * dpr); g.canvas.height = Math.round(h * dpr);
  g.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.w = w; g.h = h;
  g.proj = d3.geoOrthographic().translate([w/2, h/2])
             .scale(Math.min(w, h) * 0.46).rotate(g.rot).clipAngle(90);
  g.path = d3.geoPath(g.proj, g.ctx);
  if(!g.grat) g.grat = d3.geoGraticule10();
}
function plotGlobePt(lng, lat, color, size, kind, data){
  const g = _globe; if(!g) return;
  const c = [-g.rot[0], -g.rot[1]];
  if(d3.geoDistance([lng, lat], c) > Math.PI/2 - 0.02) return;   // far side of the globe
  const p = g.proj([lng, lat]); if(!p) return;
  const ctx = g.ctx; ctx.save();
  if(kind === 'ring'){
    ctx.beginPath(); ctx.arc(p[0], p[1], size, 0, 6.2832);
    ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.stroke();
  }else if(kind === 'iss'){
    // the station gets its own glyph: filled dot, halo ring and crosshair ticks,
    // so it never reads as just another signal hub
    ctx.beginPath(); ctx.arc(p[0], p[1], size, 0, 6.2832);
    ctx.fillStyle = color; ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.beginPath(); ctx.arc(p[0], p[1], size + 4.5, 0, 6.2832);
    ctx.strokeStyle = color; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.beginPath();
    [[0,-1],[0,1],[-1,0],[1,0]].forEach(d=>{
      ctx.moveTo(p[0] + d[0]*(size+7), p[1] + d[1]*(size+7));
      ctx.lineTo(p[0] + d[0]*(size+11), p[1] + d[1]*(size+11));
    });
    ctx.strokeStyle = color; ctx.lineWidth = 1.4; ctx.stroke();
  }else{
    ctx.beginPath();
    if(kind === 'tri'){ ctx.moveTo(p[0], p[1]-size); ctx.lineTo(p[0]+size*0.95, p[1]+size*0.72); ctx.lineTo(p[0]-size*0.95, p[1]+size*0.72); ctx.closePath(); }
    else if(kind === 'dia'){ ctx.moveTo(p[0], p[1]-size); ctx.lineTo(p[0]+size, p[1]); ctx.lineTo(p[0], p[1]+size); ctx.lineTo(p[0]-size, p[1]); ctx.closePath(); }
    else { ctx.arc(p[0], p[1], size, 0, 6.2832); }
    ctx.fillStyle = color; ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = 0.8; ctx.stroke();
  }
  ctx.restore();
  // Canvas has no DOM nodes, so remember where each marker landed this frame.
  // globeTapTest() hit-tests against this list — without it the dots are unclickable.
  if(data) g.hits.push({ x:p[0], y:p[1], r:size, data });
  return p;                            // callers may label the marker they just drew
}
function drawGlobe(){
  const g = _globe; if(!g || !g.proj) return;
  const { ctx, w, h } = g;
  ctx.clearRect(0, 0, w, h);
  ctx.beginPath(); g.path({type:'Sphere'});
  ctx.fillStyle = '#0a1220'; ctx.fill();
  ctx.beginPath(); g.path(g.grat);
  ctx.strokeStyle = 'rgba(110,168,254,.10)'; ctx.lineWidth = 1; ctx.stroke();
  ctx.beginPath(); g.path(g.land);
  ctx.fillStyle = '#182338'; ctx.fill();
  ctx.strokeStyle = '#2b3a58'; ctx.lineWidth = 0.7; ctx.stroke();
  ctx.beginPath(); g.path({type:'Sphere'});
  ctx.strokeStyle = 'rgba(110,168,254,.35)'; ctx.lineWidth = 1.2; ctx.stroke();

  g.hits = [];                        // rebuilt every frame; hit-testing reads this

  // news signals — same place resolution the 2D map uses (newsPlaces), so the two
  // layers can never disagree about where a headline sits.
  if(S.news && S.news.length){
    newsPlaces().groups.forEach(g=>{
      const count = g.items.length;
      const col = count <= 2 ? '#22c55e' : (count <= 4 ? '#f59e0b' : '#ef4444');
      const top = g.items[0];
      plotGlobePt(g.lng, g.lat, col, Math.min(3 + count * 1.1, 10), 'circle', {
        color: col, title: g.n,
        lines: [count + ' matching headline' + (count === 1 ? '' : 's') + ' in live feed',
                top ? top.title : '',
                'place from headline keywords'],
        link: top ? top.link : '', linkText: 'open story ↗'
      });
    });
  }
  if(SET.quakes && window.QUAKES && Array.isArray(window.QUAKES.quakes)){
    const wk = Date.now() - 7*24*3600e3;
    window.QUAKES.quakes.filter(q => (q.ts||0) >= wk).forEach(q=>{
      const col = q.mag >= 5.5 ? '#ef4444' : (q.mag >= 4.2 ? '#f59e0b' : '#38bdf8');
      const utc = new Date(q.ts).toISOString().replace('T',' ').slice(0,16) + ' UTC';
      plotGlobePt(q.lng, q.lat, col, Math.min(3 + (q.mag-2.5)*1.5, 11), 'ring', {
        color: col, title: 'M' + q.mag + ' earthquake',
        lines: [ q.place,
                 'Depth ' + (q.depth != null ? q.depth + ' km' : 'unknown') + ' · ' + utc,
                 agoLabel(q.ts, Date.now()) + ' ago · USGS event ' + (q.id || ''),
                 q.tsunami ? '⚠ TSUNAMI FLAG SET BY USGS' : '',
                 q.alert ? 'USGS impact alert: ' + String(q.alert).toUpperCase() : '' ],
        link: q.url || '', linkText: 'USGS event page ↗'
      });
    });
  }
  if(SET.floods && window.FLOODS && Array.isArray(window.FLOODS.events)){
    window.FLOODS.events.forEach(e=>{
      const col = e.level === 'Red' ? '#ef4444' : (e.level === 'Orange' ? '#f59e0b' : '#2dd4bf');
      plotGlobePt(e.lng, e.lat, col, 5.5, 'tri', {
        color: col, title: e.level + ' flood alert',
        lines: [ e.name,
                 (e.country || 'Location undisclosed') + (e.from ? ' · ' + e.from + (e.to ? ' → ' + e.to : '') : ''),
                 'Source: GDACS global flood alerting' ],
        link: e.report || '', linkText: 'GDACS report ↗'
      });
    });
  }
  if(SET.amber && window.AMBER && Array.isArray(window.AMBER.cases)){
    window.AMBER.cases.forEach(c=>{
      if(typeof c.lat !== 'number') return;
      plotGlobePt(c.lng, c.lat, '#f59e0b', 5, 'dia', {
        color: '#f59e0b', title: '◉ Missing-Child Alert',
        lines: [ c.name,
                 (c.age != null ? 'Age now: ' + c.age : 'Age unknown') + (c.missing ? ' · Missing since ' + c.missing : ''),
                 c.loc || c.city || 'Location undisclosed',
                 'Report tips to law enforcement / NCMEC 1-800-THE-LOST' ],
        link: c.link || '', linkText: 'NCMEC case poster ↗'
      });
    });
  }
  if(SET.outbreaks && window.OUTBREAKS && Array.isArray(window.OUTBREAKS.items)){
    window.OUTBREAKS.items.forEach(o=>{
      if(typeof o.lat !== 'number') return;
      plotGlobePt(o.lng, o.lat, '#8b8bff', 5.5, 'circle', {
        color: '#8b8bff', title: '☣ Outbreak report',
        lines: [ o.disease || o.title || '',
                 (o.country || 'Multi-location') + (o.date ? ' · ' + o.date : ''),
                 o.summary ? o.summary.slice(0, 170) + '…' : '',
                 'Source: WHO Disease Outbreak News' ],
        link: o.url || '', linkText: 'WHO bulletin ↗'
      });
    });
  }
  // world clocks + day/night terminator, then the ISS on top of everything
  if(SET.clocks) drawClockLayer(g);
  if(SET.iss && issReady()) drawIss(g);
}
function globeFrame(){
  const g = _globe; if(!g || !g.ready) return;
  if(g.auto && !g.drag){
    g.rot[0] += 0.11; if(g.rot[0] > 180) g.rot[0] -= 360;
    g.proj.rotate(g.rot);
  }
  drawGlobe();
  g.raf = requestAnimationFrame(globeFrame);
}
function startGlobe(){
  const g = _globe; if(!g) return;
  drawGlobe();     // paint once up-front: also fills g.hits, so markers stay tappable
                   // even if the animation loop is throttled (background tab, reduced motion)
  if(document.body.classList.contains('motion-off')) return;   // honour reduced-motion setting
  if(!g.raf) g.raf = requestAnimationFrame(globeFrame);
}
function stopGlobe(){
  const g = _globe; if(g && g.raf){ cancelAnimationFrame(g.raf); g.raf = null; }
}

/* ══════════════ 7d. ISS — live station (SGP4 from the committed TLE) ══════════════
   fetch_iss.py commits the ISS two-line element set (iss.js); satellite.js
   propagates it here, so the station is drawn where it really is right now and
   glides across the globe instead of hopping between API polls. Everything the
   popup reports — sub-point, altitude, velocity, orbit, sunlit/eclipsed — is
   computed from that TLE, not copied from a feed. */
const ISS_COL = '#5eead4';
const ISS_RE  = 6371.0;                       // mean Earth radius, km
let _iss = { satrec:null, cur:null, at:0, track:null, trackAt:0 }, _issMarker = null;
function issReady(){
  return !!window.ISS && !!window.ISS.tle1 && !!window.ISS.tle2 &&
         typeof satellite !== 'undefined' && !!satellite.twoline2satrec;
}
// Low-precision solar position (Astronomical Almanac series, ±0.01°) in ECI km.
// Needed for the eclipse test; verified against wheretheiss.at's solar sub-point.
function issSunEci(ms){
  const n  = ms / 86400000 + 2440587.5 - 2451545.0;
  const L  = (280.460 + 0.9856474 * n) % 360;
  const g  = ((357.528 + 0.9856003 * n) % 360) * Math.PI / 180;
  const lam = (L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * Math.PI / 180;
  const eps = (23.439 - 0.0000004 * n) * Math.PI / 180;
  const R  = 1.00014 - 0.01671 * Math.cos(g) - 0.00014 * Math.cos(2 * g);   // AU
  const AU = 149597870.7;
  return { x: R * Math.cos(lam) * AU, y: R * Math.cos(eps) * Math.sin(lam) * AU,
           z: R * Math.sin(eps) * Math.sin(lam) * AU };
}
// Pure propagation at an arbitrary instant (used for the ground track too).
function issAt(ms){
  if(!window.ISS || !window.ISS.tle1) return null;
  if(!_iss.satrec){
    try{ _iss.satrec = satellite.twoline2satrec(window.ISS.tle1, window.ISS.tle2); }
    catch(e){ _iss.satrec = null; return null; }
  }
  const date = new Date(ms);
  const pv = satellite.propagate(_iss.satrec, date);
  if(!pv || !pv.position || !isFinite(pv.position.x)) return null;
  const gd = satellite.eciToGeodetic(pv.position, satellite.gstime(date));
  if(!isFinite(gd.height)) return null;
  const p = pv.position;
  const s = issSunEci(ms);
  const sn = Math.hypot(s.x, s.y, s.z);
  const along = (p.x * s.x + p.y * s.y + p.z * s.z) / sn;      // km along the sun line
  const r2 = p.x * p.x + p.y * p.y + p.z * p.z - along * along;
  const sunlit = !(along < 0 && Math.sqrt(Math.max(r2, 0)) < ISS_RE);
  const no = _iss.satrec.no;
  return { ts: ms,
           lat: satellite.degreesLat(gd.latitude), lng: satellite.degreesLong(gd.longitude),
           alt: gd.height, vel: Math.hypot(pv.velocity.x, pv.velocity.y, pv.velocity.z),
           sunlit,
           period: no ? (2 * Math.PI / no) : null,                       // minutes
           incl: _iss.satrec.inclo != null ? _iss.satrec.inclo * 180 / Math.PI : null,
           foot: Math.acos(Math.max(-1, Math.min(1, ISS_RE / (ISS_RE + gd.height)))) * 180 / Math.PI };
}
// Memoised current state — SGP4 is cheap but not free; 4 recomputes/s is plenty.
function issState(){
  const now = Date.now();
  if(_iss.cur && (now - _iss.at) < 250) return _iss.cur;
  const st = issAt(now);
  if(st){
    st.payload = issPayload(st);     // the popup text is built once per recompute
    _iss.cur = st; _iss.at = now;
  }
  return st;
}
// ±50 min of orbit, cached: redrawing it every frame would mean ~100 SGP4 passes
// per frame, which is real work on a phone. The window only slides 30 s at a time.
function issTrackPts(ts){
  if(_iss.track && Math.abs(ts - _iss.trackAt) < 30000) return _iss.track;
  const pts = [];
  for(let m = -50; m <= 50; m += 1){
    const s = issAt(ts + m * 60000);
    if(s) pts.push([s.lng, s.lat]);
  }
  _iss.track = pts; _iss.trackAt = ts;
  return pts;
}
// Nearest place-table entry to the sub-point (country centroids / regions —
// coarse by nature, so the popup states the distance instead of pretending).
// Distance is computed here rather than with d3.geoDistance: the 2D map can show
// this layer without the globe, and d3 only exists once the globe has booted.
function issKmBetween(lat1, lng1, lat2, lng2){
  const r = Math.PI / 180, R = 6371;
  const dLat = (lat2 - lat1) * r, dLng = (lng2 - lng1) * r;
  const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
            Math.cos(lat1*r) * Math.cos(lat2*r) * Math.sin(dLng/2) * Math.sin(dLng/2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}
function issNearest(lat, lng){
  const places = (window.GAZETTEER && window.GAZETTEER.places) || [];
  let best = null, bestD = Infinity;
  places.forEach(p => {
    const d = issKmBetween(lat, lng, p.lat, p.lng);
    if(d < bestD){ bestD = d; best = p; }
  });
  return best ? { name: best.n, km: Math.round(bestD), type: best.t } : null;
}
function issGeoStr(lat, lng){
  return Math.abs(lat).toFixed(2) + '°' + (lat >= 0 ? 'N' : 'S') + ' ' +
         Math.abs(lng).toFixed(2) + '°' + (lng >= 0 ? 'E' : 'W');
}
// The report the marker carries — same text on the globe popup and the 2D pin.
function issPayload(st){
  if(!st) return null;
  const near = issNearest(st.lat, st.lng);
  const kmh = Math.round(st.vel * 3600);
  const away = near.km > 400;
  return {
    color: ISS_COL, live: 'iss',
    title: '🛰 ' + ((window.ISS && window.ISS.name) || 'ISS') + ' — live',
    lines: [
      'Sub-point ' + issGeoStr(st.lat, st.lng) + ' · altitude ' + Math.round(st.alt) + ' km',
      'Speed ' + st.vel.toFixed(2) + ' km/s · ' + kmh.toLocaleString('en-GB') + ' km/h',
      st.incl != null && st.period != null
        ? 'Orbit: ' + st.incl.toFixed(1) + '° inclination · ' + st.period.toFixed(1) +
          ' min per revolution (' + (1440 / st.period).toFixed(1) + ' orbits/day)'
        : 'Orbit: period unavailable',
      st.sunlit ? 'In sunlight — the station is lit right now'
                : "In Earth's shadow — unlit night pass",
      near ? (away ? 'Over open ground/ocean · nearest place-table entry ' + near.name +
                     ' (' + near.km.toLocaleString('en-GB') + ' km away)'
                   : 'Over ' + near.name + ' (within ' + near.km.toLocaleString('en-GB') + ' km)')
           : '',
      'Orbit track ±50 min · visibility footprint ' + Math.round(st.foot * 111) + ' km radius',
      'TLE epoch ' + ((window.ISS && window.ISS.epoch) || '?') + ' · snapshot ' +
        ((window.ISS && window.ISS.fetched) || '?') + ' · ' + ((window.ISS && window.ISS.source) || '')
    ],
    link: 'https://spotthestation.nasa.gov/',
    linkText: 'NASA · Spot the Station sightings ↗'
  };
}
function drawIss(g){
  const st = issState(); if(!st) return;
  const ctx = g.ctx, c = [-g.rot[0], -g.rot[1]];
  const near = pt => d3.geoDistance(pt, c) <= Math.PI / 2 - 0.02;   // near side only
  // visibility footprint: the circle on the ground the station can see
  ctx.save();
  ctx.beginPath(); g.path(d3.geoCircle().center([st.lng, st.lat]).radius(st.foot)());
  ctx.fillStyle = 'rgba(94,234,212,.055)'; ctx.fill();
  ctx.strokeStyle = 'rgba(94,234,212,.28)'; ctx.lineWidth = 1; ctx.stroke();
  ctx.restore();
  // one full orbit drawn across the globe (past 50 min → next 50 min)
  const pts = issTrackPts(st.ts);
  let prev = null;
  for(let i = 0; i < pts.length; i++){
    const q = pts[i];
    const p = near(q) ? g.proj(q) : null;
    if(p && prev && Math.abs(q[0] - prev.lng) < 180){
      ctx.beginPath(); ctx.moveTo(prev.p[0], prev.p[1]); ctx.lineTo(p[0], p[1]);
      ctx.strokeStyle = 'rgba(94,234,212,.45)'; ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 4]); ctx.stroke(); ctx.setLineDash([]);
    }
    prev = p ? { p, lng: q[0] } : null;
  }
  // the station itself: dot + halo + crosshair, then the label
  const pt = plotGlobePt(st.lng, st.lat, ISS_COL, 6, 'iss', st.payload || issPayload(st));
  if(!pt) return;
  ctx.save();
  ctx.font = '600 10px ui-monospace, Menlo, monospace';
  ctx.fillStyle = ISS_COL;
  ctx.shadowColor = 'rgba(0,0,0,.85)'; ctx.shadowBlur = 4;
  ctx.fillText('ISS', pt[0] + 10, pt[1] - 8);
  ctx.restore();
}
/* ── world clocks on the 3D globe: a pin per city + the day/night terminator ──
   The night hemisphere is the mirror of the sub-solar point drawn as a 90° circle,
   so the shading is real geometry from the same solar series the popups use. */
function drawClockLayer(g){
  const now = new Date();
  const ctx = g.ctx, center = [-g.rot[0], -g.rot[1]];
  const near = pt => d3.geoDistance(pt, center) <= Math.PI / 2 - 0.02;
  const s = sunSubpoint(now);
  ctx.save();
  ctx.beginPath(); g.path(d3.geoCircle().center([s.lng + 180, -s.lat]).radius(90)());
  ctx.fillStyle = 'rgba(3,6,16,.45)'; ctx.fill();
  ctx.strokeStyle = 'rgba(140,180,255,.22)'; ctx.lineWidth = 1; ctx.stroke();
  ctx.restore();
  // Labels are dropped on narrow canvases (phones) — the pins stay tappable and the
  // card carries the full detail, so the globe never turns into text soup.
  const dense = g.w >= 620, tiny = g.w < 430;
  ZONES.forEach(z=>{
    if(!near([z.lng, z.lat])) return;
    const p = g.proj([z.lng, z.lat]); if(!p) return;
    const lit = sunElevAt(z.lat, z.lng, now) > 0;
    const col = lit ? '#fbbf24' : '#8ab4ff';
    const payload = Object.assign({}, clockPayload(z, now), { color: col });   // cached payloads stay pristine
    plotGlobePt(z.lng, z.lat, col, 3, 'clock', payload);
    if(tiny) return;
    ctx.save();
    ctx.font = '600 ' + (dense ? 10 : 9) + 'px ui-monospace, Menlo, monospace';
    ctx.fillStyle = col; ctx.shadowColor = 'rgba(0,0,0,.9)'; ctx.shadowBlur = 4;
    const t = clockShort(z.zone, now).replace(/:\d\d$/, '');
    ctx.fillText(dense ? z.city + ' ' + t : t, p[0] + 6, p[1] + 3);
    ctx.restore();
  });
}
// ── the same station on the 2D Leaflet map ───────────────────────────────────
function issPopupHTML(pl){
  return '<div class="mp-title" style="color:' + ISS_COL + '">' + esc(pl.title) + '</div>' +
    gtLinesHTML(pl).replace(/class="gt-line"/g, 'class="mp-meta" style="margin-top:3px"') +
    (pl.link ? '<div style="margin-top:6px"><a href="' + esc(pl.link) +
               '" target="_blank" rel="noopener">' + esc(pl.linkText) + '</a></div>' : '');
}
function issLegendTick(){
  const el = $('#mapLegend');
  if(!el || !SET.iss || !issReady() || el.querySelector('.iss-sw')) return;
  el.insertAdjacentHTML('beforeend',
    '<span class="li"><span class="sw iss-sw"></span>🛰 ISS · live orbit</span>');
}
function issMapMarker(map){
  const st = issState(); if(!st) return;
  const pl = issPayload(st);
  if(!_issMarker){
    const ic = L.divIcon({ className:'iss-marker', html:'<span class="iss-pin">🛰</span>',
                           iconSize:[22,22], iconAnchor:[11,11], popupAnchor:[0,-13] });
    _issMarker = L.marker([st.lat, st.lng], { icon:ic, zIndexOffset:900 });
  }
  _issMarker.setLatLng([st.lat, st.lng]);
  if(pl && !_issMarker.getPopup()) _issMarker.bindPopup(issPopupHTML(pl));
  if(!map.hasLayer(_issMarker)) _issMarker.addTo(map);
  return _issMarker;
}
// Everything the station layer needs to stay current: the 2D pin moves every few
// seconds and, while either popup is open, its numbers are re-rendered in place.
function issLiveTick(){
  if(!SET.iss) return;
  issLegendTick();
  // self-heal: if satellite.js landed after the first map render the pin was
  // never built, so create it here rather than waiting for the next layer toggle
  if(!_issMarker && _map && typeof L !== 'undefined' && issReady()){
    try{ issMapMarker(_map); }catch(e){}
  }
  if(_issMarker && _map && _map.hasLayer(_issMarker)){
    const st = issState();
    if(st){
      _issMarker.setLatLng([st.lat, st.lng]);
      const pl = issPayload(st);
      if(pl) _issMarker.setPopupContent(issPopupHTML(pl));
    }
  }
  const tip = $('#globeTip');
  if(tip && !tip.hidden && tip.dataset.live === 'iss'){
    const fresh = issPayload(issState());
    const body = tip.querySelector('.gt-body');
    if(fresh && body) body.innerHTML = gtLinesHTML(fresh);
  }
}
/* ── Marker popups on the canvas globe ──────────────────────────────────────
   The globe is a single <canvas>, so markers are pixels with no DOM identity.
   plotGlobePt() records each marker's screen position every frame into g.hits;
   a tap is hit-tested against that list and the details render into a normal
   DOM overlay (#globeTip) so the links inside it are real, clickable anchors. */
function globeTapTest(clientX, clientY){
  const g = _globe; if(!g || !g.hits || !g.hits.length) return null;
  const r = g.canvas.getBoundingClientRect();
  const x = clientX - r.left, y = clientY - r.top;
  // Nearest marker within the tolerance wins, so tapping a specific dot selects
  // that dot rather than a neighbour; the 0.5px slack lets a later-drawn
  // (topmost) marker win an exact tie.
  let best = null, bestD = Infinity;
  for(let i = 0; i < g.hits.length; i++){
    const h = g.hits[i];
    const tol = Math.max(h.r + 8, 14);          // finger-friendly target
    const d = Math.hypot(h.x - x, h.y - y);
    if(d <= tol && d <= bestD + 0.5){ best = h; bestD = d; }
  }
  return best;
}
function hideGlobeTip(){
  const tip = $('#globeTip'); if(tip) tip.hidden = true;
  const g = _globe; if(g && !document.body.classList.contains('motion-off')) g.auto = true;
}
function gtLinesHTML(d){
  return (d.lines || []).filter(Boolean).map(l => '<div class="gt-line">' + esc(l) + '</div>').join('');
}
function showGlobeTip(hit){
  const box = $('#globebox'), tip = $('#globeTip');
  if(!box || !tip || !hit) return;
  const d = hit.data || {};
  tip.innerHTML =
    '<button class="gt-close" type="button" aria-label="Close">×</button>' +
    '<div class="gt-title" style="color:' + esc(d.color || '#fff') + '">' + esc(d.title || '') + '</div>' +
    '<div class="gt-body">' + gtLinesHTML(d) + '</div>' +
    (d.link ? '<a class="gt-link" href="' + esc(d.link) + '" target="_blank" rel="noopener">' +
              esc(d.linkText || 'open ↗') + '</a>' : '');
  tip.dataset.live = d.live || '';     // lets a live layer refresh its own card
  tip.dataset.zone = d.zone || '';     // clock cards know which city they show
  tip.hidden = false;
  const bw = box.clientWidth, bh = box.clientHeight;
  const tw = tip.offsetWidth || 236, th = tip.offsetHeight || 100;
  let x = hit.x + 16, y = hit.y - Math.round(th / 2);
  if(x + tw > bw - 8) x = hit.x - tw - 16;              // flip to the other side
  x = Math.max(8, Math.min(x, Math.max(8, bw - tw - 8)));
  y = Math.max(8, Math.min(y, Math.max(8, bh - th - 8)));
  tip.style.left = x + 'px'; tip.style.top = y + 'px';
  const g = _globe; if(g) g.auto = false;               // hold still while open, else it drifts
  const cl = tip.querySelector('.gt-close');
  if(cl) cl.addEventListener('click', hideGlobeTip);
}
function bindGlobeDrag(){
  const g = _globe; if(!g) return;
  const c = g.canvas; let last = null, tap = null;
  c.addEventListener('pointerdown', e=>{
    g.drag = true; last = {x:e.clientX, y:e.clientY};
    tap = {x:e.clientX, y:e.clientY, t:Date.now(), moved:0};
    g.auto = false;      // freeze on press, else the marker drifts out from under the finger
    try{ c.setPointerCapture(e.pointerId); }catch(_){}
  });
  c.addEventListener('pointermove', e=>{
    if(!g.drag || !last){
      // hover affordance: show a pointer when over a marker
      if(!tap && e.pointerType === 'mouse'){
        c.style.cursor = globeTapTest(e.clientX, e.clientY) ? 'pointer' : 'grab';
      }
      return;
    }
    const dx = e.clientX - last.x, dy = e.clientY - last.y;
    if(tap) tap.moved += Math.abs(dx) + Math.abs(dy);
    if(tap && tap.moved > 7){
      const tip = $('#globeTip');
      if(tip && !tip.hidden) hideGlobeTip();     // a spin detaches it from its marker
    }
    last = {x:e.clientX, y:e.clientY};
    g.rot[0] += dx * 0.28;
    g.rot[1] = Math.max(-80, Math.min(80, g.rot[1] - dy * 0.25));
    g.proj.rotate(g.rot);
    if(g.raf === null) drawGlobe();     // static mode: redraw on drag
  });
  c.addEventListener('pointerup', e=>{
    const wasTap = tap && tap.moved < 7 && (Date.now() - tap.t) < 700;
    g.drag = false; last = null; tap = null;
    if(!wasTap){ hideGlobeTip(); return; }   // a real spin — and it resumes rotation
    const hit = globeTapTest(e.clientX, e.clientY);
    if(hit) showGlobeTip(hit);               // keeps the globe frozen while the card is open
    else hideGlobeTip();                     // empty space: dismiss + resume rotation
  });
  const up = ()=>{
    g.drag = false; last = null; tap = null;
    const tip = $('#globeTip');            // cancelled press: resume spin if no card is open
    if((!tip || tip.hidden) && !document.body.classList.contains('motion-off')) g.auto = true;
    writeView();                           // where the globe was left is what a link carries
  };
  ['pointercancel','pointerleave'].forEach(ev=> c.addEventListener(ev, up));
}
function setMapMode(mode){
  SET.mapMode = (mode === '3d') ? '3d' : '2d'; saveSettings();
  hideGlobeTip();                     // never leave a stale popup behind on a mode swap
  const is3 = SET.mapMode === '3d';
  const two = $('#worldmap'), box = $('#globebox');
  const b2 = $('#map2dBtn'), b3 = $('#map3dBtn');
  if(box) box.hidden = !is3;
  if(two) two.style.display = is3 ? 'none' : '';
  if(b2){ b2.classList.toggle('is-on', !is3); b2.setAttribute('aria-pressed', String(!is3)); }
  if(b3){ b3.classList.toggle('is-on', is3);  b3.setAttribute('aria-pressed', String(is3)); }
  if(is3){
    // The aircraft layer is 2D-only: the 3D globe does not draw it, so strip its
    // legend entries and its count rather than advertise something that is not there.
    document.querySelectorAll('#mapLegend .li').forEach(li => {
      if(/aircraft|adsb\.lol|^cruise$|^military$/i.test((li.textContent || '').trim())) li.remove();
    });
    const mc = $('#mapCount');
    if(mc) mc.textContent = mc.textContent.replace(/ · [\d,]+ aircraft \(as of [^)]*\)/, '');
    ensureGlobe().then(g=>{ if(g){
      applyPendingCam();                        // a shared 3D view holds still where it was sent
      sizeGlobe(); startGlobe();
      writeView();                              // now that the globe exists its rotation can be shared
    } });
  }else{
    stopGlobe();
    ensureMap(); if(_map){ setTimeout(()=>_map.invalidateSize(), 60); }
    try{ updateMapSignals(); }catch(_){}
  }
  writeView();                        // the address follows the 2D/3D choice
  renderLayerRail();                  // an aircraft row reads 2D-only while the globe is up
}

/* ══════════════ 8. PROPHECY (News & Prophecy causal analyses) ══════════════ */
function propCoverage(p){
  // how many live headlines currently match this prophecy's cause keywords
  if(!S.news || !p.kw) return 0;
  const rx = new RegExp('\\b('+p.kw.map(w=>w.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|')+')\\b','i');
  return S.news.filter(n=>rx.test((n.title||'')+' '+(n.region||''))).length;
}
// render markdown **bold** to <b> after escaping (data is trusted; esc() neutralizes raw HTML)
function fmt(s){ return esc(s).replace(/\*\*([^*]+)\*\*/g,'<b>$1</b>'); }
function renderProphecy(){
  const list = window.PROPHECIES || [];
  if(!list.length){ $('#proplist').innerHTML = `<div class="ph mono" style="padding:20px">Prophecy data not loaded.</div>`; return; }
  const track = list.filter(p=>propCoverage(p)>0).length;
  $('#propCount').textContent = list.length+' prophecies · '+track+' tracked live';
  $('#propSrc').textContent = 'UPDATED '+list._updated;
  $('#proplist').innerHTML = list.map((p,i)=>{
    const cov = propCoverage(p);
    const covCls = cov===0?'quiet':(cov<=2?'active':'hot');
    const covTxt = cov===0 ? 'no live headline yet' : (cov+' headline'+(cov===1?'':'s')+' tracking');
    const tagTone = p.cls==='red'?'var(--tx-red)/var(--bg-red)':(p.cls==='amber'?'var(--tx-amber)/var(--bg-amber)':'var(--tx-blue)/var(--bg-blue)');
    const [tc,tb]=tagTone.split('/');
    const bullets = (p.bullets||[]).map(b=>`<li>${fmt(b)}</li>`).join('');
    return `<details class="prop" ${i===0?'open':''}>
      <summary>
        <span class="pflag">${p.emoji||''}</span>
        <span class="phead">
          <span class="ptitle">${esc(p.short||p.title||'')}</span>
          <span class="pmeta-line">
            <span class="tag ptone" style="color:${tc};background:${tb}">${esc(p.tag||'')}</span>
            <span class="pcov ${covCls}"><i class="dot"></i>${covTxt}</span>
          </span>
        </span>
        <span class="chev">▾</span>
      </summary>
      <div class="pbody">
        <div class="psec cause">
          <div class="psec-h"><span class="badge dang">OBSERVED CAUSE</span><span class="psec-note">what is happening now</span></div>
          <p class="ptext">${fmt(p.cause)}</p>
        </div>
        <div class="psec">
          <div class="psec-h"><span class="badge warn">PROJECTED EFFECT · if cause persists</span></div>
          <ul class="pbullet">${bullets}</ul>
        </div>
        <div class="psec hinge">
          <div class="psec-h"><span class="badge hinge">THE HINGE · the choice that rewrites it</span></div>
          <p class="ptext">${fmt(p.hinge)}</p>
        </div>
      </div>
    </details>`;
  }).join('');
}

/* ══════════════ WELCOME GUIDE ══════════════ */
const GUIDE=[
  {icon:'🛰️',h:'Welcome to World Monitor',p:'Your global intelligence workspace — live markets, geopolitical headlines, world clocks and risk signals synthesized into one screen.'},
  {icon:'📈',h:'Markets',p:'A live watchlist of major crypto assets with real prices, 24h changes and 7-day sparklines — pulled straight from public market data. The top ticker scrolls the full watchlist.'},
  {icon:'🕐',h:'World Clocks',p:'Real-time local time across 16 global cities and UTC — so you always know what hour it is in any major market or capital.'},
  {icon:'📰',h:'Intel Feed',p:'Live headlines from public RSS plus public Telegram, Reddit and X posts — social entries are labelled unverified first reports. Alerts auto-classify high-priority items and lead with measured USGS seismic events.'},
  {icon:'🌊',h:'Floods, Outbreaks & Readiness',p:'The Flood Report lists live flood alerts worldwide from GDACS plus NOAA/NWS US warnings; the Outbreak Report lists official WHO Disease Outbreak News bulletins, both drawn as icons on the map. Beside them, the DEFCON-style readiness indicator is a transparent composite of flood, seismic, outbreak and headline severity — clearly labelled as derived, because the official US DEFCON is not publicly published.'},
  {icon:'🌐',h:'2D map or 3D globe',p:'In the World tab, switch the map between the flat 2D map and a 3D rotating globe. Drag the globe to spin it yourself, or let it auto-rotate. Both views carry the same live layers.'},
  {icon:'📺',h:'Live Broadcasts',p:'The Intel tab plays live news straight from broadcasters’ own public HLS streams — DW English, Tagesschau, Al Arabiya, WION, NDTV 24x7, CNA, Arirang TV, Reuters, VOA Africa and DW Arabic. No YouTube, no sign-in, no embed wall: the stream plays natively in the page, and if a source is unreachable from your network the player falls over to that channel’s next source automatically.'},
  {icon:'🧭',h:'Use it',p:'Switch sections with the tabs (Markets · Intel · Prophecy · Alerts · World · Settings). ⚙ Settings controls the look (HUD effects, motion, density), which sources feed the Intel panel, the map layers, 2D/3D map view, focus regions, clock format and refresh rate — all stored in your browser only. Live data refreshes automatically. Beta — verify critical intelligence independently.'},
];
let guideIdx=0;
function openGuide(){ $('#welcome').hidden=false; renderGuide(); }
function renderGuide(){
  const g=GUIDE[guideIdx];
  $('#guideBody').innerHTML=`<div class="gicon">${g.icon}</div><h3>${g.h}</h3><p>${g.p}</p>`;
  $('#guidePag').textContent=(guideIdx+1)+' / '+GUIDE.length;
  $('#guideDots').innerHTML=GUIDE.map((_,i)=>`<i class="${i===guideIdx?'on':''}"></i>`).join('');
  $('#guideNext').textContent = guideIdx===GUIDE.length-1?'Start':'Next';
}
function nextGuide(){
  if(guideIdx<GUIDE.length-1){guideIdx++;renderGuide();}
  else closeGuide();
}
function closeGuide(){ $('#welcome').hidden=true; }
// A full-screen overlay swallows every tap underneath it — including taps on the
// globe's markers. Backdrop click and Escape dismiss it, so a welcome card that is
// left open can never be mistaken for "the map's dots do not work".
function bindGuide(){
  const w = $('#welcome'); if(!w) return;
  w.addEventListener('click', e => { if(e.target === w) closeGuide(); });
  document.addEventListener('keydown', e => { if(e.key === 'Escape' && !w.hidden) closeGuide(); });
}

/* ══════════════ 8a. LAYER RAIL + SHAREABLE VIEW ══════════════
   Structure borrowed from how God's Eye View wires its globe: one registry
   entry per map layer (name, source, live count, share bit) instead of a
   switch per control, one panel that reads and writes that registry, and a URL
   that carries the whole view — section, 2D/3D, layer bits and camera — so any
   view is a link someone else can open. The registry order IS the share-bit
   order, so append entries and never reorder them. */
const LAYER_REG = [
  { k:'quakes', lab:'Seismic', src:'USGS', hue:'#f59e0b',
    tip:'Live USGS M2.5+ quakes — dashed magnitude rings',
    count: () => window.QUAKES ? (window.QUAKES.count || (window.QUAKES.quakes || []).length) : null },
  { k:'floods', lab:'Floods', src:'GDACS · NWS', hue:'#38bdf8',
    tip:'GDACS current disasters + NOAA/NWS US flood warnings',
    count: () => window.FLOODS ? window.FLOODS.count : null },
  { k:'outbreaks', lab:'Outbreaks', src:'WHO DON', hue:'#a855f7',
    tip:'Official WHO Disease Outbreak News bulletins',
    count: () => window.OUTBREAKS ? window.OUTBREAKS.geocoded || window.OUTBREAKS.count : null },
  { k:'amber', lab:'Missing children', src:'NCMEC', hue:'#ef4444',
    tip:'NCMEC missing-child alert cases — a US-anchored registry, not a global AMBER feed',
    count: () => window.AMBER && Array.isArray(window.AMBER.cases) ? window.AMBER.cases.length : null },
  { k:'flights', lab:'Aircraft', src:'adsb.lol', hue:'#c084fc', only2d:true,
    tip:'Aircraft positions from the adsb.lol community network — a sampled snapshot, not a live feed',
    count: () => window.FLIGHTS ? window.FLIGHTS.count : null },
  { k:'iss', lab:'ISS', src:'CelesTrak TLE', hue:'#22d3ee',
    tip:'Station propagated in the browser with SGP4 from the committed element set',
    count: () => issReady() ? 1 : null },
  { k:'clocks', lab:'City clocks', src:'IANA TZ', hue:'#facc15',
    tip:'One pin per world-clock city with its live local time, plus the day/night terminator',
    count: () => ZONES.length },
];
const VIEW_TABS = ['markets','intel','prophecy','gematria','world','alerts'];
let _pendingCam = null;   // camera from a shared link, applied once the map/globe exists
let _lastHash = '';       // the view we last published, so a pasted link is not mistaken for our own write

function renderLayerRail(){
  const body = $('#lpBody'); if(!body) return;
  const on = LAYER_REG.filter(l => SET[l.k]).length;
  const badge = $('#railBadge'); if(badge) badge.textContent = on + '/' + LAYER_REG.length;
  const lod = $('#lpLod');
  if(lod) lod.textContent = 'LOD ' + (govIndex() + 1) + (_govSpent ? ' · ' + Math.round(_govSpent) + 'ms' : '');
  const cnt = $('#lpCount');
  if(cnt) cnt.textContent = on + ' of ' + LAYER_REG.length + ' on';
  body.innerHTML = LAYER_REG.map(l => {
    const n = l.count();
    const right = (l.only2d && SET.mapMode === '3d') ? '2D' : (n === null ? '—' : String(n));
    return `<button class="lrow${SET[l.k] ? ' on' : ''}" type="button" role="switch" ` +
      `aria-checked="${SET[l.k] ? 'true' : 'false'}" data-layer="${l.k}" title="${esc(l.tip)}">` +
      `<span class="lbar" style="background:${l.hue}"></span>` +
      `<span class="llab">${esc(l.lab)}<em>${esc(l.src)}</em></span>` +
      `<span class="ln mono">${right}</span>` +
      `<span class="lsw" aria-hidden="true"></span></button>`;
  }).join('');
}
function toggleLayer(k){
  if(typeof SET[k] !== 'boolean') return;
  SET[k] = !SET[k];
  saveSettings();
  applySettings();
  renderLayerRail();
  writeView();
}
function activeViewName(){
  const t = document.querySelector('.tabs .tab.is-active');
  return (t && t.dataset.view) || SET.view || 'markets';
}
function cameraCode(){
  if(SET.mapMode === '3d'){
    if(!_globe) return '';
    return _globe.rot[0].toFixed(1) + ',' + _globe.rot[1].toFixed(1);
  }
  if(!_map) return '';
  const c = _map.getCenter();
  return c.lat.toFixed(3) + ',' + c.lng.toFixed(3) + ',' + _map.getZoom();
}
function encodeView(){
  const p = new URLSearchParams();
  p.set('v', activeViewName());
  p.set('m', SET.mapMode === '3d' ? '3d' : '2d');
  p.set('l', LAYER_REG.map(l => SET[l.k] ? '1' : '0').join(''));
  const c = cameraCode(); if(c) p.set('c', c);
  return p.toString();
}
// Suppress the address bar only for the instant ensureMap places the default
// world view: publishing that would overwrite the camera a shared link carries.
let _viewportLock = 0;
function writeView(){
  if(_viewportLock) return;
  try{
    _lastHash = '#' + encodeView();
    history.replaceState(null, '', _lastHash);
  }catch(e){ /* file:// and sandboxed frames */ }
}
function readView(){
  const h = (location.hash || '').replace(/^#/, '');
  if(!h) return null;
  if(h.indexOf('=') < 0) return { v: h };      // #world — links made before this codec existed
  const p = new URLSearchParams(h);
  return { v: p.get('v'), m: p.get('m'), l: p.get('l'), c: p.get('c') };
}
// A link decides what is on for this visit, but never overwrites the visitor's
// own saved defaults — the same rule GEV's share links follow.
function applyView(v){
  if(!v) return null;
  if(v.l && v.l.length === LAYER_REG.length){
    LAYER_REG.forEach((l, i) => { SET[l.k] = v.l.charAt(i) === '1'; });
  }
  if(v.m === '2d' || v.m === '3d') SET.mapMode = v.m;
  if(v.c){
    const n = v.c.split(',').map(Number);
    if(n.every(Number.isFinite)){
      if(n.length === 3 && SET.mapMode !== '3d') _pendingCam = { ll: n };
      else if(n.length === 2 && SET.mapMode === '3d') _pendingCam = { rot: n };
    }
  }
  return v.v && VIEW_TABS.includes(v.v) ? v.v : null;
}
// Consume a camera carried by a link, once the surface it names exists. The
// pending marker is cleared first: the setView it triggers fires moveend, and
// writeView must not publish the default camera over the one being restored.
function applyPendingCam(){
  const pc = _pendingCam; if(!pc) return;
  _pendingCam = null;
  if(pc.ll){
    if(!_map) return (_pendingCam = pc);      // map not built yet
    _map.setView([pc.ll[0], pc.ll[1]], pc.ll[2], {animate:false});   // a link opens where it points, without a fly-to
    writeView();
  } else if(pc.rot){
    if(!_globe){
      // no globe (offline fallback) — drop the camera so the address stays live
      if(_map) return;
      return (_pendingCam = pc);
    }
    _globe.rot = pc.rot.slice(); _globe.auto = false;
    if(_globe.proj) _globe.proj.rotate(_globe.rot);
    writeView();
  }
}
function activateTab(v){
  const t = $(`.tab[data-view=${v}]`);
  if(!t) return false;
  $$('.tab').forEach(x=>{x.classList.remove('is-active');x.setAttribute('aria-selected','false')});
  t.classList.add('is-active'); t.setAttribute('aria-selected','true');
  $$('.view').forEach(s=>s.classList.toggle('is-active', s.id==='view-'+v));
  return true;
}
function legacyCopy(text){
  const t = document.createElement('textarea');
  t.value = text; t.style.position = 'fixed'; t.style.opacity = '0';
  document.body.appendChild(t); t.select();
  let ok = false;
  try{ ok = document.execCommand('copy'); }catch(e){ ok = false; }
  document.body.removeChild(t);
  return ok;
}
function copyView(btn){
  const url = location.origin + location.pathname + '#' + encodeView();
  const flash = ok => {
    if(!btn) return;
    if(!btn.dataset.label) btn.dataset.label = btn.textContent;
    btn.textContent = ok ? '✓ Copied' : '⚠ Select the URL';
    setTimeout(() => { btn.textContent = btn.dataset.label; }, 1600);
  };
  if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(url).then(() => flash(true), () => flash(legacyCopy(url)));
  } else flash(legacyCopy(url));
}
function bindLayerRail(){
  const rail = $('#railToggle'), panel = $('#layerPanel'), body = $('#lpBody');
  if(!rail || !panel || !body) return;
  const setOpen = open => { panel.hidden = !open; rail.setAttribute('aria-expanded', String(open)); };
  rail.addEventListener('click', () => setOpen(panel.hidden));
  body.addEventListener('click', e => {
    const row = e.target.closest ? e.target.closest('.lrow') : null;
    if(row) toggleLayer(row.dataset.layer);
  });
  $('#lpAll').addEventListener('click', () => {
    LAYER_REG.forEach(l => { SET[l.k] = true; });
    saveSettings(); applySettings(); renderLayerRail(); writeView();
  });
  $('#lpCopy').addEventListener('click', e => copyView(e.currentTarget));
  const cb = $('#copyViewBtn'); if(cb) cb.addEventListener('click', () => copyView(cb));
  document.addEventListener('keydown', e => { if(e.key === 'Escape' && !panel.hidden) setOpen(false); });
  // A link pasted into this tab is a same-document navigation: no reload, so
  // apply it here — otherwise the address would show a view the page is not in.
  window.addEventListener('hashchange', () => {
    if(location.hash === _lastHash) return;      // our own writeView() never echoes here
    const v = applyView(readView());
    if(v) activateTab(v);
    if(SET.mapMode === '3d') setMapMode('3d'); else { ensureMap(); applyPendingCam(); updateMapSignals(); }
    if(v === 'world') wakeMap();
    renderLayerRail();
    _lastHash = location.hash;
  });
  renderLayerRail();
}

/* ══════════════ 8b. RENDER GOVERNOR ══════════════
   At world zoom every layer wants to draw everything at once: 3,000 aircraft,
   ~140 quake rings, sixteen clock pills, and half of it lands on the same
   pixels. The governor reads the camera and hands each layer a budget — how
   many aircraft to plot, which quakes are worth a ring, how much text a clock
   pin carries — so the map shows what can actually be read at that scale.
   Detail returns as you zoom in; nothing is dropped for good. */
const GOV_TIERS = [
  { z:2, ac:700,  mag:4.0, hubs:60,  clocks:'dot'  },   // whole world
  { z:4, ac:1600, mag:3.0, hubs:120, clocks:'pill' },   // continent
  { z:6, ac:4000, mag:2.5, hubs:400, clocks:'pill' },   // region
];
let _govSpent = 0;                                     // ms the last 2D redraw took
let _lastLod = -1;                                     // detail tier currently drawn
function govZoom(){
  return SET.mapMode === '3d' ? 4 : (_map ? _map.getZoom() : 2);
}
function govTier(){
  const z = govZoom();
  let t = GOV_TIERS[0];
  GOV_TIERS.forEach(x => { if(z >= x.z) t = x; });
  return t;
}
function govIndex(){
  const z = govZoom();
  return GOV_TIERS.reduce((i, x, k) => (z >= x.z ? k : i), 0);
}
// How many of the sample rows survive the stride drawFlights uses, so the count
// line can say it out loud instead of passing a 700-dot sample off as 3,000.
function govAircraftShown(){
  const ac = (window.FLIGHTS && Array.isArray(window.FLIGHTS.ac)) ? window.FLIGHTS.ac : null;
  if(!ac || !ac.length) return 0;
  const step = Math.max(1, Math.ceil(ac.length / govTier().ac));
  return Math.ceil(ac.length / step);
}

/* ══════════════ TABS ══════════════ */
function bindTabs(){
  // Scope to the nav strip: the Settings/Help buttons also carry the `tab` class
  // for styling, and binding them here made a click on either one clear the
  // active tab and hide every view (dataset.view is undefined, so the toggle
  // matched nothing) — the dashboard went blank until a real tab was clicked.
  $$('.tabs .tab').forEach(t=>{
    if(!t.dataset.view) return;
    t.addEventListener('click',()=>{
      $$('.tabs .tab').forEach(x=>{x.classList.remove('is-active');x.setAttribute('aria-selected','false')});
      t.classList.add('is-active');t.setAttribute('aria-selected','true');
      const v=t.dataset.view;
      $$('.view').forEach(s=>s.classList.toggle('is-active', s.id==='view-'+v));
      if(v==='world') setTimeout(wakeMap, 60);   // init/resize the map (or globe) once visible
      else { stopGlobe(); hideGlobeTip(); }     // pause globe + drop any popup off-screen
      writeView();                               // the URL carries the whole view, not just the tab
      window.scrollTo({top:0,behavior:'smooth'});
    });
  });
}

/* ══════════════ BOOT ══════════════ */
function boot(){
  bindTabs();
  bindSettings();
  bindGuide();
  bindLayerRail();
  // honor a shared view (layers, camera, 2D/3D) first, then its section —
  // falling back to the saved default view from Settings
  const want = applyView(readView()) || SET.view;
  if(VIEW_TABS.includes(want) && activateTab(want) && want === 'world') setTimeout(wakeMap, 80);
  $('#guideNext').addEventListener('click',nextGuide);
  $('#closeGuide').addEventListener('click',closeGuide);
  tickClocks(); setInterval(tickClocks,1000);
  renderAmber();   // NCMEC amber panel renders from committed snapshot — independent of news fetch
  renderFloods();  // GDACS/NWS flood report — committed snapshot, independent of news fetch
  renderWeather(); // Open-Meteo weather report — committed snapshot, independent of news fetch
  renderOutbreaks(); // WHO Disease Outbreak News report — committed snapshot
  renderEdgar(); wireEdTabs(); // SEC EDGAR insider/13F/8-K — committed snapshot (fetch_edgar.py)
  renderCams(); wireCamStop(); // public CCTV, live-verified (fetch_cams.py -> cams.js)
  renderDefcon();  // derived readiness indicator — recomputed on each news refresh
  initLive();      // live news broadcast channels (iframe loads when the card is in view)
  loadMarkets(); setInterval(loadMarkets,60000);
  loadPenny();   // sub-$5 USD/CAD panel (refresh interval is set in applySettings)
  loadWorldPop();   // FIGU scan series from the committed snapshot (workflow-refreshed)
  // The ISS layer needs satellite.js on the 2D map as well — the globe fetches it
  // for itself, but a 2D-only visit would otherwise never load it. Non-fatal.
  if(SET.iss && typeof satellite === 'undefined' && window.ISS){
    loadScript(GLOBE_CDN.sat)
      .then(()=>{ try{
        // the map exists by now in 2D; in 3D the globe draws the station itself
        if(SET.mapMode !== '3d') updateMapSignals();
        issLegendTick();
      }catch(e){} })
      .catch(()=>{ /* globe/2D ISS layer simply stays off */ });
  }
  applySettings();   // saved display classes + first feed render + refresh timer
  writeView();       // publish the resolved view (layers + camera) into the address bar
  loadPrediction(); setInterval(loadPrediction,300000);
  loadFX(); setInterval(loadFX,300000);
  renderFiatleak(); setInterval(refreshFiatleak, 1800000);   // refresh fiatleak.js hourly data
  setInterval(issLiveTick, 5000);   // ISS: move the 2D pin, refresh any open ISS report
  // guide on first visit (skip when arriving via a section deep-link)
  if(!location.hash && !localStorage.getItem('wm_seen')){ openGuide(); localStorage.setItem('wm_seen','1'); }
  $('#helpBtn').addEventListener('click',openGuide);
  // 2D map / 3D globe toggle
  const b2 = $('#map2dBtn'), b3 = $('#map3dBtn');
  if(b2) b2.addEventListener('click', ()=>setMapMode('2d'));
  if(b3) b3.addEventListener('click', ()=>setMapMode('3d'));
  window.addEventListener('resize', ()=>{
    const gb = $('#globebox');
    if(SET.mapMode === '3d' && gb && !gb.hidden) sizeGlobe();
  });
  // page visibility keeps data honest on reload/tab-return (and parks the globe)
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){ stopGlobe(); }
    else { tickClocks(); if(SET.mapMode === '3d') startGlobe(); }
  });
}
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',boot);
else boot();
