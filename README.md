# Svara (Kahaanibaaz) — Personal AI Audiobook Reader

Listen to your PDF books in expressive English and Hindi voices, translate pages into Hindi before narration, ask questions about your book, and install the app on your phone — hosted completely free on **GitHub Pages**.

---

## How to Publish for Free on GitHub Pages

You do not need any coding tools or servers. Once this project is saved in a GitHub repository, follow these steps:

### Step 1: Turn on GitHub Pages
1. Open your repository page on **GitHub.com**.
2. Click **Settings** in the top tab bar of your repository.
3. In the left sidebar, scroll down and click **Pages**.
4. Under **Build and deployment → Source**, open the dropdown and select **GitHub Actions**.

### Step 2: Wait for Your Site to Build (1–2 minutes)
1. Click the **Actions** tab near the top of your repository.
2. You will see a workflow named **Deploy to GitHub Pages** running.
   - *(If nothing is running yet, click **Deploy to GitHub Pages** on the left, then click **Run workflow → Run workflow**.)*
3. Wait until the yellow spinner turns into a **green checkmark**.

### Step 3: Open Your Live Website
1. Click the completed **Deploy to GitHub Pages** run in the **Actions** tab (or go back to **Settings → Pages**).
2. You will see your live web address, which looks like:
   ```text
   https://<your-github-username>.github.io/<your-repository-name>/
   ```
3. Click that link to open your audiobook app! Every time you push updates to the `main` branch, GitHub will rebuild and publish automatically.

---

## First-Time Setup: Add Your Own Gemini API Key

Because GitHub Pages hosts static files with no private server, the app does **not** include any built-in API key. Instead, you paste your own personal Gemini API key directly in the app:

1. Get a free Gemini API key from [Google AI Studio (aistudio.google.com/apikey)](https://aistudio.google.com/apikey):
   - Sign in with your Google account.
   - Click **Create API key** and copy the key it shows.
2. Open your live Svara website and tap **Settings**.
3. Paste your key into the **Your Gemini API Key** box and click **Save Key**.

> **Privacy note:** Your API key is stored **only inside your browser** (`localStorage`) on the device you are using. It is never saved in this code or in your GitHub repository. If you open the app on another phone or computer, simply paste your key in Settings on that device too.

---

## Install Svara on Your Phone

Svara works like an installed app on your home screen (full screen, no browser address bar):

- **On iPhone / iPad (Safari):**
  1. Open your GitHub Pages link in **Safari**.
  2. Tap the **Share** button (the square with an arrow pointing up).
  3. Scroll down and tap **Add to Home Screen**, then tap **Add**.
- **On Android (Chrome):**
  1. Open your GitHub Pages link in **Chrome**.
  2. Tap **Settings → Install Svara App** inside the app (or tap Chrome's **⋮** menu → **Install app** / **Add to Home screen**).

---

## Opening Books (Google Drive, Local PDF, or Sample Book)

- **Open from Google Drive:** Works on GitHub Pages too! Because GitHub Pages uses your own web address (`https://<your-username>.github.io`), Google asks for a free one-time **Google OAuth Client ID**:
  1. Open [Google Drive API in Google Cloud Console](https://console.cloud.google.com/apis/library/drive.googleapis.com), select/create a project, and click **Enable**.
  2. Go to [APIs & Services → Credentials](https://console.cloud.google.com/apis/credentials), click **Create Credentials → OAuth client ID**, and choose **Web application**.
  3. Under **Authorized JavaScript origins**, click **Add URI** and add `https://<your-github-username>.github.io` (without the repo name at the end — the app also shows a one-click **Copy** button with the exact address).
  4. Go to **OAuth consent screen → Audience** and add your Gmail address under **Test users**.
  5. Copy the generated **Client ID** (ends with `.apps.googleusercontent.com`), paste it into **Settings → Google Drive PDF Library** (or right inside the **Open from Google Drive** popup), and tap **Save**.
  6. Tap **Sign in with Google** to browse your Google Drive folders and open PDFs directly!
- **Open Local PDF:** Pick any PDF file stored on your phone or computer (or drag and drop it onto the Library page). On Android and iPhone, the system file picker can also select PDFs straight from your Google Drive app.
- **Sample Book:** Tap **Sample Book** in the Library to test narration and translation right away.
