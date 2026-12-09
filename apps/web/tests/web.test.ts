import { describe, expect, it } from "vitest";
import {
  ConversationWorkspaceStore,
  WEB_APP_PACKAGE,
  WEB_DESIGN_SYSTEM_ANCHOR,
  computePixelStageRenderPlan,
} from "../src/index.js";

describe("@botcamp/web PixelStage budget governor, reduced-motion & conversation workspace (AT-14, AT-30)", () => {
  it("declares a browser-only application boundary", () => {
    expect(WEB_APP_PACKAGE.name).toBe("@botcamp/web");
    expect(WEB_APP_PACKAGE.layer).toBe("app");
    expect(WEB_APP_PACKAGE.runtimeTarget).toBe("browser");
  });

  it("reserves Tailwind v4, oklch semantic tokens, and Base UI anchors", () => {
    expect(WEB_DESIGN_SYSTEM_ANCHOR.colorSpace).toBe("oklch");
    expect(WEB_DESIGN_SYSTEM_ANCHOR.stylingEngine).toBe("tailwind-v4");
    expect(WEB_DESIGN_SYSTEM_ANCHOR.headlessPrimitives).toBe("base-ui");
    expect(WEB_DESIGN_SYSTEM_ANCHOR.referenceHexPalette.campNight).toBe("#17243A");
    expect(WEB_DESIGN_SYSTEM_ANCHOR.semanticSlots).toContain("surface-base");
  });

  it("caps animated actors to <= 4, pauses offscreen/hidden tabs, supports reduced-motion, and never blocks approvals/inputs (G2-08, AT-30)", () => {
    const actors = Array.from({ length: 7 }, (_, idx) => ({
      bot_id: `bot_${String(idx + 1)}`,
      action: "acting" as const,
      in_viewport: idx < 6, // 6 in viewport, 1 offscreen
    }));

    const normalPlan = computePixelStageRenderPlan({
      actors,
      requested_particle_groups: 3,
      page_hidden: false,
      reduced_motion: false,
    });
    expect(normalPlan.muted).toBe(true);
    expect(normalPlan.animated_actor_count).toBe(4);
    expect(normalPlan.active_particle_groups).toBe(1);
    expect(normalPlan.interactive_controls_blocked).toBe(false);
    expect(normalPlan.ceremony_skippable_immediately).toBe(true);
    expect(normalPlan.actors[4]?.render_mode).toBe("static_pose_summary");
    expect(normalPlan.actors[6]?.render_mode).toBe("paused_offscreen");

    // Reduced-motion mode converts all visible actors to static_pose_summary & 0 particles
    const reducedPlan = computePixelStageRenderPlan({
      actors,
      requested_particle_groups: 2,
      page_hidden: false,
      reduced_motion: true,
    });
    expect(reducedPlan.animated_actor_count).toBe(0);
    expect(reducedPlan.active_particle_groups).toBe(0);
    expect(reducedPlan.actors[0]?.render_mode).toBe("static_pose_summary");
  });

  it("preserves drafts and scroll offsets per conversation without yanking history readers to bottom (G1-07, AT-14)", () => {
    const store = new ConversationWorkspaceStore();
    store.updateDraft("conv_a", "Unfinished draft in A");
    store.updateScrollPosition("conv_a", 1_240, false);

    store.switchConversation("conv_b");
    expect(store.switchConversation("conv_b").draft_text).toBe("");

    // New message arrives in conv_a while user was reading history (is_pinned_at_bottom=false)
    const afterArrival = store.onIncomingMessage("conv_a", 9_800);
    expect(afterArrival.scroll_offset_px).toBe(1_240);
    expect(store.switchConversation("conv_a").draft_text).toBe(
      "Unfinished draft in A",
    );
  });
});
