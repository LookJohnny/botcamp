import type {
  CliDiscoveredIntentView,
  CliIntentScheduleInput,
  CliIntentStatus,
} from "../types.js";

export interface IntentTaskPostCardProps {
  readonly intent: CliDiscoveredIntentView;
  readonly compact?: boolean | undefined;
  readonly busy?: boolean | undefined;
  readonly onScheduleIntent: (
    intent: CliDiscoveredIntentView,
    scheduleInput: CliIntentScheduleInput,
  ) => Promise<void> | void;
  readonly onDelegateToCli: (
    intent: CliDiscoveredIntentView,
    customMessage: string,
  ) => Promise<void> | void;
  readonly onUpdateStatus: (
    intent: CliDiscoveredIntentView,
    nextStatus: CliIntentStatus,
  ) => Promise<void> | void;
}

export function IntentTaskPostCard({ intent }: IntentTaskPostCardProps) {
  return (
    <article className="tp" data-testid={`intent-task-post-${intent.intent_id}`}>
      <h2>{intent.title}</h2>
    </article>
  );
}
