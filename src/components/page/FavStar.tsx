"use client";

import { useState } from "react";
import { IconStar, IconStarFilled } from "@/components/ui/icons";
import "./FavStar.css";

/** The Favorites star: on, the fill rises from the bottom with a squash and a few droplets; off, it drains quickly. */
export function FavStar({ on, size = 16 }: { on: boolean; size?: number }) {
  // Animate only after a toggle, never on first paint of an already-favourite page.
  const [prev, setPrev] = useState(on);
  const [toggled, setToggled] = useState(false);
  if (prev !== on) {
    setPrev(on);
    setToggled(true);
  }
  return (
    <span className="fav-star" data-on={on || undefined} data-burst={(on && toggled) || undefined}>
      <IconStar size={size} />
      <IconStarFilled size={size} className="fav-star-fill" />
    </span>
  );
}
