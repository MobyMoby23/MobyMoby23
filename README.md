# MobyCode

Your own personal "vibe-coding" studio for iPhone apps: a free, self-hosted alternative to
paid AI app builders. Describe an app in plain English, watch it appear in a live iPhone preview,
scan a QR code to run it on your real phone, and publish it to the App Store.

It runs entirely on your Windows PC and uses **your existing Claude subscription** through
the Claude Code command-line tool, so there are no extra AI fees. (Usage counts against your
Claude plan's normal limits.)

![layout: app list · chat · live phone preview](docs/screenshot.png)

## What it does

| Feature | How |
|---|---|
| Chat → app | Each message runs Claude Code inside the project folder. Claude writes the code and type-checks it. |
| Live preview | The Expo dev server renders the app in a phone frame and hot-reloads as files change. |
| Run on your iPhone | Scan the QR code with the **Expo Go** app. |
| Checkpoints | Every AI turn is a git commit. Restore any earlier version with one click, and undo the restore the same way. |
| Fix errors | The **Logs** tab shows the dev server output. **Ask Claude to fix errors** sends it to Claude. |
| Screenshots in chat | Paste or attach images (mockups, bug screenshots). Claude can see them. |
| Publish | Builds in the cloud with Expo EAS and sends to TestFlight / App Store Connect. No Mac needed. |
| SwiftUI projects | Native Swift code with a GitHub Actions workflow that compiles it on a free cloud Mac. No live preview on Windows (see below). |

## One-time setup (Windows)

1. **Node.js LTS**: https://nodejs.org (accept the defaults).
2. **Git for Windows**: https://git-scm.com/download/win (accept the defaults).
3. **Claude Code**: open PowerShell and run
   ```powershell
   irm https://claude.ai/install.ps1 | iex
   ```
   Then run `claude` once, choose **log in with your Claude account** (Pro/Max), and exit with `/exit`.
4. **Expo Go** on your iPhone, from the App Store.
5. **Installing with git** (recommended, because updating is then one double-click). In PowerShell:
   ```powershell
   cd $env:USERPROFILE
   git clone -b claude/sleepy-thompson-6162ie https://github.com/MobyMoby23/MobyMoby23.git MobyCodeApp
   ```
   The program lives in `C:\Users\<you>\MobyCodeApp`. Your apps are kept separately in `C:\Users\<you>\MobyCode`.
   To update later, double-click **`update.bat`** in that folder.

## Daily use

1. Double-click **`start.bat`**. Your browser opens at http://localhost:4545.
   (The first start installs a few packages.)
2. Click **+ New app**, give it a name and choose **Expo**. Creating the project takes 1–2 minutes.
3. Describe your app. Be specific about screens, data and style. You can paste screenshots of designs you like.
4. Watch the preview update. Open the **iPhone** tab and scan the QR code to try it on your phone.
5. Keep iterating: "make the header purple", "add a settings screen", "save entries so they survive restarts".
6. If something breaks, go to **Checkpoints** and restore, or use **Logs → Ask Claude to fix errors**.

The first time the preview starts, **Windows Firewall** asks about Node.js. Allow it on **Private networks**,
or your iPhone can't connect. If your phone still can't connect (guest Wi-Fi, VPN), turn on **Tunnel mode**
in Settings.

Your projects live in `C:\Users\<you>\MobyCode\projects`. They're normal Expo projects, so you can also open them in
VS Code or run `claude` in them directly.

## Publishing to the App Store

You need an **Apple Developer Program** membership (US$99/year) and a free **Expo account**
(https://expo.dev/signup). Then, in the **Publish** tab:

1. Set the app name and a unique **bundle ID** (e.g. `com.yourname.tipcalc`), then click **Save**.
2. **Log in to Expo**: a terminal window opens. Log in there.
3. **Build for App Store**: EAS builds the app on Expo's cloud Macs. The first time, it asks for your Apple ID
   and creates certificates and the App Store Connect record for you. When the build finishes, it's uploaded to
   **TestFlight** automatically.
4. Install it from TestFlight on your phone. Then, in https://appstoreconnect.apple.com, add screenshots,
   a description and a privacy policy, and click **Submit for Review**.

Expo's free plan includes a limited number of cloud builds per month, which is plenty for personal use.

Expo Go can only run native features that ship inside Expo Go (camera, location, haptics, notifications,
SQLite and more). If you ask for something outside that set, Claude will tell you. Such apps need an EAS
"development build" instead of Expo Go.

## About SwiftUI on Windows

Apple only lets its iOS Simulator and Swift compiler run on macOS, so **no Windows tool can
live-preview native SwiftUI**. MobyCode still lets you create SwiftUI projects. Claude writes the Swift code,
and the included `.github/workflows/ios-build.yml` compiles it on a free GitHub-hosted Mac whenever you push
the project to GitHub. For anything you want to see and test while you build, use **Expo**. It produces real
native iPhone apps and is what most AI app builders use under the hood.

## Settings

- **Model**: Default, Opus (smartest), Sonnet (fast) or Haiku (quick tweaks).
- **Tunnel mode**: lets your iPhone reach the preview from any network, not only your Wi-Fi.
- **Full auto**: lets Claude run any command without restrictions. By default Claude can only edit files inside the
  project and run a safe list of commands (`npx expo install`, `npx tsc`, `npm install`, …). That list is in
  each project's `.claude/settings.json`, and you can add to it.

## How it works

```
Browser UI (public/)  ⇄  server.js (Express + WebSocket, localhost only)
                           ├─ lib/claude.js   runs `claude -p --output-format stream-json --resume <session>`
                           ├─ lib/preview.js  runs `npx expo start` (web preview + Expo Go)
                           ├─ lib/git.js      checkpoint commits and restores
                           └─ lib/projects.js creates projects from templates/, stores chat history
```

Each project keeps its Claude session, so Claude remembers the whole conversation. Its project instructions are
in `templates/expo/CLAUDE.md`. Edit that file to change how Claude builds future apps.

Optional environment variables: `MOBYCODE_HOME` (data folder), `MOBYCODE_PORT` (default 4545),
`MOBYCODE_EXPO_PORT` (default 8081), `MOBYCODE_CLAUDE` (path to the claude executable).

## Troubleshooting

- **"Claude Code not found"**: install it (step 3), then reopen `start.bat`.
- **Claude says it isn't logged in**: run `claude` in a terminal once and log in.
- **Preview stuck on "Starting"**: check the **Logs** tab. Port 8081 may be in use by another app.
- **iPhone shows "Could not connect"**: allow Node.js in Windows Firewall, use the same Wi-Fi, or enable Tunnel mode.
- **Hit your Claude usage limit**: wait for it to reset, or pick a lighter model in Settings.
