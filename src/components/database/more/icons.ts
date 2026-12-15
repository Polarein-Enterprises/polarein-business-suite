import type { ReactNode } from "react";
import { IconActivity, IconAtRisk, IconCheck, IconCheckIn, IconClock, IconFlag, IconPencil, IconRefresh, IconScore, IconStar, IconStarFilled, IconSun, IconTemplate, IconArrowUpRight, type IconProps } from "@/components/ui/icons";
import type { MoreType } from "@/lib/props/more";

/** Menu and header icons of the "more" column types. */
export const MORE_ICON: Record<MoreType, (p: IconProps) => ReactNode> = {
  rating: IconStar,
  progress: IconActivity,
  currency: IconScore,
  time: IconClock,
  place: IconFlag,
  verification: IconCheckIn,
  approval: IconCheck,
  sla: IconAtRisk,
  status_history: IconRefresh,
  color: IconSun,
  icon: IconStarFilled,
  barcode: IconTemplate,
  signature: IconPencil,
  vote: IconArrowUpRight,
};
