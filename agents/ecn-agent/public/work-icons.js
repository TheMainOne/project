const jarvisOutlineIcons = Object.freeze({
  home: '<path d="M3.5 10a2 2 0 0 1 .74-1.55L11 3a1.6 1.6 0 0 1 2 0l6.76 5.45A2 2 0 0 1 20.5 10v9a2 2 0 0 1-2 2h-4v-6a1.5 1.5 0 0 0-1.5-1.5h-2A1.5 1.5 0 0 0 9.5 15v6h-4a2 2 0 0 1-2-2Z"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  table: '<rect x="2.5" y="3.5" width="19" height="17" rx="2.25"/><path d="M2.5 9h19m-19 5.75h19M9 9v11.5"/>',
  columns: '<rect x="2.5" y="3.5" width="19" height="17" rx="2.25"/><path d="M7 8v5.5M12 8v8m5-8v3"/>',
  approvals: '<rect x="3.25" y="3.25" width="17.5" height="17.5" rx="3"/><path d="m7.5 12 3 3 6-6.5"/>',
  tasks: '<path d="m2.75 5.5 1.75 1.75L8 3.75M11.5 5.5H21M2.75 12l1.75 1.75L8 10.25M11.5 12H21M2.75 18.5l1.75 1.75L8 16.75m3.5 1.75H21"/>',
  chart: '<path d="M3 3.5v15a2 2 0 0 0 2 2h16M8 16v-5m5 5V4m5 12V8"/>',
  settings: '<path d="M10.4 2.5h3.2l.7 2.35a7.5 7.5 0 0 1 2.1.87l2.16-1.16 2.26 2.26-1.16 2.16a7.5 7.5 0 0 1 .87 2.1l1.97.6v2.64l-1.97.6a7.5 7.5 0 0 1-.87 2.1l1.16 2.16-2.26 2.26-2.16-1.16a7.5 7.5 0 0 1-2.1.87l-.7 2.35h-3.2l-.7-2.35a7.5 7.5 0 0 1-2.1-.87l-2.16 1.16-2.26-2.26 1.16-2.16a7.5 7.5 0 0 1-.87-2.1l-1.97-.6v-2.64l1.97-.6a7.5 7.5 0 0 1 .87-2.1L3.18 6.82l2.26-2.26L7.6 5.72a7.5 7.5 0 0 1 2.1-.87Z" transform="translate(1.2 .3) scale(.9)"/><circle cx="12" cy="12" r="3.1"/>',
  sparkle: '<path d="M10 3c.84 6.42 2.08 7.94 8 9-5.92 1.06-7.16 2.58-8 9-.84-6.42-2.08-7.94-8-9 5.92-1.06 7.16-2.58 8-9ZM19 2.5v5M16.5 5h5M19 17.5V21m-1.75-1.75h3.5"/>',
  search: '<circle cx="10.5" cy="10.5" r="7.25"/><path d="m16 16 5 5"/>',
  bell: '<path d="M5.5 10a6.5 6.5 0 0 1 13 0c0 3 .5 4.5 1.75 6a1 1 0 0 1-.75 1.65h-15A1 1 0 0 1 3.75 16C5 14.5 5.5 13 5.5 10ZM12 2v1.5m-2.25 17a2.8 2.8 0 0 0 4.5 0"/>',
  plus: '<path d="M4.5 12h15M12 4.5v15"/>',
  x: '<path d="m5.5 5.5 13 13m0-13-13 13"/>',
  check: '<path d="m4 12 5 5 11-11"/>',
  circleCheck: '<circle cx="12" cy="12" r="9.25"/><path d="m7.75 12 3 3 5.5-6"/>',
  arrowRight: '<path d="M4 12h16m-6.75-6.75L20 12l-6.75 6.75"/>',
  arrowLeft: '<path d="M20 12H4m6.75-6.75L4 12l6.75 6.75"/>',
  chevronRight: '<path d="m9 5.5 6.5 6.5L9 18.5"/>',
  chevronDown: '<path d="m5.5 9 6.5 6.5L18.5 9"/>',
  calendar: '<rect x="3.25" y="4.5" width="17.5" height="16.5" rx="2.25"/><path d="M7.5 2.5v4m9-4v4M3.25 10h17.5"/>',
  more: '<g fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></g>',
  clock: '<circle cx="12" cy="12" r="9.25"/><path d="M12 6.5V12l3.75 2.5"/>',
  alert: '<path d="M10.4 4a1.84 1.84 0 0 1 3.2 0l8.1 14a1.8 1.8 0 0 1-1.6 2.75H3.9A1.8 1.8 0 0 1 2.3 18ZM12 9v4"/><path stroke-width="2.35" d="M12 16.5h.01"/>',
  comment: '<path d="M6 3.5h12a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H9l-5.75 3V6.5A3 3 0 0 1 6 3.5Z"/><path d="M8 9h8m-8 4h5"/>',
  paperclip: '<path d="m20 11-8.5 8.5a5.3 5.3 0 0 1-7.5-7.5l9-9a3.55 3.55 0 0 1 5 5l-9 9a1.77 1.77 0 0 1-2.5-2.5l8-8"/>',
  file: '<path d="M6.5 2.5H14l5.5 5.75V19.5a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2ZM14 2.5V8h5.25M8.5 12.5h7m-7 4h4.5"/>',
  activity: '<path d="M2 12h5l3.5-9 4 18 3-9H22"/>',
  send: '<path d="M3.2 10 20 3.05a.8.8 0 0 1 1 1L14.05 21a.85.85 0 0 1-1.6-.04L10 14l-6.77-2.4A.85.85 0 0 1 3.2 10ZM10 14 20.5 3.5"/>',
  user: '<circle cx="12" cy="7.25" r="4"/><path d="M4.5 21v-1.25a5 5 0 0 1 5-5h5a5 5 0 0 1 5 5V21"/>',
  users: '<circle cx="9" cy="7.5" r="3.75"/><path d="M2.5 20.5v-1.25a4.5 4.5 0 0 1 4.5-4.5h4a4.5 4.5 0 0 1 4.5 4.5v1.25M15.5 4a3.75 3.75 0 0 1 0 7.2m2.5 3.65a4.4 4.4 0 0 1 3.5 4.4v1.25"/>',
  filter: '<path d="M3 6.5h10m4.5 0H21M3 17.5h3.5m4.5 0H21"/><circle cx="15.25" cy="6.5" r="2.25"/><circle cx="8.75" cy="17.5" r="2.25"/>',
  sort: '<path d="M7.5 20V4L3.25 8.25M7.5 4l4.25 4.25m4.75-4.25v16l4.25-4.25M16.5 20l-4.25-4.25"/>',
  edit: '<path d="m4 15.75 12.5-12.5a2.25 2.25 0 0 1 3.2 0l1.05 1.05a2.25 2.25 0 0 1 0 3.2L8.25 20 3 21ZM14.5 5.25l4.25 4.25"/>',
  trash: '<path d="M3 6.5h18M9 6.5V4a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 4v2.5m-9.5 0 .9 13a2 2 0 0 0 2 1.85h7.2a2 2 0 0 0 2-1.85l.9-13M10 10.5v7m4-7v7"/>',
  rotate: '<path d="M3.5 3.5v6h6m-6 0a8.75 8.75 0 1 1 .7 7"/>',
  help: '<circle cx="12" cy="12" r="9.25"/><path d="M9 9a3 3 0 0 1 6 .25c0 2.75-3 2.5-3 4.5"/><path stroke-width="2.4" d="M12 17h.01"/>',
  box: '<path d="M12 2.25 21 7v10l-9 4.75L3 17V7ZM3 7l9 4.75L21 7M12 11.75v10M7.5 4.625l9 4.75v3.25"/>',
  building: '<path d="M2 21h20M4 21V4.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2V21m0-12h3a2 2 0 0 1 2 2v10M8 21v-4.5h3V21M8 7h.2M11 7h.2M8 11.5h.2m2.8 0h.2"/>',
  info: '<circle cx="12" cy="12" r="9.25"/><path d="M11 11h1v5.5m-1.5 0h3"/><path stroke-width="2.4" d="M12 7.5h.01"/>',
  external: '<path d="M10 4.5H5.75a2.25 2.25 0 0 0-2.25 2.25v11A2.25 2.25 0 0 0 5.75 20h11A2.25 2.25 0 0 0 19 17.75V14m-5-11h7v7M10 14 21 3"/>',
  layers: '<path d="M12 2.75 21.5 8 12 13.25 2.5 8ZM2.5 12.5l9.5 5.25 9.5-5.25m-19 4.25L12 22l9.5-5.25"/>',
  lock: '<rect x="4.5" y="10" width="15" height="11.25" rx="2.25"/><path d="M7.5 10V7a4.5 4.5 0 0 1 9 0v3M12 14v3"/>',
  pause: '<rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v9a1 1 0 0 0 1 1h1"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  menu: '<path d="M3.5 5.5h17m-17 6.5h17m-17 6.5h17"/>'
});

export function icon(name, size = 18) {
  if (!Object.hasOwn(jarvisOutlineIcons, name)) return "";
  const px = Number(size) > 0 && Number.isFinite(Number(size)) ? Number(size) : 18;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${jarvisOutlineIcons[name]}</svg>`;
}

export const logo="<svg width=\"34\" height=\"36\" viewBox=\"0 0 34 36\" fill=\"none\" aria-hidden=\"true\"><defs><linearGradient id=\"brandInk\" x1=\"0\" y1=\"0\" x2=\"1\" y2=\"1\"><stop stop-color=\"#367aff\"/><stop offset=\"1\" stop-color=\"#174ed6\"/></linearGradient></defs><rect x=\"0\" y=\"1\" width=\"34\" height=\"34\" rx=\"10\" fill=\"url(#brandInk)\"/><path d=\"M12 9h14l-4 13a8 8 0 0 1-15 0l4-1a4 4 0 0 0 7-1l2-7H11z\" fill=\"white\"/><path d=\"M8 9h2l-1 4H6z\" fill=\"#93c7ff\"/></svg>";
