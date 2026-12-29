"use client";

import { GroupList, QueueCard, type QueuePresetProps } from "./shared";

/** Who plays now and who is next beside each other. */
export function QueueColumns({ view, cfg }: QueuePresetProps) {
  return (
    <QueueCard view={view} cfg={cfg}>
      {view.groups.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: `repeat(${view.groups.length}, minmax(0, 1fr))`, gap: Math.round(cfg.fontSize * 1.2) }}>
          {view.groups.map((group) => (
            <GroupList key={group.id} group={group} cfg={cfg} />
          ))}
        </div>
      )}
    </QueueCard>
  );
}
