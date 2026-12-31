/** 业务页提供原始数据，文件读写与格式转换由 Rust 服务负责。 */
(function () {
  function chooseDestination(label) {
    return Dialog.choice('导出 ' + label, [
      { value: 'save', label: '保存到数据目录的 exports 文件夹', primary: true },
      { value: 'download', label: '另存为…' },
      { value: 'cancel', label: '取消' },
    ]);
  }

  async function downloadBlob(blob, filename, destination) {
    const choice = destination || await chooseDestination(filename);
    if (choice === 'save') {
      try {
        const response = await fetch('/api/export?name=' + encodeURIComponent(filename), {
          method: 'POST', body: blob,
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '写入失败');
        if (!destination) await Dialog.alert('已保存到 ' + result.file);
        return result.file;
      } catch (e) { await Dialog.alert('导出失败：' + e.message); return null; }
    }
    if (choice !== 'download') return;
    if (window.showSaveFilePicker && !destination) {
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: filename });
        const stream = await handle.createWritable();
        await stream.write(blob);
        await stream.close();
        return;
      } catch (e) {
        if (e.name !== 'AbortError') await Dialog.alert('另存失败：' + e.message);
        return;
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    // 立刻 revoke 在部分浏览器上会让下载中断，交给下一轮事件循环
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function request(url, body) {
    const response = await fetch(url, { method: 'POST', body });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error(detail.error || '文件处理失败（HTTP ' + response.status + '）');
    }
    return response;
  }

  async function importFile(format, file, options = {}) {
    const response = await request('/api/import/' + format + (options.preview ? '?preview=1' : ''), file);
    return response.json();
  }

  async function generate(format, filename, data) {
    try {
      const body = new Blob([JSON.stringify(data)], { type: 'application/json' });
      const response = await request('/api/export/' + format, body);
      return await downloadBlob(await response.blob(), filename);
    } catch (e) {
      await Dialog.alert('导出失败：' + e.message);
      return null;
    }
  }

  function downloadCsv(filename, headers, rows) {
    return generate('csv', filename, { headers, rows });
  }

  function downloadJson(filename, data) {
    return generate('json', filename, data);
  }

  function downloadXlsx(filename, sheetName, headers, rows, opts) {
    return generate('xlsx', filename, { sheetName, headers, rows, extraSheets: opts?.extraSheets });
  }

  /** 文件名时间戳：YYYYMMDD */
  function fileDate(date) {
    const d = date || new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  }

  window.ExportUtils = {
    importFile,
    chooseDestination,
    downloadBlob,
    downloadCsv,
    downloadJson,
    downloadXlsx,
    fileDate,
  };

})();
