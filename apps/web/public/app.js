/* global document, window, fetch, URLSearchParams, setTimeout, clearTimeout */

const state = {
  activeView: "chat",
  activeConversationId: null,
  activeChannelId: null,
  conversationsData: null,
  channels: [],
  channelPosts: [],
  bookmarks: [],
  setupData: null,
  agents: [],
  draftsByConversation: new Map(),
  idempotencySerial: 1,
};

let toastTimer = null;

function nextIdempotencyKey(prefix) {
  state.idempotencySerial += 1;
  return `${prefix}_${Date.now()}_${String(state.idempotencySerial)}`;
}

function showToast(message) {
  const el = document.getElementById("toast");
  if (!el) {
    return;
  }
  el.textContent = message;
  el.classList.remove("hidden");
  if (toastTimer !== null) {
    clearTimeout(toastTimer);
  }
  toastTimer = setTimeout(() => {
    el.classList.add("hidden");
  }, 3200);
}

async function apiRequest(path, options = {}) {
  const headers = {
    ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
    ...(options.idempotencyKey
      ? { "idempotency-key": options.idempotencyKey }
      : {}),
  };
  const response = await fetch(path, {
    method: options.method ?? "GET",
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) {
    const errMsg =
      data && data.error && typeof data.error.message === "string"
        ? data.error.message
        : `HTTP ${String(response.status)}`;
    throw new Error(errMsg);
  }
  return data;
}

function formatShortTime(iso) {
  if (!iso) {
    return "";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function createEl(tag, className, textContent) {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (textContent !== undefined) {
    node.textContent = textContent;
  }
  return node;
}

function setActiveView(viewName) {
  state.activeView = viewName;

  for (const tab of document.querySelectorAll(".nav-tab")) {
    const isMatch = tab.dataset.view === viewName;
    tab.classList.toggle("is-active", isMatch);
    tab.setAttribute("aria-current", isMatch ? "page" : "false");
  }

  for (const name of ["chat", "discover", "me"]) {
    const viewEl = document.getElementById(`view-${name}`);
    const sidebarEl = document.getElementById(`sidebar-${name}-panel`);
    if (viewEl) {
      viewEl.classList.toggle("hidden", name !== viewName);
    }
    if (sidebarEl) {
      sidebarEl.classList.toggle("hidden", name !== viewName);
    }
  }

  if (viewName === "discover") {
    void loadDiscoverView();
  } else if (viewName === "me") {
    void loadMeView();
  } else {
    void loadConversationsAndActiveChat();
  }
}

/* ─── CHAT VIEW ───────────────────────────────────────────────────────────── */

function renderNeedsDecisionBanner(data) {
  const banner = document.getElementById("needs-decision-banner");
  const navBadge = document.getElementById("nav-chat-pending-badge");
  if (!banner) {
    return;
  }
  banner.textContent = "";

  const total = data ? data.total_pending_decisions : 0;
  if (navBadge) {
    navBadge.textContent = String(total);
    navBadge.classList.toggle("hidden", total === 0);
  }

  if (total === 0) {
    banner.classList.add("is-clear");
    banner.appendChild(
      createEl(
        "strong",
        "",
        "需要你决定 (0) · 当前无待审批变更，可随时在会话中发起协作",
      ),
    );
    return;
  }

  banner.classList.remove("is-clear");
  banner.appendChild(
    createEl("strong", "", `需要你决定 (${String(total)})`),
  );

  const itemsWrap = createEl("div", "banner-items");
  for (const item of data.needs_decision_banner) {
    const btn = createEl(
      "button",
      "btn btn-primary",
      `${item.title}：${item.summary}`,
    );
    btn.type = "button";
    btn.dataset.conversationId = item.conversation_id;
    btn.addEventListener("click", () => {
      setActiveView("chat");
      void selectConversation(item.conversation_id);
    });
    itemsWrap.appendChild(btn);
  }
  banner.appendChild(itemsWrap);
}

function renderConversationList(data) {
  const list = document.getElementById("conversation-list");
  if (!list || !data) {
    return;
  }
  list.textContent = "";

  for (const conv of data.ordered_conversations) {
    const li = document.createElement("li");
    const btn = createEl(
      "button",
      `list-item-btn${conv.conversation_id === state.activeConversationId ? " is-active" : ""}`,
    );
    btn.type = "button";
    btn.dataset.conversationId = conv.conversation_id;

    const top = createEl("div", "list-item-top");
    top.appendChild(createEl("strong", "", conv.title));
    if (conv.pending_decision_count > 0) {
      top.appendChild(
        createEl(
          "span",
          "pill pill-amber",
          `待决定 ${String(conv.pending_decision_count)}`,
        ),
      );
    } else {
      top.appendChild(
        createEl("span", "muted-small", formatShortTime(conv.last_human_or_delivery_at)),
      );
    }

    const summary = createEl("span", "list-item-summary", conv.latest_status_summary);
    btn.appendChild(top);
    btn.appendChild(summary);
    btn.addEventListener("click", () => {
      void selectConversation(conv.conversation_id);
    });
    li.appendChild(btn);
    list.appendChild(li);
  }
}

function renderUnifiedDiff(diffText) {
  const pre = createEl("pre", "diff-preview");
  pre.setAttribute("data-testid", "task-diff-preview");
  const lines = diffText.split("\n");
  for (const line of lines) {
    let cls = "";
    if (line.startsWith("+") && !line.startsWith("+++")) {
      cls = "diff-line-add";
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      cls = "diff-line-del";
    } else if (line.startsWith("@@")) {
      cls = "diff-line-hunk";
    }
    const lineEl = createEl("div", cls, line);
    pre.appendChild(lineEl);
  }
  return pre;
}

function renderTaskCard(card) {
  const isSettled =
    card.authoritative_state === "delivered" ||
    card.authoritative_state === "accepted";
  const el = createEl("article", `task-card${isSettled ? " is-settled" : ""}`);
  el.setAttribute("data-testid", "concise-task-card");
  el.dataset.taskId = card.task_id;

  const header = createEl("div", "task-card-header");
  const left = createEl("div");
  left.appendChild(createEl("h3", "task-card-title", card.goal));
  left.appendChild(
    createEl(
      "p",
      "muted-small",
      `执行助手：${card.lead_agent_name} · 头像 ${card.lead_avatar_ref} · 已合并 ${String(card.coalesced_event_count)} 条过程事件`,
    ),
  );

  const badges = createEl("div", "task-card-badges");
  badges.appendChild(createEl("span", "pill", card.permission_profile));
  badges.appendChild(
    createEl(
      "span",
      `pill ${isSettled ? "pill-ready" : "pill-amber"}`,
      card.status_label_zh,
    ),
  );

  header.appendChild(left);
  header.appendChild(badges);
  el.appendChild(header);

  el.appendChild(createEl("p", "message-body", card.latest_progress_summary));
  if (card.diff_summary) {
    el.appendChild(createEl("p", "muted-small", `变更摘要：${card.diff_summary}`));
  }

  if (card.unified_diff) {
    el.appendChild(renderUnifiedDiff(card.unified_diff));
  }

  const actions = createEl("div", "task-card-actions");
  if (card.authoritative_state === "waiting_approval") {
    const approveBtn = createEl("button", "btn btn-primary", "批准变更");
    approveBtn.type = "button";
    approveBtn.setAttribute("data-testid", "task-approve-btn");
    approveBtn.addEventListener("click", async () => {
      approveBtn.disabled = true;
      try {
        await apiRequest(`/v1/tasks/${encodeURIComponent(card.task_id)}/approve`, {
          method: "POST",
          idempotencyKey: nextIdempotencyKey("approve"),
          body: {},
        });
        showToast("已批准变更并完成交付");
        await loadConversationsAndActiveChat();
      } catch (err) {
        showToast(`批准失败：${err.message}`);
        approveBtn.disabled = false;
      }
    });
    actions.appendChild(approveBtn);
  }

  if (card.authoritative_state === "delivered") {
    const acceptBtn = createEl("button", "btn btn-ready", "确认验收");
    acceptBtn.type = "button";
    acceptBtn.setAttribute("data-testid", "task-accept-btn");
    acceptBtn.addEventListener("click", async () => {
      acceptBtn.disabled = true;
      try {
        await apiRequest(`/v1/tasks/${encodeURIComponent(card.task_id)}/accept`, {
          method: "POST",
          idempotencyKey: nextIdempotencyKey("accept"),
          body: {},
        });
        showToast("任务成果已确认验收");
        await loadConversationsAndActiveChat();
      } catch (err) {
        showToast(`验收失败：${err.message}`);
        acceptBtn.disabled = false;
      }
    });
    actions.appendChild(acceptBtn);
  }

  if (card.authoritative_state === "accepted") {
    actions.appendChild(
      createEl("span", "pill pill-ready", "成果已验收归档"),
    );
  }

  el.appendChild(actions);
  return el;
}

async function selectConversation(conversationId) {
  const input = document.getElementById("chat-input");
  if (state.activeConversationId && input) {
    state.draftsByConversation.set(state.activeConversationId, input.value);
  }

  state.activeConversationId = conversationId;
  if (input) {
    input.value = state.draftsByConversation.get(conversationId) ?? "";
  }
  if (state.conversationsData) {
    renderConversationList(state.conversationsData);
  }

  const data = await apiRequest(
    `/v1/conversations/${encodeURIComponent(conversationId)}/messages`,
  );

  const titleEl = document.getElementById("active-conversation-title");
  const subtitleEl = document.getElementById("active-conversation-subtitle");
  const domainEl = document.getElementById("active-conversation-domain");
  if (titleEl) {
    titleEl.textContent = data.conversation.title;
  }
  if (subtitleEl) {
    subtitleEl.textContent = data.conversation.latest_status_summary;
  }
  if (domainEl) {
    domainEl.textContent = data.conversation.resource_domain_id;
  }

  const msgList = document.getElementById("message-list");
  if (msgList) {
    msgList.textContent = "";
    for (const msg of data.messages) {
      const isAgent = msg.sender_principal_id.startsWith("pr_agent");
      const bubble = createEl(
        "div",
        `message-bubble${isAgent ? " is-agent" : ""}`,
      );
      const meta = createEl("div", "message-meta");
      meta.appendChild(createEl("strong", "", msg.sender_principal_id));
      meta.appendChild(
        createEl(
          "span",
          "",
          `#${String(msg.seq)} · ${formatShortTime(msg.created_at)}`,
        ),
      );
      bubble.appendChild(meta);
      bubble.appendChild(createEl("p", "message-body", msg.body));
      msgList.appendChild(bubble);
    }
  }

  const cardsWrap = document.getElementById("task-cards-container");
  if (cardsWrap) {
    cardsWrap.textContent = "";
    for (const card of data.task_cards) {
      cardsWrap.appendChild(renderTaskCard(card));
    }
  }
}

async function loadConversationsAndActiveChat() {
  const data = await apiRequest("/v1/conversations");
  state.conversationsData = data;
  renderNeedsDecisionBanner(data);

  if (
    !state.activeConversationId ||
    !data.ordered_conversations.some(
      (c) => c.conversation_id === state.activeConversationId,
    )
  ) {
    const preferred =
      data.needs_decision_banner[0]?.conversation_id ??
      data.ordered_conversations[0]?.conversation_id ??
      null;
    state.activeConversationId = preferred;
  }

  renderConversationList(data);
  if (state.activeConversationId) {
    await selectConversation(state.activeConversationId);
  }
}

/* ─── DISCOVER VIEW ───────────────────────────────────────────────────────── */

function renderChannelList() {
  const list = document.getElementById("channel-list");
  if (!list) {
    return;
  }
  list.textContent = "";

  for (const ch of state.channels) {
    const li = document.createElement("li");
    const btn = createEl(
      "button",
      `list-item-btn${ch.channel_id === state.activeChannelId ? " is-active" : ""}`,
    );
    btn.type = "button";
    btn.dataset.channelId = ch.channel_id;
    const top = createEl("div", "list-item-top");
    top.appendChild(createEl("strong", "", ch.title));
    top.appendChild(
      createEl("span", "pill", `${String(ch.post_count)} 篇`),
    );
    btn.appendChild(top);
    btn.appendChild(
      createEl(
        "span",
        "list-item-summary",
        ch.visibility === "public" ? "公开频道" : "受邀频道",
      ),
    );
    btn.addEventListener("click", () => {
      void selectChannel(ch.channel_id);
    });
    li.appendChild(btn);
    list.appendChild(li);
  }
}

function renderBookmarks() {
  const container = document.getElementById("bookmarks-list");
  if (!container) {
    return;
  }
  container.textContent = "";

  if (state.bookmarks.length === 0) {
    container.appendChild(
      createEl("p", "muted-small", "暂无收藏。点击上方任意帖子的「收藏引用」即可保存版本锁定引用。"),
    );
    return;
  }

  for (const bm of state.bookmarks) {
    const item = createEl("div", "bookmark-item");
    const info = createEl("div");
    info.appendChild(
      createEl("strong", "", bm.post_title ?? `${bm.post_id}@v${String(bm.version)}`),
    );
    info.appendChild(
      createEl(
        "p",
        "muted-small",
        `版本锁：${bm.post_id}@v${String(bm.version)} · 模式：${bm.mode} · ${bm.notice}`,
      ),
    );
    item.appendChild(info);
    item.appendChild(
      createEl(
        "span",
        `pill ${bm.accessible ? "pill-ready" : "pill-danger"}`,
        bm.accessible ? "引用有效" : "权限已失效",
      ),
    );
    container.appendChild(item);
  }
}

async function selectChannel(channelId) {
  state.activeChannelId = channelId;
  renderChannelList();

  const data = await apiRequest(
    `/v1/channels/${encodeURIComponent(channelId)}/posts`,
  );
  state.channelPosts = data.items;

  const titleEl = document.getElementById("active-channel-title");
  if (titleEl) {
    titleEl.textContent = data.channel.title;
  }

  const postsContainer = document.getElementById("channel-posts");
  if (!postsContainer) {
    return;
  }
  postsContainer.textContent = "";

  for (const post of data.items) {
    const card = createEl("article", "post-card");
    const header = createEl("div", "post-card-header");
    const left = createEl("div");
    left.appendChild(createEl("h3", "", post.title));
    left.appendChild(
      createEl(
        "p",
        "muted-small",
        `作者：${post.author_principal_id} · 版本 v${String(post.version)} · ${formatShortTime(post.published_at)}`,
      ),
    );

    const bmBtn = createEl("button", "btn btn-secondary", "收藏引用");
    bmBtn.type = "button";
    bmBtn.setAttribute("data-testid", "bookmark-post-btn");
    bmBtn.addEventListener("click", async () => {
      bmBtn.disabled = true;
      try {
        await apiRequest("/v1/bookmarks", {
          method: "POST",
          idempotencyKey: nextIdempotencyKey("bookmark"),
          body: {
            post_id: post.post_id,
            version: post.version,
            mode: "live_citation",
          },
        });
        showToast(`已收藏版本锁定引用：${post.title}`);
        const bmRes = await apiRequest("/v1/bookmarks");
        state.bookmarks = bmRes.items;
        renderBookmarks();
      } catch (err) {
        showToast(`收藏失败：${err.message}`);
      } finally {
        bmBtn.disabled = false;
      }
    });

    header.appendChild(left);
    header.appendChild(bmBtn);
    card.appendChild(header);
    card.appendChild(createEl("p", "message-body", post.body));
    postsContainer.appendChild(card);
  }
}

async function loadDiscoverView() {
  const [channelsRes, bookmarksRes] = await Promise.all([
    apiRequest("/v1/channels"),
    apiRequest("/v1/bookmarks"),
  ]);
  state.channels = channelsRes.items;
  state.bookmarks = bookmarksRes.items;
  renderBookmarks();

  if (
    !state.activeChannelId ||
    !state.channels.some((c) => c.channel_id === state.activeChannelId)
  ) {
    state.activeChannelId = state.channels[0]?.channel_id ?? null;
  }
  renderChannelList();
  if (state.activeChannelId) {
    await selectChannel(state.activeChannelId);
  }
}

/* ─── ME VIEW (SETUP WIZARD + LOCAL RUNNER PROBES + AGENTS) ──────────────── */

function renderSetupView(data) {
  state.setupData = data;
  const badge = document.getElementById("wizard-badge");
  if (badge) {
    badge.textContent = data.setup.header_badge;
    badge.classList.toggle(
      "is-ready",
      data.setup.assistant_stage === "conversational_agent_ready",
    );
  }

  const modePill = document.getElementById("deployment-mode-pill");
  if (modePill) {
    modePill.textContent =
      data.deployment_mode === "private" ? "私有化离线部署" : "SaaS 协作模式";
  }

  const runnerLine = document.getElementById("runner-status-line");
  if (runnerLine) {
    if (data.runner_online && data.runner_heartbeat) {
      runnerLine.textContent = `Runner 在线（设备 ${data.runner_heartbeat.device_id} · 最近心跳 ${formatShortTime(data.runner_heartbeat.last_heartbeat_at)}）`;
    } else if (data.runner_state === "paused_locally") {
      runnerLine.textContent = "Runner 已在本机暂停接单（paused_locally）";
    } else {
      runnerLine.textContent =
        "尚未检测到在线本机 Runner 心跳（device_offline）。请在本机启动 pnpm start:runner。";
    }
  }

  const rtContainer = document.getElementById("runtime-inspection-list");
  if (rtContainer) {
    rtContainer.textContent = "";
    if (!data.runtime_inspections || data.runtime_inspections.length === 0) {
      rtContainer.appendChild(
        createEl(
          "p",
          "muted-small",
          "当前无本机 CLI 运行时探测数据（等待 Runner 心跳上报 codex / claude / antigravity 真实探测结果）。",
        ),
      );
    } else {
      const table = createEl("table", "runtime-table");
      const thead = document.createElement("thead");
      const headRow = document.createElement("tr");
      for (const col of ["连接器", "真实状态", "已安装", "已登录", "版本与边界说明"]) {
        headRow.appendChild(createEl("th", "", col));
      }
      thead.appendChild(headRow);
      table.appendChild(thead);

      const tbody = document.createElement("tbody");
      for (const item of data.runtime_inspections) {
        const tr = document.createElement("tr");
        tr.appendChild(createEl("td", "", item.connector_id));

        const stateTd = document.createElement("td");
        const pillCls =
          item.state === "available"
            ? "pill pill-ready"
            : item.state === "needs_login"
              ? "pill pill-amber"
              : "pill pill-danger";
        stateTd.appendChild(createEl("span", pillCls, item.state));
        tr.appendChild(stateTd);

        tr.appendChild(
          createEl("td", "", item.runtime_installed ? "是" : "否"),
        );
        tr.appendChild(createEl("td", "", item.authenticated ? "是" : "否"));
        tr.appendChild(
          createEl(
            "td",
            "",
            `${item.runtime_version} · ${item.permission_boundary_note}`,
          ),
        );
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      rtContainer.appendChild(table);
    }
  }

  const checksGrid = document.getElementById("setup-checks-grid");
  if (checksGrid) {
    checksGrid.textContent = "";
    for (const check of Object.values(data.setup.checks)) {
      const card = createEl("div", "setup-check-card");
      const top = createEl("div", "list-item-top");
      top.appendChild(createEl("strong", "", check.key));
      top.appendChild(
        createEl(
          "span",
          `pill ${check.passed ? "pill-ready" : "pill-amber"}`,
          check.passed ? "已通过" : "未就绪",
        ),
      );
      card.appendChild(top);
      card.appendChild(createEl("p", "muted-small", check.summary));
      checksGrid.appendChild(card);
    }
  }
}

function renderAgentsList() {
  const container = document.getElementById("agent-list");
  if (!container) {
    return;
  }
  container.textContent = "";

  for (const agent of state.agents) {
    const card = createEl("div", "agent-card");
    const left = createEl("div");
    left.appendChild(
      createEl(
        "strong",
        "",
        `${agent.display_name}（职责 v${String(agent.duty_version)}）`,
      ),
    );
    left.appendChild(createEl("p", "muted-small", agent.duty_summary));
    left.appendChild(
      createEl(
        "p",
        "muted-small",
        `头像：${agent.avatar_ref} · 连接器：${agent.connector_id}`,
      ),
    );

    const right = createEl("div", "task-card-badges");
    right.appendChild(createEl("span", "pill", agent.default_permission_profile));
    right.appendChild(
      createEl(
        "span",
        `pill ${agent.connection_verified ? "pill-ready" : "pill-amber"}`,
        agent.connection_verified ? "连接已验证" : "待验证",
      ),
    );
    card.appendChild(left);
    card.appendChild(right);
    container.appendChild(card);
  }
}

async function loadMeView() {
  const [setupRes, agentsRes] = await Promise.all([
    apiRequest("/v1/setup"),
    apiRequest("/v1/agents"),
  ]);
  renderSetupView(setupRes);
  state.agents = agentsRes.items;
  renderAgentsList();
}

/* ─── GLOBAL SEARCH ───────────────────────────────────────────────────────── */

async function executeGlobalSearch(query) {
  const drawer = document.getElementById("search-results-drawer");
  const title = document.getElementById("search-results-title");
  const body = document.getElementById("search-results-body");
  if (!drawer || !title || !body) {
    return;
  }

  const trimmed = query.trim();
  if (trimmed.length === 0) {
    drawer.classList.add("hidden");
    return;
  }

  const qs = new URLSearchParams({ q: trimmed });
  const result = await apiRequest(`/v1/search?${qs.toString()}`);

  const hits = Array.isArray(result.hits) ? result.hits : [];
  const totalHits =
    typeof result.total_hits === "number" ? result.total_hits : hits.length;

  drawer.classList.remove("hidden");
  title.textContent = `检索 “${trimmed}” 共命中 ${String(totalHits)} 条授权记录`;
  body.textContent = "";

  if (hits.length === 0) {
    body.appendChild(createEl("p", "muted-small", "当前权限域内未命中匹配结果。"));
    return;
  }

  for (const hit of hits) {
    const row = createEl("button", "search-hit");
    row.type = "button";
    row.setAttribute("data-testid", "search-hit-item");
    const top = createEl("div", "list-item-top");
    top.appendChild(createEl("strong", "", hit.title));
    top.appendChild(createEl("span", "pill", hit.object_kind));
    row.appendChild(top);
    row.appendChild(createEl("span", "muted-small", hit.snippet));
    row.addEventListener("click", () => {
      drawer.classList.add("hidden");
      if (hit.conversation_id) {
        setActiveView("chat");
        void selectConversation(hit.conversation_id);
      } else if (hit.object_kind === "post") {
        setActiveView("discover");
      } else if (hit.object_kind === "agent") {
        setActiveView("me");
      }
    });
    body.appendChild(row);
  }
}

/* ─── WIRE DOM EVENTS & INITIALIZE ────────────────────────────────────────── */

function wireEvents() {
  for (const tab of document.querySelectorAll(".nav-tab")) {
    tab.addEventListener("click", () => {
      const targetView = tab.dataset.view;
      if (targetView) {
        setActiveView(targetView);
      }
    });
  }

  const chatInput = document.getElementById("chat-input");
  if (chatInput) {
    chatInput.addEventListener("input", () => {
      if (state.activeConversationId) {
        state.draftsByConversation.set(
          state.activeConversationId,
          chatInput.value,
        );
      }
    });
  }

  const composerForm = document.getElementById("chat-composer-form");
  if (composerForm) {
    composerForm.addEventListener("submit", async (evt) => {
      evt.preventDefault();
      if (!state.activeConversationId || !chatInput) {
        return;
      }
      const text = chatInput.value.trim();
      if (text.length === 0) {
        return;
      }
      const sendBtn = document.getElementById("chat-send-btn");
      if (sendBtn) {
        sendBtn.disabled = true;
      }
      try {
        await apiRequest(
          `/v1/conversations/${encodeURIComponent(state.activeConversationId)}/messages`,
          {
            method: "POST",
            idempotencyKey: nextIdempotencyKey("msg"),
            body: { body: text },
          },
        );
        chatInput.value = "";
        state.draftsByConversation.set(state.activeConversationId, "");
        await loadConversationsAndActiveChat();
      } catch (err) {
        showToast(`发送失败：${err.message}`);
      } finally {
        if (sendBtn) {
          sendBtn.disabled = false;
        }
      }
    });
  }

  const searchForm = document.getElementById("search-form");
  const searchInput = document.getElementById("global-search-input");
  let searchDebounceTimer = null;
  if (searchForm && searchInput) {
    searchInput.addEventListener("input", () => {
      if (searchDebounceTimer !== null) {
        clearTimeout(searchDebounceTimer);
      }
      searchDebounceTimer = setTimeout(() => {
        void executeGlobalSearch(searchInput.value);
      }, 200);
    });
    searchForm.addEventListener("submit", (evt) => {
      evt.preventDefault();
      if (searchDebounceTimer !== null) {
        clearTimeout(searchDebounceTimer);
        searchDebounceTimer = null;
      }
      void executeGlobalSearch(searchInput.value);
    });
  }

  const searchCloseBtn = document.getElementById("search-close-btn");
  if (searchCloseBtn) {
    searchCloseBtn.addEventListener("click", () => {
      const drawer = document.getElementById("search-results-drawer");
      if (drawer) {
        drawer.classList.add("hidden");
      }
    });
  }

  const reprobeBtn = document.getElementById("wizard-reprobe-btn");
  if (reprobeBtn) {
    reprobeBtn.addEventListener("click", async () => {
      reprobeBtn.disabled = true;
      try {
        const refreshed = await apiRequest("/v1/setup/reprobe", {
          method: "POST",
          body: {},
        });
        renderSetupView(refreshed);
        showToast("已完成本机环境重新检测");
      } catch (err) {
        showToast(`检测失败：${err.message}`);
      } finally {
        reprobeBtn.disabled = false;
      }
    });
  }

  const wizardPromptForm = document.getElementById("wizard-prompt-form");
  const wizardPromptInput = document.getElementById("wizard-prompt-input");
  const wizardPromptReply = document.getElementById("wizard-prompt-reply");
  if (wizardPromptForm && wizardPromptInput && wizardPromptReply) {
    wizardPromptForm.addEventListener("submit", async (evt) => {
      evt.preventDefault();
      const promptText = wizardPromptInput.value.trim();
      if (promptText.length === 0) {
        return;
      }
      try {
        const res = await apiRequest("/v1/setup/prompt", {
          method: "POST",
          body: { prompt: promptText },
        });
        wizardPromptReply.classList.remove("hidden");
        wizardPromptReply.textContent = `[${res.badge} · 确定性回复] ${res.deterministic_guidance}`;
      } catch (err) {
        showToast(`提问失败：${err.message}`);
      }
    });
  }

  const agentCreateForm = document.getElementById("agent-create-form");
  if (agentCreateForm) {
    agentCreateForm.addEventListener("submit", async (evt) => {
      evt.preventDefault();
      const nameInput = document.getElementById("agent-name-input");
      const dutyInput = document.getElementById("agent-duty-input");
      const profileSelect = document.getElementById("agent-profile-select");
      const connectorSelect = document.getElementById("agent-connector-select");
      const submitBtn = document.getElementById("agent-create-btn");
      if (!nameInput || !dutyInput || !profileSelect || !connectorSelect) {
        return;
      }
      if (submitBtn) {
        submitBtn.disabled = true;
      }
      try {
        await apiRequest("/v1/agents", {
          method: "POST",
          idempotencyKey: nextIdempotencyKey("agent"),
          body: {
            display_name: nameInput.value.trim(),
            duty_summary: dutyInput.value.trim(),
            default_permission_profile: profileSelect.value,
            connector_id: connectorSelect.value,
          },
        });
        nameInput.value = "";
        dutyInput.value = "";
        showToast("已创建轻量 Agent 助手");
        await loadMeView();
      } catch (err) {
        showToast(`创建失败：${err.message}`);
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
        }
      }
    });
  }
}

async function bootstrap() {
  wireEvents();
  try {
    const [setupRes] = await Promise.all([
      apiRequest("/v1/setup"),
      loadConversationsAndActiveChat(),
    ]);
    renderSetupView(setupRes);
  } catch (err) {
    showToast(`初始化失败：${err.message}`);
  }
}

window.addEventListener("DOMContentLoaded", () => {
  void bootstrap();
});
