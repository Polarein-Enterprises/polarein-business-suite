/*
 * Reckon icon set. Drawn by hand on a 20 × 20 grid, 1.6 stroke, round caps and joins,
 * so every icon has the same weight as Switzer text at 15 px.
 * Decorative by default (aria-hidden). Pass `label` when an icon stands alone.
 */
import type { SVGProps } from "react";

export type IconProps = Omit<SVGProps<SVGSVGElement>, "children"> & {
  size?: number;
  label?: string;
};

/*
 * Stroke and size follow Settings ▸ Appearance: globals.css sets stroke-width from --icon-stroke (ui.iconStroke)
 * and, under ui.iconSize, scales --icon-px. A strokeWidth passed here is inline, so it still wins.
 */
function make(name: string, paths: React.ReactNode) {
  function Icon({ size = 16, label, strokeWidth, style, ...rest }: IconProps) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth ?? 1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden={label ? undefined : true}
        role={label ? "img" : undefined}
        aria-label={label}
        focusable="false"
        data-icon=""
        style={{ "--icon-px": `${size}px`, ...(strokeWidth != null && { strokeWidth }), ...style } as React.CSSProperties}
        {...rest}
      >
        {paths}
      </svg>
    );
  }
  Icon.displayName = name;
  return Icon;
}

/* Health ------------------------------------------------------------- */
export const IconOnTrack = make(
  "IconOnTrack",
  <>
    <circle cx="10" cy="10" r="7.25" />
    <path d="M6.9 10.2l2.2 2.2 4-4.4" />
  </>,
);
export const IconAtRisk = make(
  "IconAtRisk",
  <>
    <path d="M10 3.2l7.1 12.4H2.9L10 3.2z" />
    <path d="M10 8v3.6" />
    <circle cx="10" cy="13.8" r="0.35" fill="currentColor" />
  </>,
);
export const IconOffTrack = make(
  "IconOffTrack",
  <>
    <path d="M7 2.9h6l4.1 4.1v6L13 17.1H7L2.9 13V7L7 2.9z" />
    <path d="M7.6 7.6l4.8 4.8M12.4 7.6l-4.8 4.8" />
  </>,
);
export const IconStale = make(
  "IconStale",
  <>
    <path d="M5.2 2.8h9.6M5.2 17.2h9.6" />
    <path d="M6.2 2.8c0 3.6 3.8 4.4 3.8 7.2s-3.8 3.6-3.8 7.2M13.8 2.8c0 3.6-3.8 4.4-3.8 7.2s3.8 3.6 3.8 7.2" />
    <path d="M7.8 15.6h4.4" />
  </>,
);
export const IconNoData = make(
  "IconNoData",
  <>
    <circle cx="10" cy="10" r="7.25" strokeDasharray="2.2 2.6" />
    <path d="M7.2 10h5.6" />
  </>,
);

/* General ------------------------------------------------------------ */
export const IconCheck = make("IconCheck", <path d="M4.5 10.4l3.6 3.6 7.4-8" />);
export const IconClose = make("IconClose", <path d="M5.2 5.2l9.6 9.6M14.8 5.2l-9.6 9.6" />);
export const IconPlus = make("IconPlus", <path d="M10 4.2v11.6M4.2 10h11.6" />);
export const IconMinus = make("IconMinus", <path d="M4.2 10h11.6" />);
/** The phone top bar's sidebar button. */
export const IconMenu = make("IconMenu", <path d="M3.6 5.8h12.8M3.6 10h12.8M3.6 14.2h12.8" />);
export const IconChevronDown = make("IconChevronDown", <path d="M5.5 8l4.5 4.5L14.5 8" />);
export const IconChevronUp = make("IconChevronUp", <path d="M5.5 12L10 7.5l4.5 4.5" />);
export const IconChevronRight = make("IconChevronRight", <path d="M8 5.5l4.5 4.5L8 14.5" />);
export const IconChevronLeft = make("IconChevronLeft", <path d="M12 5.5L7.5 10l4.5 4.5" />);
export const IconSearch = make(
  "IconSearch",
  <>
    <circle cx="8.8" cy="8.8" r="5.3" />
    <path d="M12.8 12.8l3.6 3.6" />
  </>,
);
export const IconQuestion = make(
  "IconQuestion",
  <>
    <circle cx="10" cy="10" r="7.25" />
    <path d="M8 8.1a2.1 2.1 0 1 1 3 1.9c-.7.3-1 .8-1 1.5v.3" />
    <circle cx="10" cy="14.1" r="0.35" fill="currentColor" />
  </>,
);
export const IconInfo = make(
  "IconInfo",
  <>
    <circle cx="10" cy="10" r="7.25" />
    <path d="M10 9.2v4.6" />
    <circle cx="10" cy="6.4" r="0.35" fill="currentColor" />
  </>,
);
export const IconCalendar = make(
  "IconCalendar",
  <>
    <rect x="3.2" y="4.6" width="13.6" height="12" rx="1.6" />
    <path d="M3.2 8.4h13.6M7 3v3M13 3v3" />
  </>,
);
export const IconClock = make(
  "IconClock",
  <>
    <circle cx="10" cy="10" r="7.25" />
    <path d="M10 5.8V10l2.8 1.8" />
  </>,
);
export const IconPencil = make(
  "IconPencil",
  <>
    <path d="M12.6 4.2l3.2 3.2-8.6 8.6-3.9.7.7-3.9 8.6-8.6z" />
    <path d="M11.2 5.6l3.2 3.2" />
  </>,
);
export const IconTrash = make(
  "IconTrash",
  <>
    <path d="M4 6h12M8 6V4.2h4V6" />
    <path d="M5.4 6l.8 10h7.6l.8-10" />
  </>,
);
export const IconUndo = make(
  "IconUndo",
  <>
    <path d="M7.4 5L4 8.4l3.4 3.4" />
    <path d="M4 8.4h7.6a4.2 4.2 0 0 1 0 8.4H8" />
  </>,
);
export const IconMore = make(
  "IconMore",
  <>
    <circle cx="5" cy="10" r="0.6" fill="currentColor" />
    <circle cx="10" cy="10" r="0.6" fill="currentColor" />
    <circle cx="15" cy="10" r="0.6" fill="currentColor" />
  </>,
);
export const IconFilter = make("IconFilter", <path d="M3.5 5h13M6 10h8M8.5 15h3" />);
export const IconSort = make(
  "IconSort",
  <>
    <path d="M6.5 4v12M3.8 13.3l2.7 2.7 2.7-2.7" />
    <path d="M11.5 5.5h5M11.5 10h3.5M11.5 14.5h2" />
  </>,
);
export const IconShare = make(
  "IconShare",
  <>
    <path d="M11.2 3.4h5.4v5.4M16.6 3.4l-7.4 7.4" />
    <path d="M14.4 11.6v3.6c0 .8-.6 1.4-1.4 1.4H4.8c-.8 0-1.4-.6-1.4-1.4V7c0-.8.6-1.4 1.4-1.4h3.6" />
  </>,
);
export const IconLink = make(
  "IconLink",
  <>
    <path d="M8.6 11.4a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-.9.9" />
    <path d="M11.4 8.6a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l.9-.9" />
  </>,
);
export const IconCopy = make(
  "IconCopy",
  <>
    <rect x="7" y="7" width="9.4" height="9.4" rx="1.4" />
    <path d="M13 4.6V4.4c0-.8-.6-1.4-1.4-1.4H4.4C3.6 3 3 3.6 3 4.4v7.2c0 .8.6 1.4 1.4 1.4h.2" />
  </>,
);
export const IconLock = make(
  "IconLock",
  <>
    <rect x="4.2" y="8.8" width="11.6" height="8" rx="1.4" />
    <path d="M6.8 8.8V6.6a3.2 3.2 0 0 1 6.4 0v2.2" />
  </>,
);
export const IconEye = make(
  "IconEye",
  <>
    <path d="M2.4 10s2.8-5.2 7.6-5.2 7.6 5.2 7.6 5.2-2.8 5.2-7.6 5.2S2.4 10 2.4 10z" />
    <circle cx="10" cy="10" r="2.2" />
  </>,
);
export const IconEyeOff = make(
  "IconEyeOff",
  <>
    <path d="M8.2 5a7.4 7.4 0 0 1 1.8-.2c4.8 0 7.6 5.2 7.6 5.2a13 13 0 0 1-1.9 2.5M5.2 6.2A12.6 12.6 0 0 0 2.4 10s2.8 5.2 7.6 5.2a7.3 7.3 0 0 0 3.8-1" />
    <path d="M3.4 3.4l13.2 13.2" />
  </>,
);
export const IconFlag = make(
  "IconFlag",
  <>
    <path d="M5 17V3.6" />
    <path d="M5 4h9.4l-2 3.2 2 3.2H5" />
  </>,
);
export const IconBlocked = make(
  "IconBlocked",
  <>
    <circle cx="10" cy="10" r="7.25" />
    <path d="M5 15L15 5" />
  </>,
);
export const IconUser = make(
  "IconUser",
  <>
    <circle cx="10" cy="7" r="3.2" />
    <path d="M3.8 16.8c.8-3 3.3-4.8 6.2-4.8s5.4 1.8 6.2 4.8" />
  </>,
);
export const IconUsers = make(
  "IconUsers",
  <>
    <circle cx="7.6" cy="7.4" r="2.8" />
    <path d="M2.6 16.4c.6-2.6 2.6-4.2 5-4.2s4.4 1.6 5 4.2" />
    <path d="M12.6 4.8a2.8 2.8 0 0 1 0 5.2M14.4 12.4c1.4.5 2.5 1.8 3 4" />
  </>,
);
export const IconSun = make(
  "IconSun",
  <>
    <circle cx="10" cy="10" r="3.2" />
    <path d="M10 2.6v1.6M10 15.8v1.6M2.6 10h1.6M15.8 10h1.6M4.8 4.8l1.1 1.1M14.1 14.1l1.1 1.1M4.8 15.2l1.1-1.1M14.1 5.9l1.1-1.1" />
  </>,
);
export const IconMoon = make(
  "IconMoon",
  <path d="M15.8 12.4A6.6 6.6 0 0 1 7.6 4.2a6.6 6.6 0 1 0 8.2 8.2z" />,
);
export const IconMonitor = make(
  "IconMonitor",
  <>
    <rect x="2.8" y="3.8" width="14.4" height="9.6" rx="1.4" />
    <path d="M7.4 16.6h5.2M10 13.4v3.2" />
  </>,
);
export const IconCommand = make(
  "IconCommand",
  <path d="M7.2 7.2h5.6v5.6H7.2zM7.2 7.2V5.6a1.6 1.6 0 1 0-1.6 1.6h1.6zM12.8 7.2V5.6a1.6 1.6 0 1 1 1.6 1.6h-1.6zM7.2 12.8v1.6a1.6 1.6 0 1 1-1.6-1.6h1.6zM12.8 12.8v1.6a1.6 1.6 0 1 0 1.6-1.6h-1.6z" />,
);
export const IconRefresh = make(
  "IconRefresh",
  <>
    <path d="M15.6 8.4A5.8 5.8 0 0 0 5 6.2L3.8 7.6" />
    <path d="M3.8 4v3.6h3.6" />
    <path d="M4.4 11.6A5.8 5.8 0 0 0 15 13.8l1.2-1.4" />
    <path d="M16.2 16v-3.6h-3.6" />
  </>,
);
export const IconOffline = make(
  "IconOffline",
  <>
    <path d="M6 15.2H5a3.2 3.2 0 0 1-.4-6.4 4.8 4.8 0 0 1 8.4-2.2M15.6 9.6a3 3 0 0 1-.6 5.6H9.4" />
    <path d="M3.4 3.4l13.2 13.2" />
  </>,
);
export const IconDocument = make(
  "IconDocument",
  <>
    <path d="M5 2.8h6.4L15 6.4v10.8H5z" />
    <path d="M11.2 2.8v3.8H15M7.6 10.2h4.8M7.6 13.2h4.8" />
  </>,
);
export const IconUpload = make(
  "IconUpload",
  <>
    <path d="M10 13V3.6M6.6 7L10 3.6 13.4 7" />
    <path d="M3.6 13.4v2.2c0 .6.4 1 1 1h10.8c.6 0 1-.4 1-1v-2.2" />
  </>,
);
export const IconProjects = make(
  "IconProjects",
  <>
    <circle cx="6" cy="6" r="3.2" />
    <circle cx="14" cy="6" r="3.2" />
    <circle cx="6" cy="14" r="3.2" />
    <circle cx="14" cy="14" r="3.2" />
    <path d="M6 2.8A3.2 3.2 0 0 1 9.2 6" strokeWidth="2.4" />
  </>,
);
export const IconScore = make(
  "IconScore",
  <>
    <path d="M3.2 14.2a7 7 0 1 1 13.6 0" />
    <path d="M10 11.6l3-3.6" />
    <circle cx="10" cy="12" r="0.9" fill="currentColor" stroke="none" />
  </>,
);
export const IconActivity = make("IconActivity", <path d="M2.6 10.4h3.2l2-4.6 3.4 8.6 2-4h4.2" />);
export const IconSliders = make(
  "IconSliders",
  <>
    <path d="M3.4 6h7.4M14.6 6h2M3.4 14h2M9.2 14h7.4" />
    <circle cx="12.7" cy="6" r="1.9" />
    <circle cx="7.3" cy="14" r="1.9" />
  </>,
);
export const IconFormula = make(
  "IconFormula",
  <path d="M9.6 4.3C7.9 3.8 6.8 4.7 6.5 6.5L5.2 15.1c-.2 1.3-1 1.9-2.2 1.6M4 9h4.6M11.4 10.4l5.2 5.6M16.6 10.4l-5.2 5.6" />,
);
export const IconSigma = make("IconSigma", <path d="M14.6 6.2V4.4H5.6l5 5.6-5 5.6h9v-1.8" />);
export const IconCheckIn = make(
  "IconCheckIn",
  <>
    <rect x="4.2" y="3.6" width="11.6" height="13.6" rx="1.4" />
    <path d="M7.6 2.6h4.8v2.2H7.6z" />
    <path d="M7.2 11l2 2 3.6-4" />
  </>,
);
export const IconWarning = IconAtRisk;

/* Media ---------------------------------------------------------------- */
export const IconPause = make(
  "IconPause",
  <>
    <path d="M7.5 5v10" />
    <path d="M12.5 5v10" />
  </>,
);

export const IconPlay = make("IconPlay", <path d="M7 4.8v10.4L15.2 10z" />);

/* PBS additions, same 20 × 20 grid and 1.6 stroke (PBS DESIGN.md) ---- */
export const IconWorkspace = make(
  "IconWorkspace",
  <>
    <path d="M5.5 3.5h6l3 3v10h-9z" />
    <path d="M11.5 3.5v3h3" />
    <path d="M8 10.5h4M8 13.5h4" />
  </>,
);
export const IconHome = make(
  "IconHome",
  <>
    <path d="M3.25 9.25L10 3.5l6.75 5.75" />
    <path d="M5 8.1V16.5h3.75v-4.25h2.5v4.25H15V8.1" />
  </>,
);
export const IconMeetings = make(
  "IconMeetings",
  <>
    <rect x="7.5" y="2.75" width="5" height="9" rx="2.5" />
    <path d="M4.75 9.5a5.25 5.25 0 0 0 10.5 0" />
    <path d="M10 14.75v2.5" />
  </>,
);
export const IconVideo = make(
  "IconVideo",
  <>
    <rect x="2.75" y="5.25" width="10.5" height="9.5" rx="2" />
    <path d="M13.25 8.6l4-2.35v7.5l-4-2.35" />
  </>,
);
export const IconInbox = make(
  "IconInbox",
  <>
    <path d="M3 11l2.2-6.5h9.6L17 11v4.5H3z" />
    <path d="M3 11h4l1 2h4l1-2h4" />
  </>,
);
export const IconMyDay = make(
  "IconMyDay",
  <>
    <circle cx="10" cy="10" r="3.25" />
    <path d="M10 2.75v1.5M10 15.75v1.5M2.75 10h1.5M15.75 10h1.5M4.9 4.9l1.05 1.05M14.05 14.05l1.05 1.05M4.9 15.1l1.05-1.05M14.05 5.95l1.05-1.05" />
  </>,
);
export const IconStar = make(
  "IconStar",
  <path d="M10 3l2.1 4.4 4.8.6-3.5 3.3.9 4.7L10 13.7 5.7 16l.9-4.7L3.1 8l4.8-.6z" />,
);
export const IconStarFilled = make(
  "IconStarFilled",
  <path d="M10 3l2.1 4.4 4.8.6-3.5 3.3.9 4.7L10 13.7 5.7 16l.9-4.7L3.1 8l4.8-.6z" fill="currentColor" />,
);
export const IconPage = make(
  "IconPage",
  <>
    <path d="M5.5 3.5h6l3 3v10h-9z" />
    <path d="M11.5 3.5v3h3" />
  </>,
);

/* Tables (7.2) -------------------------------------------------------- */
export const IconTable = make(
  "IconTable",
  <>
    <rect x="3" y="4" width="14" height="12" rx="1.5" />
    <path d="M3 8h14M3 12h14M8 8v8" />
  </>,
);
/* View kinds in the new-item chooser (src/components/workspace/NewItem.tsx). */
export const IconBoard = make("IconBoard", <path d="M3.5 4h3.6v12H3.5zM8.2 4h3.6v7H8.2zM12.9 4h3.6v9.5h-3.6z" />);
export const IconGallery = make(
  "IconGallery",
  <>
    <rect x="3" y="4" width="14" height="12" rx="1.5" />
    <path d="M3.4 13.6l3.8-3.8 3 3 2.2-2.2 4.2 4.2" />
    <circle cx="13" cy="7.6" r="1" />
  </>,
);
export const IconTimeline = make("IconTimeline", <path d="M3 5.5h8M7 10h10M5 14.5h7" />);
export const IconText = make("IconText", <path d="M4 5h12M4 9h12M4 13h8" />);
export const IconNumber = make("IconNumber", <path d="M8 3.5l-1.5 13M13.5 3.5l-1.5 13M4 7.5h12.5M3.5 12.5h12.5" />);
export const IconSelect = make(
  "IconSelect",
  <>
    <circle cx="10" cy="10" r="6.5" />
    <path d="M7.4 9l2.6 2.6L12.6 9" />
  </>,
);
export const IconMultiSelect = make("IconMultiSelect", <path d="M3.5 5.5h2M3.5 10h2M3.5 14.5h2M8.5 5.5h8M8.5 10h8M8.5 14.5h8" />);
export const IconStatus = make(
  "IconStatus",
  <>
    <circle cx="10" cy="10" r="6.5" strokeDasharray="2.6 2.2" />
    <path d="M10 6.6A3.4 3.4 0 0 1 10 13.4z" />
  </>,
);
export const IconCheckbox = make(
  "IconCheckbox",
  <>
    <rect x="3.5" y="3.5" width="13" height="13" rx="2" />
    <path d="M6.8 10.2l2.2 2.2 4.2-4.6" />
  </>,
);
export const IconGrip = make("IconGrip", <path d="M7.5 5h.01M12.5 5h.01M7.5 10h.01M12.5 10h.01M7.5 15h.01M12.5 15h.01" strokeWidth={2.4} />);
export const IconArrowUpRight = make("IconArrowUpRight", <path d="M6.5 13.5l7-7M7.5 6.5h6v6" />);
export const IconGear = make(
  "IconGear",
  <>
    <path d="M17.1 8.8L17.1 11.2L15.3 11.7L15.0 12.6L15.9 14.2L14.2 15.9L12.6 15.0L11.7 15.3L11.2 17.1L8.8 17.1L8.3 15.3L7.4 15.0L5.8 15.9L4.1 14.2L5.0 12.6L4.7 11.7L2.9 11.2L2.9 8.8L4.7 8.3L5.0 7.4L4.1 5.8L5.8 4.1L7.4 5.0L8.3 4.7L8.8 2.9L11.2 2.9L11.7 4.7L12.6 5.0L14.2 4.1L15.9 5.8L15.0 7.4L15.3 8.3z" />
    <circle cx="10" cy="10" r="2.4" />
  </>,
);

/* Templates: a page laid out in blocks (header band, sidebar, body). */
export const IconTemplate = make(
  "IconTemplate",
  <>
    <rect x="3.5" y="3.5" width="13" height="13" rx="2" />
    <path d="M3.5 7.8h13M8.2 7.8v8.7" />
  </>,
);

/* Video player tools: picture-in-picture (a small window in the corner of a screen) and fullscreen (four corners). */
export const IconPip = make(
  "IconPip",
  <>
    <path d="M16.5 9V5.5a1 1 0 0 0-1-1h-11a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1H8" />
    <rect x="10.5" y="11.5" width="6" height="4" rx="0.8" />
  </>,
);
export const IconFullscreen = make("IconFullscreen", <path d="M3.5 7.5v-4h4M12.5 3.5h4v4M16.5 12.5v4h-4M7.5 16.5h-4v-4" />);

export const IconDashboard = make(
  "IconDashboard",
  <>
    <rect x="3" y="3" width="6" height="6" rx="1" />
    <rect x="11" y="3" width="6" height="6" rx="1" />
    <rect x="3" y="11" width="6" height="6" rx="1" />
    <rect x="11" y="11" width="6" height="6" rx="1" />
  </>,
);
/* Account menu (src/components/shell/AccountMenu.tsx). */
export const IconBell = make(
  "IconBell",
  <>
    <path d="M5 13.5V9a5 5 0 0110 0v4.5l1.3 1.5H3.7z" />
    <path d="M8.3 17a1.9 1.9 0 003.4 0" />
  </>,
);
export const IconLogOut = make(
  "IconLogOut",
  <>
    <path d="M8 16.5H4.5a1 1 0 01-1-1v-11a1 1 0 011-1H8" />
    <path d="M13 6.5l3.5 3.5-3.5 3.5M16.5 10H8" />
  </>,
);
export const IconDownload = make(
  "IconDownload",
  <>
    <path d="M10 3.5v9M6.5 9l3.5 3.5L13.5 9" />
    <path d="M4 14.5v1.5a1 1 0 001 1h10a1 1 0 001-1v-1.5" />
  </>,
);
export const IconUserPlus = make(
  "IconUserPlus",
  <>
    <circle cx="8.5" cy="7" r="3.2" />
    <path d="M2.5 16.8c.8-3 3.2-4.8 6-4.8 1.4 0 2.7.4 3.7 1.2M15.5 11v5M13 13.5h5" />
  </>,
);
export const IconMessage = make(
  "IconMessage",
  <path d="M3.5 5a1.5 1.5 0 011.5-1.5h10A1.5 1.5 0 0116.5 5v7a1.5 1.5 0 01-1.5 1.5H8.5l-3.5 3v-3a1.5 1.5 0 01-1.5-1.5z" />,
);
/** Comments: a speech bubble with two lines of text (distinct from IconMessage, the plain bubble used for feedback). */
export const IconComments = make(
  "IconComments",
  <>
    <path d="M3.5 5a1.5 1.5 0 011.5-1.5h10A1.5 1.5 0 0116.5 5v7a1.5 1.5 0 01-1.5 1.5H8.5l-3.5 3v-3a1.5 1.5 0 01-1.5-1.5z" />
    <path d="M7 7.25h6M7 10h3.5" />
  </>,
);
/** Inbox: archive a notification (a box with its lid). */
export const IconArchive = make(
  "IconArchive",
  <>
    <rect x="2.75" y="3.5" width="14.5" height="3.75" rx="1" />
    <path d="M4 7.25v8a1.25 1.25 0 001.25 1.25h9.5A1.25 1.25 0 0016 15.25v-8M8 10.5h4" />
  </>,
);
/** Inbox: mark as unread (a ring with its dot). */
export const IconUnread = make(
  "IconUnread",
  <>
    <circle cx="10" cy="10" r="6.5" />
    <circle cx="10" cy="10" r="2.25" fill="currentColor" stroke="none" />
  </>,
);

/** Polarein Notetaker: a small bot that sits in the call and takes the notes. */
export const IconNotetaker = make(
  "IconNotetaker",
  <>
    <rect x="3.5" y="6.5" width="13" height="9.5" rx="3" />
    <path d="M10 6.5V4M8.5 4h3" />
    <circle cx="7.5" cy="11" r="0.9" fill="currentColor" stroke="none" />
    <circle cx="12.5" cy="11" r="0.9" fill="currentColor" stroke="none" />
    <path d="M8 13.6h4" />
  </>,
);

export const IconSpeaker = make("IconSpeaker", <path d="M3.5 8v4h3l4 3.5v-11L6.5 8h-3zM13.5 7.5a3.6 3.6 0 010 5M15.6 5.6a6.5 6.5 0 010 8.8" />);
export const IconPhone = make("IconPhone", <path d="M6.2 3.5 8 7.2 6.4 8.6a9 9 0 0 0 5 5l1.4-1.6 3.7 1.8v2.4a1.3 1.3 0 0 1-1.4 1.3A12.6 12.6 0 0 1 2.5 4.9a1.3 1.3 0 0 1 1.3-1.4z" />);
export const IconPin = make("IconPin", <><path d="M10 17.5s5.5-4.9 5.5-9a5.5 5.5 0 1 0-11 0c0 4.1 5.5 9 5.5 9z" /><circle cx="10" cy="8.4" r="1.9" /></>);
export const IconMail = make("IconMail", <><rect x="2.75" y="4.5" width="14.5" height="11" rx="2" /><path d="M3.5 6.2 10 11l6.5-4.8" /></>);
export const IconSend = make("IconSend", <path d="M17 3 3 8.3l5.5 3.2L11.8 17 17 3zM8.5 11.5 17 3" />);
export const IconStop = make("IconStop", <rect x="5.5" y="5.5" width="9" height="9" rx="2" fill="currentColor" />);
export const IconMic = make("IconMic", <><rect x="7.5" y="2.75" width="5" height="9" rx="2.5" /><path d="M4.75 9.5a5.25 5.25 0 0 0 10.5 0M10 14.75v2.5" /></>);
