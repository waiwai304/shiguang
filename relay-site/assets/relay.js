/* 拾光套餐 · AI 中转 / 云端备份：后台里新加的两页。
 * 现有的 admin.js 只认它自己那四页，这里把按钮和内容加进来，数据走 relay-api.php，
 * 登录态、CSRF、审计都复用现有的。 */
(function () {
  'use strict';
  const csrf = document.querySelector('meta[name="csrf-token"]').content;
  const $ = (selector, root) => (root || document).querySelector(selector);
  const BEIJING = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  const state = { page: 1, rows: [], picked: new Set(), made: [], madeDays: 0 };
  let noticeTimer = 0;

  function say(message, bad) {
    const node = $('#notice');
    if (!node) return;
    node.textContent = message;
    node.classList.toggle('bad', Boolean(bad));
    node.classList.add('show');
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => node.classList.remove('show'), bad ? 8000 : 3500);
  }

  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  async function call(url, form) {
    const options = { credentials: 'same-origin', headers: { Accept: 'application/json' } };
    if (form) { form.set('csrf', csrf); options.method = 'POST'; options.body = form; }
    const response = await fetch(url, options);
    if (response.status === 401) { location.href = '/yuhuoyy.php'; throw new Error('登录已过期'); }
    const body = await response.json();
    if (!body.ok) throw new Error(body.message || '请求失败');
    return body;
  }

  const get = params => call('/relay-api.php?' + new URLSearchParams(params).toString());
  const post = (action, fields) => {
    const form = new FormData();
    form.set('action', action);
    for (const [name, value] of Object.entries(fields || {})) form.set(name, value);
    return call('/relay-api.php', form);
  };

  function when(seconds) {
    return seconds > 0 ? BEIJING.format(new Date(seconds * 1000)) : '—';
  }

  function localInput(seconds) {
    /* datetime-local 要的是北京时间 YYYY-MM-DDTHH:mm */
    return BEIJING.format(new Date(seconds * 1000)).replace(' ', 'T');
  }

  function statusText(row) {
    if (row.status !== 'active') return row.status === 'expired' ? '已过期' : '已停用';
    return Number(row.activated_at) ? '有效' : '未激活';
  }

  /* 到期那一栏：按天数有效的卡在激活之前显示「激活后 N 天」和最晚激活时间 */
  function expiryText(row) {
    const days = Number(row.valid_days) || 0;
    if (days > 0 && !Number(row.activated_at)) return '激活后 ' + days + ' 天（最晚 ' + when(row.expires_at) + ' 前激活）';
    if (days > 0) return when(row.expires_at) + '（激活起 ' + days + ' 天）';
    return when(row.expires_at);
  }

  function downloadCsv(name, rows) {
    const cell = value => '"' + String(value ?? '').replace(/"/g, '""') + '"';
    const lines = [['使用对象', '卡密', '状态', '到期时间', '激活后有效天数', '设备数', '今日调用', '每日上限', '备注'].map(cell).join(',')];
    for (const row of rows) {
      const days = Number(row.valid_days) || 0;
      const expiry = days > 0 && !Number(row.activated_at) ? '最晚激活 ' + when(row.expires_at) : when(row.expires_at);
      lines.push([row.name, row.code ?? '', statusText(row), expiry, days > 0 ? days : '', row.devices ?? 0, row.today ?? 0,
        row.limit > 0 ? row.limit : '不限', row.note ?? ''].map(cell).join(','));
    }
    const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 4000);
  }

  const SECTION = `
  <section id="relay" class="tab" hidden>
    <div class="title"><div><h1>AI 中转</h1><p class="muted">拾光按月套餐：后台配置云端模型，客户端用卡密开通，模型请求由本站转发</p></div>
      <div class="row-actions"><button id="relay-refresh">刷新</button></div></div>
    <div class="cards" id="relay-cards"></div>
    <div class="columns two">
      <div class="panel"><h2>上游模型</h2><p class="muted" id="relay-status"></p>
        <form id="relay-form" class="stack">
          <label>接口地址<input name="base" placeholder="https://open.bigmodel.cn/api/paas/v4" required></label>
          <label>API Key<input name="key" type="password" autocomplete="off" placeholder="留空表示不修改"></label>
          <label>文本模型<input name="textModel" placeholder="例如 glm-4.6" required></label>
          <label>识图模型<input name="visionModel" placeholder="例如 glm-4.6v，留空则用文本模型"></label>
          <label>对外接口地址<input name="publicBase" placeholder="https://api.ianit.top/api/llm/chat/completions.php">
            <small>下发给客户端的模型接口地址。以 .php 结尾的地址客户端原样使用（本站要用这种写法，目录地址会被跳转）；别的地址客户端会在后面拼 /chat/completions。</small></label>
          <label>温度<input name="temperature" type="number" min="0" max="2" step="0.1" placeholder="留空用客户端传入"></label>
          <label>最大输出 Token<input name="maxTokens" type="number" min="1" max="131072" placeholder="留空最多 6000">
            <small>是上限：客户端要得再多也只给到这个数。</small></label>
          <label>每张卡每天最多调用<input name="dailyLimit" type="number" min="0" max="1000000" placeholder="200">
            <small>0 表示不限；单张卡可以在「编辑卡密」里单独设。按北京时间的自然日算。</small></label>
          <label>换机间隔（小时）<input name="rebindHours" type="number" min="0" max="87600" placeholder="24">
            <small>卡密已绑在别的设备时，两次自助换机最少隔开的时间；0 是不许自助换机，只能在「卡密 → 设备」里解绑。重装应用不受它管：同一台手机重新激活直接生效。</small></label>
          <label>状态<select name="enabled"><option value="1">启用</option><option value="0">停用</option></select></label>
          <div class="row-actions"><button class="primary" id="relay-save">保存</button><button type="button" id="relay-test">测试连接</button></div>
        </form>
        <p class="muted small">客户端用卡密开通后拿到凭证，请求带上 <code>Authorization: Bearer &lt;凭证&gt;</code>、设备号和这台手机的签名，三样都对才转发。上游的 Key 只保存在服务器上，不会下发给客户端。</p>
      </div>
      <div class="panel"><h2>快速发卡</h2><p class="muted">一个卡密绑定一台设备。应用重装后用原卡密重新激活就行；换新手机按上面的「换机间隔」自助换绑，急用也可以在「卡密 → 设备」里解绑。</p>
        <form id="plan-quick" class="stack">
          <label>使用对象<input name="name" placeholder="客户或备注名" required maxlength="64"></label>
          <label>到期时间（北京时间）<input name="expires" type="datetime-local" required></label>
          <label>备注<textarea name="note" rows="2" maxlength="600"></textarea></label>
          <button class="primary">生成卡密</button>
        </form>
        <p class="muted small">按月套餐建议一次填 30 天到期；批量发卡用下面的「批量新增」。</p>
      </div>
    </div>
    <div class="columns two">
      <div class="panel"><h2>寄售发卡</h2><p class="muted">一次生成一批卡密，贴到发卡平台上；买家付款后由平台自动发一张。</p>
        <form id="plan-stock" class="stack">
          <label>数量<input name="count" type="number" min="1" max="500" value="100" required></label>
          <label>每张激活后有效天数<input name="validDays" type="number" min="1" max="3650" value="30" required>
            <small>从买家第一次激活那天算起，卖得晚也不吃亏。</small></label>
          <label>最晚激活时间（北京时间）<input name="expires" type="datetime-local" required>
            <small>过了这个时间还没激活的卡作废。平台上压着的存货要在这之前卖完。</small></label>
          <label>名称前缀<input name="prefix" value="寄售" maxlength="20"></label>
          <label>备注<textarea name="note" rows="2" maxlength="600" placeholder="写明放在哪个平台，方便对账"></textarea></label>
          <button class="primary">生成并复制</button>
        </form>
      </div>
      <div class="panel"><h2>放到发卡平台上</h2>
        <p class="muted small">1. 在发卡平台上建一个方案或商品，把价格和有效期写清楚。</p>
        <p class="muted small">2. 把生成出来的卡密一行一个，贴进它的「自动随机回复」或卡密库存：每个付款的人收到其中一行，发完不重复。</p>
        <p class="muted small">3. 平台上快发完时回到这里再生成一批。买家退了款，在卡密列表里找到那张卡停用。</p>
      </div>
    </div>
    <div class="title"><div><h2>卡密</h2><p class="muted">管理套餐卡密、到期时间和设备绑定</p></div>
      <div class="row-actions"><button id="plan-export">导出当前筛选</button><button id="plan-create-many">批量新增</button></div></div>
    <form id="plan-search" class="filters"><label>搜索<input name="q" placeholder="使用对象、备注或卡密开头"></label>
      <label>状态<select name="status"><option value="">全部状态</option><option value="active">有效</option>
        <option value="unused">未激活</option>
        <option value="expired">已过期</option><option value="disabled">已停用</option></select></label><button>查询</button></form>
    <div class="bulk-bar" id="plan-bulk-bar" hidden><span id="plan-bulk-count"></span>
      <button class="small" id="plan-enable">批量启用</button><button class="small" id="plan-disable">批量停用</button>
      <button class="small" id="plan-bulk-clear">取消勾选</button></div>
    <div class="table-wrap"><table><thead><tr><th class="pick"><input type="checkbox" id="plan-pick-all" aria-label="全选本页"></th>
      <th>使用对象</th><th>状态</th><th>到期时间</th><th>设备</th><th>今日调用</th><th>最近开通</th><th>操作</th></tr></thead>
      <tbody id="plan-rows"></tbody></table></div>
    <div class="pager" id="plan-pager"></div>
  </section>
  <dialog id="plan-editor"><form id="plan-form" class="stack"><div class="dialog-title"><h2 id="plan-editor-title">新增卡密</h2>
    <button type="button" data-close="plan-editor" aria-label="关闭">关闭</button></div>
    <input type="hidden" name="id"><input type="hidden" name="revision">
    <label>使用对象<input name="name" required maxlength="64"></label>
    <label id="plan-code-label">卡密<input name="code" maxlength="128" placeholder="留空自动生成" autocomplete="off"></label>
    <label>到期时间（北京时间）<input name="expires" type="datetime-local" required></label>
    <label>激活后几天有效<input name="validDays" type="number" min="0" max="3650" placeholder="留空或 0：按上面的到期时间">
      <small>填了天数：卡密从第一次激活起算这么多天，上面那一栏变成「最晚激活时间」。放到发卡平台上卖的卡用这一种。</small></label>
    <label>每天最多调用<input name="dailyLimit" type="number" min="0" max="1000000" placeholder="留空跟随全局设置">
      <small>0 或留空用「AI 中转」里的全局设置；填了就只对这一张卡生效。</small></label>
    <label>状态<select name="enabled"><option value="1">启用</option><option value="0">停用</option></select></label>
    <label>备注<textarea name="note" rows="2" maxlength="600"></textarea></label>
    <p class="form-error" role="alert"></p><button class="primary">保存卡密</button></form></dialog>
  <dialog id="plan-bulk"><form id="plan-bulk-form" class="stack"><div class="dialog-title"><h2>批量新增卡密</h2>
    <button type="button" data-close="plan-bulk" aria-label="关闭">关闭</button></div>
    <label>使用对象<input name="names" required placeholder="张三,李四,王五"><small>逗号、顿号、分号或换行分隔，每个对象一个卡密。</small></label>
    <label>到期时间（北京时间）<input name="expires" type="datetime-local" required></label>
    <label>激活后几天有效<input name="validDays" type="number" min="0" max="3650" placeholder="留空或 0：按上面的到期时间">
      <small>填了天数：卡密从第一次激活起算这么多天，上面那一栏变成「最晚激活时间」。</small></label>
    <label>备注<textarea name="note" rows="2" maxlength="600"></textarea></label>
    <p class="form-error" role="alert"></p><button class="primary">批量创建</button></form></dialog>
  <dialog id="plan-code"><div class="dialog-title"><h2 id="plan-code-title">卡密</h2><button type="button" data-close="plan-code" aria-label="关闭">关闭</button></div>
    <div id="plan-code-text"></div>
    <p class="muted small" id="plan-code-note">卡密只在这里完整显示；之后可以在列表里点「显示」再查看，每次都会记入日志。</p>
    <div class="row-actions"><button id="plan-code-copy">复制</button><button id="plan-code-copy-plain" hidden>复制卡密（一行一个）</button>
      <button id="plan-code-copy-lines" hidden>复制成完整的话</button><button class="primary" data-close="plan-code">完成</button></div></dialog>
  <dialog id="plan-devices"><div class="dialog-title"><h2 id="plan-devices-title">设备</h2><button type="button" data-close="plan-devices" aria-label="关闭">关闭</button></div>
    <p class="muted small">设备标识由安卓系统按应用生成，重装应用也不变；解绑后客户端需要重新激活。</p>
    <div class="table-wrap"><table><thead><tr><th>设备</th><th>首次</th><th>最近</th><th></th></tr></thead><tbody id="plan-device-rows"></tbody></table></div></dialog>`;

  const BACKUP_SECTION = `
  <section id="backup" class="tab" hidden>
    <div class="title"><div><h1>云端备份</h1><p class="muted">拾光把用户数据在手机上加密后上传，服务器只存密文。这里看占用、删备份、调保留份数；看不到内容</p></div>
      <div class="row-actions"><button id="backup-refresh">刷新</button></div></div>
    <div class="cards" id="backup-cards"></div>
    <div class="columns two">
      <div class="panel"><h2>保留与空间</h2><p class="muted" id="backup-status"></p>
        <form id="backup-form" class="stack">
          <label>每个密钥保留份数<input name="keep" type="number" min="1" max="200" required>
            <small>新的备份进来之后，超出份数的旧备份自动删除；最新的一份总是留着。</small></label>
          <label>每个密钥的空间（MB）<input name="quotaMb" type="number" min="10" max="20480" required></label>
          <label>全站空间（MB）<input name="totalMb" type="number" min="100" max="204800" required></label>
          <label>状态<select name="enabled"><option value="1">允许上传</option><option value="0">暂停上传</option></select></label>
          <div class="row-actions"><button class="primary" id="backup-save">保存</button><button type="button" id="backup-sweep">按规则清理一次</button></div>
        </form>
        <p class="muted small">暂停上传期间，用户仍然可以取回和删除自己的备份。没传完的分段放在临时目录，超过一天会自动清掉。</p>
      </div>
      <div class="panel"><h2>说明</h2>
        <p class="muted small">用户在拾光的「设置 → 云端备份」里生成一把备份密钥。身份和凭证都从密钥派生，这里只存凭证的哈希；密钥丢了，谁也打不开那份备份，包括这里。</p>
        <p class="muted small">密文文件在 <code>storage/backup/</code> 下。建议在 nginx 里把 <code>/storage/</code> 整个目录禁掉（<code>location ^~ /storage/ { deny all; }</code>）：授权数据库和这里的备份都在那个目录里，不需要被外部直接访问。</p>
      </div>
    </div>
    <div class="title"><div><h2>最近的备份</h2><p class="muted">最多显示最近 100 份</p></div>
      <div class="row-actions"><button id="backup-delete" class="quiet">删除选中</button></div></div>
    <div class="table-wrap"><table><thead><tr><th class="pick"><input type="checkbox" id="backup-pick-all" aria-label="全选"></th>
      <th>#</th><th>用户</th><th>时间</th><th>大小</th><th>设备</th><th>文件名</th></tr></thead>
      <tbody id="backup-rows"></tbody></table></div>
    <div class="title"><div><h2>按用户</h2><p class="muted">占用从多到少，最多 50 个</p></div></div>
    <div class="table-wrap"><table><thead><tr><th>用户</th><th>备份数</th><th>占用</th><th>首次绑定</th><th>最近活动</th><th></th></tr></thead>
      <tbody id="backup-vault-rows"></tbody></table></div>
  </section>`;

  /* ---- 从页面里长出来 ---------------------------------------------------------------------------- */
  const nav = $('header nav');
  const button = el('button', 'AI 中转');
  button.dataset.tab = 'relay';
  nav.append(button);
  const backupButton = el('button', '云端备份');
  backupButton.dataset.tab = 'backup';
  nav.append(backupButton);
  $('main.workspace').insertAdjacentHTML('beforeend', SECTION + BACKUP_SECTION);

  function showTab(id, load) {
    for (const section of document.querySelectorAll('.tab')) section.hidden = section.id !== id;
    for (const item of document.querySelectorAll('[data-tab]')) {
      if (item.dataset.tab === id) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    }
    load();
  }
  button.onclick = () => showTab('relay', loadAll);
  backupButton.onclick = () => showTab('backup', loadBackup);

  /* ---- 概览与设置 ------------------------------------------------------------------------------- */
  function statusLine(config) {
    const parts = [];
    parts.push(config.enabled ? '已启用' : '未启用');
    if (config.base) parts.push('上游 ' + config.base);
    if (config.textModel) parts.push('文本模型 ' + config.textModel);
    if (config.visionModel) parts.push('识图模型 ' + config.visionModel);
    if (config.hasKey) parts.push('Key ' + (config.keyHint || '已保存'));
    return parts.join(' · ');
  }

  function fillForm(config) {
    const form = $('#relay-form');
    form.elements.base.value = config.base || '';
    form.elements.publicBase.value = config.publicBase || '';
    form.elements.textModel.value = config.textModel || '';
    form.elements.visionModel.value = config.visionModel || '';
    form.elements.temperature.value = config.temperature || '';
    form.elements.maxTokens.value = config.maxTokens || '';
    form.elements.dailyLimit.value = config.dailyLimit ?? '';
    form.elements.rebindHours.value = config.rebindHours ?? '';
    form.elements.enabled.value = config.enabled ? '1' : '0';
    form.elements.key.value = '';
    form.elements.key.placeholder = config.hasKey ? '已保存 ' + (config.keyHint || '') + '，留空不修改' : '填入上游 API Key';
    $('#relay-status').textContent = statusLine(config);
  }

  async function loadState() {
    const { data } = await get({ view: 'relay' });
    fillForm(data.config);
    const grid = $('#relay-cards');
    grid.replaceChildren();
    const card = (label, value) => {
      const box = el('dl', undefined, 'card');
      box.append(el('dt', label), el('dd', String(value)));
      grid.append(box);
    };
    card('卡密总数', data.cards.total);
    card('未激活', data.cards.unused ?? 0);
    card('有效', data.cards.active);
    card('已过期', data.cards.expired);
    card('24 小时内有使用', data.cards.seen);
    card('今日调用', data.todayCalls ?? 0);
    const quick = $('#plan-quick');
    quick.elements.expires.value = localInput(Math.floor(Date.now() / 1000) + 30 * 86400);
    /* 寄售的卡默认一年内要激活；填过日期就不再动它 */
    const stock = $('#plan-stock');
    if (!stock.elements.expires.value) stock.elements.expires.value = localInput(Math.floor(Date.now() / 1000) + 365 * 86400);
  }

  /* ---- 卡密列表 --------------------------------------------------------------------------------- */
  function rowFor(row) {
    const tr = el('tr');
    const pick = el('td', undefined, 'pick');
    const box = document.createElement('input');
    box.type = 'checkbox'; box.checked = state.picked.has(row.id); box.setAttribute('aria-label', '选择 ' + row.name);
    box.onchange = () => { box.checked ? state.picked.add(row.id) : state.picked.delete(row.id); refreshBulk(); syncPickAll(); };
    pick.append(box); tr.append(pick);
    tr.append(el('td', row.name));
    const status = el('td', statusText(row));
    status.className = row.status;
    tr.append(status);
    const expiry = el('td', expiryText(row));
    expiry.title = expiry.textContent;
    tr.append(expiry);
    tr.append(el('td', String(row.devices)));
    const calls = el('td', (row.today ?? 0) + ' / ' + (row.limit > 0 ? row.limit : '不限'));
    calls.title = '最近 7 天 ' + (row.week ?? 0) + ' 次';
    if (row.limit > 0 && (row.today ?? 0) >= row.limit) calls.className = 'expired';
    if (Number(row.conflicts) > 0) {
      calls.append(' ');
      const warn = el('span', '凭证冲突 ×' + row.conflicts, 'expired');
      warn.title = '已经作废的凭证又被拿来用过，多半是凭证被拷走了。这一串凭证已经作废；情况不对就停用这张卡。';
      calls.append(warn);
    }
    tr.append(calls);
    tr.append(el('td', when(row.last_seen)));
    const actions = el('td', undefined, 'row-actions');
    const add = (label, className, work) => {
      const b = el('button', label, 'small ' + className);
      b.onclick = () => work(b);
      actions.append(b);
    };
    add('显示', '', async () => {
      const answer = await post('plan_reveal', { id: row.id });
      state.made = [{ name: row.name, code: answer.code }];
      showCodes('single');
    });
    add('编辑', '', () => openEditor(row));
    add('设备', '', () => openDevices(row));
    add('删除', 'quiet', async b => {
      if (!confirm('删除「' + row.name + '」的卡密？删除后客户端立即失效。')) return;
      b.disabled = true;
      try { await post('plan_delete', { id: row.id, revision: row.revision }); say('已删除'); await loadCards(); }
      catch (error) { say(error.message, true); b.disabled = false; }
    });
    tr.append(actions);
    return tr;
  }

  async function loadCards(page) {
    if (page) state.page = page;
    const form = $('#plan-search');
    const query = { view: 'cards', page: state.page, q: form.elements.q.value, status: form.elements.status.value };
    const { data } = await get(query);
    state.rows = data.rows;
    const body = $('#plan-rows');
    body.replaceChildren();
    if (!data.rows.length) {
      const tr = el('tr'), cell = el('td', '还没有卡密。上方的「快速发卡」可以生成。', 'empty');
      cell.colSpan = 8; tr.append(cell); body.append(tr);
    }
    for (const row of data.rows) body.append(rowFor(row));
    const pages = Math.max(1, Math.ceil(data.total / 25));
    const pager = $('#plan-pager');
    pager.replaceChildren(el('span', '共 ' + data.total + ' 条'));
    if (data.total > 0) {
      const previous = el('button', '上一页', 'small'), next = el('button', '下一页', 'small');
      previous.disabled = data.page <= 1; next.disabled = data.page >= pages;
      previous.onclick = () => loadCards(data.page - 1); next.onclick = () => loadCards(data.page + 1);
      pager.append(previous, el('span', data.page + ' / ' + pages), next);
    }
    state.picked.clear();
    refreshBulk(); syncPickAll();
  }

  function refreshBulk() {
    const bar = $('#plan-bulk-bar');
    bar.hidden = state.picked.size === 0;
    $('#plan-bulk-count').textContent = '已选 ' + state.picked.size + ' 个';
  }

  function syncPickAll() {
    const all = $('#plan-pick-all');
    all.checked = state.rows.length > 0 && state.rows.every(row => state.picked.has(row.id));
  }

  function pickedList() {
    return [...state.picked].join(',');
  }

  async function loadAll() {
    try { await loadState(); await loadCards(1); }
    catch (error) { say(error.message, true); }
  }

  /* ---- 弹层 -------------------------------------------------------------------------------------- */
  function openEditor(row) {
    const form = $('#plan-form');
    form.reset();
    form.elements.id.value = row ? row.id : '';
    form.elements.revision.value = row ? row.revision : '';
    form.elements.name.value = row ? row.name : '';
    form.elements.code.value = '';
    form.elements.expires.value = row ? localInput(row.expires_at) : localInput(Math.floor(Date.now() / 1000) + 30 * 86400);
    form.elements.validDays.value = row && Number(row.valid_days) > 0 ? String(row.valid_days) : '';
    form.elements.enabled.value = row ? (Number(row.enabled) ? '1' : '0') : '1';
    form.elements.dailyLimit.value = row && Number(row.daily_limit) > 0 ? String(row.daily_limit) : '';
    form.elements.note.value = row ? row.note : '';
    $('#plan-code-label').hidden = Boolean(row);
    $('#plan-editor-title').textContent = row ? '编辑卡密' : '新增卡密';
    form.querySelector('.form-error').textContent = '';
    $('#plan-editor').showModal();
  }

  function openDevices(row) {
    get({ view: 'devices', id: row.id }).then(({ data }) => {
      $('#plan-devices-title').textContent = '设备 · ' + data.card.name;
      const body = $('#plan-device-rows');
      body.replaceChildren();
      if (!data.rows.length) {
        const tr = el('tr'), cell = el('td', '还没有设备激活过。', 'empty');
        cell.colSpan = 4; tr.append(cell); body.append(tr);
      }
      for (const device of data.rows) {
        const tr = el('tr');
        tr.append(el('td', device.device.slice(0, 16) + '…'), el('td', when(device.first_seen)), el('td', when(device.last_seen)));
        const action = el('td');
        const b = el('button', '解绑', 'small');
        b.onclick = async () => {
          if (!confirm('解绑这台设备？客户端需要重新激活。')) return;
          b.disabled = true;
          try { await post('plan_forget', { id: row.id, device: device.device }); say('已解绑'); $('#plan-devices').close(); await loadCards(); }
          catch (error) { say(error.message, true); b.disabled = false; }
        };
        action.append(b); tr.append(action); body.append(tr);
      }
      $('#plan-devices').showModal();
    }).catch(error => say(error.message, true));
  }

  /* 生成的卡密在这里完整显示一次。kind：single 一张（复制成「名称 + 卡密」）；lines 一批（只要卡密）；
   * sentences 一批寄售的卡（每行连激活说明一起，买的人在平台的私信里看到的就是这一行） */
  function showCodes(kind, days) {
    state.madeDays = days || 0;
    const box = $('#plan-code-text');
    box.replaceChildren();
    /* 一批可能有一百多张：列表自己滚动，按钮留在手边 */
    box.style.maxHeight = '50vh';
    box.style.overflow = 'auto';
    for (const row of state.made) box.append(el('p', row.name + '  ' + row.code, 'secret'));
    $('#plan-code-title').textContent = kind === 'single' ? '卡密' : '生成了 ' + state.made.length + ' 张卡密';
    $('#plan-code-note').textContent = kind === 'single'
      ? '卡密只在这里完整显示；之后可以在列表里点「显示」再查看，每次都会记入日志。'
      : '卡密在这里完整显示这一次。关掉之前先复制；之后要用，点「导出当前筛选」导出带卡密的表格。';
    $('#plan-code-copy').hidden = kind !== 'single';
    $('#plan-code-copy-plain').hidden = kind === 'single';
    $('#plan-code-copy-lines').hidden = kind !== 'sentences';
    $('#plan-code').showModal();
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
      else {
        const area = el('textarea');
        area.value = text;
        /* 弹层开着时页面其余部分点不了，临时文本框要放进弹层里才选得中 */
        (document.querySelector('dialog[open]') || document.body).append(area);
        area.select();
        document.execCommand('copy');
        area.remove();
      }
      say('已复制');
    } catch (error) { say('复制失败，请手动选择', true); }
  }

  /* ---- 按钮 -------------------------------------------------------------------------------------- */
  $('#relay-refresh').onclick = event => { event.target.disabled = true; loadAll().finally(() => { event.target.disabled = false; }); };
  $('#relay-form').onsubmit = async event => {
    event.preventDefault();
    const form = event.target;
    const button = form.querySelector('#relay-save');
    button.disabled = true;
    try {
      const fields = {};
      for (const name of ['base', 'key', 'publicBase', 'textModel', 'visionModel', 'temperature', 'maxTokens', 'dailyLimit', 'rebindHours', 'enabled']) {
        fields[name] = form.elements[name].value;
      }
      await post('relay_save', fields);
      say('已保存');
      await loadState();
    } catch (error) { say(error.message, true); }
    finally { button.disabled = false; }
  };
  $('#relay-test').onclick = async event => {
    const button = event.target;
    button.disabled = true;
    try {
      const answer = await post('relay_test');
      say('连接正常 · ' + answer.model + ' · ' + answer.latency + ' 毫秒 · 回复：' + (answer.reply || '（空）'));
    } catch (error) { say(error.message, true); }
    finally { button.disabled = false; }
  };

  $('#plan-quick').onsubmit = async event => {
    event.preventDefault();
    const form = event.target;
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      const answer = await post('plan_create', {
        name: form.elements.name.value,
        note: form.elements.note.value,
        expires: form.elements.expires.value,
        enabled: '1',
      });
      state.made = [{ name: form.elements.name.value, code: answer.code }];
      form.reset();
      form.elements.expires.value = localInput(Math.floor(Date.now() / 1000) + 30 * 86400);
      showCodes('single');
      await loadCards(1);
    } catch (error) { say(error.message, true); }
    finally { button.disabled = false; }
  };

  $('#plan-form').onsubmit = async event => {
    event.preventDefault();
    const form = event.target;
    const button = form.querySelector('button.primary');
    const errorNode = form.querySelector('.form-error');
    button.disabled = true;
    errorNode.textContent = '';
    try {
      const id = form.elements.id.value;
      const fields = {
        name: form.elements.name.value, code: form.elements.code.value, expires: form.elements.expires.value,
        enabled: form.elements.enabled.value, note: form.elements.note.value, dailyLimit: form.elements.dailyLimit.value.trim(),
        validDays: form.elements.validDays.value.trim(),
      };
      if (id) {
        fields.id = id; fields.revision = form.elements.revision.value;
        await post('plan_update', fields);
        say('已保存');
        $('#plan-editor').close();
      } else {
        const answer = await post('plan_create', fields);
        state.made = [{ name: fields.name, code: answer.code }];
        $('#plan-editor').close();
        showCodes('single');
      }
      await loadCards();
    } catch (error) { errorNode.textContent = error.message; }
    finally { button.disabled = false; }
  };

  $('#plan-create-many').onclick = () => {
    const form = $('#plan-bulk-form');
    form.reset();
    form.elements.expires.value = localInput(Math.floor(Date.now() / 1000) + 30 * 86400);
    form.querySelector('.form-error').textContent = '';
    $('#plan-bulk').showModal();
  };
  $('#plan-bulk-form').onsubmit = async event => {
    event.preventDefault();
    const form = event.target;
    const button = form.querySelector('button.primary');
    const errorNode = form.querySelector('.form-error');
    button.disabled = true;
    errorNode.textContent = '';
    try {
      const answer = await post('plan_create_many', {
        names: form.elements.names.value, expires: form.elements.expires.value, validDays: form.elements.validDays.value.trim(),
        enabled: '1', note: form.elements.note.value,
      });
      state.made = answer.rows;
      $('#plan-bulk').close();
      showCodes('lines');
      await loadCards(1);
    } catch (error) { errorNode.textContent = error.message; }
    finally { button.disabled = false; }
  };
  $('#plan-stock').onsubmit = async event => {
    event.preventDefault();
    const form = event.target;
    const button = form.querySelector('button.primary');
    button.disabled = true;
    try {
      const answer = await post('plan_create_many', {
        count: form.elements.count.value, prefix: form.elements.prefix.value, validDays: form.elements.validDays.value,
        expires: form.elements.expires.value, enabled: '1', note: form.elements.note.value,
      });
      state.made = answer.rows;
      showCodes('sentences', answer.validDays);
      await loadAll();
    } catch (error) { say(error.message, true); }
    finally { button.disabled = false; }
  };

  $('#plan-search').onsubmit = event => { event.preventDefault(); loadCards(1).catch(error => say(error.message, true)); };
  $('#plan-export').onclick = async () => {
    try {
      const form = $('#plan-search');
      const { data } = await get({ view: 'export', q: form.elements.q.value, status: form.elements.status.value });
      downloadCsv('拾光套餐卡密-' + BEIJING.format(new Date()).slice(0, 10) + '.csv', data.rows);
    } catch (error) { say(error.message, true); }
  };
  $('#plan-enable').onclick = () => setMany(true);
  $('#plan-disable').onclick = () => setMany(false);
  $('#plan-bulk-clear').onclick = () => {
    state.picked.clear();
    for (const box of document.querySelectorAll('#plan-rows input[type="checkbox"]')) box.checked = false;
    refreshBulk(); syncPickAll();
  };
  $('#plan-pick-all').onchange = event => {
    for (const row of state.rows) {
      if (event.target.checked) state.picked.add(row.id); else state.picked.delete(row.id);
    }
    for (const box of document.querySelectorAll('#plan-rows input[type="checkbox"]')) box.checked = event.target.checked;
    refreshBulk(); syncPickAll();
  };
  async function setMany(enabled) {
    try {
      await post('plan_enable', { ids: pickedList(), enabled: enabled ? '1' : '0' });
      say(enabled ? '已批量启用' : '已批量停用');
      await loadCards();
    } catch (error) { say(error.message, true); }
  }
  $('#plan-code-copy').onclick = () => copyText(state.made.map(row => row.name + '\t' + row.code).join('\n'));
  $('#plan-code-copy-plain').onclick = () => copyText(state.made.map(row => row.code).join('\n'));
  $('#plan-code-copy-lines').onclick = () => copyText(state.made.map(row => {
    const days = state.madeDays > 0 ? '，从激活那天起 ' + state.madeDays + ' 天有效' : '';
    return '拾光套餐卡密：' + row.code + days + '。打开安卓版的拾光，到「设置 → AI 接入 → 拾光套餐」粘贴后点激活。';
  }).join('\n'));
  /* ---- 云端备份 --------------------------------------------------------------------------------- */
  const backupState = { picked: new Set(), recent: [] };

  function mb(bytes) {
    const value = Number(bytes) || 0;
    return (value / 1048576).toFixed(value >= 104857600 ? 0 : 1) + ' MB';
  }

  async function loadBackup() {
    const { data } = await get({ view: 'backup' });
    const form = $('#backup-form');
    form.elements.keep.value = data.config.keep;
    form.elements.quotaMb.value = data.config.quotaMb;
    form.elements.totalMb.value = data.config.totalMb;
    form.elements.enabled.value = data.config.enabled ? '1' : '0';
    $('#backup-status').textContent = data.config.enabled ? '允许上传' : '已暂停上传';
    const grid = $('#backup-cards');
    grid.replaceChildren();
    const card = (label, value) => {
      const box = el('dl', undefined, 'card');
      box.append(el('dt', label), el('dd', String(value)));
      grid.append(box);
    };
    card('用过备份的用户', data.totals.used);
    card('密钥总数', data.totals.vaults);
    card('备份份数', data.totals.objects);
    card('已用空间', mb(data.totals.bytes) + ' / ' + mb(data.totals.limitBytes));
    if (data.totals.tmpBytes > 0) card('没传完的临时文件', mb(data.totals.tmpBytes));

    backupState.recent = data.recent;
    backupState.picked.clear();
    const body = $('#backup-rows');
    body.replaceChildren();
    if (!data.recent.length) {
      const tr = el('tr'), cell = el('td', '还没有人上传备份。', 'empty');
      cell.colSpan = 7; tr.append(cell); body.append(tr);
    }
    for (const row of data.recent) {
      const tr = el('tr');
      const pick = el('td', undefined, 'pick');
      const box = document.createElement('input');
      box.type = 'checkbox'; box.setAttribute('aria-label', '选择备份 ' + row.id);
      box.onchange = () => { if (box.checked) backupState.picked.add(row.id); else backupState.picked.delete(row.id); };
      pick.append(box); tr.append(pick);
      tr.append(el('td', String(row.id)), el('td', row.vault), el('td', when(row.created_at)),
        el('td', mb(row.size)), el('td', row.device || '—'), el('td', row.name));
      body.append(tr);
    }
    $('#backup-pick-all').checked = false;

    const vaults = $('#backup-vault-rows');
    vaults.replaceChildren();
    if (!data.vaults.length) {
      const tr = el('tr'), cell = el('td', '还没有人绑定过。', 'empty');
      cell.colSpan = 6; tr.append(cell); vaults.append(tr);
    }
    for (const vault of data.vaults) {
      const tr = el('tr');
      tr.append(el('td', vault.dir.slice(0, 12) + '…'), el('td', String(vault.backups)), el('td', mb(vault.bytes)),
        el('td', when(vault.created_at)), el('td', when(vault.last_seen)));
      const action = el('td', undefined, 'row-actions');
      const remove = el('button', '全部删除', 'small quiet');
      remove.disabled = Number(vault.backups) === 0;
      remove.onclick = async () => {
        if (!confirm('删除这个用户的 ' + vault.backups + ' 份备份？用户那边会看到备份已经不在了，没有办法恢复。')) return;
        remove.disabled = true;
        try { await post('backup_vault_delete', { dir: vault.dir }); say('已删除'); await loadBackup(); }
        catch (error) { say(error.message, true); remove.disabled = false; }
      };
      action.append(remove); tr.append(action); vaults.append(tr);
    }
  }

  $('#backup-refresh').onclick = event => {
    event.target.disabled = true;
    loadBackup().catch(error => say(error.message, true)).finally(() => { event.target.disabled = false; });
  };
  $('#backup-form').onsubmit = async event => {
    event.preventDefault();
    const form = event.target;
    const save = form.querySelector('#backup-save');
    save.disabled = true;
    try {
      await post('backup_settings', {
        keep: form.elements.keep.value, quotaMb: form.elements.quotaMb.value,
        totalMb: form.elements.totalMb.value, enabled: form.elements.enabled.value,
      });
      say('已保存');
      await loadBackup();
    } catch (error) { say(error.message, true); }
    finally { save.disabled = false; }
  };
  $('#backup-sweep').onclick = async event => {
    if (!confirm('按现在的保留份数和空间把所有用户过一遍，并清掉没传完的临时文件？')) return;
    event.target.disabled = true;
    try {
      const answer = await post('backup_sweep');
      say('让出了 ' + answer.removed + ' 份备份，清掉 ' + mb(answer.tmpBytes) + ' 临时文件');
      await loadBackup();
    } catch (error) { say(error.message, true); }
    finally { event.target.disabled = false; }
  };
  $('#backup-delete').onclick = async event => {
    if (!backupState.picked.size) { say('先勾选要删除的备份'); return; }
    if (!confirm('删除选中的 ' + backupState.picked.size + ' 份备份？用户那边会看到备份已经不在了，没有办法恢复。')) return;
    event.target.disabled = true;
    try { await post('backup_delete', { ids: [...backupState.picked].join(',') }); say('已删除'); await loadBackup(); }
    catch (error) { say(error.message, true); }
    finally { event.target.disabled = false; }
  };
  $('#backup-pick-all').onchange = event => {
    backupState.picked.clear();
    if (event.target.checked) for (const row of backupState.recent) backupState.picked.add(row.id);
    for (const box of document.querySelectorAll('#backup-rows input[type="checkbox"]')) box.checked = event.target.checked;
  };

  for (const close of document.querySelectorAll('[data-close]')) {
    close.onclick = () => { const dialog = document.getElementById(close.dataset.close); if (dialog) dialog.close(); };
  }
})();
