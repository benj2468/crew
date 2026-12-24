/**
 * The backlog board's script, served at `/static/board.js`: the one script
 * the dashboard has (design 02, "Views"). Kept in a module, like the
 * stylesheet, so `crew serve` needs no asset path; served from our origin so
 * the CSP can keep refusing inline and foreign scripts.
 *
 * It reads `/beans.json`, draws the board, and stages moves, edits and new
 * beans in `localStorage` until the manager proposes them, when it posts them
 * to `/beans/propose` (form-encoded, with the page's CSRF token). The server
 * checks every change again; nothing here is trusted.
 *
 * Bean text is written by agents, so the script builds the DOM with
 * `textContent` and attributes only, never `innerHTML`. Plain JavaScript, no
 * build step; written without backticks or dollar-brace so it can live in
 * this template literal untouched.
 */
export const BOARD_JS = String.raw`
(function () {
  "use strict";
  var root = document.getElementById("board");
  if (!root) return;

  var FIELDS = ["title", "status", "type", "priority", "tags", "blockedBy", "body"];
  var LABEL = { draft: "Draft", todo: "To do", "in-progress": "In progress", completed: "Completed", scrapped: "Scrapped",
    critical: "Critical", high: "High", normal: "Normal", low: "Low", deferred: "Deferred" };
  var DONE = ["completed", "scrapped"];

  var S = {
    data: null,
    base: new Map(),
    staged: new Map(),
    // Changes already proposed, shown in place until the ref moves on (the PR merged, or anything else landed).
    proposed: new Map(),
    nextNew: 1,
    filters: { q: "", owner: "", type: "", priority: "", tags: [], group: "status", done: false },
    drag: null,
    busy: false,
    result: null,
    errors: [],
  };

  // ------------------------------------------------------------ DOM helpers

  function el(tag, props, kids) {
    var n = document.createElement(tag);
    if (props) {
      for (var k in props) {
        var v = props[k];
        if (v === null || v === undefined || v === false) continue;
        if (k === "class") n.className = v;
        else if (k === "text") n.textContent = v;
        else if (k.slice(0, 2) === "on") n.addEventListener(k.slice(2), v);
        else if (k === "value") n.value = v;
        else if (k === "checked" || k === "selected" || k === "disabled") n[k] = !!v;
        else n.setAttribute(k, v === true ? "" : String(v));
      }
    }
    (kids || []).forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      n.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    });
    return n;
  }
  function label(v) { return LABEL[v] || v; }
  function select(name, value, options, onchange) {
    return el("select", { name: name, "aria-label": name, onchange: onchange },
      options.map(function (o) { return el("option", { value: o[0], selected: o[0] === value, text: o[1] }); }));
  }

  // ------------------------------------------------------------ state

  function storageKey() { return "crew-board:" + S.data.project; }
  function save() {
    try {
      localStorage.setItem(storageKey(), JSON.stringify({
        items: Array.from(S.staged.entries()),
        nextNew: S.nextNew,
        proposed: { sha: S.data.sha, items: Array.from(S.proposed.entries()) },
      }));
    } catch (e) { /* private mode: staging still works for this visit */ }
  }
  function restore() {
    try {
      var saved = JSON.parse(localStorage.getItem(storageKey()) || "null");
      if (!saved || !Array.isArray(saved.items)) return;
      saved.items.forEach(function (it) {
        var key = it[0], edit = it[1];
        if (typeof key !== "string" || !edit || typeof edit !== "object") return;
        if (key.indexOf("new:") === 0 || S.base.has(key)) S.staged.set(key, edit);
      });
      S.nextNew = saved.nextNew || S.staged.size + 1;
      if (saved.proposed && saved.proposed.sha === S.data.sha && Array.isArray(saved.proposed.items)) {
        saved.proposed.items.forEach(function (it) {
          if (typeof it[0] === "string" && it[1] && it[1].edit && (isNew(it[0]) || S.base.has(it[0]))) S.proposed.set(it[0], it[1]);
        });
      }
      // Drop what the ref has since caught up with (the PR was merged).
      Array.from(S.staged.keys()).forEach(function (k) { if (!k.startsWith("new:")) restage(k, {}); });
    } catch (e) { /* a corrupt entry only loses the staged changes */ }
  }

  function isNew(key) { return key.indexOf("new:") === 0; }
  function sameValue(a, b) {
    if (Array.isArray(a) || Array.isArray(b)) return (a || []).join("\u0000") === (b || []).join("\u0000");
    if (typeof a === "string" && typeof b === "string") return a.replace(/\s+$/, "") === b.replace(/\s+$/, "");
    return a === b;
  }
  /** The bean as the ref has it plus what is already proposed: what a staged change is measured against. */
  function committed(key) {
    var b = S.base.get(key) || { title: "", status: "todo", type: "task", priority: "normal", tags: [], blockedBy: [], body: "" };
    var p = S.proposed.get(key);
    return Object.assign({}, b, p ? p.edit : {});
  }
  function eff(key) {
    return Object.assign(committed(key), S.staged.get(key) || {}, { key: key });
  }
  /**
   * The column a bean is in. "In progress" comes from open pull requests, not
   * the bean's file, unless a change to its status is staged or proposed.
   */
  function shown(key) {
    var b = eff(key), was = S.base.get(key);
    return was && b.status === was.status ? was.shownStatus : b.status;
  }
  function valueIn(key, field) { return field === "status" ? shown(key) : eff(key)[field]; }
  function allKeys() {
    var extra = Array.from(S.proposed.keys()).concat(Array.from(S.staged.keys())).filter(isNew);
    return Array.from(S.base.keys()).concat(extra.filter(function (k, i) { return extra.indexOf(k) === i; }));
  }
  /** Merge the patch into the key's staged edit, keeping only what differs from the ref and what is proposed. */
  function restage(key, patch) {
    var next = Object.assign({}, S.staged.get(key) || {}, patch);
    if (!isNew(key)) {
      var b = committed(key);
      FIELDS.forEach(function (f) { if (f in next && sameValue(next[f], b[f])) delete next[f]; });
    }
    if (Object.keys(next).length) S.staged.set(key, next);
    else S.staged.delete(key);
  }
  function stage(key, patch) {
    restage(key, patch);
    S.result = null;
    S.errors = [];
    save();
    render();
  }
  function unstage(key) {
    S.staged.delete(key);
    save();
    render();
  }

  function owners(tags) {
    return S.data.roles.filter(function (r) {
      return tags.indexOf("agent::" + r.name) >= 0 || (r.beanTags || []).some(function (t) { return tags.indexOf(t) >= 0; });
    }).map(function (r) { return r.name; });
  }
  function rank(p) { var i = S.data.priorities.indexOf(p); return i < 0 ? 2 : i; }
  function byUrgency(a, b) {
    var x = eff(a), y = eff(b);
    return rank(x.priority) - rank(y.priority) || String(y.updatedAt || "~").localeCompare(String(x.updatedAt || "~"));
  }
  function matches(b) {
    var f = S.filters;
    if (f.q) {
      var hay = [isNew(b.key) ? "" : b.key, b.title, b.body || "", b.tags.join(" ")].join("\n").toLowerCase();
      var words = f.q.toLowerCase().split(/\s+/).filter(Boolean);
      if (!words.every(function (w) { return hay.indexOf(w) >= 0; })) return false;
    }
    if (f.type && b.type !== f.type) return false;
    if (f.priority && b.priority !== f.priority) return false;
    if (f.tags.length && !f.tags.every(function (t) { return b.tags.indexOf(t) >= 0; })) return false;
    if (f.owner) {
      var o = owners(b.tags);
      if (f.owner === "-" ? o.length : o.indexOf(f.owner) < 0) return false;
    }
    if (!f.done && DONE.indexOf(b.status) >= 0 && f.group !== "status") return false;
    return true;
  }
  function allTags() {
    var count = new Map();
    allKeys().forEach(function (k) { eff(k).tags.forEach(function (t) { count.set(t, (count.get(t) || 0) + 1); }); });
    return Array.from(count.entries()).sort(function (a, b) { return b[1] - a[1] || a[0].localeCompare(b[0]); }).map(function (e) { return e[0]; });
  }

  // ------------------------------------------------------------ URL

  function readUrl() {
    var p = new URLSearchParams(location.search);
    var f = S.filters;
    f.q = p.get("q") || "";
    f.owner = p.get("owner") || "";
    f.type = p.get("type") || "";
    f.priority = p.get("priority") || "";
    f.tags = p.getAll("tag");
    f.group = p.get("group") === "priority" ? "priority" : "status";
    f.done = p.get("done") === "1";
  }
  function writeUrl() {
    var f = S.filters, p = new URLSearchParams();
    if (f.q) p.set("q", f.q);
    if (f.owner) p.set("owner", f.owner);
    if (f.type) p.set("type", f.type);
    if (f.priority) p.set("priority", f.priority);
    f.tags.forEach(function (t) { p.append("tag", t); });
    if (f.group !== "status") p.set("group", f.group);
    if (f.done) p.set("done", "1");
    var s = p.toString();
    history.replaceState(null, "", location.pathname + (s ? "?" + s : ""));
  }

  // ------------------------------------------------------------ toolbar

  var bar, chipsRow, countEl, boardEl, trayEl, drawerEl, tagList;

  function buildToolbar() {
    var f = S.filters;
    var search = el("input", { type: "search", class: "kb-search", placeholder: "Search titles, ids, descriptions, tags   ( / )", value: f.q,
      "aria-label": "Search", oninput: function (e) { f.q = e.target.value; changed(); } });
    var roleOpts = [["", "Any owner"]].concat(S.data.roles.map(function (r) { return [r.name, r.title === r.name ? r.name : r.name + " (" + r.title + ")"]; }), [["-", "No owner"]]);
    var owner = select("Owner", f.owner, roleOpts, function (e) { f.owner = e.target.value; changed(); });
    var type = select("Type", f.type, [["", "Any type"]].concat(S.data.types.map(function (t) { return [t, t]; })), function (e) { f.type = e.target.value; changed(); });
    var prio = select("Priority", f.priority, [["", "Any priority"]].concat(S.data.priorities.map(function (p) { return [p, label(p)]; })), function (e) { f.priority = e.target.value; changed(); });
    tagList = el("datalist", { id: "kb-tags" });
    var tagInput = el("input", { class: "kb-tagin", list: "kb-tags", placeholder: "Filter by tag", "aria-label": "Filter by tag" });
    function addTag() {
      var t = tagInput.value.trim();
      if (t && f.tags.indexOf(t) < 0) { f.tags.push(t); changed(); }
      tagInput.value = "";
    }
    tagInput.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); addTag(); } });
    tagInput.addEventListener("change", function () { if (allTags().indexOf(tagInput.value) >= 0) addTag(); });

    var groupBtns = ["status", "priority"].map(function (g) {
      return el("button", { type: "button", class: "seg" + (f.group === g ? " on" : ""), "aria-pressed": f.group === g ? "true" : "false", text: g === "status" ? "Status" : "Priority",
        onclick: function () { f.group = g; groupBtns.forEach(function (b) { var on = b.textContent.toLowerCase() === g; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on ? "true" : "false"); }); changed(); } });
    });
    var done = el("label", { class: "kb-check" }, [el("input", { type: "checkbox", checked: f.done, onchange: function (e) { f.done = e.target.checked; changed(); } }), "Show done"]);
    countEl = el("span", { class: "kb-countall" });
    var add = el("button", { type: "button", class: "primary", text: "New bean", onclick: function () { openDrawer(null); } });

    bar = el("div", { class: "kb-bar" }, [
      search,
      el("div", { class: "kb-filters" }, [owner, type, prio, tagInput, tagList]),
      el("div", { class: "kb-view" }, [el("span", { class: "kb-lbl", text: "Columns" }), el("span", { class: "segs" }, groupBtns), done]),
      el("div", { class: "kb-end" }, [countEl, add]),
    ]);
    chipsRow = el("div", { class: "kb-chips" });
    document.addEventListener("keydown", function (e) {
      if (e.key === "/" && document.activeElement === document.body) { e.preventDefault(); search.focus(); }
      if (e.key === "Escape" && drawerEl.firstChild) closeDrawer();
    });
    return [bar, chipsRow];
  }
  function changed() { writeUrl(); renderBoard(); renderChips(); }

  function renderChips() {
    var f = S.filters;
    tagList.replaceChildren.apply(tagList, allTags().map(function (t) { return el("option", { value: t }); }));
    var chips = f.tags.map(function (t) {
      return el("button", { type: "button", class: "chip on", title: "Stop filtering by " + t, onclick: function () { f.tags.splice(f.tags.indexOf(t), 1); changed(); } }, [t, el("span", { "aria-hidden": "true", text: " ×" })]);
    });
    var any = f.q || f.owner || f.type || f.priority || f.tags.length;
    if (any) chips.push(el("button", { type: "button", class: "linkish", text: "Clear filters", onclick: function () {
      f.q = ""; f.owner = ""; f.type = ""; f.priority = ""; f.tags = [];
      bar.querySelector(".kb-search").value = "";
      bar.querySelectorAll("select").forEach(function (s) { s.value = ""; });
      changed();
    } }));
    chipsRow.replaceChildren.apply(chipsRow, chips);
  }

  // ------------------------------------------------------------ board

  function columns() {
    if (S.filters.group === "priority") return S.data.priorities.map(function (p) { return { field: "priority", value: p }; });
    var st = S.data.statuses.filter(function (s) { return S.filters.done || DONE.indexOf(s) < 0; });
    allKeys().forEach(function (k) { var s = shown(k); if (st.indexOf(s) < 0 && S.data.statuses.indexOf(s) < 0) st.push(s); });
    return st.map(function (s) { return { field: "status", value: s }; });
  }

  function card(k) {
    var b = eff(k), staged = S.staged.has(k), own = owners(b.tags);
    var prop = !staged && S.proposed.get(k);
    var was = S.base.get(k), prs = was ? was.prs : [];
    var unbacked = b.status === "in-progress" && shown(k) !== "in-progress";
    var tags = b.tags.filter(function (t) { return t.indexOf("agent::") !== 0; });
    var n = el("article", {
      class: "kb-card p-" + b.priority + (staged ? " staged" : prop ? " proposed" : ""), draggable: isNew(k) && !staged && prop ? "false" : "true", tabindex: "0",
      "aria-label": (isNew(k) ? "New bean: " : k + ": ") + b.title,
      ondragstart: function (e) { S.drag = k; e.dataTransfer.setData("text/plain", k); e.dataTransfer.effectAllowed = "move"; n.classList.add("dragging"); root.classList.add("dragging"); },
      ondragend: function () { S.drag = null; n.classList.remove("dragging"); root.classList.remove("dragging"); boardEl.querySelectorAll(".over").forEach(function (c) { c.classList.remove("over"); }); },
      // A new bean already proposed is the PR's now: editing it here would make it twice.
      onclick: function () { if (!(isNew(k) && prop)) openDrawer(k); },
      onkeydown: function (e) { if ((e.key === "Enter" || e.key === " ") && !(isNew(k) && prop)) { e.preventDefault(); openDrawer(k); } },
    }, [
      el("div", { class: "kb-top" }, [
        el("span", { class: "kb-id", text: isNew(k) ? "new" : k }),
        el("span", { class: "kb-type t-" + b.type, text: b.type }),
        b.priority !== "normal" ? el("span", { class: "pill p-" + b.priority, text: label(b.priority) }) : null,
        staged ? el("span", { class: "kb-staged", text: isNew(k) ? "to add" : "changed" }) : null,
        prop ? (prop.sent
          ? el("a", { class: "kb-pr", href: prop.url, target: "_blank", rel: "noreferrer", title: "Proposed in this pull request; shown here until the ref moves on", text: "#" + prop.number, onclick: function (e) { e.stopPropagation(); } })
          : el("span", { class: "kb-pr", title: "Recorded, not sent", text: "recorded" })) : null,
      ]),
      el("p", { class: "kb-title", text: b.title }),
      own.length || tags.length || b.blockedBy.length || prs.length || unbacked ? el("div", { class: "kb-foot" }, [].concat(
        prs.map(function (p) {
          return el("a", { class: "wip", href: p.url, target: "_blank", rel: "noreferrer", draggable: "false", title: p.title, text: "PR #" + p.number + (p.draft ? " (draft)" : ""),
            onclick: function (e) { e.stopPropagation(); }, onkeydown: function (e) { e.stopPropagation(); } });
        }),
        unbacked ? [el("span", { class: "more", title: "Its file says in progress, but no open pull request says it works on it", text: "no open PR" })] : [],
        own.map(function (r) { return el("span", { class: "own", text: r }); }),
        tags.slice(0, 3).map(function (t) {
          return el("span", { class: "tagc", title: "Filter by " + t, text: t, onclick: function (e) {
            e.stopPropagation();
            if (S.filters.tags.indexOf(t) < 0) { S.filters.tags.push(t); changed(); }
          } });
        }),
        tags.length > 3 ? [el("span", { class: "more", text: "+" + (tags.length - 3) })] : [],
        b.blockedBy.length ? [el("span", { class: "blk", text: "blocked by " + b.blockedBy.join(", ") })] : []
      )) : null,
    ]);
    return n;
  }

  function renderBoard() {
    var cols = columns();
    var keys = allKeys().filter(function (k) { return matches(eff(k)); });
    countEl.textContent = keys.length === allKeys().length ? keys.length + " beans" : keys.length + " of " + allKeys().length + " beans";
    boardEl.replaceChildren.apply(boardEl, cols.map(function (c) {
      var items = keys.filter(function (k) { return valueIn(k, c.field) === c.value; }).sort(byUrgency);
      var col = el("section", { class: "kb-col c-" + c.value, "aria-label": label(c.value) }, [
        el("header", { class: "kb-colhead" }, [el("h2", { text: label(c.value) }), el("span", { class: "kb-count", text: String(items.length) })]),
        el("div", { class: "kb-list" }, items.length ? items.map(card) : [el("p", { class: "kb-empty", text: "Nothing here" })]),
      ]);
      // A bean gets into this column by having an open pull request, not by being put there.
      if (c.field === "status" && c.value === "in-progress") return col;
      col.addEventListener("dragover", function (e) {
        if (!S.drag) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        col.classList.add("over");
      });
      col.addEventListener("dragleave", function (e) { if (!col.contains(e.relatedTarget)) col.classList.remove("over"); });
      col.addEventListener("drop", function (e) {
        e.preventDefault();
        col.classList.remove("over");
        var k = S.drag;
        S.drag = null;
        if (!k || valueIn(k, c.field) === c.value) return;
        var patch = {};
        patch[c.field] = c.value;
        stage(k, patch);
      });
      return col;
    }));
  }

  // ------------------------------------------------------------ the tray

  function summary(k) {
    if (isNew(k)) return "new " + eff(k).type;
    var s = S.staged.get(k), out = [];
    if ("status" in s) out.push("to " + label(s.status));
    if ("priority" in s) out.push(label(s.priority) + " priority");
    if ("type" in s) out.push("a " + s.type);
    if ("title" in s) out.push("title");
    if ("tags" in s) out.push("tags");
    if ("blockedBy" in s) out.push("blocked by");
    if ("body" in s) out.push("description");
    return out.join(", ");
  }

  function renderTray() {
    var keys = Array.from(S.staged.keys());
    var kids = [];
    if (S.result) {
      kids.push(el("div", { class: "tray-ok" }, [
        S.result.sent
          ? el("span", {}, ["Opened ", el("a", { href: S.result.url, target: "_blank", rel: "noreferrer", text: "#" + S.result.number + " " + S.result.title }), " on GitHub."])
          : el("span", {}, ["Recorded, not sent: ", el("a", { href: S.result.proposal, text: S.result.title }), "."]),
        el("button", { type: "button", class: "linkish", text: "Dismiss", onclick: function () { S.result = null; renderTray(); } }),
      ]));
    }
    if (S.proposed.size && !keys.length) {
      kids.push(el("div", { class: "tray-note" }, [
        el("span", { text: S.proposed.size + (S.proposed.size === 1 ? " bean shows" : " beans show") + " a proposed change, until the ref moves on." }),
        el("button", { type: "button", class: "linkish", text: "Show the ref as it is", onclick: function () { S.proposed.clear(); save(); render(); } }),
      ]));
    }
    if (keys.length) {
      kids.push(el("details", { class: "tray-list" }, [
        el("summary", { text: keys.length === 1 ? "1 bean changed" : keys.length + " beans changed" }),
        el("ul", {}, keys.map(function (k) {
          return el("li", {}, [
            el("button", { type: "button", class: "linkish", text: isNew(k) ? "new" : k, onclick: function () { openDrawer(k); } }),
            " " + eff(k).title + " ",
            el("span", { class: "quiet", text: "(" + summary(k) + ")" }),
            el("button", { type: "button", class: "linkish undo", text: "Undo", onclick: function () { unstage(k); } }),
          ]);
        })),
      ]));
      if (S.errors.length) kids.push(el("ul", { class: "tray-errors" }, S.errors.map(function (e) { return el("li", { text: e }); })));
      kids.push(el("div", { class: "tray-actions" }, [
        el("button", { type: "button", text: "Discard all", disabled: S.busy, onclick: function () {
          if (confirm("Discard " + keys.length + " staged change" + (keys.length === 1 ? "" : "s") + "?")) { S.staged.clear(); S.errors = []; save(); render(); }
        } }),
        el("button", { type: "button", class: "primary", disabled: S.busy, onclick: propose,
          text: S.busy ? "Opening…" : S.data.sends ? "Open pull request" : "Record pull request" }),
      ]));
    }
    trayEl.replaceChildren.apply(trayEl, kids);
    trayEl.hidden = !kids.length;
    document.body.classList.toggle("has-tray", !!kids.length);
  }

  function propose() {
    S.busy = true;
    S.errors = [];
    renderTray();
    var changes = Array.from(S.staged.entries()).map(function (e) {
      return isNew(e[0]) ? Object.assign({}, e[1]) : Object.assign({ id: e[0] }, e[1]);
    });
    var body = new URLSearchParams();
    body.set("_csrf", S.data.csrf);
    body.set("changes", JSON.stringify(changes));
    fetch(root.getAttribute("data-propose"), { method: "POST", body: body, credentials: "same-origin", headers: { accept: "application/json" } })
      .then(function (r) {
        return r.json().catch(function () { return { ok: false, errors: ["the server answered " + r.status] }; });
      })
      .then(function (j) {
        if (j.ok) {
          S.result = j;
          S.staged.forEach(function (edit, key) {
            var before = S.proposed.get(key);
            S.proposed.set(key, { edit: Object.assign({}, before ? before.edit : {}, edit), sent: j.sent, url: j.sent ? j.url : j.proposal, number: j.number });
          });
          S.staged.clear();
          save();
        }
        else S.errors = j.errors || ["the proposal failed"];
      }, function (e) { S.errors = ["could not reach the dashboard: " + e]; })
      .then(function () { S.busy = false; render(); });
  }

  // ------------------------------------------------------------ the editor

  function chipEditor(values, suggestions, placeholder, onchange) {
    var vals = values.slice();
    var id = "dl-" + Math.random().toString(36).slice(2);
    var input = el("input", { list: id, placeholder: placeholder, "aria-label": placeholder });
    var dl = el("datalist", { id: id }, suggestions.map(function (s) { return el("option", { value: s[0], label: s[1] || null }); }));
    var wrap = el("div", { class: "chips-edit", onclick: function (e) { if (e.target === wrap) input.focus(); } });
    function draw() {
      wrap.replaceChildren.apply(wrap, vals.map(function (v, i) {
        return el("span", { class: "chip" }, [v, el("button", { type: "button", "aria-label": "Remove " + v, text: "×", onclick: function () { vals.splice(i, 1); draw(); input.focus(); if (onchange) onchange(vals); } })]);
      }).concat([input, dl]));
    }
    function add() {
      var v = input.value.trim().replace(/,+$/, "");
      input.value = "";
      if (v && vals.indexOf(v) < 0) { vals.push(v); draw(); if (onchange) onchange(vals); }
      input.focus();
    }
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(); }
      else if (e.key === "Backspace" && !input.value && vals.length) { vals.pop(); draw(); if (onchange) onchange(vals); }
    });
    input.addEventListener("change", function () { if (suggestions.some(function (s) { return s[0] === input.value; })) add(); });
    draw();
    return { node: wrap, get: function () { if (input.value.trim()) add(); return vals.slice(); } };
  }

  function closeDrawer() {
    drawerEl.replaceChildren();
    document.body.classList.remove("has-drawer");
  }

  function openDrawer(k) {
    var creating = k === null;
    var b = creating ? eff("new:") : eff(k);
    var base = creating || isNew(k) ? null : S.base.get(k);
    var title = el("input", { class: "d-title", value: b.title, required: true, maxlength: "200", placeholder: "type(scope): what, in Conventional-Commits form", "aria-label": "Title" });
    var status = select("Status", b.status, S.data.statuses.filter(function (s) {
      return s !== "in-progress" || b.status === s;
    }).map(function (s) { return [s, label(s)]; }));
    var type = select("Type", b.type, S.data.types.map(function (t) { return [t, t]; }));
    var prio = select("Priority", b.priority, S.data.priorities.map(function (p) { return [p, label(p)]; }));
    var ownersEl = el("p", { class: "d-owners" });
    function showOwners(tags) {
      var o = owners(tags);
      ownersEl.textContent = o.length ? "Owned by " + o.join(", ") : "No owner: no agent:: tag, and no role lists these tags.";
    }
    var tags = chipEditor(b.tags, allTags().map(function (t) { return [t]; }), "Add a tag", showOwners);
    showOwners(b.tags);
    var others = Array.from(S.base.values()).filter(function (x) { return x.id !== k; });
    var blocked = chipEditor(b.blockedBy, others.map(function (x) { return [x.id, x.title]; }), "Add a bean id");
    var body = el("textarea", { class: "d-body", rows: "16", spellcheck: "true", "aria-label": "Description", value: b.body || "" });
    var err = el("p", { class: "d-err", role: "alert" });

    function apply(e) {
      e.preventDefault();
      var t = title.value.trim();
      if (!t) { err.textContent = "A bean needs a title."; title.focus(); return; }
      var ids = blocked.get(), unknown = ids.filter(function (id) { return !S.base.has(id); });
      if (unknown.length) { err.textContent = "No bean " + unknown.join(", ") + " at this ref."; return; }
      var edit = { title: t, status: status.value, type: type.value, priority: prio.value, tags: tags.get(), blockedBy: ids, body: body.value };
      var key = creating ? "new:" + S.nextNew++ : k;
      if (isNew(key)) { S.staged.set(key, edit); save(); S.result = null; render(); }
      else stage(key, edit);
      closeDrawer();
    }

    var staged = !creating && S.staged.has(k);
    var form = el("form", { class: "d-form", onsubmit: apply }, [
      el("label", { class: "d-field" }, [el("span", { text: "Title" }), title]),
      el("div", { class: "d-row" }, [
        el("label", { class: "d-field" }, [el("span", { text: "Status" }), status]),
        el("label", { class: "d-field" }, [el("span", { text: "Type" }), type]),
        el("label", { class: "d-field" }, [el("span", { text: "Priority" }), prio]),
      ]),
      el("div", { class: "d-field" }, [el("span", { text: "Tags" }), tags.node, ownersEl]),
      el("div", { class: "d-field" }, [el("span", { text: "Blocked by" }), blocked.node]),
      el("label", { class: "d-field grow" }, [el("span", { text: "Description (Markdown)" }), body]),
      err,
      el("div", { class: "d-actions" }, [
        staged ? el("button", { type: "button", class: "linkish", text: isNew(k) ? "Remove this new bean" : "Undo my changes", onclick: function () { unstage(k); closeDrawer(); } }) : null,
        el("span", { class: "spacer" }),
        el("button", { type: "button", text: "Cancel", onclick: closeDrawer }),
        el("button", { type: "submit", class: "primary", text: creating ? "Add to tray" : "Stage changes" }),
      ]),
    ]);

    var head = el("header", { class: "d-head" }, [
      el("div", {}, [
        el("p", { class: "d-id", text: creating ? "New bean" : isNew(k) ? "New bean (staged)" : k }),
        base ? el("p", { class: "d-path", text: base.path + (base.updatedAt ? " · updated " + base.updatedAt.slice(0, 10) : "") }) : null,
      ]),
      el("button", { type: "button", class: "d-close", "aria-label": "Close", text: "×", onclick: closeDrawer }),
    ]);
    drawerEl.replaceChildren(
      el("div", { class: "scrim", onclick: closeDrawer }),
      el("aside", { class: "drawer", role: "dialog", "aria-modal": "true", "aria-label": creating ? "New bean" : "Edit " + (isNew(k) ? "new bean" : k) }, [head, form])
    );
    document.body.classList.add("has-drawer");
    title.focus();
  }

  // ------------------------------------------------------------ start

  function render() { renderBoard(); renderChips(); renderTray(); }

  fetch(root.getAttribute("data-src"), { credentials: "same-origin", headers: { accept: "application/json" } })
    .then(function (r) { if (!r.ok) throw new Error("the server answered " + r.status); return r.json(); })
    .then(function (data) {
      S.data = data;
      data.beans.forEach(function (b) { S.base.set(b.id, b); });
      readUrl();
      restore();
      boardEl = el("div", { class: "kb-board" });
      trayEl = el("div", { class: "tray", role: "region", "aria-label": "Staged changes" });
      drawerEl = el("div", { class: "drawer-host" });
      var note = data.work.fetchedAt
        ? (data.work.error ? "Couldn't refresh the open pull requests (" + data.work.error + "), so In progress is as of " + new Date(data.work.fetchedAt).toLocaleString() + "." : "")
        : "Couldn't read the open pull requests (" + data.work.error + "), so In progress shows what the bean files say. Reload to try again.";
      root.replaceChildren.apply(root, buildToolbar().concat(note ? [el("p", { class: "notice", text: note })] : [], [boardEl]));
      document.body.appendChild(trayEl);
      document.body.appendChild(drawerEl);
      render();
    })
    .catch(function (e) {
      root.replaceChildren(el("p", { class: "notice bad", text: "Couldn't load the backlog: " + e.message }));
    });
})();
`;
