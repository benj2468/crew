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
.session h2{font-size:1.05rem;margin:1.2rem 0 .3rem}
.transcript>*{margin:.55rem 0}
.t-init,.t-final{padding:.6rem .9rem;background:var(--card);border:1px solid var(--rule);border-radius:6px}
.t-final.bad{border-color:var(--bad)}
.t-tool .tool{margin:0;font-size:.82rem;font-weight:600;color:var(--muted)}
.t-tool pre{border-left:3px solid var(--rule)}
pre.t-text{font-family:var(--serif);font-size:.95rem;border:none;background:transparent;padding:0 0 0 1rem;border-left:2px solid var(--rule);border-radius:0}

@media (max-width:40rem){
  ul.events li{grid-template-columns:1fr;gap:0}
  h2{margin-top:2rem}
}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
`;
