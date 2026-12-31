// 收藏总结只读取收藏快照。年度口径与徽章解锁逻辑相互独立。
const CollectionStory = (() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const fmt = n => n.toLocaleString('zh-CN');
  const day = value => {
    const d = Profile.parseCancelDate(value);
    return d && new Date(Date.UTC(d.y, d.m - 1, d.d)).getUTCDate() === d.d ? d.dateKey : '';
  };
  const span = (a, b) => (Date.parse(b) - Date.parse(a)) / 86400000;
  const top = map => [...map].sort((a,b) => b[1] - a[1])[0] || ['', 0];
  const add = (map, k, n = 1) => { if (k) map.set(k, (map.get(k) || 0) + n); };
  const paths = r => Array.isArray(r?.photos) ? r.photos.filter(Boolean) : [];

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
        const date = day(r[field]);
        if (date) years.add(date.slice(0,4));
        return { r, date };
      });
    }
    const records = dated(profile.records, 'cancelDate');
    const meters = dated(profile.meters, 'printDate');
    const scenes = dated(window.ScenicStore?.getAll() || [], 'cancelDate');
    return { records, meters, scenes, years, wishes: profile.wishes };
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
    const images = new Set(), materials = new Map(), cities = new Map(), stampsByOffice = new Map();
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
    let count = 0;
    for (const {r,date} of rows) {
      const stamps = RecordStore.getStamps(r);
      count += stamps.length;
      stamps.forEach(s => add(materials,s.material));
      const k = keys(r);
      k.forEach((v,i) => { if (v) regions[i].add(v); });
      if (stamps.length) {
        add(cities,k[1],stamps.length);
        add(stampsByOffice,k[3],stamps.length);
      }
      if (date) {
        add(days,date);
        add(periods,date.slice(0,year ? 7 : 4));
        if (k[3] && !trail.has(k[3])) trail.set(k[3],{date,r});
      }
      const pos = RecordStore.getCoords(r);
      if (pos && k[3] && !points.has(k[3])) points.set(k[3],{...pos,name:r.postOffice,date});
    }
    for (const group of [rows,meters,scenes]) {
      for (const {r} of group) paths(r).forEach(path => images.add(path));
    }
    if (!year) for (const img of window.ImageLinks?.getAll() || []) {
      if (img.relPath) images.add(img.relPath);
    }
    const [provinces,citySet,counties,offices] = regions;
    const fresh = regions.map((set,i) => [...set].filter(k => !prior[i].has(k)).length);
    const dates = [...days.keys()], first = dates[0], last = dates.at(-1);
    let streak = 0, run = 0;
    dates.forEach((d,i) => {
      run = i && span(dates[i-1],d) === 1 ? run+1 : 1;
      streak = Math.max(streak,run);
    });
    const [peak,n] = top(days), [period,periodCount] = top(periods), [city,hits] = top(cities);
    const [office,officeStamps] = top(stampsByOffice), [material] = top(materials);
    const tied = [...stampsByOffice.values()].filter(n=>n===officeStamps).length;
    const officeName = office.split('\u0001').at(-1);
    const officeLine = office ? '日戳最多的网点 · '+officeName+'（'+fmt(officeStamps)+' 把）'
      +(tied>1?'，共 '+tied+' 个网点并列':'') : '';
    const coords = [...points.values()].sort((a,b)=>Number(!a.date)-Number(!b.date));
    const extremes = ['北','东','南','西'].map((label,i) => {
      const axis = i%2 ? 'longitude' : 'latitude';
      const p = coords.reduce((a,b) => !a || (b[axis]-a[axis])*(i<2?1:-1)>0 ? b : a,null);
      return p ? label+' · '+p.name : '';
    });
    const milestones = [...trail.values()];
    const marks = [...new Set([1,10,100,500,1000,5000,milestones.length])]
      .filter(i => i && i<=milestones.length).slice(-4);
    const replies = data.wishes.filter(w => w.replyDate && (!year || String(w.replyDate).startsWith(year))).length;
    const borders = [...provinces].filter(p => /新疆|西藏|黑龙江|内蒙古|云南|广西|吉林|辽宁|甘肃/.test(p)).length;
    const scores = [
      ['初心集戳人',1,'从一枚小小的印记出发。'],
      ['山河漫游者',provinces.size/5,'你把辽阔山河，收进了方寸之间。'],
      ['一城深耕者',hits >= 6 ? 3*hits/count : 0,'熟悉的街巷，还有新的印记。'],
      ['岁月收藏家',first && !year ? span(first,last)/1826 : 0,'旧日的墨迹，在今天依然清晰。'],
      ['方寸博物家',materials.size/2,'每一种材质，都有不同的笔触。'],
      ['邮路开拓者',Math.sqrt(fresh[3])/5,'下一站，还有陌生的地名。'],
      ['四季执笔人',new Set(dates.map(d=>d.slice(5,7))).size/3,'四季更迭，你用日戳写下日历。'],
      ['边疆寻迹者',borders/1.5,'沿着边境线，寻找远方的来信。'],
      ['机印鉴赏家',5*meters.length/(count+meters.length || 1),'机械的节奏，也能印出诗意。'],
      ['风景拾遗者',5*scenes.length/(count+scenes.length || 1),'每一幅小景，都是一张旅行记。'],
      ['编号研究家',rows.length>=3 ? count/rows.length : 0,'同一处地名，也有不同的编号。'],
      ['远方通信人',Math.sqrt(replies)/2,'一次回信，一次跨越山海的相遇。']
    ];
    const [title,,motto] = scores.reduce((a,b) => b[1]>a[1]?b:a);
    const scope = year ? year+' 年度回顾' : '收藏生涯';
    const range = first ? first+'  —  '+last : '暂无有效日戳盖销日期';
    const total = fmt(count)+' 把日戳';
    const coverage = provinces.size+' 省级地区 · '+citySet.size+' 地市 / 直辖市区县 · '+offices.size+' 网点';
    const distance = farthest(coords);
    const parts = [
      ['序章','邮路漫漫',scope,first ? '从第一枚到最后一枚日戳，跨越 '+fmt(span(first,last))+' 天。' : '方寸之间，收藏远方。',range],
      ['日积月累',total,rows.length+' 条日戳记录 · '+images.size+' 张影像',
        '另有机戳 '+meters.length+' 条 · 风景 '+scenic+' 条 · 文化 '+culture+' 条','一枚一枚，拼出你的收藏册。'],
      ['足迹',provinces.size+' 个省级地区','方寸之间，山河万里。',citySet.size+' 地市 / 直辖市区县 · '+counties.size+' 区县',offices.size+' 个不同网点'+(coords.length>1?' · 虚线示意盖销顺序':'')],
      ['天地四极',coords.length>1?'约 '+fmt(distance)+' 公里':'远方的坐标',coords.length>1?'已定位网点间的最远直线距离':'至少需要两个已定位网点',coords.length+' 个网点参与测算',''],
      ['念念不忘',city || '等待下一站',city?'这里留下了 '+fmt(hits)+' 把日戳。':'暂无可按地区统计的日戳。',material?'最常见的材质 · '+material:'',officeLine],
      ['时间的形状',dates.length+' 个盖销日',peak?'日戳记录最多的一天 · '+peak+'（'+n+' 条）':'尚无可绘制的日期',period?'日戳记录最多的'+(year?'月份':'年份')+' · '+period+'（'+periodCount+' 条）':'',streak?'最长连续 '+streak+' 天有盖销记录。':''],
      ['岁月留痕',first || '待落印',year?'这一年，最早的一枚日戳。':'收藏中最早的日戳。',last?'最后一枚 · '+last:'日期补全后，时光会在这里展开。',first?'两端相隔 '+fmt(span(first,last))+' 天。':''],
      ['初次相遇',year?fresh[3]+' 个新网点':'邮路里程碑',year?'按最早可查的盖销日期计算。':'按首次盖销日期排列的网点。',year?'新增 '+fresh[0]+' 省级地区 · '+fresh[1]+' 地市 / 直辖市区县':'有日期的网点共 '+trail.size+' 个',year?'新增 '+fresh[2]+' 区县':''],
      ['机器的印记',fmt(meters.length)+' 条机戳记录',
        meters.length?models.size+' 种已知型号 · '+printers.size+' 个打印网点':'这一页，留给第一枚邮资机戳。',
        leadingModels.length?'最常见型号 · '+leadingModels[0][0]+'（'+leadingModels[0][1]+' 条）':'',
        year?'按邮资机戳的打印日期统计。':'独立统计邮资机戳记录。'],
      ['风景与文化',fmt(scenes.length)+' 条风景文化戳记录',
        '风景日戳 '+scenic+' 条 · 文化日戳 '+culture+' 条',
        scenes.length?sceneNames.size+' 个不同戳名 · '+sceneProvinces.size+' 个省级地区':'等待第一处方寸风景。',
        year?'按风景文化戳的盖销日期统计。':'一方小景，一段人文记忆。'],
      ['收藏人格',title,motto,'为你印制的'+(year?'年度':'生涯')+'纪念邮票',''],
      ['寄给未来',total,coverage,title,'愿下一枚邮戳，来自更远的远方。']
    ];
    return { scope,year,parts,coords,extremes,provinces,days,periods,title,marks,milestones,fresh,
      leadingModels,scenic,culture,
      images:[...images].slice(0,7), favorite:city && paths(rows.find(o=>keys(o.r)[1]===city && paths(o.r).length)?.r)[0],
      oldest:first && paths(rows.find(o=>o.date===first && paths(o.r).length)?.r)[0],
      latest:last && paths(rows.find(o=>o.date===last && paths(o.r).length)?.r)[0], first,last,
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
    'film','timeline','print','reverse','award','letter'];
  const folio = n => String(n).padStart(2,'0');
  const metric = heading => heading.match(/^(?:约 )?([\d,]+) (.+)$/);
  function label(c,value,x,y,size,ink,width=540) {
    c.fillStyle=ink;
    c.font='600 '+size+'px Georgia, "Songti SC", SimSun, serif';
    c.textAlign='center';
    c.textBaseline='middle';
    c.fillText(value,x,y,width);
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
    s.map=shapes.map(({path,on})=>{
      const fitted=new Path2D();
      fitted.addPath(path,matrix);
      return {path:fitted,on};
    });
    for(const p of s.coords) {
      const [x,y]=project(p.longitude,p.latitude);
      p.xy=[x*scale+dx,y*scale+dy];
    }
  }
  async function loadPhoto(path) {
    const img = new Image();
    img.src='/images/'+path.split('/').filter(Boolean).map(encodeURIComponent).join('/');
    await img.decode();
    const thumb=document.createElement('canvas');
    const scale=Math.min(1,720/Math.max(img.width,img.height));
    thumb.width=Math.max(1,Math.round(img.width*scale));
    thumb.height=Math.max(1,Math.round(img.height*scale));
    thumb.getContext('2d').drawImage(img,0,0,thumb.width,thumb.height);
    return thumb;
  }
  function prepare(s) {
    s.photos=new Map();
    const queue=[...new Set([...s.images,s.favorite,s.oldest,s.latest].filter(Boolean))];
    async function worker() {
      while (queue.length && (s===current || s.exporting)) {
        const path=queue.shift();
        s.photos.set(path,await loadPhoto(path).catch(()=>null));
      }
    }
    s.ready=Promise.all([worker(),worker(),prepareMap(s).catch(()=>{})]);
  }
  function draw(c,s,i,t,share=false) {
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
      c.save(); c.translate(x,y); c.rotate(-.22);
      ring(0,0,r,red,4); ring(0,0,r-7,red);
      c.fillStyle=red;
      for (const a of [-1,1]) c.fillRect(-r*.88,a*r*.35,r*1.76,2);
      label(c,'POSTMARK',0,-r*.58,r*.22,red);
      label(c,text,0,0,r*.31,red,r*1.7);
      label(c,'★',0,r*.59,r*.3,red);
      c.restore();
    }
    function photo(path,x,y,w,angle,text) {
      c.save(); c.translate(x,y); c.rotate(angle);
      c.shadowColor='#150f0840'; c.shadowBlur=12; c.shadowOffsetY=6;
      c.fillStyle=cream; c.fillRect(-w/2,-w/2,w,w);
      c.shadowColor='transparent';
      const p=!share && s.photos.get(path);
      if (p) {
        const z=(w-20)/Math.max(p.width,p.height);
        c.drawImage(p,-p.width*z/2,-p.height*z/2,p.width*z,p.height*z);
      } else seal(0,0,w*.39,text || s.year || '收藏纪念');
      c.restore();
    }
    c.save();
    if (i===0 || i===s.parts.length-1) {
      c.translate(300,265+(1-ease)*240); c.rotate(-.095*ease);
      c.fillStyle='#c99760'; c.fillRect(-220,-108,440,255);
      polygon('#d4aa74',[-220,-108],[0,-108-122*ease],[220,-108]);
      c.fillStyle=cream; c.fillRect(-189,-90-100*ease,378,223);
      label(c,i?s.title:'P O S T M A R K',0,-48-90*ease,27,green);
      label(c,s.scope,0,-6-90*ease,20,red);
      polygon('#deb582',[-220,-108],[0,25],[220,-108],[220,147],[-220,147]);
      polygon('#eac99b',[-220,147],[0,-8],[220,147]);
      c.fillStyle=red;
      for(let j=-210;j<220;j+=30) c.fillRect(j,131,16,7);
      c.globalAlpha=Math.min(1,Math.max(0,t*4-3));
      seal(108,30,66+(1-t)*100,s.year || '珍藏');
    } else if (i===1 || i===4 || i===6) {
      const list=i===6?[s.oldest]:i===4?[s.favorite]:s.images.length?s.images:[null,null,null];
      if (i===6) {
        c.fillStyle='#1e1917'; c.fillRect(50,23,500,454);
        c.fillStyle=paper;
        for(let k=0;k<16;k++) for(const y of [34,448]) c.fillRect(64+k*30,y,17,16);
      }
      if (i===6 && s.year && s.first && s.first!==s.last) {
        photo(s.oldest,195,215,228,-.1,s.first);
        photo(s.latest,399,288+(1-ease)*350,228,.08,s.last);
      } else list.forEach((path,k)=>{
        const p=Math.min(1,t*1.7-k*.1), a=k*2.4;
        const r=list.length===1?0:Math.min(167,65+k*20);
        photo(path,300+r*Math.sin(a),250+r*Math.cos(a)-600*(1-p)**3,
          i===6?365:i===4?340:190,(k%2?1:-1)*(.08+k*.035+1-p),i===6?s.first:'');
      });
      if(i===4) seal(452,375,78*ease,s.year || '偏爱');
    } else if (i===2) {
      if (!s.map?.length) label(c,'收藏版图 · '+s.provinces.size+' 个省级地区',300,245,24,ink);
      else {
        for (const {path,on} of s.map) {
          c.fillStyle=on?'#398778':'#18464c'; c.fill(path,'evenodd');
          c.strokeStyle='#83b7a3'; c.lineWidth=.8; c.stroke(path);
        }
        const n=Math.ceil(s.coords.length*t);
        // 仅连接带日期的采样点，表示盖销先后顺序。
        c.beginPath();
        for (let k=0;k<n && s.coords[k].date;k+=Math.max(1,Math.ceil(s.coords.length/24))) {
          const p=s.coords[k];
          c.lineTo(...p.xy);
        }
        c.strokeStyle='#ffdc9470'; c.lineWidth=1.4;
        c.setLineDash([5,4]); c.stroke(); c.setLineDash([]);
        c.fillStyle=ink;
        for (let k=0;k<n;k++) {
          const [x,y]=s.coords[k].xy;
          c.fillRect(x-2,y-2,4,4);
          if(k>n-5) ring(x,y,6+12*(n-k)/5,ink,1);
        }
      }
    } else if (i===3) {
      c.translate(300,250);
      for (const r of [100,121,130]) ring(0,0,r,ink,1);
      c.fillStyle=ink;
      for(let j=0;j<72;j++) { c.rotate(Math.PI/36); c.fillRect(-1,-121,2,j%6?6:17); }
      [[0,-169],[210,0],[0,169],[-210,0]].forEach(([x,y],k)=>
        label(c,(!share && s.extremes[k]) || '北东南西'[k],x,y,20,ink,k%2?140:395));
      c.rotate((1-ease)*6);
      for(let j=0;j<4;j++) {
        c.rotate(Math.PI/2);
        polygon(j===3?'#ec7352':ink,[0,-98],[25,0],[0,0]);
        polygon('#8d8c79',[0,-98],[-25,0],[0,0]);
      }
    } else if (i===5) {
      if (s.year) {
        const start=Date.UTC(+s.year,0,1), end=Date.UTC(+s.year+1,0,1);
        for(let ms=start,k=0;ms<end;ms+=86400000,k++) {
          const date=new Date(ms).toISOString().slice(0,10);
          const m=Number(date.slice(5,7))-1, d=Number(date.slice(8))-1;
          const x=33+m%4*140,y=81+Math.floor(m/4)*131;
          if (!d) label(c,(m+1)+' 月',x+51,y-18,16,ink);
          c.fillStyle=s.days.has(date) && k<366*t ? ink:'#d9cbb6';
          c.fillRect(x+d%7*16,y+Math.floor(d/7)*16,12,12);
        }
      } else {
        const bars=[...s.periods], max=Math.max(1,...s.periods.values());
        bars.forEach(([key,n],k)=>{
          const w=520/bars.length,x=40+w*(k+.5),h=300*n/max*ease;
          c.fillStyle=ink; c.fillRect(x-w*.35,400-h,w*.7,h);
          if (k%Math.ceil(bars.length/9)===0) label(c,key,x,427,16,ink);
        });
      }
      if (!s.days.size) label(c,'等待第一枚有日期的日戳',300,250,22,ink);
    } else if (i===7) {
      const lines=s.year?s.fresh.map((n,k)=>['省级地区','地市 / 直辖市区县','区县','网点'][k]+'   + '+n):
        s.marks.map(n=>{
          const {date,r}=s.milestones[n-1];
          return date+'   第 '+n+' 站'+(share?'':'   '+r.postOffice);
        });
      if (!lines.length) lines.push('等待第一站');
      c.fillStyle=ink; c.fillRect(68,70,2,360*ease);
      lines.forEach((str,k)=>{
        const y=98+k*100;
        c.globalAlpha=Math.min(1,Math.max(0,t*4-k));
        ring(69,y,11,ink,4);
        label(c,str,323,y,24,ink,445);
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
        c.fillStyle=k?'#ead3b9':'#c6d9c8'; c.fillRect(-108,-146,216,216);
        c.fillStyle=red; c.beginPath(); c.arc(54,-94,26,0,Math.PI*2); c.fill();
        if (k) {
          for(let j=0;j<3;j++) {
            const w=53+j*17, y=-93+j*53;
            c.fillStyle=red; c.fillRect(-w*.63,y+16,w*1.26,41);
            polygon(ink,[-w,y+19],[0,y-9],[w,y+19],[w*.8,y+27],[-w*.8,y+27]);
          }
        } else {
          polygon('#729587',[-108,70],[-51,-96],[42,70]);
          polygon(ink,[-75,70],[20,-52],[58,4],[80,-22],[108,70]);
        }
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
      const id=s.title.charCodeAt(0)%11;
      c.fillStyle='hsl('+(id*33)+' 42% 24%)'; c.fillRect(-145,-191,290,382);
      label(c,'POSTMARK   ·   '+(s.year || 'LIFE'),0,-155,17,ink);
      for(let k=0;k<28;k++) {
        c.save(); c.translate(0,-23); c.rotate(k*Math.PI/14);
        ring(0,43,48+id*2,ink,1); c.restore();
      }
      label(c,s.title,0,124,32,ink);
      label(c,'✦   收 藏 纪 念   ✦',0,163,14,ink);
    }
    c.restore();
  }

  let current, page=0, frame=0, busy=false, bound=false;
  let playing=false, fallbackAnchor=null;
  const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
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
          <button type="button" class="btn-primary" data-start>开始回顾 →</button>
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
  }
  async function begin() {
    if (!current || playing || busy) return;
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
  function paint(index) {
    const s=current;
    if (!playing || !s || index<0 || index>=s.parts.length) return;
    page=index;
    cancelAnimationFrame(frame);
    const body=$('ach-year-body');
    const [chapter,headline,...lines]=s.parts[index];
    const [bg,ink]=palettes[index];
    body.style.setProperty('--story-paper',bg);
    body.style.setProperty('--story-ink',ink);
    body.innerHTML=`
      <div class="story-status"><b>POSTMARK</b><span></span><button type="button" data-end>退出回顾 ×</button></div>
      <div class="story-stage" data-layout="${layouts[index]}">
        <article><small></small><h2></h2></article>
        <canvas width="1200" height="1000" aria-hidden="true"></canvas>
      </div>
      <nav aria-label="收藏总结翻页">
        <button type="button" data-step="-1">← 上一页</button>
        <div class="story-route"></div>
        <button type="button" data-step="1"></button>
      </nav>`;
    body.querySelector('.story-status span').textContent=s.scope+'　 /　'+folio(page+1)+' — '+folio(s.parts.length);
    body.scrollTop=0;
    const article=body.querySelector('article');
    if (page===3) {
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
    for (const line of lines) if (line) {
      const p=document.createElement('p');
      p.textContent=line;
      if (index===4 && line===lines[2]) p.className='story-favorite';
      article.append(p);
    }
    const last=page===s.parts.length-1;
    if (last) article.insertAdjacentHTML('beforeend',
      '<button type="button" class="btn-primary" data-save="all">导出完整长图</button> <button type="button" class="btn-secondary" data-save="card">保存明信片</button><p class="story-export-note"></p>');
    if (last) article.querySelector('.story-export-note').textContent=
      ($('ach-year-share').checked?'分享版（隐藏网点名和照片）':'个人版')+' · 导出时退出全屏';
    const route=body.querySelector('.story-route');
    s.parts.forEach(([name],k)=>{
      const dot=document.createElement('button');
      dot.type='button'; dot.dataset.slide=k; dot.title=name;
      dot.setAttribute('aria-label',name);
      if (k===page) dot.setAttribute('aria-current','step');
      route.append(dot);
    });
    body.querySelector('[data-step="-1"]').disabled=!page;
    body.querySelector('[data-step="1"]').textContent=last?'结束回顾 ✓':'下一页 →';
    const c=body.querySelector('canvas').getContext('2d');
    c.scale(2,2);
    const start=performance.now(), target=num && Number(num[1].replaceAll(',',''));
    function tick(now) {
      if (!playing || s!==current || page!==index) return;
      const t=reduced()?1:Math.min(1,Math.max(0,(now-start)/1200));
      c.clearRect(0,0,600,500);
      draw(c,s,index,t);
      if(counter) counter.textContent=fmt(Math.round(target*(1-(1-t)**3)));
      if(t<1) frame=requestAnimationFrame(tick);
    }
    frame=requestAnimationFrame(tick);
    s.ready.then(()=>{
      if (s===current && c.canvas.isConnected && (performance.now()-start>=1200 || reduced())) tick(start+1200);
    });
  }
  function bind() {
    if(bound) return;
    bound=true;
    const body=$('ach-year-body');
    let until=0, start;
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
      if(b.dataset.save) return save(b.dataset.save==='card');
      if(b.dataset.slide!=null) paint(+b.dataset.slide);
      else if (page+Number(b.dataset.step)===current.parts.length) return finish();
      else paint(page+Number(b.dataset.step));
      body.focus({preventScroll:true});
    });
    body.addEventListener('wheel',e=>{
      if(!playing || e.ctrlKey || !e.deltaY || body.scrollHeight>body.clientHeight+1) return;
      e.preventDefault();
      if(performance.now()<until || Math.abs(e.deltaY)<3) return;
      until=performance.now()+680;
      paint(page+Math.sign(e.deltaY));
    },{passive:false});
    body.addEventListener('touchstart',e=>{ start=e.touches[0]; },{passive:true});
    body.addEventListener('touchend',e=>{
      if(!start) return;
      const end=e.changedTouches[0], dx=start.clientX-end.clientX, dy=start.clientY-end.clientY;
      if(Math.abs(dx)>45 && Math.abs(dx)>Math.abs(dy)) paint(page+Math.sign(dx));
      start=null;
    });
    document.addEventListener('keydown',e=>{
      if(!playing || busy || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey ||
        e.target.closest('input,select,textarea,[contenteditable],.modal-overlay,[role="dialog"]')) return;
      const step={ArrowRight:1,ArrowDown:1,PageDown:1,ArrowLeft:-1,ArrowUp:-1,PageUp:-1}[e.key];
      if(step) {
        e.preventDefault();
        if (page+step===current.parts.length && !e.repeat) finish();
        else paint(page+step);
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
    $('ach-year-note').textContent='按盖销日期分年，机戳按打印日期。'+(missing?missing+' 条日戳缺有效日期，仅计入生涯。':'');
    const s=summarize(data,year);
    const resume=playing && current?.year===year && !s.empty;
    if (!resume) hide();
    $('ach-year-poster').disabled=s.empty || busy;
    if (s.empty) {
      body.textContent=year?'这一年暂无记录，可切换到收藏生涯。':'录入第一枚邮戳后，在这里打开你的收藏总结。';
      return;
    }
    body.tabIndex=0;
    current=s;
    prepare(s);
    if (resume) paint(page);
    else cover();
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
    busy=true;
    s.exporting=true;
    const btn=$('ach-year-poster'), share=$('ach-year-share').checked;
    btn.disabled=true; btn.textContent='生成中…';
    const out=document.createElement('canvas');
    try {
      await finish();
      await s.ready;
      out.width=1080; out.height=card?1080:s.parts.length*1000;
      const c=out.getContext('2d');
      for(let i=card?s.parts.length-1:0;i<s.parts.length;i++) {
        const [bg,ink]=palettes[i];
        const [name,heading,...lines]=s.parts[i];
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
        const scale=card?1.14:1;
        c.save(); c.translate(540-300*scale,245); c.scale(scale,scale);
        draw(c,s,i,1,share); c.restore();
        const visible=lines.filter((line,j)=>line && !(share && i===4 && j===2));
        visible.forEach((line,j)=>{
          const y=(card?925:855)+(j-(visible.length-1)/2)*62;
          label(c,line,540,y,j===0?37:32,ink,930);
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
    }
  }
  return {show,hide,save};
})();

