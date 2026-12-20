# Emerald Community Services

Book household workers (plumber, electrician, cleaner...) and let professionals
apply for work. Flask + SQLite backend, plain HTML/CSS/JS frontend.

## Run (easiest)

* **Windows:** double-click `run.bat`
* **Mac/Linux:** `./run.sh`

Then open **http://127.0.0.1:5000** in your browser. Keep the black terminal window open: it IS the server.

## Run (manual)

    pip install -r requirements.txt
    python app.py            # http://127.0.0.1:5000
    python -m unittest test_api -v      # run the backend tests

The database (`app.db`) is created and filled with demo data on first run.
Delete `app.db` to reset everything.

## Demo accounts

| Role     | Username                              | Password     |
|----------|---------------------------------------|--------------|
| Resident | `pooja_a302`, `neeraj_c504`           | `password123`|
| Worker   | `plumb_1`, `plumb_2`, `elec_1`, ...   | `worker123`  |
| Admin    | `president`                           | `admin123`   |

Worker usernames are the seed worker ids without `w_` (see `seed_data.json`).

## How it works

* **Resident**: register with phone OTP -> pick a service -> choose a professional -> track, rate, pay.
* **Worker**: "Apply for Work" -> status *pending* -> admin approves -> worker appears to
  residents and can accept / start / bill jobs. A rejected job returns to other workers in the same category.
* **Admin**: approves or rejects applications, sees every request, payments and ratings.
* **SOS**: dispatches the nearest online, available professional.

## Project layout

    app.py            API + database + business rules
    seed_data.json    demo services, workers, residents, requests
    static/           index.html, style.css, script.js (calls /api/...)
    test_api.py       automated backend tests

## Before using this for real

* **OTP**: `DEMO_OTP=1` (default) returns the OTP in the API response so you can demo without SMS.
  Set `DEMO_OTP=0` and send the code with an SMS provider in `api_send_otp`.
* **Payments** are simulated. Integrate Razorpay/Stripe and confirm payment server-side in `api_pay`.
* Change the admin password, serve over HTTPS, run with gunicorn/waitress instead of `python app.py`,
  and set `SECRET_KEY` as an environment variable.
* Not yet implemented: password reset, photo upload for worker applications, push/SMS notifications.

## Troubleshooting: "I can't login or register"

The Python server must be running. The page alone (double-clicking `index.html`, or
VS Code Live Server by itself) cannot log anyone in.

1. Start the server (`run.bat` / `python app.py`) and leave it running.
2. Open http://127.0.0.1:5000. This is the recommended way.
3. Using VS Code Live Server instead? Open the project folder in VS Code, start Live Server,
   and keep the Python server running too. The page finds the API on port 5000 automatically.
   (`.vscode/settings.json` stops Live Server from reloading the page every time the database changes.)
4. Changed the port (`PORT=5001 python app.py`)? Open the page once with `?api=http://127.0.0.1:5001` at the end of the URL.
5. `ModuleNotFoundError: flask` means you need `pip install -r requirements.txt`.
6. Port 5000 busy (common on Mac)? Run with `PORT=5001 python3 app.py` and use step 4.
