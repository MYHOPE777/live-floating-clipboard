const STORAGE_KEYS = {
  DEVICE_ID: 'fc_device_id',
  USER: 'fc_user',
  CAMPAIGNS_CACHE_PREFIX: 'fc_campaigns_cache_u_',
  SELECTED_CAMPAIGN: 'fc_selected_campaign_id',
  PENDING_LOGS: 'fc_pending_logs_v2',
  PERSONAL_SCRIPTS: 'fc_personal_scripts',
  AUTO_COLLAPSE: 'fc_auto_collapse',
  IP_BLOCKED_MSG: 'fc_ip_blocked_msg',
};

const isAndroidFloating = typeof window.FloatingBridge !== 'undefined';
if (isAndroidFloating) {
  document.body.classList.add('floating-mode');
  // 默认不抢抖音焦点；仅当点击输入框打字时临时开启焦点弹出软键盘，离开输入框立刻归还焦点
  const setNativeFocus = (on) => {
    try {
      window.FloatingBridge?.setFocusable?.(Boolean(on));
    } catch {
      // ignore
    }
  };
  document.addEventListener('focusin', (e) => {
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      setNativeFocus(true);
    }
  });
  document.addEventListener('focusout', () => {
    setTimeout(() => {
      const tag = document.activeElement?.tagName;
      if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
        setNativeFocus(false);
      }
    }, 120);
  });
}

function getDeviceId() {
  let id = localStorage.getItem(STORAGE_KEYS.DEVICE_ID);
  if (!id) {
    id = 'dev_' + (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '_' + Math.random().toString(36).slice(2));
    localStorage.setItem(STORAGE_KEYS.DEVICE_ID, id);
  }
  return id;
}

function detectPlatform() {
  if (isAndroidFloating) return 'android';
  const ua = navigator.userAgent || '';
  if (/iphone|ipad|ipod/i.test(ua)) return 'ios';
  if (/android/i.test(ua)) return 'android';
  return 'web';
}

function makeUuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'evt_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);
}

function loadUserCampaignsCache(userId) {
  if (!userId) return [];
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.CAMPAIGNS_CACHE_PREFIX + userId) || '[]');
  } catch {
    return [];
  }
}

function saveUserCampaignsCache(userId, campaigns) {
  if (!userId) return;
  localStorage.setItem(STORAGE_KEYS.CAMPAIGNS_CACHE_PREFIX + userId, JSON.stringify(campaigns || []));
}

function clearUserCampaignsCache(userId) {
  if (!userId) return;
  localStorage.removeItem(STORAGE_KEYS.CAMPAIGNS_CACHE_PREFIX + userId);
}

const initialUser = JSON.parse(localStorage.getItem(STORAGE_KEYS.USER) || 'null');

// 状态
const state = {
  user: initialUser,
  campaigns: initialUser ? loadUserCampaignsCache(initialUser.id) : [],
  selectedCampaignId: Number(localStorage.getItem(STORAGE_KEYS.SELECTED_CAMPAIGN) || 0),
  selectedGroupId: 0,
  activeTab: 'official',
  personalScripts: JSON.parse(localStorage.getItem(STORAGE_KEYS.PERSONAL_SCRIPTS) || '[]'),
  editingPersonalId: null,
  lastReportMap: new Map(), // 3 秒防手抖
  sse: null,
  sseConnectedOnce: false,
  syncSeq: 0,
  ipBlocked: Boolean(localStorage.getItem(STORAGE_KEYS.IP_BLOCKED_MSG)),
};

// DOM 引用
const $ = (id) => document.getElementById(id);
const elNicknameDisplay = $('nicknameDisplay');
const elSseDot = $('sseDot');
const elBtnNickname = $('btnNickname');
const elBtnRefresh = $('btnRefresh');
const elBtnCollapse = $('btnCollapse');
const elTabOfficial = $('tabOfficial');
const elTabPersonal = $('tabPersonal');
const elCampaignRow = $('campaignRow');
const elCampaignSelect = $('campaignSelect');
const elGroupBar = $('groupBar');
const elScriptList = $('scriptList');
const elChkAutoCollapse = $('chkAutoCollapse');
const elToast = $('toast');
const elIpBlockModal = $('ipBlockModal');
const elIpBlockMessage = $('ipBlockMessage');
const elBtnRecheckIp = $('btnRecheckIp');

function showIpBlockLock(message) {
  // 递增 syncSeq，作废所有在途的旧 bootstrap 成功响应，防竞态误解锁
  state.syncSeq++;
  state.ipBlocked = true;
  const finalMsg =
    message ||
    localStorage.getItem(STORAGE_KEYS.IP_BLOCKED_MSG) ||
    '检测到同一 Wi-Fi / 局域网 IP 下有多个账号同时使用，已暂停剪贴板功能。请关闭 Wi-Fi 改用独立手机流量后重试。';
  localStorage.setItem(STORAGE_KEYS.IP_BLOCKED_MSG, finalMsg);
  elIpBlockMessage.textContent = finalMsg;
  elIpBlockModal.classList.remove('hidden');
}

function hideIpBlockLock() {
  state.ipBlocked = false;
  localStorage.removeItem(STORAGE_KEYS.IP_BLOCKED_MSG);
  elIpBlockModal.classList.add('hidden');
}

const elNicknameModal = $('nicknameModal');
const elNicknameInput = $('nicknameInput');
const elNicknameError = $('nicknameError');
const elBtnSaveNick = $('btnSaveNick');
const elBtnCancelNick = $('btnCancelNick');

const elPersonalModal = $('personalModal');
const elPersonalModalTitle = $('personalModalTitle');
const elPersonalTitleInput = $('personalTitleInput');
const elPersonalContentInput = $('personalContentInput');
const elBtnSavePersonal = $('btnSavePersonal');
const elBtnCancelPersonal = $('btnCancelPersonal');

let toastTimer = null;
function showToast(msg, type = 'normal') {
  elToast.textContent = msg;
  elToast.className = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    elToast.className = 'toast';
  }, 1800);
}

// 写入系统剪贴板并返回真实结果（安卓走原生 Bridge 含短震动；网页/苹果等待 Clipboard API 并在失败时兜底）
async function copyToClipboardAsync(text) {
  if (state.ipBlocked) {
    showIpBlockLock();
    return false;
  }
  if (isAndroidFloating && typeof window.FloatingBridge.copyText === 'function') {
    try {
      const ok = Boolean(window.FloatingBridge.copyText(text));
      if (ok) return true;
    } catch {
      // fallback
    }
  }

  if (navigator.vibrate) {
    try {
      navigator.vibrate(22);
    } catch {
      // ignore
    }
  }

  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return legacyCopy(text);
    }
  }

  return legacyCopy(text);
}

function legacyCopy(text) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

// ==================== 断网补报队列（按用户隔离 + 完整持久化 + 分批 100 条上传） ====================

function loadPendingLogs() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.PENDING_LOGS) || '[]');
  } catch {
    return [];
  }
}

function savePendingLogs(list) {
  localStorage.setItem(STORAGE_KEYS.PENDING_LOGS, JSON.stringify(list));
}

function enqueueCopyLog(campaignId, scriptId) {
  if (!state.user) return;
  const now = Date.now();
  const key = `${state.user.id}_${campaignId}_${scriptId}`;
  const lastTs = state.lastReportMap.get(key) || 0;
  if (now - lastTs < 3000) return;
  state.lastReportMap.set(key, now);

  const pending = loadPendingLogs();
  pending.push({
    user_id: state.user.id,
    nickname: state.user.nickname,
    client_event_id: makeUuid(),
    campaign_id: campaignId,
    script_id: scriptId,
    source: isAndroidFloating ? 'android_floating_web' : 'ios_pwa',
    copied_at: new Date().toISOString(),
  });
  savePendingLogs(pending);
  flushPendingLogs();
}

let isFlushing = false;
async function flushPendingLogs() {
  if (isFlushing || !state.user) return;
  const currentUserId = state.user.id;
  const allPending = loadPendingLogs();
  const userPending = allPending.filter((p) => p.user_id === currentUserId);
  if (userPending.length === 0) return;

  isFlushing = true;
  try {
    // 每次最多发送 100 条，循环直到当前用户队列全部发完
    let offset = 0;
    while (offset < userPending.length) {
      const batch = userPending.slice(offset, offset + 100);
      const res = await fetch('/api/v1/client/copy-logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user_id: currentUserId,
          device_id: getDeviceId(),
          nickname: batch[0].nickname || state.user.nickname,
          logs: batch.map((b) => ({
            client_event_id: b.client_event_id,
            campaign_id: b.campaign_id,
            script_id: b.script_id,
            source: b.source,
            copied_at: b.copied_at,
          })),
        }),
      });
      const json = await res.json().catch(() => ({ code: res.status }));
      if (json.code === 4031 || json.data?.ip_blocked) {
        showIpBlockLock(json.message);
        break;
      }
      if (!res.ok || json.code !== 0) {
        break;
      }
      const sentIds = new Set(batch.map((p) => p.client_event_id));
      const remaining = loadPendingLogs().filter((p) => !sentIds.has(p.client_event_id));
      savePendingLogs(remaining);
      offset += 100;
    }
  } catch {
    // 断网时保留在本地队列，等下次重试
  } finally {
    isFlushing = false;
  }
}

// ==================== 数据同步 & SSE（含请求序号防乱序覆盖 + 重连自动补拉） ====================

function clearCurrentUserSession() {
  if (state.sse) {
    state.sse.close();
    state.sse = null;
  }
  elSseDot.classList.remove('online');
  if (state.user?.id) {
    clearUserCampaignsCache(state.user.id);
  }
  state.user = null;
  state.campaigns = [];
  state.selectedCampaignId = 0;
  state.selectedGroupId = 0;
  localStorage.removeItem(STORAGE_KEYS.USER);
  renderAll();
}

async function syncBootstrap(silent = false) {
  if (!state.user) return;
  const reqSeq = ++state.syncSeq;
  const targetUserId = state.user.id;
  elBtnRefresh.classList.add('spinning');
  try {
    const res = await fetch(
      `/api/v1/client/bootstrap?user_id=${encodeURIComponent(targetUserId)}&device_id=${encodeURIComponent(getDeviceId())}`
    );
    const json = await res.json().catch(() => ({ code: res.status, message: '同步失败' }));

    // 丢弃过期或已切换账号的响应
    if (reqSeq !== state.syncSeq || !state.user || state.user.id !== targetUserId) {
      return;
    }

    if (json.code === 4031 || json.data?.ip_blocked) {
      showIpBlockLock(json.message);
      return;
    }

    if (res.status === 401 || res.status === 403 || res.status === 404) {
      clearCurrentUserSession();
      showToast(json.message || '账号状态异常，请重新绑定抖音昵称');
      openNicknameModal(false);
      return;
    }
    if (!res.ok || json.code !== 0) {
      if (!silent) showToast(json.message || '同步失败');
      return;
    }

    hideIpBlockLock();
    state.user = json.data.user;
    const nowMs = Date.now();
    // 用服务器剩余秒数换算本地精准截止时间，避免手机本地时钟误差
    state.campaigns = (json.data.campaigns || []).map((c) => ({
      ...c,
      groups: (c.groups || []).map((g) => ({
        ...g,
        scripts: (g.scripts || []).map((s) => ({
          ...s,
          _expireAtMs:
            s.remaining_seconds !== null && s.remaining_seconds !== undefined
              ? nowMs + Math.max(0, Number(s.remaining_seconds)) * 1000
              : null,
        })),
      })),
    }));
    localStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(state.user));
    saveUserCampaignsCache(state.user.id, state.campaigns);

    if (!state.campaigns.some((c) => c.id === state.selectedCampaignId)) {
      state.selectedCampaignId = state.campaigns[0]?.id || 0;
      state.selectedGroupId = 0;
      localStorage.setItem(STORAGE_KEYS.SELECTED_CAMPAIGN, String(state.selectedCampaignId));
    }

    renderAll();
    flushPendingLogs();
    if (!silent) showToast('话术已同步最新', 'success');
  } catch {
    if (!silent) showToast('网络开小差，当前显示本地缓存话术');
  } finally {
    if (reqSeq === state.syncSeq) {
      elBtnRefresh.classList.remove('spinning');
    }
  }
}

function connectSse() {
  if (state.sse) {
    state.sse.close();
    state.sse = null;
  }
  state.sseConnectedOnce = false;
  if (!state.user) return;

  try {
    const url = `/api/v1/client/events?user_id=${encodeURIComponent(state.user.id)}&device_id=${encodeURIComponent(getDeviceId())}`;
    const es = new EventSource(url);
    state.sse = es;

    es.addEventListener('connected', () => {
      elSseDot.classList.add('online');
      // 断线重连后自动补拉一次最新话术，防止错过断线期间的变更/清空
      if (state.sseConnectedOnce) {
        syncBootstrap(true);
      }
      state.sseConnectedOnce = true;
    });

    es.addEventListener('scripts_updated', (evt) => {
      let reason = '';
      try {
        reason = JSON.parse(evt.data || '{}').reason || '';
      } catch {
        // ignore
      }
      syncBootstrap(true).then(() => {
        if (!state.ipBlocked) {
          if (reason === 'timed_script_created') {
            showToast('⚡ 新限时话术已到达，请抓紧复制！', 'success');
          } else {
            showToast('后台已更新话术，已自动同步', 'success');
          }
        }
      });
    });

    es.addEventListener('ip_blocked', (evt) => {
      let msg = '';
      try {
        msg = JSON.parse(evt.data || '{}').message || '';
      } catch {
        // ignore
      }
      showIpBlockLock(msg);
    });

    es.onerror = () => {
      elSseDot.classList.remove('online');
    };
  } catch {
    elSseDot.classList.remove('online');
  }
}

// ==================== 渲染 UI ====================

function renderHeader() {
  elNicknameDisplay.textContent = state.user ? state.user.nickname : '点此设置抖音昵称';
}

function renderOfficial() {
  elCampaignRow.style.display = state.campaigns.length > 0 ? 'block' : 'none';
  elGroupBar.style.display = state.campaigns.length > 0 ? 'flex' : 'none';

  if (state.campaigns.length === 0) {
    elScriptList.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">📋</div>
        <div class="empty-title">当前暂无分配给你的直播轮次</div>
        <div class="empty-desc">
          管理员在后台本轮排班勾选你的抖音昵称（<b>${escapeHtml(state.user?.nickname || '未设置')}</b>）后，话术会自动推送到这里。
        </div>
      </div>
    `;
    return;
  }

  elCampaignSelect.innerHTML = state.campaigns
    .map(
      (c) =>
        `<option value="${c.id}" ${c.id === state.selectedCampaignId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`
    )
    .join('');

  const currentCampaign =
    state.campaigns.find((c) => c.id === state.selectedCampaignId) || state.campaigns[0];
  const groups = currentCampaign?.groups || [];

  const chips = [{ id: 0, name: '全部' }, ...groups];
  if (!chips.some((g) => g.id === state.selectedGroupId)) {
    state.selectedGroupId = 0;
  }
  elGroupBar.innerHTML = chips
    .map(
      (g) =>
        `<button class="group-chip ${g.id === state.selectedGroupId ? 'active' : ''}" data-gid="${g.id}">${escapeHtml(g.name)}</button>`
    )
    .join('');

  elGroupBar.querySelectorAll('.group-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedGroupId = Number(btn.dataset.gid);
      renderOfficial();
    });
  });

  const items = [];
  const nowMs = Date.now();
  for (const g of groups) {
    if (state.selectedGroupId !== 0 && g.id !== state.selectedGroupId) continue;
    for (const s of g.scripts || []) {
      if (s._expireAtMs && s._expireAtMs <= nowMs) continue;
      items.push({ ...s, group_name: g.name, campaign_id: currentCampaign.id });
    }
  }
  // 限时快闪话术置顶，方便一眼抢答
  items.sort((a, b) => (a._expireAtMs ? 0 : 1) - (b._expireAtMs ? 0 : 1));

  if (items.length === 0) {
    elScriptList.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">✨</div>
        <div class="empty-title">本场话术已清空或待发布</div>
        <div class="empty-desc">运营发布新话术后会自动同步到这里，也可点击右上角 ↻ 刷新。</div>
      </div>
    `;
    return;
  }

  const formatCountdown = (remainSec) => {
    const m = Math.floor(remainSec / 60);
    const s = remainSec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  elScriptList.innerHTML = '';
  for (const item of items) {
    const isTimed = Boolean(item._expireAtMs);
    const remainSec = isTimed ? Math.max(0, Math.ceil((item._expireAtMs - nowMs) / 1000)) : 0;
    const card = document.createElement('div');
    card.className = isTimed ? 'script-card timed-card' : 'script-card';
    if (isTimed) card.dataset.expireAt = String(item._expireAtMs);
    card.innerHTML = `
      <div class="script-body">
        <div class="script-meta">
          ${
            isTimed
              ? `<span class="timed-badge" data-countdown>⏱ 限时 ${formatCountdown(remainSec)}</span>`
              : `<span class="group-tag">${escapeHtml(item.group_name)}</span>`
          }
          <span class="script-title">${escapeHtml(item.title)}</span>
        </div>
        <div class="script-content">${escapeHtml(item.content)}</div>
      </div>
      <button type="button" class="copy-btn">复制</button>
    `;

    card.addEventListener('click', async () => {
      if (isTimed && Date.now() > item._expireAtMs) {
        showToast('这条限时话术已过期');
        renderOfficial();
        return;
      }
      const ok = await copyToClipboardAsync(item.content);
      if (ok) {
        flashCardCopied(card);
        showToast(isTimed ? '⚡ 限时话术已复制！快去粘贴发送' : '已复制！去直播间手动粘贴发送', 'success');
        enqueueCopyLog(item.campaign_id, item.id);
        if (isAndroidFloating && elChkAutoCollapse.checked && window.FloatingBridge?.collapseWindow) {
          setTimeout(() => window.FloatingBridge.collapseWindow(), 260);
        }
      } else {
        showToast('复制失败，请检查浏览器剪贴板权限');
      }
    });

    elScriptList.appendChild(card);
  }
}

// 每秒刷新限时话术倒计时，归零自动从列表移除
setInterval(() => {
  if (state.activeTab !== 'official') return;
  const timedCards = elScriptList.querySelectorAll('.script-card[data-expire-at]');
  if (timedCards.length === 0) return;
  const now = Date.now();
  let expiredAny = false;
  timedCards.forEach((card) => {
    const expireAt = Number(card.dataset.expireAt || 0);
    const sec = Math.ceil((expireAt - now) / 1000);
    if (sec <= 0) {
      expiredAny = true;
    } else {
      const badge = card.querySelector('[data-countdown]');
      if (badge) {
        const m = Math.floor(sec / 60);
        const s = sec % 60;
        badge.textContent = `⏱ 限时 ${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
      }
    }
  });
  if (expiredAny) {
    renderOfficial();
  }
}, 1000);

function renderPersonal() {
  elCampaignRow.style.display = 'none';
  elGroupBar.style.display = 'none';

  elScriptList.innerHTML = '';

  const addWrap = document.createElement('div');
  addWrap.className = 'personal-toolbar';
  addWrap.innerHTML = `<button type="button" class="btn-add-personal">+ 新增我的快捷话术</button>`;
  addWrap.querySelector('button').addEventListener('click', () => openPersonalModal(null));
  elScriptList.appendChild(addWrap);

  if (state.personalScripts.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = `
      <div class="empty-icon">📝</div>
      <div class="empty-title">还没有个人快捷话术</div>
      <div class="empty-desc">你可以把平时常发的话术存在这里，仅保存在本机，不上报后台。</div>
    `;
    elScriptList.appendChild(empty);
    return;
  }

  for (const item of state.personalScripts) {
    const card = document.createElement('div');
    card.className = 'script-card';
    card.innerHTML = `
      <div class="script-body">
        <div class="script-meta">
          <span class="group-tag">个人</span>
          <span class="script-title">${escapeHtml(item.title)}</span>
        </div>
        <div class="script-content">${escapeHtml(item.content)}</div>
        <div class="card-mini-actions">
          <button type="button" class="mini-link btn-edit">编辑</button>
          <button type="button" class="mini-link danger btn-del">删除</button>
        </div>
      </div>
      <button type="button" class="copy-btn">复制</button>
    `;

    card.querySelector('.btn-edit').addEventListener('click', (e) => {
      e.stopPropagation();
      openPersonalModal(item);
    });

    // 二次点击确认删除（避免安卓 WebView 依赖原生 confirm() 弹窗）
    const delBtn = card.querySelector('.btn-del');
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (delBtn.dataset.confirming !== '1') {
        delBtn.dataset.confirming = '1';
        delBtn.textContent = '再点确认删除';
        setTimeout(() => {
          delBtn.dataset.confirming = '0';
          delBtn.textContent = '删除';
        }, 3000);
        return;
      }
      state.personalScripts = state.personalScripts.filter((p) => p.id !== item.id);
      localStorage.setItem(STORAGE_KEYS.PERSONAL_SCRIPTS, JSON.stringify(state.personalScripts));
      renderPersonal();
      showToast('已删除个人话术');
    });

    card.addEventListener('click', async () => {
      const ok = await copyToClipboardAsync(item.content);
      if (ok) {
        flashCardCopied(card);
        showToast('已复制个人话术', 'success');
        if (isAndroidFloating && elChkAutoCollapse.checked && window.FloatingBridge?.collapseWindow) {
          setTimeout(() => window.FloatingBridge.collapseWindow(), 260);
        }
      } else {
        showToast('复制失败，请重试');
      }
    });

    elScriptList.appendChild(card);
  }
}

function flashCardCopied(card) {
  const btn = card.querySelector('.copy-btn');
  card.classList.add('copied');
  if (btn) btn.textContent = '✓ 已复制';
  clearTimeout(card._copyTimer);
  card._copyTimer = setTimeout(() => {
    card.classList.remove('copied');
    if (btn) btn.textContent = '复制';
  }, 1500);
}

function renderAll() {
  renderHeader();
  elTabOfficial.classList.toggle('active', state.activeTab === 'official');
  elTabPersonal.classList.toggle('active', state.activeTab === 'personal');
  if (state.activeTab === 'official') {
    renderOfficial();
  } else {
    renderPersonal();
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ==================== 弹窗交互 ====================

function openNicknameModal(allowCancel = true) {
  elNicknameInput.value = state.user?.nickname || '';
  elNicknameError.classList.add('hidden');
  elBtnCancelNick.classList.toggle('hidden', !allowCancel);
  elNicknameModal.classList.remove('hidden');
  if (isAndroidFloating) {
    try { window.FloatingBridge?.setFocusable?.(true); } catch {}
  }
  setTimeout(() => elNicknameInput.focus(), 100);
}

async function saveNickname() {
  const nickname = elNicknameInput.value.trim();
  if (!nickname) {
    elNicknameError.textContent = '请输入你的抖音账号昵称';
    elNicknameError.classList.remove('hidden');
    return;
  }
  elBtnSaveNick.disabled = true;
  elBtnSaveNick.textContent = '绑定中...';
  try {
    const res = await fetch('/api/v1/client/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nickname,
        device_id: getDeviceId(),
        platform: detectPlatform(),
      }),
    });
    const json = await res.json().catch(() => ({ code: res.status, message: '保存失败' }));
    if (json.code === 4031 || json.data?.ip_blocked) {
      if (json.data?.user) {
        state.user = json.data.user;
        localStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(state.user));
        elNicknameModal.classList.add('hidden');
        renderAll();
        connectSse();
      }
      showIpBlockLock(json.message);
      return;
    }
    if (!res.ok || json.code !== 0) {
      elNicknameError.textContent = json.message || '保存失败';
      elNicknameError.classList.remove('hidden');
      return;
    }

    const prevUserId = state.user?.id;
    state.user = json.data.user;
    if (prevUserId !== state.user.id) {
      // 切换用户时立即清空旧展示，避免显示上一人的缓存话术
      state.campaigns = loadUserCampaignsCache(state.user.id);
      state.selectedCampaignId = state.campaigns[0]?.id || 0;
      state.selectedGroupId = 0;
    }
    localStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(state.user));
    elNicknameModal.classList.add('hidden');
    renderAll();
    connectSse();
    await syncBootstrap(true);
    showToast(`已绑定抖音昵称：${state.user.nickname}`, 'success');
  } catch {
    elNicknameError.textContent = '无法连接服务器，请检查网络';
    elNicknameError.classList.remove('hidden');
  } finally {
    elBtnSaveNick.disabled = false;
    elBtnSaveNick.textContent = '确认进入';
  }
}

function openPersonalModal(item) {
  state.editingPersonalId = item ? item.id : null;
  elPersonalModalTitle.textContent = item ? '编辑我的快捷话术' : '新增我的快捷话术';
  elPersonalTitleInput.value = item ? item.title : '';
  elPersonalContentInput.value = item ? item.content : '';
  elPersonalModal.classList.remove('hidden');
  if (isAndroidFloating) {
    try { window.FloatingBridge?.setFocusable?.(true); } catch {}
  }
  setTimeout(() => elPersonalTitleInput.focus(), 100);
}

function savePersonalScript() {
  const title = elPersonalTitleInput.value.trim();
  const content = elPersonalContentInput.value.trim();
  if (!title || !content) {
    showToast('标题和内容都不能为空');
    return;
  }
  if (state.editingPersonalId) {
    state.personalScripts = state.personalScripts.map((p) =>
      p.id === state.editingPersonalId ? { ...p, title, content } : p
    );
  } else {
    state.personalScripts.unshift({ id: makeUuid(), title, content });
  }
  localStorage.setItem(STORAGE_KEYS.PERSONAL_SCRIPTS, JSON.stringify(state.personalScripts));
  elPersonalModal.classList.add('hidden');
  renderPersonal();
  showToast('已保存到本地', 'success');
}

// ==================== 事件绑定与启动 ====================

elBtnNickname.addEventListener('click', () => openNicknameModal(Boolean(state.user)));
elBtnSaveNick.addEventListener('click', saveNickname);
elBtnCancelNick.addEventListener('click', () => elNicknameModal.classList.add('hidden'));
elNicknameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') saveNickname();
});

elBtnRefresh.addEventListener('click', () => syncBootstrap(false));
elBtnCollapse.addEventListener('click', () => {
  if (window.FloatingBridge?.collapseWindow) {
    window.FloatingBridge.collapseWindow();
  }
});

elTabOfficial.addEventListener('click', () => {
  state.activeTab = 'official';
  renderAll();
});
elTabPersonal.addEventListener('click', () => {
  state.activeTab = 'personal';
  renderAll();
});

elCampaignSelect.addEventListener('change', () => {
  state.selectedCampaignId = Number(elCampaignSelect.value);
  state.selectedGroupId = 0;
  localStorage.setItem(STORAGE_KEYS.SELECTED_CAMPAIGN, String(state.selectedCampaignId));
  renderOfficial();
});

elChkAutoCollapse.checked = localStorage.getItem(STORAGE_KEYS.AUTO_COLLAPSE) !== '0';
elChkAutoCollapse.addEventListener('change', () => {
  localStorage.setItem(STORAGE_KEYS.AUTO_COLLAPSE, elChkAutoCollapse.checked ? '1' : '0');
});

elBtnSavePersonal.addEventListener('click', savePersonalScript);
elBtnCancelPersonal.addEventListener('click', () => elPersonalModal.classList.add('hidden'));
elBtnRecheckIp.addEventListener('click', async () => {
  elBtnRecheckIp.disabled = true;
  elBtnRecheckIp.textContent = '检测中...';
  try {
    await syncBootstrap(false);
    if (!state.ipBlocked) {
      showToast('网络检测通过，已解锁剪贴板！', 'success');
    }
  } finally {
    elBtnRecheckIp.disabled = false;
    elBtnRecheckIp.textContent = '我已切换流量，重新检测';
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.user) {
    syncBootstrap(true);
    flushPendingLogs();
  }
});
window.addEventListener('online', () => {
  if (state.user) {
    syncBootstrap(true);
    flushPendingLogs();
  }
});

// 初始化
renderAll();
if (state.ipBlocked) {
  showIpBlockLock();
}
if (!state.user) {
  openNicknameModal(false);
} else {
  connectSse();
  syncBootstrap(true);
}
