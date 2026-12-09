import { Save, Sparkles, Wand2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { platformApi } from "../api.js";
import type {
  CampVillagerCustomizationCatalog,
  CampVillagerOverviewItem,
  VillagerAvatarSpec,
  VillagerHat,
  VillagerOutfit,
  VillagerProp,
  VillagerSpecies,
} from "../types.js";
import {
  VillagerSprite,
  formatSpecialistArchetypeLabel,
} from "./VillagerSprite.js";

export interface VillagerCustomizerModalProps {
  readonly open: boolean;
  readonly initialBotHandle: string | null;
  readonly villagers: readonly CampVillagerOverviewItem[];
  readonly catalog: CampVillagerCustomizationCatalog | null;
  readonly onClose: () => void;
  readonly onSaved: (botHandle: string, villager: VillagerAvatarSpec) => void;
}

const DEFAULT_PROMPT_SUGGESTIONS: readonly string[] = [
  "戴细框眼镜穿深灰机能风外套的产品方案师",
  "戴监听耳麦穿白衬衫与深蓝百褶裙的数据评估师",
  "穿橄榄绿针织开衫持档案夹的红线审阅官",
  "戴建筑师贝雷帽穿深蓝西装的首席架构师",
];

const LEGACY_ANIMAL_COPY_PATTERN =
  /卡皮巴拉|橘猫|白兔|小熊|狐狸|梅花鹿|浣熊|柴犬|企鹅|猫头鹰|树叶冠|叶冠|营地|草帽|汤勺/;

const STUDIO_HAT_LABELS: Readonly<Record<string, string>> = {
  none: "无配饰",
  glasses: "细框眼镜",
  headset: "监听耳麦",
  beret: "建筑师贝雷帽",
  explorer_cap: "工作室鸭舌帽",
  chef_hat: "主理人高帽",
  straw_hat: "休闲礼帽",
  leaf_crown: "极简发箍",
  wizard_hat: "设计师圆帽",
  crown: "荣誉徽章",
};

const STUDIO_OUTFIT_LABELS: Readonly<Record<string, string>> = {
  apron: "工作室围裙",
  overalls: "工装背带",
  cardigan: "针织开衫",
  cape: "风衣外套",
  hoodie: "深灰机能卫衣",
  vest: "商务马甲",
  suit: "西装外套",
  shirt: "白衬衫",
};

const STUDIO_PROP_LABELS: Readonly<Record<string, string>> = {
  none: "空手待命",
  ladle: "手写触控笔",
  clipboard: "方案档案夹",
  lantern: "便携工作灯",
  teacup: "陶瓷咖啡杯",
  laptop: "轻薄笔记本",
  notebook: "灵感手账",
  magnifying_glass: "审阅放大镜",
  wrench: "调试终端",
};

function cleanStudioPrompt(raw: string | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed || LEGACY_ANIMAL_COPY_PATTERN.test(trimmed)) {
    return "";
  }
  return trimmed;
}

export function VillagerCustomizerModal({
  open,
  initialBotHandle,
  villagers,
  catalog,
  onClose,
  onSaved,
}: VillagerCustomizerModalProps) {
  const [activeHandle, setActiveHandle] = useState<string>("");
  const [draftSpec, setDraftSpec] = useState<VillagerAvatarSpec | null>(null);
  const [promptInput, setPromptInput] = useState("");
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [celebratePreview, setCelebratePreview] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open || villagers.length === 0) return;
    const chosen =
      villagers.find((v) => v.handle === initialBotHandle) ?? villagers[0];
    if (chosen) {
      setActiveHandle(chosen.handle);
      setDraftSpec(chosen.villager);
      setPromptInput(cleanStudioPrompt(chosen.villager.custom_prompt));
      setErrorMsg(null);
    }
  }, [open, initialBotHandle, villagers]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open || !draftSpec) {
    return null;
  }

  const activeVillager =
    villagers.find((v) => v.handle === activeHandle) ?? villagers[0] ?? null;

  const handleSelectBot = (item: CampVillagerOverviewItem): void => {
    setActiveHandle(item.handle);
    setDraftSpec(item.villager);
    setPromptInput(cleanStudioPrompt(item.villager.custom_prompt));
    setErrorMsg(null);
  };

  const handleMagicGenerate = async (overridePrompt?: string): Promise<void> => {
    const raw = (overridePrompt ?? promptInput).trim();
    if (!raw || generating) return;
    if (overridePrompt !== undefined) {
      setPromptInput(overridePrompt);
    }
    setGenerating(true);
    setErrorMsg(null);
    try {
      const res = await platformApi.generateCampAvatar({
        prompt: raw,
        ...(activeVillager?.display_name
          ? { display_name: activeVillager.display_name }
          : {}),
        ...(activeVillager?.bot_template_id
          ? { template_id: activeVillager.bot_template_id }
          : {}),
        seed_key: activeHandle,
      });
      setDraftSpec(res.villager);
      setCelebratePreview(true);
      window.setTimeout(() => setCelebratePreview(false), 1600);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "生成形象失败");
    } finally {
      setGenerating(false);
    }
  };

  const handleSave = async (): Promise<void> => {
    if (!activeHandle || !draftSpec || saving) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const res = await platformApi.updateBotVillager(activeHandle, {
        patch: {
          ...draftSpec,
          ...(promptInput.trim().length > 0
            ? { custom_prompt: promptInput.trim() }
            : {}),
        },
      });
      onSaved(activeHandle, res.villager);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "保存形象失败");
    } finally {
      setSaving(false);
    }
  };

  const cleanCatalogSuggestions = (catalog?.prompt_examples ?? []).filter(
    (ex) => ex.trim().length > 0 && !LEGACY_ANIMAL_COPY_PATTERN.test(ex),
  );
  const suggestions =
    cleanCatalogSuggestions.length >= 2
      ? cleanCatalogSuggestions.slice(0, 4)
      : DEFAULT_PROMPT_SUGGESTIONS;

  return (
    <div
      className="bc-modal-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="工作室专家形象与着装定制"
    >
      <div
        className="bc-customizer-modal"
        data-testid="villager-customizer-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bc-customizer-header">
          <div>
            <div className="bc-customizer-title">
              专家形象与着装定制 · Specialist Wardrobe
            </div>
            <div className="bc-customizer-subtitle">
              描述专家的职场气质与装束，或直接微调发型轮廓、眼镜耳麦、工作着装与随身终端
            </div>
          </div>
          <button
            type="button"
            className="bc-camp-icon-close"
            onClick={onClose}
            aria-label="关闭专家形象定制"
          >
            <X size={18} />
          </button>
        </div>

        {/* Bot Switcher Strip */}
        <div className="bc-customizer-bot-strip">
          {villagers.map((v) => (
            <button
              key={v.handle}
              type="button"
              className={`bc-customizer-bot-pill ${v.handle === activeHandle ? "active" : ""}`}
              onClick={() => handleSelectBot(v)}
            >
              <VillagerSprite
                spec={v.villager}
                size={22}
                showEmote={false}
              />
              <span>{v.display_name}</span>
            </button>
          ))}
        </div>

        <div className="bc-customizer-grid">
          {/* Left Stage Preview */}
          <div className="bc-customizer-preview-pane">
            <div className="bc-customizer-pedestal">
              <div className="bc-customizer-preview-bubble">
                “{activeVillager?.display_name ?? "工作室专家"} 在线就绪。
                {draftSpec.catchphrase}”
              </div>
              <VillagerSprite
                spec={draftSpec}
                size={152}
                activityKind={celebratePreview ? "celebrating" : "idle"}
              />
              <div className="bc-customizer-grass-disc" />
            </div>

            <div className="bc-customizer-meta-card">
              <div className="bc-customizer-meta-row">
                <span className="bc-customizer-species-badge">
                  {formatSpecialistArchetypeLabel(draftSpec)}
                </span>
                <span className="bc-customizer-trait-badge">
                  {draftSpec.personality_zh}
                </span>
              </div>
              <div className="bc-customizer-catchphrase-row">
                <label className="bc-customizer-mini-label">工作签名</label>
                <input
                  type="text"
                  className="bc-customizer-input"
                  data-testid="villager-catchphrase-input"
                  maxLength={24}
                  value={draftSpec.catchphrase}
                  onChange={(e) =>
                    setDraftSpec({ ...draftSpec, catchphrase: e.target.value })
                  }
                />
              </div>
            </div>
          </div>

          {/* Right Controls */}
          <div className="bc-customizer-controls-pane">
            {/* Magic 1-sentence generator */}
            <div className="bc-customizer-magic-box">
              <div className="bc-customizer-section-title">
                <Wand2 size={14} />
                <span>一句话快速定制专家造型</span>
              </div>
              <div className="bc-customizer-prompt-row">
                <input
                  type="text"
                  className="bc-customizer-input"
                  data-testid="villager-prompt-input"
                  placeholder="例如：戴细框眼镜穿深灰机能外套的产品方案师"
                  value={promptInput}
                  onChange={(e) => setPromptInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleMagicGenerate();
                    }
                  }}
                />
                <button
                  type="button"
                  className="bc-camp-btn peach"
                  data-testid="generate-villager-btn"
                  disabled={generating || !promptInput.trim()}
                  onClick={() => void handleMagicGenerate()}
                >
                  <Sparkles size={14} />
                  <span>{generating ? "魔法中..." : "按描述生成"}</span>
                </button>
              </div>
              <div className="bc-customizer-suggestions">
                {suggestions.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    className="bc-customizer-suggest-chip"
                    onClick={() => void handleMagicGenerate(ex)}
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>

            {catalog ? (
              <div className="bc-customizer-pickers">
                {/* Species -> Human Specialist Archetypes */}
                <div>
                  <div className="bc-customizer-mini-label">专家气质与发型原型（10款）</div>
                  <div className="bc-customizer-chip-wrap">
                    {catalog.species.map((sp) => (
                      <button
                        key={sp.id}
                        type="button"
                        className={`bc-customizer-part-chip ${draftSpec.species === sp.id ? "active" : ""}`}
                        onClick={() =>
                          setDraftSpec({
                            ...draftSpec,
                            species: sp.id as VillagerSpecies,
                            species_label_zh: sp.label_zh,
                            primary_color: sp.default_primary_color,
                          })
                        }
                      >
                        <span>
                          {formatSpecialistArchetypeLabel({
                            species: sp.id as VillagerSpecies,
                          })}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Hats */}
                <div>
                  <div className="bc-customizer-mini-label">眼镜 · 耳麦 · 帽饰</div>
                  <div className="bc-customizer-chip-wrap">
                    {catalog.hats.map((h) => (
                      <button
                        key={h.id}
                        type="button"
                        className={`bc-customizer-part-chip ${draftSpec.hat === h.id ? "active" : ""}`}
                        onClick={() =>
                          setDraftSpec({ ...draftSpec, hat: h.id as VillagerHat })
                        }
                      >
                        <span>{STUDIO_HAT_LABELS[h.id] ?? h.label_zh}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Outfits */}
                <div>
                  <div className="bc-customizer-mini-label">职场着装与工装</div>
                  <div className="bc-customizer-chip-wrap">
                    {catalog.outfits.map((o) => (
                      <button
                        key={o.id}
                        type="button"
                        className={`bc-customizer-part-chip ${draftSpec.outfit === o.id ? "active" : ""}`}
                        onClick={() =>
                          setDraftSpec({
                            ...draftSpec,
                            outfit: o.id as VillagerOutfit,
                          })
                        }
                      >
                        <span>{STUDIO_OUTFIT_LABELS[o.id] ?? o.label_zh}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Props */}
                <div>
                  <div className="bc-customizer-mini-label">随身工作终端与器材</div>
                  <div className="bc-customizer-chip-wrap">
                    {catalog.props.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className={`bc-customizer-part-chip ${draftSpec.prop === p.id ? "active" : ""}`}
                        onClick={() =>
                          setDraftSpec({
                            ...draftSpec,
                            prop: p.id as VillagerProp,
                          })
                        }
                      >
                        <span>{STUDIO_PROP_LABELS[p.id] ?? p.label_zh}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Outfit Color Swatches */}
                <div>
                  <div className="bc-customizer-mini-label">🎨 服装柔和配色</div>
                  <div className="bc-customizer-color-row">
                    {catalog.color_presets.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        className={`bc-customizer-color-dot ${draftSpec.outfit_color.toLowerCase() === c.hex.toLowerCase() ? "active" : ""}`}
                        style={{ background: c.hex }}
                        title={c.label_zh}
                        aria-label={c.label_zh}
                        onClick={() =>
                          setDraftSpec({ ...draftSpec, outfit_color: c.hex })
                        }
                      />
                    ))}
                  </div>
                </div>
              </div>
            ) : null}

            {errorMsg ? (
              <div className="bc-customizer-error">{errorMsg}</div>
            ) : null}
          </div>
        </div>

        <div className="bc-customizer-footer">
          <button
            type="button"
            className="bc-camp-btn"
            onClick={onClose}
          >
            <span>先取消</span>
          </button>
          <button
            type="button"
            className="bc-camp-btn mint"
            data-testid="save-villager-btn"
            disabled={saving}
            onClick={() => void handleSave()}
          >
            <Save size={14} />
            <span>{saving ? "保存换装中..." : "保存新形象"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
