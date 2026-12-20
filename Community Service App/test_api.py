import os
import tempfile
import unittest

_tmp = tempfile.mkdtemp()
os.environ["DB_PATH"] = os.path.join(_tmp, "test.db")
os.environ["SECRET_KEY"] = "test"

import app as appmod  # noqa: E402


def client():
    return appmod.app.test_client()


def login(c, username, password):
    return c.post("/api/auth/login", json={"username": username, "password": password})


class ApiTests(unittest.TestCase):
    def test_services_and_workers_public(self):
        c = client()
        self.assertEqual(len(c.get("/api/services").json), 6)
        ws = c.get("/api/workers?domain=plumbing").json
        self.assertEqual(len(ws), 2)
        self.assertNotIn("phone", ws[0])  # hidden from guests

    def test_login_rules(self):
        c = client()
        self.assertEqual(login(c, "pooja_a302", "wrong").status_code, 401)
        r = login(c, "pooja_a302", "password123")
        self.assertEqual(r.json["user"]["role"], "resident")
        self.assertEqual(c.get("/api/me").json["user"]["flatNo"], "Tower A - 302")

    def test_full_booking_lifecycle(self):
        res, wk = client(), client()
        login(res, "pooja_a302", "password123")
        workers = res.get("/api/workers?domain=plumbing").json
        wid = workers[0]["id"]
        r = res.post("/api/requests", json={
            "serviceId": "plumbing", "problemTitle": "Leaky tap",
            "problemDescription": "Tap drips", "urgency": "urgent", "workerId": wid})
        self.assertEqual(r.status_code, 201)
        rid = r.json["request"]["id"]

        # wrong worker cannot touch it
        other = client()
        login(other, "plumb_2" if workers[0]["name"] == "Ramesh Sharma" else "plumb_1", "worker123")
        self.assertEqual(other.post(f"/api/worker/jobs/{rid}/accept").status_code, 403)

        owner_user = "plumb_1" if workers[0]["name"] == "Ramesh Sharma" else "plumb_2"
        login(wk, owner_user, "worker123")
        self.assertIn(rid, [j["id"] for j in wk.get("/api/worker/jobs").json])
        self.assertEqual(wk.post(f"/api/worker/jobs/{rid}/complete", json={"labor": 100}).status_code, 409)
        self.assertEqual(wk.post(f"/api/worker/jobs/{rid}/accept").status_code, 200)
        self.assertEqual(wk.post(f"/api/worker/jobs/{rid}/start").status_code, 200)
        done = wk.post(f"/api/worker/jobs/{rid}/complete", json={"labor": 300, "parts": 100, "partsDesc": "washer"})
        self.assertEqual(done.json["request"]["invoice"]["total"], 400 - 50 + 48)

        # resident pays before rating is fine; rating updates the worker average
        self.assertEqual(res.post(f"/api/requests/{rid}/rate", json={"rating": 5}).status_code, 200)
        self.assertEqual(res.post(f"/api/requests/{rid}/rate", json={"rating": 1}).status_code, 409)
        paid = res.post(f"/api/requests/{rid}/pay", json={"method": "upi"})
        self.assertEqual(paid.json["request"]["invoice"]["paymentStatus"], "paid")
        self.assertEqual(res.post(f"/api/requests/{rid}/pay", json={"method": "upi"}).status_code, 409)

        # another resident cannot rate/pay it
        neeraj = client()
        login(neeraj, "neeraj_c504", "password123")
        self.assertEqual(neeraj.post(f"/api/requests/{rid}/pay", json={"method": "upi"}).status_code, 403)

    def test_reject_releases_job_to_other_workers(self):
        res, w1, w2 = client(), client(), client()
        login(res, "pooja_a302", "password123")
        ws = res.get("/api/workers?domain=electrician").json
        by_name = {w["name"]: w["id"] for w in ws}
        rid = res.post("/api/requests", json={
            "serviceId": "electrician", "problemDescription": "Fan stuck",
            "workerId": by_name["Karthik Subramanian"]}).json["request"]["id"]
        login(w1, "elec_1", "worker123")
        login(w2, "elec_2", "worker123")
        self.assertNotIn(rid, [j["id"] for j in w2.get("/api/worker/jobs").json])
        w1.post(f"/api/worker/jobs/{rid}/reject")
        self.assertNotIn(rid, [j["id"] for j in w1.get("/api/worker/jobs").json])
        self.assertIn(rid, [j["id"] for j in w2.get("/api/worker/jobs").json])
        self.assertEqual(w2.post(f"/api/worker/jobs/{rid}/accept").status_code, 200)

    def test_resident_signup_requires_otp(self):
        c = client()
        payload = {"username": "new_user", "password": "secret1", "name": "New Person",
                   "phone": "+91 90000 11111", "flatNo": "Tower D - 12"}
        self.assertEqual(c.post("/api/auth/register", json=payload).status_code, 403)
        otp = c.post("/api/auth/otp", json={"phone": payload["phone"]}).json["demoOtp"]
        self.assertEqual(c.post("/api/auth/verify-otp", json={"phone": payload["phone"], "otp": "000000"}).status_code, 400)
        self.assertEqual(c.post("/api/auth/verify-otp", json={"phone": payload["phone"], "otp": otp}).status_code, 200)
        self.assertEqual(c.post("/api/auth/register", json=payload).status_code, 201)
        self.assertEqual(c.post("/api/auth/register", json=payload).status_code, 403)  # OTP is single-use
        other = client()
        otp = other.post("/api/auth/otp", json={"phone": payload["phone"]}).json["demoOtp"]
        other.post("/api/auth/verify-otp", json={"phone": payload["phone"], "otp": otp})
        self.assertEqual(other.post("/api/auth/register", json=payload).status_code, 409)  # duplicate username

    def test_worker_application_needs_admin_approval(self):
        c, admin = client(), client()
        r = c.post("/api/auth/worker-apply", json={
            "username": "newplumber", "password": "secret1", "name": "Suresh K", "phone": "9000011111",
            "domain": "plumbing", "experience": 3, "hourlyRate": 180, "bio": "Pipes", "certifications": "ITI"})
        self.assertEqual(r.status_code, 201)
        self.assertEqual(r.json["user"]["worker"]["approval"], "pending")
        names = [w["name"] for w in c.get("/api/workers?domain=plumbing").json]
        self.assertNotIn("Suresh K", names)                       # not listed yet
        self.assertEqual(c.get("/api/worker/jobs").json, [])       # no jobs yet
        self.assertEqual(c.post("/api/worker/online", json={"isOnline": True}).status_code, 403)
        self.assertEqual(c.get("/api/admin/overview").status_code, 403)

        login(admin, "president", "admin123")
        pending = [w for w in admin.get("/api/admin/overview").json["workers"] if w["approval"] == "pending"]
        self.assertEqual(len(pending), 1)
        self.assertEqual(admin.post(f"/api/admin/workers/{pending[0]['id']}/approval", json={"action": "approve"}).status_code, 200)
        names = [w["name"] for w in c.get("/api/workers?domain=plumbing").json]
        self.assertIn("Suresh K", names)

    def test_access_control(self):
        c = client()
        self.assertEqual(c.post("/api/requests", json={}).status_code, 401)
        res = client()
        login(res, "pooja_a302", "password123")
        self.assertEqual(res.get("/api/admin/overview").status_code, 403)
        self.assertEqual(res.get("/api/worker/jobs").status_code, 403)

    def test_sos_dispatches_nearest(self):
        res = client()
        login(res, "pooja_a302", "password123")
        r = res.post("/api/sos")
        self.assertEqual(r.status_code, 201)
        self.assertEqual(r.json["worker"]["name"], "Apollo Community Meds (Rajan)")  # 0.15 km away
        self.assertEqual(r.json["request"]["urgency"], "emergency")

    def test_admin_overview(self):
        a = client()
        login(a, "president", "admin123")
        data = a.get("/api/admin/overview").json
        self.assertEqual(data["stats"]["total"], 4)
        self.assertEqual(data["stats"]["avgRating"], 5.0)


if __name__ == "__main__":
    unittest.main()
