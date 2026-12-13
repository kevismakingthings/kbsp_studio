# KBSP Studio

The desktop app for running kev_bot’s shots! photography. It runs on macOS and Ubuntu and is built with Tauri 2.

What it does:

- **Pipeline.** Each inquiry goes through these stages: inquiry → quoted → contract sent → booked → shot → editing → delivered → review asked → closed. Most moves happen on their own: sending a contract, recording the retainer, the shoot date passing, importing the photos, marking the gallery delivered.
- **Clients.** Contact details, every job, and a timeline of what was said and done.
- **Contracts.**
  - The KBSP contract layout, with templates for proposal, headshot, pet, wedding, engagement, family, graduation and event shoots.
  - A live preview that matches the PDF exactly.
  - Your signature is stamped on the photographer line.
  - Contracts can be sent for e-signature through Documenso (self-hosted for free) or DocuSeal.
- **Payments.** A retainer and balance schedule comes from each contract. Receipts are PDFs. You can export CSVs for bookkeeping.
- **Calendar.**
  - Shoots, consults, gallery due dates and golden hour.
  - Drag a shoot to reschedule it.
  - Two-way sync with a “KBSP Shoots” Google Calendar.
  - Desktop reminders before each shoot.
- **Messages.** Your Instagram DMs in the app: unread counts, a desktop notification for each new message, and replies (with your saved replies). A chat can become a new inquiry in one click, and messages from clients show up next to their jobs.
- **Socials.**
  - Instagram followers, reach and post stats, and Google rating and reviews.
  - A posting plan that respects each client’s posting permission (proposals wait until the engagement is announced).
- **Photos.** Every booked shoot gets a numbered folder in your Syncthing clients folder, with RAWS, EDITS and DELIVER inside. A memory card imports in one step: photos are sorted by shoot (personal photos stay on the card or go to your personal folder), verified and backed up, and you're told when the card is safe to format.
- **To-do.** Your to-dos and the app's automatic ones for each job, in one list that syncs both ways with a Home Assistant to-do list (including one backed by Vikunja).

This guide is also in the app, under **Help & setup**.

## Install

Download the installer for your computer from the [latest release](https://github.com/kevismakingthings/kbsp_studio/releases/latest):

| Computer | File |
|---|---|
| Mac with Apple Silicon (M1 or later) | `KBSP.Studio_1.2.0_aarch64.dmg` |
| Mac with Intel | `KBSP.Studio_1.2.0_x64.dmg` |
| Ubuntu | `KBSP.Studio_1.2.0_amd64.AppImage` (recommended, updates itself fully) or `KBSP.Studio_1.2.0_amd64.deb` |

**Mac:** open the `.dmg` and drag KBSP Studio into Applications. The app isn't signed with an Apple Developer ID, so macOS blocks it the first time:

1. Open KBSP Studio once. macOS says it can't check the app; click **Done** (or **OK**).
2. Open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to KBSP Studio. Confirm with your password.

If macOS instead says the app "is damaged", run this once in Terminal:

```bash
xattr -dr com.apple.quarantine "/Applications/KBSP Studio.app"
```

**Ubuntu, AppImage:** put the file somewhere permanent (for example a folder called `Applications` in your home folder), then make it runnable: right-click it → **Properties** → turn on **Executable as Program**, or run:

```bash
chmod +x ~/Applications/KBSP*.AppImage
```

**Ubuntu, .deb:**

```bash
sudo apt install ./KBSP.Studio_1.2.0_amd64.deb
```

### Updates

From version 1.2.0 on, the app keeps itself up to date from this GitHub repository:

- It checks for a new version a few seconds after it starts, then every 4 hours while it's open.
- On a Mac and with the AppImage, a new version downloads and installs in the background. A **Restart to update** button then appears at the bottom of the sidebar. Press it, or just open the app next time, to start the new version. Your work is saved first.
- With the `.deb`, installing needs your password, so the app doesn't do it on its own. The sidebar says **Version … is available**; press **Install** in Settings → Updates and enter your password.
- **Settings → Updates** shows your version, what's new in the next one, and a **Check now** button. You can turn off automatic installs there.
- Every update is signed. The app checks the signature against its built-in key and refuses anything that doesn't match.

Versions before 1.2.0 can't update themselves: install 1.2.0 by hand once, and it takes over from there.

## First run: the data folder

The app asks where your studio data should live. Everything goes in that one folder:

```
KBSP Studio/
  studio.db              the database (clients, jobs, contracts, payments, settings)
  studio.lock            which computer has the app open right now
  Clients/<Name>/<date Type>/   contract PDFs, signed copies, receipts
  Backups/               one automatic backup a day, the last 30 kept
```

**Using both the Mac and the Ubuntu computer:** put the folder in Dropbox, Google Drive or Syncthing, and choose the same synced folder on both computers. Then:

- Use one computer at a time, and quit the app before switching so the sync app can upload.
- If you open the app while it's still open on the other computer, it says so. “Open anyway” is safe when the other computer is off or asleep. When the other computer wakes up, it notices and stops saving.
- If your sync app makes a conflict copy of the database, a banner offers to review it under Settings → Data & backups.

**What stays on each computer:** API keys and sign-ins (Google, Instagram, Places, Home Assistant, Documenso, DocuSeal) are kept in the computer's keychain: macOS Keychain, or GNOME Keyring on Ubuntu. They are never in the synced folder, so you connect each service once on each computer.

## Connecting services (Settings → Connections)

Each connection card in the app has a **Setup guide** link that opens the matching section below. Keys and sign-ins are kept in each computer's keychain, so you connect each service once per computer; everything else is shared through the data folder.

### Google Calendar

1. Go to [Google Cloud Console](https://console.cloud.google.com/projectcreate) and create a project (for example “KBSP Studio”).
2. Go to APIs & Services → Library and enable the **Google Calendar API**.
3. Set up the OAuth consent screen (Google Auth Platform):
   - User type: **External**.
   - On the **Branding** page: App name “KBSP Studio”, and your Gmail address as the user support email and the developer contact. Leave **App logo**, the **App domain** links and **Authorized domains** empty, then press **Save**. Uploading a logo makes Google require a verification review before your app can be used; the app works fine without one.
   - Add your Gmail address as a test user.
   - Then **Publish app** (status “In production”). Otherwise Google signs you out every 7 days.
   - Google warns that the app is unverified when you sign in; that is expected for your own app.
4. Under Data access, add the scopes `calendar.app.created` and `calendar.freebusy`. The app can only touch the calendar it creates. For your other calendars it only sees busy/free times, which it uses to warn about conflicts when someone asks about a date.
5. Go to Clients → Create client, and choose application type **Desktop app**.
6. Paste the client ID and client secret into the app and press **Connect**. Sign-in happens in your browser. (Google calls it a secret, but for desktop apps it isn't really one; the app still keeps it in the keychain.)

Shoots, consults and gallery dates then sync both ways with the **KBSP Shoots** calendar: moving a shoot on your phone moves it in the app.

### Instagram (business account)

Your Instagram account must be a Business or Creator account. No Facebook Page is needed.

Meta's setup for new apps is the **Instagram API with Unified login**. (Meta no longer lets new apps use the older “Instagram login” setup.) It needs a free Meta **business portfolio**, and gives you a token that doesn't expire.

1. Log in at [developers.facebook.com](https://developers.facebook.com/apps) with your usual Facebook account. Meta allows one personal account per person, so don't make a second one. The business portfolio and the app don't show on your profile.
2. Go to My Apps → Create app, and pick the use case “Manage messaging & content on Instagram”.
3. On the app's Dashboard, click **Customize the Manage messaging & content on Instagram use case**, then **API setup with Unified login**.
4. If it says a business portfolio is required, click **+ Business portfolio** and create one: your business name, your name and your email. It's free. Then the setup steps appear.
5. Under **Configure your app**, click **Create new configuration**.
   - Open the configuration preview and click **Edit permissions**. Add **instagram_manage_insights**: KBSP Studio needs it for reach, views and post stats. (It also uses instagram_basic, which is always included. You can leave the other permissions as they are.)
   - The preview also shows when the token expires. If it offers a choice, pick **Never**.
   - Click **Use this configuration**.
   - It asks for a **Redirect URL**: enter any https address of yours, such as your website's. KBSP Studio doesn't use it. Then click **Save**.
6. Under **Generate access tokens**, click **Add account** and invite your Instagram account as an **Instagram Tester**. Accept the invite on instagram.com: Settings → Website permissions → Apps and websites → **Tester invites**.
7. Back in the app, click **Generate token** next to your account. Log in, pick your business portfolio and your Instagram account, and approve. Copy the token right away (it starts with `EAA`); Meta shows it only once.
8. In KBSP Studio, go to Settings → Connections → Instagram, paste the token and press **Connect**.

You can skip **Configure webhooks**, **App Review** and publishing the app: KBSP Studio only uses your own account, which works while the app stays in Development mode. (The app checks for new messages itself, so it doesn't need webhooks.) If the token ever stops working (for example if the app is removed from your business portfolio), generate a new one and paste it in the same place. If a token was made without instagram_manage_insights, the app still shows followers and posts, and tells you what to add.

Without a connection, you can still import Meta Business Suite CSV exports, or log follower counts by hand on the Socials page.

#### Instagram messages

The **Messages** page shows your Instagram DMs and lets you reply. It uses the same token as above, so there's no second connection. While the app is open, it checks for new messages every 2 minutes. Each new message gets a desktop notification and a count next to **Messages** in the sidebar.

To turn it on:

1. **Permission.** Your configuration needs **instagram_manage_messages**. Meta includes it in every new configuration, so a token made with the steps above already has it. To check, open your Meta app → Use cases → Customize → **API setup with Unified login**, then look at the configuration's permissions. If you add it there, generate a new token and paste it into Settings → Connections → Instagram.
2. **Allow access to messages.** In the Instagram app on your phone, go to your profile → ☰ → **Settings and activity** → **Messages and story replies** → **Message controls** → **Connected tools**, and turn on **Allow access to messages**. Until it's on, Instagram refuses every messaging request.
3. In KBSP Studio, open **Messages** and press **Check now**.

On the first check, the app imports your recent conversations and marks them as read. After that, only new messages count as unread.

Meta's rules for apps:

- **Replies within 24 hours only.** You can reply from KBSP Studio within 24 hours of the person's last message. Each conversation shows how long is left, and **Today** lists DMs still waiting for a reply. After 24 hours, the reply box turns into a **Reply in Instagram** button. The Instagram app itself has no time limit.
- **The person writes first.** You can't start a new conversation from the app.
- **20 messages at a time.** Instagram returns only the latest 20 messages of each conversation. The app keeps every message it has seen, so its history grows from the day you connect.
- **Requests folder.** Message requests (people you don't follow) that have been quiet for 30 days aren't returned.
- **Read status.** Reading a message in KBSP Studio doesn't mark it as read on Instagram. Replying does.

**Linking chats to clients.** A conversation is linked to a client automatically when the client's Instagram handle matches. You can also pick a client from the menu at the top of the conversation. To add someone new, press **New inquiry**: their @handle and last message are filled in. Replies you send to a linked client go on that client's timeline as an Instagram DM.

**If messages don't appear:**

- Check the message under Settings → Connections → Instagram. It names the permission or setting that's missing.
- Your Meta app stays in Development mode, so Meta may limit which conversations it returns. If you only ever see some of them, Meta probably wants **App Review** for instagram_manage_messages: see [Meta's App Review guide](https://developers.facebook.com/documentation/instagram-platform/app-review). You can reply in the Instagram app in the meantime.

### Google reviews

1. In the same Google Cloud project as Calendar, go to APIs & Services → Library and enable **Places API (New)**. Google asks for a billing account, but a few checks a day stay well inside the free monthly credit.
2. Go to Credentials → Create credentials → **API key**. Restrict the key to Places API (New).
3. Paste the key into the app, then search for your Google Business Profile and pick it. Search for the name exactly as it shows on Google Maps. A business that hides its address and visits clients instead (a “service-area business”, usual for photographers) is found too, and shows “No public address”.
4. If your business still doesn't show up, paste its **Place ID** into the search box instead of the name:
   - Open Google's [Place ID Finder](https://developers.google.com/maps/documentation/places/web-service/place-id), type your business name in the map's search box, and pick it.
   - Copy the Place ID it shows (it starts with `ChIJ`) and press **Find my business**.
   - If the Place ID Finder can't find it either, your profile isn't public on Google Maps yet. Open business.google.com and check that it's verified and not suspended. A new profile can take a few days to appear after verification.

The app shows your rating and newest reviews. It matches reviewers to clients (marking their job as reviewed), and adds your “write a review” link to gallery messages.

### To-do list (Home Assistant)

The **To-do** page has all your to-dos in one list: the ones you add, and the ones the app makes for each job (“Confirm time & spot with Nathan”, “Deliver gallery to Nathan”, “Ask Nathan for a Google review”). Connect Home Assistant to keep that list in sync, both ways, with one of your Home Assistant to-do lists. It works with any kind of list. If the list comes from Vikunja (like **KEV_BOT'S SHOTS!**), your Vikunja tasks are in the same list too.

**Connect it:**

1. In Home Assistant, click your name at the bottom left to open your profile, then the **Security** tab. Under **Long-lived access tokens**, click **Create token**, name it “KBSP Studio”, and copy it. It's only shown once.
2. In the app, go to Settings → Connections → Home Assistant.
3. Enter Home Assistant's address, the one you open it with in a browser: for example `http://homeassistant.local:8123` or `http://192.168.1.20:8123`. If you also want it to sync when you're away from home, use your external address instead (for example your Nabu Casa address, `https://….ui.nabu.casa`).
4. Paste the token and press **Save & test**.
5. Pick the list to sync with, for example **KEV_BOT'S SHOTS!**. The first sync starts right away.

**How the sync works:**

- Every open to-do in the app goes on the list. A job's to-do gets the client's name in brackets in Home Assistant, like “Order prints (Maya Lopez)”, unless it already names them.
- Open items on the list come into the app (items already completed when you connect stay in Home Assistant only). You can attach one to a job on the To-do page.
- The text, done, due date and notes sync both ways. If the same thing was changed on both sides between two syncs, Home Assistant's change wins.
- Due dates: Vikunja lists take a date and a time, so the app sends 9:00 AM. A time you set in Vikunja stays, unless you change the date in the app.
- Deleting a to-do in the app takes it off the list. Deleting one in Home Assistant or Vikunja (or Vikunja hiding a completed task) checks it off in the app: the app never deletes a to-do because of Home Assistant.
- The app's automatic to-dos follow their job. To move one, change the job (shoot date, gallery due date); a different date or wording set in Home Assistant is put back within a minute.
- It syncs every 2 minutes while the app is open, a few seconds after you change a to-do, and when you open the To-do page. Changes made in Vikunja can take a minute or two to show up in Home Assistant, and so in the app.
- The app has to reach Home Assistant: at home, or through your external address. If it can't, the To-do page says so and nothing is lost; it catches up on the next sync.
- The token stays in this computer's keychain, so add it once on each computer. The address and the list are shared.

### Client tracker

Each job can have a private page on your website, `https://kev-bot.me/track/…`, that shows the client where their shoot is at: the date, time, place and package (with a countdown and “add to calendar”), and ten steps from the inquiry to the review, with a button on the current one (sign the contract, pay the deposit, open your gallery…). The page updates on its own as the job moves along, so send the link once.

**Connect it:** go to Settings → Connections → Client tracker, paste the tracker key and press **Save & test**. The key is the write key of the tracker API (a small Cloudflare service at `api.kev-bot.me`; its code is in the kev-bot.me repo, `cloudflare/tracker-api`). It stays in this computer's keychain, so add it once on each computer.

**Use it:** on a job, press **Make a tracker page** in the Client tracker card, then **Copy link** and send it.

- **The step** comes from the job: Inquiry → Quote → Contract (sent, not signed) → Deposit (signed, not paid) → Planning (booked) → Final payment (booked, balance unpaid, and the shoot or the balance's due date within 7 days) → Shoot day (paid in full, within 7 days) → Editing (shot or editing) → Gallery (delivered) → Review (review asked) → All done (reviewed or closed). Pick **Step shown** to set it by hand; set it back to Automatic to follow the job again.
- **Buttons:** the contract's signing link, the gallery link and your Google review link are added on their own. Add the quote, deposit, questionnaire and balance payment links on the card.
- **A note** on the current step is shown to the client under it.
- **Receipts and the signed contract:** once you make the receipt for the deposit or the final payment, that step on the page gets a **view receipt** link; once the contract is signed (online, or a scan you attach), the contract step gets **view signed contract**. The app uploads the files to the tracker service, replaces a receipt you make again, and removes a file once it's no longer wanted (the contract voided, the payment deleted) or the page comes down. If a file can't go up (over 20 MB, say), the card names it and every page still updates. This needs the tracker service updated once (in the kev-bot.me repo's CUSTOMIZING.md: make the `kbsp-tracker-files` bucket, then deploy); until then the pages keep updating without the files, and the card says “Update the tracker service (see the README) to show receipts and signed contracts.”
- Changes go up a few seconds after you make them, and the app checks every 10 minutes while it's open. A lost job's page comes down; **Take page down** removes it for good (a new page gets a new link).
- Anyone with the link can see the page and open its receipts and signed contract, so keep out of it anything you wouldn't email the client. Search engines are told to leave it out.

### E-signature (Documenso)

The app sends each contract to [Documenso](https://github.com/documenso/documenso), an open-source e-signature service. It sends the exact PDF it made, with the client's Signature and Date boxes placed on the signature lines. Documenso emails the client a signing link, or you text it to them yourself. When the client has signed, the app saves the signed PDF (digitally sealed, with a signing-certificate page) and the audit log into the client's folder.

If you have saved your own signature (Settings → Business), it's already on the PDF and only the client signs. If not, Documenso asks you to sign first, then sends it to the client.

The free Community Edition covers everything the app uses, so running it yourself costs nothing. To use documenso.com instead, pick **documenso.com (cloud)** in the app; their free plan allows 5 documents a month.

**Connect it:**

1. Run Documenso on your own server (see [Running Documenso on your Proxmox server](#running-documenso-on-your-proxmox-server) below), or make an account at documenso.com.
2. Clients open the signing link on their phones, so a self-hosted server needs a public https address, like `https://sign.kev-bot.me`.
3. In Documenso, open **Team Settings → API Tokens**, create a token with no expiry, and copy it. It's only shown once.
4. In the app, go to Settings → Connections → E-signature, pick the server, paste the address and token, and press **Save & test**.

#### Running Documenso on your Proxmox server

This sets up Documenso with Docker. It's the same setup this app was tested against: Documenso's own production compose file, Postgres 15, a signing certificate and SMTP email.

**1. Make a small machine.** In Proxmox, create a Debian 12 or Ubuntu 24.04 VM, or an LXC container with **Options → Features → Nesting** turned on (Docker needs it; if containers later won't start, tick **keyctl** too). 2 CPU cores, 2 GB of memory and 20 GB of disk is plenty.

In an LXC container you're logged in as root, and the templates don't include `sudo` or `curl`. Install them first, so the commands below work as written:

```bash
apt update && apt install -y sudo curl ca-certificates openssl
```

Then install Docker:

```bash
curl -fsSL https://get.docker.com | sudo sh
```

**2. Get Documenso's compose file.**

```bash
sudo mkdir -p /opt/documenso && cd /opt/documenso
```

```bash
sudo curl -fsSLO https://raw.githubusercontent.com/documenso/documenso/release/docker/production/compose.yml
```

**3. Make a signing certificate.** Documenso seals every signed PDF with it, so anyone can tell if the file was changed afterwards. Pick a passphrase and use it in the second command:

```bash
sudo openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -keyout /opt/documenso/private.key -out /opt/documenso/certificate.crt -subj "/CN=KBSP Studio signing"
```

```bash
sudo openssl pkcs12 -export -out /opt/documenso/cert.p12 -inkey /opt/documenso/private.key -in /opt/documenso/certificate.crt -passout pass:CHOOSE-A-PASSPHRASE
```

```bash
sudo chown 1001 /opt/documenso/cert.p12 && sudo chmod 400 /opt/documenso/cert.p12
```

This certificate is self-signed, so Adobe Reader says the signer's identity is "unknown". The seal still shows the file hasn't been changed, and the signing-certificate page and audit log record who signed and when. You can buy a document-signing certificate later and swap it in.

**4. Give it a public address.** Clients open the signing link on their phones, wherever they are, so Documenso needs an https address that works from outside your house. These steps use `https://sign.kev-bot.me`.

The simplest way from a home network is a free **Cloudflare Tunnel**. The Documenso machine connects out to Cloudflare, and Cloudflare passes visitors to it. You don't change anything on your router, and your home IP address stays hidden. Cloudflare can only do this for a domain whose DNS it runs. kev-bot.me's DNS is on Netlify right now, so steps 4a–4d move just the DNS to Cloudflare. The domain stays registered at WordPress.com, and your website stays on Netlify.

**4a. Write down your current DNS records.** In Netlify, open **Domains → kev-bot.me** and screenshot or copy every record under **DNS records**. Netlify can't export them, and anything you miss stops working after the move. Look out for:
- Records of type **NETLIFY**: these point a name (like `kev-bot.me` or `www.kev-bot.me`) at a Netlify site. Note which site each one points to and find that site's `….netlify.app` address: open the site in Netlify, and it's shown on the site's overview page.
- **MX** and **TXT** records: email and ownership checks (for example Google's). They're easy to miss, and losing them breaks email.

**4b. Add the domain to Cloudflare.**
1. Make a free account at dash.cloudflare.com and choose **Add a domain**. Enter `kev-bot.me` and pick the **Free** plan.
2. Cloudflare imports the records it can find. Compare them with your list from 4a and fix them:
   - For the website itself, delete whatever Cloudflare imported for `kev-bot.me` (shown as `@`) and `www`. Add a **CNAME** with name `@` and target `apex-loadbalancer.netlify.com`. Add a **CNAME** with name `www` and target `YOUR-SITE.netlify.app`.
   - Give any other NETLIFY record a CNAME to its site's `….netlify.app` address.
   - Add any MX or TXT records that are missing, exactly as they were.
   - Set **Proxy status** to **DNS only** (grey cloud) on every record that points at Netlify. Netlify serves those names itself and doesn't work behind Cloudflare's proxy.
3. Continue. Cloudflare shows two nameservers, like `ada.ns.cloudflare.com` and `bob.ns.cloudflare.com`. Keep that page open.

**4c. Point the domain at Cloudflare.**
1. On WordPress.com, go to **Upgrades → Domains → kev-bot.me** and open the name servers setting. It's under **DNS records & name servers** or similar, since the labels change.
2. It's already set to custom name servers (Netlify's). Replace them with Cloudflare's two and save.
3. If you ever turned on DNSSEC for kev-bot.me, turn it off in Netlify before this and remove its DS record at WordPress.com. Otherwise the domain stops working until the old DNSSEC setting expires.

Cloudflare emails you when the domain is **Active**, usually within an hour and at most a day. Until then, the old DNS keeps answering, so nothing goes down.

**4d. Check your website.** Once Cloudflare says Active, open `https://kev-bot.me` and `https://www.kev-bot.me`. If Netlify shows a warning about the domain or its certificate, go to the site's **Domain management** page in Netlify and use **Verify DNS configuration**, then **Renew certificate** under HTTPS. Netlify may also note that the domain no longer uses Netlify DNS. That's expected.

**4e. Create the tunnel.**
1. In the Cloudflare dashboard, open **Zero Trust**. The first time, it asks for a team name (any name, like `kevbot`) and a plan: pick **Free**. It may ask for a card even for the free plan, but it doesn't charge it.
2. Go to **Networks → Tunnels**. Some newer dashboards put it under **Networking → Tunnels**.
3. Choose **Create a tunnel → Cloudflared**, name it `documenso`, and save.
4. Choose **Debian** and **64-bit**, copy the install command it shows, and run it on the Documenso machine. It includes `sudo` and `curl`, which you installed in step 1.
5. After a few seconds, the tunnel shows as **Healthy** (or Connected). The command contains the tunnel's token, so treat it like a password. If it ever leaks, use **Refresh token** on the tunnel's page and run the new command.

**4f. Publish sign.kev-bot.me.**
1. On the tunnel's page, open **Routes** (in older dashboards, **Public hostnames**) and choose **Add route → Published application**.
2. Fill in: subdomain `sign`, domain `kev-bot.me`, path left empty, service type **HTTP**, URL `localhost:3000`.
3. Save. Cloudflare adds the DNS record for `sign.kev-bot.me` itself.

Until Documenso is running (step 6), that address shows a Cloudflare error page (502). That's expected.

Don't put Cloudflare Access (a login page) in front of this address. Your clients have to open signing links without a Cloudflare login. Documenso's own sign-in protects your account, and step 8 stops strangers from signing up.

**If you'd rather not move your DNS:** you can forward ports 80 and 443 on your router to the Documenso machine, run a reverse proxy like Caddy there for the https certificate, and add an **A** record `sign` in Netlify's DNS pointing to your home IP address. This only works if your internet provider gives you a public IP address. Some don't (it's called CGNAT). If yours changes from time to time, the record has to be kept up to date. The tunnel avoids all of that.

**5. Write the settings file.** Create `/opt/documenso/.env`. Replace the parts in capitals. For email through Gmail, use an [app password](https://myaccount.google.com/apppasswords), not your normal password.

```bash
NEXT_PUBLIC_WEBAPP_URL=https://sign.kev-bot.me
NEXTAUTH_SECRET=LONG-RANDOM-1
NEXT_PRIVATE_ENCRYPTION_KEY=LONG-RANDOM-2
NEXT_PRIVATE_ENCRYPTION_SECONDARY_KEY=LONG-RANDOM-3
POSTGRES_USER=documenso
POSTGRES_PASSWORD=LONG-RANDOM-4
POSTGRES_DB=documenso
NEXT_PRIVATE_DATABASE_URL=postgresql://documenso:LONG-RANDOM-4@database:5432/documenso
NEXT_PRIVATE_SIGNING_PASSPHRASE=CHOOSE-A-PASSPHRASE
NEXT_PRIVATE_SMTP_TRANSPORT=smtp-auth
NEXT_PRIVATE_SMTP_HOST=smtp.gmail.com
NEXT_PRIVATE_SMTP_PORT=587
NEXT_PRIVATE_SMTP_USERNAME=YOU@gmail.com
NEXT_PRIVATE_SMTP_PASSWORD=GMAIL-APP-PASSWORD
NEXT_PRIVATE_SMTP_FROM_ADDRESS=YOU@gmail.com
NEXT_PRIVATE_SMTP_FROM_NAME=kev_bot's shots! photography
```

Make each `LONG-RANDOM-…` value with `openssl rand -hex 32`; `LONG-RANDOM-4` appears twice and must match. `NEXT_PUBLIC_WEBAPP_URL` has to be the public address from step 4, because the signing links are built from it. Then lock the file down:

```bash
sudo chmod 600 /opt/documenso/.env
```

**6. Start it.**

```bash
cd /opt/documenso && sudo docker compose up -d
```

After a minute, `curl http://localhost:3000/api/health` should say `"status":"ok"` for both the database and the certificate, and `https://sign.kev-bot.me` should open Documenso's sign-in page from any device, your phone on mobile data included.

**7. Make your account and an API token.** Open your address, choose **Sign up**, and confirm your email. Then go to **Team Settings → API Tokens → Create token**, pick **Never** for expiry, and copy the token (it starts with `api_` and is shown only once).

**8. Close sign-ups.** So strangers can't make accounts on your server, add `NEXT_PUBLIC_DISABLE_SIGNUP=true` to `.env` and run `sudo docker compose up -d` again.

**9. Connect the app.** In KBSP Studio, go to Settings → Connections → E-signature. Choose **Documenso** and **My own server**, enter `https://sign.kev-bot.me` and the token, and press **Save & test**. Do this once on each computer, since the token lives in each computer's keychain.

**Upkeep:**
- To update, run `sudo docker compose pull && sudo docker compose up -d` in `/opt/documenso`.
- Back up the VM or container with Proxmox's own backups. The signed PDFs are also saved into your KBSP data folder, so losing the server doesn't lose signed contracts.
- Documenso sends anonymous usage stats (version and install ID) by default. To turn that off, add the line `- DOCUMENSO_DISABLE_TELEMETRY=true` under `environment:` in `compose.yml`.

#### Using DocuSeal instead

In Settings → Connections → E-signature you can switch to [DocuSeal](https://www.docuseal.com). The app sends each contract as a one-off PDF, which needs DocuSeal's Pro API: a paid plan on their cloud, or a Pro license if you self-host. The free open-source DocuSeal can only send from templates made in its web UI.

1. Create an account at docuseal.com, or use your own self-hosted DocuSeal.
2. Go to Settings → API and copy your API key.
3. In the app, pick DocuSeal, choose the server (or enter your self-hosted API URL, like `https://sign.example.com/api`), paste the key and press **Save & test**.

## Photo library

KBSP Studio can manage the clients folder that Syncthing keeps the same on your Mac and your PC. Each shoot gets its own folder with three folders inside, and memory cards import straight into the right shoot. It never deletes or overwrites a photo.

The layout:

```
CLIENTS/                                  ← the folder you pick (synced with Syncthing)
  2026/
    5. RODRIGO + SHOKO WEDDING (11.21.26)/
      RAWS/      ← imports from the card go here
      EDITS/     ← your edits
      DELIVER/   ← the finished photos for the gallery
```

The shoot folder's name is made from the client's first name (and their partner's, from the client page), the shoot type and the shoot date. The number is the next one in that year's folder.

### Setting it up (on each computer)

The folder is in a different place on each computer, so do this once on the Mac and once on the PC:

1. Go to **Settings → Photos** and press **Choose…** next to **Clients folder (this computer)**. Pick your clients folder. If you pick the folder above it (the one with a `CLIENTS` folder in it), the `CLIENTS` folder is used.
2. Optional: pick a **Personal photos** folder, for example `KEV_BOT.dcim/PERSONAL`. Personal photos from your cards can go there (sorted by date) instead of staying on the card.
3. Optional: pick a **backup folder**, for example on an external drive. Each client import is copied there as well, in the same layout.
4. Press **Save**.
5. The first time only: press **Find folders for N existing shoots**. A folder that's already there is linked to its shoot when it has the same name (apart from the number), or the shoot's date and the client's first name. New folders are made only for booked shoots still to come.

From then on, each shoot gets its folders as soon as it's **booked** (or, if you choose, as soon as it has a shoot date). An inquiry that never books doesn't take a number. Folder names are kept in the shared data, so the second computer uses the same folders once Syncthing has caught up.

Under **Shoot folders** you can change:

- the folder name. It uses `{n}`, `{NAMES}`, `{TYPE}`, `{yyyy}`, `{yy}`, `{mm}`, `{m}`, `{dd}` and `{d}`. `{names}` and `{type}` keep their capitals, and a `/` makes a folder. The default is `{yyyy}/{n}. {NAMES} {TYPE} ({mm}.{dd}.{yy})`.
- the names of the three folders inside
- the name of the personal photos folders

**When a shoot moves.** If the shoot date, the type or the client's names change, the job's **Photos** card offers to rename the folder. It keeps the same number, and the photos inside come along. Press **Keep it** to leave the name as it is. To use a folder you made yourself, press **Link a folder…** (or **Use another folder…**).

**Tell Syncthing to skip half-copied files.** While a file is copying, it's called `.IMG_0001.CR3.kbsp-part`. It's renamed when the copy is complete and verified. In Syncthing, open the folder's **Ignore Patterns** and add:

```
.*.kbsp-part
```

That way the other computer never gets a half-copied file.

### Importing a memory card

1. Put the card in. A banner says a camera card was found (with a desktop notification if the app is in the background). Press **Import**. You can also press **Import photos** in the sidebar or **Ctrl+I** (**⌘I** on the Mac) at any time. **Another folder…** imports from any folder instead of a card, such as a second shooter's files.
2. The card's photos are put into groups by when they were taken. Photos taken before 4 am count as the night before, so a wedding that runs past midnight stays together. A break of 2 hours or more starts a new group, so a personal walk in the morning and a shoot in the evening come out separate.
3. Each group is matched to the shoot booked that day (marked ★):
   - If the shoot has a start time, groups taken during its hours are matched (from an hour before, to 90 minutes after the coverage ends).
   - Without a start time, the day's biggest group is matched.
   - Everything else, like **personal photos**, is set to **Don't import (leave on the card)**.
   - Change any group: pick a shoot, **Personal photos** (if you set a personal folder), **+ New client…** for a shoot that isn't in the app yet, or **Don't import**.
4. Optional:
   - A **subfolder** for a group, for example `Second shooter`.
   - **Leave JPEG twins of raws on the card**, if the camera shoots RAW+JPEG.
   - Leave out videos.
   - **Rename files**: the name uses `{date}`, `{client}`, `{first}`, `{type}` and `{original}`. Change it under Settings → Photos.
5. The summary shows how many new files there are and whether they fit on the disk. Files that are already there are skipped, so importing the same card twice is safe. Press **Import**.

Each file is copied to a temporary name, flushed to disk, read back and compared with the card, and only then given its real name. If a different file with the same name is already there, the new one gets `-2` added to its name.

**When the card is safe to format.** The last screen says "you can format it in the camera" only if every file on the card has been copied (to the library, the backup and the personal folder), with no errors. Otherwise it says **Don't format yet** and why: personal photos or a group you left on the card, JPEG twins, or a file that failed. The card is ejected when the import is done, unless you turn that off.

After an import, the job:

- moves to **Editing** (you can turn this off)
- gets the import in its timeline
- has its "Import & back up …'s photos" to-do ticked off. That to-do appears the day before each shoot, for shoots from when the library was set up on.

Personal photos are only copied: nothing about them is saved in the app.

The job's **Photos** card shows how many raws, edits and finished photos it has, with a button for each folder. Client pages have a **Photos** button that opens their latest shoot's folder.

## Phone app and sync

KBSP Studio has an Android app. It shows the same clients, jobs, calendar, to-do list and messages as the computer, works without signal, and sends your changes to the computer (and back) when it's online. It doesn't import photos; that stays on the computer.

The computer and the phone keep their changes in step through **KBSP Sync**, a small service you run on your Proxmox server next to Documenso. Each device keeps its own copy of everything, so the app still works when the server or the internet is down; changes catch up once it's back. When the same thing was changed in two places, the later change wins. The earlier one is kept on the server, so nothing is lost for good.

### 1. Run KBSP Sync on your Proxmox server

On the Documenso machine (Docker is already installed there):

```bash
sudo mkdir -p /opt/kbsp-sync && cd /opt/kbsp-sync
```

```bash
sudo curl -fsSLO https://raw.githubusercontent.com/kevismakingthings/kbsp_studio/main/server/compose.yml
```

Pick a long password (20 characters or more; a few random words works well). You type it once on each computer, never on the phone. Put it in a `.env` file next to the compose file:

```bash
echo 'KBSP_SYNC_PASSWORD=your-long-password-here' | sudo tee .env
```

```bash
sudo docker compose up -d
```

The data lives in `/opt/kbsp-sync/kbsp-sync`. It's only a copy of what's on your computers, but include it in your Proxmox backups anyway. To update the service later, run `sudo docker compose pull && sudo docker compose up -d` in the same folder.

### 2. Publish shots.kev-bot.me

In the Cloudflare dashboard, open the tunnel you made for Documenso (**Zero Trust → Networks → Tunnels**). Under **Routes** (or **Public hostnames**), choose **Add route → Published application** and fill in: subdomain `shots`, domain `kev-bot.me`, service type **HTTP**, URL `localhost:8787`. Save.

Open `https://shots.kev-bot.me/health` in a browser. It should show `{"ok":true,...}`.

As with Documenso, don't put Cloudflare Access in front of it: the phone app can't get past a login page. Every device has its own key, and the server password is needed to add a computer.

### 3. Connect each computer

In the app, go to **Settings → Sync**. The server address is already filled in. Type the server password and a name for this computer, and press **Connect**. The first time, it uploads everything, which can take a minute on a big studio. Do the same on your other computers.

The bottom of the sidebar shows when it last synced. If it says **Sync offline**, the computer can't reach the server; your work is saved on the computer and goes up when it can.

### 4. Install the app on your phone

1. On the phone, open the [latest release](https://github.com/kevismakingthings/kbsp_studio/releases/latest) and download the file ending in `.apk`.
2. Open it. Android asks to allow installing apps from your browser: allow it, then install.
3. On the computer, go to **Settings → Sync → Add a phone**. A code and a QR code appear; they work once, for 10 minutes.
4. Open KBSP Studio on the phone and scan the QR code (or type the address and the 8-character code).

The phone checks for a new version when it opens and shows a banner when there is one. Tap it to download and install the update.

### Server services: reply and send from the phone

KBSP Sync can also do two jobs for you with every computer closed. A small worker inside the same container sends Instagram replies and contracts that you ask for on the phone, and it checks for new Instagram messages.

To turn it on, update the container (`sudo docker compose pull && sudo docker compose up -d`), then on a computer go to **Settings → Sync**. Under **Server services** there are two switches:

- **Instagram replies**: the phone can reply to messages, and the server checks for new ones every couple of minutes. While it does, your computers stop checking messages themselves.
- **E-signing**: the phone can create, check and send contracts for signature.

The server password is asked when you turn a switch on. That hands your Instagram or e-signing key to the server so it can send for you. The server keeps the keys in its data volume, in `worker/secrets.json` (readable only by the server's own user), and never gives them back out: not to the computers, not to the phone. Turning a switch off removes the key. If the key on the computer changes, the section says "The server has an older key. Turn the switch off and on to update it."

The server also uses your computer's time zone, handed over with the switch, so a contract sent from the phone carries your date, not the server's. If you move to another time zone, turn the switch off and on.

When a service is on, the section shows **Running on the server**. If it's off, the phone tells you which switch to turn on.

Computers still send their own replies and contracts directly, exactly as before. If the server is down, or the switches are off, nothing changes on the computer. A reply or contract is never sent twice on its own: if the server can't be sure something went out, it says "May have been sent" and you check Instagram or your signing service before trying again.

### What isn't on the phone

- Importing photos and the photo library.
- Connecting Google, Instagram or Home Assistant, turning on the server services, and other setup in Settings: do those on the computer.
- Replying to Instagram messages and sending contracts work from the phone once the server services are on (see above). Without them, the phone shows messages and contracts, and the computer sends.
- Reminders and notifications still come from the computer while the app is open there.

### If you lose your phone

On a computer, go to **Settings → Sync** and press **Remove** next to the phone. It can't sync any more, even if someone opens the app. If you find it again, pair it again with a new code.

To stop syncing a computer, press **Disconnect this computer**. Its data stays where it is.

## Moving over from the Contract Editor

In the standalone Contract Editor, choose **Download backup**. Then in KBSP Studio, go to Settings → Data & backups → **Import backup file…**. Each contract becomes a client, a job and a contract, and custom templates come along too. Importing the same file twice doesn't duplicate anything.

## Bookkeeping

Payments → **Export CSV** gives you:

- payments received (date, client, job, kind, method, amount, receipt file)
- income by month
- jobs
- clients

Pick the year first.

---

## Development

You need:

- Node 22+ and Rust (stable).
- On Ubuntu, also: `sudo apt install libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf`.

```bash
npm install
```

```bash
npm run dev
```

`npm run dev` starts the app with hot reload. Builds and tests:

| Command | What it does |
|---|---|
| `npm run build` | installers for this OS, in `src-tauri/target/release/bundle/` |
| `npm test` | unit and integration tests: store, sync and locking, the whole booking flow, and Google, Instagram, Places, Documenso, DocuSeal and the Home Assistant to-do sync against local mocks |
| `npm run test:rust` | Rust tests |
| `npm run test:e2e` | drives the real UI in Chromium through a full booking, the To-do page with Home Assistant, and Help & setup (needs Playwright) |
| `DOCUMENSO_URL=… DOCUMENSO_TOKEN=api_… npm run test:e2e` | the same, but against a real Documenso server: it sends the contract and signs it as the client in a second tab. `test:native` takes the same two settings |
| `xvfb-run -a npm run test:native` | Linux: drives the built native app through `tauri-driver` (sign-in loopback, files, keychain fallback) |
| `npm run browser` | runs the UI in a normal browser at http://127.0.0.1:5180, with the native side emulated in node. Add `--mock` to `node test/bridge-server.js` for fake Google, Instagram, Documenso, DocuSeal and Home Assistant |

### Releasing a new version

GitHub builds and publishes releases; every installed copy picks them up within a few hours.

1. Change the version number in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml` (for example to `1.2.1`), and run `npm install` so `package-lock.json` follows.
2. Commit. The commit message becomes the release notes, the "what's new" text the app shows, so write it for yourself as the reader.
3. Push to `main`.

The **build** workflow tests every push to `main`. When the version number is one that hasn't been released yet, it also:
- builds the Mac (Apple Silicon and Intel) and Ubuntu installers,
- signs the update files,
- creates the `v1.2.1` tag, and publishes the release with a `latest.json` that the apps read.

Pushes that keep the same version are only tested. Running the workflow by hand (Actions → build → Run workflow) only builds the installers, without releasing them.

Update files are signed with the updater key. The public half is in `src-tauri/tauri.conf.json`. The private half and its password are the repository secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, with a backup kept outside GitHub. If the private key is ever lost, make a new pair (`npx tauri signer generate`), put the new public key in `tauri.conf.json` and the private key in the secrets. Installed copies then need that next version installed by hand once, since they only trust the old key.

How it's put together:

- **`src-tauri/`**: a thin native layer. It handles:
  - file access limited to the data folder, with atomic writes
  - HTTP for the integrations
  - the keychain
  - the Google sign-in redirect listener
  - dialogs and notifications
  - the photo library: listing cards, verified copying (only into the library, backup and personal folders, never deleting), free space and ejecting
- **`src/core/`**: all the business logic, plain JS with no UI. That covers the SQLite database (sql.js), automation rules, contracts and receipts, CSV, and the integrations.
- **`src/views/`**: React screens. **Help & setup** shows this README, so setup steps are written only here.
- **`src/contract/`**: the contract layout engine, shared with the Contract Editor. It draws the same page as the on-screen SVG preview and as the jsPDF output.
- **`config.json`**, in the app's config folder, holds `dataDir`, `deviceName` and optional `endpoints` overrides (the tests point these at mocks).
- **Overrides:** `KBSP_CONFIG_DIR` moves the config folder, and `KBSP_SECRETS=file` stores secrets in a `0600` file instead of the keychain. Use that on a Linux desktop without a keyring.
