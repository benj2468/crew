/**
 * The dashboard's one stylesheet, served at `/static/style.css`. Kept in a
 * module rather than a file on disk so `crew serve` needs no asset path, and
 * served from our origin because the CSP allows no inline styles.
 *
 * Design: a calm desk for one person checking on a team. Cool paper and
 * blue-black ink; one ultraviolet accent, used only for "needs you"; red
 * only for things that broke. The agents' own log entries are set in a serif
 * with a rule, so their notebook voice reads apart from the dashboard's.
 * System font stacks only: the CSP loads nothing from elsewhere.
 */
export const STYLE = `
:root{
  --paper:#f4f6f8; --card:#ffffff; --ink:#1c2430; --muted:#5e6b7a; --rule:#dce2e8;
  --accent:#5134d6; --accent-soft:#ece8fd; --bad:#b4232c; --bad-soft:#fbeaea; --ok:#3d7a57;
  --add:#e6f3ea; --del:#fbeaea; --hunk:#eef1f6;
  --sans:"Avenir Next","Segoe UI Variable Text","Segoe UI",Candara,"Noto Sans","DejaVu Sans",system-ui,sans-serif;
  --serif:Charter,"Bitstream Charter","Iowan Old Style","Sitka Text",Cambria,"Noto Serif","DejaVu Serif",serif;
  --mono:ui-monospace,"SF Mono","Cascadia Mono","DejaVu Sans Mono",Menlo,monospace;
  color-scheme:light dark;
}
@media (prefers-color-scheme:dark){:root{
  --paper:#12161c; --card:#1a2029; --ink:#e5e9ef; --muted:#97a3b2; --rule:#2a323d;
  --accent:#a493ff; --accent-soft:#272143; --bad:#ff8a8a; --bad-soft:#3a1e22; --ok:#7fc79b;
  --add:#173022; --del:#3a1e22; --hunk:#1f2632;
}}
*{box-sizing:border-box}
html{background:var(--paper)}
body{margin:0;color:var(--ink);font:16px/1.55 var(--sans);-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration-color:color-mix(in srgb,currentColor 35%,transparent);text-underline-offset:.18em}
a:hover{text-decoration-color:currentColor}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:2px}
code,pre{font-family:var(--mono);font-size:.84em}
h1,h2,h3{line-height:1.2;font-weight:650;letter-spacing:-.01em}
h1{font-size:1.95rem;margin:0 0 .6rem}
h2{font-size:1.25rem;margin:2.6rem 0 .9rem}
h3{font-size:1rem;margin:1.4rem 0 .4rem}
p{margin:.4rem 0}
.quiet{color:var(--muted)}
.lede{color:var(--muted);max-width:44rem}

header.top{display:flex;flex-wrap:wrap;align-items:baseline;gap:.4rem 2rem;padding:1rem clamp(1rem,4vw,3rem);border-bottom:1px solid var(--rule)}
.brand{font-weight:700;text-decoration:none;font-size:1.05rem}
.brand span{font-weight:400;color:var(--muted)}
.brand .mark{width:1.5rem;height:1.5rem;border-radius:5px;vertical-align:-.35rem;margin-right:.5rem}
nav{display:flex;flex-wrap:wrap;gap:.2rem 1.3rem}
nav a{text-decoration:none;color:var(--muted);padding:.15rem 0;border-bottom:2px solid transparent}
nav a:hover{color:var(--ink)}
nav a[aria-current=page]{color:var(--ink);border-bottom-color:var(--ink)}
main{max-width:66rem;margin:0 auto;padding:2.2rem clamp(1rem,4vw,3rem) 3rem}
footer.foot{max-width:66rem;margin:0 auto;padding:1.2rem clamp(1rem,4vw,3rem) 2.5rem;color:var(--muted);font-size:.85rem;border-top:1px solid var(--rule)}
.notice{max-width:66rem;margin:0 auto 1rem;padding:.55rem .9rem;border-radius:6px;background:var(--card);border:1px solid var(--rule);color:var(--muted);font-size:.92rem}
.notice.bad{color:var(--bad);background:var(--bad-soft);border-color:transparent}
.notice.dev{margin:.8rem auto 0;width:calc(100% - 2*clamp(1rem,4vw,3rem));max-width:60rem}

/* What needs you: the one loud thing on the page. */
.needs h1{font-size:clamp(1.9rem,4vw,2.6rem);margin-bottom:1.1rem}
.needs.calm h1{color:var(--ok)}
ol.actions{list-style:none;margin:0;padding:0;display:grid;gap:.7rem}
.action{position:relative;padding:.85rem 1.1rem .9rem 1.35rem;background:var(--card);border-radius:8px;border:1px solid var(--rule)}
.action::before{content:"";position:absolute;left:0;top:.7rem;bottom:.7rem;width:4px;border-radius:0 3px 3px 0;background:var(--accent)}
.action.k-blocked::before,.action.k-failed::before,.action.k-config::before{background:var(--bad)}
.action.k-stale::before,.action.k-spend::before{background:var(--muted)}
.action .kind{margin:0;font-size:.82rem;color:var(--accent);font-weight:600}
.action.k-blocked .kind,.action.k-failed .kind,.action.k-config .kind{color:var(--bad)}
.action.k-stale .kind,.action.k-spend .kind{color:var(--muted)}
.action .act{display:block;font-weight:600;font-size:1.05rem;margin:.1rem 0 .15rem;text-decoration:none}
.action .act:hover{text-decoration:underline}
.action .why{margin:0;color:var(--ink);max-width:60rem}
.action details{margin-top:.3rem;font-size:.9rem;color:var(--muted)}

/* The top row: what needs you, and beside it what is running now. */
.home-top{display:grid;grid-template-columns:minmax(0,1fr) minmax(15rem,20rem);gap:1.5rem 2.6rem;align-items:start}
.running{padding-top:.35rem}
.running h2{margin:0 0 .7rem;font-size:1rem;color:var(--muted)}
.running .idle{margin:0;font-weight:550}
.running .next{font-size:.9rem}
.run-now{padding:.75rem .95rem;background:var(--card);border:1px solid var(--rule);border-radius:8px;margin-bottom:.7rem}
.run-now .what{margin:0 0 .35rem;font-size:.85rem;color:var(--muted)}
.run-now .doing{margin:0;font-weight:600}
.run-now .doing a{text-decoration:none}
.run-now .meta{margin:.15rem 0 0;font-size:.85rem;color:var(--muted)}
.run-now .meta.late{color:var(--bad)}
.pulse{display:inline-block;margin-right:.45rem;vertical-align:.06em;width:.55rem;height:.55rem;border-radius:50%;background:var(--ok);animation:pulse 1.6s ease-in-out infinite}
@keyframes pulse{50%{opacity:.3}}
ol.so-far{list-style:none;margin:.55rem 0 0;padding:.45rem 0 0;border-top:1px solid var(--rule);font-size:.85rem;display:grid;gap:.15rem}
ol.so-far li.bad{color:var(--bad)}
ol.so-far a.quiet{text-decoration:none}
.run-now .cost{margin:.4rem 0 0;font-size:.78rem;color:var(--muted)}
@media (max-width:52rem){.home-top{grid-template-columns:1fr}}

/* The projects page, when one server shows several. */
header.top .up{text-decoration:none;color:var(--muted);font-size:.88rem}
header.top .up::after{content:" /";color:var(--rule)}
ul.projects{list-style:none;margin:0;padding:0;display:grid;gap:.7rem}
.project{padding:.85rem 1.1rem;background:var(--card);border:1px solid var(--rule);border-radius:8px}
.project h2{margin:0 0 .3rem;font-size:1.15rem;display:flex;align-items:baseline;gap:.5rem}
.project h2 a{text-decoration:none}
.project .doing{margin:.15rem 0}
.project p{margin:0}

/* The team. */
.agents{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,26rem),1fr));gap:0 2.4rem}
.agent{padding:1.1rem 0 1.2rem;border-top:1px solid var(--rule)}
.agent h3{margin:0;font-size:1.12rem;display:flex;align-items:baseline;gap:.5rem;flex-wrap:wrap}
.agent h3 a{text-decoration:none}
.agent h3 a:hover{text-decoration:underline}
.sub{font-weight:400;color:var(--muted);font-size:.9rem}
.dot{display:inline-block;width:.62rem;height:.62rem;border-radius:50%;background:var(--ok);flex:none;align-self:center}
.h-attention .dot{background:var(--accent)}
.h-problem .dot{background:var(--bad)}
.agent .status{font-size:1.02rem;font-weight:550;margin:.35rem 0 .1rem}
.h-problem .status{color:var(--bad)}
.h-attention .status{color:var(--accent)}
.agent .meta{color:var(--muted);font-size:.92rem;margin:0}
.agent .cost{color:var(--muted);font-size:.8rem;margin:.5rem 0 0}

/* The agents' own voice. */
blockquote.log{margin:.75rem 0 0;padding:.1rem 0 .1rem 1rem;border-left:2px solid var(--rule);font-family:var(--serif);font-size:.98rem;line-height:1.6;max-width:42rem}
blockquote.log p{margin:.25rem 0}
blockquote.log .lbl{font-family:var(--sans);font-size:.78rem;font-weight:650;color:var(--muted);margin-right:.3rem}
blockquote.log .blocked{color:var(--bad)}
blockquote.log .blocked .lbl{color:var(--bad)}
blockquote.log footer{font-family:var(--sans);font-size:.8rem;color:var(--muted);margin-top:.3rem}
blockquote.log code{font-size:.8em}

/* What happened. */
ul.events{list-style:none;margin:0;padding:0}
ul.events li{display:grid;grid-template-columns:7.5rem 6.5rem 1fr;gap:.8rem;padding:.42rem 0;border-bottom:1px solid var(--rule);align-items:baseline}
ul.events .when{color:var(--muted);font-size:.88rem;white-space:nowrap}
ul.events .who{color:var(--muted);font-size:.88rem}
ul.events a{text-decoration:none}
ul.events a:hover{text-decoration:underline}
ul.events li.f-merged a{color:var(--ok)}
ul.events li.f-blocked a,ul.events li.f-escalated a{color:var(--bad)}
ul.events li.f-flagged a{color:var(--accent)}
.feed .more{margin-top:.6rem;font-size:.92rem}
.elsewhere ul{list-style:none;padding:0;margin:0;display:grid;gap:.35rem}
.elsewhere li{color:var(--muted)}
.elsewhere li a{color:var(--ink);font-weight:550}

/* The role page. */
.role-head h1{display:flex;align-items:center;gap:.6rem}
.role-head .dot{width:.8rem;height:.8rem}
.role-head .status{font-size:1.2rem;font-weight:550;margin:.6rem 0 .2rem}
ul.insights{list-style:none;padding:0;margin:0;display:grid;gap:.9rem}
.insight{padding:.9rem 1.1rem;background:var(--card);border:1px solid var(--rule);border-radius:8px}
.insight .finding{font-weight:550;margin:0 0 .25rem}
.insight .advice{color:var(--muted);margin:0}
.insight details{margin-top:.5rem;font-size:.9rem}
ul.evidence{columns:2 22rem;padding-left:1.1rem;margin:.4rem 0}
.prompt-part{border-top:1px solid var(--rule);padding:.6rem 0}
.prompt-part summary{font-weight:550}

/* The backlog board. Columns are quiet wells; cards are the only white things
   on the page; urgency is a pill and a left rule, the accent for high, red for
   critical. Staged changes are dashed, so what is not on the ref yet looks it. */
main.wide{max-width:none;padding-bottom:7rem}
.backlog-head{max-width:66rem}
.backlog-head h1{margin-bottom:.2rem}
.kb-bar{position:sticky;top:0;z-index:5;display:flex;flex-wrap:wrap;align-items:center;gap:.6rem 1rem;padding:.75rem 0;margin-top:1rem;background:var(--paper);border-bottom:1px solid var(--rule)}
.kb-search{flex:1 1 20rem;min-width:14rem;padding:.5rem .75rem;font-size:.95rem}
.kb-filters,.kb-view,.kb-end{display:flex;flex-wrap:wrap;align-items:center;gap:.45rem}
.kb-filters select,.kb-tagin{font-size:.88rem;padding:.35rem .45rem}
.kb-tagin{width:10rem}
.kb-end{margin-left:auto}
.kb-lbl{font-size:.82rem;color:var(--muted)}
.segs{display:inline-flex;border:1px solid var(--rule);border-radius:6px;overflow:hidden}
.segs .seg{margin:0;border:0;border-radius:0;font-size:.85rem;padding:.3rem .7rem;background:var(--card);color:var(--muted)}
.segs .seg+.seg{border-left:1px solid var(--rule)}
.segs .seg.on{background:var(--ink);color:var(--paper)}
.kb-check{display:inline-flex;align-items:center;gap:.3rem;font-size:.88rem;color:var(--muted);cursor:pointer}
.kb-countall{font-size:.85rem;color:var(--muted);white-space:nowrap}
.kb-chips{display:flex;flex-wrap:wrap;gap:.35rem;min-height:.6rem;padding:.5rem 0 0}
.kb-chips:empty{padding:0}
.chip{display:inline-flex;align-items:center;gap:.2rem;font-size:.8rem;padding:.1rem .5rem;border-radius:999px;background:var(--hunk);border:1px solid var(--rule);margin:0}
.chip.on{background:var(--accent-soft);border-color:transparent;color:var(--accent);cursor:pointer}
.chip button{margin:0;padding:0 .15rem;border:0;background:none;color:var(--muted);font-size:.95rem;line-height:1}
button.linkish{border:0;background:none;padding:0 .2rem;margin:0;color:var(--muted);text-decoration:underline;text-underline-offset:.18em;font-size:.85rem}
button.linkish:hover{color:var(--ink)}

.kb-board{display:flex;gap:1rem;align-items:flex-start;overflow-x:auto;padding:1rem 0 1.5rem;scroll-snap-type:x proximity}
.kb-col{flex:1 1 0;min-width:17.5rem;max-width:30rem;min-height:12rem;background:color-mix(in srgb,var(--hunk) 70%,transparent);border:1px solid transparent;border-radius:10px;padding:.55rem .55rem .7rem;scroll-snap-align:start;transition:background .12s,border-color .12s}
.dragging .kb-col{border-style:dashed;border-color:var(--rule)}
.kb-col.over{background:var(--accent-soft);border-color:var(--accent)}
.kb-colhead{display:flex;align-items:baseline;justify-content:space-between;padding:.15rem .35rem .55rem}
.kb-colhead h2{margin:0;font-size:.92rem;font-weight:650}
.kb-count{font-size:.8rem;color:var(--muted);font-variant-numeric:tabular-nums}
.kb-list{display:grid;gap:.5rem}
.kb-empty{margin:.4rem .35rem;font-size:.85rem;color:var(--muted)}
.kb-card{position:relative;background:var(--card);border:1px solid var(--rule);border-radius:8px;padding:.6rem .75rem .65rem .9rem;cursor:grab;box-shadow:0 1px 2px rgb(0 0 0/.04);transition:box-shadow .12s,transform .12s}
.kb-card:hover{box-shadow:0 3px 10px rgb(0 0 0/.08)}
.kb-card:active{cursor:grabbing}
.kb-card.dragging{opacity:.45}
.kb-card::before{content:"";position:absolute;left:0;top:.55rem;bottom:.55rem;width:3px;border-radius:0 3px 3px 0;background:transparent}
.kb-card.p-critical::before{background:var(--bad)}.kb-card.p-high::before{background:var(--accent)}
.kb-card.p-low .kb-title,.kb-card.p-deferred .kb-title{color:var(--muted)}
.kb-card.staged{border-style:dashed;border-color:var(--accent)}
.kb-top{display:flex;align-items:center;gap:.4rem;font-size:.75rem;color:var(--muted);margin-bottom:.2rem}
.kb-id{font-family:var(--mono)}
.kb-type{text-transform:lowercase}
.kb-type.t-bug{color:var(--bad)}
.pill{padding:0 .4rem;border-radius:4px;font-weight:600;background:var(--hunk);color:var(--muted)}
.pill.p-critical{background:var(--bad-soft);color:var(--bad)}.pill.p-high{background:var(--accent-soft);color:var(--accent)}
.kb-staged{margin-left:auto;color:var(--accent);font-weight:600}
.kb-card.proposed{border-color:color-mix(in srgb,var(--ok) 55%,var(--rule))}
.kb-pr{margin-left:auto;color:var(--ok);font-weight:600;text-decoration:none}
.tray-note{display:flex;justify-content:space-between;gap:1rem;font-size:.88rem;color:var(--muted);padding:.15rem 0}
.kb-title{margin:0;font-size:.92rem;font-weight:550;line-height:1.35;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.kb-foot{display:flex;flex-wrap:wrap;gap:.25rem;margin-top:.45rem;font-size:.74rem}
.kb-foot .own{padding:0 .4rem;border-radius:999px;background:var(--ink);color:var(--paper);font-weight:600}
.kb-foot .tagc{padding:0 .4rem;border-radius:999px;border:1px solid var(--rule);color:var(--muted);cursor:pointer}
.kb-foot .tagc:hover{border-color:var(--accent);color:var(--accent)}
.kb-foot .wip{color:var(--ok);font-weight:600;text-decoration:none}
.kb-foot .wip:hover{text-decoration:underline}
.kb-foot .more{color:var(--muted)}
.kb-foot .blk{color:var(--bad)}

.tray{position:fixed;left:50%;bottom:1rem;transform:translateX(-50%);z-index:10;width:min(46rem,calc(100% - 2rem));background:var(--card);border:1px solid var(--rule);border-radius:12px;box-shadow:0 10px 30px rgb(0 0 0/.16);padding:.7rem 1rem}
.tray[hidden]{display:none}
.tray-ok{display:flex;justify-content:space-between;gap:1rem;color:var(--ok);font-size:.92rem;padding:.15rem 0}
.tray-ok a{color:inherit;font-weight:600}
.tray-list summary{font-weight:600;color:var(--ink)}
.tray-list ul{list-style:none;padding:0;margin:.3rem 0;max-height:12rem;overflow:auto;font-size:.88rem}
.tray-list li{padding:.2rem 0;border-bottom:1px solid var(--rule);display:flex;gap:.3rem;align-items:baseline}
.tray-list li .undo{margin-left:auto}
.tray-errors{color:var(--bad);font-size:.88rem;margin:.4rem 0;padding-left:1.1rem}
.tray-actions{display:flex;justify-content:flex-end;gap:.5rem;margin-top:.4rem}
.tray-actions button{margin:0}
button:disabled{opacity:.55;cursor:progress}

.scrim{position:fixed;inset:0;z-index:20;background:rgb(10 14 20/.35)}
.drawer{position:fixed;top:0;right:0;bottom:0;z-index:21;width:min(38rem,100%);background:var(--paper);border-left:1px solid var(--rule);box-shadow:-10px 0 30px rgb(0 0 0/.18);display:flex;flex-direction:column}
.has-drawer{overflow:hidden}
.d-head{display:flex;justify-content:space-between;align-items:flex-start;padding:1rem 1.2rem .6rem;border-bottom:1px solid var(--rule)}
.d-id{margin:0;font-family:var(--mono);font-weight:600}
.d-path{margin:.1rem 0 0;font-size:.8rem;color:var(--muted);overflow-wrap:anywhere}
.d-close{margin:0;border:0;background:none;font-size:1.5rem;line-height:1;color:var(--muted);padding:0 .3rem}
.d-form{flex:1;display:flex;flex-direction:column;gap:.85rem;padding:1rem 1.2rem 1.2rem;overflow:auto}
.d-field{display:flex;flex-direction:column;gap:.3rem;font-size:.85rem;color:var(--muted)}
.d-field.grow{flex:1;min-height:14rem}
.d-field.grow textarea{flex:1;resize:vertical}
.d-title{font-size:1.05rem;font-weight:550;color:var(--ink)}
.d-row{display:grid;grid-template-columns:repeat(3,1fr);gap:.7rem}
.d-owners{margin:0;font-size:.8rem}
.d-body{font-family:var(--mono);font-size:.84rem;line-height:1.5}
.chips-edit{display:flex;flex-wrap:wrap;gap:.3rem;align-items:center;padding:.3rem .4rem;background:var(--card);border:1px solid var(--rule);border-radius:6px;cursor:text}
.chips-edit input{border:0;padding:.2rem;flex:1;min-width:8rem;background:transparent}
.chips-edit input:focus{outline:none}
.chips-edit:focus-within{outline:2px solid var(--accent);outline-offset:1px}
.d-err{margin:0;color:var(--bad);font-size:.88rem;min-height:1em}
.d-actions{display:flex;gap:.5rem;align-items:center}
.d-actions .spacer{flex:1}
.d-actions button{margin:0}
@media (max-width:40rem){.d-row{grid-template-columns:1fr}.kb-end{margin-left:0}}

/* Shared furniture. */
details>summary{cursor:pointer;color:var(--muted)}
details>summary:hover{color:var(--ink)}
details[open]>summary{margin-bottom:.4rem}
.button,button{display:inline-block;font:inherit;font-size:.9rem;padding:.3rem .8rem;border:1px solid var(--rule);background:var(--card);color:var(--ink);border-radius:6px;text-decoration:none;cursor:pointer;margin-left:.2rem}
.button:hover,button:hover{border-color:var(--muted)}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}
.tag{display:inline-block;font-size:.82rem;padding:0 .45rem;border-radius:4px;background:var(--hunk);white-space:nowrap}
.tag.bad{background:var(--bad-soft);color:var(--bad)}
.tag.quiet{color:var(--muted);background:transparent;padding:0}
.bad{color:var(--bad)}
ul.problems{padding-left:1.1rem}
ul.problems li.error{color:var(--bad)}
ul.plain{list-style:none;padding:0;margin:.2rem 0}
ul.plain li{padding:.15rem 0}
ul.paths{columns:2 20rem;padding-left:1.1rem;margin:.3rem 0;font-size:.92rem}
.prose{white-space:pre-line;max-width:46rem}
table{border-collapse:collapse;width:100%;font-size:.93rem;margin:.4rem 0}
th,td{text-align:left;vertical-align:top;padding:.45rem .6rem .45rem 0;border-bottom:1px solid var(--rule)}
th{font-weight:600;color:var(--muted);font-size:.82rem}
td.num{text-align:right;white-space:nowrap}
td.nw{white-space:nowrap}
table.dirs{width:auto}table.dirs meter{width:10rem}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr));gap:0 2rem}
dl{display:grid;grid-template-columns:max-content 1fr;gap:.25rem 1rem;margin:.4rem 0}
dt{color:var(--muted)}dd{margin:0}
pre{white-space:pre-wrap;word-break:break-word;background:var(--card);border:1px solid var(--rule);border-radius:6px;padding:.7rem .9rem;margin:.4rem 0;max-height:36rem;overflow:auto;line-height:1.5}
pre.prompt{max-height:none;font-size:.8rem}
form.filters{display:flex;flex-wrap:wrap;gap:.8rem;align-items:end;margin:.4rem 0 1rem}
form.filters label{display:flex;flex-direction:column;font-size:.82rem;color:var(--muted)}
input,select,textarea{font:inherit;color:var(--ink);background:var(--card);border:1px solid var(--rule);border-radius:6px;padding:.4rem .5rem}
textarea{font-family:var(--mono);font-size:.84rem;width:100%;line-height:1.5}
form.editor .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr));gap:.8rem 1.2rem;margin:1rem 0}
form.editor label{display:flex;flex-direction:column;gap:.25rem;font-size:.88rem;color:var(--muted)}
form.editor label.wide{grid-column:1/-1}
.buttons{margin-top:1rem}
.preview{margin-top:2.4rem;padding-top:.4rem;border-top:2px solid var(--rule)}
pre.diff{padding:.4rem 0}pre.diff span{display:block;padding:0 .9rem}
pre.diff .a{background:var(--add)}pre.diff .d{background:var(--del)}pre.diff .h{background:var(--hunk);color:var(--muted)}pre.diff .f{color:var(--muted)}
.session{border-top:1px solid var(--rule)}
.session h3{font-size:1.05rem;margin:1.2rem 0 .3rem}

/* A run's story: phases, and in each, one line of hand-offs per pull request. */
.story{display:grid;gap:.6rem}
.phase-name{margin:0 0 .1rem;font-size:.82rem;font-weight:600;color:var(--muted)}
.turn{margin:0}
.thread{display:grid;grid-template-columns:8.5rem minmax(0,1fr);gap:0 .8rem;padding:.12rem 0}
.thread .pr{margin:0;white-space:nowrap}
.story .who{font-weight:600}
ol.baton{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap}
ol.baton li+li::before{content:"→";margin:0 .45rem;color:var(--muted)}
ol.baton a,.turn a{text-decoration:none}
ol.baton a:hover,.turn a:hover{text-decoration:underline}
.transcript>*{margin:.55rem 0}
.t-init,.t-final{padding:.6rem .9rem;background:var(--card);border:1px solid var(--rule);border-radius:6px}
.t-final.bad{border-color:var(--bad)}
.t-tool .tool{margin:0;font-size:.82rem;font-weight:600;color:var(--muted)}
.t-tool pre{border-left:3px solid var(--rule)}
pre.t-text{font-family:var(--serif);font-size:.95rem;border:none;background:transparent;padding:0 0 0 1rem;border-left:2px solid var(--rule);border-radius:0}

@media (max-width:40rem){
  ul.events li,.thread{grid-template-columns:1fr;gap:0}
  h2{margin-top:2rem}
}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
`;
