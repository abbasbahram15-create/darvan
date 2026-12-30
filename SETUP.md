# Darvan Label Scanner — Setup Guide

Everything runs on **free plans**. Setup takes about 30 minutes, done once.

| Part | Service (free) | What it does |
|---|---|---|
| Database, logins, photo storage | **Supabase** | Stores scans + photos privately |
| Label reading (AI) | **Google Gemini** (AI Studio) | Reads serial, model, etc. from the photo |
| Website hosting | **Netlify** | Gives you a link like `darvan-scan.netlify.app` |

```
Darvan/
├── SETUP.md                          ← this guide
├── supabase/
│   ├── 001 … 005 *.sql               ← database (paste each into SQL Editor, in order)
│   └── functions/
│       ├── scan-label/index.ts       ← reads labels with AI + saves the scan
│       └── admin-users/index.ts      ← admin adds / disables users
└── web/                              ← the website (upload this folder to Netlify)
    ├── index.html · app.js · styles.css
    └── config.js                     ← paste your Supabase URL + key here
```

**Try it first without any setup:** open `web/index.html?demo=admin` or `?demo=worker`
(needs a local web server, or upload `web/` to Netlify and add `?demo=admin` to the link).

---

## Step 1 — Create the Supabase project

1. Go to <https://supabase.com> → **Start your project** → sign in with your Google account.
2. **New project** → Name: `darvan-scanner` → set a strong database password (save it somewhere)
   → Region: **Central EU (Frankfurt)** (closest to Erbil) → **Create**. Wait ~2 minutes.

## Step 2 — Create the database

1. Left menu → **SQL Editor** → **New query**.
2. Open `supabase/001_setup.sql`, copy **everything**, paste, click **Run**.
3. You should see "Success. No rows returned".
4. **New query** again → paste all of `supabase/002_attendance.sql` → **Run** (check in / check out).
5. **New query** again → paste all of `supabase/003_permissions.sql` → **Run** (gives the app access to its tables —
   without it you get *"permission denied for table profiles"*).
6. **New query** again → paste all of `supabase/004_worker_notes.sql` → **Run** (workers save their day notes during the shift).
7. **New query** again → paste all of `supabase/005_manual_entry.sql` → **Run** (workers check every scan before it saves,
   and can type an entry in when there is no label photo).

## Step 3 — Turn OFF public sign-up (important for security)

Left menu → **Authentication** → **Sign In / Providers** (or **Providers → Email**):
- Turn **OFF** "Allow new users to sign up".
- Turn **OFF** "Confirm email".

Only the admin will create accounts, from inside the app.

## Step 4 — Get a free Google Gemini key

1. Go to <https://aistudio.google.com/apikey> → sign in with Google → **Create API key**.
2. Copy the key (starts with `AIza…`). Keep it private.

> Note: on Google's free tier, Google may use submitted photos to improve its models.
> If the labels are confidential, enable billing on that Google project later (a few $ / month at your volume) — no code change needed.

## Step 5 — Add the two server functions

In Supabase, left menu → **Edge Functions**:

1. **Deploy a new function → Via Editor**.
   - Name: `scan-label` (exactly)
   - Delete the sample code, paste all of `supabase/functions/scan-label/index.ts` → **Deploy**.
2. Repeat for the second one:
   - Name: `admin-users` (exactly)
   - Paste `supabase/functions/admin-users/index.ts` → **Deploy**.
3. **Edge Functions → Secrets** (or *Manage secrets*) → **Add new secret**:
   - Name `GEMINI_API_KEY` → value: your key from Step 4 → **Save**.

> If scans later fail with **"Invalid JWT"**, open each function → **Settings** → turn off
> "Enforce JWT verification" and save. Both functions check the login themselves, so this is safe.

## Step 6 — Create the admin account

1. **Authentication → Users → Add user → Create new user**
   - Email: `admin@darvan.local`  (the part before @ is the username)
   - Password: choose a strong one
   - Tick **Auto Confirm User** → **Create user**.
2. **SQL Editor → New query**, paste and **Run**:
   ```sql
   update public.profiles set role = 'admin', full_name = 'Admin' where username = 'admin';
   ```

## Step 7 — Connect the website to Supabase

1. In Supabase you need two values:
   - **Project URL** = `https://<project-id>.supabase.co`. The project id is the code in your browser's address bar
     after `/project/` (e.g. `…/project/hawndrdebysztgjcvbky/…` → `https://hawndrdebysztgjcvbky.supabase.co`).
     It is also shown under **Settings → Data API**, or by clicking the green **Connect** button.
   - **Publishable key**: **Settings → API Keys** → *Publishable key* → click the copy icon (starts with `sb_publishable_`).
     ⚠ Never use the **Secret key** (`sb_secret_…`) in the website.
2. Open `web/config.js` in Notepad and replace `https://YOUR-PROJECT.supabase.co` and `YOUR-ANON-KEY`. Save.

> These two values are designed to be public. Never put the `service_role` / secret key in this file.

## Step 8 — Put the website online (Netlify, free)

1. Go to <https://app.netlify.com/drop> → sign up with Google.
2. Drag the whole **`web`** folder onto the page. You get a link within seconds.
3. **Site configuration → Change site name** → e.g. `darvan-scan` → link becomes `https://darvan-scan.netlify.app`.
4. To update later: Netlify → your site → **Deploys** → drag the `web` folder again.

## Step 9 — Add the workers

1. Open your link, log in as `admin`.
2. **Users** tab → add each worker (username, full name, password, role Worker).
3. Give each worker their username + password and the link.
   On the phone: open the link → **Add to Home Screen** so it works like an app.

---

## Install as a phone app

Everyone who opens the site sees an **"Add Darvan Scan to your home screen"** banner until they install it
(× hides it for one day). After installing, the app opens full-screen from its own teal-and-gold icon.
- **Android (Chrome):** tap **Install app** in the banner (or browser menu ⋮ → *Install app*).
- **iPhone (Safari):** tap **Share** ⬆ → **Add to Home Screen** → **Add**. (Must be Safari, not Chrome, on iPhone.)
- **Computer (Chrome / Edge):** the install icon in the address bar, or menu → *Install Darvan Label Scanner*.

## Daily use

**Workers:** tap **Check in** when they arrive (scanning is locked until they do) → **Scan a label** →
take photo → **Use this photo** → the AI fills in the fields → **they compare every field with the label**,
fix anything wrong (changed fields turn gold and show what the AI read) → **Check & save** → a last
"Check everything before saving" screen → **Yes, save**. After that it is locked — only the admin can change it.
**Retake photo** / **Discard this scan** throw the photo away. A scan that was left half-checked (phone locked)
shows up as "1 scan is not saved yet" next time, and they can't check out until it is saved or discarded.
**No label photo?** → **Type it in**: choose why (no label, damaged/unreadable, can't reach it, camera problem, other),
type the details, optionally **Add a photo** of the equipment (the AI does not read it) → **Check & save** → **Yes, save**.
After check-in a **Today's notes** box opens: they write what they do during the day; it saves by itself and
stays editable until check-out (then it is locked). **Check out** needs at least a sentence of notes.
Under **My check-ins** each worker sees their own days per month (in, out, hours, Late / Leave / Overtime, notes)
and can download it as **Excel**.
Before check-out time the button says **Leave early** and they must pick a leave type and write a reason.
They see only their own counts (today / this month / all time — saved scans only). They cannot view or edit any saved scan.
If the serial was already scanned **the same day**, they get a warning and the row is flagged red for the admin.

**Admin — Scans tab:**
- Click any column title to filter / sort it like Excel. *Search all columns* searches everything.
- The **Entry** column says how each row was made: **Photo**, **Photo + Worker fixed N** (the worker corrected
  the AI), **⌨ Typed in** (no label photo, with the reason) or red **Not checked yet** (the AI read it but the worker
  never confirmed it). Filter that column to see e.g. only typed-in entries.
- Rows are read-only. Click a row or **Review** → a window opens with the **big photo on the left**
  (rotate, zoom, drag) and the fields on the right, showing what the AI read and what the worker changed it to.
  **Save changes** asks you to confirm (old → new). Every correction is recorded in the `scan_edits` table.
- **Export Excel** downloads exactly what you see in the table, with the photos inside the cells.

**Admin — Check in / out tab:**
- **Work hours** button: set the check-in window (default 08:30–09:30), check-out window (16:00–17:00)
  and work days (default Sat–Thu). Before check-in opens the button is locked; after it closes they can
  still check in but it's marked **Late**; leaving before check-out opens is **Leave** (type + reason);
  staying after check-out closes is **Overtime**. All times use the server clock — changing the phone's clock does nothing.
- Each row: check-in, check-out, status (On time / Late / Leave / Overtime / **Missed check-out** / Absent),
  time worked, scans. **Edit** fixes a record (e.g. enter the real check-out time + a note); **Add** creates one for an absent day.
- Tick *Show absent days* to list workers who did not check in on a work day. **Export Excel** for payroll / HR.

**Day / Night:** the button in the top bar (and on the login page) switches the theme; each phone remembers its choice.

**Times** are Erbil local time (UTC+3).

## Free plan limits (plenty for 10 photos/day)

- Supabase storage 1 GB ≈ 3,000+ photos (~300 KB each) → roughly 10 months at 10 photos/day.
- Supabase pauses a free project after 7 days with **no activity at all** — daily use keeps it awake.
- Gemini free tier: far more requests per day than you need.

## Updating an existing site (do it in this order)

1. **SQL first:** SQL Editor → run any new `supabase/00X_….sql` file you haven't run yet.
2. **Then the server function:** Edge Functions → `scan-label` → **Code** → replace everything with the new
   `supabase/functions/scan-label/index.ts` → **Deploy**. (Keep "Verify JWT" off.)
3. **Then the website:** Netlify → your site → **Deploys** → drag the `web` folder → **Publish**.

## Changing things later

- **Duplicate rule across all days** instead of same day: in `001_setup.sql`, the line marked
  `-- <-- SAME DAY` — remove it and re-run that function in the SQL Editor.
- **Add a new column:** add it to the `scans` table, to `FIELDS` in `web/app.js`, and (if the AI should read it)
  to `FIELDS` + the prompt in `scan-label/index.ts`.
- **Own domain** (e.g. `scan.darvan.com`): Netlify → Domain management → Add domain.
