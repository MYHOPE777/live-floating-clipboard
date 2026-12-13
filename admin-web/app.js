const TOKEN_KEY = 'fc_admin_token';

const state = {
  token: localStorage.getItem(TOKEN_KEY) || '',
  currentPage: 'campaigns',
  campaigns: [],
  selectedCampaignId: 0,
  users: [],
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

async function api(url, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (state.token) {
    headers.Authorization = `Bearer ${state.token}`;
  }
  const res = await fetch(url, { ...options, headers });
  const json = await res.json().catch(() => ({ code: res.status, message: '请求失败' }));
  if (res.status === 401) {
    logout();
    throw new Error('登录已过期，请重新登录');
  }
  if (!res.ok || json.code !== 0) {
    throw new Error(json.message || '操作失败');
  }
  return json.data;
}

// ==================== 通用弹窗 ====================

function openModal({ title, bodyHtml, footerHtml, onMount }) {
  $('modalTitle').textContent = title;
  $('modalBody').innerHTML = bodyHtml;
  $('modalFooter').innerHTML = footerHtml;
  $('modalOverlay').classList.remove('hidden');
  if (onMount) onMount();
}

function closeModal() {
  $('modalOverlay').classList.add('hidden');
}

$('btnCloseModal').addEventListener('click', closeModal);

// ==================== 登录与导航 ====================

async function doLogin() {
  const username = $('loginUser').value.trim();
  const password = $('loginPass').value;
  $('loginError').classList.add('hidden');
  try {
    const data = await api('/api/v1/admin/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    state.token = data.token;
    localStorage.setItem(TOKEN_KEY, state.token);
    enterAdmin();
  } catch (err) {
    $('loginError').textContent = err.message;
    $('loginError').classList.remove('hidden');
  }
}

function logout() {
  state.token = '';
  localStorage.removeItem(TOKEN_KEY);
  $('adminView').classList.add('hidden');
  $('loginView').classList.remove('hidden');
}

async function enterAdmin() {
  $('loginView').classList.add('hidden');
  $('adminView').classList.remove('hidden');
  refreshOnlineStatus();
  await loadCampaigns();
  switchPage('campaigns');
}

async function refreshOnlineStatus() {
  if (!state.token) return;
  try {
    const data = await api('/api/v1/admin/status');
    $('onlineBadge').textContent = `在线手机：${data.online_clients} 台`;
  } catch {
    // ignore
  }
}
setInterval(refreshOnlineStatus, 15000);

function switchPage(page) {
  state.currentPage = page;
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.page === page);
  });
  document.querySelectorAll('.page-section').forEach((sec) => {
    sec.classList.toggle('hidden', sec.id !== `page-${page}`);
  });

  if (page === 'campaigns') loadCampaigns();
  if (page === 'users') loadUsers();
  if (page === 'workload') initWorkloadPage();
  if (page === 'logs') initLogsPage();
}

document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => switchPage(btn.dataset.page));
});
$('btnLogin').addEventListener('click', doLogin);
$('loginPass').addEventListener('keydown', (e) => e.key === 'Enter' && doLogin());
$('btnLogout').addEventListener('click', logout);

// ==================== 页面 1：场次与话术管理 ====================

async function loadCampaigns() {
  state.campaigns = await api('/api/v1/admin/campaigns');
  if (!state.campaigns.some((c) => c.id === state.selectedCampaignId)) {
    state.selectedCampaignId = state.campaigns[0]?.id || 0;
  }
  renderCampaignList();
  if (state.selectedCampaignId) {
    await loadCampaignTree(state.selectedCampaignId);
  } else {
    $('campaignEmptyHint').classList.remove('hidden');
    $('campaignDetail').classList.add('hidden');
  }
}

function renderCampaignList() {
  const wrap = $('campaignList');
  if (state.campaigns.length === 0) {
    wrap.innerHTML = `<div class="empty-box">暂无场次，请点右上角新建</div>`;
    return;
  }

  wrap.innerHTML = state.campaigns
    .map(
      (c) => `
      <div class="campaign-item ${c.id === state.selectedCampaignId ? 'active' : ''}" data-id="${c.id}">
        <div class="campaign-item-head">
          <span class="campaign-name">${escapeHtml(c.name)}</span>
          <span class="badge ${c.status === 'active' ? 'badge-green' : 'badge-gray'}">
            ${c.status === 'active' ? '进行中' : '已归档'}
          </span>
        </div>
        <div class="campaign-sub">
          <span>排班 ${c.assigned_user_count} 人</span>
          <span>话术 ${c.active_script_count} 条</span>
          <span>复制 ${c.total_copy_count} 次</span>
        </div>
      </div>
    `
    )
    .join('');

  wrap.querySelectorAll('.campaign-item').forEach((el) => {
    el.addEventListener('click', () => {
      state.selectedCampaignId = Number(el.dataset.id);
      renderCampaignList();
      loadCampaignTree(state.selectedCampaignId);
    });
  });
}

async function loadCampaignTree(campaignId) {
  const camp = state.campaigns.find((c) => c.id === campaignId);
  if (!camp) return;

  $('campaignEmptyHint').classList.add('hidden');
  $('campaignDetail').classList.remove('hidden');
  $('currentCampaignTitle').textContent = camp.name;
  $('currentCampaignMeta').textContent = `状态：${
    camp.status === 'active' ? '进行中' : '已归档'
  } · 本轮已预选 ${camp.assigned_user_count} 人 · 有效话术 ${camp.active_script_count} 条`;

  const tree = await api(`/api/v1/admin/campaigns/${campaignId}/tree`);
  const wrap = $('scriptTree');

  if (tree.length === 0) {
    wrap.innerHTML = `<div class="empty-box">本场次当前没有话术（可能刚下播清空），点上方「+ 新增分组」开始发布新话术！</div>`;
    return;
  }

  wrap.innerHTML = tree
    .map(
      (g) => `
      <div class="group-block">
        <div class="group-header">
          <span class="group-title">📁 ${escapeHtml(g.name)} (${g.scripts.length} 条)</span>
          <div class="script-row-actions">
            <button class="btn btn-primary btn-sm" data-add-script="${g.id}">+ 加话术</button>
            <button class="btn btn-secondary btn-sm" data-edit-group="${g.id}" data-gname="${escapeHtml(g.name)}">改名</button>
            <button class="btn btn-danger btn-sm" data-del-group="${g.id}">删分组</button>
          </div>
        </div>
        <div>
          ${
            g.scripts.length === 0
              ? `<div class="empty-box" style="padding:18px;">该分组暂无话术，点右上角「+ 加话术」</div>`
              : g.scripts
                  .map(
                    (s) => `
                <div class="script-row">
                  <div>
                    <div class="script-row-title">
                      ${escapeHtml(s.title)}
                      ${
                        s.expires_at
                          ? s.remaining_seconds > 0
                            ? `<span class="badge badge-orange">⏱ 限时剩 ${Math.ceil(s.remaining_seconds / 60)} 分钟</span>`
                            : `<span class="badge badge-gray">⏱ 限时已过期</span>`
                          : ''
                      }
                      ${
                        s.is_active
                          ? `<span class="badge badge-green">上架中</span>`
                          : `<span class="badge badge-gray">已下架</span>`
                      }
                    </div>
                    <div class="script-row-content">${escapeHtml(s.content)}</div>
                  </div>
                  <div class="script-row-actions">
                    <button class="btn btn-secondary btn-sm" data-toggle-script="${s.id}" data-active="${s.is_active}">
                      ${s.is_active ? '下架' : '上架'}
                    </button>
                    <button class="btn btn-secondary btn-sm" data-edit-script="${s.id}" data-stitle="${escapeHtml(s.title)}" data-scontent="${escapeHtml(s.content)}">编辑</button>
                    <button class="btn btn-danger btn-sm" data-del-script="${s.id}">删除</button>
                  </div>
                </div>
              `
                  )
                  .join('')
          }
        </div>
      </div>
    `
    )
    .join('');

  wrap.querySelectorAll('[data-add-script]').forEach((btn) => {
    btn.addEventListener('click', () => openScriptModal(Number(btn.dataset.addScript), null));
  });
  wrap.querySelectorAll('[data-edit-group]').forEach((btn) => {
    btn.addEventListener('click', () =>
      openGroupModal(Number(btn.dataset.editGroup), btn.dataset.gname)
    );
  });
  wrap.querySelectorAll('[data-del-group]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('确定删除该分组及里面所有话术吗？（历史复制统计不受影响）')) return;
      await api(`/api/v1/admin/groups/${btn.dataset.delGroup}`, { method: 'DELETE' });
      showToast('分组已删除，已同步到手机端');
      await loadCampaigns();
    });
  });
  wrap.querySelectorAll('[data-toggle-script]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextActive = Number(btn.dataset.active) ? 0 : 1;
      await api(`/api/v1/admin/scripts/${btn.dataset.toggleScript}`, {
        method: 'PUT',
        body: JSON.stringify({ is_active: nextActive }),
      });
      showToast(nextActive ? '话术已上架同步' : '话术已下架');
      await loadCampaigns();
    });
  });
  wrap.querySelectorAll('[data-edit-script]').forEach((btn) => {
    btn.addEventListener('click', () =>
      openScriptModal(0, {
        id: Number(btn.dataset.editScript),
        title: btn.dataset.stitle,
        content: btn.dataset.scontent,
      })
    );
  });
  wrap.querySelectorAll('[data-del-script]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('确定删除这条话术吗？')) return;
      await api(`/api/v1/admin/scripts/${btn.dataset.delScript}`, { method: 'DELETE' });
      showToast('话术已删除，已同步手机端');
      await loadCampaigns();
    });
  });
}

// 新建场次
$('btnNewCampaign').addEventListener('click', () => {
  openModal({
    title: '新建直播场次（轮次）',
    bodyHtml: `
      <div class="form-group">
        <label>场次名称</label>
        <input id="mCampName" type="text" placeholder="例如：12.13 晚8点美妆专场" />
      </div>
    `,
    footerHtml: `
      <button class="btn btn-secondary" id="mCancel">取消</button>
      <button class="btn btn-primary" id="mSave">创建</button>
    `,
    onMount: () => {
      $('mCancel').onclick = closeModal;
      $('mSave').onclick = async () => {
        const name = $('mCampName').value.trim();
        if (!name) return showToast('请输入场次名称');
        const created = await api('/api/v1/admin/campaigns', {
          method: 'POST',
          body: JSON.stringify({ name }),
        });
        state.selectedCampaignId = created.id;
        closeModal();
        showToast('场次已创建');
        await loadCampaigns();
      };
    },
  });
});

// 排班 / 预选人员弹窗
$('btnAssignUsers').addEventListener('click', async () => {
  const [allUsers, assignedData] = await Promise.all([
    api('/api/v1/admin/users'),
    api(`/api/v1/admin/campaigns/${state.selectedCampaignId}/users`),
  ]);
  const selectedSet = new Set(assignedData.user_ids || []);
  const activeUsers = allUsers.filter((u) => u.is_active);

  openModal({
    title: '本轮排班 — 预选有空看直播的人员',
    bodyHtml: `
      <p style="margin:0 0 10px;font-size:13px;color:#64748b;">
        只有被勾选的人，在手机端输入对应抖音昵称后才能收到本场话术。
      </p>
      <div style="display:flex;gap:8px;margin-bottom:10px;align-items:center;">
        <input id="mAssignSearch" class="input-inline" style="flex:1;" placeholder="搜索抖音昵称或备注..." />
        <button class="btn btn-secondary btn-sm" id="mSelectAll">全选当前筛选</button>
        <button class="btn btn-secondary btn-sm" id="mClearAll">取消当前筛选</button>
      </div>
      <div id="mAssignCount" style="font-size:12px;color:#2563eb;margin-bottom:6px;font-weight:600;"></div>
      <div id="mAssignList" class="assign-list"></div>
    `,
    footerHtml: `
      <button class="btn btn-secondary" id="mCancel">取消</button>
      <button class="btn btn-primary" id="mSave">保存排班并同步</button>
    `,
    onMount: () => {
      const getFiltered = () => {
        const kw = $('mAssignSearch').value.trim().toLowerCase();
        return activeUsers.filter(
          (u) => !kw || u.nickname.toLowerCase().includes(kw) || u.remark.toLowerCase().includes(kw)
        );
      };
      const renderList = () => {
        const filtered = getFiltered();
        $('mAssignCount').textContent = `当前已选 ${selectedSet.size} / ${activeUsers.length} 人（本页筛选 ${filtered.length} 人）`;
        $('mAssignList').innerHTML =
          filtered.length === 0
            ? `<div class="empty-box" style="padding:20px;">暂无可选用户，请先在「用户管理」录入</div>`
            : filtered
                .map(
                  (u) => `
              <label class="assign-row">
                <input type="checkbox" value="${u.id}" ${selectedSet.has(u.id) ? 'checked' : ''} />
                <strong>${escapeHtml(u.nickname)}</strong>
                <span style="color:#64748b;font-size:12px;">${escapeHtml(u.remark || '')}</span>
              </label>
            `
                )
                .join('');

        $('mAssignList').querySelectorAll('input[type="checkbox"]').forEach((chk) => {
          chk.addEventListener('change', () => {
            const id = Number(chk.value);
            if (chk.checked) selectedSet.add(id);
            else selectedSet.delete(id);
            $('mAssignCount').textContent = `当前已选 ${selectedSet.size} / ${activeUsers.length} 人（本页筛选 ${filtered.length} 人）`;
          });
        });
      };

      renderList();
      $('mAssignSearch').addEventListener('input', renderList);
      $('mSelectAll').onclick = () => {
        getFiltered().forEach((u) => selectedSet.add(u.id));
        renderList();
      };
      $('mClearAll').onclick = () => {
        getFiltered().forEach((u) => selectedSet.delete(u.id));
        renderList();
      };
      $('mCancel').onclick = closeModal;
      $('mSave').onclick = async () => {
        await api(`/api/v1/admin/campaigns/${state.selectedCampaignId}/users`, {
          method: 'PUT',
          body: JSON.stringify({ user_ids: Array.from(selectedSet) }),
        });
        closeModal();
        showToast(`已保存本轮排班（共 ${selectedSet.size} 人），在线手机已秒级同步`);
        await loadCampaigns();
      };
    },
  });
});

// 下播一键清空弹窗
$('btnClearScripts').addEventListener('click', () => {
  const camp = state.campaigns.find((c) => c.id === state.selectedCampaignId);
  if (!camp) return;

  openModal({
    title: '🧹 下播一键清空话术',
    bodyHtml: `
      <p style="margin:0 0 12px;font-size:14px;line-height:1.6;">
        确定要清空场次 <strong>${escapeHtml(camp.name)}</strong> 的全部话术和分组吗？
      </p>
      <div style="background:#f0fdf4;border:1px solid #bbf7d0;padding:10px 12px;border-radius:8px;font-size:13px;color:#166534;margin-bottom:14px;">
        ✅ 安全保护：历史复制记录和工作量统计报表会<strong>100% 完整保留</strong>，随时可查可导出！
      </div>
      <label class="assign-row">
        <input type="checkbox" id="mClearUsers" />
        <span>同时清空本轮排班人员名单（方便下次重新勾选有空的人）</span>
      </label>
      <label class="assign-row">
        <input type="checkbox" id="mArchiveCamp" />
        <span>同时将本场次标记为「已归档」（不再在手机端展示）</span>
      </label>
    `,
    footerHtml: `
      <button class="btn btn-secondary" id="mCancel">取消</button>
      <button class="btn btn-danger" id="mConfirmClear">确认一键清空</button>
    `,
    onMount: () => {
      $('mCancel').onclick = closeModal;
      $('mConfirmClear').onclick = async () => {
        const res = await api(`/api/v1/admin/campaigns/${state.selectedCampaignId}/clear-scripts`, {
          method: 'POST',
          body: JSON.stringify({
            clear_users: $('mClearUsers').checked,
            archive_campaign: $('mArchiveCamp').checked,
          }),
        });
        closeModal();
        showToast(`已清空 ${res.cleared_scripts} 条话术，手机端已实时同步！`);
        await loadCampaigns();
      };
    },
  });
});

// 克隆场次
$('btnCloneCampaign').addEventListener('click', () => {
  const camp = state.campaigns.find((c) => c.id === state.selectedCampaignId);
  if (!camp) return;
  openModal({
    title: '克隆到新场次',
    bodyHtml: `
      <div class="form-group">
        <label>新场次名称</label>
        <input id="mCloneName" type="text" value="${escapeHtml(camp.name)} (新轮次)" />
      </div>
      <label class="assign-row">
        <input type="checkbox" id="mCloneUsers" />
        <span>同时复制本场次的排班人员名单</span>
      </label>
    `,
    footerHtml: `
      <button class="btn btn-secondary" id="mCancel">取消</button>
      <button class="btn btn-primary" id="mConfirmClone">立即克隆</button>
    `,
    onMount: () => {
      $('mCancel').onclick = closeModal;
      $('mConfirmClone').onclick = async () => {
        const created = await api(`/api/v1/admin/campaigns/${state.selectedCampaignId}/clone`, {
          method: 'POST',
          body: JSON.stringify({
            name: $('mCloneName').value.trim(),
            clone_users: $('mCloneUsers').checked,
          }),
        });
        state.selectedCampaignId = created.id;
        closeModal();
        showToast('克隆成功');
        await loadCampaigns();
      };
    },
  });
});

// 新增/修改分组
function openGroupModal(groupId, existingName = '') {
  openModal({
    title: groupId ? '修改分组名称' : '新增话术分组',
    bodyHtml: `
      <div class="form-group">
        <label>分组名称</label>
        <input id="mGroupName" type="text" value="${escapeHtml(existingName)}" placeholder="例如：开场暖场、互动提问、促单" />
      </div>
    `,
    footerHtml: `
      <button class="btn btn-secondary" id="mCancel">取消</button>
      <button class="btn btn-primary" id="mSave">保存</button>
    `,
    onMount: () => {
      $('mCancel').onclick = closeModal;
      $('mSave').onclick = async () => {
        const name = $('mGroupName').value.trim();
        if (!name) return showToast('请输入分组名称');
        if (groupId) {
          await api(`/api/v1/admin/groups/${groupId}`, {
            method: 'PUT',
            body: JSON.stringify({ name }),
          });
        } else {
          await api('/api/v1/admin/groups', {
            method: 'POST',
            body: JSON.stringify({ campaign_id: state.selectedCampaignId, name }),
          });
        }
        closeModal();
        showToast('分组已保存，手机端已同步');
        await loadCampaigns();
      };
    },
  });
}

$('btnAddGroup').addEventListener('click', () => openGroupModal(0, ''));

// 新增/编辑话术
function openScriptModal(groupId, script) {
  openModal({
    title: script ? '编辑话术' : '新增话术',
    bodyHtml: `
      <div class="form-group">
        <label>简短标题（显示在手机按钮上方，方便一眼认出）</label>
        <input id="mScriptTitle" type="text" value="${escapeHtml(script?.title || '')}" placeholder="例如：询问1号链接" />
      </div>
      <div class="form-group">
        <label>话术正文（点击复制按钮实际复制的内容）</label>
        <textarea id="mScriptContent" rows="4" placeholder="输入完整话术文本...">${escapeHtml(script?.content || '')}</textarea>
      </div>
      <div class="form-group">
        <label>⏱ 限时快闪设置（防摸鱼利器：设置后手机端倒计时，过期自动消失并统计响应速度）</label>
        <select id="mScriptTtl">
          ${script ? '<option value="-1" selected>保持原有限时设置不变</option>' : ''}
          <option value="0" ${script ? '' : 'selected'}>普通话术（长期有效）</option>
          <option value="1">⚡ 限时 1 分钟（极速点名）</option>
          <option value="2">⚡ 限时 2 分钟（推荐）</option>
          <option value="3">⚡ 限时 3 分钟</option>
          <option value="5">⚡ 限时 5 分钟</option>
          <option value="10">⚡ 限时 10 分钟</option>
        </select>
      </div>
    `,
    footerHtml: `
      <button class="btn btn-secondary" id="mCancel">取消</button>
      <button class="btn btn-primary" id="mSave">保存并推送手机端</button>
    `,
    onMount: () => {
      $('mCancel').onclick = closeModal;
      $('mSave').onclick = async () => {
        const title = $('mScriptTitle').value.trim();
        const content = $('mScriptContent').value.trim();
        const ttlMinutes = Number($('mScriptTtl').value);
        if (!title || !content) return showToast('标题和正文都不能为空');
        if (script) {
          const payload = { title, content };
          if (ttlMinutes >= 0) payload.ttl_minutes = ttlMinutes;
          await api(`/api/v1/admin/scripts/${script.id}`, {
            method: 'PUT',
            body: JSON.stringify(payload),
          });
        } else {
          await api('/api/v1/admin/scripts', {
            method: 'POST',
            body: JSON.stringify({ group_id: groupId, title, content, ttl_minutes: Math.max(0, ttlMinutes) }),
          });
        }
        closeModal();
        showToast(
          ttlMinutes > 0
            ? `⚡ 限时 ${ttlMinutes} 分钟话术已推送至在线手机！`
            : '话术已保存，1 秒内同步至在线手机'
        );
        await loadCampaigns();
      };
    },
  });
}

// ==================== 页面 2：用户管理 ====================

async function loadIpGuard() {
  try {
    const data = await api('/api/v1/admin/ip-guard');
    $('chkIpBlockEnabled').checked = Boolean(data.config.enabled);
    $('inputIpWindow').value = data.config.window_minutes;
    const box = $('ipConflictBox');
    if (!data.conflicts || data.conflicts.length === 0) {
      box.innerHTML = `<span class="badge badge-green">当前无同 IP 冲突</span> <span style="margin-left:6px;">活跃独立 IP 数：${data.active_ips_count}</span>`;
      return;
    }
    box.innerHTML = data.conflicts
      .map(
        (c) => `
        <div style="display:flex;align-items:center;justify-content:space-between;background:#fef2f2;border:1px solid #fecaca;padding:8px 12px;border-radius:8px;margin-top:6px;">
          <div>
            <span class="badge badge-red">冲突封控中</span>
            <strong style="margin:0 8px;">IP: ${escapeHtml(c.ip)}</strong>
            <span>同网账号(${c.count}人)：${c.users.map((u) => escapeHtml(u.nickname)).join('、')}</span>
          </div>
          <button class="btn btn-secondary btn-sm" data-clear-ip="${escapeHtml(c.ip)}">解封此 IP</button>
        </div>
      `
      )
      .join('');

    box.querySelectorAll('[data-clear-ip]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api('/api/v1/admin/ip-guard/clear', {
          method: 'POST',
          body: JSON.stringify({ ip: btn.dataset.clearIp }),
        });
        showToast(`已清空 IP ${btn.dataset.clearIp} 的记录，手机端可重新检测`);
        loadIpGuard();
      });
    });
  } catch {
    $('ipConflictBox').textContent = '加载 IP 风控状态失败';
  }
}

$('btnSaveIpGuard').addEventListener('click', async () => {
  await api('/api/v1/admin/ip-guard', {
    method: 'PUT',
    body: JSON.stringify({
      enabled: $('chkIpBlockEnabled').checked,
      window_minutes: Number($('inputIpWindow').value || 30),
    }),
  });
  showToast('IP 封控规则已保存并同步');
  loadIpGuard();
});

$('btnClearIpConflicts').addEventListener('click', async () => {
  await api('/api/v1/admin/ip-guard/clear', { method: 'POST', body: JSON.stringify({}) });
  showToast('已清空全部活跃 IP 记录');
  loadIpGuard();
});

async function loadUsers() {
  loadIpGuard();
  const kw = $('userSearchInput').value.trim();
  const rows = await api(`/api/v1/admin/users?keyword=${encodeURIComponent(kw)}`);
  state.users = rows;

  const tbody = $('userTableBody');
  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-box">暂无用户</td></tr>`;
    return;
  }

  tbody.innerHTML = rows
    .map(
      (u) => `
      <tr>
        <td>${u.id}</td>
        <td><strong>${escapeHtml(u.nickname)}</strong></td>
        <td>${escapeHtml(u.remark || '-')}</td>
        <td><span class="badge badge-blue">${escapeHtml(u.platform)}</span></td>
        <td>${u.device_id ? '<span class="badge badge-green">已绑定</span>' : '<span class="badge badge-gray">待绑定</span>'}</td>
        <td>${u.is_active ? '<span class="badge badge-green">启用</span>' : '<span class="badge badge-red">停用</span>'}</td>
        <td>${escapeHtml(u.last_active_at || '从未登录')}</td>
        <td>
          <button class="btn btn-secondary btn-sm" data-edit-user="${u.id}">编辑</button>
          ${u.device_id ? `<button class="btn btn-secondary btn-sm" data-unbind-user="${u.id}">解绑设备</button>` : ''}
          <button class="btn btn-danger btn-sm" data-del-user="${u.id}">${u.is_active ? '停用/删' : '删'}</button>
        </td>
      </tr>
    `
    )
    .join('');

  tbody.querySelectorAll('[data-edit-user]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const u = rows.find((x) => x.id === Number(btn.dataset.editUser));
      if (u) openUserModal(u);
    });
  });

  tbody.querySelectorAll('[data-unbind-user]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/v1/admin/users/${btn.dataset.unbindUser}`, {
        method: 'PUT',
        body: JSON.stringify({ unbind_device: true }),
      });
      showToast('已解绑设备');
      loadUsers();
    });
  });

  tbody.querySelectorAll('[data-del-user]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('确定删除或停用该用户吗？（有历史记录的用户会自动转为停用，保护账本）')) return;
      await api(`/api/v1/admin/users/${btn.dataset.delUser}`, { method: 'DELETE' });
      showToast('操作成功');
      loadUsers();
    });
  });
}

function openUserModal(user) {
  openModal({
    title: user ? '编辑用户' : '新增用户（抖音账号昵称）',
    bodyHtml: `
      <div class="form-group">
        <label>抖音账号昵称（需与员工在手机端输入的一致）</label>
        <input id="mUserNick" type="text" value="${escapeHtml(user?.nickname || '')}" placeholder="例如：抖音号_小张" />
      </div>
      <div class="form-group">
        <label>内部备注（如真实姓名/小组）</label>
        <input id="mUserRemark" type="text" value="${escapeHtml(user?.remark || '')}" placeholder="选填" />
      </div>
      ${
        user
          ? `<label class="assign-row"><input type="checkbox" id="mUserActive" ${user.is_active ? 'checked' : ''} /><span>账号启用状态</span></label>`
          : ''
      }
    `,
    footerHtml: `
      <button class="btn btn-secondary" id="mCancel">取消</button>
      <button class="btn btn-primary" id="mSave">保存</button>
    `,
    onMount: () => {
      $('mCancel').onclick = closeModal;
      $('mSave').onclick = async () => {
        const nickname = $('mUserNick').value.trim();
        const remark = $('mUserRemark').value.trim();
        if (!nickname) return showToast('请输入抖音账号昵称');
        if (user) {
          await api(`/api/v1/admin/users/${user.id}`, {
            method: 'PUT',
            body: JSON.stringify({
              nickname,
              remark,
              is_active: $('mUserActive').checked ? 1 : 0,
            }),
          });
        } else {
          await api('/api/v1/admin/users', {
            method: 'POST',
            body: JSON.stringify({ nickname, remark }),
          });
        }
        closeModal();
        showToast('用户已保存');
        loadUsers();
      };
    },
  });
}

$('btnAddUser').addEventListener('click', () => openUserModal(null));
$('userSearchInput').addEventListener('input', loadUsers);

$('btnBatchAddUser').addEventListener('click', () => {
  openModal({
    title: '批量录入抖音昵称',
    bodyHtml: `
      <div class="form-group">
        <label>每行输入一个用户，支持「抖音昵称,备注」格式（逗号隔开）</label>
        <textarea id="mBatchText" rows="6" placeholder="抖音号_张三,运营一组\n抖音号_李四,运营二组\n抖音号_王五"></textarea>
      </div>
    `,
    footerHtml: `
      <button class="btn btn-secondary" id="mCancel">取消</button>
      <button class="btn btn-primary" id="mSave">开始导入</button>
    `,
    onMount: () => {
      $('mCancel').onclick = closeModal;
      $('mSave').onclick = async () => {
        const text = $('mBatchText').value;
        const res = await api('/api/v1/admin/users/batch', {
          method: 'POST',
          body: JSON.stringify({ text }),
        });
        closeModal();
        showToast(`导入完成：新增 ${res.added} 人，跳过重复 ${res.skipped} 人`);
        loadUsers();
      };
    },
  });
});

// ==================== 页面 3：场次工作量统计 ====================

async function initWorkloadPage() {
  if (state.campaigns.length === 0) {
    state.campaigns = await api('/api/v1/admin/campaigns');
  }
  const sel = $('statCampaignSelect');
  sel.innerHTML = state.campaigns
    .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`)
    .join('');
  if (state.selectedCampaignId) sel.value = String(state.selectedCampaignId);
  if (sel.value) await queryWorkload();
}

async function queryWorkload() {
  const campaignId = Number($('statCampaignSelect').value || 0);
  if (!campaignId) return;
  const start = $('statStartDate').value;
  const end = $('statEndDate').value;
  const kw = $('statKeyword').value.trim();

  const qs = new URLSearchParams({
    campaign_id: String(campaignId),
    start_date: start,
    end_date: end,
    keyword: kw,
  }).toString();

  const [workload, byScript] = await Promise.all([
    api(`/api/v1/admin/stats/workload?${qs}`),
    api(`/api/v1/admin/stats/by-script?${qs}`),
  ]);

  $('statAssigned').textContent = workload.summary.assigned_count;
  $('statActive').textContent = workload.summary.active_user_count;
  $('statIdle').textContent = workload.summary.idle_user_count;
  $('statTotalCopies').textContent = workload.summary.total_copies;

  const userBody = $('workloadUserBody');
  const slotsMeta = workload.summary.timeline_slots || [];
  const totalTimed = workload.summary.total_timed_scripts || 0;
  if (workload.users.length === 0) {
    userBody.innerHTML = `<tr><td colspan="7" class="empty-box">本场次暂无预选人员或复制记录</td></tr>`;
  } else {
    userBody.innerHTML = workload.users
      .map((u) => {
        const timedBadge =
          totalTimed === 0
            ? '<span style="color:#94a3b8;">本场未发限时</span>'
            : `<span class="badge ${
                u.timed_hit === 0 ? 'badge-red' : u.timed_hit === totalTimed ? 'badge-green' : 'badge-orange'
              }">${u.timed_hit} / ${totalTimed}</span>${
                u.avg_response_seconds !== null
                  ? `<div style="font-size:11px;color:#64748b;margin-top:3px;">平均 ${u.avg_response_seconds} 秒</div>`
                  : ''
              }`;

        const slotHtml =
          slotsMeta.length === 0
            ? '<span style="color:#94a3b8;">暂无时段数据</span>'
            : `<div class="slot-grid">${(u.slot_counts || [])
                .map((cnt, idx) => {
                  const cls = cnt >= 3 ? 'hit-3' : cnt === 2 ? 'hit-2' : cnt === 1 ? 'hit-1' : '';
                  const tip = `${slotsMeta[idx]?.label || ''}：复制 ${cnt} 次`;
                  return `<span class="slot-cell ${cls}" title="${escapeHtml(tip)}"></span>`;
                })
                .join('')}</div><div style="font-size:11px;color:#64748b;margin-top:3px;">活跃 ${u.active_slots}/${slotsMeta.length} 格</div>`;

        const gapHtml =
          u.total_copies === 0
            ? '<span class="badge badge-red">全程未动</span>'
            : u.max_gap_minutes !== null
            ? `<span class="badge ${u.max_gap_minutes >= 20 ? 'badge-red' : 'badge-green'}">${u.max_gap_minutes} 分钟</span>`
            : '-';

        return `
        <tr>
          <td>
            <strong>${escapeHtml(u.nickname)}</strong>
            <div style="margin-top:3px;">${u.is_assigned ? '<span class="badge badge-blue">本轮预选</span>' : '<span class="badge badge-gray">历史记录</span>'}</div>
          </td>
          <td>${escapeHtml(u.remark || '-')}</td>
          <td>
            <strong class="${u.total_copies === 0 ? 'text-danger' : 'text-primary'}">${u.total_copies} 次</strong>
            <div style="font-size:11px;color:#64748b;margin-top:3px;">${escapeHtml(u.last_copied_at || '未开始')}</div>
          </td>
          <td>${timedBadge}</td>
          <td>${slotHtml}</td>
          <td>${gapHtml}</td>
          <td style="max-width:280px;">
            ${
              u.script_breakdown.length === 0
                ? '<span class="badge badge-red">尚未复制任何话术</span>'
                : u.script_breakdown
                    .map((b) => `<span class="badge badge-gray" style="margin:2px;">${escapeHtml(b.script_title)} ×${b.count}</span>`)
                    .join('')
            }
          </td>
        </tr>
      `;
      })
      .join('');
  }

  const scriptBody = $('workloadScriptBody');
  if (byScript.length === 0) {
    scriptBody.innerHTML = `<tr><td colspan="4" class="empty-box">暂无复制数据</td></tr>`;
  } else {
    scriptBody.innerHTML = byScript
      .map(
        (s) => `
        <tr>
          <td><strong>${escapeHtml(s.script_title)}</strong></td>
          <td>${escapeHtml(s.script_content)}</td>
          <td><strong class="text-primary">${s.total_copies} 次</strong></td>
          <td>${s.unique_users} 人</td>
        </tr>
      `
      )
      .join('');
  }
}

$('btnQueryWorkload').addEventListener('click', queryWorkload);
$('statCampaignSelect').addEventListener('change', queryWorkload);

$('btnExportWorkload').addEventListener('click', async () => {
  const campaignId = Number($('statCampaignSelect').value || 0);
  if (!campaignId) return showToast('请先选择场次');
  const qs = new URLSearchParams({
    campaign_id: String(campaignId),
    start_date: $('statStartDate').value,
    end_date: $('statEndDate').value,
    keyword: $('statKeyword').value.trim(),
  }).toString();
  try {
    const res = await fetch(`/api/v1/admin/stats/workload/export?${qs}`, {
      headers: { Authorization: `Bearer ${state.token}` },
    });
    if (!res.ok) throw new Error('导出失败');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `workload-campaign-${campaignId}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('工作量报表已开始下载');
  } catch (err) {
    showToast(err.message || '导出失败');
  }
});

$('subTabByUser').addEventListener('click', () => {
  $('subTabByUser').classList.add('active');
  $('subTabByScript').classList.remove('active');
  $('panelByUser').classList.remove('hidden');
  $('panelByScript').classList.add('hidden');
});

$('subTabByScript').addEventListener('click', () => {
  $('subTabByScript').classList.add('active');
  $('subTabByUser').classList.remove('active');
  $('panelByScript').classList.remove('hidden');
  $('panelByUser').classList.add('hidden');
});

// ==================== 页面 4：明细流水 ====================

let logsPage = 1;
const LOGS_PAGE_SIZE = 50;

async function initLogsPage() {
  if (state.campaigns.length === 0) {
    state.campaigns = await api('/api/v1/admin/campaigns');
  }
  const sel = $('logCampaignSelect');
  sel.innerHTML =
    `<option value="0">全部场次</option>` +
    state.campaigns
      .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`)
      .join('');
  logsPage = 1;
  await queryLogs();
}

async function queryLogs() {
  const qs = new URLSearchParams({
    campaign_id: $('logCampaignSelect').value || '0',
    keyword: $('logKeyword').value.trim(),
    page: String(logsPage),
    page_size: String(LOGS_PAGE_SIZE),
  }).toString();

  const data = await api(`/api/v1/admin/logs?${qs}`);
  const totalPages = Math.max(1, Math.ceil((data.total || 0) / LOGS_PAGE_SIZE));
  $('logsTotalInfo').textContent = `共 ${data.total || 0} 条记录`;
  $('logsPageInfo').textContent = `第 ${logsPage} / ${totalPages} 页`;
  $('btnLogsPrev').disabled = logsPage <= 1;
  $('btnLogsNext').disabled = logsPage >= totalPages;

  const tbody = $('logsTableBody');
  if (data.items.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-box">暂无复制流水记录</td></tr>`;
    return;
  }

  tbody.innerHTML = data.items
    .map(
      (r) => `
      <tr>
        <td>${escapeHtml(r.copied_at)}</td>
        <td><strong>${escapeHtml(r.nickname_snapshot)}</strong></td>
        <td>${escapeHtml(r.campaign_name || '-')}</td>
        <td>${escapeHtml(r.script_title_snapshot)}</td>
        <td>${escapeHtml(r.script_content_snapshot)}</td>
        <td><span class="badge badge-blue">${r.source === 'android_floating_web' ? '安卓悬浮窗' : '苹果/网页'}</span></td>
      </tr>
    `
    )
    .join('');
}

$('btnQueryLogs').addEventListener('click', () => {
  logsPage = 1;
  queryLogs();
});
$('btnLogsPrev').addEventListener('click', () => {
  if (logsPage > 1) {
    logsPage--;
    queryLogs();
  }
});
$('btnLogsNext').addEventListener('click', () => {
  logsPage++;
  queryLogs();
});

// ==================== 启动 ====================

if (state.token) {
  enterAdmin().catch(() => logout());
}
