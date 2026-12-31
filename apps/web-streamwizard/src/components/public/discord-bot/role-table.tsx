import { DemoFrame } from "@/components/public/common/demo-frame";

/** Which Twitch group gets which role. Made-up role names, real groups. */

const ROLES = [
  { group: "Followers", role: "Crew", color: "#7dd3fc" },
  { group: "Subs, also per tier", role: "Snack club", color: "#c4b5fd" },
  { group: "VIPs", role: "Fancy", color: "#f9a8d4" },
  { group: "Mods", role: "Keeps it civil", color: "#86efac" },
  { group: "A channel point reward", role: "Paid in points, 30 days", color: "#fcd34d" },
] as const;

export function RoleTable() {
  return (
    <DemoFrame label="Example. You pick the roles yourself.">
      <dl className="divide-y divide-white/[0.08]">
        {ROLES.map(({ group, role, color }) => (
          <div key={group} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-3.5">
            <dt className="text-sm font-medium">{group}</dt>
            <dd className="flex items-center gap-2 rounded-md bg-white/[0.06] px-2.5 py-1 text-sm">
              <span aria-hidden="true" className="size-2.5 rounded-full" style={{ backgroundColor: color }} />
              {role}
            </dd>
          </div>
        ))}
      </dl>
    </DemoFrame>
  );
}
