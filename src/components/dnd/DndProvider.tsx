"use client";

/*
 * One @dnd-kit context for the whole app (the same library and versions as Reckon), so a page dragged from the
 * Workspace page can land on a sidebar teamspace or Trash, and people dragged anywhere land on any teamspace.
 *
 * - Pick-up: mouse press plus 4 px of travel (a click still clicks), a 250 ms long-press on touch, or Space on the
 *   focused handle (arrows move, Space drops, Escape cancels; dnd-kit announces each step).
 * - The dragged thing is a rendered copy (DragOverlay) that follows the pointer 1:1. It lifts to scale 1.03 with
 *   the one allowed shadow (--shadow-drag) and, on release, springs into its new place (Reckon's `drop` spring),
 *   shrinks into the target it was dropped on, or springs back home when cancelled or dropped nowhere.
 * - Every draggable says what it is (DragData.kind); every target says what it takes (DropData.accepts), and
 *   collision detection only ever sees targets that take the active kind.
 * - Lists that reorder (teamspaces, table columns, home widgets) use @dnd-kit/sortable; the page tree runs its own gap maths
 *   (src/lib/dnd.ts) on top of this context. Files dragged in from the desktop stay native (BlockNote, uploads).
 */
import { isTypingTarget } from "@/lib/typing-target";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  pointerWithin,
  rectIntersection,
  useDndMonitor,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DataRef,
  type DropAnimation,
  type DraggableSyntheticListeners,
  type KeyboardCoordinateGetter,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { animate, motion } from "motion/react";
import { useTranslations } from "next-intl";
import { mayDragScroll } from "@/lib/dnd";
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { motionTokens, springs, useMotionTokens } from "@/lib/motion";
import { cx } from "@/components/ui/cx";

export type DragKind = "page" | "people" | "member" | "teamspace" | "column" | "widget" | "row";

export type DragData = {
  kind: DragKind;
  /** Spoken by screen readers ("Picked up Roadmap"). */
  label: string;
  /** The copy that follows the pointer. */
  overlay: () => ReactNode;
  /** Sortable lists: only targets with the same scope. */
  scope?: string;
  /** A page tree row: that tree places the drop itself, so its own header targets are skipped. */
  tree?: string;
  /** Sortable lists: the id of the teamspace or column. */
  id?: string;
  page?: { id: string; title: string };
  /** Calendar: the day the card was picked up on (a range shows on each of its days). */
  day?: string;
  /** People: the ids to add (the selection, active people only). */
  ids?: () => string[];
  member?: { userId: string; name: string };
};

export type DropData = {
  accepts: DragKind[];
  label: string;
  scope?: string;
  /** Set on a page tree's headers (see DragData.tree). */
  tree?: string;
  /** Generic targets act here; sortable lists and the tree handle the drop in their own useDndMonitor. */
  onDrop?: (d: DragData) => void;
};

const dragOf = (d: DataRef | undefined) => d?.current as DragData | undefined;
const dropOf = (d: DataRef | undefined) => d?.current as Partial<DropData> | undefined;
const takes = (drop: Partial<DropData> | undefined, drag: DragData | undefined) =>
  Boolean(drag && drop?.accepts?.includes(drag.kind) && (!drop.scope || drop.scope === drag.scope) && !(drag.tree && drop.tree === drag.tree));

/** Only targets that take the active kind. Sortable lists sort by closest centre; drops go to what's under the pointer. */
const collide: CollisionDetection = (args) => {
  const drag = dragOf(args.active.data);
  const droppableContainers = args.droppableContainers.filter((c) => takes(dropOf(c.data), drag));
  const a = { ...args, droppableContainers };
  if (drag?.kind === "teamspace" || drag?.kind === "column" || drag?.kind === "widget") return closestCenter(a);
  return args.pointerCoordinates ? pointerWithin(a) : rectIntersection(a);
};

/** Arrow keys: a tree row moves half a row at a time (so the middle of a row can be held); others jump to the next target. */
const keyboardCoordinates: KeyboardCoordinateGetter = (event, args) => {
  const { context, currentCoordinates } = args;
  const drag = dragOf(context.active?.data);
  if (drag?.tree) {
    const step = { ArrowDown: [0, 16], ArrowUp: [0, -16], ArrowLeft: [-14, 0], ArrowRight: [14, 0] }[event.code];
    if (!step) return undefined;
    event.preventDefault();
    return { x: currentCoordinates.x + step[0], y: currentCoordinates.y + step[1] };
  }
  const all = context.droppableContainers;
  const fitting = { getEnabled: () => all.getEnabled().filter((c) => takes(dropOf(c.data), drag)), get: (id: Parameters<typeof all.get>[0]) => all.get(id) };
  // Row onto row (TB-17 sub-items): an arrow goes to the middle of the next row up or down. The sortable getter would stay on the row picked up.
  const box = context.collisionRect;
  if (drag?.scope?.startsWith("nest:") && box && (event.code === "ArrowUp" || event.code === "ArrowDown")) {
    event.preventDefault();
    const at = box.top + box.height / 2;
    const down = event.code === "ArrowDown";
    const mids = fitting.getEnabled().flatMap((c) => ((r) => (r ? [r.top + r.height / 2] : []))(context.droppableRects.get(c.id)));
    const next = mids.filter((m) => (down ? m > at + 4 : m < at - 4)).sort((a, b) => (down ? a - b : b - a))[0];
    return next === undefined ? undefined : { x: currentCoordinates.x, y: currentCoordinates.y + next - at };
  }
  return sortableKeyboardCoordinates(event, { ...args, context: { ...context, droppableContainers: fitting as unknown as typeof all } });
};

let dragging = false;
/** True mid-drag: a dialog keeps itself open on Escape, which cancels the drag instead. */
export const isDragging = () => dragging;

type Api = { announce: (text: string) => void };
const ApiCtx = createContext<Api>({ announce: () => {} });
/** `announce` speaks a step the page tree takes (it has no dnd-kit targets for dnd-kit to announce). */
export const useDnd = () => useContext(ApiCtx);

/** KeyboardSensor, but Space/Enter typed in an input that sits inside a draggable (column name, cell editor in a portal) never picks it up. */
class SafeKeyboardSensor extends KeyboardSensor {
  static activators: typeof KeyboardSensor.activators = [
    {
      eventName: "onKeyDown",
      handler: (e, o, ctx) => !isTypingTarget(e.target) && KeyboardSensor.activators[0].handler(e, o, ctx),
    },
  ];
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

export function DndProvider({ children }: { children: ReactNode }) {
  const [overlay, setOverlay] = useState<ReactNode>(null);
  const [said, setSaid] = useState("");
  const t = useTranslations("workspace.dnd");
  const landing = useRef<DOMRect | null>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
    useSensor(SafeKeyboardSensor, { coordinateGetter: keyboardCoordinates }),
  );

  const api = useMemo<Api>(() => ({ announce: setSaid }), []);

  const label = (d: DataRef) => dragOf(d)?.label ?? t("item");
  const target = (d: DataRef) => dropOf(d)?.label ?? t("target");
  const announcements: Announcements = {
    onDragStart: ({ active }) => t("pickedUp", { item: label(active.data) }),
    // Not "over itself": a sortable item starts over its own slot, which would drown out "Picked up".
    onDragOver: ({ active, over }) => (over && over.id !== active.id ? t("over", { item: label(active.data), target: target(over.data) }) : undefined),
    onDragEnd: ({ active, over }) => t("dropped", { item: label(active.data), where: over ? "on" : "none", target: over ? target(over.data) : "" }),
    onDragCancel: ({ active }) => t("cancelled", { item: label(active.data) }),
  };

  /** The copy settles where the dragged thing now is (its new slot, or home), or shrinks into the target it was dropped on. */
  // See mayDragScroll: where the pointer is decides whether the page may scroll under a drag.
  const pointerX = useRef(0);
  useEffect(() => {
    const at = (e: PointerEvent) => (pointerX.current = e.clientX);
    window.addEventListener("pointermove", at, true);
    return () => window.removeEventListener("pointermove", at, true);
  }, []);
  const canScroll = (el: Element) => mayDragScroll(el === document.scrollingElement, pointerX.current, document.querySelector("aside")?.getBoundingClientRect().right ?? 0);

  const dropAnimation: DropAnimation = async ({ active, dragOverlay, draggableNodes, measuringConfiguration }) => {
    const into = landing.current;
    landing.current = null;
    const move = dragOverlay.node.firstElementChild as HTMLElement | null;
    const lift = move?.firstElementChild as HTMLElement | null;
    const shadow = lift?.firstElementChild as HTMLElement | null;
    if (!move || !lift || !shadow) return;
    const tokens = motionTokens(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    await nextFrame(); // let an optimistic reorder commit, so "its new slot" is measured, not the old one
    const from = dragOverlay.node.getBoundingClientRect();
    const node = draggableNodes.get(active.id)?.node.current;
    if (into || !node?.isConnected) {
      const to = into ?? from;
      await animate(move, tokens.reduced ? { opacity: 0 } : { x: to.left + to.width / 2 - (from.left + from.width / 2), y: to.top + to.height / 2 - (from.top + from.height / 2), scale: 0.4, opacity: 0 }, tokens.transition.drop);
      return;
    }
    const to = measuringConfiguration.draggable.measure(node);
    const opacity = node.style.opacity;
    node.style.opacity = "0";
    await Promise.all([
      animate(move, { x: to.left - from.left, y: to.top - from.top }, tokens.move.drop),
      animate(lift, { scale: 1 }, tokens.transition.drop),
      animate(shadow, { opacity: 0 }, tokens.fade.drop),
    ]);
    node.style.opacity = opacity;
  };

  const end = () => {
    dragging = false;
    document.body.style.cursor = "";
  };

  return (
    <ApiCtx.Provider value={api}>
      <DndContext
        // A fixed id keeps dnd-kit's aria-describedby the same on the server and the client.
        id="pbs-dnd"
        sensors={sensors}
        collisionDetection={collide}
        // Scroll only near the edge (10 %, not dnd-kit's 20 %): the sidebar is short, and the tree reads the pointer.
        autoScroll={{ threshold: { x: 0.1, y: 0.1 }, canScroll }}
        accessibility={{ announcements, screenReaderInstructions: { draggable: t("instructions") } }}
        onDragStart={({ active }) => {
          dragging = true;
          document.body.style.cursor = "grabbing";
          landing.current = null;
          setOverlay(dragOf(active.data)?.overlay() ?? null);
        }}
        onDragOver={({ active, over }) => {
          // Adding (people onto a teamspace) shows the copy cursor, as Finder does for a copy; moving shows grabbing.
          document.body.style.cursor = over && dragOf(active.data)?.kind === "people" ? "copy" : "grabbing";
        }}
        onDragEnd={({ active, over }) => {
          end();
          const drag = dragOf(active.data);
          const drop = dropOf(over?.data);
          if (!over || !drag || !drop?.onDrop || !takes(drop, drag)) return;
          landing.current = over.rect as DOMRect;
          drop.onDrop(drag);
        }}
        onDragCancel={end}
      >
        {children}
        {mounted
          ? createPortal(
              <DragOverlay dropAnimation={dropAnimation} zIndex={1000}>
                {overlay ? <Lifted>{overlay}</Lifted> : null}
              </DragOverlay>,
              document.body,
            )
          : null}
      </DndContext>
      <p role="status" aria-live="assertive" className="sr-only">
        {said}
      </p>
    </ApiCtx.Provider>
  );
}

/** Lifts on pick-up: scale 1.03 on the popover spring and the drag shadow fading in. Reduced motion: the shadow only. */
function Lifted({ children }: { children: ReactNode }) {
  const lift = useRef<HTMLDivElement>(null);
  const shadow = useRef<HTMLDivElement>(null);
  const t = useMotionTokens();
  useEffect(() => {
    if (!t.reduced) void animate(lift.current!, { scale: 1.03 }, t.transition.popover);
    void animate(shadow.current!, { opacity: 1 }, t.fade.popover);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    // macOS: the dragged copy is slightly see-through (0.85). The cursor comes from <body> (grabbing, or copy over a target that adds).
    <div className="h-full w-full opacity-85">
      <div ref={lift} className="relative h-full w-full">
        <div ref={shadow} aria-hidden className="absolute inset-0 rounded-sm opacity-0 shadow-[var(--shadow-drag)]" />
        {children}
      </div>
    </div>
  );
}

/** The usual overlay: the row's own content on the canvas, the size of the row it came from. */
export function DragCard({ children, className, style }: { children: ReactNode; className?: string; style?: React.CSSProperties }) {
  return (
    <div style={style} className={cx("relative flex h-full w-full items-center gap-2 rounded-sm bg-overlay px-2.5 text-base text-ink", className)}>
      {children}
    </div>
  );
}

/**
 * Several people at once, Finder style: the grabbed row on top, up to two cards behind it, a round count badge.
 * The cards start where their rows are (`from`, px below the grabbed row) and gather in on a quick spring.
 */
export function DragStack({ names, from }: { names: string[]; from: number[] }) {
  const t = useMotionTokens();
  const behind = names.slice(1, 3);
  return (
    <div className="relative h-full w-full">
      {behind
        .map((n, i) => (
          <motion.div
            key={n + i}
            initial={{ x: 0, y: from[i + 1] ?? 0, opacity: 0.6 }}
            animate={{ x: (i + 1) * 4, y: (i + 1) * 4, opacity: 1 }}
            transition={{ ...t.transition.micro, delay: t.reduced ? 0 : i * 0.03 }}
            className="absolute inset-0 rounded-sm border border-line-strong bg-overlay"
          />
        ))
        .reverse()}
      <DragCard className="border border-line-strong">
        <span className="truncate font-semibold">{names[0]}</span>
      </DragCard>
      {names.length > 1 ? (
        <motion.span
          initial={t.reduced ? { opacity: 0 } : { scale: 0.4, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ ...t.transition.micro, scale: springs.micro }}
          className="num absolute -top-2 -right-2 grid h-5 min-w-5 place-items-center rounded-full bg-accent px-1.5 text-xs font-semibold text-accent-ink"
        >
          {names.length}
        </motion.span>
      ) : null}
    </div>
  );
}

/**
 * A generic drop target: takes `accepts` kinds and runs `onDrop`. `isOver` is true only while a fitting drag hovers.
 * Put `drop-target` on the element and `data-over={isOver || undefined}` for the highlight.
 */
export function useDropTarget(data: DropData & { disabled?: boolean }) {
  const id = useId();
  const { setNodeRef, isOver } = useDroppable({ id, data, disabled: data.disabled });
  return { setNodeRef, isOver };
}

/** What is being dragged right now (set on start, cleared on end), without re-rendering on every move. */
export function useActiveDrag() {
  const [drag, setDrag] = useState<DragData | null>(null);
  useDndMonitor({
    onDragStart: ({ active }) => setDrag(dragOf(active.data) ?? null),
    onDragEnd: () => setDrag(null),
    onDragCancel: () => setDrag(null),
  });
  return drag;
}

/**
 * dnd-kit's listeners, split: `pointer` for the whole row (grab it anywhere), `keys` for its focusable handle.
 * With `enterOpens` (a link) Enter keeps opening it and Space picks it up.
 */
export function handles(listeners: DraggableSyntheticListeners, enterOpens = false) {
  const call = (name: string) => (e: SyntheticEvent) => (listeners?.[name] as ((e: SyntheticEvent) => void) | undefined)?.(e);
  return {
    pointer: { onMouseDown: call("onMouseDown"), onTouchStart: call("onTouchStart") },
    keys: { onKeyDown: (e: React.KeyboardEvent) => void (!(enterOpens && e.key === "Enter") && call("onKeyDown")(e)) },
  };
}

/** Spread on a draggable's root: stops links and images inside it from starting the browser's own drag. */
export const noNativeDrag = { onDragStart: (e: { preventDefault: () => void }) => e.preventDefault() };
