# Miracle Torrent (desktop)

## First install
1. Double-click `build.bat`.
2. Run `dist/Miracle-Torrent-Setup.exe`.

## Publishing an update (installed apps pick it up themselves)
One time: create a **public** GitHub repository `sadith007/miracle-torrent`.

    git init -b main
    git add .
    git commit -m "Miracle Torrent 1.1.0"
    git remote add origin https://github.com/sadith007/miracle-torrent.git
    git push -u origin main
    git tag v1.1.0
    git push origin v1.1.0

GitHub Actions builds the installer on Windows and publishes the release.

For each later update, after changing the code:

    git add .
    git commit -m "Describe the change"
    npm version patch
    git push origin main --follow-tags

Installed apps check on startup and every 6 hours, download the new version,
and show **Restart and update**.
