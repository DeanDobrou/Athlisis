import { Badge } from "@/components/ui/badge";
import { MEMBERSHIP_STATES, type MembershipState } from "@/lib/enums";
import { formatDate } from "@/lib/gym-time";

const VARIANTS: Record<
  MembershipState,
  "default" | "secondary" | "outline" | "destructive"
> = {
  active: "secondary",
  unpaid: "default",
  completed: "outline",
  scheduled: "outline",
  upcoming: "outline",
  inactive: "destructive",
};

/** The membership's state; an upcoming one reads "Ξεκινά DD/MM". */
export function MembershipStateBadge({
  state,
  startsOn,
}: {
  state: MembershipState;
  startsOn: string;
}) {
  return (
    <Badge variant={VARIANTS[state]}>
      {state === "upcoming"
        ? `Ξεκινά ${formatDate(startsOn).slice(0, 5)}`
        : MEMBERSHIP_STATES[state]}
    </Badge>
  );
}
