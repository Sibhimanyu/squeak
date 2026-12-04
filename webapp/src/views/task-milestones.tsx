// 29.1: a Task's Milestones on its card, the points the Mac's Task card draws. The daemon decided them (newest last, at most four,
// "Next: ..." last while a step is open, older ones in Details); this only draws, and draws nothing for a Task with none.

import { useState } from "preact/hooks";
import type { RoomTask } from "../pond/room-format.js";

export function TaskMilestones({ milestones }: { milestones: RoomTask["milestones"] }) {
  const [open, setOpen] = useState(false);
  if (!milestones) return null;
  return (
    <div class="task-milestones" data-block="task-milestones">
      <ul>
        {milestones.points.map((p, i) => (
          <li key={i}>{p}</li>
        ))}
      </ul>
      {milestones.details ? (
        <>
          <button type="button" class="link rc-details" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            Details
          </button>
          {open ? <p class="rc-more">{milestones.details}</p> : null}
        </>
      ) : null}
    </div>
  );
}
