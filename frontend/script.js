const rp = n => "Rp " + Number(n || 0).toLocaleString("id-ID");
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const $ = id => document.getElementById(id);
let user = JSON.parse(sessionStorage.getItem("user") || "null");
let page = "dashboard";
let data = {};

async function api(path, method = "GET", body) {
  const r = await fetch("/api" + path, {
    method,
    headers: { "Content-Type": "application/json", "X-Role": user ? user.role : "" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || "Something went wrong");
  return d;
}
function toast(msg, bad) {
  const t = $("toast");
  t.textContent = msg; t.className = "show" + (bad ? " bad" : "");
  setTimeout(() => (t.className = ""), 2500);
}
async function run(fn, okMsg) {
  try { await fn(); if (okMsg) toast(okMsg); await render(); } catch (e) { toast(e.message, true); }
}

// ---------- Entity configuration ----------
const name = (list, id, key = "name") => (list.find(x => x.id === id) || {})[key] || "(deleted)";
const ENT = {
  products: {
    title: "Products", singular: "product", roles: ["admin"],
    cols: [["id", "ID"], ["name", "Name"], ["price", "Price", rp], ["stock", "Stock"], ["category", "Category"]],
    fields: [["name", "Name"], ["price", "Price", "number"], ["stock", "Stock", "number"], ["category", "Category"]],
  },
  customers: {
    title: "Customers", singular: "customer",
    cols: [["id", "ID"], ["name", "Name"], ["phone", "Phone"], ["address", "Address"]],
    fields: [["name", "Name"], ["phone", "Phone"], ["address", "Address"]],
  },
  details: {
    title: "Transaction Details", singular: "detail", path: "details",
    cols: [["id", "ID"], ["transaction_id", "Transaction", v => "#" + v], ["product_id", "Product", v => name(data.products, v)], ["quantity", "Qty"], ["subtotal", "Subtotal", rp]],
    fields: [["transaction_id", "Transaction", "select:transactions:id"], ["product_id", "Product", "select:products:name"], ["quantity", "Quantity", "number"]],
    editOnly: ["quantity"],
  },
};
const PAGES = [
  ["dashboard", "Dashboard"], ["products", "Products"], ["customers", "Customers"],
  ["transactions", "Transactions"], ["details", "Transaction Details"], ["report", "Sales Report"],
];
const ADMIN_ONLY = ["products", "report"];

// ---------- Dialog ----------
function openForm(title, fields, values, onSave) {
  const f = $("dlg-form");
  f.innerHTML = `<h3>${esc(title)}</h3>` + fields.map(([key, label, type = "text"]) => {
    if (type.startsWith("select")) {
      const [, src, show] = type.split(":");
      const opts = data[src].map(o => `<option value="${o.id}" ${o.id == values[key] ? "selected" : ""}>${esc(show === "id" ? "#" + o.id : o.name)}</option>`).join("");
      return `<label>${label}<select name="${key}" required>${opts}</select></label>`;
    }
    return `<label>${label}<input name="${key}" type="${type}" value="${esc(values[key] ?? "")}" required ${type === "number" ? 'min="0" step="any"' : ""}></label>`;
  }).join("") + `<div class="buttons"><button class="btn ghost" type="button" id="cancel">Cancel</button><button class="btn" type="submit">Save</button></div>`;
  f.onsubmit = e => { e.preventDefault(); const v = Object.fromEntries(new FormData(f)); $("dlg").close(); onSave(v); };
  $("cancel").onclick = () => $("dlg").close();
  $("dlg").showModal();
}

// ---------- Table ----------
function table(cols, rows, actions) {
  if (!rows.length) return `<div class="empty">Nothing here yet. Use the button above to add the first record.</div>`;
  return `<table><thead><tr>${cols.map(c => `<th>${c[1]}</th>`).join("")}${actions ? "<th>Actions</th>" : ""}</tr></thead><tbody>` +
    rows.map(r => `<tr>${cols.map(c => `<td>${esc(c[2] ? c[2](r[c[0]], r) : r[c[0]])}</td>`).join("")}${actions ? `<td class="act">${actions(r)}</td>` : ""}</tr>`).join("") + `</tbody></table>`;
}
const rowButtons = r => `<button class="btn sm ghost" data-edit="${r.id}">Edit</button><button class="btn sm danger" data-del="${r.id}">Delete</button>`;

// ---------- Pages ----------
async function loadData() {
  const [products, customers, transactions, details] = await Promise.all(
    ["products", "customers", "transactions", "details"].map(p => api("/" + p)));
  data = { products, customers, transactions, details };
}

async function renderDashboard() {
  const d = await api("/dashboard");
  $("content").innerHTML = `
    <div class="cards">
      <div class="card"><b>${d.products}</b><span>Products</span></div>
      <div class="card"><b>${d.customers}</b><span>Customers</span></div>
      <div class="card"><b>${d.transactions}</b><span>Transactions</span></div>
      <div class="card"><b>${d.low_stock.length}</b><span>Low-stock products</span></div>
    </div>
    <div class="panel"><h3>Products to restock</h3>${d.low_stock.length
      ? table([["name", "Product"], ["category", "Category"], ["stock", "Stock", v => v]], d.low_stock)
      : "All products have enough stock."}</div>`;
}

function renderCrud(key) {
  const e = ENT[key], path = e.path || key;
  $("page-actions").innerHTML = e.editOnly || true ? `<button class="btn" id="add">Add ${e.singular}</button>` : "";
  $("content").innerHTML = table(e.cols, data[key], rowButtons);
  $("add").onclick = () => openForm("Add " + e.singular, e.fields, {}, v => run(() => api("/" + path, "POST", v), "Saved"));
  document.querySelectorAll("[data-edit]").forEach(b => b.onclick = () => {
    const row = data[key].find(x => x.id == b.dataset.edit);
    const fields = e.editOnly ? e.fields.filter(f => e.editOnly.includes(f[0])) : e.fields;
    openForm("Edit " + e.singular, fields, row, v => run(() => api(`/${path}/${row.id}`, "PUT", v), "Updated"));
  });
  document.querySelectorAll("[data-del]").forEach(b => b.onclick = () => {
    if (confirm("Delete this " + e.singular + "?")) run(() => api(`/${path}/${b.dataset.del}`, "DELETE"), "Deleted");
  });
}

function renderTransactions() {
  $("page-actions").innerHTML = `<button class="btn" id="add">New sale</button>`;
  $("content").innerHTML = table(
    [["id", "ID", v => "#" + v], ["date", "Date"], ["customer_id", "Customer", v => name(data.customers, v)], ["total", "Total", rp]],
    data.transactions, rowButtons);
  $("add").onclick = newSale;
  document.querySelectorAll("[data-edit]").forEach(b => b.onclick = () => {
    const row = data.transactions.find(x => x.id == b.dataset.edit);
    openForm("Edit transaction", [["customer_id", "Customer", "select:customers:name"], ["date", "Date", "date"]], row,
      v => run(() => api("/transactions/" + row.id, "PUT", v), "Updated"));
  });
  document.querySelectorAll("[data-del]").forEach(b => b.onclick = () => {
    if (confirm("Delete this transaction? Product stock will be restored.")) run(() => api("/transactions/" + b.dataset.del, "DELETE"), "Deleted, stock restored");
  });
}

function newSale() {
  if (!data.customers.length || !data.products.length) return toast("Add a customer and a product first", true);
  const f = $("dlg-form");
  const prodOpts = data.products.map(p => `<option value="${p.id}">${esc(p.name)} (${rp(p.price)}, stock ${p.stock})</option>`).join("");
  const itemRow = () => `<div class="row"><select class="p">${prodOpts}</select><input class="q" type="number" min="1" value="1"></div>`;
  f.innerHTML = `<h3>New sale</h3>
    <label>Customer<select id="cust">${data.customers.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join("")}</select></label>
    <div id="items">${itemRow()}</div>
    <button class="btn ghost sm" type="button" id="more">Add another product</button>
    <div class="buttons"><button class="btn ghost" type="button" id="cancel">Cancel</button><button class="btn" type="submit">Process sale</button></div>`;
  $("more").onclick = () => $("items").insertAdjacentHTML("beforeend", itemRow());
  $("cancel").onclick = () => $("dlg").close();
  f.onsubmit = e => {
    e.preventDefault();
    const items = [...document.querySelectorAll("#items .row")].map(r => ({ product_id: r.querySelector(".p").value, quantity: r.querySelector(".q").value }));
    $("dlg").close();
    run(() => api("/transactions", "POST", { customer_id: $("cust").value, items }), "Sale processed, stock updated");
  };
  $("dlg").showModal();
}

async function renderReport() {
  const r = await api("/report");
  $("content").innerHTML = `
    <div class="cards">
      <div class="card"><b>${rp(r.total_revenue)}</b><span>Total revenue</span></div>
      <div class="card"><b>${r.total_transactions}</b><span>Transactions</span></div>
    </div>
    <div class="panel"><h3>Products sold</h3>${table([["product", "Product"], ["quantity", "Qty sold"], ["revenue", "Revenue", rp]], r.products_sold)}</div>
    <div class="panel"><h3>Transaction history</h3>${table(
      [["id", "ID", v => "#" + v], ["date", "Date"], ["customer_id", "Customer", v => name(data.customers, v)], ["total", "Total", rp]], data.transactions)}</div>`;
}

async function render() {
  document.querySelectorAll("#nav button").forEach(b => b.classList.toggle("active", b.dataset.page === page));
  $("page-title").textContent = PAGES.find(p => p[0] === page)[1];
  $("page-actions").innerHTML = "";
  try {
    await loadData();
    if (page === "dashboard") await renderDashboard();
    else if (page === "transactions") renderTransactions();
    else if (page === "report") await renderReport();
    else renderCrud(page);
  } catch (e) { toast(e.message, true); }
}

// ---------- Auth ----------
function showApp() {
  $("login-view").hidden = !!user; $("app-view").hidden = !user;
  if (!user) return;
  $("user-label").textContent = `${user.username} (${user.role})`;
  $("nav").innerHTML = PAGES.filter(p => user.role === "admin" || !ADMIN_ONLY.includes(p[0]))
    .map(p => `<button data-page="${p[0]}">${p[1]}</button>`).join("");
  document.querySelectorAll("#nav button").forEach(b => b.onclick = () => { page = b.dataset.page; render(); });
  page = "dashboard"; render();
}
$("to-register").onclick = () => {
  $("login-form").hidden = true; $("register-form").hidden = false;
  $("login-error").textContent = ""; $("register-error").textContent = "";
};
$("to-login").onclick = () => {
  $("register-form").hidden = true; $("login-form").hidden = false;
  $("login-error").textContent = ""; $("register-error").textContent = "";
};
$("register-form").onsubmit = async e => {
  e.preventDefault();
  try {
    const res = await api("/register", "POST", { username: $("reg-username").value, password: $("reg-password").value });
    $("register-error").textContent = "";
    $("register-form").reset();
    $("register-form").hidden = true; $("login-form").hidden = false;
    $("username").value = res.username;
    toast("Cashier account registered! Please sign in.");
  } catch (err) { $("register-error").textContent = err.message; }
};
$("login-form").onsubmit = async e => {
  e.preventDefault();
  try {
    user = await api("/login", "POST", { username: $("username").value, password: $("password").value });
    sessionStorage.setItem("user", JSON.stringify(user)); $("login-error").textContent = ""; showApp();
  } catch (err) { $("login-error").textContent = err.message; }
};
$("logout").onclick = () => { user = null; sessionStorage.removeItem("user"); showApp(); };
showApp();
