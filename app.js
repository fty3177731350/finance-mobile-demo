import { decryptVault, MODES } from './vault.js';

const money = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const typeNames = { all: '全部类型', expense: '支出', income: '收入', transfer: '转账' };
const statusNames = { pending: '待核实', confirmed: '已核对并保留原账', corrected: '已修正' };
const txType = row => row.kind === 'transfer' ? 'transfer' : row.amountCents < 0 ? 'expense' : 'income';
export const displayAmount = (cents, privacy) => cents == null ? '待核实' : privacy ? '¥••••' : money.format(cents / 100);

export function createVaultState(decrypt = decryptVault) {
  let snapshot = null;
  let epoch = 0;
  const state = {
    month: '', page: 'overview', privacy: false, type: 'all', category: -1, query: '',
    get snapshot() { return snapshot; },
    get current() { return snapshot?.months.find(item => item.month === state.month) ?? null; },
    async unlock(envelope, secret) {
      const attempt = ++epoch;
      const decoded = await decrypt(await envelope, secret);
      if (attempt !== epoch) return false;
      snapshot = decoded;
      state.setMonth(decoded.months[0].month);
      return true;
    },
    lock() {
      epoch++;
      snapshot = null;
      state.month = '';
      state.page = 'overview';
      state.clearFilters();
    },
    clearFilters() { Object.assign(state, { type: 'all', category: -1, query: '' }); },
    setMonth(month) {
      if (!snapshot?.months.some(item => item.month === month)) return;
      state.month = month;
      state.clearFilters();
    },
    setPrivacy(value) { state.privacy = value; if (value) state.query = ''; },
    filterCategory(type, index) { Object.assign(state, { type, category: index, page: 'transactions', query: '' }); },
    transactions() {
      const month = state.current;
      if (!month) return [];
      const term = state.query.trim().toLowerCase();
      return month.transactions.filter(row => (state.type === 'all' || txType(row) === state.type) &&
        (state.category === -1 || (row.kind !== 'transfer' && row.category === month.categories[state.category]?.name)) &&
        (state.privacy || !term || [row.description, row.account, row.toAccount, row.category, row.reference,
          row.original.filename, row.original.raw].some(value => String(value ?? '').toLowerCase().includes(term))));
    },
  };
  return state;
}

export function detailFields(row, privacy) {
  const amount = value => displayAmount(value, privacy);
  const fields = [['类型', typeNames[txType(row)]], ['金额', amount(row.amountCents)], ['日期', row.time || row.date]];
  if (!privacy) fields.push(['账户', row.account], ['转入账户', row.toAccount], ['分类', row.category],
    ['摘要或备注', row.description], ['交易编号', row.reference], ['币种', row.currency || '原始币种待核实']);
  return fields.filter(([, value]) => value);
}

export function sourceFields(source, privacy) {
  const fields = [['来源', source.source === 'bank' ? '银行参考流水' : '记账文件'], ['原始金额', displayAmount(source.amountCents, privacy)]];
  if (!privacy) fields.push(['文件', source.filename], ['导入时间', dateTime.format(new Date(source.importedAt))],
    ['账户', source.account], ['导入批次', `#${source.batchId}`], ['来源行', String(source.line)],
    ['审核批次', source.reviewedBatchCode], ['审核状态', source.reviewedStatus === 'posted' ? '已按审核批次入账' : null],
    ['原始列', source.headers.join(' · ')], ['原始内容', source.raw]);
  return fields.filter(([, value]) => value);
}

function mount() {
  const $ = selector => document.querySelector(selector);
  const state = createVaultState();
  const view = $('#view');
  const vaultForm = $('#unlock');
  const feedback = $('#unlock-feedback');
  const detail = $('#detail');
  const detailContent = $('#detail-content');
  const monthPicker = $('#month');
  const nav = $('#nav');

  function el(tag, label, className) {
    const node = document.createElement(tag);
    if (label != null) node.textContent = String(label);
    if (className) node.className = className;
    return node;
  }

  function button(label, action, className = 'control') {
    const node = el('button', label, className);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  }

  function fields(entries, className) {
    const list = el('dl', null, className);
    for (const [title, value] of entries) {
      const pair = el('div');
      pair.append(el('dt', title), el('dd', value));
      list.append(pair);
    }
    return list;
  }

  const amount = cents => displayAmount(cents, state.privacy);
  const categoryName = (category, index) => state.privacy ? `分类 ${index + 1}` : category.name || '未分类';

  function overview(month) {
    const { summary } = month;
    const hero = el('div', null, 'net');
    hero.append(fields([['净结余', amount(summary.netCents)]]));
    view.append(el('h2', '本月概览'), hero,
      fields([['收入', amount(summary.incomeCents)], ['支出', amount(summary.expenseCents)],
        ['收支笔数', `${summary.recordCount} 笔`], ['账户间转账', `${amount(summary.transferTotalCents)} · ${summary.transferCount} 笔`]], 'summary'));
    const reminders = el('ul', null, 'notes');
    if (state.privacy) {
      if (summary.pendingCount) reminders.append(el('li', `有 ${summary.pendingCount} 项差异待核对`));
      reminders.append(el('li', '详细核对提示已隐藏'));
    } else {
      for (const note of month.unverified) reminders.append(el('li', note));
    }
    view.append(el('h3', '核对提示'), reminders);
  }

  function categories(month) {
    view.append(el('h2', '收支分类'));
    for (const type of ['expense', 'income']) {
      const section = el('section', null, 'group');
      const list = el('ul', null, 'rows');
      const sum = month.summary[`${type}Cents`];
      const ranked = month.categories.map((category, index) => ({ index, category,
        cents: category[`${type}Cents`], count: category[`${type}Count`] }))
        .filter(item => item.count).sort((a, b) => b.cents - a.cents);
      for (const { category, index, cents, count } of ranked) {
        const name = categoryName(category, index);
        const action = button(null, () => { state.filterCategory(type, index); render(true); }, 'row-action');
        const row = el('span', null, 'split');
        row.append(el('strong', name), el('span', amount(cents), 'figure'));
        action.append(row, el('small', `${count} 笔${state.privacy || !sum ? '' : ` · ${(100 * cents / sum).toFixed(1)}%`}`));
        if (!state.privacy && sum) {
          const bar = el('progress');
          bar.max = sum;
          bar.value = cents;
          bar.setAttribute('aria-label', `${name}占比`);
          action.append(bar);
        }
        const item = el('li');
        item.append(action);
        list.append(item);
      }
      section.append(el('h3', typeNames[type]), ranked.length ? list : el('p', '本月暂无记录。', 'quiet'));
      view.append(section);
    }
  }

  function wallet(month) {
    const close = month.walletClose;
    view.append(el('h2', '钱包月结'));
    function walletRow(name, status, opening, closing, difference) {
      const entry = el('article', null, 'wallet-row');
      entry.append(el('h3', name), el('p', status, 'quiet'), fields([
        ['期初', amount(opening)], ['期末', amount(closing)], ['月结核对差额', amount(difference)],
      ], 'summary wallet-values'));
      view.append(entry);
    }
    walletRow('余额宝', close ? '已核实月结' : month.walletOpeningCents != null ? '期初沿用上月月结，期末待核实' : '待核实',
      close?.openingCents ?? month.walletOpeningCents, close?.closingCents, close?.differenceCents);
    const balanceStatus = { official_proof: '余额凭证已核实', calculated_from_csv: '根据已核实期初与流水推算，独立余额差额待核实' };
    walletRow('支付宝余额', Object.hasOwn(balanceStatus, close?.balanceBasis) ? balanceStatus[close.balanceBasis] : '待核实',
      close?.balanceOpeningCents, close?.balanceClosingCents);
    if (close?.scope === 'alipay' && close.combinedOpeningCents != null && close.combinedClosingCents != null) {
      walletRow('支付宝余额与余额宝合计', '其他资产及负债待核实', close.combinedOpeningCents, close.combinedClosingCents);
    }
    if (month.accounts.length) {
      view.append(el('h3', '账单涉及的账户'));
      month.accounts.forEach((name, index) => {
        const account = el('details', null, 'account-status');
        account.append(el('summary', `${state.privacy ? `账户 ${index + 1}` : name} · 待核实`),
          fields([['期初', '待核实'], ['期末', '待核实'], ['月结核对差额', '待核实']], 'summary'));
        view.append(account);
      });
    }
    if (close && !state.privacy) view.append(el('p', `月结来源 ${close.sourceName}`, 'quiet'));
    if (month.evidence.length && !state.privacy) {
      const list = el('ul', null, 'notes');
      for (const item of month.evidence) list.append(el('li', `${item.filename} · ${item.sourceLabel}`));
      view.append(el('h3', '对账凭证'), list);
    }
  }

  function showDetail(row) {
    detailContent.replaceChildren(fields(detailFields(row, state.privacy), 'detail-fields'), el('h3', '原始导入记录'),
      fields(sourceFields(row.original, state.privacy), 'detail-fields'));
    for (const correction of row.corrections) {
      const box = el('section', null, 'correction');
      box.append(el('h3', correction.title), fields([['核对状态', statusNames[correction.status]],
        ['差异金额', amount(correction.adjustmentCents)]], 'detail-fields'));
      if (!state.privacy) {
        if (correction.note) box.append(el('p', correction.note));
        if (correction.resolvedAt) box.append(el('p', dateTime.format(new Date(correction.resolvedAt)), 'quiet'));
        for (const source of correction.sources) {
          const origin = el('details');
          origin.append(el('summary', `${source.filename} · 第 ${source.line} 行`), fields(sourceFields(source, false), 'detail-fields'));
          box.append(origin);
        }
      }
      detailContent.append(box);
    }
    detail.showModal();
  }

  function transactions(month) {
    const controls = el('div', null, 'filter');
    const filters = el('div', null, 'filter-row');
    const type = el('select');
    type.setAttribute('aria-label', '交易类型');
    for (const [key, label] of Object.entries(typeNames)) type.append(new Option(label, key));
    type.value = state.type;
    type.addEventListener('change', () => { state.type = type.value; state.category = -1; render(); view.querySelector('select')?.focus(); });
    const category = el('select');
    category.setAttribute('aria-label', '交易分类');
    category.append(new Option('全部分类', '-1'));
    month.categories.forEach((item, index) => category.append(new Option(categoryName(item, index), String(index))));
    category.value = String(state.category);
    category.disabled = state.type === 'transfer';
    category.addEventListener('change', () => { state.category = Number(category.value); populate(); });
    filters.append(type, category);
    const list = el('ul', null, 'rows transactions');
    const result = el('p', null, 'quiet');
    result.setAttribute('role', 'status');
    if (!state.privacy) {
      const search = el('input');
      search.type = 'search';
      search.setAttribute('aria-label', '搜索交易');
      search.autocomplete = 'off';
      search.placeholder = '搜索摘要、账户或编号';
      search.value = state.query;
      search.addEventListener('input', () => { state.query = search.value; populate(); });
      controls.append(search);
    }
    controls.append(filters);
    view.append(el('h2', '交易明细'), controls, result, list);
    populate();

    function populate() {
      const matching = state.transactions();
      result.textContent = matching.length ? `${matching.length} 笔交易` : '没有符合条件的交易。';
      list.replaceChildren();
      const fragment = document.createDocumentFragment();
      for (const row of matching) {
        const type = typeNames[txType(row)];
        const action = button(null, () => showDetail(row), 'row-action');
        const head = el('span', null, 'split');
        head.append(el('strong', state.privacy ? type : row.description || type), el('span', amount(row.amountCents), 'figure'));
        const sub = state.privacy ? row.date : [row.date, row.account, row.toAccount, row.category, type].filter(Boolean).join(' · ');
        action.append(head, el('small', sub));
        const item = el('li');
        item.append(action);
        fragment.append(item);
      }
      list.append(fragment);
    }
  }

  function clearDetail() {
    if (detail.open) detail.close();
    detailContent.replaceChildren();
  }

  function render(moveFocus = false) {
    const ready = Boolean(state.snapshot);
    $('#locked').hidden = ready;
    $('#unlocked').hidden = !ready;
    nav.hidden = !ready;
    const status = $('#snapshot-status');
    status.hidden = !ready;
    status.textContent = ready ? `${MODES[state.snapshot.mode]} · 快照 ${dateTime.format(new Date(state.snapshot.generatedAt))}` : '';
    view.replaceChildren();
    if (!ready) { monthPicker.replaceChildren(); return; }
    monthPicker.value = state.month;
    const privacy = $('#privacy');
    privacy.textContent = state.privacy ? '显示金额' : '隐藏金额';
    privacy.setAttribute('aria-pressed', String(state.privacy));
    for (const link of nav.querySelectorAll('button')) {
      if (link.dataset.page === state.page) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    ({ overview, categories, wallet, transactions })[state.page](state.current);
    if (moveFocus) {
      const heading = view.querySelector('h2');
      heading.tabIndex = -1;
      heading.focus();
      window.scrollTo(0, 0);
    }
  }

  const fetchVault = async () => {
    const response = await fetch('./vault.enc.json', { cache: 'no-store' });
    if (!response.ok) throw new Error();
    return response.json();
  };
  let busy = false;
  vaultForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const input = $('#passphrase');
    const submit = vaultForm.querySelector('button');
    const secret = input.value;
    input.value = '';
    if (!globalThis.crypto?.subtle) { feedback.textContent = '请通过 HTTPS 或本机预览打开手机站。'; return; }
    busy = true;
    submit.disabled = true;
    feedback.textContent = '正在解锁…';
    try {
      if (!await state.unlock(fetchVault(), secret)) { feedback.textContent = ''; return; }
      monthPicker.replaceChildren(...state.snapshot.months.map(item => new Option(item.month, item.month)));
      feedback.textContent = '';
      render(true);
    } catch {
      feedback.textContent = '无法解锁。请检查口令，或重新获取完整的手机站发布包。';
      input.focus();
    } finally {
      busy = false;
      submit.disabled = false;
    }
  });
  monthPicker.addEventListener('change', () => { clearDetail(); state.setMonth(monthPicker.value); render(); });
  $('#privacy').addEventListener('click', () => { clearDetail(); state.setPrivacy(!state.privacy); render(); });
  $('#lock').addEventListener('click', () => { lock(); $('#passphrase').focus(); });
  function lock() {
    state.lock();
    clearDetail();
    vaultForm.reset();
    feedback.textContent = '';
    render();
  }
  detail.addEventListener('close', () => { if (!detail.open) detailContent.replaceChildren(); });
  window.addEventListener('pagehide', lock);
  for (const link of nav.querySelectorAll('button')) link.addEventListener('click', () => { state.page = link.dataset.page; render(true); });

  const offline = $('#offline');
  function offlineStatus() {
    offline.textContent = navigator.serviceWorker?.controller ? (navigator.onLine ? '离线文件已就绪' : '离线使用中') :
      '离线文件尚未就绪';
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('controllerchange', offlineStatus);
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(offlineStatus, offlineStatus);
  } else offlineStatus();
  window.addEventListener('online', offlineStatus);
  window.addEventListener('offline', offlineStatus);
}

if (typeof document !== 'undefined') mount();
