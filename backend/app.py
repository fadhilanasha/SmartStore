import json, os
from datetime import date
from functools import wraps
from flask import Flask, jsonify, request, send_from_directory

BASE = os.path.dirname(os.path.abspath(__file__))
FRONT = os.path.join(BASE, "..", "frontend")
app = Flask(__name__, static_folder=FRONT, static_url_path="")

# Hardcoded users (no database)
USERS = {
    "admin": {"password": "admin123", "role": "admin"},
    "kasir": {"password": "kasir123", "role": "cashier"},
}
LOW_STOCK = 5


# ---------- JSON storage helpers ----------
def load(name):
    path = os.path.join(BASE, name + ".json")
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def save(name, data):
    with open(os.path.join(BASE, name + ".json"), "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)


def next_id(items):
    return max((i["id"] for i in items), default=0) + 1


def find(items, item_id):
    return next((i for i in items if i["id"] == item_id), None)


def err(msg, code=400):
    return jsonify({"error": msg}), code


def roles(*allowed):
    def deco(fn):
        @wraps(fn)
        def wrapper(*a, **kw):
            if request.headers.get("X-Role") not in allowed:
                return err("Access denied for this role", 403)
            return fn(*a, **kw)
        return wrapper
    return deco


ALL = ("admin", "cashier")
ADMIN = ("admin",)


def recalc_total(tid):
    txs, dets = load("transactions"), load("transaction_details")
    tx = find(txs, tid)
    if tx:
        tx["total"] = sum(d["subtotal"] for d in dets if d["transaction_id"] == tid)
        save("transactions", txs)


# ---------- Pages & auth ----------
@app.route("/")
def index():
    return send_from_directory(FRONT, "index.html")


@app.post("/api/login")
def login():
    d = request.get_json(force=True)
    username = (d.get("username") or "").strip()
    password = d.get("password") or ""
    u = USERS.get(username) or next((x for x in load("users") if x["username"] == username), None)
    if not u or u["password"] != password:
        return err("Wrong username or password", 401)
    return jsonify({"username": username, "role": u["role"]})


@app.post("/api/register")
def register():
    d = request.get_json(force=True)
    username = (d.get("username") or "").strip()
    password = d.get("password") or ""
    if not username or not password:
        return err("Username and password are required")
    users = load("users")
    if username in USERS or any(x["username"] == username for x in users):
        return err("Username already exists")
    new_user = {"id": next_id(users), "username": username, "password": password, "role": "cashier"}
    users.append(new_user)
    save("users", users)
    return jsonify({"username": username, "role": "cashier"}), 201


# ---------- Generic CRUD: products & customers ----------
def make_crud(name, fields, numeric, write_roles, read_roles=ALL):
    def list_all():
        return jsonify(load(name))

    def create():
        d = request.get_json(force=True)
        if any(d.get(f) in (None, "") for f in fields):
            return err("All fields are required")
        items = load(name)
        item = {"id": next_id(items)}
        for f in fields:
            item[f] = float(d[f]) if f in numeric and f == "price" else (int(d[f]) if f in numeric else d[f])
        items.append(item)
        save(name, items)
        return jsonify(item), 201

    def update(item_id):
        d = request.get_json(force=True)
        items = load(name)
        item = find(items, item_id)
        if not item:
            return err("Not found", 404)
        for f in fields:
            if f in d and d[f] != "":
                item[f] = float(d[f]) if f == "price" else (int(d[f]) if f in numeric else d[f])
        save(name, items)
        return jsonify(item)

    def delete(item_id):
        items = load(name)
        if not find(items, item_id):
            return err("Not found", 404)
        if name == "products" and any(x["product_id"] == item_id for x in load("transaction_details")):
            return err("Product is used in transactions and cannot be deleted")
        if name == "customers" and any(x["customer_id"] == item_id for x in load("transactions")):
            return err("Customer has transactions and cannot be deleted")
        save(name, [i for i in items if i["id"] != item_id])
        return jsonify({"deleted": item_id})

    app.add_url_rule(f"/api/{name}", f"{name}_list", roles(*read_roles)(list_all))
    app.add_url_rule(f"/api/{name}", f"{name}_create", roles(*write_roles)(create), methods=["POST"])
    app.add_url_rule(f"/api/{name}/<int:item_id>", f"{name}_update", roles(*write_roles)(update), methods=["PUT"])
    app.add_url_rule(f"/api/{name}/<int:item_id>", f"{name}_delete", roles(*write_roles)(delete), methods=["DELETE"])


make_crud("products", ["name", "price", "stock", "category"], {"price", "stock"}, ADMIN)
make_crud("customers", ["name", "phone", "address"], set(), ALL)


# ---------- Transactions ----------
@app.get("/api/transactions")
@roles(*ALL)
def tx_list():
    return jsonify(load("transactions"))


@app.post("/api/transactions")
@roles(*ALL)
def tx_create():
    """Process sale: body = {customer_id, items: [{product_id, quantity}]}"""
    d = request.get_json(force=True)
    customers, products = load("customers"), load("products")
    if not find(customers, int(d.get("customer_id", 0))):
        return err("Customer not found")
    items = d.get("items", [])
    if not items:
        return err("Add at least one product")
    # validate stock first
    for it in items:
        p = find(products, int(it["product_id"]))
        q = int(it["quantity"])
        if not p or q <= 0:
            return err("Invalid product or quantity")
        if p["stock"] < q:
            return err(f"Not enough stock for {p['name']} (left: {p['stock']})")
    txs, dets = load("transactions"), load("transaction_details")
    tid = next_id(txs)
    total = 0
    for it in items:
        p = find(products, int(it["product_id"]))
        q = int(it["quantity"])
        p["stock"] -= q
        sub = p["price"] * q
        total += sub
        dets.append({"id": next_id(dets), "transaction_id": tid, "product_id": p["id"],
                     "quantity": q, "subtotal": sub})
    tx = {"id": tid, "customer_id": int(d["customer_id"]), "date": d.get("date") or str(date.today()), "total": total}
    txs.append(tx)
    save("transactions", txs); save("transaction_details", dets); save("products", products)
    return jsonify(tx), 201


@app.put("/api/transactions/<int:tid>")
@roles(*ALL)
def tx_update(tid):
    d = request.get_json(force=True)
    txs = load("transactions")
    tx = find(txs, tid)
    if not tx:
        return err("Not found", 404)
    if d.get("customer_id"):
        if not find(load("customers"), int(d["customer_id"])):
            return err("Customer not found")
        tx["customer_id"] = int(d["customer_id"])
    if d.get("date"):
        tx["date"] = d["date"]
    save("transactions", txs)
    return jsonify(tx)


@app.delete("/api/transactions/<int:tid>")
@roles(*ALL)
def tx_delete(tid):
    txs, dets, products = load("transactions"), load("transaction_details"), load("products")
    if not find(txs, tid):
        return err("Not found", 404)
    for d in dets:  # restore stock
        if d["transaction_id"] == tid:
            p = find(products, d["product_id"])
            if p:
                p["stock"] += d["quantity"]
    save("products", products)
    save("transaction_details", [d for d in dets if d["transaction_id"] != tid])
    save("transactions", [t for t in txs if t["id"] != tid])
    return jsonify({"deleted": tid})


# ---------- Transaction details ----------
@app.get("/api/details")
@roles(*ALL)
def det_list():
    return jsonify(load("transaction_details"))


@app.post("/api/details")
@roles(*ALL)
def det_create():
    d = request.get_json(force=True)
    txs, dets, products = load("transactions"), load("transaction_details"), load("products")
    tid, pid, q = int(d.get("transaction_id", 0)), int(d.get("product_id", 0)), int(d.get("quantity", 0))
    p = find(products, pid)
    if not find(txs, tid) or not p or q <= 0:
        return err("Invalid transaction, product, or quantity")
    if p["stock"] < q:
        return err(f"Not enough stock for {p['name']} (left: {p['stock']})")
    p["stock"] -= q
    det = {"id": next_id(dets), "transaction_id": tid, "product_id": pid, "quantity": q, "subtotal": p["price"] * q}
    dets.append(det)
    save("transaction_details", dets); save("products", products)
    recalc_total(tid)
    return jsonify(det), 201


@app.put("/api/details/<int:did>")
@roles(*ALL)
def det_update(did):
    d = request.get_json(force=True)
    dets, products = load("transaction_details"), load("products")
    det = find(dets, did)
    if not det:
        return err("Not found", 404)
    q = int(d.get("quantity", det["quantity"]))
    p = find(products, det["product_id"])
    diff = q - det["quantity"]
    if q <= 0 or (p and p["stock"] < diff):
        return err("Invalid quantity or not enough stock")
    if p:
        p["stock"] -= diff
    det["quantity"] = q
    det["subtotal"] = (p["price"] if p else 0) * q
    save("transaction_details", dets); save("products", products)
    recalc_total(det["transaction_id"])
    return jsonify(det)


@app.delete("/api/details/<int:did>")
@roles(*ALL)
def det_delete(did):
    dets, products = load("transaction_details"), load("products")
    det = find(dets, did)
    if not det:
        return err("Not found", 404)
    p = find(products, det["product_id"])
    if p:
        p["stock"] += det["quantity"]
    save("products", products)
    save("transaction_details", [x for x in dets if x["id"] != did])
    recalc_total(det["transaction_id"])
    return jsonify({"deleted": did})


# ---------- Dashboard & report ----------
@app.get("/api/dashboard")
@roles(*ALL)
def dashboard():
    products = load("products")
    return jsonify({
        "products": len(products),
        "customers": len(load("customers")),
        "transactions": len(load("transactions")),
        "low_stock": [p for p in products if p["stock"] <= LOW_STOCK],
    })


@app.get("/api/report")
@roles(*ADMIN)
def report():
    txs, dets, products = load("transactions"), load("transaction_details"), load("products")
    sold = {}
    for d in dets:
        p = find(products, d["product_id"])
        row = sold.setdefault(d["product_id"], {"product": p["name"] if p else "(deleted)", "quantity": 0, "revenue": 0})
        row["quantity"] += d["quantity"]
        row["revenue"] += d["subtotal"]
    return jsonify({
        "total_revenue": sum(t["total"] for t in txs),
        "total_transactions": len(txs),
        "products_sold": sorted(sold.values(), key=lambda r: -r["revenue"]),
    })


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, debug=False)
