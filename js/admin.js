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
    if (!booted) { booted = true; loadLeads(); loadProspects(); loadLinkedIn(); loadTestimonials(); subscribeLeads(); }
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
  /* ================= Prospects (outbound) ================= */
  // The 4-email sequence. {first}, {gym} and {opener} are filled from each prospect.
  // CASE_RESULT goes into email 3 only once the gym has approved sharing it; empty = left out.
  const CASE_RESULT = "";
  const SIGNATURE = "Ram\nGeramel \"Ram\" Tapis | Gym Intelligence Partner\nhttps://getapis.github.io/Geramel-Tapis/\n\nNot relevant? Reply \"no thanks\" and I won't email again.";
  const SEQ = [
    { day: 0, label: "Email 1 · The question", subject: "Quick question about {gym}",
      body: "Hi {first},\n\n{opener}\n\nQuick question: when a member quietly stops coming, how does your team find out, and how soon?\n\nI'm Ram. I work behind the scenes for a Muaythai gym in Australia, building the reports that flag those members early: who's dropping off, who should call them, and what was said last time. Most owners I speak to only find out when the cancellation comes through.\n\nIf it's useful, I'll put together a free one-page Retention Snapshot for {gym}. You send an attendance or membership export (names removed is fine), and I'll show you who's at risk and three things worth fixing. No cost, and no sales pitch attached.\n\nWorth a look?\n\n" },
    { day: 4, label: "Email 2 · Useful tip", subject: "3 signs a member is about to cancel",
      body: "Hi {first},\n\nFollowing up with something useful, whether or not we ever work together.\n\nThe clearest early sign of a cancellation usually isn't a complaint. It's a change in pattern. Three worth checking every Monday:\n\n1. A regular who drops from 3 sessions a week to 1, two weeks in a row.\n2. A new member who hasn't booked a class in their second or third week.\n3. A member on hold with no return date in the system.\n\nA friendly \"how have you been?\" call to that short list saves members you'd otherwise never hear from again.\n\nIf you'd like that list built automatically for {gym}, I'm happy to help. Or just steal the idea.\n\n" },
    { day: 10, label: "Email 3 · Real example", subject: "What this looks like in a real gym",
      body: "Hi {first},\n\nA quick example from the Muaythai gym I work with.\n\nBefore: the weekly numbers were pulled together by hand from spreadsheets, and members who drifted off usually got noticed when they cancelled.\n\nWhat we built:\n- one weekly report with memberships, attendance, cancellations and revenue in one place\n- a daily list of members who've gone quiet, with who's following up and what was said\n- check-ins for new members through their first 30 days\n{result}\nIf you'd like to see whether something similar would work at {gym}, I'm happy to do a 20-minute call. Or start with the free Snapshot.\n\n" },
    { day: 20, label: "Email 4 · Close the loop", subject: "Close the loop?",
      body: "Hi {first},\n\nI've sent a few notes about member retention at {gym} and haven't heard back. Totally fine, I know how flat out owners are.\n\nShould I close the loop? A one-word reply is perfect:\n\"yes\" = let's talk\n\"later\" = check back in a few months\n\"no\" = no more emails\n\nEither way, all the best with {gym}.\n\n" }
  ];
  // Premium (tier P): multi-site owners. Leads with the $500 audit; the retainer price is for the call, never email.
  const PSEQ = [
    { day: 0, label: "Email 1 · January sign-ups", subject: "{gym}'s January sign-ups",
      body: "Hi {first},\n\n{opener}\n\nJanuary brings more new members than any other month. Across {sites}, who follows them up when one goes quiet in week two?\n\nI'm Ram. I run operations and build systems for an Australian gym owner:\n- new-member tracking that runs itself\n- an attendance list that flags drop-offs\n- a weekly report the owner reads in five minutes\n\nThere are two-minute videos of each on my site below.\n\nWorth a look for {gym}?\n\n" },
    { day: 4, label: "Email 2 · Monday numbers", subject: "Re: {gym}'s January sign-ups",
      body: "Hi {first},\n\nOne pattern I see in every multi-site gym: each location tracks follow-ups differently, so the owner only sees cancellations, not the drift before them.\n\nThree numbers worth checking every Monday, per site:\n1. New members with no booking in week 2 or 3.\n2. Regulars who dropped from 3 sessions a week to 1.\n3. Members on hold with no return date.\n\nHappy to set this up for {gym}, or just use the list.\n\n" },
    { day: 10, label: "Email 3 · The audit", subject: "A fixed-price audit for {gym}",
      body: "Hi {first},\n\nIf it helps to start small: I do a 2-week Retention & Follow-up Audit for a fixed $500.\n\nYou get:\n- who you're losing, and when, by location\n- where new leads and members go cold\n- the 5 fixes worth making first, in order\n\nYou share read-only exports. I do the work and walk you through it on a 30-minute call.\n\nWant me to send the details?\n\n" },
    { day: 20, label: "Email 4 · Close the loop", subject: "Close the loop?",
      body: "Hi {first},\n\nI've sent a few notes and haven't heard back. No problem, January is flat out.\n\nOne word is perfect:\n\"yes\" = send the audit details\n\"later\" = check back in March\n\"no\" = no more emails\n\nAll the best with {gym}.\n\n" }
  ];
  const seqFor = (p) => (p.tier === "P" ? PSEQ : SEQ);
  const TIER_ORDER = { P: 0, A: 1, B: 2, C: 3 };
  const STAGES = ["to research", "engaging", "contacted", "replied", "snapshot offered", "snapshot done", "call booked", "client", "not a fit", "opted out"];
  const CLOSED = new Set(["client", "not a fit", "opted out"]);
  let pros = [];
  let pFilter = "open";
  let pSearch = "";
  const pOpen = new Set();
  const today = () => new Date().toLocaleDateString("en-CA");
  const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString("en-CA"); };
  const isDue = (p) => !CLOSED.has(p.stage) && p.next_action_on && p.next_action_on <= today();

  function fill(tpl, p) {
    const first = p.first_name || (p.owner_name || "").split(" ")[0];
    return tpl.replaceAll("{first}", first).replaceAll("{gym}", p.gym)
      .replaceAll("{opener}", p.opener || "").replaceAll("{sites}", p.sites || "your locations").replaceAll("{result}", CASE_RESULT ? "\n" + CASE_RESULT + "\n" : "")
      .replace(/\n{3,}/g, "\n\n");
  }
  function emailFor(p, step) {
    const s = seqFor(p)[step];
    return { subject: fill(s.subject, p), body: fill(s.body, p) + SIGNATURE };
  }

  /* ---- LinkedIn counter: Ram sends everything himself; this only counts it and warns before limits ---- */
  // Free account: ~3-5 personalised notes a month; ~100 invites a week (unofficial). Safe caps below.
  const LI = [
    { kind: "invite", label: "Invite", caps: [["day", 15], ["week", 80]] },
    { kind: "invite_note", label: "Invite + note", caps: [["month", 5]] },
    { kind: "comment", label: "Comment", caps: [["day", 10]] },
    { kind: "like", label: "Like", caps: [["day", 30]] },
    { kind: "message", label: "Message", caps: [["day", 20]] }
  ];
  const WINDOW = { day: "today", week: "7 days", month: "30 days" };
  let liRows = [];
  const since = (w) => {
    const d = new Date();
    if (w === "day") { d.setHours(0, 0, 0, 0); return d; }
    d.setDate(d.getDate() - (w === "week" ? 7 : 30)); return d;
  };
  // an invite with a note is still an invite
  const liCount = (kind, w) => liRows.filter((r) => (r.kind === kind || (kind === "invite" && r.kind === "invite_note")) && new Date(r.created_at) >= since(w)).length;
  async function loadLinkedIn() {
    const { data, error } = await sb.from("linkedin_activity").select("id, kind, created_at").gte("created_at", since("month").toISOString()).order("created_at", { ascending: false }).limit(2000);
    if (error) { $("li-bar").replaceChildren(h("p", { class: "muted small" }, "LinkedIn counter unavailable: " + error.message)); return; }
    liRows = data; renderLinkedIn();
  }
  function renderLinkedIn() {
    const items = LI.map((t) => {
      const parts = t.caps.map(([w, cap]) => { const n = liCount(t.kind, w); return { w, cap, n, over: n >= cap, near: n >= cap * 0.8 }; });
      const over = parts.some((p) => p.over), near = parts.some((p) => p.near);
      const btn = h("button", { class: "li-item" + (over ? " over" : near ? " near" : ""), title: "Log one " + t.label.toLowerCase() + " you sent yourself",
        onclick: async () => {
          if (over && !confirm(`You're at the safe limit for ${t.label.toLowerCase()}s (${parts.filter((p) => p.over).map((p) => `${p.n}/${p.cap} ${WINDOW[p.w]}`).join(", ")}). Best to stop for now. Log it anyway?`)) return;
          const { data, error } = await sb.from("linkedin_activity").insert({ kind: t.kind }).select("id, kind, created_at").single();
          if (error) return toast("Couldn't log: " + error.message, true);
          liRows.unshift(data); renderLinkedIn(); toast(t.label + " logged");
        } },
        h("span", { class: "li-label" }, "+ " + t.label),
        h("span", { class: "li-nums" }, parts.map((p) => `${p.n}/${p.cap} ${WINDOW[p.w]}`).join(" · ")));
      return btn;
    });
    const undo = h("button", { class: "btn ghost small", disabled: !liRows.length, onclick: async () => {
      const last = liRows[0]; if (!last) return;
      const { error } = await sb.from("linkedin_activity").delete().eq("id", last.id);
      if (error) return toast("Couldn't undo: " + error.message, true);
      liRows.shift(); renderLinkedIn(); toast("Removed last entry");
    } }, "Undo last");
    $("li-bar").replaceChildren(h("div", { class: "li-head" }, h("strong", {}, "LinkedIn today"), h("span", { class: "muted small" }, "You send by hand. Tap after each one."), undo), h("div", { class: "li-items" }, ...items));
  }

  async function loadProspects() {
    $("p-list").replaceChildren(...[0, 1, 2].map(() => h("div", { class: "skeleton" })));
    const { data, error } = await sb.from("prospects").select("*").order("tier").order("created_at").limit(5000);
    if (error) { toast("Couldn't load prospects: " + error.message, true); $("p-list").replaceChildren(); return; }
    pros = data;
    renderProspects();
  }

  function visibleProspects() {
    const q = pSearch.toLowerCase();
    return pros.filter((p) => {
      if (pFilter === "open" && CLOSED.has(p.stage)) return false;
      if (pFilter === "due" && !isDue(p)) return false;
      if (pFilter === "tierA" && (p.tier !== "A" || CLOSED.has(p.stage))) return false;
      if (pFilter === "premium" && (p.tier !== "P" || CLOSED.has(p.stage))) return false;
      if (STAGES.includes(pFilter) && p.stage !== pFilter) return false;
      if (!q) return true;
      return [p.owner_name, p.gym, p.location, p.email, p.notes, p.gym_type].some((v) => (v || "").toLowerCase().includes(q));
    }).sort((a, b) => (isDue(b) - isDue(a)) || ((TIER_ORDER[a.tier] ?? 9) - (TIER_ORDER[b.tier] ?? 9)));
  }

  function renderPKpis() {
    const open = pros.filter((p) => !CLOSED.has(p.stage));
    const due = pros.filter(isDue).length;
    const items = [
      ["Open prospects", open.length, false],
      ["Due today", due, true],
      ["Emailed", pros.filter((p) => p.email_step > 0).length, false],
      ["Replied or further", pros.filter((p) => ["replied", "snapshot offered", "snapshot done", "call booked", "client"].includes(p.stage)).length, false]
    ];
    $("p-kpis").replaceChildren(...items.map(([label, n, hot], i) =>
      h("div", { class: "kpi" + (hot && n ? " hot" : ""), style: `--i:${i}` }, h("div", { class: "kpi-num" }, n), h("div", { class: "kpi-label" }, label))));
    $("due-badge").hidden = !due;
    $("due-badge").textContent = due;
  }

  function renderPFilters() {
    const count = (s) => pros.filter((p) => p.stage === s).length;
    const opts = [["open", "Open", pros.filter((p) => !CLOSED.has(p.stage)).length], ["due", "Due today", pros.filter(isDue).length],
      ["premium", "Premium", pros.filter((p) => p.tier === "P" && !CLOSED.has(p.stage)).length],
      ["tierA", "Tier A", pros.filter((p) => p.tier === "A" && !CLOSED.has(p.stage)).length],
      ...STAGES.map((s) => [s, s[0].toUpperCase() + s.slice(1), count(s)]).filter(([, , n]) => n)];
    $("p-filters").replaceChildren(...opts.map(([key, label, n]) =>
      h("button", { class: "chip" + (pFilter === key ? " active" : ""), "aria-pressed": String(pFilter === key),
        onclick: () => { pFilter = key; renderProspects(); } }, label, h("span", { class: "n" }, n))));
  }

  async function saveP(p, patch, msg) {
    const { data, error } = await sb.from("prospects").update(patch).eq("id", p.id).select().single();
    if (error) { toast("Save failed: " + error.message, true); return false; }
    Object.assign(p, data);
    if (msg) toast(msg);
    return true;
  }
  async function logP(p, channel, kind, summary) {
    const { error } = await sb.from("prospect_log").insert({ prospect_id: p.id, channel, kind, summary });
    if (error) toast("Log failed: " + error.message, true);
  }

  function prospectCard(p, i) {
    const card = h("article", { class: "lead pcard" + (isDue(p) ? " is-new" : "") + (pOpen.has(p.id) ? " open" : "") + (CLOSED.has(p.stage) ? " closed" : ""), style: `--i:${i}` });
    const rerender = () => { renderPKpis(); renderPFilters(); card.replaceWith(prospectCard(p, i)); };

    const top = h("div", { class: "lead-top", tabindex: "0", role: "button", "aria-expanded": String(pOpen.has(p.id)) },
      h("div", {},
        h("div", { class: "lead-name" }, h("span", { class: "tier t-" + p.tier }, p.tier), " ", p.owner_name),
        h("div", { class: "lead-meta" },
          h("span", {}, p.gym), p.location ? h("span", {}, p.location) : null,
          p.linkedin_url ? h("a", { href: p.linkedin_url, target: "_blank", rel: "noopener", onclick: (e) => e.stopPropagation() }, "LinkedIn" + (p.li_degree ? " · " + p.li_degree : "")) : null,
          p.email ? h("a", { href: "mailto:" + p.email, onclick: (e) => e.stopPropagation() }, p.email) : h("span", { class: "pillar" }, "no email yet")),
        h("div", { class: "lead-preview" }, p.notes || p.hook || "")),
      h("div", { class: "lead-side" },
        p.next_action_on && !CLOSED.has(p.stage) ? h("span", { class: "when" + (isDue(p) ? " due" : "") }, isDue(p) ? "Due " + p.next_action_on : "Next " + p.next_action_on) : null,
        h("span", { class: "status s-" + p.stage.replace(/\s+/g, "-") }, p.stage),
        p.email_step ? h("span", { class: "pillar" }, `Email ${p.email_step}/4 sent`) : null));
    const toggle = () => { const o = card.classList.toggle("open"); top.setAttribute("aria-expanded", String(o)); o ? (pOpen.add(p.id), loadLog()) : pOpen.delete(p.id); };
    top.addEventListener("click", toggle);
    top.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } });

    // ---- Editable fields ----
    const field = (key, label, type = "text", rows) => {
      const el = rows ? h("textarea", { id: `p-${key}-${p.id}`, rows, value: p[key] || "" }) : h("input", { id: `p-${key}-${p.id}`, type, value: p[key] || "" });
      el.dataset.key = key;
      return [h("label", { htmlFor: el.id }, label), el];
    };
    const stageSel = h("select", { id: "p-stage-" + p.id, disabled: p.opted_out }, STAGES.map((s) => h("option", { value: s, selected: s === p.stage }, s[0].toUpperCase() + s.slice(1))));
    const fields = h("div", { class: "lead-controls" },
      h("label", { htmlFor: stageSel.id }, "Stage"), stageSel,
      ...field("next_action_on", "Next action on", "date"),
      ...field("email", "Business email (from their website only)", "email"),
      ...field("email_source", "Where the email was found"),
      ...field("first_name", "First name used in emails"),
      ...field("opener", "Personal opening line (email 1)", null, 3),
      ...(p.tier === "P" ? field("sites", "Sites, as said in email 1 (e.g. \"all three gyms\")") : []),
      ...field("website", "Website"), ...field("instagram", "Instagram"), ...field("linkedin_url", "LinkedIn URL"),
      ...field("notes", "Notes", null, 4));
    const saveBtn = h("button", { class: "btn primary small", disabled: true }, "Save changes");
    fields.addEventListener("input", () => (saveBtn.disabled = false));
    stageSel.addEventListener("change", () => (saveBtn.disabled = false));
    saveBtn.addEventListener("click", async () => {
      const patch = { stage: stageSel.value };
      fields.querySelectorAll("[data-key]").forEach((el) => (patch[el.dataset.key] = el.value.trim() || null));
      saveBtn.disabled = true;
      if (await saveP(p, patch, "Saved")) rerender(); else saveBtn.disabled = false;
    });

    // ---- Email sequence ----
    const nextStep = p.email_step; // 0-based index of the next email to send
    const SEQ = seqFor(p); // premium prospects get the premium sequence
    const seqBox = h("div", { class: "seq" }, h("div", { class: "seq-head" }, "Email sequence"),
      h("div", { class: "seq-steps" }, SEQ.map((s, k) => h("span", { class: "step" + (k < p.email_step ? " done" : k === nextStep ? " next" : "") }, `${k + 1}`))));
    if (p.opted_out) seqBox.append(h("p", { class: "muted" }, `Opted out ${p.opted_out_at ? new Date(p.opted_out_at).toLocaleDateString() : ""}. Never email again.`));
    else if (nextStep >= SEQ.length) seqBox.append(h("p", { class: "muted" }, "All 4 emails sent. Stop emailing; try LinkedIn or Instagram instead."));
    else {
      const em = emailFor(p, nextStep);
      const preview = h("details", { class: "preview" }, h("summary", {}, `Preview ${SEQ[nextStep].label}`),
        h("div", { class: "mail" }, h("strong", {}, "Subject: " + em.subject), h("pre", {}, em.body)));
      const write = h("a", { class: "btn primary small" + (p.email ? "" : " disabled"),
        href: p.email ? `mailto:${p.email}?subject=${encodeURIComponent(em.subject)}&body=${encodeURIComponent(em.body)}` : "#",
        onclick: (e) => { if (!p.email) { e.preventDefault(); toast("Add their business email first", true); } } }, `Write ${SEQ[nextStep].label.split(" · ")[0]}`);
      const copy = h("button", { class: "btn ghost small", onclick: async () => {
        await navigator.clipboard.writeText(`Subject: ${em.subject}\n\n${em.body}`); toast("Copied. Paste into your email");
      } }, "Copy text");
      const sent = h("button", { class: "btn ghost small", onclick: async () => {
        const step = nextStep + 1;
        const after = SEQ[step] ? addDays(SEQ[step].day - SEQ[nextStep].day) : null;
        const stage = ["to research", "engaging"].includes(p.stage) ? "contacted" : p.stage;
        if (await saveP(p, { email_step: step, last_contact_at: new Date().toISOString(), next_action_on: after, stage }, `Email ${step} marked sent`)) {
          await logP(p, "email", `email ${step} sent`, em.subject); rerender();
        }
      } }, `Mark Email ${nextStep + 1} sent`);
      seqBox.append(preview, h("div", { class: "row-actions" }, write, copy, sent),
        nextStep > 0 ? h("p", { class: "muted small" }, "Tip: send emails 2–4 as a reply in the same Gmail thread.") : null);
    }

    // ---- Quick actions ----
    const act = (label, cls, fn) => h("button", { class: "btn small " + cls, onclick: fn }, label);
    const quick = h("div", { class: "row-actions" },
      act("Log reply", "ghost", async () => {
        const what = prompt("What did they say? (short)");
        if (what == null) return;
        if (await saveP(p, { stage: "replied", next_action_on: today() }, "Reply logged")) { await logP(p, "email", "reply", what); rerender(); }
      }),
      act(p.li_followed ? "Followed ✓" : "Followed on LinkedIn", "ghost", async () => {
        if (p.li_followed) return;
        if (await saveP(p, { li_followed: true, stage: p.stage === "to research" ? "engaging" : p.stage }, "Marked followed")) { await logP(p, "linkedin", "followed", null); rerender(); }
      }),
      act(p.li_connected ? "Connected ✓" : "Connected on LinkedIn", "ghost", async () => {
        if (p.li_connected) return;
        if (await saveP(p, { li_connected: true }, "Marked connected")) { await logP(p, "linkedin", "connected", null); rerender(); }
      }),
      p.opted_out ? null : act("Opted out", "danger", async () => {
        if (!confirm(`${p.owner_name} asked not to be contacted? This stops all emails to them for good.`)) return;
        if (await saveP(p, { opted_out: true, next_action_on: null }, "Opted out. They won't be emailed again")) { await logP(p, "email", "opted out", null); rerender(); }
      }),
      act("Delete", "danger", async () => {
        if (!confirm(`Delete ${p.owner_name} (${p.gym})? This also deletes their history.`)) return;
        const { error } = await sb.from("prospects").delete().eq("id", p.id);
        if (error) return toast("Delete failed: " + error.message, true);
        pros = pros.filter((x) => x !== p); renderProspects(); toast("Deleted");
      }));

    const logList = h("ul", { class: "plog" }, h("li", { class: "muted" }, "Loading history…"));
    async function loadLog() {
      const { data, error } = await sb.from("prospect_log").select("*").eq("prospect_id", p.id).order("created_at", { ascending: false }).limit(50);
      if (error) return logList.replaceChildren(h("li", { class: "muted" }, "Couldn't load history"));
      logList.replaceChildren(...(data.length ? data.map((l) => h("li", {},
        h("span", { class: "muted" }, new Date(l.created_at).toLocaleDateString(undefined, { day: "numeric", month: "short" }) + " · " + l.channel + " · "),
        l.kind, l.summary ? ": " + l.summary : "")) : [h("li", { class: "muted" }, "No history yet")]));
    }
    if (pOpen.has(p.id)) loadLog();

    const left = h("div", {}, seqBox, h("div", { class: "seq-head" }, "Quick actions"), quick,
      h("div", { class: "seq-head" }, "History"), logList,
      p.source_url ? h("p", { class: "muted small" }, "Source: ", h("a", { href: p.source_url, target: "_blank", rel: "noopener" }, p.source_url)) : null);
    card.append(top, h("div", { class: "lead-body" }, h("div", {}, h("div", { class: "lead-detail" }, left, h("div", {}, fields, saveBtn)))));
    return card;
  }

  function renderProspects() {
    renderPKpis(); renderPFilters();
    const list = visibleProspects();
    $("p-list").replaceChildren(...list.map(prospectCard));
    $("p-empty").hidden = list.length > 0;
  }

  let pSearchTimer;
  $("p-search").addEventListener("input", (e) => {
    clearTimeout(pSearchTimer);
    pSearchTimer = setTimeout(() => { pSearch = e.target.value.trim(); renderProspects(); }, 200);
  });

  $("p-add").addEventListener("click", async () => {
    const owner = prompt("Owner's full name");
    if (!owner || !owner.trim()) return;
    const gym = prompt("Gym name");
    if (!gym || !gym.trim()) return;
    const { data, error } = await sb.from("prospects").insert({ owner_name: owner.trim(), first_name: owner.trim().split(" ")[0], gym: gym.trim() }).select().single();
    if (error) return toast("Couldn't add: " + error.message, true);
    pros.unshift(data); pOpen.add(data.id); pFilter = "open"; renderProspects();
    toast("Added. Fill in the details and save");
  });

  $("p-export").addEventListener("click", () => {
    const rows = visibleProspects();
    if (!rows.length) return toast("Nothing to export", true);
    const cols = ["tier", "owner_name", "gym", "location", "country", "stage", "email_step", "next_action_on", "email", "linkedin_url", "li_followed", "li_connected", "opted_out", "notes"];
    const cell = (v) => { let s = v == null ? "" : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    const csv = [cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\r\n");
    const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
    const a = h("a", { href: url, download: `prospects-${today()}.csv` });
    document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(url);
  });
})();
