const paths = {
  calendar:'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM7 3v4m10-4v4M3 10h18M8 14h.1m4 0h.1m4 0h.1M8 17.5h.1m4 0h.1',
  search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0Zm-2 5.5 5 5',
  user:'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21c0-9 16-9 16 0',
  arrow:'M4 12h16m-7-7 7 7-7 7', chevron:'m9 6 6 6-6 6', left:'m15 6-6 6 6 6', down:'m6 9 6 6 6-6',
  plus:'M12 5v14M5 12h14',close:'M5 5l14 14M5 19 19 5',
  key:'M21 8a5.5 5.5 0 0 1-7.5 5.1L11 15.6V18H8v3H3v-4l7.6-7.6A5.5 5.5 0 1 1 21 8ZM16.5 7.5h.1',
  eye:'M2 12q10-15 20 0-10 15-20 0ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  hide:'M3 3l18 18M9 5q8-2 13 7l-3 4M5 7l-3 5q5 9 13 7',
  more:'M5 12a.7.7 0 1 1-1.4 0 .7.7 0 1 1 1.4 0ZM12.7 12a.7.7 0 1 1-1.4 0 .7.7 0 1 1 1.4 0ZM20.4 12a.7.7 0 1 1-1.4 0 .7.7 0 1 1 1.4 0Z',
  shield:'M12 2 3.5 5v6q0 7 8.5 11 8.5-4 8.5-11V5ZM8 12l3 3 5-6',
  room:'M3 21h18M5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16m-6-9h2',
  time:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2',
  refresh:'M20.4 9A9 9 0 1 0 20 16m.4-12v5.5h-5.5',
  check:'m4 13 5 5 11-12', alert:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v6m0 3.6v.1',
  edit:'M14 5l5 5M4 15 16 3q1-1 2 0l3 3q1 1 0 2L9 20l-6 1Z',
  exit:'M10 4H4v16h6m-2-8h13m-5-5 5 5-5 5',
  help:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM9 9a3 3 0 1 1 4 2.8q-1 .4-1 2.2m0 3v.1',
  copy:'M9 8h10q2 0 2 2v9q0 2-2 2H9q-2 0-2-2v-9q0-2 2-2ZM3 16V5q0-2 2-2h10'
};
export const icon = name => '<svg class="ico" width="20" height="20" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + paths[name] + '"/></svg>';
