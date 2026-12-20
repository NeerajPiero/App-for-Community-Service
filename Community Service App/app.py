"""
Emerald Community Services - Flask + SQLite backend.

Run:  pip install -r requirements.txt && python app.py
Open: http://127.0.0.1:5000
"""
import json
import math
import os
import random
import re
import secrets
import sqlite3
from datetime import datetime, timedelta, timezone
from functools import wraps

from flask import Flask, g, jsonify, request, session
from werkzeug.security import check_password_hash, generate_password_hash

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.environ.get("DB_PATH", os.path.join(BASE_DIR, "app.db"))
SEED_PATH = os.path.join(BASE_DIR, "seed_data.json")
# In a real deployment an SMS gateway sends the OTP. For demo/college use the
# OTP is returned in the API response so the flow can be tested without SMS.
DEMO_OTP = os.environ.get("DEMO_OTP", "1") == "1"

app = Flask(__name__, static_folder="static", static_url_path="")


def _load_secret():
    env = os.environ.get("SECRET_KEY")
    if env:
        return env
    path = os.path.join(BASE_DIR, "secret.key")
    if not os.path.exists(path):
        with open(path, "w") as f:
            f.write(secrets.token_hex(32))
    with open(path) as f:
        return f.read().strip()


app.config.update(
    SECRET_KEY=_load_secret(),
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    PERMANENT_SESSION_LIFETIME=timedelta(days=7),
    MAX_CONTENT_LENGTH=256 * 1024,
)

URGENCIES = {"normal", "urgent", "emergency"}
PAY_METHODS = {
    "upi": "UPI",
    "card": "Credit / Debit Card",
    "net": "Net Banking",
    "cash": "Cash Handed to Worker",
}
SUBSIDY = -50
TAX_RATE = 0.12


# --------------------------------------------------------------------------
# Database
# --------------------------------------------------------------------------
SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('resident','worker','admin')),
    name TEXT NOT NULL,
    phone TEXT, email TEXT, flat_no TEXT, address TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS services (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workers (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    domain TEXT NOT NULL REFERENCES services(id),
    avatar TEXT DEFAULT '👷',
    experience INTEGER NOT NULL DEFAULT 1,
    hourly_rate INTEGER NOT NULL DEFAULT 200,
    bio TEXT DEFAULT '',
    certifications TEXT DEFAULT '[]',
    rating REAL DEFAULT 0,
    reviews_count INTEGER DEFAULT 0,
    is_online INTEGER DEFAULT 1,
    availability TEXT DEFAULT 'available',
    approval TEXT NOT NULL DEFAULT 'pending' CHECK (approval IN ('pending','approved','rejected')),
    lat REAL, lng REAL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS requests (
    id TEXT PRIMARY KEY,
    resident_id INTEGER REFERENCES users(id),
    resident_name TEXT, contact_number TEXT, email TEXT, flat_no TEXT, address TEXT,
    service_id TEXT, service_name TEXT,
    problem_title TEXT, problem_description TEXT, preferred_slot TEXT,
    urgency TEXT NOT NULL DEFAULT 'normal',
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','accepted','in_progress','completed','rejected')),
    worker_id INTEGER REFERENCES users(id),
    rejected_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, completed_at TEXT,
    rating INTEGER, feedback TEXT, tags TEXT DEFAULT '[]',
    base_cost INTEGER DEFAULT 0, materials_cost INTEGER DEFAULT 0, materials_desc TEXT DEFAULT '',
    subsidy INTEGER DEFAULT 0, tax INTEGER DEFAULT 0, total INTEGER DEFAULT 0,
    payment_status TEXT DEFAULT 'pending', payment_method TEXT, transaction_id TEXT
);
CREATE TABLE IF NOT EXISTS otps (
    phone TEXT PRIMARY KEY,
    code TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    attempts INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS society (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_requests_worker ON requests(worker_id, status);
CREATE INDEX IF NOT EXISTS idx_requests_resident ON requests(resident_id);
"""


def get_db():
    if "db" not in g:
        g.db = sqlite3.connect(DB_PATH)
        g.db.row_factory = sqlite3.Row
        g.db.execute("PRAGMA foreign_keys = ON")
    return g.db


@app.teardown_appcontext
def close_db(_exc):
    db = g.pop("db", None)
    if db is not None:
        db.close()


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def init_db():
    db = sqlite3.connect(DB_PATH)
    db.row_factory = sqlite3.Row
    db.executescript(SCHEMA)
    if db.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0:
        seed(db)
    db.commit()
    db.close()


def seed(db):
    """Load demo data from seed_data.json (same data your old data.js had)."""
    with open(SEED_PATH, encoding="utf-8") as f:
        data = json.load(f)

    db.execute("INSERT OR REPLACE INTO society (id, data) VALUES (1, ?)", (json.dumps(data["society"]),))
    for s in data["services"]:
        db.execute("INSERT INTO services (id, data) VALUES (?, ?)", (s["id"], json.dumps(s)))

    # Admin (society president). CHANGE THIS PASSWORD before real use.
    db.execute(
        "INSERT INTO users (username, password_hash, role, name, phone, created_at) VALUES (?,?,?,?,?,?)",
        ("president", generate_password_hash("admin123"), "admin",
         "Dr. Arvind Menon", data["society"]["helpline"], now_iso()),
    )

    resident_ids = {}
    for r in data["defaultResidents"]:
        cur = db.execute(
            "INSERT INTO users (username, password_hash, role, name, phone, email, flat_no, address, created_at)"
            " VALUES (?,?,?,?,?,?,?,?,?)",
            (r["username"], generate_password_hash(r["password"]), "resident", r["name"], r["phone"],
             r["email"], r["flatNo"], r["address"], now_iso()),
        )
        resident_ids[r["name"]] = cur.lastrowid

    worker_ids = {}
    for w in data["workers"]:
        username = w["id"].replace("w_", "")  # e.g. plumb_1
        cur = db.execute(
            "INSERT INTO users (username, password_hash, role, name, phone, created_at) VALUES (?,?,?,?,?,?)",
            (username, generate_password_hash("worker123"), "worker", w["name"], w["phone"], now_iso()),
        )
        uid = cur.lastrowid
        worker_ids[w["id"]] = uid
        db.execute(
            "INSERT INTO workers (user_id, domain, avatar, experience, hourly_rate, bio, certifications,"
            " rating, reviews_count, is_online, availability, approval, lat, lng, created_at)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (uid, w["domain"], w["avatar"], w["experience"], w["hourlyRate"], w["bio"],
             json.dumps(w["certifications"]), w["rating"], w["reviewsCount"], 1 if w["isOnline"] else 0,
             w["status"], "approved", w["coords"]["lat"], w["coords"]["lng"], now_iso()),
        )

    for r in data["initialRequests"]:
        inv = r["invoice"]
        db.execute(
            "INSERT INTO requests (id, resident_id, resident_name, contact_number, email, flat_no, address,"
            " service_id, service_name, problem_title, problem_description, preferred_slot, urgency, status,"
            " worker_id, created_at, completed_at, rating, feedback, tags, base_cost, materials_cost,"
            " materials_desc, subsidy, tax, total, payment_status, payment_method, transaction_id)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (r["id"], resident_ids.get(r["residentName"]), r["residentName"], r["contactNumber"], r["email"],
             r["flatNo"], r["address"], r["serviceId"], r["serviceName"], r["problemTitle"],
             r["problemDescription"], "Immediate", r["urgency"], r["status"],
             worker_ids.get(r["workerId"]), r["createdAt"], r["completedAt"], r["rating"], r["feedback"],
             json.dumps(r["tags"]), inv["baseCost"], inv["materialsCost"], inv["materialsDesc"],
             inv["societySubsidy"], inv["tax"], inv["total"], inv["paymentStatus"], inv["paymentMethod"],
             inv["transactionId"]),
        )


# --------------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------------
class ApiError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.message, self.status = message, status


# Local development: allow the page to be opened from VS Code Live Server
# (e.g. http://127.0.0.1:5500) while the API runs on :5000. Only localhost
# origins are allowed, so this has no effect on a deployed website.
LOCAL_ORIGIN_RE = re.compile(r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$")


@app.after_request
def add_local_cors(resp):
    origin = request.headers.get("Origin", "")
    if LOCAL_ORIGIN_RE.match(origin):
        resp.headers["Access-Control-Allow-Origin"] = origin
        resp.headers["Access-Control-Allow-Credentials"] = "true"
        resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
        resp.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, OPTIONS"
        resp.headers["Vary"] = "Origin"
    return resp


@app.get("/api/health")
def api_health():
    return jsonify({"ok": True})


@app.errorhandler(ApiError)
def handle_api_error(e):
    return jsonify({"error": e.message}), e.status


@app.errorhandler(404)
def not_found(_e):
    if request.path.startswith("/api/"):
        return jsonify({"error": "Not found"}), 404
    return app.send_static_file("index.html")


@app.errorhandler(413)
def too_large(_e):
    return jsonify({"error": "Request too large"}), 413


def body():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise ApiError("Invalid JSON body")
    return data


def text(data, key, required=True, max_len=200):
    val = data.get(key)
    val = val.strip() if isinstance(val, str) else ""
    if required and not val:
        raise ApiError(f"'{key}' is required")
    if len(val) > max_len:
        raise ApiError(f"'{key}' is too long (max {max_len})")
    return val


def integer(data, key, lo, hi, default=None):
    val = data.get(key, default)
    try:
        val = int(val)
    except (TypeError, ValueError):
        raise ApiError(f"'{key}' must be a number")
    if not lo <= val <= hi:
        raise ApiError(f"'{key}' must be between {lo} and {hi}")
    return val


USERNAME_RE = re.compile(r"^[a-z0-9_]{3,30}$")
PHONE_RE = re.compile(r"^\+?[0-9 ]{10,15}$")


def check_credentials(username, password):
    if not USERNAME_RE.match(username.lower()):
        raise ApiError("Username must be 3-30 characters: letters, numbers, underscore")
    if len(password) < 6:
        raise ApiError("Password must be at least 6 characters")
    if get_db().execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
        raise ApiError("That username is already taken", 409)


def check_phone(phone):
    if not PHONE_RE.match(phone):
        raise ApiError("Enter a valid phone number")
    return re.sub(r"\s+", "", phone)


def current_user():
    uid = session.get("uid")
    if not uid:
        return None
    return get_db().execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()


def require(*roles):
    def deco(fn):
        @wraps(fn)
        def wrapper(*a, **kw):
            user = current_user()
            if not user:
                raise ApiError("Please log in first", 401)
            if roles and user["role"] not in roles:
                raise ApiError("You do not have access to this action", 403)
            g.user = user
            return fn(*a, **kw)
        return wrapper
    return deco


def haversine_km(lat1, lng1, lat2, lng2):
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def society_coords():
    row = get_db().execute("SELECT data FROM society WHERE id = 1").fetchone()
    loc = json.loads(row["data"])["societyLocation"]
    return loc["lat"], loc["lng"]


def service_map():
    rows = get_db().execute("SELECT data FROM services").fetchall()
    return {json.loads(r["data"])["id"]: json.loads(r["data"]) for r in rows}


WORKER_SELECT = (
    "SELECT u.id, u.name, u.phone, u.username, w.domain, w.avatar, w.experience, w.hourly_rate, w.bio,"
    " w.certifications, w.rating, w.reviews_count, w.is_online, w.availability, w.approval, w.lat, w.lng,"
    " w.created_at FROM workers w JOIN users u ON u.id = w.user_id"
)


def worker_json(row, include_private=False):
    services = service_map()
    lat, lng = society_coords()
    wl, wg = row["lat"] or lat, row["lng"] or lng
    dist = round(haversine_km(lat, lng, wl, wg), 2)
    out = {
        "id": row["id"],
        "name": row["name"],
        "domain": row["domain"],
        "domainName": services.get(row["domain"], {}).get("shortName", row["domain"]),
        "avatar": row["avatar"],
        "experience": row["experience"],
        "rating": round(row["rating"] or 0, 2),
        "reviewsCount": row["reviews_count"],
        "hourlyRate": row["hourly_rate"],
        "bio": row["bio"],
        "certifications": json.loads(row["certifications"] or "[]"),
        "isOnline": bool(row["is_online"]),
        "status": row["availability"],
        "approval": row["approval"],
        "coords": {"lat": wl, "lng": wg},
        "distanceKm": dist,
        "etaMins": max(2, round(dist * 12)),
    }
    if include_private:
        out["phone"] = row["phone"]
        out["username"] = row["username"]
        out["appliedAt"] = row["created_at"]
    return out


def user_json(user):
    out = {
        "id": user["id"], "username": user["username"], "role": user["role"], "name": user["name"],
        "phone": user["phone"], "email": user["email"], "flatNo": user["flat_no"], "address": user["address"],
    }
    if user["role"] == "worker":
        row = get_db().execute(WORKER_SELECT + " WHERE u.id = ?", (user["id"],)).fetchone()
        out["worker"] = worker_json(row, include_private=True) if row else None
    return out


REQUEST_SELECT = (
    "SELECT r.*, wu.name AS w_name, wu.phone AS w_phone, w.avatar AS w_avatar"
    " FROM requests r LEFT JOIN users wu ON wu.id = r.worker_id LEFT JOIN workers w ON w.user_id = r.worker_id"
)


def request_json(r):
    return {
        "id": r["id"],
        "residentName": r["resident_name"],
        "contactNumber": r["contact_number"],
        "email": r["email"],
        "flatNo": r["flat_no"],
        "address": r["address"],
        "serviceId": r["service_id"],
        "serviceName": r["service_name"],
        "problemTitle": r["problem_title"],
        "problemDescription": r["problem_description"],
        "preferredSlot": r["preferred_slot"],
        "urgency": r["urgency"],
        "status": r["status"],
        "workerId": r["worker_id"],
        "workerName": r["w_name"] or "Auto-Assigning",
        "workerAvatar": r["w_avatar"] or "👨‍🔧",
        "workerPhone": r["w_phone"],
        "createdAt": r["created_at"],
        "completedAt": r["completed_at"],
        "rating": r["rating"],
        "feedback": r["feedback"],
        "tags": json.loads(r["tags"] or "[]"),
        "invoice": {
            "baseCost": r["base_cost"], "materialsCost": r["materials_cost"],
            "materialsDesc": r["materials_desc"], "societySubsidy": r["subsidy"], "tax": r["tax"],
            "total": r["total"], "paymentStatus": r["payment_status"],
            "paymentMethod": r["payment_method"], "transactionId": r["transaction_id"],
        },
    }


def get_request(req_id):
    row = get_db().execute(REQUEST_SELECT + " WHERE r.id = ?", (req_id,)).fetchone()
    if not row:
        raise ApiError("Request not found", 404)
    return row


def new_request_id(prefix="REQ"):
    db = get_db()
    while True:
        rid = f"{prefix}-{random.randint(1000, 9999)}"
        if not db.execute("SELECT 1 FROM requests WHERE id = ?", (rid,)).fetchone():
            return rid


def price(base):
    tax = round(base * TAX_RATE)
    return {"base": base, "tax": tax, "subsidy": SUBSIDY, "total": max(0, base + SUBSIDY + tax)}


def login_session(user_id):
    session.clear()
    session.permanent = True
    session["uid"] = user_id


# --------------------------------------------------------------------------
# Public data
# --------------------------------------------------------------------------
@app.get("/")
def index():
    return app.send_static_file("index.html")


@app.get("/api/services")
def api_services():
    return jsonify(list(service_map().values()))


@app.get("/api/society")
def api_society():
    row = get_db().execute("SELECT data FROM society WHERE id = 1").fetchone()
    return jsonify(json.loads(row["data"]))


@app.get("/api/workers")
def api_workers():
    domain = request.args.get("domain")
    sql = WORKER_SELECT + " WHERE w.approval = 'approved'"
    params = []
    if domain:
        sql += " AND w.domain = ?"
        params.append(domain)
    rows = get_db().execute(sql, params).fetchall()
    logged_in = current_user() is not None
    workers = []
    for r in rows:
        w = worker_json(r)
        if logged_in:
            w["phone"] = r["phone"]  # phone numbers only visible to logged-in users
        workers.append(w)
    workers.sort(key=lambda w: (w["status"] != "available", not w["isOnline"], -w["rating"], w["distanceKm"]))
    return jsonify(workers)


# --------------------------------------------------------------------------
# Auth
# --------------------------------------------------------------------------
@app.get("/api/me")
def api_me():
    user = current_user()
    return jsonify({"user": user_json(user) if user else None})


@app.post("/api/auth/otp")
def api_send_otp():
    data = body()
    phone = check_phone(text(data, "phone", max_len=20))
    db = get_db()
    code = f"{random.SystemRandom().randint(0, 999999):06d}"
    expires = (datetime.now(timezone.utc) + timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M:%SZ")
    db.execute(
        "INSERT INTO otps (phone, code, expires_at, attempts) VALUES (?,?,?,0)"
        " ON CONFLICT(phone) DO UPDATE SET code=excluded.code, expires_at=excluded.expires_at, attempts=0",
        (phone, code, expires),
    )
    db.commit()
    # TODO (production): send `code` via an SMS provider (Twilio, MSG91, ...).
    resp = {"ok": True}
    if DEMO_OTP:
        resp["demoOtp"] = code
    return jsonify(resp)


@app.post("/api/auth/verify-otp")
def api_verify_otp():
    data = body()
    phone = check_phone(text(data, "phone", max_len=20))
    otp = text(data, "otp", max_len=6)
    db = get_db()
    row = db.execute("SELECT * FROM otps WHERE phone = ?", (phone,)).fetchone()
    if not row:
        raise ApiError("Request a new OTP first")
    if row["attempts"] >= 5 or row["expires_at"] < now_iso():
        raise ApiError("OTP expired or too many attempts. Request a new one.")
    if not secrets.compare_digest(row["code"], otp):
        db.execute("UPDATE otps SET attempts = attempts + 1 WHERE phone = ?", (phone,))
        db.commit()
        raise ApiError("Incorrect OTP")
    db.execute("DELETE FROM otps WHERE phone = ?", (phone,))
    db.commit()
    session["verified_phone"] = phone
    return jsonify({"ok": True})


@app.post("/api/auth/register")
def api_register_resident():
    data = body()
    phone = check_phone(text(data, "phone", max_len=20))
    if session.get("verified_phone") != phone:
        raise ApiError("Please verify your phone number with the OTP first", 403)
    username = text(data, "username", max_len=30).lower()
    password = text(data, "password", max_len=100)
    check_credentials(username, password)
    db = get_db()
    cur = db.execute(
        "INSERT INTO users (username, password_hash, role, name, phone, email, flat_no, address, created_at)"
        " VALUES (?,?,?,?,?,?,?,?,?)",
        (username, generate_password_hash(password), "resident", text(data, "name", max_len=80), phone,
         text(data, "email", required=False, max_len=120), text(data, "flatNo", max_len=40),
         text(data, "address", required=False, max_len=200), now_iso()),
    )
    db.commit()
    login_session(cur.lastrowid)
    return jsonify({"user": user_json(current_user())}), 201


@app.post("/api/auth/worker-apply")
def api_worker_apply():
    data = body()
    username = text(data, "username", max_len=30).lower()
    password = text(data, "password", max_len=100)
    check_credentials(username, password)
    phone = check_phone(text(data, "phone", max_len=20))
    domain = text(data, "domain", max_len=40)
    if domain not in service_map():
        raise ApiError("Choose a valid service category")
    certs = [c.strip()[:80] for c in text(data, "certifications", required=False, max_len=300).split(",") if c.strip()]
    lat, lng = society_coords()
    db = get_db()
    cur = db.execute(
        "INSERT INTO users (username, password_hash, role, name, phone, email, created_at) VALUES (?,?,?,?,?,?,?)",
        (username, generate_password_hash(password), "worker", text(data, "name", max_len=80), phone,
         text(data, "email", required=False, max_len=120), now_iso()),
    )
    uid = cur.lastrowid
    db.execute(
        "INSERT INTO workers (user_id, domain, avatar, experience, hourly_rate, bio, certifications,"
        " rating, reviews_count, is_online, availability, approval, lat, lng, created_at)"
        " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (uid, domain, service_map()[domain]["icon"], integer(data, "experience", 0, 50),
         integer(data, "hourlyRate", 50, 5000), text(data, "bio", required=False, max_len=400),
         json.dumps(certs), 0, 0, 1, "available", "pending",
         lat + random.uniform(-0.004, 0.004), lng + random.uniform(-0.004, 0.004), now_iso()),
    )
    db.commit()
    login_session(uid)
    return jsonify({"user": user_json(current_user())}), 201


@app.post("/api/auth/login")
def api_login():
    data = body()
    username = text(data, "username", max_len=30)
    password = text(data, "password", max_len=100)
    row = get_db().execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
    if not row or not check_password_hash(row["password_hash"], password):
        raise ApiError("Invalid username or password", 401)
    login_session(row["id"])
    return jsonify({"user": user_json(row)})


@app.post("/api/auth/logout")
def api_logout():
    session.clear()
    return jsonify({"ok": True})


# --------------------------------------------------------------------------
# Resident: bookings, rating, payment, SOS
# --------------------------------------------------------------------------
@app.post("/api/requests")
@require("resident")
def api_create_request():
    data = body()
    u = g.user
    service = service_map().get(text(data, "serviceId", max_len=40))
    if not service:
        raise ApiError("Unknown service")
    urgency = data.get("urgency", "normal")
    if urgency not in URGENCIES:
        raise ApiError("Invalid urgency")
    db = get_db()

    worker_id, base = None, service["basePrice"]
    if data.get("workerId") not in (None, ""):
        w = db.execute(WORKER_SELECT + " WHERE u.id = ? AND w.approval = 'approved'", (data["workerId"],)).fetchone()
        if not w or w["domain"] != service["id"]:
            raise ApiError("Selected professional is not available for this service")
        worker_id, base = w["id"], w["hourly_rate"]

    p = price(base)
    rid = new_request_id()
    db.execute(
        "INSERT INTO requests (id, resident_id, resident_name, contact_number, email, flat_no, address,"
        " service_id, service_name, problem_title, problem_description, preferred_slot, urgency, status,"
        " worker_id, created_at, base_cost, materials_desc, subsidy, tax, total, payment_status)"
        " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?,?,?,?,?,?,'pending')",
        (rid, u["id"], u["name"], u["phone"], u["email"], u["flat_no"], u["address"], service["id"],
         service["name"], text(data, "problemTitle", required=False, max_len=120) or service["name"],
         text(data, "problemDescription", max_len=1000),
         text(data, "preferredSlot", required=False, max_len=80) or "Immediate",
         urgency, worker_id, now_iso(), p["base"], "Inspection & Labor", p["subsidy"], p["tax"], p["total"]),
    )
    db.commit()
    return jsonify({"request": request_json(get_request(rid))}), 201


@app.get("/api/requests/mine")
@require("resident")
def api_my_requests():
    rows = get_db().execute(
        REQUEST_SELECT + " WHERE r.resident_id = ? ORDER BY r.created_at DESC", (g.user["id"],)
    ).fetchall()
    return jsonify([request_json(r) for r in rows])


def own_request(req_id):
    r = get_request(req_id)
    if r["resident_id"] != g.user["id"]:
        raise ApiError("This is not your request", 403)
    return r


@app.post("/api/requests/<req_id>/rate")
@require("resident")
def api_rate(req_id):
    r = own_request(req_id)
    data = body()
    if r["status"] != "completed":
        raise ApiError("You can rate only after the work is completed")
    if r["rating"]:
        raise ApiError("Already rated", 409)
    rating = integer(data, "rating", 1, 5)
    tags = [t[:30] for t in data.get("tags", []) if isinstance(t, str)][:6]
    db = get_db()
    db.execute("UPDATE requests SET rating=?, feedback=?, tags=? WHERE id=?",
               (rating, text(data, "feedback", required=False, max_len=500), json.dumps(tags), req_id))
    if r["worker_id"]:  # update the worker's running average
        w = db.execute("SELECT rating, reviews_count FROM workers WHERE user_id = ?", (r["worker_id"],)).fetchone()
        n = w["reviews_count"]
        db.execute("UPDATE workers SET rating=?, reviews_count=? WHERE user_id=?",
                   (round(((w["rating"] or 0) * n + rating) / (n + 1), 2), n + 1, r["worker_id"]))
    db.commit()
    return jsonify({"request": request_json(get_request(req_id))})


@app.post("/api/requests/<req_id>/pay")
@require("resident")
def api_pay(req_id):
    r = own_request(req_id)
    method = body().get("method")
    if method not in PAY_METHODS:
        raise ApiError("Invalid payment method")
    if r["status"] != "completed":
        raise ApiError("Payment opens after the work is completed")
    if r["payment_status"] == "paid":
        raise ApiError("Already paid", 409)
    # NOTE: no real payment gateway here. Integrate Razorpay/Stripe and confirm
    # the payment server-side before marking it as paid.
    txn = f"TXN-{random.randint(10000000, 99999999)}"
    db = get_db()
    db.execute("UPDATE requests SET payment_status='paid', payment_method=?, transaction_id=? WHERE id=?",
               (PAY_METHODS[method], txn, req_id))
    db.commit()
    return jsonify({"request": request_json(get_request(req_id))})


@app.post("/api/sos")
@require("resident")
def api_sos():
    db = get_db()
    rows = db.execute(
        WORKER_SELECT + " WHERE w.approval='approved' AND w.is_online=1 AND w.availability='available'"
    ).fetchall()
    if not rows:
        raise ApiError("No professional is online right now. Please call the gate hotline.", 503)
    nearest = min((worker_json(r) for r in rows), key=lambda w: w["distanceKm"])
    service = service_map()[nearest["domain"]]
    u = g.user
    p = {"base": 299, "tax": 35, "subsidy": -100, "total": 234}
    rid = new_request_id("SOS")
    db.execute(
        "INSERT INTO requests (id, resident_id, resident_name, contact_number, email, flat_no, address,"
        " service_id, service_name, problem_title, problem_description, preferred_slot, urgency, status,"
        " worker_id, created_at, base_cost, materials_desc, subsidy, tax, total, payment_status)"
        " VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'emergency','accepted',?,?,?,?,?,?,?,'pending')",
        (rid, u["id"], u["name"], u["phone"], u["email"], u["flat_no"], u["address"], service["id"],
         f"EMERGENCY: {service['shortName']}", "EMERGENCY SOS: Rapid Assistance Required",
         "High-priority resident SOS triggered via Emergency Radar.", "IMMEDIATE SOS DISPATCH",
         nearest["id"], now_iso(), p["base"], "Emergency Rapid Dispatch", p["subsidy"], p["tax"], p["total"]),
    )
    db.commit()
    return jsonify({"request": request_json(get_request(rid)), "worker": nearest}), 201


# --------------------------------------------------------------------------
# Worker
# --------------------------------------------------------------------------
def approved_worker():
    row = get_db().execute(WORKER_SELECT + " WHERE u.id = ?", (g.user["id"],)).fetchone()
    if not row:
        raise ApiError("Worker profile missing", 404)
    if row["approval"] != "approved":
        raise ApiError("Your application is awaiting approval from the society admin", 403)
    return row


@app.get("/api/worker/jobs")
@require("worker")
def api_worker_jobs():
    me = g.user["id"]
    row = get_db().execute("SELECT domain, approval FROM workers WHERE user_id = ?", (me,)).fetchone()
    if row["approval"] != "approved":
        return jsonify([])
    rows = get_db().execute(
        REQUEST_SELECT + " WHERE r.worker_id = ? OR (r.worker_id IS NULL AND r.status = 'pending'"
        " AND r.service_id = ? AND (',' || r.rejected_by || ',') NOT LIKE ?) ORDER BY r.created_at DESC",
        (me, row["domain"], f"%,{me},%"),
    ).fetchall()
    return jsonify([request_json(r) for r in rows])


def job_for_worker(req_id, allowed_status):
    approved_worker()
    r = get_request(req_id)
    me = g.user["id"]
    if r["worker_id"] not in (None, me):
        raise ApiError("This job belongs to another professional", 403)
    if r["status"] not in allowed_status:
        raise ApiError(f"This request is already {r['status'].replace('_', ' ')}", 409)
    return r


@app.post("/api/worker/jobs/<req_id>/accept")
@require("worker")
def api_job_accept(req_id):
    r = job_for_worker(req_id, ("pending",))
    w = approved_worker()
    if r["service_id"] != w["domain"] and r["worker_id"] is None:
        raise ApiError("This job is outside your service category", 403)
    db = get_db()
    db.execute("UPDATE requests SET status='accepted', worker_id=? WHERE id=?", (g.user["id"], req_id))
    db.commit()
    return jsonify({"request": request_json(get_request(req_id))})


@app.post("/api/worker/jobs/<req_id>/reject")
@require("worker")
def api_job_reject(req_id):
    r = job_for_worker(req_id, ("pending",))
    me = g.user["id"]
    rejected = ",".join(filter(None, [r["rejected_by"], str(me)]))
    db = get_db()
    # Released back to the pool so other workers in the same category can take it.
    db.execute("UPDATE requests SET worker_id=NULL, rejected_by=? WHERE id=?", (rejected, req_id))
    db.commit()
    return jsonify({"ok": True})


@app.post("/api/worker/jobs/<req_id>/start")
@require("worker")
def api_job_start(req_id):
    r = job_for_worker(req_id, ("accepted",))
    if r["worker_id"] != g.user["id"]:
        raise ApiError("This job belongs to another professional", 403)
    db = get_db()
    db.execute("UPDATE requests SET status='in_progress' WHERE id=?", (req_id,))
    db.commit()
    return jsonify({"request": request_json(get_request(req_id))})


@app.post("/api/worker/jobs/<req_id>/complete")
@require("worker")
def api_job_complete(req_id):
    r = job_for_worker(req_id, ("in_progress",))
    if r["worker_id"] != g.user["id"]:
        raise ApiError("This job belongs to another professional", 403)
    data = body()
    labor = integer(data, "labor", 0, 50000)
    parts = integer(data, "parts", 0, 50000, default=0)
    tax = round((labor + parts) * TAX_RATE)
    total = max(50, labor + parts + SUBSIDY + tax)
    db = get_db()
    db.execute(
        "UPDATE requests SET status='completed', completed_at=?, base_cost=?, materials_cost=?, materials_desc=?,"
        " subsidy=?, tax=?, total=?, payment_status='pending' WHERE id=?",
        (now_iso(), labor, parts, text(data, "partsDesc", required=False, max_len=200) or "Spare parts",
         SUBSIDY, tax, total, req_id),
    )
    db.commit()
    return jsonify({"request": request_json(get_request(req_id))})


@app.post("/api/worker/online")
@require("worker")
def api_worker_online():
    approved_worker()
    online = 1 if body().get("isOnline") else 0
    db = get_db()
    db.execute("UPDATE workers SET is_online=? WHERE user_id=?", (online, g.user["id"]))
    db.commit()
    return jsonify({"user": user_json(current_user())})


@app.put("/api/worker/profile")
@require("worker")
def api_worker_profile():
    data = body()
    db = get_db()
    db.execute("UPDATE users SET name=? WHERE id=?", (text(data, "name", max_len=80), g.user["id"]))
    db.execute("UPDATE workers SET experience=?, hourly_rate=?, bio=? WHERE user_id=?",
               (integer(data, "experience", 0, 50), integer(data, "hourlyRate", 50, 5000),
                text(data, "bio", required=False, max_len=400), g.user["id"]))
    db.commit()
    return jsonify({"user": user_json(current_user())})


# --------------------------------------------------------------------------
# Admin (society president)
# --------------------------------------------------------------------------
@app.get("/api/admin/overview")
@require("admin")
def api_admin_overview():
    db = get_db()
    reqs = [request_json(r) for r in db.execute(REQUEST_SELECT + " ORDER BY r.created_at DESC").fetchall()]
    workers = [worker_json(r, include_private=True) for r in db.execute(WORKER_SELECT + " ORDER BY w.created_at DESC").fetchall()]
    rated = [r["rating"] for r in reqs if r["rating"]]
    stats = {
        "total": len(reqs),
        "active": sum(r["status"] in ("pending", "accepted", "in_progress") for r in reqs),
        "completed": sum(r["status"] == "completed" for r in reqs),
        "emergency": sum(r["urgency"] == "emergency" for r in reqs),
        "avgRating": round(sum(rated) / len(rated), 1) if rated else None,
    }
    society = json.loads(db.execute("SELECT data FROM society WHERE id = 1").fetchone()["data"])
    return jsonify({"stats": stats, "requests": reqs, "workers": workers, "society": society})


@app.post("/api/admin/workers/<int:worker_id>/approval")
@require("admin")
def api_admin_approval(worker_id):
    action = body().get("action")
    if action not in ("approve", "reject"):
        raise ApiError("Action must be 'approve' or 'reject'")
    db = get_db()
    cur = db.execute("UPDATE workers SET approval=? WHERE user_id=?",
                     ("approved" if action == "approve" else "rejected", worker_id))
    if cur.rowcount == 0:
        raise ApiError("Worker not found", 404)
    db.commit()
    return jsonify({"ok": True})


init_db()

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    print(f"\n  Server running. Open  http://127.0.0.1:{port}  in your browser.\n")
    app.run(debug=os.environ.get("FLASK_DEBUG") == "1", host="127.0.0.1", port=port)
