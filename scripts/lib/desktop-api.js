'use strict';

// 开发工具只调用正在运行的桌面服务，禁止跟随跳转。
async function request(route, body) {
  const res = await fetch('http://127.0.0.1:19876' + route, {
    redirect: 'error', signal: AbortSignal.timeout(60000),
    ...(body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }),
  }).catch(err => { throw new Error('无法连接本机服务，请确认桌面版正在运行。' + err.message); });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + await res.text());
  return res.json();
}
module.exports = {
  request,
  lookup: body => request('/api/orgcode/lookup', body),
  lookupByCode: body => request('/api/orgcode/lookup-code', body),
};
