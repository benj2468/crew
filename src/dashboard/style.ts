/**
 * The dashboard's one stylesheet, served at `/static/style.css`. Kept in a
 * module rather than a file on disk so `crew serve` needs no asset path, and
 * served from our origin because the CSP allows no inline styles.
 */
export const STYLE = `
:root{--bg:#fbfbfa;--fg:#1d1d1f;--muted:#6b6b70;--line:#e2e2e0;--card:#fff;--accent:#2f5bd3;
--ok:#1f7a3a;--warn:#9a6400;--err:#b3261e;--add:#e6f4ea;--del:#fde8e7;--hunk:#eef2fb;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#161618;--fg:#e8e8ea;--muted:#9a9aa2;--line:#2c2c30;--card:#1e1e21;--accent:#7fa2ff;
--ok:#6fcf8a;--warn:#e0b050;--err:#ff8a80;--add:#17331f;--del:#3a1b1a;--hunk:#1d2438}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
header{display:flex;flex-wrap:wrap;gap:1rem;align-items:center;padding:.6rem 1rem;border-bottom:1px solid var(--line);background:var(--card)}
.brand{font-weight:700}.brand span{font-weight:400;color:var(--muted)}
nav a{margin-right:.8rem;color:var(--fg);text-decoration:none;padding:.2rem 0}nav a.active{border-bottom:2px solid var(--accent)}
.ref{margin-left:auto;color:var(--muted);font-size:12px}
main{padding:1rem;max-width:1400px;margin:0 auto}
h1{font-size:1.4rem;margin:.2rem 0 1rem}h2{font-size:1.1rem;margin:1.4rem 0 .5rem}h3{font-size:1rem;margin:1rem 0 .4rem}h4{margin:1rem 0 .3rem}
a{color:var(--accent)}
table{border-collapse:collapse;width:100%;background:var(--card);margin:.3rem 0}
th,td{border-bottom:1px solid var(--line);padding:.35rem .5rem;text-align:left;vertical-align:top}
th{font-weight:600;color:var(--muted);font-size:12px}
td.num{text-align:right;white-space:nowrap}table.dirs{width:auto}table.dirs meter{width:12rem}
tr.sub td{border-bottom:none;padding-top:0}
code,pre,.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px}
pre{white-space:pre-wrap;word-break:break-word;background:var(--card);border:1px solid var(--line);padding:.6rem;margin:.3rem 0;max-height:40rem;overflow:auto}
pre.prompt{max-height:none}
.muted{color:var(--muted)}.ok{color:var(--ok)}.error{color:var(--err)}.warning{color:var(--warn)}
.banner{padding:.5rem .8rem;border:1px solid var(--line);background:var(--card);margin:.6rem 1rem}
main .banner{margin:.6rem 0}.banner.warn{border-left:4px solid var(--warn)}.banner.error{border-left:4px solid var(--err)}
ul.problems{padding-left:1.2rem}ul.problems li.error{color:var(--err)}ul.problems li.warning{color:var(--warn)}
ul.paths{columns:2;padding-left:1.2rem;margin:.3rem 0}
.chip{display:inline-block;padding:0 .45rem;border-radius:999px;border:1px solid var(--line);font-size:12px;white-space:nowrap;background:var(--card)}
.r-opened,.r-updated,.r-approve{color:var(--ok)}.r-changes,.s-changes,.s-flagged,.s-warn,.st-needs-human{color:var(--warn)}
.r-blocked,.r-none,.s-escalated,.s-fatal{color:var(--err)}.r-noop{color:var(--muted)}.st-approved{color:var(--ok)}
.who{color:var(--muted);font-size:12px}
a.flag{color:var(--err);font-weight:600}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(18rem,1fr));gap:1rem}
dl{display:grid;grid-template-columns:max-content 1fr;gap:.2rem .8rem;margin:.3rem 0}dt{color:var(--muted)}dd{margin:0}
details{margin:.3rem 0}summary{cursor:pointer}
.button,button{display:inline-block;font:inherit;padding:.35rem .8rem;border:1px solid var(--line);background:var(--card);color:var(--fg);border-radius:4px;text-decoration:none;cursor:pointer}
button.primary{background:var(--accent);color:#fff;border-color:var(--accent)}
form.editor .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(16rem,1fr));gap:.6rem 1rem;margin:.6rem 0}
form.editor label{display:flex;flex-direction:column;gap:.2rem;color:var(--muted);font-size:12px}
form.editor label.wide{grid-column:1/-1;margin:.6rem 0}
input,select,textarea{font:inherit;color:var(--fg);background:var(--card);border:1px solid var(--line);padding:.35rem;border-radius:4px}
textarea{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;width:100%}
form.filters{display:flex;gap:.8rem;align-items:end;margin:.4rem 0}
.preview{border-top:2px solid var(--line);margin-top:1.5rem}
pre.diff{padding:0}pre.diff span{display:block;padding:0 .6rem}pre.diff .a{background:var(--add)}pre.diff .d{background:var(--del)}
pre.diff .h{background:var(--hunk);color:var(--muted)}pre.diff .f{color:var(--muted);font-weight:600}
ul.events{list-style:none;padding:0}ul.events li{padding:.15rem 0;border-bottom:1px solid var(--line)}
.transcript>*{margin:.4rem 0}.t-init,.t-final{padding:.4rem .6rem;border:1px solid var(--line);background:var(--card)}
.t-tool pre{border-left:3px solid var(--accent)}.t-final.error{border-left:4px solid var(--err)}
.t-result.error summary{color:var(--err)}pre.t-text{border-left:3px solid var(--ok)}
`;
