# Household Services — Community Gig Platform

A community gig service web application where users can **book local workers** for household services and **apply to become workers** themselves.

## Features

- **Book Workers:** Browse and request local household service providers.
- **Worker Applications:** Users can apply to join the platform and offer their services.
- **Seed Data Included:** Comes with sample data in `seed_data.json` for quick local setup and testing.
- **Automated API Tests:** Includes `test_api.py` for verifying backend endpoints.
- **Static Frontend:** Clean web interface built with HTML, CSS, and JavaScript under `static/`.

## Project Structure

```text
household-services/
├── app.py               # Backend application server
├── requirements.txt     # Python dependencies
├── seed_data.json       # Sample data for local setup
├── test_api.py          # API test suite
├── run.sh               # Startup script (macOS / Linux)
├── run.bat              # Startup script (Windows)
├── .gitignore           # Ignored files for Git
└── static/
    ├── index.html       # Main web interface
    ├── style.css        # Styling
    └── script.js        # Frontend logic
