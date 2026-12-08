# Put Tandem on GitHub + a download website

## 0. Install on your other Mac right now (no GitHub needed)
AirDrop `dist/Tandem-arm64.dmg` (Apple Silicon) or `dist/Tandem-x64.dmg` (Intel), open it, drag to Applications, then:
    xattr -cr /Applications/Tandem.app

## 1. Create the repo
1. github.com → New repository → name it `tandem` → Public → Create (leave README/gitignore unchecked).
2. In this folder:
       git init -b main
       git add .
       git commit -m "Tandem 1.0.0"
       git remote add origin https://github.com/YOUR-USERNAME/tandem.git
       git push -u origin main

## 2. Publish the downloads (automatic)
The workflow in `.github/workflows/release.yml` builds both DMGs on GitHub and attaches them to a release when you push a tag:
    git tag v1.0.0
    git push origin v1.0.0
Watch it under the repo's Actions tab (~5-10 min). Then Releases shows Tandem-arm64.dmg and Tandem-x64.dmg.
(Manual alternative: Releases → Draft a new release → tag v1.0.0 → drag in the two DMGs from `dist/`.)

## 3. Turn on the website
Repo → Settings → Pages → Source: "Deploy from a branch" → Branch `main`, folder `/docs` → Save.
After a minute it's live at https://YOUR-USERNAME.github.io/tandem/ . The download buttons find your repo automatically.

## Updating later
Bump `version` in package.json, commit, push, then `git tag v1.0.1 && git push origin v1.0.1`. The site's "latest" links update on their own.

## Heads-up
- The app is ad-hoc signed, not notarized (that needs a $99/yr Apple Developer account), so users must run the `xattr` command or right-click → Open on first launch. The site explains this.
- Public repo = public code. Never commit your pairing key or `server-state/`.

## Website on Vercel (instead of GitHub Pages)
1. vercel.com → Add New → Project → import `Foxlabs-bit/Tandem`.
2. Set **Root Directory** to `docs`, **Framework Preset** to "Other", leave Build Command empty, then Deploy.
3. Every `git push` to `main` redeploys. Download buttons use the latest GitHub release.
