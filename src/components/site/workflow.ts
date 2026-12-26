/* The workflow on the marketing page: its steps, its connections and which way an order goes. Drawn in Flow.tsx. */
export type Step = "start" | "gate" | "approval" | "task" | "accounts" | "sales";
export type Line = "in" | "yes" | "no" | "approved" | "rejected" | "tell";

export const ENDS: Record<Line, Step> = { in: "gate", yes: "approval", no: "task", approved: "task", rejected: "sales", tell: "accounts" };
/** The order in which the pointer draws the connections. */
export const BUILD: Line[] = ["in", "yes", "rejected", "approved", "no", "tell"];

export type Order = { amount: number; refused?: boolean };
export const ORDERS: Order[] = [{ amount: 84500 }, { amount: 18000 }, { amount: 126000 }, { amount: 32400 }, { amount: 210000, refused: true }, { amount: 9600 }, { amount: 64000 }, { amount: 27500 }, { amount: 148000 }];

/** The connection an order takes when it leaves a step; null at the end. */
export function leaves(step: Step, order: Order, limit: number): Line | null {
  if (step === "start") return "in";
  if (step === "gate") return order.amount > limit ? "yes" : "no";
  if (step === "approval") return order.refused ? "rejected" : "approved";
  return step === "task" ? "tell" : null;
}

type Name = [x: number, y: number, anchor: "start" | "middle"];
type Layout = { size: [number, number]; at: Record<Step, [number, number]>; names: Record<Step, Name>; lines: Record<Line, string>; words: Partial<Record<Line, [number, number]>>; bubble: [number, number] };
export const WIDE: Layout = {
  size: [1360, 700],
  at: { start: [92, 500], gate: [450, 500], approval: [800, 200], task: [980, 500], accounts: [1284, 500], sales: [1284, 200] },
  names: { start: [0, 92, "middle"], gate: [0, 128, "middle"], approval: [0, -86, "middle"], task: [0, 122, "middle"], accounts: [0, 92, "middle"], sales: [0, -78, "middle"] },
  lines: {
    in: "M150 500 L354 500", yes: "M450 404 C450 260 560 200 734 200", no: "M546 500 L862 500", approved: "M800 266 C800 350 980 300 980 414",
    rejected: "M866 200 L1226 200", tell: "M1098 500 L1226 500",
  },
  words: { yes: [552, 306], no: [640, 486], approved: [996, 316], rejected: [1046, 186] },
  bubble: [-10, -106],
};
export const TALL: Layout = {
  size: [400, 1200],
  at: { start: [200, 60], gate: [200, 290], approval: [90, 560], task: [200, 936], accounts: [120, 1138], sales: [250, 690] },
  names: { start: [76, 8, "start"], gate: [18, -112, "start"], approval: [78, -26, "start"], task: [-60, 116, "start"], accounts: [76, 22, "start"], sales: [0, 80, "middle"] },
  lines: {
    in: "M200 118 L200 194", yes: "M104 290 C84 290 90 330 90 380 L90 494", no: "M296 290 C352 290 356 330 356 400 L356 760 C356 820 300 800 300 850", approved: "M90 626 C90 700 110 760 110 850",
    rejected: "M156 560 C220 560 250 590 250 634", tell: "M120 1022 L120 1080",
  },
  words: { yes: [60, 400], no: [334, 400], approved: [50, 760], rejected: [298, 606] },
  bubble: [150, -36],
};
