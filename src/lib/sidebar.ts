/* Desktop sidebar state keys and the pre-paint script (root layout <head>). Used by src/components/shell/SidebarCollapse.tsx. */
export const SIDEBAR_KEY = "pbs.sidebar";
export const SIDEBAR_WIDTH_KEY = "pbs.sidebar.width";
export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 400;
export const SIDEBAR_DEFAULT = 240;

export const SIDEBAR_SCRIPT = `(function(){try{var d=document.documentElement;if(localStorage.getItem("${SIDEBAR_KEY}")==="collapsed")d.setAttribute("data-sidebar","collapsed");var w=+localStorage.getItem("${SIDEBAR_WIDTH_KEY}");if(w>=${SIDEBAR_MIN}&&w<=${SIDEBAR_MAX})d.style.setProperty("--sidebar-w",w+"px")}catch(e){}})()`;
