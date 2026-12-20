#!/usr/bin/env node
/**
 * 生成 Rust 内嵌的 cities.json —— 区县名 → 市名 的省级反查表
 * ==================================================
 * 数据源: js/data.js 的 PROVINCE_DATA（省→市）与 DISTRICT_MAP（市→区县）
 * 逻辑等价于 js/postodb.js 的 _buildDistrictCityLookup，但按省作用域预计算，
 * 避免「长安区」（石家庄/西安）、「朝阳区」等跨省重名产生歧义。
 *
 * 直辖市特殊处理: PROVINCE_DATA 中直辖市的下级就是区（东城区/浦东新区…），
 * 其「市」字段应回填直辖市本身（北京市），与 base/post{bj,sh,tj,cq}+base.csv 一致，
 * 而不是区名本身。
 *
 * 用法（data.js 的地名数据变更后重新生成）:
 *   node scripts/gen-crawler-cities.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const DATA_JS = path.join(ROOT, 'js', 'data.js');
const OUT_JSON = path.join(ROOT, 'src-tauri', 'src', 'files', 'crawl', 'cities.json');

// 直辖市名单 —— 与 data.js 的 MUNICIPALITIES 保持一致
const MUNICIPALITIES = ['北京市', '天津市', '上海市', '重庆市'];

/** 在隔离沙箱中求值 data.js，取出地名表（该文件为浏览器脚本，无模块导出） */
function loadDataJs() {
  const src = fs.readFileSync(DATA_JS, 'utf8');
  const ctx = {};
  vm.createContext(ctx);
  const result = vm.runInContext(src + '\n;({ PROVINCE_DATA, DISTRICT_MAP })', ctx);
  if (!result || !result.PROVINCE_DATA || !result.DISTRICT_MAP) {
    throw new Error('无法从 data.js 取出 PROVINCE_DATA / DISTRICT_MAP');
  }
  return result;
}

/** 构建 省 → { 区县: 市 } 反查表 */
function buildCityByDistrict({ PROVINCE_DATA, DISTRICT_MAP }) {
  const table = {};
  let provinceCount = 0;
  let entryCount = 0;

  for (const province of PROVINCE_DATA) {
    const lookup = {};
    const isMunicipality = MUNICIPALITIES.includes(province.name);

    for (const city of province.cities) {
      // 该市下辖的区县（data.js 中缺失的市回退为空数组）
      const districts = DISTRICT_MAP[city.name] || [];
      for (const dist of districts) {
        if (!lookup[dist]) lookup[dist] = city.name;
      }
      // 市名本身也作为 key（县级市、以及直辖市下「区即市」的情况）
      if (!lookup[city.name]) lookup[city.name] = city.name;
    }

    if (isMunicipality) {
      // 直辖市: 所有下辖区/县一律回填直辖市名
      for (const city of province.cities) {
        lookup[city.name] = province.name;
      }
      for (const dist of (DISTRICT_MAP[province.name] || [])) {
        lookup[dist] = province.name;
      }
    }

    table[province.name] = lookup;
    provinceCount++;
    entryCount += Object.keys(lookup).length;
  }

  return { table, provinceCount, entryCount };
}

function main() {
  const data = loadDataJs();
  const { table, provinceCount, entryCount } = buildCityByDistrict(data);

  fs.writeFileSync(OUT_JSON, JSON.stringify(table, null, 2) + '\n', 'utf8');
  const size = fs.statSync(OUT_JSON).size;
  console.log(`已生成 ${path.relative(ROOT, OUT_JSON)}`);
  console.log(`  省级行政区: ${provinceCount} 个`);
  console.log(`  区县映射  : ${entryCount} 条`);
  console.log(`  文件大小  : ${(size / 1024).toFixed(1)} KB`);

  // 抽样自检：确认直辖市回填省名、跨省重名按省区分
  const checks = [
    ['北京市', '东城区', '北京市'],
    ['上海市', '嘉定区', '上海市'],
    ['重庆市', '城口县', '重庆市'],
    ['河北省', '长安区', '石家庄市'],
    ['陕西省', '长安区', '西安市'],
  ];
  const generated = JSON.parse(fs.readFileSync(OUT_JSON, 'utf8'));
  const cityByDistrict = (prov, dist) => generated[prov]?.[dist];
  console.log('  抽样自检:');
  let bad = 0;
  for (const [prov, dist, want] of checks) {
    const got = cityByDistrict(prov, dist);
    const ok = got === want;
    if (!ok) bad++;
    console.log(`    ${ok ? 'OK  ' : 'FAIL'} ${prov} / ${dist} → ${got || '(空)'}${ok ? '' : `  期望 ${want}`}`);
  }
  if (bad > 0) {
    console.error(`\n自检失败 ${bad} 项`);
    process.exit(1);
  }
}

main();
