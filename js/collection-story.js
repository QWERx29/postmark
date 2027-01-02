// 收藏总结只读取收藏快照。年度口径与徽章解锁逻辑相互独立。
const CollectionStory = (() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const fmt = n => n.toLocaleString('zh-CN');
  const validDate = value => {
    const d = Profile.parseCancelDate(value);
    return d && new Date(Date.UTC(d.y, d.m - 1, d.d)).getUTCDate() === d.d ? d : null;
  };
  const span = (a, b) => (Date.parse(b) - Date.parse(a)) / 86400000;
  const top = map => [...map].sort((a,b) => b[1] - a[1])[0] || ['', 0];
  const add = (map, k, n = 1) => { if (k) map.set(k, (map.get(k) || 0) + n); };
  const paths = r => Array.isArray(r?.photos) ? r.photos.filter(p => typeof p==='string' && p.trim()) : [];

  // 沿时间轴等距取样，首尾都保留。
  function sample(list, limit) {
    if (list.length<=limit) return list;
    if (limit===1) return [list[Math.floor(list.length/2)]];
    return Array.from({length:limit},(_,i)=>list[Math.round(i*(list.length-1)/(limit-1))]);
  }

  // 同一路径可能同时登记在旧日戳记录和独立机戳、风景文化戳表里。
  // 先排除明确属于其他类别的路径，再从当期日戳记录中选片。
  function dayPhotos(data,rows,year) {
    const links=window.ImageLinks?.getAll() || [];
    const other=new Set(['meter','scenic','culture']);
    const excluded=new Set();
    for (const group of [data.meters,data.scenes]) {
      for (const {r} of group) for (const path of paths(r)) excluded.add(path);
    }
    // 尾页包含旧记录内标记为风景、文化等类型的图片。已独立登记的图片按独立表日期归年。
    const postcards=new Set();
    for (const {r} of rows) {
      for (const path of paths(r)) if (!excluded.has(path)) postcards.add(path);
    }
    for (const link of links) {
      if (other.has(link.kind) || other.has(link.stampKind)) excluded.add(link.relPath);
    }
    for (const {r} of data.originals) {
      for (const [path,kind] of Object.entries(r.photoKinds || {})) {
        if (other.has(kind)) excluded.add(path);
      }
    }
    const all=new Set(), covers=new Set();
    const byRecord=new Map();
    for (const {r} of rows) {
      const photos=paths(r).filter(path=>!excluded.has(path));
      if (!photos.length) continue;
      byRecord.set(r,photos);
      covers.add(photos[0]);
      photos.forEach(path=>all.add(path));
    }
    // 单独挂在网点的图片没有盖销日期，仅在生涯回顾里补入。
    if (!year) for (const link of links) {
      if (link.kind==='record' && link.officeId && link.relPath && !excluded.has(link.relPath)) {
        all.add(link.relPath);
      }
    }
    const selection=sample([...covers],36);
    if (selection.length<36) {
      const extra=[...all].filter(path=>!covers.has(path));
      selection.push(...sample(extra,36-selection.length));
    }
    return {size:all.size,selection,byRecord,all,links,postcards};
  }

  function monthGrid(year, days) {
    if (!year || !days.size) return [];
    return Array.from({length:12},(_,m)=>{
      const start=new Date(Date.UTC(+year,m,1));
      const offset=(start.getUTCDay()+6)%7; // 星期一在第一列
      const length=new Date(Date.UTC(+year,m+1,0)).getUTCDate();
      const month=start.toISOString().slice(0,7);
      return Array.from({length},(_,d)=>{
        const cell=offset+d, date=month+'-'+folio(d+1);
        return {
          date, count:days.get(date) || 0,
          x:28+m%4*139+cell%7*16,
          y:41+Math.floor(m/4)*141+Math.floor(cell/7)*16
        };
      });
    });
  }

  // 以单位球面弦长求最远点对。按经度排序，用经纬跨度上界跳过较近的点对。
  function farthest(points) {
    const rad = Math.PI / 180;
    const list = points.map(({longitude, latitude}) => {
      const a = latitude * rad, b = longitude * rad;
      return { a, b, cos: Math.cos(a) };
    }).sort((a,b) => a.b - b.b);
    let best = 0, min = Infinity, max = -Infinity;
    for (const p of list) { min = Math.min(min,p.a); max = Math.max(max,p.a); }
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      const bound = Math.sin(Math.max(max-p.a,p.a-min)/2) ** 2;
      for (let j = list.length-1; j > i; j--) {
        const q = list[j], dx = Math.sin((p.b-q.b)/2) ** 2;
        if (q.b-p.b <= Math.PI && bound + p.cos * dx <= best) break;
        best = Math.max(best, Math.sin((p.a-q.a)/2) ** 2 + p.cos*q.cos*dx);
      }
    }
    return Math.round(12742 * Math.asin(Math.sqrt(Math.min(1,best))));
  }

  function snapshot(profile) {
    const years = new Set();
    function dated(items, field) {
      return items.map(r => {
        const parsed = validDate(r[field]);
        const date = parsed?.dateKey || '';
        if (date) years.add(date.slice(0,4));
        return { r, date, time:parsed?.digits || '' };
      });
    }
    const inventory = profile.inventory || RecordStore.stampInventory(profile.records);
    const records = [];
    for (const stamp of inventory) {
      if (!stamp.first) records.push({ r: stamp.r, stamp, date: '', time: '' });
      for (const time of stamp.cancelDates) {
        const date = validDate(time)?.dateKey;
        if (!date) continue;
        years.add(date.slice(0,4));
        records.push({ r: stamp.sources.get(time), stamp, time, date });
      }
    }
    const originals = profile.records.map(r => ({
      r, years: new Set(RecordStore.getStampDates(r).map(d => d.slice(0,4)))
    }));
    const meters = dated(profile.meters, 'printDate');
    const scenes = dated(window.ScenicStore?.getAll() || [], 'cancelDate');
    return { records, originals, meters, scenes, years, wishes: profile.wishes };
  }

  function summarize(data, year) {
    const matches = o => !year || o.date.startsWith(year);
    const rows = data.records.filter(matches).sort((a,b) => a.date.localeCompare(b.date));
    const meters = data.meters.filter(matches), scenes = data.scenes.filter(matches);
    const scenic = scenes.filter(o => o.r.kind === 'scenic').length;
    const culture = scenes.filter(o => o.r.kind === 'culture').length;
    const models = new Map(), printers = new Set(), sceneNames = new Set(), sceneProvinces = new Set();
    for (const {r} of meters) {
      add(models, String(r.meterModel || '').trim());
      if (r.printOffice?.trim()) printers.add(Profile.officeKey(r.province,r.city,r.district,r.printOffice));
    }
    for (const {r} of scenes) {
      if (r.name?.trim()) sceneNames.add(r.name.trim());
      if (r.province) sceneProvinces.add(r.province);
    }
    const leadingModels = [...models].sort((a,b)=>b[1]-a[1]).slice(0,4);
    const originals = data.originals.filter(o => !year || o.years.has(year));
    const images = dayPhotos(data, originals.filter(o => !year || o.years.size === 1), year);
    const recordCount = originals.length;
    const materials = new Map(), cities = new Map(), stampsByOffice = new Map();
    const periods = new Map(), days = new Map(), points = new Map(), trail = new Map();
    const regions = [0,1,2,3].map(() => new Set());
    const prior = regions.map(() => new Set());
    function keys(r) {
      const p = r.province, c = Profile.effectiveCity(p,r.city,r.district);
      return [p, p && c && (p === c ? p : p+' · '+c),
        p && r.district && [p,c,r.district].join('/'),
        p && r.postOffice && Profile.officeKey(p,r.city,r.district,r.postOffice)];
    }
    if (year) for (const {r,date} of data.records) {
      if (date && date.slice(0,4) < year) keys(r).forEach((k,i) => { if (k) prior[i].add(k); });
    }
    const seen = new Set();
    let added = 0;
    for (const {r,date,time,stamp} of rows) {
      const k = keys(r);
      k.forEach((v,i) => { if (v) regions[i].add(v); });
      if (!seen.has(stamp.key)) {
        seen.add(stamp.key);
        if (year && stamp.first.startsWith(year)) added++;
        add(materials,stamp.material);
        add(cities,k[1]);
        add(stampsByOffice,k[3]);
      }
      if (date) {
        add(days,date);
        add(periods,date.slice(0,year ? 7 : 4));
        if (k[3] && !trail.has(k[3])) trail.set(k[3],{date,r});
      }
      const pos = RecordStore.getCoords(r);
      const previous=points.get(k[3]);
      if (pos && k[3] && (!previous || (time && (!previous.time || time<previous.time)))) {
        points.set(k[3],{...pos,name:r.postOffice,time});
      }
    }
    const count = seen.size;
    const [provinces,citySet,counties,offices] = regions;
    const fresh = regions.map((set,i) => [...set].filter(k => !prior[i].has(k)).length);
    const dates = [...days.keys()], first = dates[0], last = dates.at(-1);
    let streak = 0, run = 0;
    dates.forEach((d,i) => {
      run = i && span(dates[i-1],d) === 1 ? run+1 : 1;
      streak = Math.max(streak,run);
    });
    const [peak,n] = top(days), [period,periodCount] = top(periods), [city,hits] = top(cities);
    const firstRecord=rows.find(o=>o.date);
    const opening=firstRecord && (keys(firstRecord.r)[1] || firstRecord.r.province);
    const months=new Set(dates.map(d=>d.slice(5,7))).size;
    const hasRange=first && last!==first;
    // 同日有盖销小时的按小时排。生涯中缺日期的点不编造时间，收尾时一次补齐。
    const datedPoints=[...points.values()].filter(p=>p.time).sort((a,b)=>a.time.localeCompare(b.time));
    // 第五页与标题使用同一地区。明信片单独从整个时段抽取，不受第二页选片上限影响。
    const favorites=new Set();
    if (city) for (const [r,photos] of images.byRecord) {
      if (keys(r)[1]===city) photos.forEach(path=>favorites.add(path));
    }
    const {postcards}=images;
    for (const group of [meters,scenes]) {
      for (const {r} of group) paths(r).forEach(path=>postcards.add(path));
    }
    // 未绑定记录日期的网点图片只参与生涯。只有可确认地区的日戳才进入偏爱页。
    if (!year) {
      const localOffices=new Set((window.OfficeLinks?.getAll() || [])
        .filter(o=>city && keys(o)[1]===city).map(o=>o.id));
      for (const link of images.links) {
        if (!link.officeId || !link.relPath) continue;
        if (['record','meter','scenic'].includes(link.kind)) postcards.add(link.relPath);
        if (link.kind==='record' && localOffices.has(link.officeId) && images.all.has(link.relPath)) {
          favorites.add(link.relPath);
        }
      }
    }
    function photoOn(date) {
      if (!date) return;
      const entry=rows.find(o=>o.date===date && images.byRecord.has(o.r));
      return entry && images.byRecord.get(entry.r)[0];
    }
    const [office,officeStamps] = top(stampsByOffice), [material] = top(materials);
    const tied = [...stampsByOffice.values()].filter(n=>n===officeStamps).length;
    const officeName = office.split('\u0001').at(-1);
    const officeLine = office ? '日戳最多的网点 · '+officeName+'（'+fmt(officeStamps)+' 把）'
      +(tied>1?'，共 '+tied+' 个网点并列':'') : '';
    const coords = datedPoints.concat([...points.values()].filter(p=>!p.time));
    const extremes = ['北','东','南','西'].map((label,i) => {
      const axis = i%2 ? 'longitude' : 'latitude';
      const p = coords.reduce((a,b) => !a || (b[axis]-a[axis])*(i<2?1:-1)>0 ? b : a,null);
      return p ? label+' · '+p.name : '';
    });
    const milestones = [...trail.values()];
    const marks=sample([...new Set([1,10,100,500,1000,5000,milestones.length])]
      .filter(i => i && i<=milestones.length),4);
    const replies = data.wishes.filter(w => w.replyDate && (!year || String(w.replyDate).startsWith(year))).length;
    const borders = [...provinces].filter(p => /新疆|西藏|黑龙江|内蒙古|云南|广西|吉林|辽宁|甘肃/.test(p)).length;
    const scores = [
      ['初心集戳人',1,'从一枚小小的印记出发。',
        '为你印制的'+(year?'年度':'生涯')+'纪念邮票'],
      ['山河漫游者',provinces.size/5,'你把辽阔山河，收进了方寸之间。',
        '你的日戳来自 '+provinces.size+' 个省级地区。'],
      ['一城深耕者',hits >= 6 ? 3*hits/count : 0,'熟悉的街巷，还有新的印记。',
        city+'，留下了 '+fmt(hits)+' 把日戳。'],
      ['岁月收藏家',first && !year ? span(first,last)/1826 : 0,'旧日的墨迹，在今天依然清晰。',
        '最早与最晚的盖销日期相隔 '+(hasRange?fmt(span(first,last)):0)+' 天。'],
      ['方寸博物家',materials.size/2,'每一种材质，都有不同的笔触。',
        '你已收集到 '+materials.size+' 种日戳材质。'],
      ['邮路开拓者',Math.sqrt(fresh[3])/5,'下一站，还有陌生的地名。',
        (year?'这一年首次记录了 ':'你已记录了 ')+fmt(fresh[3])+' 个网点。'],
      ['四季执笔人',months/3,'四季更迭，你用日戳写下日历。',
        '从一月到十二月，有 '+months+' 个月份留下了盖销印记。'],
      ['边疆寻迹者',borders/1.5,'沿着边境线，寻找远方的来信。',
        '你的收藏覆盖了 '+borders+' 个沿边省级地区。'],
      ['机印鉴赏家',5*meters.length/(count+meters.length || 1),'机械的节奏，也能印出诗意。',
        '收藏册里有 '+fmt(meters.length)+' 条邮资机戳记录。'],
      ['风景拾遗者',5*scenes.length/(count+scenes.length || 1),'每一幅小景，都是一张旅行记。',
        '风景与文化日戳合计 '+fmt(scenes.length)+' 条记录。'],
      ['编号研究家',recordCount>=3 ? count/recordCount : 0,'同一处地名，也有不同的编号。',
        '平均每条日戳记录包含 '+(count/(recordCount || 1)).toFixed(1)+' 把日戳。'],
      ['远方通信人',Math.sqrt(replies)/2,'一次回信，一次跨越山海的相遇。',
        '愿望清单里有 '+fmt(replies)+' 条回件记录。']
    ];
    const winner=scores.reduce((a,b) => b[1]>a[1]?b:a);
    const [title,,motto,evidence]=winner;
    const design=scores.indexOf(winner);
    const scope = year ? year+' 年度回顾' : '收藏生涯';
    const range = hasRange ? first+'  —  '+last : first || '';
    const total = fmt(count)+' 把日戳' + (year ? ' · 新增 '+fmt(added)+' 把' : '');
    const coverage = provinces.size+' 省级地区 · '+citySet.size+' 地市 / 直辖市区县 · '+offices.size+' 网点';
    const distance = farthest(coords);
    const parts = [
      ['序章','邮路漫漫',scope,opening ? '翻开这一页，第一站是'+opening+'。' : '方寸之间，收藏远方。',range],
      ['日积月累',total,fmt(recordCount)+' 条日戳记录 · '+fmt(images.size)+' 张日戳图片',
        year ? '按最早盖销日期统计新增日戳。' : '一枚一枚，拼出你的收藏册。',''],
      ['足迹',provinces.size+' 个省级地区','方寸之间，山河万里。',citySet.size+' 地市 / 直辖市区县 · '+counties.size+' 区县',fmt(offices.size)+' 个不同网点 · '+fmt(coords.length)+' 个已定位'],
      ['天地四极',coords.length>1?'约 '+fmt(distance)+' 公里':'远方的坐标',coords.length>1?'已定位网点间的最远直线距离':'至少需要两个已定位网点',coords.length+' 个网点参与测算',''],
      ['念念不忘',city || '等待下一站',city?'这里留下了 '+fmt(hits)+' 把日戳。':'暂无可按地区统计的日戳。',material?'最常见的材质 · '+material:'',officeLine],
      ['时间的形状',dates.length+' 个盖销日',peak?'盖销最多的一天 · '+peak+'（'+n+' 次）':'尚无可绘制的日期',period?'盖销最多的'+(year?'月份':'年份')+' · '+period+'（'+periodCount+' 次）':'',streak?'最长连续 '+streak+' 天有盖销记录。':''],
      ['岁月留痕',first || '待落印',first?(year?'这一年，最早的一枚日戳。':'收藏中最早的日戳。'):'还没有标明盖销日期的日戳。',hasRange?'最后一枚 · '+last:'',hasRange?'两端相隔 '+fmt(span(first,last))+' 天。':''],
      ['初次相遇',year?fresh[3]+' 个新网点':'邮路里程碑',year?'按最早可查的盖销日期计算。':'按首次盖销日期排列的网点。',year?'新增 '+fresh[0]+' 省级地区 · '+fresh[1]+' 地市 / 直辖市区县':'有日期的网点共 '+trail.size+' 个',year?'新增 '+fresh[2]+' 区县 · 重访 '+(offices.size-fresh[3])+' 个网点':''],
      ['机器的印记',fmt(meters.length)+' 条机戳记录',
        meters.length?models.size+' 种已知型号 · '+printers.size+' 个打印网点':'这一页，留给第一枚邮资机戳。',
        leadingModels.length?'最常见型号 · '+leadingModels[0][0]+'（'+leadingModels[0][1]+' 条）':'',
        year?'按邮资机戳的打印日期统计。':'独立统计邮资机戳记录。'],
      ['风景与文化',fmt(scenes.length)+' 条风景文化戳记录',
        '风景日戳 '+scenic+' 条 · 文化日戳 '+culture+' 条',
        scenes.length?sceneNames.size+' 个不同戳名 · '+sceneProvinces.size+' 个省级地区':'等待第一处方寸风景。',
        year?'按风景文化戳的盖销日期统计。':'一方小景，一段人文记忆。'],
      ['收藏人格',title,motto,evidence,''],
      ['寄给未来',total,coverage,title,'愿下一枚邮戳，来自更远的远方。']
    ];
    return { scope,year,parts,coords,extremes,provinces,days,periods,title,marks,milestones,fresh,
      leadingModels,scenic,culture,design,datedCount:datedPoints.length,grid:monthGrid(year,days),peak:n,
      range,total,images:images.selection,favorites,postcards,
      landscape:paths(scenes.find(o=>o.r.kind==='scenic' && paths(o.r).length)?.r)[0],
      heritage:paths(scenes.find(o=>o.r.kind==='culture' && paths(o.r).length)?.r)[0],
      oldest:photoOn(first),latest:photoOn(last),first,last,
      empty: !rows.length && !meters.length && !scenes.length && !images.size };
  }

  // 统一的 600 × 500 插图坐标，导出时重绘最后一帧。
  const palettes = [
    ['#f7efdb','#19473d'],['#f4e2cf','#9a3326'],['#082f35','#ffe0a5'],
    ['#132b43','#ffda92'],['#f5e7d1','#883927'],['#f7efdb','#944033'],
    ['#302824','#f5d7a6'],['#e6eddf','#195445'],['#fbede0','#942e24'],['#e6eddf','#205443'],
    ['#103e35','#f6d391'],['#f7efdb','#19473d']
  ];
  const layouts = ['letter','number','atlas','reverse','portrait','calendar',
    'film','timeline','print','reverse','award','postcard'];
  const folio = n => String(n).padStart(2,'0');
  const metric = heading => heading.match(/^(?:约 )?([\d,]+) (.+)$/);
  function label(c,value,x,y,size,ink,width=540) {
    c.fillStyle=ink;
    c.font='600 '+size+'px Georgia, "Songti SC", SimSun, serif';
    c.textAlign='center';
    c.textBaseline='middle';
    c.fillText(value,x,y,width);
  }
  // 先按实际字宽折行，只有超出最大行数的尾行才压缩。
  function wrap(c,text,size,width,limit) {
    c.font='600 '+size+'px Georgia, "Songti SC", SimSun, serif';
    const result=[];
    let line='';
    for (const ch of text) {
      if (line && result.length<limit-1 && c.measureText(line+ch).width>width &&
          !'，。）》、'.includes(ch)) {
        result.push(line.trim());
        line='';
      }
      line+=ch;
    }
    if (line.trim()) result.push(line.trim());
    return result;
  }

  function drawCalendar(c,s,t,ink,selected) {
    if (!s.days.size) {
      label(c,'等待第一枚有日期的日戳',300,250,22,ink);
      return;
    }
    if (!s.year) {
      const bars=[...s.periods], max=Math.max(...s.periods.values());
      const step=520/bars.length;
      const skip=Math.ceil(bars.length/8);
      c.fillStyle=ink;
      c.fillRect(40,401,520,1);
      bars.forEach(([key,n],k)=>{
        const x=40+step*(k+.5), h=285*n/max*(1-(1-t)**3);
        const w=Math.min(70,step*.72);
        c.globalAlpha=n===max?1:.55;
        c.fillRect(x-w/2,400-h,w,h);
        c.globalAlpha=1;
        if (k%skip===0) label(c,key,x,425,16,ink);
        if (bars.length<=10) label(c,fmt(n),x,380-h,17,ink,step*.9);
      });
      label(c,'历年盖销  /  次',300,50,18,ink);
      return;
    }
    const colors=['#e7dcca','#d99874','#c56548',ink];
    let ordinal=0;
    s.grid.forEach((month,m)=>{
      const x=28+m%4*139, y=41+Math.floor(m/4)*141;
      label(c,(m+1)+' 月',x+55,y-18,17,ink);
      month.forEach(({x:px,y:py,count})=>{
        const strength=count ? Math.max(1,Math.ceil(3*Math.sqrt(count/s.peak))) : 0;
        c.fillStyle=colors[ordinal++<366*t?strength:0];
        c.fillRect(px,py,13,13);
        if(count===s.peak && ordinal<=366*t) {
          c.fillStyle='#fff4db'; c.beginPath(); c.arc(px+6.5,py+6.5,2.5,0,Math.PI*2); c.fill();
        }
      });
    });
    if (selected) {
      c.strokeStyle=ink; c.lineWidth=2; c.strokeRect(selected.x-2,selected.y-2,17,17);
      label(c,selected.date+'　·　'+selected.count+' 次盖销',300,464,21,ink);
      return;
    }
    label(c,'周一至周日',92,465,15,ink);
    colors.forEach((color,k)=>{ c.fillStyle=color; c.fillRect(208+k*20,458,15,15); });
    label(c,'颜色越深，记录越多',365,465,15,ink);
    label(c,'白点为峰值',519,465,15,ink);
  }
  // 兰伯特等角圆锥投影，标准纬线 25°、47°，中央经线 105°。
  const rad = Math.PI / 180;
  const tangent = lat => Math.tan(Math.PI/4 + lat*rad/2);
  const cone = Math.log(Math.cos(25*rad)/Math.cos(47*rad)) / Math.log(tangent(47)/tangent(25));
  function project(lng,lat) {
    const rho = tangent(lat) ** -cone, angle = cone*(lng-105)*rad;
    return [rho*Math.sin(angle),rho*Math.cos(angle)];
  }
  async function prepareMap(s) {
    if (!await GeoPoints.ensureChinaMap()) return;
    const names = new Set([...s.provinces].map(p=>GeoPoints.provinceByRegionName(p)?.name));
    const shapes = [];
    let left=Infinity, right=-Infinity, north=Infinity, south=-Infinity;
    for (const f of GeoPoints.mapGeoJson('china')?.features || []) {
      const g=f.geometry;
      if (!g || !['Polygon','MultiPolygon'].includes(g.type)) continue;
      const path=new Path2D();
      for (const polygon of g.type==='Polygon'?[g.coordinates]:g.coordinates) {
        for (const ring of polygon) {
          ring.forEach(([lng,lat],i)=>{
            const [x,y]=project(lng,lat);
            left=Math.min(left,x); right=Math.max(right,x);
            north=Math.min(north,y); south=Math.max(south,y);
            if (i) path.lineTo(x,y);
            else path.moveTo(x,y);
          });
          path.closePath();
        }
      }
      shapes.push({path,on:names.has(f.properties.name)});
    }
    if (!(right>left && south>north)) return;
    const scale=Math.min(570/(right-left),470/(south-north));
    const dx=300-scale*(right+left)/2, dy=250-scale*(north+south)/2;
    const matrix=new DOMMatrix([scale,0,0,scale,dx,dy]);
    // 只绘制一次静态底图，动画每帧仅更新邮路和网点。
    const base=document.createElement('canvas');
    base.width=1200; base.height=1000;
    const c=base.getContext('2d');
    c.scale(2,2);
    for (const {path,on} of shapes) {
      const fitted=new Path2D();
      fitted.addPath(path,matrix);
      c.fillStyle=on?'#398778':'#18464c'; c.fill(fitted,'evenodd');
      c.strokeStyle='#83b7a3'; c.lineWidth=.8; c.stroke(fitted);
    }
    for(const p of s.coords) {
      const [x,y]=project(p.longitude,p.latitude);
      p.xy=[x*scale+dx,y*scale+dy];
    }
    s.map=base;
  }

  const clamp01=value=>Math.max(0,Math.min(1,value));
  function drawAtlas(c,s,t,ink) {
    if (!s.map) {
      label(c,'收藏版图 · '+s.provinces.size+' 个省级地区',300,245,24,ink);
      return;
    }
    c.drawImage(s.map,0,0,600,500);
    const {coords,datedCount}=s;
    // 固定全国视图。保留已出现的点，只让刚出现的点短暂发亮。
    // 最后一批点亮后留出独立的淡出时间，光圈年龄继续增长，点位数量保持不变。
    const progress=t/.86*datedCount;
    const count=t>=.86?coords.length:Math.ceil(progress);
    c.fillStyle=ink;
    c.beginPath();
    for (let i=0;i<count;i++) {
      const [x,y]=coords[i].xy;
      c.moveTo(x+1.9,y);
      c.arc(x,y,1.9,0,Math.PI*2);
    }
    c.fill();
    if (t>=.98 || !datedCount) return;
    const pulseLength=Math.min(16,Math.max(.5,datedCount*.06));
    c.save();
    c.strokeStyle=ink;
    c.lineWidth=1.3;
    for (let i=Math.max(0,Math.floor(progress-pulseLength));i<Math.min(count,datedCount);i++) {
      const [x,y]=coords[i].xy;
      const age=clamp01((progress-i)/pulseLength);
      c.globalAlpha=(1-age)*clamp01((.98-t)/.12);
      c.beginPath();
      c.arc(x,y,3+8*age,0,Math.PI*2);
      c.stroke();
    }
    c.restore();
  }
  async function loadPhoto(path,limit=720) {
    const img = new Image();
    img.src='/images/'+path.split('/').filter(Boolean).map(encodeURIComponent).join('/');
    await img.decode();
    const thumb=document.createElement('canvas');
    const scale=Math.min(1,limit/Math.max(img.width,img.height));
    thumb.width=Math.max(1,Math.round(img.width*scale));
    thumb.height=Math.max(1,Math.round(img.height*scale));
    thumb.getContext('2d').drawImage(img,0,0,thumb.width,thumb.height);
    return thumb;
  }
  // 只解码抽中的照片；遇到损坏或丢失的文件，在同一候选池中无放回重抽。
  async function pickPhoto(s,pool,picks,previous) {
    if (previous && pool.has(previous.path)) return previous;
    const remaining=[...pool];
    while (remaining.length && s.picks===picks && (s===current || s.exporting)) {
      const index=Math.floor(Math.random()*remaining.length);
      const path=remaining[index];
      remaining[index]=remaining[remaining.length-1];
      remaining.pop();
      const image=await loadPhoto(path).catch(()=>null);
      if (image) return {path,image};
    }
    return null;
  }
  function choosePhotos(s,previous) {
    const picks={};
    s.picks=picks;
    s.ready=Promise.all([
      s.baseReady,
      pickPhoto(s,s.favorites,picks,previous?.favorite).then(pic=>{ picks.favorite=pic; }),
      pickPhoto(s,s.postcards,picks,previous?.postcard).then(pic=>{ picks.postcard=pic; })
    ]);
  }
  function prepare(s) {
    s.photos=new Map();
    const featured=new Set([s.oldest,s.latest,s.landscape,s.heritage].filter(Boolean));
    const queue=[...new Set([...featured,...sample(s.images,9)])];
    async function worker() {
      while (queue.length && (s===current || s.exporting)) {
        const path=queue.shift();
        s.photos.set(path,await loadPhoto(path,featured.has(path)?720:320).catch(()=>null));
      }
    }
    s.mapReady=prepareMap(s).catch(()=>{});
    s.baseReady=Promise.all([worker(),worker(),s.mapReady]);
    // 只在进入第二页后解码滚动条的其余小图，目录和导出不需要等待它们。
    s.loadStrips=()=>s.stripsReady ??= s.baseReady.then(async()=>{
      queue.push(...s.images.filter(path=>!s.photos.has(path)));
      await Promise.all([worker(),worker()]);
    });
  }
  async function startStrips(s,canvas) {
    await s.loadStrips();
    if (!canvas.isConnected || current!==s || reduced() || sharing()) return;
    const available=s.images.filter(path=>s.photos.get(path));
    if (available.length<4) {
      // 补载时若部分文件失效，仍把剩余能解码的日戳画到静态页。
      const c=canvas.getContext('2d');
      c.clearRect(0,0,600,500);
      draw(c,s,1,1);
      return;
    }
    const stage=canvas.closest('.story-stage');
    const strips=document.createElement('div');
    strips.className='story-strips';
    strips.setAttribute('role','img');
    strips.setAttribute('aria-label',available.length+' 张日戳图片');
    const rows=available.length>=9?3:available.length>=6?2:1;
    for (let row=0;row<rows;row++) {
      const photos=available.filter((_,k)=>k%rows===row);
      const belt=document.createElement('div');
      belt.className='story-belt';
      belt.style.setProperty('--strip-width',photos.length*100/Math.min(photos.length,rows===3?3.65:3)+'%');
      belt.style.setProperty('--strip-duration',photos.length*[4.6,5.3,4.1][row]+'s');
      // 两份完全相同的相纸带首尾相接，滑动交给 CSS，离开篇章时随 DOM 移除。
      for (let copy=0;copy<2;copy++) {
        const run=document.createElement('div');
        run.className='story-run';
        for (const path of photos) {
          const img=s.photos.get(path);
          const card=document.createElement('canvas');
          card.width=card.height=288;
          const size=266/Math.max(img.width,img.height);
          const w=img.width*size, h=img.height*size;
          card.getContext('2d').drawImage(img,(288-w)/2,(288-h)/2,w,h);
          run.append(card);
        }
        belt.append(run);
      }
      strips.append(belt);
    }
    canvas.replaceWith(strips);
    stage.querySelector('article').insertAdjacentHTML('beforeend',
      '<button type="button" class="btn-secondary" data-roll>暂停滚动</button>');
  }

  function draw(c,s,i,t,share=false,selected=null) {
    const [paper,ink]=palettes[i];
    const cream='#fff3db', red='#a03929', green='#164f45';
    const ease=1-(1-t)**3;
    function polygon(color,...pts) {
      c.fillStyle=color;
      c.beginPath();
      pts.forEach(([x,y])=>c.lineTo(x,y));
      c.closePath(); c.fill();
    }
    function ring(x,y,r,color,w=2) {
      c.strokeStyle=color; c.lineWidth=w;
      c.beginPath(); c.arc(x,y,r,0,Math.PI*2); c.stroke();
    }
    function seal(x,y,r,text) {
      if (r<=0) return;
      c.save(); c.translate(x,y); c.rotate(-.22);
      ring(0,0,r,red,4); ring(0,0,Math.max(0,r-7),red);
      c.fillStyle=red;
      for (const a of [-1,1]) c.fillRect(-r*.88,a*r*.35,r*1.76,2);
      label(c,'POSTMARK',0,-r*.58,r*.22,red);
      label(c,text,0,0,r*.31,red,r*1.7);
      label(c,'★',0,r*.59,r*.3,red);
      c.restore();
    }
    function imageInBox(img,x,y,w,h) {
      const z=Math.min(w/img.width,h/img.height);
      c.drawImage(img,x-img.width*z/2,y-img.height*z/2,img.width*z,img.height*z);
    }
    function photo(image,x,y,w,angle,text) {
      c.save(); c.translate(x,y); c.rotate(angle);
      c.shadowColor='#150f0840'; c.shadowBlur=12; c.shadowOffsetY=6;
      c.fillStyle=cream; c.fillRect(-w/2,-w/2,w,w);
      c.shadowColor='transparent';
      if (!share && image) imageInBox(image,0,0,w-20,w-20);
      else seal(0,0,w*.39,text || s.year || '收藏纪念');
      c.restore();
    }
    // 与封面呼应的山水票。缺图和分享版都用插画。
    function landscape(x,y,size) {
      c.save(); c.translate(x,y); c.scale(size/216,size/216);
      c.fillStyle='#e3b36f'; c.fillRect(0,0,216,216);
      c.fillStyle='#bc492d'; c.beginPath(); c.arc(144,75,44,0,Math.PI*2); c.fill();
      polygon('#f9deab',[0,108],[60,55],[105,94],[119,84],[159,123],[216,79],[216,216],[0,216]);
      polygon('#708c76',[0,90],[77,143],[128,105],[159,136],[216,108],[216,216],[0,216]);
      polygon('#28594c',[0,112],[89,169],[127,149],[177,170],[216,141],[216,216],[0,216]);
      polygon('#123e37',[0,149],[104,190],[216,166],[216,216],[0,216]);
      c.fillStyle='#f6daa0'; c.beginPath(); c.moveTo(43,216);
      c.bezierCurveTo(222,181,11,180,133,154);
      c.bezierCurveTo(55,177,233,180,97,216); c.fill();
      c.strokeStyle=green; c.lineWidth=2; c.beginPath();
      for (const [a,b] of [[22,28],[49,43]]) {
        c.moveTo(a,b); c.quadraticCurveTo(a+7,b-2,a+12,b+5); c.quadraticCurveTo(a+16,b-2,a+25,b-2);
      }
      c.stroke(); c.restore();
    }
    function postcard() {
      const picture=!share && s.picks.postcard?.image;
      c.save();
      c.translate(300,250+100*(1-ease));
      c.rotate((1-ease)*.2-.045);
      c.translate(-300,-250);
      c.shadowColor='#38220d45'; c.shadowOffsetY=10; c.shadowBlur=24;
      c.fillStyle='#fff8e7'; c.fillRect(29,65,542,370);
      c.shadowColor='transparent';
      c.save();
      c.beginPath(); c.rect(33,69,534,362); c.clip();
      for (let j=-12;j<20;j++) {
        const x=j*36;
        polygon(j%2?green:red,[x,69],[x+17,69],[x+379,431],[x+362,431]);
      }
      c.restore();
      c.fillStyle='#fff8e7'; c.fillRect(41,77,518,346);
      c.strokeStyle='#b8a783'; c.lineWidth=1;
      c.beginPath(); c.moveTo(295,99); c.lineTo(295,398); c.stroke();
      label(c,'P O S T M A R K',168,114,16,green);
      if(picture) {
        c.fillStyle='#f0e5ce'; c.fillRect(60,137,216,216);
        imageInBox(picture,168,245,204,204);
      } else landscape(60,137,216);
      label(c,s.range || s.scope,168,381,15,green,213);
      label(c,'明 信 片',357,126,20,green);
      label(c,'POST CARD',357,151,13,green);
      c.strokeStyle=green; c.lineWidth=2; c.setLineDash([3,3]);
      c.strokeRect(478,101,58,76); c.setLineDash([]);
      landscape(483,106,48);
      label(c,s.year || '珍藏',507,164,11,green);
      for (let y=254;y<=354;y+=50) {
        c.fillStyle='#cbbd9f'; c.fillRect(319,y,215,1);
      }
      label(c,s.title,426,228,25,green,212);
      label(c,s.total,426,282,21,red,209);
      label(c,s.scope,426,333,18,green);
      label(c,'下一站，见字如面。',426,385,16,green);
      c.globalAlpha=Math.max(0,Math.min(1,(t-.65)/.22));
      seal(457,153,42+(1-t)*36,s.year || '纪念');
      c.restore();
    }
    c.save();
    if (i===s.parts.length-1) {
      postcard();
    } else if (i===0) {
      c.translate(300,265+(1-ease)*240); c.rotate(-.095*ease);
      c.fillStyle='#c99760'; c.fillRect(-220,-108,440,255);
      polygon('#d4aa74',[-220,-108],[0,-108-122*ease],[220,-108]);
      c.fillStyle=cream; c.fillRect(-189,-90-100*ease,378,223);
      label(c,'P O S T M A R K',0,-48-90*ease,27,green);
      label(c,s.scope,0,-6-90*ease,20,red);
      polygon('#deb582',[-220,-108],[0,25],[220,-108],[220,147],[-220,147]);
      polygon('#eac99b',[-220,147],[0,-8],[220,147]);
      c.fillStyle=red;
      for(let j=-210;j<220;j+=30) c.fillRect(j,131,16,7);
      c.globalAlpha=Math.min(1,Math.max(0,t*4-3));
      seal(108,30,66+(1-t)*100,s.year || '珍藏');
    } else if (i===1 || i===4 || i===6) {
      const list=i===1 && !share?sample(s.images.filter(path=>s.photos.get(path)),9):[];
      if (i===6) {
        c.fillStyle='#1e1917'; c.fillRect(50,23,500,454);
        c.fillStyle=paper;
        for(let k=0;k<16;k++) for(const y of [34,448]) c.fillRect(64+k*30,y,17,16);
      }
      if (i===6 && s.first && s.first!==s.last) {
        photo(s.photos.get(s.oldest),181,216,220,-.04,s.first);
        photo(s.photos.get(s.latest),419,216+(1-ease)*350,220,.04,s.last);
        label(c,s.first,181,368,21,ink);
        label(c,s.last,419,368,21,ink);
        label(c,'→',300,368,22,ink);
      } else if (i===1 && !list.length) {
        label(c,share?'分享版已隐藏照片':s.images.length?'暂未加载到日戳图片':'暂无日戳图片',300,250,22,ink);
      } else if (i===1 && list.length>1) {
        // 略微错开的相纸，最终位置留在画幅内。
        const cols=list.length<=4?2:3;
        const w=list.length<=2?240:list.length<=4?198:list.length>6?136:171;
        const rows=Math.ceil(list.length/cols);
        list.forEach((path,k)=>{
          const row=Math.floor(k/cols), inRow=Math.min(cols,list.length-row*cols);
          const x=300+(k%cols-(inRow-1)/2)*(w+12), y=250+(row-(rows-1)/2)*(w+12);
          const fall=1-Math.min(1,Math.max(0,t*2-k*.12));
          photo(s.photos.get(path),x,y-600*fall**3,w,(k%2?1:-1)*(.048+fall*.4));
        });
      } else {
        const image=i===4?s.picks.favorite?.image:s.photos.get(i===6?s.oldest:list[0]);
        photo(image,300,250-600*(1-ease),i===6?350:340,-.08-(1-ease),i===6?s.first:'');
      }
      if (i===4 && t>.45) {
        // 固定印章几何尺寸，整枚缩放，避免动画开头内圈半径为负导致画布中断。
        const drop=Math.min(1,(t-.45)/.35);
        const scale=1+.55*(1-drop)**2;
        c.save(); c.translate(452,375); c.scale(scale,scale); c.globalAlpha=drop;
        seal(0,0,78,s.year || '偏爱');
        c.restore();
      }
    } else if (i===2) {
      drawAtlas(c,s,t,ink);
    } else if (i===3) {
      c.translate(300,250);
      for (const r of [100,121,130]) ring(0,0,r,ink,1);
      c.fillStyle=ink;
      for(let j=0;j<72;j++) { c.rotate(Math.PI/36); c.fillRect(-1,-121,2,j%6?6:17); }
      [[0,-179],[216,0],[0,179],[-216,0]].forEach(([x,y],k)=>{
        const w=k%2?147:408;
        const lines=wrap(c,(!share && s.extremes[k]) || '北东南西'[k],19,w,3);
        lines.forEach((line,j)=>label(c,line,x,y+24*(j-(lines.length-1)/2),19,ink,w));
      });
      c.rotate((1-ease)*6);
      for(let j=0;j<4;j++) {
        c.rotate(Math.PI/2);
        polygon(j===3?'#ec7352':ink,[0,-98],[25,0],[0,0]);
        polygon('#8d8c79',[0,-98],[-25,0],[0,0]);
      }
    } else if (i===5) {
      drawCalendar(c,s,t,ink,selected);
    } else if (i===7) {
      const lines=s.year?s.fresh.map((n,k)=>['省级地区','地市 / 直辖市区县','区县','网点'][k]+'   + '+n):
        s.marks.map(n=>{
          const {date,r}=s.milestones[n-1];
          return date+'   第 '+n+' 站'+(share?'':'   '+r.postOffice);
        });
      if (!lines.length) lines.push('等待第一站');
      c.fillStyle=ink; c.fillRect(68,70,2,(60+(lines.length-1)*100)*ease);
      lines.forEach((str,k)=>{
        const y=98+k*100;
        c.globalAlpha=Math.min(1,Math.max(0,t*4-k));
        ring(69,y,11,ink,4);
        const text=wrap(c,str,23,445,2);
        text.forEach((line,j)=>label(c,line,323,y+30*(j-(text.length-1)/2),23,ink,445));
      });
    } else if (i===8) {
      // 邮资机打印条，依次印出记录最多的四种型号。
      c.translate(0,(ease-1)*390);
      c.fillStyle=cream; c.fillRect(48,53,504,394);
      c.strokeStyle=ink; c.lineWidth=3; c.strokeRect(65,70,470,360);
      c.setLineDash([5,5]); c.strokeRect(74,79,452,342); c.setLineDash([]);
      label(c,'POSTAGE PAID   /   '+(s.year || 'POSTMARK'),300,119,23,ink);
      const max=s.leadingModels[0]?.[1];
      if (!max) seal(300,265,95,'邮资机戳');
      s.leadingModels.forEach(([model,n],k)=>{
        const y=181+k*62, progress=Math.max(0,Math.min(1,t*2-k*.3));
        label(c,model,175,y,21,ink,157);
        c.fillStyle=ink; c.fillRect(265,y-9,166*n/max*progress,18);
        label(c,n+' 条',472,y,17,ink,72);
      });
    } else if (i===9) {
      // 两枚纪念票，一枚山水，一枚楼阁。
      [s.scenic,s.culture].forEach((n,k)=>{
        c.save(); c.translate(165+k*266,250+(1-ease)*(k?440:-440)); c.rotate(k ? .08 : -.08);
        c.fillStyle=cream; c.fillRect(-128,-166,256,332);
        c.fillStyle=paper;
        for(let j=-150;j<=150;j+=20) for(const x of [-128,128]) {
          c.beginPath(); c.arc(x,j,5,0,Math.PI*2); c.fill();
        }
        const image=!share && s.photos.get(k?s.heritage:s.landscape);
        if (image) {
          c.fillStyle='#f0e5ce'; c.fillRect(-108,-146,216,216);
          imageInBox(image,0,-38,210,210);
        } else if (k) {
          c.fillStyle='#ead3b9'; c.fillRect(-108,-146,216,216);
          c.fillStyle=red; c.beginPath(); c.arc(54,-94,26,0,Math.PI*2); c.fill();
          for(let j=0;j<3;j++) {
            const w=53+j*17, y=-93+j*53;
            c.fillStyle=red; c.fillRect(-w*.63,y+16,w*1.26,41);
            polygon(ink,[-w,y+19],[0,y-9],[w,y+19],[w*.8,y+27],[-w*.8,y+27]);
          }
        } else landscape(-108,-146,216);
        label(c,(k?'文化':'风景')+' · '+fmt(n)+' 条',0,112,24,ink,206);
        c.restore();
      });
    } else if (i===10) {
      c.translate(300,250); c.rotate((1-ease)*.6-.07);
      c.scale(.6+.4*ease,.6+.4*ease);
      c.fillStyle=cream; c.fillRect(-166,-214,332,428);
      c.fillStyle=paper;
      for(let j=-156;j<=156;j+=24) for(const y of [-214,214]) {
        c.beginPath(); c.arc(j,y,6,0,7); c.fill();
      }
      for(let j=-204;j<=204;j+=24) for(const x of [-166,166]) {
        c.beginPath(); c.arc(x,j,6,0,7); c.fill();
      }
      const id=s.design;
      c.fillStyle='hsl('+(id*33)+' 42% 24%)'; c.fillRect(-145,-191,290,382);
      label(c,'POSTMARK   ·   '+(s.year || 'LIFE'),0,-155,17,ink);
      const petals=14+id;
      for(let k=0;k<petals;k++) {
        c.save(); c.translate(0,-23); c.rotate(k*Math.PI*2/petals+Math.PI*(1-ease));
        ring(0,43,48+id*2,ink,1); c.restore();
      }
      // 烫金扫光在动效结束时离开票面。
      const x=-245+490*ease;
      const shine=c.createLinearGradient(x-90,-30,x+90,30);
      shine.addColorStop(0,'#fff7cc00'); shine.addColorStop(.5,'#fff7cc55'); shine.addColorStop(1,'#fff7cc00');
      c.fillStyle=shine; c.fillRect(-145,-191,290,382);
      label(c,s.title,0,124,32,ink);
      label(c,'✦   收 藏 纪 念   ✦',0,163,14,ink);
    }
    c.restore();
  }

  let current, page=0, frame=0, busy=false, bound=false;
  let playing=false, fallbackAnchor=null;
  const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
  const sharing=()=>$('ach-year-share').checked;
  // 预览和导出都在这里筛选文案。网点名藏在偏爱页，四极与里程碑在 draw 中单独处理。
  function captions(s,index,share) {
    return s.parts[index].slice(2).filter((line,k)=>line && !(share && index===4 && k===2));
  }
  function cover() {
    const body=$('ach-year-body');
    body.style.setProperty('--story-paper','#113e36');
    body.style.setProperty('--story-ink','#f6deb1');
    body.innerHTML=`
      <div class="story-cover">
        <div class="story-invite">
          <small>POSTMARK　 /　 收藏总结</small>
          <h2>邮路漫漫</h2>
          <p></p>
          <div class="story-actions">
            <button type="button" class="btn-primary" data-start>开始回顾 →</button>
            <button type="button" class="btn-secondary" data-save="card">保存明信片</button>
          </div>
          <span>滚轮、方向键或左右滑动翻页　·　Esc 退出</span>
        </div>
        <svg class="story-print" viewBox="0 0 480 460" aria-hidden="true">
          <g transform="rotate(8 240 230)">
            <rect x="87" y="39" width="306" height="382" fill="#faebc9"/>
            <rect x="87" y="39" width="306" height="382" fill="none" stroke="#113e36"
              stroke-width="11" stroke-linecap="round" stroke-dasharray=".2 17"/>
            <path fill="#dba75f" d="M108 61H372V335H108Z"/>
            <circle cx="280" cy="156" r="57" fill="#bb492c"/>
            <path fill="#f9deab" d="M108 188L165 126 207 169 230 152 297 210 372 125V335H108Z"/>
            <path fill="#708c76" d="M108 161L195 227 270 189 301 205 372 177V335H108Z"/>
            <path fill="#28594c" d="M108 192L219 249 265 236 311 260 372 208V335H108Z"/>
            <path fill="#123e37" d="M108 230L239 291 372 249V335H108Z"/>
            <path fill="#f6daa0" d="M172 335Q323 291 231 279T252 245Q160 266 238 273T297 302L245 335Z"/>
            <g fill="none" stroke="#123e37" stroke-width="2.5">
              <path d="M144 96q10 -4 17 5q3 -9 15 -10M175 116q8 -3 15 3q5 -9 15 -9"/>
              <path d="M107 350H373"/>
            </g>
            <text x="108" y="382" fill="#143e35" font-family="Georgia,serif" font-weight="bold" font-size="20" letter-spacing="3">POSTMARK</text>
            <text x="372" y="383" text-anchor="end" fill="#143e35" font-size="17">山河纪念</text>
          </g>
          <g class="story-imprint" fill="none" stroke="#ae3825">
            <circle cx="129" cy="304" r="79" stroke-width="5"/>
            <circle cx="129" cy="304" r="71" stroke-width="2"/>
            <path d="M59 284H199M59 324H199" stroke-width="3"/>
            <text x="129" y="272" stroke="none" fill="#ae3825" font-size="18" text-anchor="middle">★</text>
            <text x="129" y="313" stroke="none" fill="#ae3825" font-size="23" font-weight="bold" text-anchor="middle"></text>
            <text x="129" y="350" stroke="none" fill="#ae3825" font-size="13" text-anchor="middle" letter-spacing="3">POST</text>
          </g>
        </svg>
      </div>`;
    body.querySelector('.story-imprint text:nth-of-type(2)').textContent=current.year || '珍 藏';
    body.querySelector('p').textContent=current.scope+'　·　共 '+current.parts.length+' 章';
    body.querySelectorAll('button').forEach(b=>{ b.disabled=busy; });
  }
  async function begin() {
    if (!current || playing || busy) return;
    choosePhotos(current);
    const body=$('ach-year-body');
    playing=true;
    body.classList.add('story-playing');
    paint(0);
    body.focus({preventScroll:true});
    try {
      await body.requestFullscreen();
      if (!playing && document.fullscreenElement===body) await document.exitFullscreen();
    } catch {
      // 桌面 WebView 禁用原生全屏时覆盖整个应用窗口。
      if (!playing) return;
      fallbackAnchor=document.createComment('收藏总结');
      body.before(fallbackAnchor);
      document.body.append(body);
      body.focus({preventScroll:true});
    }
  }
  function finish() {
    if (!playing) return;
    playing=false;
    cancelAnimationFrame(frame);
    const body=$('ach-year-body');
    body.classList.remove('story-playing');
    if (fallbackAnchor) {
      fallbackAnchor.replaceWith(body);
      fallbackAnchor=null;
    }
    if (current) {
      cover();
      body.querySelector('[data-start]').focus({preventScroll:true});
    }
    if (document.fullscreenElement===body) return document.exitFullscreen().catch(()=>{});
  }
  // 目录按需绘制静态缩略图，不启动额外的动画循环。
  function showChapters() {
    const s=current, body=$('ach-year-body');
    const toggle=body.querySelector('[data-chapters]');
    const open=body.querySelector('.story-index');
    toggle.setAttribute('aria-expanded',String(!open));
    toggle.textContent=open?'篇章目录':'返回本章';
    body.querySelector('.story-stage').hidden=!open;
    body.querySelector('nav').hidden=!open;
    body.scrollTop=0;
    if (open) {
      open.remove();
      toggle.focus({preventScroll:true});
      return;
    }
    const list=document.createElement('div');
    list.className='story-index';
    list.setAttribute('role','group');
    list.setAttribute('aria-label','篇章目录');
    const share=sharing();
    s.parts.forEach(([chapter],i)=>{
      const b=document.createElement('button');
      b.type='button';
      b.dataset.slide=i;
      if (i===page) b.setAttribute('aria-current','step');
      const thumb=document.createElement('canvas');
      thumb.width=300; thumb.height=250;
      thumb.setAttribute('aria-hidden','true');
      thumb.style.backgroundColor=palettes[i][0];
      const c=thumb.getContext('2d');
      c.scale(.5,.5);
      function render() {
        c.clearRect(0,0,600,500);
        draw(c,s,i,1,share);
      }
      render();
      s.ready.then(()=>{ if (thumb.isConnected) render(); });
      const name=document.createElement('span');
      name.textContent=folio(i+1)+'　'+chapter;
      b.append(thumb,name);
      list.append(b);
    });
    body.append(list);
    list.children[page].focus();
  }
  function paint(index,instant=false) {
    const s=current;
    if (!playing || !s || index<0 || index>=s.parts.length) return;
    page=index;
    cancelAnimationFrame(frame);
    const body=$('ach-year-body');
    const [chapter,headline]=s.parts[index];
    const share=sharing(), lines=captions(s,index,share);
    const [bg,ink]=palettes[index];
    body.style.setProperty('--story-paper',bg);
    body.style.setProperty('--story-ink',ink);
    body.innerHTML=`
      <div class="story-status">
        <b>POSTMARK</b>
        <span aria-live="polite"></span>
        <div>
          <button type="button" data-chapters aria-expanded="false">篇章目录</button>
          <button type="button" data-end>退出回顾 ×</button>
        </div>
      </div>
      <div class="story-stage" data-layout="${layouts[index]}">
        <article><small></small><h2></h2></article>
        <canvas width="1200" height="1000" aria-hidden="true"></canvas>
      </div>
      <nav aria-label="收藏总结翻页">
        <button type="button" data-step="-1">← 上一页</button>
        <div class="story-route"></div>
        <button type="button" data-step="1"></button>
      </nav>`;
    body.querySelector('.story-status span').textContent=s.scope+(share?' · 分享版':'')+'　 /　'+folio(page+1)+' — '+folio(s.parts.length);
    body.scrollTop=0;
    const article=body.querySelector('article');
    if (page===3 && !share) {
      const compass=body.querySelector('canvas');
      compass.removeAttribute('aria-hidden');
      compass.setAttribute('role','img');
      compass.setAttribute('aria-label',s.extremes.filter(Boolean).join('，') || '指南针');
    }
    article.querySelector('small').textContent=folio(page+1)+'　'+chapter;
    const h=article.querySelector('h2');
    const num=metric(headline);
    let counter;
    if (num) {
      h.className='story-metric';
      h.setAttribute('aria-label',headline);
      counter=document.createElement('strong');
      counter.textContent=num[1];
      counter.style.setProperty('--digits',num[1].length);
      const unit=document.createElement('span');
      unit.textContent=num[2];
      if (headline.startsWith('约 ')) h.append('约 ');
      h.append(counter,unit);
    } else {
      h.textContent=headline;
      if(headline.length>8) h.className='story-long';
    }
    for (const line of lines) {
      const p=document.createElement('p');
      p.textContent=line;
      if (index===4 && line===s.parts[index][4]) p.className='story-favorite';
      article.append(p);
    }
    const last=page===s.parts.length-1;
    if (last) {
      article.insertAdjacentHTML('beforeend',`
        <div class="story-actions">
          <button type="button" class="btn-primary" data-save="all">导出完整长图</button>
          <button type="button" class="btn-secondary" data-save="card">保存明信片</button>
        </div>
        <label class="story-export-note"><input type="checkbox" data-share>
          分享版（隐藏网点名和照片）</label>
        <p class="story-export-note">导出时退出全屏</p>`);
      article.querySelector('[data-share]').checked=share;
    }
    const route=body.querySelector('.story-route');
    s.parts.forEach(([name],k)=>{
      const dot=document.createElement('button');
      dot.type='button'; dot.dataset.slide=k;
      dot.dataset.caption=folio(k+1)+' · '+name;
      dot.setAttribute('aria-label',name);
      if (k===page) dot.setAttribute('aria-current','step');
      route.append(dot);
    });
    body.querySelector('[data-step="-1"]').disabled=!page;
    body.querySelector('[data-step="1"]').textContent=last?'结束回顾 ✓':'下一页 →';
    const c=body.querySelector('canvas').getContext('2d');
    c.scale(2,2);
    if (index===1 && !share && !reduced() && s.images.length>=4) startStrips(s,c.canvas);
    const start=performance.now(), target=num && Number(num[1].replaceAll(',',''));
    let duration=1200, animationStart=start, mapButton=null;
    let selected=null;
    if (index===5 && s.grid.length) {
      const cells=s.grid.flat();
      const point=e=>{
        // object-fit:contain 会在矮窗口里留边，命中区域用实际图像尺寸换算。
        const rect=c.canvas.getBoundingClientRect();
        const scale=Math.min(rect.width/600,rect.height/500);
        const x=(e.clientX-rect.left-rect.width/2)/scale+300;
        const y=(e.clientY-rect.top-rect.height/2)/scale+250;
        const cell=cells.find(d=>Math.abs(d.x+6.5-x)<8 && Math.abs(d.y+6.5-y)<8);
        if (cell===selected || (!cell && !selected)) return;
        selected=cell;
        cancelAnimationFrame(frame);
        tick(start+1200);
      };
      c.canvas.addEventListener('pointermove',point);
      c.canvas.addEventListener('pointerdown',point);
      c.canvas.addEventListener('pointerleave',e=>{
        if (e.pointerType==='touch' || !selected) return;
        selected=null;
        cancelAnimationFrame(frame);
        tick(start+1200);
      });
    }
    if (instant) body.querySelector('.story-stage').classList.add('story-still');
    function tick(now) {
      if (!playing || s!==current || page!==index || !article.isConnected) return;
      const t=instant || reduced()?1:clamp01((now-animationStart)/duration);
      // 照片带就绪后替换静态画布，左侧计数仍要运行到终值。
      if (c.canvas.isConnected) {
        c.clearRect(0,0,600,500);
        draw(c,s,index,t,share,selected);
      }
      if(counter) {
        const progress=t===1?1:clamp01((now-start)/1200);
        counter.textContent=fmt(Math.round(target*(1-(1-progress)**3)));
      }
      if(t<1) frame=requestAnimationFrame(tick);
      else if(mapButton) {
        mapButton.textContent='重新点亮';
        mapButton.dataset.finished='true';
      }
    }
    frame=requestAnimationFrame(tick);
    if (index===2) {
      s.mapReady.then(()=>{
        if (!article.isConnected || current!==s) return;
        cancelAnimationFrame(frame);
        if (!s.map || !s.datedCount || reduced() || instant) {
          tick(start+1200);
          return;
        }
        duration=Math.min(6000,1100+s.datedCount*48);
        mapButton=document.createElement('button');
        mapButton.type='button';
        mapButton.className='btn-secondary story-lighting';
        article.append(mapButton);
        function lightUp() {
          animationStart=performance.now();
          mapButton.textContent='显示全部';
          mapButton.dataset.finished='false';
          frame=requestAnimationFrame(tick);
        }
        mapButton.addEventListener('click',e=>{
          e.stopPropagation();
          cancelAnimationFrame(frame);
          if (mapButton.dataset.finished==='true') lightUp();
          else tick(animationStart+duration);
        });
        lightUp();
      });
      return;
    }
    s.ready.then(()=>{
      if (instant || performance.now()-start>=1200 || reduced()) tick(start+1200);
    });
  }
  function bind() {
    if(bound) return;
    bound=true;
    const body=$('ach-year-body');
    let until=0, start;
    const inIndex=()=>body.querySelector('.story-index');
    body.addEventListener('change',e=>{
      if (!e.target.matches('[data-share]')) return;
      $('ach-year-share').checked=e.target.checked;
      paint(page,true);
      body.querySelector('[data-share]').focus({preventScroll:true});
    });
    document.addEventListener('fullscreenchange',()=>{
      if (playing && !fallbackAnchor && document.fullscreenElement!==body) finish();
    });
    document.addEventListener('keydown',e=>{
      if (!playing || e.key!=='Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      finish();
    },true);
    body.addEventListener('click',e=>{
      const b=e.target.closest('button');
      if(!b) return;
      if(b.hasAttribute('data-start')) return begin();
      if(b.hasAttribute('data-end')) return finish();
      if(b.hasAttribute('data-chapters')) return showChapters();
      if(b.hasAttribute('data-roll')) {
        const paused=body.querySelector('.story-strips').classList.toggle('is-paused');
        b.textContent=paused?'继续滚动':'暂停滚动';
        return;
      }
      if(b.dataset.save) return save(b.dataset.save==='card');
      if(b.dataset.slide!=null) paint(+b.dataset.slide);
      else if (page+Number(b.dataset.step)===current.parts.length) return finish();
      else paint(page+Number(b.dataset.step));
      body.focus({preventScroll:true});
    });
    body.addEventListener('wheel',e=>{
      if(!playing || inIndex() || e.ctrlKey || !e.deltaY || body.scrollHeight>body.clientHeight+1) return;
      e.preventDefault();
      if(performance.now()<until || Math.abs(e.deltaY)<3) return;
      until=performance.now()+680;
      paint(page+Math.sign(e.deltaY));
    },{passive:false});
    body.addEventListener('touchstart',e=>{ start=playing && !inIndex() && e.touches.length===1 ? e.touches[0] : null; },{passive:true});
    body.addEventListener('touchend',e=>{
      if(!start) return;
      const end=e.changedTouches[0], dx=start.clientX-end.clientX, dy=start.clientY-end.clientY;
      if(Math.abs(dx)>45 && Math.abs(dx)>Math.abs(dy)) paint(page+Math.sign(dx));
      start=null;
    });
    document.addEventListener('keydown',e=>{
      if(!playing || busy || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey ||
        e.target.closest('input:not([data-share]),select,textarea,[contenteditable],.modal-overlay,[role="dialog"]')) return;
      if(e.key==='Home' || e.key==='End') {
        e.preventDefault();
        paint(e.key==='Home'?0:current.parts.length-1);
        body.focus({preventScroll:true});
        return;
      }
      const step={ArrowRight:1,ArrowDown:1,PageDown:1,ArrowLeft:-1,ArrowUp:-1,PageUp:-1}[e.key];
      const list=inIndex();
      if (list) {
        if (step && list.contains(e.target)) {
          e.preventDefault();
          const columns=getComputedStyle(list).gridTemplateColumns.split(' ').length;
          const offset=step*(e.key==='ArrowDown' || e.key==='ArrowUp'?columns:1);
          list.children[Number(e.target.dataset.slide)+offset]?.focus();
        }
        return;
      }
      if(step) {
        e.preventDefault();
        if (page+step===current.parts.length && !e.repeat) finish();
        else { paint(page+step); body.focus({preventScroll:true}); }
      }
    });
  }

  function show(profile,year) {
    bind();
    const data=snapshot(profile);
    const select=$('ach-year'), body=$('ach-year-body');
    if(year) data.years.add(year);
    select.replaceChildren(new Option('收藏生涯',''));
    [...data.years].sort().reverse().forEach(y=>select.add(new Option(y+' 年度回顾',y)));
    select.value=year;
    const missing=data.records.filter(o=>!o.date).length;
    $('ach-year-note').textContent='新增按最早盖销日期，足迹按全部盖销日期，机戳按打印日期。'+(missing?missing+' 把日戳缺有效日期，仅计入生涯。':'');
    const s=summarize(data,year);
    const resume=playing && current?.year===year && !s.empty;
    const previous=resume?current.picks:null;
    if (!resume) hide();
    $('ach-year-poster').disabled=s.empty || busy;
    if (s.empty) {
      body.textContent=year?'这一年暂无记录，可切换到收藏生涯。':'录入第一枚邮戳后，在这里打开你的收藏总结。';
      return;
    }
    body.tabIndex=0;
    current=s;
    prepare(s);
    if (resume) {
      choosePhotos(s,previous);
      paint(page);
    } else cover();
  }
  function hide() {
    cancelAnimationFrame(frame);
    current=null;
    finish();
    $('ach-year-body').replaceChildren();
  }
  async function save(card) {
    const s=current;
    if (!s || busy) return;
    if (!s.picks) choosePhotos(s);
    busy=true;
    s.exporting=true;
    const btn=$('ach-year-poster'), share=sharing();
    btn.disabled=true; btn.textContent='生成中…';
    const out=document.createElement('canvas');
    try {
      await finish();
      await s.ready;
      out.width=1080; out.height=card?1080:s.parts.length*1000;
      const c=out.getContext('2d');
      for(let i=card?s.parts.length-1:0;i<s.parts.length;i++) {
        const [bg,ink]=palettes[i];
        const [name,heading]=s.parts[i];
        c.save(); c.translate(0,card?0:i*1000);
        c.fillStyle=bg; c.fillRect(0,0,1080,card?1080:1000);
        // 用同一套章节编号和数字层级重排竖版，避免窄屏把单位和数字挤在一起。
        c.strokeStyle=ink;
        c.globalAlpha=.36;
        c.strokeRect(24,24,1032,card?1032:952);
        c.fillStyle=ink;
        c.fillRect(62,99,956,1);
        c.globalAlpha=1;
        label(c,'P O S T M A R K',183,65,23,ink,240);
        label(c,s.scope,540,65,24,ink,360);
        label(c,card?'纪念明信片':folio(i+1)+'   /   '+name,891,65,24,ink,252);
        const num=metric(heading);
        if (num) {
          const value=(heading.startsWith('约 ')?'约 ':'')+num[1];
          c.font='600 106px Georgia, SimSun, serif';
          const digits=Math.min(530,c.measureText(value).width);
          c.font='600 42px Georgia, SimSun, serif';
          const unit=Math.min(377,c.measureText(num[2]).width);
          label(c,value,528-unit/2,182,106,ink,digits);
          label(c,num[2],552+digits/2,200,42,ink,unit);
        } else label(c,heading,540,179,78,ink,946);
        const scale=card?1.43:i===s.parts.length-1?1.21:1;
        c.save(); c.translate(540-300*scale,(card?535:495)-250*scale); c.scale(scale,scale);
        draw(c,s,i,1,share); c.restore();
        const visible=captions(s,i,share).flatMap((line,j)=>{
          const size=j===0?36:31;
          return wrap(c,line,size,930,2).map(text=>({text,size}));
        });
        const gap=Math.min(59,194/Math.max(1,visible.length));
        visible.forEach(({text,size},j)=>{
          const y=(card?950:855)+(j-(visible.length-1)/2)*gap;
          label(c,text,540,y,size,ink,930);
        });
        c.restore();
      }
      const blob=await new Promise(resolve=>out.toBlob(resolve,'image/png'));
      if(!blob) throw new Error('PNG 编码失败');
      await ExportUtils.downloadBlob(blob,s.scope+(card?'-纪念明信片':'-邮路漫漫')+(share?'-分享版':'')+'.png');
    } catch(e) {
      await Dialog.alert('收藏总结导出失败，'+e.message);
    } finally {
      out.width=0; busy=false; s.exporting=false;
      btn.disabled=!current; btn.textContent='导出完整长图';
      $('ach-year-body').querySelectorAll('.story-actions button').forEach(b=>{ b.disabled=false; });
    }
  }
  return {show,hide,save};
})();

