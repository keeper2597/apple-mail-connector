/**
 * The review page itself. Email text only ever goes in through textContent, and the
 * response's policy allows no script, style or address but the page's own.
 *
 * @module fork/reviewPage
 */
export const reviewPage = (nonce: string): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>To Delete</title>
<style nonce="${nonce}">
:root { color-scheme: light dark; --bg: #f4f5f7; --card: #fff; --ink: #1b1f24; --soft: #57606a;
  --line: #d5d9de; --keep: #11693a; --keep-bg: #e3f4e9; --del: #b3261e; --del-ink: #fff; }
@media (prefers-color-scheme: dark) { :root { --bg: #15181c; --card: #1f242a; --ink: #f0f2f4;
  --soft: #a9b1ba; --line: #3a424b; --keep: #7fd8a2; --keep-bg: #18382a; --del: #c93a31; } }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; background: var(--bg); color: var(--ink);
  font: 19px/1.45 -apple-system, system-ui, sans-serif; }
main { max-width: 820px; margin: 0 auto; padding: 32px 20px 210px; }
h1 { font-size: 34px; line-height: 1.2; margin: 0 0 8px; }
p { margin: 0 0 12px; }
.soft { color: var(--soft); }
ul { list-style: none; margin: 24px 0 0; padding: 0; }
li { background: var(--card); border: 2px solid var(--line); border-radius: 12px;
  padding: 14px 16px; margin: 0 0 12px; }
li.kept { border-color: var(--keep); background: var(--keep-bg); }
.row { display: flex; gap: 16px; align-items: center; }
.what { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.subject { font-weight: 650; }
.who { color: var(--soft); font-size: 17px; }
button { font: inherit; cursor: pointer; border-radius: 10px; }
button:focus-visible { outline: 4px solid #4a90e2; outline-offset: 2px; }
.keep { flex: none; width: 150px; min-height: 52px; font-weight: 650; background: transparent;
  color: var(--keep); border: 2px solid var(--keep); }
.kept .keep { background: var(--keep); color: var(--card); }
.show { padding: 4px 0; border: 0; background: none; color: inherit; text-decoration: underline;
  font-size: 17px; }
.text { white-space: pre-wrap; overflow-wrap: anywhere; margin: 10px 0 0; padding: 12px 0 0;
  border-top: 1px solid var(--line); max-height: 320px; overflow: auto; font: inherit;
  font-size: 17px; }
footer { position: fixed; inset: auto 0 0; background: var(--card);
  border-top: 1px solid var(--line); padding: 16px 20px 20px; text-align: center; }
#go { width: 100%; max-width: 780px; min-height: 76px; font-size: 25px; font-weight: 700;
  border: 0; background: var(--del); color: var(--del-ink); }
#go.back { background: var(--keep); color: var(--card); }
button:disabled { opacity: .55; cursor: default; }
#note { margin: 10px 0 0; min-height: 1.45em; }
@media (max-width: 560px) { .row { flex-direction: column; align-items: stretch; }
  .keep { width: 100%; } }
</style>
</head>
<body>
<main>
<h1 id="title" tabindex="-1">To Delete</h1>
<p id="intro" class="soft">Loading your messages…</p>
<ul id="list"></ul>
</main>
<footer id="bar" hidden>
<button id="go" type="button"></button>
<p id="note" role="status"></p>
</footer>
<script nonce="${nonce}">
"use strict";
const key = location.hash.slice(1);
const $ = (id) => document.getElementById(id);
const keep = new Set();
let total = 0;
let busy = false;
const some = (n) => n + (n === 1 ? " message" : " messages");

async function ask(path, body) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Review-Key": key },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.problem || "Something went wrong.");
  return data;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function update() {
  const gone = total - keep.size;
  $("go").textContent = gone ? "Delete " + some(gone) : "Put " + some(keep.size) + " back";
  $("go").classList.toggle("back", !gone);
  $("note").textContent = keep.size && gone
    ? some(keep.size) + " will go back to your Inbox." : "";
}

function row(m) {
  const li = el("li");
  const top = el("div", "row");
  const what = el("div", "what");
  what.append(el("div", "subject", m.subject || "(no subject)"));
  const date = m.date ? new Date(m.date).toLocaleDateString(undefined, { dateStyle: "medium" }) : "";
  what.append(el("div", "who", [m.sender, date].filter(Boolean).join(" · ")));
  const show = el("button", "show", "Show message");
  show.type = "button";
  show.setAttribute("aria-expanded", "false");
  what.append(show);
  const button = el("button", "keep", "Keep This");
  button.type = "button";
  button.setAttribute("aria-pressed", "false");
  button.setAttribute("aria-label", "Keep This: " + (m.subject || "no subject"));
  button.addEventListener("click", () => {
    if (busy) return;
    const on = !keep.has(m.id);
    if (on) keep.add(m.id); else keep.delete(m.id);
    li.classList.toggle("kept", on);
    button.textContent = on ? "✓ Keeping" : "Keep This";
    button.setAttribute("aria-pressed", String(on));
    update();
  });
  let text;
  show.addEventListener("click", async () => {
    if (!text) {
      show.disabled = true;
      text = el("div", "text", "Loading…");
      li.append(text);
      try {
        const got = await ask("/read", { id: m.id });
        text.textContent = got.problem || got.text.trim() || "(This message has no text.)";
        if (got.cut) text.textContent += "\\n\\n… The rest is in Mail.";
      } catch {
        text.textContent = "This message can't be shown.";
      }
      show.disabled = false;
    } else text.hidden = !text.hidden;
    show.textContent = text.hidden ? "Show message" : "Hide message";
    show.setAttribute("aria-expanded", String(!text.hidden));
  });
  top.append(what, button);
  li.append(top);
  return li;
}

function finish(title, intro) {
  $("title").textContent = title;
  $("intro").textContent = intro;
  $("list").hidden = true;
  $("bar").hidden = true;
  $("title").focus();
  scrollTo(0, 0);
}

function lock(on) {
  busy = on;
  for (const b of document.querySelectorAll("button")) b.disabled = on;
}

$("go").addEventListener("click", async () => {
  if (busy) return;
  lock(true);
  $("note").textContent = "Look for the box that just opened, and answer it there.";
  try {
    const r = await ask("/finish", { keep: [...keep], shown: total });
    if (!r.finished) {
      lock(false);
      update();
      $("note").textContent = r.problem;
      return;
    }
    const parts = [];
    if (r.deleted) parts.push(some(r.deleted) + " deleted.");
    if (r.kept) parts.push(some(r.kept) + " put back in your Inbox.");
    if (r.problem) parts.push(r.problem);
    if (r.deleted) parts.push("Deleted messages stay in Mail's Trash for a while, in case you change your mind.");
    parts.push("You can close this page.");
    finish(r.problem ? "Not everything was finished" : "All done", parts.join(" "));
  } catch (e) {
    finish("Please check Mail", (e.message || "Something went wrong.") +
      " This page lost touch with Claude, so look in Mail to see what changed.");
  }
});

ask("/list").then((data) => {
  total = data.messages.length;
  $("intro").textContent = "Choose anything you want to keep. Nothing in " + data.account +
    " is deleted until you press the button below." +
    (data.notShown ? " " + some(data.notShown) + " more won't be touched this time." : "");
  $("list").append(...data.messages.map(row));
  $("bar").hidden = false;
  update();
}).catch(() => finish("This page has expired", "Ask Claude to open it again."));
</script>
</body>
</html>
`;
