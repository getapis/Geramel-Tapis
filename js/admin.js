(() => {
  const cfg = window.GIP_CONFIG || {};
  const $ = (id) => document.getElementById(id);
  const STATUSES = ["new", "contacted", "call booked", "won", "lost", "spam"];

  // Build DOM safely: every piece of lead/testimonial text goes in via textContent.
  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "style") el.style.cssText = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (k in el && k !== "list") el[k] = v;
      else el.setAttribute(k, v);
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  let toastTimer;
  function toast(msg, bad = false) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.toggle("bad", bad);
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
  }

  function show(screen) {
    ["setup", "login", "app"].forEach((s) => ($("screen-" + s).hidden = s !== screen));
  }

  if (!cfg.supabaseUrl || !cfg.supabaseAnonKey || !window.supabase) {
    show("setup");
    return;
  }
  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);

  /* ================= Auth ================= */
  let booted = false;
  async function enter(session) {
    if (!session) { show("login"); return; }
    const { data: isAdmin, error } = await sb.rpc("is_admin");
    if (error || !isAdmin) {
      await sb.auth.signOut();
      show("login");
      $("login-error").textContent = "This account isn’t an admin. Add it to the admins table first (see SETUP.md).";
      return;
    }
    $("who-email").textContent = session.user.email;
    show("app");
    if (!booted) { booted = true; loadLeads(); loadTestimonials(); subscribeLeads(); }
  }

  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("login-btn");
    btn.disabled = true;
    $("login-error").textContent = "";
    const { data, error } = await sb.auth.signInWithPassword({
      email: $("login-email").value.trim(),
      password: $("login-password").value
    });
    btn.disabled = false;
    if (error) { $("login-error").textContent = error.message; return; }
    enter(data.session);
  });
  $("sign-out").addEventListener("click", async () => {
    await sb.auth.signOut();
    location.reload();
  });
  sb.auth.getSession().then(({ data }) => enter(data.session));

  /* ================= Tabs ================= */
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((t) => {
        t.classList.toggle("active", t === tab);
        t.setAttribute("aria-selected", String(t === tab));
      });
      document.querySelectorAll(".tab-panel").forEach((p) => (p.hidden = p.id !== "tab-" + tab.dataset.tab));
    });
  });

  /* ================= Leads ================= */
  let leads = [];
  let filter = "active";
  let search = "";
  const open = new Set();

  function timeAgo(iso) {
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 60) return "just now";
    if (s < 3600) return Math.floor(s / 60) + "m ago";
    if (s < 86400) return Math.floor(s / 3600) + "h ago";
    if (s < 86400 * 7) return Math.floor(s / 86400) + "d ago";
    return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  }
  const statusClass = (s) => "status s-" + s.replace(/\s+/g, "-");

  async function loadLeads() {
    $("leads-list").replaceChildren(...[0, 1, 2].map(() => h("div", { class: "skeleton" })));
    const { data, error } = await sb.from("leads").select("*").order("created_at", { ascending: false }).limit(2000);
    if (error) { toast("Couldn’t load leads: " + error.message, true); $("leads-list").replaceChildren(); return; }
    leads = data;
    renderLeads();
  }

  function visibleLeads() {
    const q = search.toLowerCase();
    return leads.filter((l) => {
      if (filter === "active" ? l.status === "spam" : l.status !== filter) return false;
      if (!q) return true;
      return [l.name, l.email, l.gym, l.message, l.pillar, l.notes].some((v) => (v || "").toLowerCase().includes(q));
    });
  }

  function renderKpis() {
    const monthAgo = Date.now() - 30 * 86400 * 1000;
    const real = leads.filter((l) => l.status !== "spam");
    const items = [
      ["Total leads", real.length, false],
      ["New / unanswered", real.filter((l) => l.status === "new").length, true],
      ["Last 30 days", real.filter((l) => new Date(l.created_at).getTime() > monthAgo).length, false],
      ["Won", real.filter((l) => l.status === "won").length, false]
    ];
    $("kpis").replaceChildren(...items.map(([label, n, hot], i) =>
      h("div", { class: "kpi" + (hot && n ? " hot" : ""), style: `--i:${i}` },
        h("div", { class: "kpi-num" }, n), h("div", { class: "kpi-label" }, label))));
    const newCount = items[1][1];
    $("new-badge").hidden = !newCount;
    $("new-badge").textContent = newCount;
  }

  function renderFilters() {
    const count = (s) => leads.filter((l) => l.status === s).length;
    const opts = [["active", "All", leads.filter((l) => l.status !== "spam").length], ...STATUSES.map((s) => [s, s[0].toUpperCase() + s.slice(1), count(s)])];
    $("filters").replaceChildren(...opts.map(([key, label, n]) =>
      h("button", {
        class: "chip" + (filter === key ? " active" : ""),
        "aria-pressed": String(filter === key),
        onclick: () => { filter = key; renderLeads(); }
      }, label, h("span", { class: "n" }, n))));
  }

  async function updateLead(id, patch, msg) {
    const { error } = await sb.from("leads").update(patch).eq("id", id);
    if (error) { toast("Save failed: " + error.message, true); return false; }
    const l = leads.find((x) => x.id === id);
    if (l) Object.assign(l, patch);
    if (msg) toast(msg);
    return true;
  }

  function leadCard(l, i, flash = false) {
    const card = h("article", { class: "lead" + (l.status === "new" ? " is-new" : "") + (open.has(l.id) ? " open" : "") + (flash ? " flash" : ""), style: `--i:${i}` });

    const statusPill = h("span", { class: statusClass(l.status) }, l.status);
    const top = h("div", { class: "lead-top", tabindex: "0", role: "button", "aria-expanded": String(open.has(l.id)) },
      h("div", {},
        h("div", { class: "lead-name" }, l.name),
        h("div", { class: "lead-meta" },
          l.gym ? h("span", {}, l.gym) : null,
          h("a", { href: "mailto:" + l.email, onclick: (e) => e.stopPropagation() }, l.email),
          l.pillar ? h("span", { class: "pillar" }, l.pillar) : null),
        h("div", { class: "lead-preview" }, l.message)),
      h("div", { class: "lead-side" },
        h("span", { class: "when", title: new Date(l.created_at).toLocaleString() }, timeAgo(l.created_at)),
        statusPill));
    const toggle = () => {
      const isOpen = card.classList.toggle("open");
      top.setAttribute("aria-expanded", String(isOpen));
      isOpen ? open.add(l.id) : open.delete(l.id);
    };
    top.addEventListener("click", toggle);
    top.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } });

    const select = h("select", { id: "st-" + l.id }, STATUSES.map((s) => h("option", { value: s, selected: s === l.status }, s[0].toUpperCase() + s.slice(1))));
    select.addEventListener("change", async () => {
      const prev = l.status;
      if (await updateLead(l.id, { status: select.value }, "Status: " + select.value)) {
        statusPill.className = statusClass(select.value);
        statusPill.textContent = select.value;
        card.classList.toggle("is-new", select.value === "new");
        renderKpis(); renderFilters();
      } else select.value = prev;
    });

    const saved = h("div", { class: "saved" }, "Saved");
    const notes = h("textarea", { id: "nt-" + l.id, rows: 4, placeholder: "Private notes: call outcome, next step…", value: l.notes || "" });
    let noteTimer;
    const saveNotes = async () => {
      clearTimeout(noteTimer);
      if ((l.notes || "") === notes.value) return;
      if (await updateLead(l.id, { notes: notes.value })) {
        saved.classList.add("show");
        setTimeout(() => saved.classList.remove("show"), 1500);
      }
    };
    notes.addEventListener("input", () => { clearTimeout(noteTimer); noteTimer = setTimeout(saveNotes, 900); });
    notes.addEventListener("blur", saveNotes);

    const subject = encodeURIComponent("Re: your enquiry — Gym Intelligence Partner");
    const body = encodeURIComponent(`Hi ${l.name.split(" ")[0]},\n\nThanks for reaching out${l.gym ? " about " + l.gym : ""}.\n\n`);
    const actions = h("div", { class: "row-actions" },
      h("a", {
        class: "btn primary small", href: `mailto:${l.email}?subject=${subject}&body=${body}`,
        onclick: () => { if (l.status === "new") { select.value = "contacted"; select.dispatchEvent(new Event("change")); } }
      }, "Reply by email"),
      h("button", {
        class: "btn danger small", onclick: async () => {
          if (!confirm(`Delete the lead from ${l.name}? This can’t be undone.`)) return;
          const { error } = await sb.from("leads").delete().eq("id", l.id);
          if (error) return toast("Delete failed: " + error.message, true);
          leads = leads.filter((x) => x.id !== l.id);
          renderLeads(); toast("Lead deleted");
        }
      }, "Delete"));

    const detail = h("div", { class: "lead-detail" },
      h("div", { class: "message" }, l.message),
      h("div", { class: "lead-controls" },
        h("label", { htmlFor: "st-" + l.id }, "Status"), select,
        h("label", { htmlFor: "nt-" + l.id }, "Notes"), notes, saved,
        l.page ? h("div", { class: "muted", style: "font-size:12px" }, "Sent from " + l.page) : null,
        actions));
    card.append(top, h("div", { class: "lead-body" }, h("div", {}, detail)));
    return card;
  }

  function renderLeads(flashId) {
    renderKpis();
    renderFilters();
    const list = visibleLeads();
    $("leads-list").replaceChildren(...list.map((l, i) => leadCard(l, i, l.id === flashId)));
    $("leads-empty").hidden = list.length > 0;
  }

  let searchTimer;
  $("lead-search").addEventListener("input", (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { search = e.target.value.trim(); renderLeads(); }, 200);
  });

  function subscribeLeads() {
    sb.channel("leads-live")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "leads" }, (payload) => {
        if (leads.some((l) => l.id === payload.new.id)) return;
        leads.unshift(payload.new);
        renderLeads(payload.new.id);
        toast("New lead from " + payload.new.name);
      })
      .subscribe();
  }

  $("export-csv").addEventListener("click", () => {
    const rows = visibleLeads();
    if (!rows.length) return toast("Nothing to export", true);
    const cols = ["created_at", "name", "email", "gym", "pillar", "status", "message", "notes"];
    // Quote every cell; prefix cells that spreadsheets would run as formulas.
    const cell = (v) => {
      let s = v == null ? "" : String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
      return '"' + s.replace(/"/g, '""') + '"';
    };
    const csv = [cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\r\n");
    const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
    const a = h("a", { href: url, download: `leads-${new Date().toISOString().slice(0, 10)}.csv` });
    document.body.append(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  });

  /* ================= Testimonials ================= */
  let tests = [];

  async function loadTestimonials() {
    const { data, error } = await sb.from("testimonials").select("*").order("sort_order").order("created_at");
    if (error) return toast("Couldn’t load testimonials: " + error.message, true);
    tests = data;
    renderTestimonials();
  }

  async function swap(i, j) {
    [tests[i], tests[j]] = [tests[j], tests[i]];
    // Re-number everything so equal sort_order values can't get stuck.
    const updates = tests.map((t, k) => ({ t, order: k + 1 })).filter(({ t, order }) => t.sort_order !== order);
    for (const { t, order } of updates) {
      const { error } = await sb.from("testimonials").update({ sort_order: order }).eq("id", t.id);
      if (error) { toast("Reorder failed: " + error.message, true); return loadTestimonials(); }
      t.sort_order = order;
    }
    renderTestimonials();
  }

  function tCard(t, i) {
    const card = h("article", { class: "tcard" + (t.published ? "" : " draft"), style: `--i:${i}` });
    const ctx = h("input", { id: "tc-" + t.id, value: t.context || "", maxLength: 160, placeholder: "e.g. On the reporting rebuild" });
    const attr = h("input", { id: "ta-" + t.id, value: t.attribution || "", maxLength: 160, placeholder: "Gym Owner, Australia" });
    const quote = h("textarea", { id: "tq-" + t.id, rows: 3, value: t.quote || "", maxLength: 1000 });
    const saveBtn = h("button", { class: "btn primary small", disabled: true }, "Save");
    [ctx, attr, quote].forEach((el) => el.addEventListener("input", () => (saveBtn.disabled = false)));
    saveBtn.addEventListener("click", async () => {
      if (!quote.value.trim()) return toast("The quote can’t be empty", true);
      saveBtn.disabled = true;
      const patch = { context: ctx.value.trim() || null, attribution: attr.value.trim() || "Gym Owner, Australia", quote: quote.value.trim() };
      const { error } = await sb.from("testimonials").update(patch).eq("id", t.id);
      if (error) { saveBtn.disabled = false; return toast("Save failed: " + error.message, true); }
      Object.assign(t, patch);
      toast("Testimonial saved");
    });

    const pub = h("input", { type: "checkbox", checked: t.published });
    pub.addEventListener("change", async () => {
      const { error } = await sb.from("testimonials").update({ published: pub.checked }).eq("id", t.id);
      if (error) { pub.checked = !pub.checked; return toast("Couldn’t change: " + error.message, true); }
      t.published = pub.checked;
      card.classList.toggle("draft", !t.published);
      toast(t.published ? "Published on the site" : "Hidden from the site");
    });

    card.append(
      h("div", { class: "order" },
        h("button", { title: "Move up", "aria-label": "Move up", disabled: i === 0, onclick: () => swap(i, i - 1) }, "↑"),
        h("button", { title: "Move down", "aria-label": "Move down", disabled: i === tests.length - 1, onclick: () => swap(i, i + 1) }, "↓")),
      h("div", { class: "tfields" },
        h("div", { class: "two" },
          h("div", {}, h("label", { htmlFor: "tc-" + t.id }, "Context"), ctx),
          h("div", {}, h("label", { htmlFor: "ta-" + t.id }, "Attribution"), attr)),
        h("div", {}, h("label", { htmlFor: "tq-" + t.id }, "Quote"), quote)),
      h("div", { class: "tside" },
        h("label", { class: "switch" }, pub, "Published"),
        saveBtn,
        h("button", {
          class: "btn danger small", onclick: async () => {
            if (!confirm("Delete this testimonial?")) return;
            const { error } = await sb.from("testimonials").delete().eq("id", t.id);
            if (error) return toast("Delete failed: " + error.message, true);
            tests = tests.filter((x) => x.id !== t.id);
            renderTestimonials(); toast("Testimonial deleted");
          }
        }, "Delete")));
    return card;
  }

  function renderTestimonials() {
    $("t-list").replaceChildren(...tests.map(tCard));
    $("t-empty").hidden = tests.length > 0;
  }

  $("add-testimonial").addEventListener("click", async () => {
    const order = tests.reduce((m, t) => Math.max(m, t.sort_order), 0) + 1;
    const { data, error } = await sb.from("testimonials")
      .insert({ quote: "New testimonial", context: null, attribution: "Gym Owner, Australia", sort_order: order, published: false })
      .select().single();
    if (error) return toast("Couldn’t add: " + error.message, true);
    tests.push(data);
    renderTestimonials();
    const q = $("tq-" + data.id);
    q.focus(); q.select();
    toast("Added as a draft. Edit it, save, then publish.");
  });
})();
