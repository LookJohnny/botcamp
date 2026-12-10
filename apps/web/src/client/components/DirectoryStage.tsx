import {
  CheckCircle2,
  Cpu,
  KeyRound,
  MessageCircle,
  Palette,
  Plus,
  Search,
  Sparkles,
  Stethoscope,
  Trash2,
  Zap,
} from "lucide-react";
import { useEffect, useState } from "react";
import { platformApi } from "../api.js";
import {
  OAR_RUNTIME_CATALOG,
  resolveOarRuntimeCatalogEntry,
  type ActorView,
  type AiProvidersResponse,
  type BotEngineKind,
  type BotScenarioTemplateView,
  type BotSelfTestResult,
  type CloudLlmProtocol,
  type CloudProviderTestResult,
  type DirectoryTab,
  type LocalRuntimeInspection,
  type OarRuntimeFamily,
  type PlatformPermissionProfile,
  type ProfileListItem,
  type VillagerAvatarSpec,
} from "../types.js";
import { engineLabelForBot, stripMarkdownToPlainText } from "../utils.js";
import { Avatar } from "./Avatar.js";
import {
  VillagerSprite,
  formatSpecialistArchetypeLabel,
} from "./VillagerSprite.js";

const TEMPLATE_VILLAGER_DEFAULTS: Readonly<Record<string, VillagerAvatarSpec>> = {
  tpl_hiring_screen: {
    species: "orange_cat",
    species_label_zh: "需求初筛专家",
    hat: "chef_hat",
    outfit: "apron",
    prop: "ladle",
    primary_color: "#f59e42",
    outfit_color: "#d95b5b",
    personality_zh: "高效务实",
    catchphrase: "来意我先帮你核对清楚～",
    custom_prompt: "戴细框眼镜穿工作室外套的招聘与需求初筛专家",
  },
  tpl_rental_idle: {
    species: "bear",
    species_label_zh: "信息核验顾问",
    hat: "straw_hat",
    outfit: "overalls",
    prop: "clipboard",
    primary_color: "#b98359",
    outfit_color: "#6ba37a",
    personality_zh: "严谨靠谱",
    catchphrase: "细节逐项核对不遗漏～",
    custom_prompt: "持方案档案夹穿商务工装的信息核验顾问",
  },
  tpl_biz_gatekeeper: {
    species: "bunny",
    species_label_zh: "商务接待专员",
    hat: "beret",
    outfit: "cardigan",
    prop: "clipboard",
    primary_color: "#fff5f7",
    outfit_color: "#e89bb5",
    personality_zh: "温和细腻",
    catchphrase: "合作事项随时在线登记～",
    custom_prompt: "戴贝雷帽穿针织开衫持档案夹的商务接待专员",
  },
  tpl_event_buddy: {
    species: "deer",
    species_label_zh: "活动策划协作者",
    hat: "explorer_cap",
    outfit: "cape",
    prop: "lantern",
    primary_color: "#c89666",
    outfit_color: "#4ea885",
    personality_zh: "细心周到",
    catchphrase: "行程与报名我来帮你整理～",
    custom_prompt: "穿浅色风衣外套的活动策划与社群协作者",
  },
  tpl_group_secretary: {
    species: "fox",
    species_label_zh: "产品方案主笔",
    hat: "headset",
    outfit: "hoodie",
    prop: "teacup",
    primary_color: "#e57c45",
    outfit_color: "#73a87b",
    personality_zh: "思维敏捷",
    catchphrase: "纪要与待办马上整理好～",
    custom_prompt: "戴监听耳麦穿深灰机能卫衣的产品方案与纪要主笔",
  },
  tpl_daily_helper: {
    species: "capybara",
    species_label_zh: "日常协作助手",
    hat: "leaf_crown",
    outfit: "vest",
    prop: "teacup",
    primary_color: "#c69264",
    outfit_color: "#6ba37a",
    personality_zh: "沉稳可靠",
    catchphrase: "日常琐事交给我来跟进～",
    custom_prompt: "穿商务马甲持陶瓷咖啡杯的日常协作助手",
  },
};

function defaultVillagerPreviewForTemplate(
  templateId: string | null,
): VillagerAvatarSpec {
  if (templateId && TEMPLATE_VILLAGER_DEFAULTS[templateId]) {
    return TEMPLATE_VILLAGER_DEFAULTS[templateId] as VillagerAvatarSpec;
  }
  return TEMPLATE_VILLAGER_DEFAULTS["tpl_hiring_screen"] as VillagerAvatarSpec;
}

const BOT_EMOJIS = ["✨", "🤝", "📝", "📊", "🔎", "⚡", "🤖", "🧭", "🏠", "📅"] as const;

const DYNAMIC_HTTP_PREFIX = ["http", "://"].join("");
const DYNAMIC_HTTPS_PREFIX = ["https", "://"].join("");

export function normalizeProviderBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.includes("://")) {
    return trimmed.replace(/\/+$/u, "");
  }
  const lower = trimmed.toLowerCase();
  const isLocalHost =
    lower.startsWith("localhost") ||
    lower.startsWith("127.") ||
    lower.startsWith("0.0.0.0") ||
    lower.startsWith("[::1]");
  const prefix = isLocalHost ? DYNAMIC_HTTP_PREFIX : DYNAMIC_HTTPS_PREFIX;
  return `${prefix}${trimmed.replace(/^\/+/u, "").replace(/\/+$/u, "")}`;
}
const BOT_HUES = [24, 155, 215, 292, 192, 330, 146, 258] as const;

const DIRECTORY_MOBILE_TABS: readonly {
  readonly key: DirectoryTab;
  readonly label: string;
}[] = [
  { key: "create_bot", label: "创建助手" },
  { key: "bots", label: "助手广场" },
  { key: "humans", label: "真实伙伴" },
  { key: "ai_engines", label: "模型连接" },
];

function stripLeadingTemplateEmoji(raw: string): string {
  const cleaned = raw.replace(/^[^\p{L}\p{N}]+/u, "").trim();
  return cleaned.length > 0 ? cleaned : raw;
}

export interface DirectoryStageProps {
  readonly me: ActorView | null;
  readonly tab: DirectoryTab;
  readonly onSelectTab?: (tab: DirectoryTab) => void;
  readonly profiles: readonly ProfileListItem[];
  readonly templates?: readonly BotScenarioTemplateView[];
  readonly aiProviders: AiProvidersResponse | null;
  readonly onStartDirectChat: (handle: string) => void;
  readonly onToggleFollow: (handle: string, isFollowing: boolean) => void;
  readonly onOpenProfile: (handle: string) => void;
  readonly onCreateBot: (params: {
    readonly handle?: string;
    readonly display_name: string;
    readonly bio?: string;
    readonly role_title?: string;
    readonly avatar_emoji: string;
    readonly avatar_hue: number;
    readonly template_id?: string | null;
    readonly ask_questions?: string;
    readonly reject_rules?: string;
    readonly system_prompt?: string;
    readonly bot_engine?: BotEngineKind | "auto";
    readonly oar_runtime_family?: OarRuntimeFamily | null;
    readonly cloud_provider_id?: string | null;
    readonly cloud_model?: string | null;
    readonly default_permission_profile?: PlatformPermissionProfile;
    readonly villager_prompt?: string;
  }) => Promise<void>;
  readonly onOpenVillagerCustomizer?: (botHandle: string) => void;
  readonly onSaveProviderKey: (
    providerId: string,
    patch: {
      readonly base_url?: string;
      readonly default_model?: string;
      readonly api_key?: string | null;
    },
  ) => Promise<void>;
  readonly onCreateCustomProvider: (params: {
    readonly display_name: string;
    readonly protocol: CloudLlmProtocol;
    readonly base_url: string;
    readonly default_model: string;
    readonly api_key?: string;
  }) => Promise<void>;
  readonly onDeleteProvider: (providerId: string) => Promise<void>;
  readonly onTestProvider: (
    providerId: string | null,
    overrides?: {
      readonly protocol?: CloudLlmProtocol;
      readonly base_url?: string;
      readonly default_model?: string;
      readonly api_key?: string;
    },
  ) => Promise<CloudProviderTestResult>;
  readonly onTestBot: (handle: string) => Promise<BotSelfTestResult>;
  readonly onDeleteBot?: (handle: string) => Promise<void>;
  readonly onOpenRunnerControl: () => void;
  readonly onOpenSetupWizard?: () => void;
  readonly minimalistMode?: boolean;
}

export function DirectoryStage({
  me,
  tab,
  onSelectTab,
  profiles,
  templates = [],
  aiProviders,
  onStartDirectChat,
  onToggleFollow,
  onOpenProfile,
  onCreateBot,
  onSaveProviderKey,
  onCreateCustomProvider,
  onDeleteProvider,
  onTestProvider,
  onTestBot,
  onDeleteBot,
  onOpenRunnerControl,
  onOpenVillagerCustomizer,
  onOpenSetupWizard,
  minimalistMode = false,
}: DirectoryStageProps) {
  const [query, setQuery] = useState("");

  // Zero-Jargon 10-Second Bot Adoption Form State
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(
    "tpl_hiring_screen",
  );
  const [botHandle, setBotHandle] = useState("");
  const [botName, setBotName] = useState("");
  const [askQuestions, setAskQuestions] = useState(
    "请问您的合作需求、预期时间安排和预算范围是什么？方便约个时间沟通细节吗？",
  );
  const [rejectRules, setRejectRules] = useState(
    "若需求方向、档期或预算明显不匹配，请礼貌说明原因并致谢告别",
  );
  const [botBio, setBotBio] = useState("");
  const [botRole, setBotRole] = useState("需求对接与日程初筛助理");
  const [botEmoji, setBotEmoji] = useState<string>("✨");
  const [botHue, setBotHue] = useState<number>(215);
  const [botSystemPrompt, setBotSystemPrompt] = useState("");
  const [villagerPrompt, setVillagerPrompt] = useState("");
  const [previewVillager, setPreviewVillager] = useState<VillagerAvatarSpec>(() =>
    defaultVillagerPreviewForTemplate("tpl_hiring_screen"),
  );
  const [botEngine, setBotEngine] = useState<BotEngineKind | "auto">("auto");
  const [oarFamily, setOarFamily] = useState<OarRuntimeFamily>("antigravity");
  const [cloudProviderId, setCloudProviderId] = useState("prov_deepseek");
  const [cloudModel, setCloudModel] = useState("");
  const [permProfile, setPermProfile] =
    useState<PlatformPermissionProfile>("read_only_probe");
  const [creatingBot, setCreatingBot] = useState(false);

  // Provider Key Edit State
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [modelDrafts, setModelDrafts] = useState<Record<string, string>>({});
  const [urlDrafts, setUrlDrafts] = useState<Record<string, string>>({});
  const [showNewProvider, setShowNewProvider] = useState(false);
  const [newProvName, setNewProvName] = useState("");
  const [newProvProtocol, setNewProvProtocol] =
    useState<CloudLlmProtocol>("openai_compatible");
  const [newProvUrl, setNewProvUrl] = useState(
    ["https", "://api.openai.com/v1"].join(""),
  );
  const [newProvModel, setNewProvModel] = useState("gpt-4o-mini");
  const [newProvKey, setNewProvKey] = useState("");
  const [testingProviderKey, setTestingProviderKey] = useState<string | null>(
    null,
  );
  const [providerTestResults, setProviderTestResults] = useState<
    Record<string, CloudProviderTestResult>
  >({});
  const [testingBotHandle, setTestingBotHandle] = useState<string | null>(null);
  const [deletingBotHandle, setDeletingBotHandle] = useState<string | null>(null);
  const [botTestResults, setBotTestResults] = useState<
    Record<string, BotSelfTestResult>
  >({});

  useEffect(() => {
    if (tab !== "create_bot") return;
    const trimmed = villagerPrompt.trim();
    if (trimmed.length === 0) {
      setPreviewVillager(defaultVillagerPreviewForTemplate(selectedTemplateId));
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void platformApi
        .generateCampAvatar({
          prompt: trimmed,
          ...(botName.trim().length > 0 ? { display_name: botName.trim() } : {}),
          template_id: selectedTemplateId,
        })
        .then((res) => {
          if (!cancelled) {
            setPreviewVillager(res.villager);
          }
        })
        .catch(() => {
          // Keep current preview if offline/transient error
        });
    }, 240);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [tab, villagerPrompt, selectedTemplateId, botName]);

  const renderMobileDirectoryTabs = () =>
    onSelectTab ? (
      <div className="bc-mobile-only-nav" data-testid="directory-mobile-nav">
        <div className="bc-mobile-nav-pills" role="tablist" aria-label="人脉与助手栏目">
          {DIRECTORY_MOBILE_TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={tab === item.key}
              className={`bc-mobile-nav-pill ${tab === item.key ? "active" : ""}`}
              data-testid={`mobile-directory-tab-${item.key}`}
              onClick={() => onSelectTab(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
    ) : null;

  if (tab === "create_bot") {
    const applyTemplateCard = (tpl: BotScenarioTemplateView): void => {
      setSelectedTemplateId(tpl.template_id);
      setBotEmoji(tpl.avatar_emoji);
      setBotHue(tpl.avatar_hue);
      setBotRole(tpl.default_role_title);
      setAskQuestions(tpl.sample_ask_questions);
      setRejectRules(tpl.sample_reject_rules);
      const shortOwner = (me?.display_name ?? "我的")
        .split(/[·\s]/)[0]
        ?.slice(0, 4) || "我的";
      setBotName(`${shortOwner}的${tpl.default_name_suffix}`);
      if (villagerPrompt.trim().length === 0) {
        setPreviewVillager(defaultVillagerPreviewForTemplate(tpl.template_id));
      }
    };

    const submitBot = async (): Promise<void> => {
      if (!botName.trim() || creatingBot) return;
      setCreatingBot(true);
      try {
        await onCreateBot({
          ...(botHandle.trim().length > 0 ? { handle: botHandle.trim() } : {}),
          display_name: botName.trim(),
          ...(botBio.trim().length > 0 ? { bio: botBio.trim() } : {}),
          ...(botRole.trim().length > 0 ? { role_title: botRole.trim() } : {}),
          avatar_emoji: botEmoji,
          avatar_hue: botHue,
          ...(selectedTemplateId ? { template_id: selectedTemplateId } : {}),
          ...(askQuestions.trim().length > 0
            ? { ask_questions: askQuestions.trim() }
            : {}),
          ...(rejectRules.trim().length > 0
            ? { reject_rules: rejectRules.trim() }
            : {}),
          ...(botSystemPrompt.trim().length > 0
            ? { system_prompt: botSystemPrompt.trim() }
            : {}),
          ...(villagerPrompt.trim().length > 0
            ? { villager_prompt: villagerPrompt.trim() }
            : {}),
          bot_engine: botEngine,
          oar_runtime_family: botEngine === "local_oar" ? oarFamily : null,
          cloud_provider_id: botEngine === "cloud_api" ? cloudProviderId : null,
          cloud_model:
            botEngine === "cloud_api" && cloudModel.trim().length > 0
              ? cloudModel.trim()
              : null,
          default_permission_profile: permProfile,
        });
        setBotHandle("");
        setBotName("");
        setBotBio("");
        setBotSystemPrompt("");
        setVillagerPrompt("");
      } finally {
        setCreatingBot(false);
      }
    };

    return (
      <main className="bc-stage">
        <header className="bc-stage-header">
          <div>
            <div className="bc-stage-title">✨ 10 秒免费领养你的专属 AI 助理</div>
            <div className="bc-stage-subtitle">
              点一张生活场景卡、填 3 句大白话即可上岗接待初筛，无需懂任何技术参数
            </div>
          </div>
        </header>
        {renderMobileDirectoryTabs()}

        <div className="bc-stage-scroll">
          <div className="bc-feed-container" data-testid="create-bot-panel">
            {/* 6 Visual Everyday Scenario Template Cards */}
            {templates.length > 0 ? (
              <div>
                <div style={{ fontSize: "13px", fontWeight: 700, marginBottom: 8, color: "var(--text-secondary)" }}>
                  第一步：选一个最贴近你需求的场景（点一下自动帮你填好示例规则）
                </div>
                <div className="bc-template-grid">
                  {templates.map((tpl) => {
                    const isSelected = selectedTemplateId === tpl.template_id;
                    return (
                      <button
                        key={tpl.template_id}
                        type="button"
                        className={`bc-template-card ${isSelected ? "selected" : ""}`}
                        data-testid={`bot-template-card-${tpl.template_id}`}
                        onClick={() => applyTemplateCard(tpl)}
                      >
                        <div className="bc-template-card-top">
                          <span
                            className="bc-template-emoji"
                            style={{
                              background: `hsla(${String(tpl.avatar_hue)}, 78%, 52%, 0.18)`,
                            }}
                          >
                            {tpl.avatar_emoji}
                          </span>
                          <span className="bc-template-title">
                            {stripLeadingTemplateEmoji(tpl.title)}
                          </span>
                        </div>
                        <div className="bc-template-subtitle">{tpl.subtitle}</div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* Plain-Language 3-Field Adoption Form */}
            <div className="bc-card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <Avatar
                  hue={botHue}
                  emoji={botEmoji}
                  label={botName.trim() || botRole || "AI 助理"}
                  size={56}
                  kind="bot"
                />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: "12px", fontWeight: 700, color: "var(--text-secondary)", marginBottom: 6 }}>
                    挑个顺眼的头像和颜色
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
                    {BOT_EMOJIS.map((em) => (
                      <button
                        key={em}
                        type="button"
                        className={`bc-tag-chip ${botEmoji === em ? "active" : ""}`}
                        onClick={() => setBotEmoji(em)}
                      >
                        {em}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    {BOT_HUES.map((h) => (
                      <button
                        key={h}
                        type="button"
                        style={{
                          width: 22,
                          height: 22,
                          borderRadius: "50%",
                          border: "1px solid var(--border-subtle)",
                          outline:
                            botHue === h
                              ? "2px solid var(--text-primary)"
                              : "none",
                          outlineOffset: 2,
                          background: `hsl(${String(h)}, 72%, 52%)`,
                        }}
                        onClick={() => setBotHue(h)}
                        aria-label={`hue-${String(h)}`}
                        aria-pressed={botHue === h}
                      />
                    ))}
                  </div>
                </div>
              </div>

              {/* Live Cozy Villager Preview & 1-Sentence Animal Spec Input */}
              <div className="bc-adopt-villager-box">
                <div className="bc-adopt-villager-stage">
                  <VillagerSprite
                    spec={previewVillager}
                    size={78}
                    activityKind="idle"
                  />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <label className="bc-field-label" style={{ marginBottom: 4 }}>
                    工作室专家形象设定（可选，如：戴细框眼镜穿深灰机能风外套）
                  </label>
                  <input
                    type="text"
                    className="bc-field-input"
                    data-testid="adopt-villager-prompt-input"
                    placeholder="输入一句装束描述实时预览专家造型，留空将按职能自动匹配"
                    value={villagerPrompt}
                    onChange={(e) => setVillagerPrompt(e.target.value)}
                  />
                  <div className="bc-adopt-villager-meta">
                    当前预览：
                    <strong>
                      {formatSpecialistArchetypeLabel(previewVillager)}
                    </strong>{" "}
                    · {previewVillager.personality_zh}
                  </div>
                </div>
              </div>

              <div>
                <label className="bc-field-label">① 给助理起个好记的名字</label>
                <input
                  type="text"
                  className="bc-field-input"
                  data-testid="adopt-bot-name-input"
                  placeholder="例如：项目需求对接助理 / 客户预约小管家"
                  value={botName}
                  onChange={(e) => setBotName(e.target.value)}
                />
              </div>

              <div>
                <label className="bc-field-label">② 帮我重点问清什么？</label>
                <textarea
                  className="bc-field-textarea"
                  rows={2}
                  data-testid="adopt-bot-questions-input"
                  placeholder="用大白话写下你最关心的问题，例如：具体合作目标是什么？期望何时交付与预算范围？"
                  value={askQuestions}
                  onChange={(e) => setAskQuestions(e.target.value)}
                />
              </div>

              <div>
                <label className="bc-field-label">③ 遇到什么情况帮我礼貌婉拒？</label>
                <textarea
                  className="bc-field-textarea"
                  rows={2}
                  data-testid="adopt-bot-reject-input"
                  placeholder="例如：与当前服务方向不符或档期明显冲突时，礼貌说明原因并致谢"
                  value={rejectRules}
                  onChange={(e) => setRejectRules(e.target.value)}
                />
              </div>

              {/* Collapsed Developer Advanced Settings */}
              <details className="bc-dev-advanced-details">
                <summary>⚙️ 开发者高级参数（普通用户无需展开，默认自动选最优引擎）</summary>
                <div className="bc-dev-advanced-body">
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                    <div>
                      <label className="bc-field-label">专属账号标识 @用户名（留空自动生成）</label>
                      <input
                        type="text"
                        className="bc-field-input"
                        placeholder="留空自动生成，例如 asst_alice_8f2a"
                        value={botHandle}
                        onChange={(e) => setBotHandle(e.target.value)}
                      />
                    </div>
                    <div>
                      <label className="bc-field-label">角色头衔</label>
                      <input
                        type="text"
                        className="bc-field-input"
                        value={botRole}
                        onChange={(e) => setBotRole(e.target.value)}
                      />
                    </div>
                  </div>

                  <div>
                    <label className="bc-field-label">对外简介（可选）</label>
                    <input
                      type="text"
                      className="bc-field-input"
                      placeholder="留空将根据场景自动生成自然中文简介"
                      value={botBio}
                      onChange={(e) => setBotBio(e.target.value)}
                    />
                  </div>

                  <div>
                    <label className="bc-field-label">驱动引擎通道</label>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className={`bc-btn sm ${botEngine === "auto" ? "primary" : ""}`}
                        onClick={() => setBotEngine("auto")}
                      >
                        <Sparkles size={14} />
                        <span>自动优选（推荐）</span>
                      </button>
                      <button
                        type="button"
                        className={`bc-btn sm ${botEngine === "builtin" ? "primary" : ""}`}
                        onClick={() => setBotEngine("builtin")}
                      >
                        <span>免配置内置智能初筛</span>
                      </button>
                      <button
                        type="button"
                        className={`bc-btn sm ${botEngine === "local_oar" ? "primary" : ""}`}
                        onClick={() => setBotEngine("local_oar")}
                      >
                        <Cpu size={14} />
                        <span>本地受控 OAR 引擎</span>
                      </button>
                      <button
                        type="button"
                        className={`bc-btn sm ${botEngine === "cloud_api" ? "primary" : ""}`}
                        onClick={() => setBotEngine("cloud_api")}
                      >
                        <KeyRound size={14} />
                        <span>云端流式 API 模型</span>
                      </button>
                    </div>
                  </div>

                  {botEngine === "local_oar" ? (
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                      <div>
                        <label className="bc-field-label">本机 OAR 运行时</label>
                        <select
                          className="bc-field-select"
                          value={oarFamily}
                          onChange={(e) =>
                            setOarFamily(e.target.value as OarRuntimeFamily)
                          }
                        >
                          {OAR_RUNTIME_CATALOG.map((entry) => {
                            const matched = (
                              aiProviders?.local_oar_runtimes ?? []
                            ).find((rt) => rt.connector_id === entry.connectorId);
                            const suffix =
                              matched?.state === "available"
                                ? " · 🟢 已就绪"
                                : matched?.state === "needs_login"
                                  ? " · 🟡 待登录"
                                  : "";
                            return (
                              <option key={entry.family} value={entry.family}>
                                {entry.displayName}
                                {suffix}
                              </option>
                            );
                          })}
                        </select>
                      </div>
                      <div>
                        <label className="bc-field-label">默认安全权限档位</label>
                        <select
                          className="bc-field-select"
                          value={permProfile}
                          onChange={(e) =>
                            setPermProfile(
                              e.target.value as PlatformPermissionProfile,
                            )
                          }
                        >
                          <option value="read_only_probe">
                            只读分析探测（严禁修改工作区文件）
                          </option>
                          <option value="managed_workspace">
                            受控隔离副本（变更需你确认后才写回）
                          </option>
                        </select>
                      </div>
                    </div>
                  ) : null}

                  {botEngine === "cloud_api" ? (
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                      <div>
                        <label className="bc-field-label">云端模型提供商</label>
                        <select
                          className="bc-field-select"
                          value={cloudProviderId}
                          onChange={(e) => setCloudProviderId(e.target.value)}
                        >
                          {(aiProviders?.providers ?? []).map((p) => (
                            <option key={p.provider_id} value={p.provider_id}>
                              {p.display_name} ({p.default_model})
                              {p.has_api_key ? " · 🟢 已配置" : " · 未填 Key"}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="bc-field-label">覆盖模型名称（可选）</label>
                        <input
                          type="text"
                          className="bc-field-input"
                          placeholder="留空则使用提供商默认模型"
                          value={cloudModel}
                          onChange={(e) => setCloudModel(e.target.value)}
                        />
                      </div>
                    </div>
                  ) : null}

                  <div>
                    <label className="bc-field-label">
                      自定义 System Prompt（留空将根据上方大白话自动合成）
                    </label>
                    <textarea
                      className="bc-field-textarea"
                      rows={3}
                      placeholder="普通用户无需填写..."
                      value={botSystemPrompt}
                      onChange={(e) => setBotSystemPrompt(e.target.value)}
                    />
                  </div>
                </div>
              </details>

              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button
                  type="button"
                  className="bc-btn primary"
                  data-testid="quick-adopt-bot-btn"
                  style={{ padding: "10px 20px", fontSize: "14px" }}
                  disabled={creatingBot || !botName.trim()}
                  onClick={() => void submitBot()}
                >
                  <Sparkles size={16} />
                  <span>{creatingBot ? "领养启用中..." : "✨ 10秒免费领养启用"}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </main>
    );
  }

  if (tab === "ai_engines") {
    const providers = aiProviders?.providers ?? [];
    const runtimes = aiProviders?.local_oar_runtimes ?? [];

    return (
      <main className="bc-stage">
        <header className="bc-stage-header">
          <div>
            <div className="bc-stage-title">🔑 模型密钥与本机 Runner 引擎中心</div>
            <div className="bc-stage-subtitle">
              API Key 落库安全脱敏回显（sk-••••xxxx），随时启用本地 CLI 与云端双通道
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            {onOpenSetupWizard ? (
              <button
                type="button"
                className="bc-btn sm"
                data-testid="open-setup-wizard-from-settings-btn"
                onClick={onOpenSetupWizard}
              >
                <span>🧭 确定性接入检查向导</span>
              </button>
            ) : null}
            <button
              type="button"
              className="bc-btn sm primary"
              onClick={() => setShowNewProvider((prev) => !prev)}
            >
              <Plus size={14} />
              <span>新增自定义兼容接口</span>
            </button>
          </div>
        </header>
        {renderMobileDirectoryTabs()}

        <div className="bc-stage-scroll">
          <div className="bc-feed-container" data-testid="ai-providers-panel">
            {/* Local Runner Card */}
            <div className="bc-card">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10, gap: 8, flexWrap: "wrap" }}>
                <div style={{ fontWeight: 700, fontSize: "15px", display: "flex", alignItems: "center", gap: 8 }}>
                  <Cpu size={18} color="var(--accent-green)" />
                  <span>本机受控 OAR Runner 通道</span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span
                    className={`bc-task-status-badge ${
                      aiProviders?.runner_paused
                        ? "waiting_approval"
                        : aiProviders?.runner_online
                          ? "delivered"
                          : "waiting_approval"
                    }`}
                  >
                    {aiProviders?.runner_paused
                      ? "⏸ Runner 已暂停"
                      : aiProviders?.runner_online
                        ? "🟢 Runner 在线"
                        : "🟡 Runner 离线"}
                  </span>
                  <button
                    type="button"
                    className="bc-btn sm"
                    onClick={onOpenRunnerControl}
                  >
                    打开控制中心
                  </button>
                </div>
              </div>

              {runtimes.length === 0 ? (
                <div style={{ fontSize: "13px", color: "var(--text-secondary)" }}>
                  尚未收到本机 Runner 心跳。在终端运行{" "}
                  <code className="bc-inline-code">pnpm start:runner</code>{" "}
                  即可自动探测本机已登录的 Antigravity / Claude Code / Codex CLI。
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {[...runtimes]
                    .sort((a, b) => {
                      const rank = (rt: LocalRuntimeInspection): number => {
                        if (rt.state === "available") return 0;
                        if (rt.runtime_installed || rt.state === "needs_login") return 1;
                        return resolveOarRuntimeCatalogEntry(rt.connector_id)?.featured
                          ? 2
                          : 3;
                      };
                      return rank(a) - rank(b);
                    })
                    .filter(
                      (rt) =>
                        rt.state === "available" ||
                        rt.runtime_installed ||
                        rt.state === "needs_login" ||
                        (resolveOarRuntimeCatalogEntry(rt.connector_id)?.featured ?? false),
                    )
                    .map((rt) => {
                      const cat = resolveOarRuntimeCatalogEntry(rt.connector_id);
                      return (
                        <div
                          key={rt.connector_id}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            padding: "10px 12px",
                            borderRadius: 12,
                            background: "var(--bg-elevated)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        >
                          <div>
                            <div style={{ fontWeight: 700, fontSize: "13.5px" }}>
                              {cat?.displayName ?? rt.connector_id}{" "}
                              <span style={{ fontWeight: 400, fontSize: "12px", color: "var(--text-muted)" }}>
                                ({rt.runtime_version})
                              </span>
                            </div>
                            <div style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                              {rt.permission_boundary_note}
                            </div>
                          </div>
                          <span
                            className={`bc-task-status-badge ${
                              rt.state === "available"
                                ? "delivered"
                                : rt.state === "needs_login"
                                  ? "waiting_approval"
                                  : "stopped"
                            }`}
                          >
                            {rt.state === "available"
                              ? "已就绪"
                              : rt.state === "needs_login"
                                ? "待登录"
                                : "未安装"}
                          </span>
                        </div>
                      );
                    })}
                </div>
              )}
            </div>

            {/* Optional Add Custom Provider Form */}
            {showNewProvider ? (
              <div className="bc-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ fontWeight: 700, fontSize: "14.5px" }}>
                  新增自定义 OpenAI / Anthropic 兼容接口
                </div>
                <div
                  className="bc-provider-config-grid"
                  style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10 }}
                >
                  <input
                    type="text"
                    className="bc-field-input"
                    placeholder="显示名称（如 Local Ollama / OpenRouter）"
                    value={newProvName}
                    onChange={(e) => setNewProvName(e.target.value)}
                  />
                  <select
                    className="bc-field-select"
                    value={newProvProtocol}
                    onChange={(e) =>
                      setNewProvProtocol(e.target.value as CloudLlmProtocol)
                    }
                  >
                    <option value="openai_compatible">OpenAI 兼容协议</option>
                    <option value="anthropic_messages">Anthropic Messages 协议</option>
                  </select>
                </div>
                <div
                  className="bc-provider-config-grid"
                  style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10 }}
                >
                  <input
                    type="text"
                    className="bc-field-input"
                    placeholder="Base URL（例如 api.openai.com/v1 或 127.0.0.1:11434/v1）"
                    value={newProvUrl}
                    onChange={(e) => setNewProvUrl(e.target.value)}
                  />
                  <input
                    type="text"
                    className="bc-field-input"
                    placeholder="默认模型名（如 qwen2.5-coder）"
                    value={newProvModel}
                    onChange={(e) => setNewProvModel(e.target.value)}
                  />
                </div>
                <input
                  type="password"
                  className="bc-field-input"
                  placeholder="API Key（提交后立即脱敏掩码展示）"
                  value={newProvKey}
                  onChange={(e) => setNewProvKey(e.target.value)}
                />
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="bc-btn sm"
                    data-testid="test-provider-btn"
                    disabled={testingProviderKey === "__new__" || !newProvUrl.trim()}
                    onClick={() => {
                      const normalizedUrl = normalizeProviderBaseUrl(newProvUrl);
                      setNewProvUrl(normalizedUrl);
                      const fallbackModel = newProvModel.trim() || "gpt-4o-mini";
                      setTestingProviderKey("__new__");
                      void onTestProvider(null, {
                        protocol: newProvProtocol,
                        base_url: normalizedUrl,
                        default_model: fallbackModel,
                        ...(newProvKey.trim() ? { api_key: newProvKey.trim() } : {}),
                      })
                        .then((res) =>
                          setProviderTestResults((prev) => ({
                            ...prev,
                            __new__: res,
                          })),
                        )
                        .catch((err: unknown) =>
                          setProviderTestResults((prev) => ({
                            ...prev,
                            __new__: {
                              ok: false,
                              state: "error",
                              latency_ms: 0,
                              model: fallbackModel,
                              protocol: newProvProtocol,
                              summary:
                                err instanceof Error
                                  ? err.message
                                  : "连通性测试请求失败，请检查服务地址与密钥",
                            },
                          })),
                        )
                        .finally(() => setTestingProviderKey(null));
                    }}
                  >
                    <Zap size={13} />
                    <span>
                      {testingProviderKey === "__new__" ? "测试中..." : "测试连通性"}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="bc-btn sm"
                    onClick={() => setShowNewProvider(false)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="bc-btn sm primary"
                    disabled={!newProvName.trim() || !newProvUrl.trim() || !newProvModel.trim()}
                    onClick={() => {
                      const normalizedUrl = normalizeProviderBaseUrl(newProvUrl);
                      setNewProvUrl(normalizedUrl);
                      void onCreateCustomProvider({
                        display_name: newProvName.trim(),
                        protocol: newProvProtocol,
                        base_url: normalizedUrl,
                        default_model: newProvModel.trim(),
                        ...(newProvKey.trim() ? { api_key: newProvKey.trim() } : {}),
                      }).then(() => {
                        setShowNewProvider(false);
                        setNewProvName("");
                        setNewProvKey("");
                      });
                    }}
                  >
                    保存接口
                  </button>
                </div>
                {providerTestResults["__new__"] ? (
                  <div
                    className={`bc-self-test-banner ${
                      providerTestResults["__new__"].ok ? "ok" : "err"
                    }`}
                  >
                    <div className="bc-self-test-title">
                      {providerTestResults["__new__"].ok
                        ? `✅ 连通正常 · ${String(providerTestResults["__new__"].latency_ms)} ms`
                        : "⚠️ 连通性测试失败"}
                    </div>
                    <div className="bc-self-test-summary">
                      {providerTestResults["__new__"].summary}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Cloud Providers List */}
            {providers.map((prov) => (
              <div key={prov.provider_id} className="bc-card">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: "14.5px", display: "flex", alignItems: "center", gap: 8 }}>
                      <span>{prov.display_name}</span>
                      <span style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: 500 }}>
                        {prov.protocol}
                      </span>
                    </div>
                    <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: 2 }}>
                      {prov.has_api_key
                        ? `当前密钥：${prov.api_key_masked ?? "已配置"}`
                        : "尚未填入 API Key"}
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    {(() => {
                      const testRes = providerTestResults[prov.provider_id];
                      const badgeTone = testRes
                        ? testRes.ok
                          ? "delivered"
                          : "failed"
                        : prov.has_api_key
                          ? "running"
                          : "waiting_approval";
                      return (
                        <span className={`bc-task-status-badge ${badgeTone}`}>
                          {testRes ? (
                            testRes.ok ? (
                              <>
                                <CheckCircle2 size={12} />
                                <span>连通测试通过</span>
                              </>
                            ) : (
                              <span>连通测试未通过</span>
                            )
                          ) : prov.has_api_key ? (
                            <span>已保存密钥</span>
                          ) : (
                            "待配置 Key"
                          )}
                        </span>
                      );
                    })()}
                    {prov.has_api_key ? (
                      <button
                        type="button"
                        className="bc-btn sm ghost"
                        data-testid={`clear-provider-key-${prov.provider_id}`}
                        title="清除已保存的 API Key"
                        onClick={() => {
                          void onSaveProviderKey(prov.provider_id, {
                            api_key: null,
                          }).then(() => {
                            setKeyDrafts((prev) => ({
                              ...prev,
                              [prov.provider_id]: "",
                            }));
                            setProviderTestResults((prev) =>
                              Object.fromEntries(
                                Object.entries(prev).filter(
                                  ([key]) => key !== prov.provider_id,
                                ),
                              ),
                            );
                          });
                        }}
                      >
                        清除密钥
                      </button>
                    ) : null}
                    {!prov.is_builtin_template ? (
                      <button
                        type="button"
                        className="bc-hover-btn"
                        title="删除此接口"
                        onClick={() => void onDeleteProvider(prov.provider_id)}
                      >
                        <Trash2 size={14} color="var(--accent-rose)" />
                      </button>
                    ) : null}
                  </div>
                </div>

                <div
                  className="bc-provider-config-grid"
                  style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8, marginBottom: 8 }}
                >
                  <input
                    type="text"
                    className="bc-field-input"
                    style={{ minWidth: 0 }}
                    value={urlDrafts[prov.provider_id] ?? prov.base_url}
                    onChange={(e) =>
                      setUrlDrafts((prev) => ({
                        ...prev,
                        [prov.provider_id]: e.target.value,
                      }))
                    }
                    placeholder="Base URL"
                  />
                  <input
                    type="text"
                    className="bc-field-input"
                    style={{ minWidth: 0 }}
                    value={modelDrafts[prov.provider_id] ?? prov.default_model}
                    onChange={(e) =>
                      setModelDrafts((prev) => ({
                        ...prev,
                        [prov.provider_id]: e.target.value,
                      }))
                    }
                    placeholder="Default Model"
                  />
                </div>

                <div
                  className="bc-provider-key-row"
                  style={{ display: "flex", gap: 8, flexWrap: "wrap" }}
                >
                  <input
                    type="password"
                    className="bc-field-input"
                    style={{ flex: "1 1 200px", minWidth: 0 }}
                    placeholder={
                      prov.has_api_key
                        ? `已配置 (${prov.api_key_masked ?? "sk-••••"}) · 输入新 Key 以替换`
                        : "粘贴 API Key（如 sk-...）"
                    }
                    value={keyDrafts[prov.provider_id] ?? ""}
                    onChange={(e) =>
                      setKeyDrafts((prev) => ({
                        ...prev,
                        [prov.provider_id]: e.target.value,
                      }))
                    }
                  />
                  <button
                    type="button"
                    className="bc-btn"
                    data-testid="test-provider-btn"
                    disabled={testingProviderKey === prov.provider_id}
                    onClick={() => {
                      const typedKey = keyDrafts[prov.provider_id];
                      const rawBaseUrl = urlDrafts[prov.provider_id];
                      const normalizedBaseUrl =
                        rawBaseUrl !== undefined
                          ? normalizeProviderBaseUrl(rawBaseUrl)
                          : normalizeProviderBaseUrl(prov.base_url);
                      if (rawBaseUrl !== undefined && normalizedBaseUrl) {
                        setUrlDrafts((prev) => ({
                          ...prev,
                          [prov.provider_id]: normalizedBaseUrl,
                        }));
                      }
                      const nextModel = modelDrafts[prov.provider_id];
                      const effectiveModel = nextModel ?? prov.default_model;
                      setTestingProviderKey(prov.provider_id);
                      void onTestProvider(prov.provider_id, {
                        ...(normalizedBaseUrl ? { base_url: normalizedBaseUrl } : {}),
                        ...(nextModel !== undefined ? { default_model: nextModel } : {}),
                        ...(typedKey && typedKey.trim().length > 0
                          ? { api_key: typedKey.trim() }
                          : {}),
                      })
                        .then((res) =>
                          setProviderTestResults((prev) => ({
                            ...prev,
                            [prov.provider_id]: res,
                          })),
                        )
                        .catch((err: unknown) =>
                          setProviderTestResults((prev) => ({
                            ...prev,
                            [prov.provider_id]: {
                              ok: false,
                              state: "error",
                              latency_ms: 0,
                              model: effectiveModel,
                              protocol: prov.protocol,
                              summary:
                                err instanceof Error
                                  ? err.message
                                  : "连通性测试请求失败，请检查服务地址与密钥",
                            },
                          })),
                        )
                        .finally(() => setTestingProviderKey(null));
                    }}
                  >
                    <Zap size={13} />
                    <span>
                      {testingProviderKey === prov.provider_id
                        ? "测试中..."
                        : "测试连通性"}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="bc-btn primary"
                    style={{ whiteSpace: "nowrap" }}
                    onClick={() => {
                      const typedKey = keyDrafts[prov.provider_id];
                      const rawBaseUrl = urlDrafts[prov.provider_id];
                      const normalizedBaseUrl =
                        rawBaseUrl !== undefined
                          ? normalizeProviderBaseUrl(rawBaseUrl)
                          : undefined;
                      if (normalizedBaseUrl !== undefined) {
                        setUrlDrafts((prev) => ({
                          ...prev,
                          [prov.provider_id]: normalizedBaseUrl,
                        }));
                      }
                      const nextModel = modelDrafts[prov.provider_id];
                      void onSaveProviderKey(prov.provider_id, {
                        ...(normalizedBaseUrl !== undefined
                          ? { base_url: normalizedBaseUrl }
                          : {}),
                        ...(nextModel !== undefined ? { default_model: nextModel } : {}),
                        ...(typedKey && typedKey.trim().length > 0
                          ? { api_key: typedKey.trim() }
                          : {}),
                      }).then(() => {
                        setKeyDrafts((prev) => ({ ...prev, [prov.provider_id]: "" }));
                        setProviderTestResults((prev) =>
                          Object.fromEntries(
                            Object.entries(prev).filter(
                              ([key]) => key !== prov.provider_id,
                            ),
                          ),
                        );
                      });
                    }}
                  >
                    保存配置
                  </button>
                </div>
                {providerTestResults[prov.provider_id] ? (
                  <div
                    className={`bc-self-test-banner ${
                      providerTestResults[prov.provider_id]?.ok ? "ok" : "err"
                    }`}
                    style={{ marginTop: 8 }}
                  >
                    <div className="bc-self-test-title">
                      {providerTestResults[prov.provider_id]?.ok
                        ? `✅ 连通正常 · ${String(providerTestResults[prov.provider_id]?.latency_ms ?? 0)} ms`
                        : "⚠️ 连通性测试失败"}
                    </div>
                    <div className="bc-self-test-summary">
                      {providerTestResults[prov.provider_id]?.summary}
                    </div>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      </main>
    );
  }

  // Bots / Humans Directory Grid
  const targetKind = tab === "bots" ? "bot" : "human";
  const q = query.trim().toLowerCase();
  const filtered = profiles.filter((p) => {
    if (p.actor.kind !== targetKind) return false;
    if (q.length === 0) return true;
    const hay = `${p.actor.display_name} ${p.actor.handle} ${p.actor.role_title} ${p.actor.bio}`.toLowerCase();
    return hay.includes(q);
  });

  return (
    <main className="bc-stage">
      <header className="bc-stage-header bc-directory-header">
        <div style={{ flex: "1 1 180px", minWidth: 0 }}>
          <div className="bc-stage-title">
            {tab === "bots" ? "🤖 助理广场" : "👥 真实伙伴"}
          </div>
          <div className="bc-stage-subtitle">
            {tab === "bots"
              ? "找一位靠谱的 AI 助理帮你初筛接待、整理群聊或日常答疑"
              : "发现身边的真实好手艺与合作伙伴，点击主页可找 TA 的助理先聊聊"}
          </div>
        </div>
        <div
          className="bc-search-box bc-directory-search-box"
          style={{ minWidth: 150, flex: "1 1 160px", maxWidth: 260 }}
        >
          <Search size={14} color="var(--text-muted)" />
          <input
            type="text"
            data-testid="directory-search-input"
            style={{ minWidth: 0, width: "100%" }}
            placeholder="搜索昵称、@handle 或专长..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </header>
      {renderMobileDirectoryTabs()}

      <div className="bc-stage-scroll">
        {filtered.length === 0 ? (
          <div
            className="bc-card"
            data-testid="directory-empty-state"
            style={{
              textAlign: "center",
              color: "var(--text-muted)",
              padding: 36,
              maxWidth: 520,
              margin: "24px auto",
            }}
          >
            {q
              ? "未找到匹配的成员或助理，换个关键词试试。"
              : tab === "bots"
                ? "暂无可用助理，前往「创建助手」领养你的第一位 AI 助理吧。"
                : "暂无其他伙伴，团队成员加入或同步云端后会显示在这里。"}
          </div>
        ) : (
        <div className="bc-grid-2">
          {filtered.map((item) => (
            <div key={item.actor.handle} className="bc-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <Avatar
                  hue={item.actor.avatar_hue}
                  emoji={item.actor.avatar_emoji}
                  label={item.actor.display_name}
                  size={50}
                  kind={item.actor.kind}
                  onlineState={item.actor.online_state}
                  villager={minimalistMode ? null : item.actor.villager}
                  onClick={() => onOpenProfile(item.actor.handle)}
                  title={
                    !minimalistMode && item.actor.villager
                      ? `${item.actor.display_name}（${formatSpecialistArchetypeLabel(item.actor.villager)}）`
                      : item.actor.display_name
                  }
                />
                <div
                  role="button"
                  tabIndex={0}
                  aria-label={`查看 ${item.actor.display_name} (@${item.actor.handle}) 的主页`}
                  className="bc-directory-contact-trigger"
                  style={{ flex: 1, minWidth: 0, cursor: "pointer" }}
                  onClick={() => onOpenProfile(item.actor.handle)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onOpenProfile(item.actor.handle);
                    }
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: "15px" }}>
                    {item.actor.display_name}
                  </div>
                  <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    @{item.actor.handle}
                    {item.actor.role_title ? ` · ${item.actor.role_title}` : ""}
                  </div>
                  {item.actor.kind === "bot" ? (
                    <div style={{ marginTop: 4 }}>
                      <span className="bc-bot-chip">
                        {item.actor.bot_engine === "builtin"
                          ? "✨ 零门槛智能助理"
                          : engineLabelForBot(
                              item.actor.bot_engine,
                              item.actor.oar_runtime_family,
                              item.actor.cloud_model,
                            )}
                      </span>
                    </div>
                  ) : item.actor.gatekeeper?.enabled ? (
                    <div style={{ marginTop: 4 }}>
                      <span className="bc-scr-mini-pill matched">
                        🛡️ 已开启 AI 迎宾初筛
                      </span>
                    </div>
                  ) : null}
                </div>
              </div>

              <div style={{ fontSize: "13px", color: "var(--text-secondary)", lineHeight: 1.5, flex: 1 }}>
                {stripMarkdownToPlainText(item.actor.bio) || "暂无个人简介"}
              </div>

              <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                粉丝 {String(item.followers_count)} · 关注 {String(item.following_count)} · 动态 {String(item.posts_count)}
              </div>

              <div style={{ display: "flex", gap: 8 }}>
                {me && item.actor.handle !== me.handle ? (
                  <>
                    <button
                      type="button"
                      className="bc-btn sm primary"
                      style={{ flex: 1 }}
                      onClick={() => onStartDirectChat(item.actor.handle)}
                    >
                      <MessageCircle size={14} />
                      <span>发私信</span>
                    </button>
                    <button
                      type="button"
                      className="bc-btn sm"
                      onClick={() =>
                        onToggleFollow(item.actor.handle, item.is_following)
                      }
                    >
                      {item.is_following ? "已关注" : "+ 关注"}
                    </button>
                    {!minimalistMode && item.actor.kind === "bot" && onOpenVillagerCustomizer ? (
                      <button
                        type="button"
                        className="bc-btn sm"
                        style={{ whiteSpace: "nowrap" }}
                        onClick={() => onOpenVillagerCustomizer(item.actor.handle)}
                        title="去换装工坊定制这只小助理的卡通形象"
                      >
                        <Palette size={13} />
                        <span>换装</span>
                      </button>
                    ) : null}
                    {item.actor.kind === "bot" ? (
                      <button
                        type="button"
                        className="bc-btn sm"
                        data-testid="test-bot-btn"
                        disabled={testingBotHandle === item.actor.handle}
                        onClick={() => {
                          setTestingBotHandle(item.actor.handle);
                          void onTestBot(item.actor.handle)
                            .then((res) =>
                              setBotTestResults((prev) => ({
                                ...prev,
                                [item.actor.handle]: res,
                              })),
                            )
                            .finally(() => setTestingBotHandle(null));
                        }}
                      >
                        <Stethoscope size={13} />
                        <span>
                          {testingBotHandle === item.actor.handle
                            ? "自检中..."
                            : "连通自检"}
                        </span>
                      </button>
                    ) : null}
                    {item.actor.kind === "bot" &&
                    item.actor.owner_handle === me.handle &&
                    onDeleteBot ? (
                      <button
                        type="button"
                        className="bc-btn sm danger"
                        data-testid={`delete-bot-btn-${item.actor.handle}`}
                        title="删除此自定义助理"
                        disabled={deletingBotHandle === item.actor.handle}
                        onClick={() => {
                          if (deletingBotHandle) return;
                          setDeletingBotHandle(item.actor.handle);
                          void onDeleteBot(item.actor.handle).finally(() =>
                            setDeletingBotHandle((curr) =>
                              curr === item.actor.handle ? null : curr,
                            ),
                          );
                        }}
                      >
                        <Trash2 size={13} />
                        <span>
                          {deletingBotHandle === item.actor.handle
                            ? "删除中..."
                            : "删除"}
                        </span>
                      </button>
                    ) : null}
                  </>
                ) : (
                  <button
                    type="button"
                    className="bc-btn sm"
                    style={{ flex: 1 }}
                    onClick={() => onOpenProfile(item.actor.handle)}
                  >
                    查看我的主页
                  </button>
                )}
              </div>
              {botTestResults[item.actor.handle] ? (
                <div
                  className={`bc-self-test-banner ${
                    botTestResults[item.actor.handle]?.ok ? "ok" : "err"
                  }`}
                >
                  <div className="bc-self-test-title">
                    {botTestResults[item.actor.handle]?.ok
                      ? "✅ 连通自检通过"
                      : "⚠️ 未就绪"}
                    {(botTestResults[item.actor.handle]?.latency_ms ?? 0) > 0
                      ? ` · ${String(botTestResults[item.actor.handle]?.latency_ms)} ms`
                      : ""}
                  </div>
                  <div className="bc-self-test-summary">
                    {botTestResults[item.actor.handle]?.summary}
                  </div>
                  {botTestResults[item.actor.handle]?.action_hint ? (
                    <div className="bc-self-test-hint">
                      建议：{botTestResults[item.actor.handle]?.action_hint}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ))}
        </div>
        )}
      </div>
    </main>
  );
}
