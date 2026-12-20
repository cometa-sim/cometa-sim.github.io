/* ============================================================
   COMETA — il volo con gli anni precedenti (pagina La traiettoria)

   Per una data oltre la previsione (o, a richiesta, anche entro) il
   predittore non chiede la traiettoria a Tawhiri: la simula sui venti
   degli stessi giorni negli anni passati, come lo studio storico di
   calcolo/cometa_venti.py.

   - Gli anni: gli ultimi ANNI in cui quei giorni sono gia' passati (li
     sceglie chi chiama, opts.anni); i giorni: la data scelta e
     MEZZA_FINESTRA giorni prima e dopo, alla stessa ora locale.
   - I dati: Open-Meteo, previsioni storiche (lo stesso GFS degli anni
     passati), ora per ora: vento, temperatura e quota geopotenziale sui
     livelli di pressione, vento a 10 m. Una richiesta per anno.
   - Sopra l'ultimo livello: il vento di HWM14 (assets/hwm.js), ancorato
     a quello osservato in cima; la densita' di NRLMSIS 2.1, come nel
     resto della pagina (dayColumn in assets/traiettoria.js).
   - Due colonne, come lo script: la salita con i venti del luogo di
     partenza, la discesa con quelli sopra il punto di scoppio medio
     dell'anno (una richiesta in piu' per anno, solo se e' a piu' di 8 km).
   - Ogni volo: salita a velocita' costante fino alla quota di scoppio di
     quel giorno (con la sua atmosfera, o quella scritta a mano), discesa
     con la velocita' al suolo che cresce in quota come 1/sqrt(rho),
     passo di 10 s.
   - Il risultato: i punti di atterraggio, le ellissi che ne contengono
     il 50 e il 90 % (dalla matrice di covarianza, come lo script) e il
     volo piu' vicino al centro, da disegnare come «volo tipico».

   Si carica solo quando serve, insieme ad assets/hwm.js; le funzioni
   dell'atmosfera arrivano da traiettoria.js (opts.atm).
   ============================================================ */
(function(){
"use strict";

const ARCHIVIO = "https://historical-forecast-api.open-meteo.com/v1/forecast";
/* Il GFS, come Tawhiri: nell'archivio di Open-Meteo arriva fino a 10 hPa
   (circa 31 km) e c'e' dalla primavera del 2021 (verificato il 19/12/2026:
   15/1/2021 vuoto, 15/4/2021 completo). ECMWF IFS non ha i livelli alti. */
const MODELLO = "gfs_seamless";
const LIVELLI = [1000,925,850,700,500,400,300,250,200,150,100,70,50,30,20,15,10];
const ANNI = 5, MEZZA_FINESTRA = 7;
const DT = 10;                       /* s */
const DUE_COLONNE_KM = 8;            /* come cometa_venti.py */
const RE_GEO = 6356766, RAD = Math.PI/180;

function zGeom(hgp){ return RE_GEO*hgp/(RE_GEO - hgp); }
function addDaysIso(iso, n){
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function validIso(y, m, d){
  const x = new Date(Date.UTC(y, m - 1, d));
  return x.getUTCFullYear() === y && x.getUTCMonth() === m - 1 && x.getUTCDate() === d;
}
function distKm(la1, lo1, la2, lo2){
  const a = Math.pow(Math.sin((la2 - la1)*RAD/2), 2) +
            Math.cos(la1*RAD)*Math.cos(la2*RAD)*Math.pow(Math.sin((lo2 - lo1)*RAD/2), 2);
  return 2*6371.0*Math.asin(Math.sqrt(a));
}
function bearing(la1, lo1, la2, lo2){
  const y = Math.sin((lo2 - lo1)*RAD)*Math.cos(la2*RAD);
  const x = Math.cos(la1*RAD)*Math.sin(la2*RAD) - Math.sin(la1*RAD)*Math.cos(la2*RAD)*Math.cos((lo2 - lo1)*RAD);
  return (Math.atan2(y, x)/RAD + 360) % 360;
}

/* ---------- HWM14 tabulato ---------- */
let hwmTab = null;
function hwm(){
  if(hwmTab) return hwmTab;
  const H = window.COMETA_HWM;
  if(!H) return null;
  const b = atob(H.uv), a = new Int8Array(b.length);
  for(let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i) << 24 >> 24;
  hwmTab = {alt:H.alt_km, lat:H.lat, lon:H.lon, a:a};
  return hwmTab;
}
/* [u, v] di HWM14 (m/s) a lat, lon, giorno dell'anno, quota (m):
   interpolazione lineare su quota, latitudine, longitudine e mese */
function hwmUV(lat, lon, doy, z){
  const H = hwm();
  if(!H) return [0, 0];
  const NA = H.alt.length, NO = H.lon.length, NL = H.lat.length;
  const cl = function(x, a, b){ return Math.max(a, Math.min(b, x)); };
  const fk = (cl(z/1000, H.alt[0], H.alt[NA - 1]) - H.alt[0])/(H.alt[1] - H.alt[0]);
  const k0 = Math.min(Math.floor(fk), NA - 2), fz = fk - k0;
  const fi = (cl(lat, H.lat[0], H.lat[NL - 1]) - H.lat[0])/(H.lat[1] - H.lat[0]);
  const i0 = Math.min(Math.floor(fi), NL - 2), fl = fi - i0;
  const dO = H.lon[1] - H.lon[0];
  let fo = (((lon - H.lon[0]) % 360) + 360) % 360/dO;
  const j0 = Math.floor(fo) % NO, j1 = (j0 + 1) % NO; fo -= Math.floor(fo);
  let fm = (doy - 15)/30.44; fm = ((fm % 12) + 12) % 12;
  const m0 = Math.floor(fm) % 12, m1 = (m0 + 1) % 12, fmm = fm - Math.floor(fm);
  const g = function(i, j, m, c){
    const b = ((((i*NO + j)*12 + m)*NA + k0)*2 + c);
    return H.a[b] + fz*(H.a[b + 2] - H.a[b]);
  };
  const out = [0, 0];
  for(let c = 0; c < 2; c++){
    const at = function(m){
      const a0 = g(i0, j0, m, c) + fo*(g(i0, j1, m, c) - g(i0, j0, m, c));
      const a1 = g(i0 + 1, j0, m, c) + fo*(g(i0 + 1, j1, m, c) - g(i0 + 1, j0, m, c));
      return a0 + fl*(a1 - a0);
    };
    out[c] = at(m0) + fmm*(at(m1) - at(m0));
  }
  return out;
}

/* ---------- I dati di Open-Meteo ---------- */
function scarica(lat, lon, start, end){
  const hourly = ["wind_speed_10m", "wind_direction_10m"];
  LIVELLI.forEach(function(l){
    hourly.push("wind_speed_" + l + "hPa", "wind_direction_" + l + "hPa",
                "temperature_" + l + "hPa", "geopotential_height_" + l + "hPa");
  });
  const q = {latitude:lat.toFixed(4), longitude:lon.toFixed(4), start_date:start, end_date:end,
             hourly:hourly.join(","), wind_speed_unit:"ms", timezone:"auto"};
  if(MODELLO) q.models = MODELLO;
  return fetch(ARCHIVIO + "?" + new URLSearchParams(q).toString()).then(function(r){
    return r.json().catch(function(){ return {}; }).then(function(d){
      if(!r.ok || d.error || !d.hourly) throw new Error(d.reason || ("HTTP " + r.status));
      d.hourly.elev = isFinite(d.elevation) ? d.elevation : 0;
      return d.hourly;
    });
  });
}
function indiceOra(h, iso, hhmm){
  const hh = Math.min(23, Math.round(parseInt(hhmm.slice(0, 2), 10) + parseInt(hhmm.slice(3, 5), 10)/60));
  return h.time.indexOf(iso + "T" + String(hh).padStart(2, "0") + ":00");
}
/* Profilo del vento a un'ora: {zs, us, vs} (m, m/s verso est e verso nord),
   dal suolo (10 m sopra il terreno) all'ultimo livello valido */
function profilo(h, i){
  const P = [];
  const add = function(z, s, d){
    if(s == null || d == null || !isFinite(z)) return;
    P.push([z, -s*Math.sin(d*RAD), -s*Math.cos(d*RAD)]);   /* d: da dove viene */
  };
  add(h.elev + 10, h.wind_speed_10m[i], h.wind_direction_10m[i]);
  LIVELLI.forEach(function(l){
    const Z = h["geopotential_height_" + l + "hPa"], S = h["wind_speed_" + l + "hPa"], D = h["wind_direction_" + l + "hPa"];
    if(!Z || !S || !D || Z[i] == null) return;
    const z = zGeom(Z[i]);
    if(z > h.elev + 10) add(z, S[i], D[i]);
  });
  if(P.length < 4) return null;
  P.sort(function(a, b){ return a[0] - b[0]; });
  return {zs:P.map(function(p){ return p[0]; }), us:P.map(function(p){ return p[1]; }), vs:P.map(function(p){ return p[2]; })};
}
/* Il vento a quota z: interpolato fra i livelli; sopra l'ultimo, HWM14
   ancorato al vento osservato in cima; sotto il primo, quello del primo */
function vento(pr, z, lat, lon, doy){
  const zs = pr.zs, n = zs.length;
  if(z <= zs[0]) return [pr.us[0], pr.vs[0]];
  if(z >= zs[n - 1]){
    /* il raccordo nel punto in cui si trova il pallone: u(z) = u(top) + hwm(z) - hwm(top) */
    const w = hwmUV(lat, lon, doy, z), w0 = hwmUV(lat, lon, doy, zs[n - 1]);
    return [pr.us[n - 1] + w[0] - w0[0], pr.vs[n - 1] + w[1] - w0[1]];
  }
  let k = pr.k || 0;
  while(k > 0 && zs[k] > z) k--;
  while(k < n - 2 && zs[k + 1] < z) k++;
  pr.k = k;
  const f = (z - zs[k])/(zs[k + 1] - zs[k]);
  return [pr.us[k] + f*(pr.us[k + 1] - pr.us[k]), pr.vs[k] + f*(pr.vs[k + 1] - pr.vs[k])];
}

/* ---------- Un volo ---------- */
function vola(s, o){
  let lat = o.lat, lon = o.lon, z = s.elev, t = 0;
  const t0 = s.t0.getTime(), pts = [{t:new Date(t0), lat:lat, lon:lon, alt:z, up:true}];
  const step = function(pr, la, lo, up){
    const w = vento(pr, z, la, lo, s.doy);
    lat += w[1]*DT/111320;
    lon += w[0]*DT/(111320*Math.cos(lat*RAD));
    t += DT;
    if(t % 60 === 0) pts.push({t:new Date(t0 + t*1000), lat:lat, lon:lon, alt:z, up:up});
  };
  while(z < s.burst){ z = Math.min(s.burst, z + o.asc*DT); step(s.prA, o.lat, o.lon, true); }
  const burst = {t:new Date(t0 + t*1000), lat:lat, lon:lon, alt:z, up:true};
  if(pts[pts.length - 1].t.getTime() !== burst.t.getTime()) pts.push(burst);
  const tBurst = t;
  const prD = s.prB || s.prA, la0 = s.prB ? s.latB : o.lat, lo0 = s.prB ? s.lonB : o.lon;
  while(z > s.elev){
    const vd = o.desc*Math.sqrt(o.atm.RHO0/s.rho(z));
    z = Math.max(s.elev, z - vd*DT);
    step(prD, la0, lo0, false);
  }
  const end = {t:new Date(t0 + t*1000), lat:lat, lon:lon, alt:z, up:false};
  if(pts[pts.length - 1].t.getTime() !== end.t.getTime()) pts.push(end);
  return {iso:s.iso, pts:pts, burst:burst, end:end, ground:s.elev, dur:t/60, tBurst:tBurst/60};
}
function puntoScoppio(s, o){        /* solo la salita: per il punto sottovento dell'anno */
  let lat = o.lat, lon = o.lon, z = s.elev;
  while(z < s.burst){
    z = Math.min(s.burst, z + o.asc*DT);
    const w = vento(s.prA, z, o.lat, o.lon, s.doy);
    lat += w[1]*DT/111320; lon += w[0]*DT/(111320*Math.cos(lat*RAD));
  }
  return [lat, lon];
}

/* ---------- Statistica ---------- */
/* Ellisse che contiene la frazione p dei punti, per una gaussiana 2D con la
   loro media e covarianza: semiassi k*sqrt(autovalori), k = sqrt(-2 ln(1-p)) */
function ellissi(voli, lat0){
  const n = voli.length, kx = 111.32*Math.cos(lat0*RAD), ky = 110.57;
  const mLat = voli.reduce(function(a, r){ return a + r.end.lat; }, 0)/n;
  const mLon = voli.reduce(function(a, r){ return a + r.end.lon; }, 0)/n;
  let sxx = 0, syy = 0, sxy = 0;
  voli.forEach(function(r){
    const x = (r.end.lon - mLon)*kx, y = (r.end.lat - mLat)*ky;
    sxx += x*x; syy += y*y; sxy += x*y;
  });
  const d = Math.max(1, n - 1); sxx /= d; syy /= d; sxy /= d;
  const tr = (sxx + syy)/2, det = Math.sqrt(Math.max(0, (sxx - syy)*(sxx - syy)/4 + sxy*sxy));
  const l1 = tr + det, l2 = Math.max(0, tr - det);
  const ang = Math.atan2(l1 - sxx, sxy || 1e-12);              /* direzione dell'asse maggiore */
  const ell = function(p){
    const k = Math.sqrt(-2*Math.log(1 - p)), a = k*Math.sqrt(l1), b = k*Math.sqrt(l2), poly = [];
    for(let i = 0; i < 120; i++){
      const u = 2*Math.PI*i/120, ex = a*Math.cos(u), ey = b*Math.sin(u);
      const x = ex*Math.cos(ang) - ey*Math.sin(ang), y = ex*Math.sin(ang) + ey*Math.cos(ang);
      poly.push([mLat + y/ky, mLon + x/kx]);
    }
    return {p:p, a:a, b:b, poly:poly};
  };
  return {lat:mLat, lon:mLon, e50:ell(0.5), e90:ell(0.9)};
}

/* Quanto e' solida la statistica.
   - I centri dei singoli anni e la loro distanza massima dal centro.
   - L'incertezza sul centro: i giorni di uno stesso anno non sono
     indipendenti (il tempo dura piu' giorni), gli anni si'; quindi
     lo scarto quadratico dei centri annuali diviso per sqrt(anni).
   - La quota della varianza fra gli anni: SS_fra/SS_tot, come
     nell'analisi della varianza (fra 0 e 1).
   - Se gli anni sono confrontabili (confronto()): la variabilita' fra
     gli anni contro quella che darebbe il solo caso.
   - La distanza mediana e il 90° percentile; la rotta media e la sua
     dispersione circolare, sqrt(-2 ln R) con R la lunghezza del
     versore medio. */
/* Coda della F di Fisher, P(F > f) con d1, d2 gradi di liberta':
   la beta incompleta regolarizzata I_x(d2/2, d1/2), x = d2/(d2 + d1 f),
   con la frazione continua di Lentz (Numerical Recipes, betacf) */
function lnGamma(z){
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091,
             -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let x = z, y = z, t = x + 5.5, ser = 1.000000000190015;
  t -= (x + 0.5)*Math.log(t);
  for(let j = 0; j < 6; j++) ser += c[j]/++y;
  return -t + Math.log(2.5066282746310005*ser/x);
}
function betacf(a, b, x){
  const TINY = 1e-30;
  let c = 1, d = 1 - (a + b)*x/(a + 1);
  if(Math.abs(d) < TINY) d = TINY;
  d = 1/d;
  let h = d;
  for(let m = 1; m <= 200; m++){
    const m2 = 2*m;
    let aa = m*(b - m)*x/((a + m2 - 1)*(a + m2));
    d = 1 + aa*d; if(Math.abs(d) < TINY) d = TINY;
    c = 1 + aa/c; if(Math.abs(c) < TINY) c = TINY;
    d = 1/d; h *= d*c;
    aa = -(a + m)*(a + b + m)*x/((a + m2)*(a + m2 + 1));
    d = 1 + aa*d; if(Math.abs(d) < TINY) d = TINY;
    c = 1 + aa/c; if(Math.abs(c) < TINY) c = TINY;
    d = 1/d;
    const del = d*c; h *= del;
    if(Math.abs(del - 1) < 1e-10) break;
  }
  return h;
}
function betaReg(a, b, x){
  if(x <= 0) return 0;
  if(x >= 1) return 1;
  const bt = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a*Math.log(x) + b*Math.log(1 - x));
  return x < (a + 1)/(a + b + 2) ? bt*betacf(a, b, x)/a : 1 - bt*betacf(b, a, 1 - x)/b;
}
function codaF(f, d1, d2){
  if(!(f > 0)) return 1;
  return betaReg(d2/2, d1/2, d2/(d2 + d1*f));
}
/* Gli anni sono confrontabili? Ipotesi nulla: tutti gli anni vengono
   dallo stesso clima e i loro centri differiscono solo per caso.
   I giorni di uno stesso anno sono correlati (il tempo dura piu' giorni);
   si tratta ogni anno come un processo AR(1) con correlazione rho fra
   giorni consecutivi:
   - rho si stima dagli scarti dalla media del proprio anno; su n giorni
     la stima e' bassa di circa (1 + 3 rho)/n, e si corregge:
     rho = (n rho_stimato + 1)/(n - 3);
   - la media di n giorni ha varianza sigma2 g/n, con
     g = 1 + 2 sum_{h<n} (1 - h/n) rho^h, e gli scarti dalla media di un
     anno hanno somma dei quadrati attesa sigma2 (n - g): da qui sigma2;
   - sotto l'ipotesi nulla E[SS_fra] = sigma2 sum_y g_y (1 - n_y/N), e
     SS_fra/E[SS_fra] segue circa una F con 2(k-1) e 2 sum_y (n_y/g_y - 1)
     gradi di liberta' (due componenti, k anni).
   Se p < 0,05 si cerca l'anno che si discosta: d^2 / (sigma2 g/n (1 - n/N))
   /2 segue circa una F(2, ·), con la correzione di Bonferroni sui k anni.
   La verifica con anni simulati e' nel README. */
function confronto(gruppi, ssFra){
  const k = gruppi.length;
  let N = 0, num = 0, den = 0, nMed = 0;
  gruppi.forEach(function(g){
    N += g.p.length;
    g.p.forEach(function(q, i){
      const a = [q[0] - g.c[0], q[1] - g.c[1]];
      den += a[0]*a[0] + a[1]*a[1];
      if(i + 1 < g.p.length && g.giorno[i + 1] - g.giorno[i] === 1){
        const b = [g.p[i + 1][0] - g.c[0], g.p[i + 1][1] - g.c[1]];
        num += a[0]*b[0] + a[1]*b[1];
      }
    });
  });
  if(k < 2 || N - k < 2 || !(den > 0)) return null;
  nMed = N/k;
  const rho = Math.max(0, Math.min(.9, (nMed*num/den + 1)/(nMed - 3)));
  const gOf = function(n){
    let g = 1, r = 1;
    for(let h = 1; h < n; h++){ r *= rho; g += 2*(1 - h/n)*r; }
    return g;
  };
  let sumNG = 0, sumG = 0, df2 = 0;
  gruppi.forEach(function(g){
    const n = g.p.length; g.g = gOf(n);
    sumNG += n - g.g; sumG += g.g*(1 - n/N); df2 += 2*Math.max(0, n/g.g - 1);
  });
  if(!(sumNG > 0) || df2 < 1) return null;
  const s2 = den/sumNG, atteso = s2*sumG, d1 = 2*(k - 1);
  const p = codaF(ssFra/atteso, d1, df2);
  let fuori = null;
  if(p < .05){
    let pMin = 1;
    gruppi.forEach(function(g){
      const n = g.p.length, d2 = g.c[0]*g.c[0] + g.c[1]*g.c[1];
      const pg = Math.min(1, k*codaF(d2/(s2*g.g/n*(1 - n/N))/2, 2, df2));
      if(pg < .05 && pg < pMin){ pMin = pg; fuori = g.y; }
    });
  }
  return {p:p, rho:rho, fattoAtteso:atteso/(atteso + den), fuori:fuori};
}
function percentile(v, p){
  const a = v.slice().sort(function(x, y){ return x - y; }), f = (a.length - 1)*p, i = Math.floor(f);
  return i + 1 < a.length ? a[i] + (f - i)*(a[i + 1] - a[i]) : a[i];
}
function statistiche(voli, mLat, mLon){
  const kx = 111.32*Math.cos(mLat*RAD), ky = 110.57;
  const xy = function(r){ return [(r.end.lon - mLon)*kx, (r.end.lat - mLat)*ky]; };
  const per = {};
  voli.forEach(function(r){ (per[r.year] = per[r.year] || []).push(r); });
  const anni = Object.keys(per).sort().map(function(y){
    const g = per[y], n = g.length;
    const lat = g.reduce(function(a, r){ return a + r.end.lat; }, 0)/n;
    const lon = g.reduce(function(a, r){ return a + r.end.lon; }, 0)/n;
    return {y:+y, n:n, lat:lat, lon:lon, d:distKm(mLat, mLon, lat, lon)};
  });
  let ssTot = 0, ssFra = 0;
  voli.forEach(function(r){ const p = xy(r); ssTot += p[0]*p[0] + p[1]*p[1]; });
  anni.forEach(function(c){
    const x = (c.lon - mLon)*kx, y = (c.lat - mLat)*ky;
    ssFra += c.n*(x*x + y*y);
  });
  const k = anni.length;
  /* per il confronto: le posizioni (km dal centro) e i giorni di ogni anno */
  const gruppi = anni.map(function(c){
    const g = per[c.y].slice().sort(function(a, b){ return a.iso < b.iso ? -1 : 1; });
    return {y:c.y, c:[(c.lon - mLon)*kx, (c.lat - mLat)*ky], p:g.map(xy),
            giorno:g.map(function(r){ return Math.round(Date.parse(r.iso + "T12:00:00Z")/864e5); })};
  });
  const conf = confronto(gruppi, ssFra);
  let sig = null;
  if(k > 1){
    const cx = anni.reduce(function(a, c){ return a + (c.lon - mLon)*kx; }, 0)/k;
    const cy = anni.reduce(function(a, c){ return a + (c.lat - mLat)*ky; }, 0)/k;
    const s2 = anni.reduce(function(a, c){
      const x = (c.lon - mLon)*kx - cx, y = (c.lat - mLat)*ky - cy; return a + x*x + y*y;
    }, 0)/(k - 1);
    sig = Math.sqrt(s2/k);
  }
  let sx = 0, sy = 0;
  voli.forEach(function(r){ sx += Math.sin(r.bear*RAD); sy += Math.cos(r.bear*RAD); });
  const R = Math.min(1, Math.hypot(sx, sy)/voli.length);
  const drift = voli.map(function(r){ return r.drift; });
  return {anni:anni, maxC:k > 1 ? Math.max.apply(null, anni.map(function(c){ return c.d; })) : null,
          sigma:sig, fraz:k > 1 && ssTot > 0 ? ssFra/ssTot : null, conf:conf,
          driftMed:percentile(drift, .5), drift90:percentile(drift, .9),
          rotta:(Math.atan2(sx, sy)/RAD + 360) % 360, rottaSd:R > 0 ? Math.sqrt(-2*Math.log(R))/RAD : 180};
}

/* ---------- Il calcolo ----------
   o: {lat, lon, iso, hhmm, asc (m/s), desc (al suolo, m/s), burstKm (a mano)
       o null, V (m3 a 15 °C), diam (m), tz, atm: {dayColumn, scoppioA,
       RHO0, densitaISA, inFuso}, prog(i, n)}
   Restituisce una Promise di {voli, centro, e50, e90, anni:[a, b],
   tipico, n, giorni, errori} o un errore se nessun anno arriva. */
function calcola(o){
  if(!hwm()) return Promise.reject(new Error("HWM14"));
  const y1 = o.anni ? o.anni[1] : new Date().getUTCFullYear() - 1, y0 = y1 - ANNI + 1;
  const M = +o.iso.slice(5, 7), D = +o.iso.slice(8, 10);
  const anni = [];
  for(let y = y0; y <= y1; y++) anni.push(y);
  let fatti = 0;
  const tot = anni.length;
  const anno = function(y){
    /* il 29 febbraio negli anni non bisestili: il 28 */
    const centro = validIso(y, M, D) ? y + o.iso.slice(4) : y + "-02-28";
    const start = addDaysIso(centro, -MEZZA_FINESTRA), end = addDaysIso(centro, MEZZA_FINESTRA);
    return scarica(o.lat, o.lon, start, end).then(function(h){
      const giorni = [];
      for(let k = -MEZZA_FINESTRA; k <= MEZZA_FINESTRA; k++){
        const iso = addDaysIso(centro, k), i = indiceOra(h, iso, o.hhmm);
        if(i < 0) continue;
        const prA = profilo(h, i);
        if(!prA) continue;
        const col = o.atm.dayColumn(h, iso, o.hhmm, o.lat);
        const rho = col || o.atm.densitaISA;
        const burst = o.burstKm ? o.burstKm*1000 : o.atm.scoppioA(o.V, o.diam, col);
        if(!(burst > h.elev + 1000)) continue;
        giorni.push({iso:iso, prA:prA, rho:rho, burst:burst, elev:h.elev,
                     doy:dayOfYear(iso), t0:o.atm.inFuso(iso, o.hhmm, o.tz), i:i});
      }
      if(!giorni.length) throw new Error("nessun giorno");
      /* il punto di scoppio medio dell'anno: la discesa usa i venti sopra di lui */
      const sc = giorni.map(function(s){ return puntoScoppio(s, o); });
      const latB = sc.reduce(function(a, p){ return a + p[0]; }, 0)/sc.length;
      const lonB = sc.reduce(function(a, p){ return a + p[1]; }, 0)/sc.length;
      const sotto = distKm(o.lat, o.lon, latB, lonB) > DUE_COLONNE_KM
        ? scarica(latB, lonB, start, end).catch(function(){ return null; }) : Promise.resolve(null);
      return sotto.then(function(hB){
        if(hB) giorni.forEach(function(s){
          const j = indiceOra(hB, s.iso, o.hhmm);
          const pr = j >= 0 ? profilo(hB, j) : null;
          if(pr){ s.prB = pr; s.latB = latB; s.lonB = lonB; }
        });
        return giorni.map(function(s){ const r = vola(s, o); r.year = y; return r; });
      });
    }).then(function(v){ fatti++; if(o.prog) o.prog(fatti, tot); return v; },
            function(e){ fatti++; if(o.prog) o.prog(fatti, tot); return {err:e.message}; });
  };
  /* due anni alla volta: il servizio e' gratuito e condiviso */
  const out = new Array(anni.length);
  let next = 0;
  const lavora = function(){
    if(next >= anni.length) return Promise.resolve();
    const k = next++;
    return anno(anni[k]).then(function(v){ out[k] = v; return lavora(); });
  };
  return Promise.all([lavora(), lavora()]).then(function(){
    const voli = [], errori = [];
    out.forEach(function(v){ if(Array.isArray(v)) v.forEach(function(r){ voli.push(r); }); else errori.push(v.err); });
    if(voli.length < 5) throw new Error(errori[0] || "dati insufficienti");
    voli.forEach(function(r){
      r.drift = distKm(o.lat, o.lon, r.end.lat, r.end.lon);
      r.bear = bearing(o.lat, o.lon, r.end.lat, r.end.lon);
      r.burstDist = distKm(o.lat, o.lon, r.burst.lat, r.burst.lon);
    });
    const E = ellissi(voli, o.lat);
    let tipico = voli[0], dmin = Infinity;
    voli.forEach(function(r){ const d = distKm(E.lat, E.lon, r.end.lat, r.end.lon); if(d < dmin){ dmin = d; tipico = r; } });
    /* gli anni davvero usati: uno senza dati non va dichiarato */
    const ys = voli.map(function(r){ return r.year; });
    return {voli:voli, centro:[E.lat, E.lon], e50:E.e50, e90:E.e90, tipico:tipico,
            anni:[Math.min.apply(null, ys), Math.max.apply(null, ys)],
            stat:statistiche(voli, E.lat, E.lon),
            n:voli.length, giorni:2*MEZZA_FINESTRA + 1, errori:errori};
  });
}
function dayOfYear(iso){
  const d = new Date(iso + "T12:00:00Z");
  return Math.round((d - Date.UTC(d.getUTCFullYear(), 0, 1))/864e5) + 1;
}

window.COMETA_STORICO = {calcola:calcola, hwmUV:hwmUV, _statistiche:statistiche, _codaF:codaF, ANNI:ANNI, MEZZA_FINESTRA:MEZZA_FINESTRA, _vento:vento, _vola:vola, _profilo:profilo};
})();
